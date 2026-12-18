import { gameData } from "@mk7/shared";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { buildApp } from "../src/app.ts";
import { MemoryLoginThrottle } from "../src/auth/throttle.ts";
import { MemoryMailer } from "../src/mailer.ts";
import type { Env } from "../src/env.ts";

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
  const app = await buildApp({ env: testEnv, prisma, data, throttle, mailer });
  return { app, prisma, mailer, clock };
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
