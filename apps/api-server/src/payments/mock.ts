import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  WebhookRejected,
  type CheckoutRequest,
  type CheckoutSession,
  type Headers,
  type PaymentEvent,
  type PaymentEventType,
  type PaymentProvider,
} from "./provider.ts";

export const MOCK_SIGNATURE_HEADER = "x-mk7-signature";

const MockWebhookBody = z.object({
  id: z.string().min(1).max(128),
  type: z.enum(["payment.succeeded", "payment.failed", "payment.refunded"]),
  data: z.object({
    orderId: z.uuid(),
    transactionId: z.string().min(1).max(128),
    amount: z.number().int().positive(),
    currency: z.string().length(3),
  }),
});

export interface MockProviderOptions {
  /** HMAC key for webhook signatures (MOCK_PAYMENT_WEBHOOK_SECRET, from .env only). */
  secret: string;
  nodeEnv: string;
  /** Webhooks whose signed timestamp is further than this from now are rejected (replay protection). */
  toleranceSeconds: number;
  now?: () => number;
}

/**
 * Development / test gateway (GAME_SPEC 3.6 "MockPaymentProvider สำหรับ dev/test (กดจ่ายจำลองได้)"). It never moves
 * money: a payment is "completed" by `signEvent` building a webhook signed exactly like a real provider would, which
 * then goes through the normal webhook route. Refuses to exist when NODE_ENV is production.
 *
 * Signature: header `x-mk7-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = "mock";
  private readonly now: () => number;

  constructor(private readonly o: MockProviderOptions) {
    if (o.nodeEnv === "production" || process.env.NODE_ENV === "production")
      throw new Error("MockPaymentProvider cannot be used in production");
    if (o.secret.length < 32) throw new Error("MOCK_PAYMENT_WEBHOOK_SECRET must be at least 32 characters");
    this.now = o.now ?? Date.now;
  }

  createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
    return Promise.resolve({ providerRef: `mock_${req.orderId}`, checkoutUrl: null });
  }

  private sign(timestamp: number, rawBody: string): string {
    return createHmac("sha256", this.o.secret).update(`${timestamp}.${rawBody}`).digest("hex");
  }

  parseWebhook(rawBody: string, headers: Headers): PaymentEvent {
    const header = headers[MOCK_SIGNATURE_HEADER];
    if (typeof header !== "string" || !header) throw new WebhookRejected("missing_signature");
    const parts = new Map(
      header.split(",").map((kv) => {
        const i = kv.indexOf("=");
        return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()] as const;
      }),
    );
    const t = Number(parts.get("t"));
    const v1 = parts.get("v1") ?? "";
    if (!Number.isInteger(t) || t <= 0) throw new WebhookRejected("missing_timestamp");
    if (Math.abs(this.now() / 1000 - t) > this.o.toleranceSeconds)
      throw new WebhookRejected("stale_timestamp");
    if (!/^[0-9a-f]{64}$/.test(v1)) throw new WebhookRejected("bad_signature");
    // Constant-time comparison of two 32-byte digests.
    const expected = Buffer.from(this.sign(t, rawBody), "hex");
    if (!timingSafeEqual(expected, Buffer.from(v1, "hex"))) throw new WebhookRejected("bad_signature");
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new WebhookRejected("bad_payload");
    }
    const body = MockWebhookBody.safeParse(json);
    if (!body.success) throw new WebhookRejected("bad_payload");
    const d = body.data.data;
    return {
      eventId: body.data.id,
      type: body.data.type,
      orderId: d.orderId,
      providerTxnId: d.transactionId,
      amount: d.amount,
      currency: d.currency,
    };
  }

  /**
   * Dev / test only: the webhook a provider would send for this order (body + signature headers). `at` (ms) lets
   * tests sign stale events.
   */
  signEvent(
    ev: {
      type: PaymentEventType;
      orderId: string;
      amount: number;
      currency: string;
      transactionId?: string;
      eventId?: string;
    },
    at = this.now(),
  ): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify({
      id: ev.eventId ?? `evt_${randomUUID()}`,
      type: ev.type,
      data: {
        orderId: ev.orderId,
        transactionId: ev.transactionId ?? `txn_${ev.orderId}`,
        amount: ev.amount,
        currency: ev.currency,
      },
    });
    const t = Math.floor(at / 1000);
    return {
      body,
      headers: {
        "content-type": "application/json",
        [MOCK_SIGNATURE_HEADER]: `t=${t},v1=${this.sign(t, body)}`,
      },
    };
  }
}
