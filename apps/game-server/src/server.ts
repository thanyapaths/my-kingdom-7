import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { z } from "zod";
import { createPrismaClient } from "@mk7/db";
import { gameData } from "@mk7/shared";
import { createGameServer } from "./createServer.ts";
import { prismaJoinRepo } from "./repo.ts";
import { GameStore } from "./store.ts";
import { RatesService } from "./rates.ts";
import { subscribeWalletEvents } from "./walletEvents.ts"; // phase 7

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    GAME_PORT: z.coerce.number().int().default(2567),
    SERVER_ID: z.string().default("s1"),
    REDIS_URL: z.string().optional(),
  })
  .parse(process.env);

const log = (msg: string, extra?: Record<string, unknown>) => console.warn(`[game] ${msg}`, extra ?? "");
const data = gameData();
const prisma = createPrismaClient(env.DATABASE_URL);
const dataDir = new URL("../../../packages/shared/data/", import.meta.url);
const rates = new RatesService({
  ratesPath: fileURLToPath(new URL("rates.json", dataDir)),
  eventsPath: fileURLToPath(new URL("rate_events.json", dataDir)),
  timezone: data.bot.timezone,
  initial: { rates: data.rates, events: data.rateEvents },
  redis: env.REDIS_URL ? { pub: new Redis(env.REDIS_URL), sub: new Redis(env.REDIS_URL) } : undefined,
  log,
});
await rates.start();

const server = createGameServer(
  {
    secret: env.JWT_SECRET,
    serverId: env.SERVER_ID,
    repo: prismaJoinRepo(prisma),
    store: new GameStore(prisma, data),
    rates,
    log,
  },
  { courtJobs: true },
); // phase 6: court scheduled jobs
// phase 7: paid top-ups from the api-server reach the player's room over Redis.
if (env.REDIS_URL) await subscribeWalletEvents(new Redis(env.REDIS_URL), log);
else log("REDIS_URL not set: top-up notifications are not received");
await server.listen(env.GAME_PORT);
console.log(`game-server listening on ws://localhost:${env.GAME_PORT}`);
