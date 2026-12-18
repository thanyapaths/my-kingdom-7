import { Redis } from "ioredis";
import { createPrismaClient } from "@mk7/db";
import { gameData } from "@mk7/shared";
import { buildApp } from "./app.ts";
import { loadEnv } from "./env.ts";
import { MemoryLoginThrottle, RedisLoginThrottle, type LoginThrottle } from "./auth/throttle.ts";
import { ConsoleMailer } from "./mailer.ts";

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

const app = await buildApp({
  env,
  prisma: createPrismaClient(env.DATABASE_URL),
  data,
  throttle,
  mailer: new ConsoleMailer(),
  logger: true,
});
await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
