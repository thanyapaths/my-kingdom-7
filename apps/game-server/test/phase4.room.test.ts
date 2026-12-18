import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@colyseus/sdk";
import type { Server } from "@colyseus/core";
import { signAccessToken } from "@mk7/shared/auth";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import {
  campPendingFor,
  campReward,
  gameData,
  serverDay,
  type BotMsg,
  type BotSettings,
  type CampMsg,
  type QuestsMsg,
} from "@mk7/shared";
import { createGameServer } from "../src/createServer.ts";
import { liveRooms } from "../src/rooms/WorldRoom.ts";
import { prismaJoinRepo } from "../src/repo.ts";
import { GameStore } from "../src/store.ts";
import { RatesService } from "../src/rates.ts";

const SECRET = "game-test-secret-that-is-long-enough!!";
const PORT = 27000 + Math.floor(Math.random() * 1000);
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const rates = new RatesService({
  ratesPath: "/nonexistent/rates.json",
  eventsPath: "/nonexistent/rate_events.json",
  timezone: "Asia/Bangkok",
  initial: { rates: data.rates, events: [] },
});
const H = 3_600_000;
/** The server clock the room uses for bot time and the camp. Tests move it; the client never can. */
let clock = Date.UTC(2026, 2, 10, 3); // 10:00 in Bangkok
const dropped: string[] = [];
let server: Server;

beforeAll(async () => {
  server = createGameServer({
    secret: SECRET,
    serverId: "s1",
    repo: prismaJoinRepo(prisma),
    store,
    rates,
    now: () => clock,
    campRng: () => 0, // every camp drop roll succeeds, so rewards are deterministic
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
  clock = Date.UTC(2026, 2, 10, 3);
  dropped.length = 0;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await wait(25);
  }
}

async function makePlayer(
  name: string,
  extra: {
    level?: number;
    lastLogoutAt?: Date | null;
    botTokensSeconds?: number;
    botLastGrantDay?: string;
  } = {},
) {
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
      level: extra.level ?? 10,
      zoneId: "test_plain",
      x: 0,
      z: 0,
      lastLogoutAt: extra.lastLogoutAt ?? null,
      botTokensSeconds: extra.botTokensSeconds ?? 0,
      botLastGrantDay: extra.botLastGrantDay ?? null,
    },
  });
  const token = await signAccessToken({ accountId: account.id, sessionId }, SECRET, 900);
  return { character, token };
}

async function join(p: { token: string; character: { id: string } }, options: Record<string, unknown> = {}) {
  const c = new Client(`http://localhost:${PORT}`);
  c.auth.token = p.token;
  const room = await c.joinOrCreate("zone:test_plain", { characterId: p.character.id, ...options });
  const got = {
    errors: [] as string[],
    bot: [] as BotMsg[],
    camp: [] as CampMsg[],
    quests: null as QuestsMsg | null,
    gains: 0,
  };
  room.onMessage("error", (m: { code: string }) => got.errors.push(m.code));
  room.onMessage("bot", (m: BotMsg) => got.bot.push(m));
  room.onMessage("camp", (m: CampMsg) => got.camp.push(m));
  room.onMessage("quests", (m: QuestsMsg) => (got.quests = m));
  room.onMessage("gain", () => got.gains++);
  for (const t of ["me", "skills", "progress", "inventory", "rateEvents", "fx", "loot"])
    room.onMessage(t, () => {});
  await until(() => got.bot.length > 0 && got.camp.length > 0);
  return { room, got };
}

const lastBot = (got: { bot: BotMsg[] }) => got.bot.at(-1)!;
const serverPlayer = (characterId: string) => {
  for (const r of liveRooms)
    for (const p of r.world.players.values()) if (p.characterId === characterId) return p;
  throw new Error("player not in any room");
};

const settings: BotSettings = {
  huntRadius: 15,
  targetMonsterIds: ["wild_boar"],
  skillOrder: ["recruit_basic_slash"],
  useHpPotionBelow: 0.4,
  useMpPotionBelow: 0.2,
  keepGrades: ["blue", "purple", "gold"],
  returnWhenBagFull: true,
};

/** The reward the server must compute for (logoutAt → now) at level 10, tier 0, with the same RNG and rates. */
function expectedPending(logoutAt: number, now: number) {
  const r = (k: "exp" | "qi" | "silver") => rates.multiplier(k, "test_plain", 10);
  const reward = campReward(data.camp, data.config.exp, 10, 0, logoutAt, now, () => 0, data.camp.capHours, {
    exp: r("exp"),
    qi: r("qi"),
    silver: r("silver"),
  });
  return campPendingFor(data.camp, reward, logoutAt, now);
}

describe("phase 4 pass criterion: the client's clock cannot change the AFK reward", () => {
  it("a client sending its own times gets exactly the reward of one that does not", async () => {
    const logoutAt = new Date(clock - 3 * H);
    const honest = await makePlayer("Honest", { lastLogoutAt: logoutAt });
    const cheat = await makePlayer("Cheat", { lastLogoutAt: logoutAt });
    const a = await join(honest);
    // Forged client times in the join options are ignored (JoinOptions carries only the character id).
    const b = await join(cheat, {
      clientNow: clock + 100 * H,
      now: clock + 100 * H,
      logoutAt: clock - 30 * H,
      lastLogoutAt: new Date(clock - 30 * H).toISOString(),
    });
    const expected = expectedPending(logoutAt.getTime(), clock)!;
    expect(a.got.camp[0]!.pending).toEqual(expected);
    expect(b.got.camp[0]!.pending).toEqual(expected);
    expect(expected.elapsedSeconds).toBe(3 * 3600);

    // claimCamp takes no fields: one carrying client times is dropped and logged, never trusted.
    b.room.send("claimCamp", { clientNow: clock + 100 * H, elapsedSeconds: 999_999 });
    await until(() => dropped.some((d) => d.includes("claimCamp")));
    expect(b.got.camp).toHaveLength(1);
    a.room.send("claimCamp", {});
    b.room.send("claimCamp", {});
    await until(() => a.got.camp.length === 2 && b.got.camp.length === 2);
    expect(a.got.camp[1]!.pending).toBeNull();
    expect(b.got.camp[1]!.pending).toBeNull();
    await a.room.leave();
    await b.room.leave();
    await wait(150);

    const summary = async (id: string) => {
      const c = await prisma.character.findUniqueOrThrow({ where: { id } });
      const w = await prisma.wallet.findUnique({ where: { characterId: id } });
      const items = await prisma.itemInstance.findMany({
        where: { ownerId: id },
        orderBy: { itemDefId: "asc" },
      });
      const ledger = await prisma.currencyLedger.findMany({
        where: { characterId: id },
        orderBy: { createdAt: "asc" },
      });
      return {
        level: c.level,
        exp: c.exp,
        qi: c.qi,
        silver: w?.silver,
        items: items.map((i) => [i.itemDefId, i.qty]),
        ledger: ledger.map((l) => [l.currency, l.reason, l.delta]),
      };
    };
    const sa = await summary(honest.character.id);
    expect(await summary(cheat.character.id)).toEqual(sa);
    expect(Number(sa.silver)).toBe(expected.silver);
    expect(Number(sa.qi)).toBe(expected.qi);
  });

  it("the reward follows the server clock only", async () => {
    const logoutAt = new Date(clock - 3 * H);
    const p = await makePlayer("Clock", { lastLogoutAt: logoutAt });
    clock += H; // the server's time moves on: 4 h offline now
    const { got } = await join(p, { clientNow: logoutAt.getTime() + 60_000 });
    expect(got.camp[0]!.pending).toEqual(expectedPending(logoutAt.getTime(), clock));
    expect(got.camp[0]!.pending!.elapsedSeconds).toBe(4 * 3600);
  });
});

describe("phase 4 pass criterion: the 12 h cap", () => {
  it("3 h offline → the 3 h reward; 30 h offline → exactly the 12 h reward, capped", async () => {
    const three = await makePlayer("Three", { lastLogoutAt: new Date(clock - 3 * H) });
    const thirty = await makePlayer("Thirty", { lastLogoutAt: new Date(clock - 30 * H) });
    const a = await join(three);
    const b = await join(thirty);
    expect(a.got.camp[0]!.pending).toMatchObject({ elapsedSeconds: 3 * 3600, capped: false, capHours: 12 });
    const p30 = b.got.camp[0]!.pending!;
    expect(p30).toMatchObject({ elapsedSeconds: 12 * 3600, capped: true, capHours: 12 });
    const twelve = expectedPending(clock - 12 * H, clock)!;
    expect({ exp: p30.exp, qi: p30.qi, silver: p30.silver, items: p30.items }).toEqual({
      exp: twelve.exp,
      qi: twelve.qi,
      silver: twelve.silver,
      items: twelve.items,
    });
    const p3 = a.got.camp[0]!.pending!;
    expect(p3).toEqual(expectedPending(clock - 3 * H, clock));
    // 12 h is four times 3 h (up to rounding of each amount).
    expect(Math.abs(p30.exp - 4 * p3.exp)).toBeLessThanOrEqual(4);
    expect(Math.abs(p30.qi - 4 * p3.qi)).toBeLessThanOrEqual(4);
  });
});

describe("claiming the camp reward", () => {
  it("repeated claims and a reconnect grant it once; the ledger matches", async () => {
    const p = await makePlayer("Claim", { lastLogoutAt: new Date(clock - 5 * H) });
    const first = await join(p);
    const pending = first.got.camp[0]!.pending!;
    expect(pending.silver).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) first.room.send("claimCamp", {});
    await until(() => first.got.errors.length === 2 && first.got.camp.length === 2);
    expect(first.got.errors).toEqual(["nothing_to_claim", "nothing_to_claim"]);
    await until(() => first.got.gains === 1);
    await first.room.leave();
    await wait(150);
    // Reconnect at once: no new offline time, nothing to claim.
    const second = await join(p);
    expect(second.got.camp[0]!.pending).toBeNull();
    second.room.send("claimCamp", {});
    await until(() => second.got.errors.length === 1);
    expect(second.got.errors).toEqual(["nothing_to_claim"]);
    await second.room.leave();
    await wait(150);
    const rows = await prisma.currencyLedger.findMany({
      where: { characterId: p.character.id, reason: "camp_reward" },
    });
    expect(rows.map((r) => Number(r.delta))).toEqual([pending.silver]);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { characterId: p.character.id } });
    expect(Number(wallet.silver)).toBe(pending.silver);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.campPending).toBeNull();
    expect(Number(c.qi)).toBe(pending.qi);
  });

  it("leaving starts the camp with the server time; a short break gives nothing", async () => {
    const p = await makePlayer("Leaver");
    const a = await join(p);
    expect(a.got.camp[0]).toEqual({
      pending: null,
      campTier: 0,
      nextUpgradeCost: data.camp.tierUpgradeCost[0],
    });
    await a.room.leave();
    await wait(150);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.lastLogoutAt?.getTime()).toBe(clock);
    clock += 2 * H;
    const b = await join(p);
    expect(b.got.camp[0]!.pending).toMatchObject({ logoutAt: clock - 2 * H, elapsedSeconds: 7200 });
  });
});

describe("edict tokens and the bot over the network", () => {
  it("daily grant on join, once per server day, and again at rollover while online", async () => {
    // 23:59:58 in Bangkok.
    clock = Date.UTC(2026, 2, 10, 16, 59, 58);
    const p = await makePlayer("Daily");
    const a = await join(p);
    expect(lastBot(a.got)).toMatchObject({
      storedSeconds: data.bot.dailyFreeSeconds,
      active: false,
      settings: null,
      maxStoredSeconds: data.bot.maxStoredSeconds,
      gainMultiplier: data.bot.expQiMultiplier,
    });
    await a.room.leave();
    await wait(100);
    const again = await join(p);
    expect(lastBot(again.got).storedSeconds).toBe(data.bot.dailyFreeSeconds);
    clock += 5000; // past midnight on the server
    await until(() => lastBot(again.got).storedSeconds === 2 * data.bot.dailyFreeSeconds);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.botLastGrantDay).toBe(serverDay(clock, data.bot.timezone));
    expect(c.botTokensSeconds).toBe(2 * data.bot.dailyFreeSeconds);
  });

  it("buyBotTime: two per day, refused at the limit, silver ledgered", async () => {
    const p = await makePlayer("Buyer", {
      botTokensSeconds: 0,
      botLastGrantDay: serverDay(clock, data.bot.timezone),
    });
    await store.tx(p.character.id, (tx) => store.addSilver(tx, p.character.id, 2000, "test_setup"));
    const { room, got } = await join(p);
    for (let i = 0; i < 3; i++) room.send("buyBotTime", {});
    await until(() => got.errors.length === 1 && lastBot(got).purchasesToday === 2);
    expect(got.errors).toEqual(["bot_purchase_limit"]);
    expect(lastBot(got).storedSeconds).toBe(2 * data.bot.purchase.seconds);
    const rows = await prisma.currencyLedger.findMany({
      where: { characterId: p.character.id, reason: "bot_time_purchase" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => [r.currency, Number(r.delta)])).toEqual([
      ["silver", -500],
      ["bot_seconds", 3600],
      ["silver", -500],
      ["bot_seconds", 3600],
    ]);
  });

  it("setBotSettings checks ids against data and the character, and completes tut_05", async () => {
    const p = await makePlayer("Setup", { level: 5 });
    for (const q of ["tut_01", "tut_02", "tut_03", "tut_04"])
      await prisma.questProgress.create({
        data: {
          characterId: p.character.id,
          questId: q,
          status: "completed",
          progress: { counts: [9, 9], seen: [] },
        },
      });
    await prisma.questProgress.create({
      data: { characterId: p.character.id, questId: "tut_05", progress: { counts: [0], seen: [] } },
    });
    const { room, got } = await join(p);
    room.send("botStart", {});
    await until(() => got.errors.length === 1);
    expect(got.errors).toEqual(["bot_no_settings"]);
    room.send("setBotSettings", { settings: { ...settings, targetMonsterIds: ["dragon_of_nowhere"] } });
    room.send("setBotSettings", { settings: { ...settings, skillOrder: ["no_such_skill"] } });
    // A real skill the character has not learned.
    room.send("setBotSettings", { settings: { ...settings, skillOrder: ["taoist_thunder_talisman"] } });
    await until(() => got.errors.length === 4);
    expect(got.errors.slice(1)).toEqual(["unknown_monster", "unknown_skill", "unknown_skill"]);
    // Outside the schema (radius 100): dropped and logged.
    room.send("setBotSettings", { settings: { ...settings, huntRadius: 100 } });
    await until(() => dropped.some((d) => d.includes("setBotSettings")));
    expect(got.bot).toHaveLength(1);
    expect(got.quests!.active.find((q) => q.questId === "tut_05")!.complete).toBe(false);

    room.send("setBotSettings", { settings });
    await until(() => got.bot.length === 2);
    expect(lastBot(got).settings).toEqual(settings);
    await until(() => got.quests!.active.find((q) => q.questId === "tut_05")!.complete);
    await wait(100);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.botSettings).toEqual(settings);
    const q = await prisma.questProgress.findUniqueOrThrow({
      where: { characterId_questId: { characterId: p.character.id, questId: "tut_05" } },
    });
    expect(q.progress).toMatchObject({ counts: [1] });
  });

  it("tokens drain by the server clock while active, the bot stops at 0; 0.8 gains only while active", async () => {
    const p = await makePlayer("Runner", {
      botTokensSeconds: 10,
      botLastGrantDay: serverDay(clock, data.bot.timezone),
    });
    const { room, got } = await join(p);
    room.send("setBotSettings", { settings });
    await until(() => lastBot(got).settings !== null);
    expect(serverPlayer(p.character.id).gainMultiplier).toBe(1);

    room.send("botStart", {});
    await until(() => lastBot(got).active);
    expect(serverPlayer(p.character.id).gainMultiplier).toBe(data.bot.expQiMultiplier);
    clock += 4000;
    await wait(100);
    room.send("botStop", {});
    await until(() => !lastBot(got).active);
    expect(lastBot(got)).toMatchObject({ storedSeconds: 6, active: false });
    expect(lastBot(got).stoppedReason).toBeUndefined();
    expect(serverPlayer(p.character.id).gainMultiplier).toBe(1);

    room.send("botStart", {});
    await until(() => lastBot(got).active);
    clock += 60_000; // far more than the 6 s left
    await until(() => !lastBot(got).active);
    expect(lastBot(got)).toMatchObject({ storedSeconds: 0, active: false, stoppedReason: "tokens" });
    expect(serverPlayer(p.character.id).gainMultiplier).toBe(1);
    room.send("botStart", {});
    await until(() => got.errors.length === 1);
    expect(got.errors).toEqual(["bot_no_time"]);
    await wait(100);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.botTokensSeconds).toBe(0);
    const use = await prisma.currencyLedger.findMany({
      where: { characterId: p.character.id, currency: "bot_seconds", reason: "bot_use" },
      orderBy: { createdAt: "asc" },
    });
    expect(use.map((r) => Number(r.delta))).toEqual([-4, -6]);
  });

  it("logging in again while the bot runs does not give back the time already used", async () => {
    const p = await makePlayer("Twice", {
      botTokensSeconds: 1000,
      botLastGrantDay: serverDay(clock, data.bot.timezone),
    });
    const first = await join(p);
    first.room.send("setBotSettings", { settings });
    await until(() => lastBot(first.got).settings !== null);
    first.room.send("botStart", {});
    await until(() => lastBot(first.got).active);
    clock += 100_000;
    const second = await join(p);
    expect(lastBot(second.got)).toMatchObject({ storedSeconds: 900, active: false });
    await second.room.leave();
    await wait(150);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.botTokensSeconds).toBe(900);
  });

  it("the bot stops when the player dies and when the player leaves (time used is ledgered)", async () => {
    const p = await makePlayer("Mortal", {
      botTokensSeconds: 1000,
      botLastGrantDay: serverDay(clock, data.bot.timezone),
    });
    const { room, got } = await join(p);
    room.send("setBotSettings", { settings });
    await until(() => lastBot(got).settings !== null);
    room.send("botStart", {});
    await until(() => lastBot(got).active);
    clock += 3000;
    const sp = serverPlayer(p.character.id);
    for (const r of liveRooms) if (r.world.players.has(sp.id)) r.world.damagePlayer(sp, 1e9, false, "test");
    await until(() => !lastBot(got).active);
    expect(lastBot(got).stoppedReason).toBe("dead");
    room.send("botStart", {});
    await until(() => got.errors.length === 1);
    expect(got.errors).toEqual(["dead"]);
    await room.leave();
    await wait(150);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: p.character.id } });
    expect(c.botTokensSeconds).toBe(997);
  });
});
