import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, type ShopDoneMsg } from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 28000 + Math.floor(Math.random() * 1000);
const ZONE = "changan_outskirts";
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const dropped: string[] = [];
let server: Server;

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    log: (msg, extra) => dropped.push(`${msg} ${String(extra?.type ?? "")}`),
  });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(prisma);
  dropped.length = 0;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

/** A character standing next to the camp blacksmith (-10, 44) and merchant (-6, 41) unless placed elsewhere. */
async function makePlayer(name: string, at = { x: -10, z: 46 }) {
  const sessionId = crypto.randomUUID();
  const account = await prisma.account.create({
    data: {
      email: `${name}@example.com`,
      passwordHash: "x",
      termsAcceptedAt: new Date(),
      activeSessionId: sessionId,
    },
  });
  const character = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      level: 20,
      zoneId: ZONE,
      x: at.x,
      z: at.z,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

interface Got {
  errors: string[];
  done: ShopDoneMsg[];
  inventory: { items: { id: string; itemDefId: string; qty: number; location: string }[]; silver: number }[];
}

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room: Room = await c.joinOrCreate(`zone:${ZONE}`, { characterId: p.character.id });
  const got: Got = { errors: [], done: [], inventory: [] };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("shopDone", (m: ShopDoneMsg) => got.done.push(m));
  room.onMessage("inventory", (m: Got["inventory"][number]) => got.inventory.push(m));
  for (const t of [
    "me",
    "npc",
    "crafting",
    "skills",
    "progress",
    "quests",
    "bot",
    "camp",
    "rateEvents",
    "fx",
    "loot",
    "gain",
  ])
    room.onMessage(t, () => {});
  await until(() => got.inventory.length > 0);
  return { room, got };
}

const where = (id: string, itemDefId: string) =>
  prisma.itemInstance.findMany({ where: { ownerId: id, itemDefId }, orderBy: { location: "asc" } });

describe("NPC shop over the network", () => {
  it("sells several stacks at once and buys one back, with a shopDone for each", async () => {
    const p = await makePlayer("Seller");
    const id = p.character.id;
    await store.grant(
      id,
      {
        items: [
          { itemId: "hp_potion_small", qty: 4 },
          { itemId: "wooden_sword", qty: 1 },
        ],
      },
      "test",
    );
    const { room, got } = await join(p);
    const potions = (await where(id, "hp_potion_small"))[0]!;
    const sword = (await where(id, "wooden_sword"))[0]!;
    room.send("sellMany", {
      items: [
        { itemId: potions.id, qty: 4 },
        { itemId: sword.id, qty: 1 },
      ],
    });
    await until(() => got.done.length === 1);
    expect(got.done[0]).toEqual({ kind: "sell", silver: 4 * 2 + 5, count: 2 });
    await until(() => got.inventory.at(-1)!.items.filter((i) => i.location === "buyback").length === 2);
    expect(got.inventory.at(-1)!.silver).toBe(13);

    room.send("buyback", { itemId: sword.id });
    await until(() => got.done.length === 2);
    expect(got.done[1]).toEqual({ kind: "buyback", silver: -5, count: 1 });
    expect((await where(id, "wooden_sword")).map((i) => i.location)).toEqual(["bag"]);
    expect(got.errors).toEqual([]);
    await room.leave();
  });

  it("spamming buy-back returns the item once and charges once", async () => {
    const p = await makePlayer("Spammer");
    const id = p.character.id;
    await store.grant(id, { items: [{ itemId: "wooden_sword", qty: 1 }], silver: 100 }, "test");
    const { room, got } = await join(p);
    const sword = (await where(id, "wooden_sword"))[0]!;
    room.send("sell", { itemId: sword.id, qty: 1 });
    await until(() => got.done.length === 1);
    for (let i = 0; i < 10; i++) room.send("buyback", { itemId: sword.id });
    await until(() => got.done.length + got.errors.length >= 11);
    expect(got.done.filter((d) => d.kind === "buyback")).toHaveLength(1);
    expect(got.errors.every((e) => e === "not_in_buyback")).toBe(true);
    expect(await where(id, "wooden_sword")).toHaveLength(1);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { characterId: id } });
    expect(Number(wallet.silver)).toBe(100);
    await room.leave();
  });

  it("selling and buy-back away from a shop are refused; bad payloads are dropped", async () => {
    const p = await makePlayer("Far", { x: 3, z: 10 });
    const id = p.character.id;
    await store.grant(id, { items: [{ itemId: "wooden_sword", qty: 1 }] }, "test");
    const { room, got } = await join(p);
    const sword = (await where(id, "wooden_sword"))[0]!;
    room.send("sellMany", { items: [{ itemId: sword.id, qty: 1 }] });
    room.send("buyback", { itemId: sword.id });
    await until(() => got.errors.length === 2);
    expect(got.errors).toEqual(["too_far", "too_far"]);
    room.send("sellMany", { items: [] });
    room.send("buyback", { itemId: "not-a-uuid" });
    await until(() => dropped.length >= 2);
    expect((await where(id, "wooden_sword"))[0]!.location).toBe("bag");
    await room.leave();
  });
});
