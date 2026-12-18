import { z } from "zod";
import { createPrismaClient } from "@mk7/db";
import { createGameServer } from "./createServer.ts";
import { prismaJoinRepo, prismaSavePosition } from "./repo.ts";

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    GAME_PORT: z.coerce.number().int().default(2567),
    SERVER_ID: z.string().default("s1"),
  })
  .parse(process.env);

const prisma = createPrismaClient(env.DATABASE_URL);
const server = createGameServer({
  secret: env.JWT_SECRET,
  serverId: env.SERVER_ID,
  repo: prismaJoinRepo(prisma),
  savePosition: prismaSavePosition(prisma),
  log: (msg, extra) => console.warn(`[game] ${msg}`, extra ?? ""),
});
await server.listen(env.GAME_PORT);
console.log(`game-server listening on ws://localhost:${env.GAME_PORT}`);
