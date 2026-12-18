import { randomBytes } from "node:crypto";
import { gameData } from "@mk7/shared";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { buildApp } from "../src/app.ts";
import { MemoryLoginThrottle } from "../src/auth/throttle.ts";
import { MemoryMailer } from "../src/mailer.ts";
import type { Env } from "../src/env.ts";
// phase 7: payments
import { MockPaymentProvider } from "../src/payments/mock.ts";
import { MemoryWalletNotifier } from "../src/payments/notify.ts";
import { PaymentService } from "../src/payments/service.ts";

export const testEnv: Env = {
  NODE_ENV: "test",
  DATABASE_URL: process.env.DATABASE_URL ?? "",
  JWT_SECRET: "test-secret-that-is-definitely-long-enough",
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_DAYS: 30,
  PASSWORD_RESET_TTL_MINUTES: 30,
  API_PORT: 0,
  SERVER_ID: "s1",
  CORS_ORIGIN: "http://localhost:5173",
  PUBLIC_CLIENT_URL: "http://localhost:5173",
  // phase 7: a random per-run webhook secret (never a committed one).
  PAYMENT_PROVIDER: "mock",
  MOCK_PAYMENT_WEBHOOK_SECRET: randomBytes(32).toString("hex"),
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: 300,
};

export async function makeApp() {
  const prisma = testPrisma();
  await resetDb(prisma);
  const data = gameData();
  const mailer = new MemoryMailer();
  let now = Date.now();
  const clock = {
    advance: (ms: number) => {
      now += ms;
    },
  };
  const throttle = new MemoryLoginThrottle(
    {
      maxFailures: data.config.auth.maxFailedLogins,
      windowSeconds: data.config.auth.failedLoginWindowMinutes * 60,
    },
    () => now,
  );
  // phase 7: mock gateway + payment service on the same movable clock.
  const provider = new MockPaymentProvider({
    secret: testEnv.MOCK_PAYMENT_WEBHOOK_SECRET!,
    nodeEnv: testEnv.NODE_ENV,
    toleranceSeconds: testEnv.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    now: () => now,
  });
  const notifier = new MemoryWalletNotifier();
  const payments = new PaymentService(prisma, data, provider, notifier, testEnv.SERVER_ID, () => now);
  const app = await buildApp({ env: testEnv, prisma, data, throttle, mailer, payments });
  return { app, prisma, mailer, clock, provider, notifier, payments, data };
}

export const PASSWORD = "correct-horse-battery";

export async function register(
  app: Awaited<ReturnType<typeof makeApp>>["app"],
  email = "player@example.com",
) {
  const res = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { email, password: PASSWORD, acceptTerms: true },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  return res.json() as { accessToken: string; refreshToken: string };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
