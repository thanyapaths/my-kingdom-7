import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  API_PORT: z.coerce.number().int().default(3000),
  SERVER_ID: z.string().min(1).default("s1"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PUBLIC_CLIENT_URL: z.string().default("http://localhost:5173"),
  // ── phase 7: payments (GAME_SPEC 3.6). Secrets come from .env only (GAME_SPEC 0.5). ──
  /** none = top-up disabled; mock = MockPaymentProvider (dev/test only, refused in production). */
  PAYMENT_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /** HMAC key the mock provider signs webhooks with. */
  MOCK_PAYMENT_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** Webhooks signed further than this from the server clock are rejected (replay protection). */
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
  // TODO(GAME_SPEC 13): the real gateway's keys (e.g. OPN_SECRET_KEY, OPN_WEBHOOK_SECRET) once it is chosen.
  // ── end phase 7 ──
});
export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const env = Env.parse(source);
  // phase 7: the mock gateway grants jade without money, so it must never run in production.
  if (env.PAYMENT_PROVIDER === "mock" && env.NODE_ENV === "production")
    throw new Error("PAYMENT_PROVIDER=mock is not allowed when NODE_ENV=production");
  if (env.PAYMENT_PROVIDER === "mock" && !env.MOCK_PAYMENT_WEBHOOK_SECRET)
    throw new Error("PAYMENT_PROVIDER=mock needs MOCK_PAYMENT_WEBHOOK_SECRET (at least 32 characters)");
  return env;
}
