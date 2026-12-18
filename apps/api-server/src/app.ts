import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import type { PrismaClient } from "@mk7/db";
import type { GameData } from "@mk7/shared";
import type { Env } from "./env.ts";
import type { LoginThrottle } from "./auth/throttle.ts";
import type { Mailer } from "./mailer.ts";
import { HttpError, sendError } from "./http.ts";
import { authRoutes } from "./routes/auth.ts";
import { characterRoutes } from "./routes/characters.ts";
import { accountRoutes } from "./routes/account.ts";
import { paymentRoutes } from "./routes/payments.ts"; // phase 7
import type { PaymentService } from "./payments/service.ts"; // phase 7

export interface AppDeps {
  env: Env;
  prisma: PrismaClient;
  data: GameData;
  throttle: LoginThrottle;
  mailer: Mailer;
  /** Phase 7: top-up (GAME_SPEC 3.6). Omitted = no /payments routes. */
  payments?: PaymentService;
  logger?: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    deps: AppDeps;
  }
  interface FastifyRequest {
    auth?: { accountId: string; sessionId: string };
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true, bodyLimit: 16 * 1024 });
  app.decorate("deps", deps);
  await app.register(cors, { origin: deps.env.CORS_ORIGIN.split(",") });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return sendError(reply, err);
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: "invalid_request" });
    }
    req.log.error(err);
    return reply.status(500).send({ error: "internal_error" });
  });

  app.get("/health", async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(accountRoutes, { prefix: "/account" });
  await app.register(characterRoutes, { prefix: "/characters" });
  await app.register(paymentRoutes, { prefix: "/payments" }); // phase 7
  return app;
}
