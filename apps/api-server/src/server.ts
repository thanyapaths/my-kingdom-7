import { Redis } from "ioredis";
import { createPrismaClient } from "@mk7/db";
import { gameData } from "@mk7/shared";
import { buildApp } from "./app.ts";
import { loadEnv } from "./env.ts";
import { MemoryLoginThrottle, RedisLoginThrottle, type LoginThrottle } from "./auth/throttle.ts";
import { ConsoleMailer } from "./mailer.ts";
// ── phase 7: payments ──
import { MockPaymentProvider } from "./payments/mock.ts";
import { MemoryWalletNotifier, RedisWalletNotifier, type WalletNotifier } from "./payments/notify.ts";
import type { PaymentProvider } from "./payments/provider.ts";
import { PaymentService } from "./payments/service.ts";
// ── end phase 7 ──

const env = loadEnv();
const data = gameData();
const opts = {
  maxFailures: data.config.auth.maxFailedLogins,
  windowSeconds: data.config.auth.failedLoginWindowMinutes * 60,
};
let throttle: LoginThrottle;
if (env.REDIS_URL) {
  throttle = new RedisLoginThrottle(new Redis(env.REDIS_URL), opts);
} else {
  console.warn("REDIS_URL not set: login throttling is per process (in memory)");
  throttle = new MemoryLoginThrottle(opts);
}

// ── phase 7: payments (GAME_SPEC 3.6) ──
// TODO(GAME_SPEC 13): the real gateway adapter goes here, configured from .env.
let provider: PaymentProvider | null = null;
if (env.PAYMENT_PROVIDER === "mock") {
  provider = new MockPaymentProvider({
    secret: env.MOCK_PAYMENT_WEBHOOK_SECRET!,
    nodeEnv: env.NODE_ENV,
    toleranceSeconds: env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
  });
  console.warn("PAYMENT_PROVIDER=mock: top-ups are simulated (development only)");
}
let notifier: WalletNotifier;
if (env.REDIS_URL) notifier = new RedisWalletNotifier(new Redis(env.REDIS_URL));
else {
  console.warn("REDIS_URL not set: paid top-ups are not pushed to game servers");
  notifier = new MemoryWalletNotifier();
}
const prisma = createPrismaClient(env.DATABASE_URL);
const payments = new PaymentService(prisma, data, provider, notifier, env.SERVER_ID, Date.now, (msg, extra) =>
  console.warn(`[payments] ${msg}`, extra ?? ""),
);
// ── end phase 7 ──

const app = await buildApp({
  env,
  prisma,
  data,
  throttle,
  mailer: new ConsoleMailer(),
  payments,
  logger: true,
});
await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
