import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import {
  gameData,
  serverDay,
  addDays,
  type BotMsg,
  type FollowersMsg,
  type MallMsg,
  type MallResultMsg,
  type TopupCreditedMsg,
  type WalletMsg,
} from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";
import { liveRooms } from "../src/rooms/WorldRoom.ts";
import { Redis } from "ioredis";
import { WALLET_CHANNEL } from "@mk7/shared";
import { dispatchWalletEvent, subscribeWalletEvents } from "../src/walletEvents.ts";

/** Phase 7 over the WebSocket: Item Mall purchases (idempotent), the monthly claim and top-up notifications. */
const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 31000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const log: string[] = [];
let server: Server;

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    log: (msg, extra) => log.push(`${msg} ${String(extra?.type ?? "")}`),
  });
  await server.listen(PORT);
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(prisma);
  log.length = 0;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

async function makePlayer(name: string, jade = 0) {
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
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  if (jade) await prisma.wallet.create({ data: { characterId: character.id, jade: BigInt(jade) } });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

async function join(p: { token: string; character: { id: string } }) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room = await c.joinOrCreate("zone:test_plain", { characterId: p.character.id });
  const got = {
    errors: [] as string[],
    wallet: [] as WalletMsg[],
    mall: [] as MallMsg[],
    results: [] as MallResultMsg[],
    credited: [] as TopupCreditedMsg[],
    followers: [] as FollowersMsg[],
    bot: [] as BotMsg[],
    claimed: [] as { amount: number; day: string }[],
    boost: [] as { until: number; multiplier: number }[],
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("wallet", (m: WalletMsg) => got.wallet.push(m));
  room.onMessage("mall", (m: MallMsg) => got.mall.push(m));
  room.onMessage("mallResult", (m: MallResultMsg) => got.results.push(m));
  room.onMessage("topupCredited", (m: TopupCreditedMsg) => got.credited.push(m));
  room.onMessage("followers", (m: FollowersMsg) => got.followers.push(m));
  room.onMessage("bot", (m: BotMsg) => got.bot.push(m));
  room.onMessage("monthlyClaimed", (m: { amount: number; day: string }) => got.claimed.push(m));
  room.onMessage("expBoost", (m: { until: number; multiplier: number }) => got.boost.push(m));
  for (const t of ["me", "skills", "progress", "inventory", "rateEvents", "fx", "loot", "camp", "quests"])
    room.onMessage(t, () => {});
  for (const t of ["npc", "gain", "mallFailed", "crafting", "followerEvent"]) room.onMessage(t, () => {});
  await until(() => got.wallet.length > 0 && got.followers.length > 0);
  return { room, got };
}

describe("Item Mall over the WebSocket", () => {
  it("rapid repeats of one idempotency key charge once and every reply carries the original purchase", async () => {
    const p = await makePlayer("Buyer", 1000);
    const { room, got } = await join(p);
    expect(got.wallet.at(-1)).toEqual({ jade: 1000, boundJade: 0 });
    const msg = { productId: "summon_ticket_1", quantity: 1, idempotencyKey: "click-0001", pay: "jade" };
    for (let i = 0; i < 5; i++) room.send("mallBuy", msg);
    await until(() => got.results.length === 5);
    expect(new Set(got.results.map((r) => r.purchaseId)).size).toBe(1);
    expect(got.results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(got.results.every((r) => r.price === 150 && r.productId === "summon_ticket_1")).toBe(true);
    await until(() => got.wallet.at(-1)?.jade === 850);
    const w = await prisma.wallet.findUniqueOrThrow({ where: { characterId: p.character.id } });
    expect(w.jade).toBe(850n);
    // The barracks window sees the new balance too.
    await until(() => got.followers.at(-1)?.jade === 850);
    await room.leave();
  });

  it("bot time from the mall reaches the edict balance in the room", async () => {
    const p = await makePlayer("Botter", 1000);
    const { room, got } = await join(p);
    await until(() => got.bot.length > 0);
    const before = got.bot.at(-1)!.storedSeconds;
    room.send("mallBuy", {
      productId: "edict_tokens_2h",
      quantity: 1,
      idempotencyKey: "bot-0001",
      pay: "jade",
    });
    await until(() => (got.bot.at(-1)?.storedSeconds ?? 0) >= before + 7200);
    await room.leave();
  });

  it("errors come back as codes and malformed purchases are dropped", async () => {
    const p = await makePlayer("Poor", 10);
    const { room, got } = await join(p);
    room.send("mallBuy", {
      productId: "summon_ticket_1",
      quantity: 1,
      idempotencyKey: "poor-0001",
      pay: "jade",
    });
    await until(() => got.errors.includes("not_enough_jade"));
    room.send("mallBuy", {
      productId: "summon_ticket_1",
      quantity: 1,
      idempotencyKey: "bad key!",
      pay: "jade",
    });
    room.send("mallBuy", {
      productId: "summon_ticket_1",
      quantity: 0,
      idempotencyKey: "zero-0001",
      pay: "jade",
    });
    room.send("mallBuy", {
      productId: "summon_ticket_1",
      quantity: 1,
      idempotencyKey: "pay-00001",
      pay: "silver",
    });
    await until(() => log.filter((l) => l.startsWith("dropped malformed message")).length === 3);
    room.send("mallOpen", {});
    await until(() => got.mall.length > 0);
    expect(got.mall.at(-1)).toMatchObject({ wallet: { jade: 10, boundJade: 0 }, monthly: null });
    await room.leave();
  });

  it("claims the monthly package once per day", async () => {
    const p = await makePlayer("Noble");
    const today = serverDay(Date.now(), "Asia/Bangkok");
    await prisma.monthlyPass.create({
      data: {
        characterId: p.character.id,
        startDay: today,
        endDay: addDays(today, 29),
        boundJadePerDay: 100,
      },
    });
    const { room, got } = await join(p);
    room.send("claimMonthly", {});
    room.send("claimMonthly", {});
    await until(() => got.claimed.length === 1 && got.errors.includes("monthly_claimed"));
    await until(() => got.wallet.at(-1)?.boundJade === 100);
    await until(() => got.mall.at(-1)?.monthly?.claimedToday === true);
    await room.leave();
  });

  it("a credited top-up is pushed to the player's room", async () => {
    const p = await makePlayer("Payer");
    const { room, got } = await join(p);
    // What the api-server webhook commits, then publishes on Redis.
    await prisma.wallet.upsert({
      where: { characterId: p.character.id },
      create: { characterId: p.character.id, jade: 120n },
      update: { jade: 120n },
    });
    const ev = {
      characterId: p.character.id,
      kind: "topup" as const,
      orderId: crypto.randomUUID(),
      packageId: "jade_60",
      jade: 60,
      bonusJade: 60,
      monthly: false,
    };
    expect(await dispatchWalletEvent(ev)).toBe(true);
    await until(() => got.credited.length === 1);
    expect(got.credited[0]).toEqual({
      orderId: ev.orderId,
      packageId: "jade_60",
      jade: 60,
      bonusJade: 60,
      monthly: false,
    });
    await until(() => got.wallet.at(-1)?.jade === 120);
    await until(() => got.followers.at(-1)?.jade === 120);
    // Characters that are not online here are ignored.
    expect(await dispatchWalletEvent({ ...ev, characterId: crypto.randomUUID() })).toBe(false);
    await room.leave();
  });

  it.skipIf(!process.env.REDIS_URL)("receives the api-server's Redis publish (wallet channel)", async () => {
    const sub = new Redis(process.env.REDIS_URL!);
    const pub = new Redis(process.env.REDIS_URL!);
    try {
      await subscribeWalletEvents(sub);
      const p = await makePlayer("Remote");
      const { room, got } = await join(p);
      await pub.publish(WALLET_CHANNEL, "not json");
      const ev = {
        characterId: p.character.id,
        kind: "topup",
        orderId: crypto.randomUUID(),
        packageId: "monthly_stipend",
        jade: 0,
        bonusJade: 0,
        monthly: true,
      };
      await pub.publish(WALLET_CHANNEL, JSON.stringify(ev));
      await until(() => got.credited.length === 1);
      expect(got.credited[0]).toMatchObject({ packageId: "monthly_stipend", monthly: true });
      await room.leave();
    } finally {
      sub.disconnect();
      pub.disconnect();
    }
  });

  it("the EXP elixir boosts kill EXP in the room", async () => {
    const p = await makePlayer("Scholar", 1000);
    const { room, got } = await join(p);
    room.send("mallBuy", { productId: "exp_elixir", quantity: 1, idempotencyKey: "elixir-001", pay: "jade" });
    await until(() => got.results.length === 1);
    const it = await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: p.character.id, itemDefId: "exp_elixir" },
    });
    room.send("useItem", { itemId: it.id });
    await until(() => got.boost.length === 1);
    expect(got.boost[0]!.multiplier).toBe(1.5);
    const live = [...liveRooms].find((r) => r.zone.def.id === "test_plain")!;
    expect(live.mall.expMultiplier(p.character.id)).toBe(1.5);
    expect(live.mall.expMultiplier(p.character.id, got.boost[0]!.until)).toBe(1);
    expect(
      await prisma.itemInstance.count({ where: { ownerId: p.character.id, itemDefId: "exp_elixir" } }),
    ).toBe(0);
    await room.leave();
  });

  it("an Insight Pill ×10 multiplies kill EXP and its boost comes back on the next login", async () => {
    const p = await makePlayer("Sage", 1000);
    const first = await join(p);
    first.room.send("mallBuy", {
      productId: "exp_boost_x10",
      quantity: 1,
      idempotencyKey: "pill-x10-01",
      pay: "jade",
    });
    await until(() => first.got.results.length === 1);
    const it = await prisma.itemInstance.findFirstOrThrow({
      where: { ownerId: p.character.id, itemDefId: "exp_boost_x10" },
    });
    first.room.send("useItem", { itemId: it.id });
    await until(() => first.got.boost.length === 1);
    expect(first.got.boost[0]).toMatchObject({ multiplier: 10 });
    expect(first.got.boost[0]).not.toHaveProperty("resumed");
    const live = [...liveRooms].find((r) => r.zone.def.id === "test_plain")!;
    expect(live.mall.expMultiplier(p.character.id)).toBe(10);
    await first.room.leave();

    const again = await join(p);
    await until(() => again.got.boost.length === 1);
    expect(again.got.boost[0]).toEqual({ ...first.got.boost[0], resumed: true });
    await again.room.leave();
  });
});
