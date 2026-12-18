import type { FastifyInstance } from "fastify";
import { CreatePaymentOrderBody, PaymentOrderIdParam } from "@mk7/shared";
import { z } from "zod";
import { requireAuth } from "../auth/guard.ts";
import { audit } from "../audit.ts";
import { HttpError, parse } from "../http.ts";
import { MockPaymentProvider } from "../payments/mock.ts";
import { WebhookRejected } from "../payments/provider.ts";
import { orderView } from "../payments/service.ts";

const ProviderParam = z.object({ provider: z.string().min(1).max(32) });
const SimulateBody = z.object({ outcome: z.enum(["succeeded", "failed"]).default("succeeded") }).default({
  outcome: "succeeded",
});

/**
 * GAME_SPEC 3.6 top-up:
 *   GET  /payments/packages                    catalog (prices from topup.json) + first top-up availability
 *   POST /payments/orders {packageId, characterId}   PENDING order + provider checkout
 *   GET  /payments/orders/:id                  order status (the game server also pushes "topupCredited")
 *   POST /payments/webhook/:provider           provider → server, signature checked over the raw body
 *   POST /payments/mock/orders/:id/complete    dev only (mock provider, never in production): simulate the payment
 */
export async function paymentRoutes(app: FastifyInstance) {
  const { payments, env } = app.deps;
  if (!payments) return;
  const mock = payments.provider instanceof MockPaymentProvider && env.NODE_ENV !== "production";

  // Webhook: no auth (the signature is the authentication), raw body so the signature covers the exact bytes.
  await app.register(async (hook) => {
    hook.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
      done(null, body),
    );
    hook.post("/webhook/:provider", async (req, reply) => {
      const { provider } = parse(ProviderParam, req.params);
      if (!payments.provider || provider !== payments.provider.name)
        throw new HttpError(404, "unknown_provider");
      const raw = typeof req.body === "string" ? req.body : "";
      let ev;
      try {
        ev = payments.provider.parseWebhook(raw, req.headers);
      } catch (err) {
        if (!(err instanceof WebhookRejected)) throw err;
        await audit(app.deps.prisma, {
          actorId: null,
          action: "payment.webhook_rejected",
          payload: { provider, reason: err.reason },
          ip: req.ip,
        });
        throw new HttpError(401, "invalid_signature", { reason: err.reason });
      }
      const result = await payments.handleEvent(ev, req.ip);
      if (result === "unknown_order") throw new HttpError(404, "order_not_found");
      return reply.send({ ok: true, result });
    });
  });

  await app.register(async (authed) => {
    authed.addHook("preHandler", requireAuth);

    authed.get("/packages", async (req) => payments.catalog(req.auth!.accountId, mock));

    authed.post("/orders", async (req, reply) => {
      const body = parse(CreatePaymentOrderBody, req.body);
      return reply.status(201).send(await payments.createOrder(req.auth!.accountId, body, req.ip));
    });

    authed.get("/orders/:id", async (req) => {
      const { id } = parse(PaymentOrderIdParam, req.params);
      return orderView(await payments.getOrder(req.auth!.accountId, id));
    });

    if (mock) {
      const provider = payments.provider as MockPaymentProvider;
      // Dev only: what the gateway would do after the player paid — a signed webhook through the real route.
      authed.post("/mock/orders/:id/complete", async (req, reply) => {
        const { id } = parse(PaymentOrderIdParam, req.params);
        const { outcome } = parse(SimulateBody, req.body ?? {});
        const order = await payments.getOrder(req.auth!.accountId, id);
        const signed = provider.signEvent({
          type: outcome === "succeeded" ? "payment.succeeded" : "payment.failed",
          orderId: order.id,
          amount: order.amount,
          currency: order.currency,
        });
        const res = await app.inject({
          method: "POST",
          url: `/payments/webhook/${provider.name}`,
          headers: signed.headers,
          payload: signed.body,
        });
        return reply.status(res.statusCode).send(res.json());
      });
    }
  });
}
