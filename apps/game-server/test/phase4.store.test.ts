import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, seededRng, serverDay } from "@mk7/shared";
import { GameStore } from "../src/store.ts";
import { ProgressStore } from "../src/progress.ts";
import { AfkStore } from "../src/afk.ts";
import { loadZone, type Zone } from "../src/zones.ts";
import { World } from "../src/sim/world.ts";

const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const progress = new ProgressStore(prisma, store, data);
const afk = new AfkStore(store, data);
const bot = data.bot;
const H = 3_600_000;
// 2026-03-10 10:00 in Bangkok (03:00 UTC): far from a day boundary.
const T0 = Date.UTC(2026, 2, 10, 3);
const noRates = { rng: () => 0.5, rate: () => 1 };

let characterId: string;
beforeEach(async () => {
  await resetDb(prisma);
  const account = await prisma.account.create({
    data: { email: "afk@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  const c = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name: "Afk",
      stats: data.config.character.startingStats,
      level: 10,
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  characterId = c.id;
});

const character = () => prisma.character.findUniqueOrThrow({ where: { id: characterId } });
const ledger = (currency: "silver" | "bot_seconds", reason?: string) =>
  prisma.currencyLedger.findMany({
    where: { characterId, currency, ...(reason ? { reason } : {}) },
    orderBy: { createdAt: "asc" },
  });
async function silver(n: number) {
  await store.tx(characterId, (tx) => store.addSilver(tx, characterId, n, "test_setup"));
}

describe("edict tokens (GAME_SPEC 3.3)", () => {
  it("grants the free daily time once per server day, ledgered, and never above 12 h", async () => {
    const first = await afk.login(characterId, { now: T0, ...noRates });
    expect(first.grantedSeconds).toBe(bot.dailyFreeSeconds);
    expect(first.bot.storedSeconds).toBe(bot.dailyFreeSeconds);
    expect(first.bot.lastGrantDay).toBe(serverDay(T0, bot.timezone));
    // Same server day: nothing more, however often the player logs in.
    const again = await afk.login(characterId, { now: T0 + 5 * H, ...noRates });
    expect(again.grantedSeconds).toBe(0);
    expect(again.bot.storedSeconds).toBe(bot.dailyFreeSeconds);
    // Next day: +4 h.
    expect((await afk.dailyGrant(characterId, T0 + 24 * H)).granted).toBe(bot.dailyFreeSeconds);
    expect((await afk.dailyGrant(characterId, T0 + 24 * H + 60_000)).granted).toBe(0);
    // Five days later the stored time stops at the cap.
    const later = await afk.login(characterId, { now: T0 + 6 * 24 * H, ...noRates });
    expect(later.bot.storedSeconds).toBe(bot.maxStoredSeconds);
    const rows = await ledger("bot_seconds", "bot_daily");
    expect(rows.map((r) => Number(r.delta))).toEqual([14_400, 14_400, 14_400]);
    expect(Number(rows.at(-1)!.balanceAfter)).toBe(bot.maxStoredSeconds);
    expect((await character()).botTokensSeconds).toBe(bot.maxStoredSeconds);
  });

  it("purchases: silver and time in one ledgered transaction, limited per day, refused past the cap", async () => {
    await silver(5000);
    await prisma.character.update({
      where: { id: characterId },
      data: { botTokensSeconds: 0, botLastGrantDay: serverDay(T0, bot.timezone) },
    });
    for (let i = 1; i <= bot.purchase.maxPerDay; i++) {
      const r = await afk.buyBotTime(characterId, T0);
      expect(r).toEqual({
        ok: true,
        value: { added: bot.purchase.seconds, purchasesToday: i, day: serverDay(T0, bot.timezone) },
      });
    }
    expect(await afk.buyBotTime(characterId, T0 + H)).toEqual({ ok: false, reason: "bot_purchase_limit" });
    const spent = await ledger("silver", "bot_time_purchase");
    expect(spent.map((r) => Number(r.delta))).toEqual([-bot.purchase.priceSilver, -bot.purchase.priceSilver]);
    expect((await ledger("bot_seconds", "bot_time_purchase")).map((r) => Number(r.delta))).toEqual([
      bot.purchase.seconds,
      bot.purchase.seconds,
    ]);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { characterId } });
    expect(Number(wallet.silver)).toBe(5000 - 2 * bot.purchase.priceSilver);
    // A new server day resets the counter.
    expect((await afk.buyBotTime(characterId, T0 + 24 * H)).ok).toBe(true);

    // A block that would go past the cap is refused and costs nothing (no paying for time that would be lost).
    await prisma.character.update({
      where: { id: characterId },
      data: { botTokensSeconds: bot.maxStoredSeconds - 1000, botPurchaseDay: null, botPurchasesToday: 0 },
    });
    const before = (await ledger("silver")).length;
    expect(await afk.buyBotTime(characterId, T0 + 48 * H)).toEqual({ ok: false, reason: "bot_time_full" });
    expect((await character()).botTokensSeconds).toBe(bot.maxStoredSeconds - 1000);
    expect((await ledger("silver")).length).toBe(before);
  });

  it("a purchase without enough silver changes nothing", async () => {
    await silver(bot.purchase.priceSilver - 1);
    expect(await afk.buyBotTime(characterId, T0)).toEqual({ ok: false, reason: "not_enough_silver" });
    const c = await character();
    expect(c.botTokensSeconds).toBe(0);
    expect(c.botPurchasesToday).toBe(0);
    expect(await ledger("bot_seconds")).toEqual([]);
  });

  it("quest bot-time rewards are ledgered and stop at the cap", async () => {
    const def = data.quests.find((q) => q.id === "tut_05")!;
    await prisma.questProgress.create({
      data: { characterId, questId: def.id, progress: { counts: [1], seen: [] } },
    });
    await prisma.character.update({ where: { id: characterId }, data: { botTokensSeconds: 40_000 } });
    const r = await progress.turnInQuest(characterId, def, { level: 10, exp: 0 });
    expect(r).toMatchObject({ ok: true, value: { botSeconds: bot.maxStoredSeconds - 40_000 } });
    expect((await character()).botTokensSeconds).toBe(bot.maxStoredSeconds);
    const rows = await ledger("bot_seconds", "quest_reward");
    expect(rows.map((x) => [Number(x.delta), x.refId])).toEqual([[bot.maxStoredSeconds - 40_000, "tut_05"]]);
  });

  it("bot use is ledgered and never goes below zero", async () => {
    await prisma.character.update({ where: { id: characterId }, data: { botTokensSeconds: 100 } });
    expect(await afk.useBotSeconds(characterId, 40, "run1")).toBe(40);
    expect(await afk.useBotSeconds(characterId, 500, "run1")).toBe(60);
    expect((await character()).botTokensSeconds).toBe(0);
    expect((await ledger("bot_seconds", "bot_use")).map((r) => Number(r.delta))).toEqual([-40, -60]);
  });

  it("while the bot runs, equipment of grades it does not keep becomes silver", async () => {
    const roll = {
      silver: 0,
      items: [
        { itemId: "wooden_sword", qty: 1 }, // white weapon → converted
        { itemId: "bronze_jian", qty: 1 }, // green, kept by the settings
        { itemId: "hp_potion_small", qty: 2 }, // not equipment: never converted
      ],
    };
    const r = await store.grantLoot(characterId, roll, "kill1", "monster_drop", ["green", "blue"]);
    expect(r.items).toEqual([
      { itemDefId: "wooden_sword", qty: 1, to: "converted" },
      { itemDefId: "bronze_jian", qty: 1, to: "bag" },
      { itemDefId: "hp_potion_small", qty: 2, to: "bag" },
    ]);
    expect(r.silver).toBe(data.itemById.get("wooden_sword")!.sellPrice);
    // Without the bot the same roll keeps everything.
    const r2 = await store.grantLoot(characterId, roll, "kill2");
    expect(r2.items.every((i) => i.to === "bag")).toBe(true);
  });
});

describe("offline camp (GAME_SPEC 3.4)", () => {
  async function loggedOut(atMs: number | null) {
    await prisma.character.update({
      where: { id: characterId },
      data: { lastLogoutAt: atMs === null ? null : new Date(atMs) },
    });
  }

  it("is computed at login from server times, then the logout time is cleared", async () => {
    await loggedOut(T0 - 3 * H);
    const r = await afk.login(characterId, { now: T0, rng: seededRng(3), rate: () => 1 });
    expect(r.camp.pending).toMatchObject({
      logoutAt: T0 - 3 * H,
      computedAt: T0,
      elapsedSeconds: 3 * 3600,
      capped: false,
    });
    expect(r.camp.pending!.exp).toBeGreaterThan(0);
    const c = await character();
    expect(c.lastLogoutAt).toBeNull();
    expect(c.campPending).toEqual(r.camp.pending);
    // Logging in again does not count the same period twice.
    const again = await afk.login(characterId, { now: T0 + 1000, rng: seededRng(3), rate: () => 1 });
    expect(again.camp.pending).toEqual(r.camp.pending);
  });

  it("caps each offline period at 12 h and adds unclaimed periods together", async () => {
    await loggedOut(T0 - 30 * H);
    const a = (await afk.login(characterId, { now: T0, ...noRates })).camp.pending!;
    expect(a).toMatchObject({ elapsedSeconds: 12 * 3600, capped: true, capHours: 12 });
    await loggedOut(T0 + H);
    const b = (await afk.login(characterId, { now: T0 + 3 * H, ...noRates })).camp.pending!;
    expect(b.elapsedSeconds).toBe(14 * 3600);
    expect(b.capped).toBe(true);
    expect(b.logoutAt).toBe(T0 - 30 * H);
  });

  it("gives nothing below minElapsedSeconds or when the logout time is in the future", async () => {
    await loggedOut(T0 - (data.camp.minElapsedSeconds - 1) * 1000);
    expect((await afk.login(characterId, { now: T0, ...noRates })).camp.pending).toBeNull();
    await loggedOut(T0 + H);
    expect((await afk.login(characterId, { now: T0, ...noRates })).camp.pending).toBeNull();
    expect((await character()).lastLogoutAt).toBeNull();
  });

  it("claiming grants once even when claims race; silver and items are ledgered", async () => {
    await loggedOut(T0 - 5 * H);
    const pending = (await afk.login(characterId, { now: T0, rng: () => 0, rate: () => 1 })).camp.pending!;
    expect(pending.silver).toBeGreaterThan(0);
    expect(pending.items.length).toBeGreaterThan(0);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => afk.claimCamp(characterId, { level: 10, exp: 0, qi: 0 })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.reason)).toEqual(
      Array(4).fill("nothing_to_claim"),
    );
    const silverRows = await ledger("silver", "camp_reward");
    expect(silverRows.map((r) => Number(r.delta))).toEqual([pending.silver]);
    const itemRows = await prisma.itemLedger.findMany({ where: { characterId, reason: "camp_reward" } });
    const byItem = (rows: { itemDefId: string; delta: number }[]) =>
      Object.fromEntries(
        [...new Set(rows.map((r) => r.itemDefId))].map((id) => [
          id,
          rows.filter((r) => r.itemDefId === id).reduce((n, r) => n + r.delta, 0),
        ]),
      );
    expect(byItem(itemRows)).toEqual(Object.fromEntries(pending.items.map((i) => [i.itemId, i.qty])));
    const c = await character();
    expect(c.campPending).toBeNull();
    expect(Number(c.qi)).toBe(pending.qi);
    expect(Number(c.exp) > 0 || c.level > 10).toBe(true);
  });

  it("upgrading the camp costs camp.json silver (ledgered) and raises the reward", async () => {
    expect(await afk.upgradeCamp(characterId)).toEqual({ ok: false, reason: "not_enough_silver" });
    await silver(data.camp.tierUpgradeCost[0]!);
    expect(await afk.upgradeCamp(characterId)).toMatchObject({
      ok: true,
      value: { campTier: 1, nextUpgradeCost: data.camp.tierUpgradeCost[1] },
    });
    expect((await ledger("silver", "camp_upgrade")).map((r) => Number(r.delta))).toEqual([
      -data.camp.tierUpgradeCost[0]!,
    ]);
    await loggedOut(T0 - H);
    const pending = (await afk.login(characterId, { now: T0, ...noRates })).camp.pending!;
    expect(pending.qi).toBe(
      Math.floor(10 * data.camp.qiPerHourPerLevel * data.camp.tierMultipliers[1]! * 0.5),
    );
    await prisma.character.update({
      where: { id: characterId },
      data: { campTier: data.camp.tierUpgradeCost.length },
    });
    await silver(1_000_000);
    expect(await afk.upgradeCamp(characterId)).toEqual({ ok: false, reason: "max_tier" });
  });
});

describe("bot gain multiplier (GAME_SPEC 3.3)", () => {
  let zone: Zone;
  beforeAll(async () => {
    zone = await loadZone(data.maps.find((m) => m.id === "changan_outskirts")!);
  });

  it("kills give 80% EXP and qi while the multiplier is set", () => {
    const qiFor = (mult: number) => {
      const w = new World({
        zoneId: "changan_outskirts",
        grid: zone.grid,
        spawnPoint: { x: 0, z: 46 },
        data,
        spawns: [{ id: "d", monsterId: "wild_boar", x: 0, z: 40, radius: 1, count: 1, fixed: true }],
        rng: seededRng(5),
        rate: () => 1,
      });
      w.spawnMonsters(1_000_000);
      const m = [...w.monsters.values()][0]!;
      const p = w.addPlayer({
        id: "p1",
        characterId: "c1",
        name: "Alpha",
        level: 1,
        exp: 0,
        qi: 0,
        x: 0,
        z: 42,
        facing: 0,
        hp: null,
        mp: null,
        baseStats: data.config.character.startingStats,
        equipment: [],
      });
      p.gainMultiplier = mult;
      w.attack("p1", m.id);
      let gain: { exp: number; qi: number } | null = null;
      for (let i = 0; i < 600 && !gain; i++) {
        w.tick(50, w.now + 50);
        for (const e of w.events) if (e.t === "gain") gain = { exp: e.exp, qi: e.qi };
        w.events = [];
      }
      return { gain: gain!, def: m.def };
    };
    const full = qiFor(1);
    const bot80 = qiFor(bot.expQiMultiplier);
    expect(full.gain.exp).toBe(Math.floor(full.def.exp));
    expect(bot80.gain.exp).toBe(Math.floor(full.def.exp * bot.expQiMultiplier));
    expect(bot80.gain.qi).toBe(Math.round(full.def.level * full.def.qiRate * bot.expQiMultiplier));
  });
});
