import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { addDays, gameData, serverDay, type MallBuyMsg } from "@mk7/shared";
import { GameStore } from "../src/store.ts";
import { MallStore } from "../src/mall.ts";
import { AfkStore } from "../src/afk.ts";

/**
 * Phase 7 (GAME_SPEC 3.5): Item Mall purchases, idempotency, limits and effects; the monthly package claim; the EXP
 * elixir. Pass criterion: buying rapidly with the same idempotencyKey charges once and repeats get the original result.
 */
const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const mall = new MallStore(store, data);
// A second process: its own GameStore (own in-process queue) on the same database.
const otherMall = new MallStore(new GameStore(prisma, data), data);
const H = 3_600_000;
const DAY = 24 * H;
// 2026-03-10 10:00 in Bangkok (a Tuesday, far from a day boundary).
const T0 = Date.UTC(2026, 2, 10, 3);
const TODAY = serverDay(T0, "Asia/Bangkok");

let accountId: string;
let characterId: string;
async function makeCharacter(name: string, account = accountId) {
  const c = await prisma.character.create({
    data: {
      accountId: account,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      level: 20,
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  return c.id;
}
beforeEach(async () => {
  await resetDb(prisma);
  const account = await prisma.account.create({
    data: { email: "mall@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  accountId = account.id;
  characterId = await makeCharacter("Buyer");
});

async function jade(n: number, boundJade = 0, id = characterId) {
  await prisma.wallet.upsert({
    where: { characterId: id },
    create: { characterId: id, jade: BigInt(n), boundJade: BigInt(boundJade) },
    update: { jade: BigInt(n), boundJade: BigInt(boundJade) },
  });
}
const wallet = async (id = characterId) => {
  const w = await prisma.wallet.findUnique({ where: { characterId: id } });
  return { jade: Number(w?.jade ?? 0n), boundJade: Number(w?.boundJade ?? 0n) };
};
const bag = async (itemDefId: string, id = characterId) =>
  (await prisma.itemInstance.findMany({ where: { ownerId: id, location: "bag", itemDefId } })).reduce(
    (s, r) => s + r.qty,
    0,
  );
let keySeq = 0;
const buyMsg = (productId: string, over: Partial<MallBuyMsg> = {}): MallBuyMsg => ({
  productId,
  quantity: 1,
  idempotencyKey: `key-${++keySeq}-${Date.now()}`,
  pay: "jade",
  ...over,
});

describe("purchase", () => {
  it("charges the shop.json price, delivers, and writes ledger, purchase and audit rows in one transaction", async () => {
    await jade(500);
    const r = await mall.buy(characterId, buyMsg("summon_ticket_1", { quantity: 3 }), T0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.result).toMatchObject({
      productId: "summon_ticket_1",
      quantity: 3,
      price: 450,
      replayed: false,
    });
    expect(await wallet()).toEqual({ jade: 50, boundJade: 0 });
    expect(await bag("summon_ticket")).toBe(3);
    const ledger = await prisma.currencyLedger.findMany({ where: { characterId, currency: "jade" } });
    expect(ledger.map((l) => [l.delta, l.balanceAfter, l.reason, l.refId])).toEqual([
      [-450n, 50n, "mall_purchase", r.value.result.purchaseId],
    ]);
    const items = await prisma.itemLedger.findMany({ where: { characterId, itemDefId: "summon_ticket" } });
    expect(items.every((i) => i.refId === r.value.result.purchaseId && i.reason === "mall_purchase")).toBe(
      true,
    );
    expect(await prisma.shopPurchase.count({ where: { characterId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "mall.purchase", actorId: accountId } })).toBe(1);
  });

  it("refuses without enough jade and changes nothing", async () => {
    await jade(149);
    expect(await mall.buy(characterId, buyMsg("summon_ticket_1"), T0)).toEqual({
      ok: false,
      reason: "not_enough_jade",
    });
    expect(await wallet()).toEqual({ jade: 149, boundJade: 0 });
    expect(await bag("summon_ticket")).toBe(0);
    expect(await prisma.shopPurchase.count()).toBe(0);
    expect(await prisma.currencyLedger.count()).toBe(0);
  });

  it("pays with bound jade only where the product accepts it", async () => {
    await jade(0, 1000);
    const r = await mall.buy(
      characterId,
      buyMsg("promotion_token_wood", { pay: "bound_jade", quantity: 5 }),
      T0,
    );
    expect(r.ok).toBe(true);
    expect(await wallet()).toEqual({ jade: 0, boundJade: 900 });
    const l = await prisma.currencyLedger.findFirstOrThrow({ where: { characterId } });
    expect(l).toMatchObject({ currency: "bound_jade", delta: -100n, balanceAfter: 900n });
    expect(await mall.buy(characterId, buyMsg("promotion_token_gold", { pay: "bound_jade" }), T0)).toEqual({
      ok: false,
      reason: "bound_jade_not_accepted",
    });
    expect(
      await mall.buy(characterId, buyMsg("line_change_manual", { pay: "bound_jade" }), T0),
    ).toMatchObject({
      reason: "bound_jade_not_accepted",
    });
  });

  it("refuses unknown, coming-soon and out-of-window products; discounts apply inside the window", async () => {
    await jade(10_000);
    expect(await mall.buy(characterId, buyMsg("no_such_product"), T0)).toMatchObject({
      reason: "unknown_product",
    });
    expect(await mall.buy(characterId, buyMsg("outfit_crimson_hanfu"), T0)).toMatchObject({
      reason: "not_on_sale",
    });
    const p = data.mall.productById.get("summon_ticket_10_newyear")!;
    const from = Date.parse(p.availableFrom!);
    const until = Date.parse(p.availableUntil!);
    expect(await mall.buy(characterId, buyMsg(p.id), from - 1)).toMatchObject({ reason: "not_on_sale" });
    expect(await mall.buy(characterId, buyMsg(p.id), until)).toMatchObject({ reason: "not_on_sale" });
    const r = await mall.buy(characterId, buyMsg(p.id), from + H);
    expect(r.ok && r.value.result.price).toBe(1080);
    expect(await wallet()).toEqual({ jade: 10_000 - 1080, boundJade: 0 });
    // Its lifetime limit is 1.
    expect(await mall.buy(characterId, buyMsg(p.id), from + 2 * H)).toMatchObject({
      reason: "purchase_limit",
    });
  });
});

describe("idempotency (pass criterion)", () => {
  it("the same key sent rapidly and concurrently charges once and every reply is the original result", async () => {
    await jade(1000);
    const msg = buyMsg("summon_ticket_1");
    const replies = await Promise.all(Array.from({ length: 10 }, () => mall.buy(characterId, msg, T0)));
    expect(replies.every((r) => r.ok)).toBe(true);
    const results = replies.flatMap((r) => (r.ok ? [r.value.result] : []));
    expect(new Set(results.map((r) => r.purchaseId)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    const { replayed: _r, ...original } = results.find((r) => !r.replayed)!;
    for (const r of results) expect({ ...r, replayed: false }).toEqual({ ...original, replayed: false });
    expect(await wallet()).toEqual({ jade: 850, boundJade: 0 });
    expect(await bag("summon_ticket")).toBe(1);
    expect(await prisma.currencyLedger.count({ where: { characterId } })).toBe(1);
    expect(await prisma.shopPurchase.count({ where: { characterId } })).toBe(1);
  });

  it("charges once across two processes (separate stores, one database)", async () => {
    await jade(1000);
    const msg = buyMsg("summon_ticket_1");
    const replies = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 ? otherMall : mall).buy(characterId, msg, T0)),
    );
    const ids = new Set(replies.flatMap((r) => (r.ok ? [r.value.result.purchaseId] : ["failed"])));
    expect(ids.size).toBe(1);
    expect(ids.has("failed")).toBe(false);
    expect(await wallet()).toEqual({ jade: 850, boundJade: 0 });
    expect(await bag("summon_ticket")).toBe(1);
  });

  it("a repeated key returns the original result later, even when the wallet is now empty", async () => {
    await jade(150);
    const msg = buyMsg("summon_ticket_1");
    const first = await mall.buy(characterId, msg, T0);
    const later = await mall.buy(characterId, msg, T0 + DAY);
    expect(first.ok && later.ok).toBe(true);
    if (!first.ok || !later.ok) return;
    expect(later.value.result).toEqual({ ...first.value.result, replayed: true });
    expect(await wallet()).toEqual({ jade: 0, boundJade: 0 });
    // The same key for a different request is refused rather than answered with the wrong purchase.
    expect(await mall.buy(characterId, { ...msg, quantity: 2 }, T0)).toEqual({
      ok: false,
      reason: "idempotency_key_reused",
    });
    // Different keys are different purchases.
    await jade(300);
    const a = await mall.buy(characterId, buyMsg("summon_ticket_1"), T0);
    const b = await mall.buy(characterId, buyMsg("summon_ticket_1"), T0);
    expect(a.ok && b.ok && a.value.result.purchaseId !== b.value.result.purchaseId).toBe(true);
    expect(await wallet()).toEqual({ jade: 0, boundJade: 0 });
  });

  it("a failed attempt is not stored: the same key can succeed after topping up", async () => {
    const msg = buyMsg("summon_ticket_1");
    expect(await mall.buy(characterId, msg, T0)).toMatchObject({ reason: "not_enough_jade" });
    await jade(150);
    expect((await mall.buy(characterId, msg, T0)).ok).toBe(true);
  });
});

describe("limits", () => {
  it("gold promotion tokens: 2 per week per account, shared by its characters, concurrent buys included", async () => {
    await jade(10_000);
    const alt = await makeCharacter("Alt");
    await jade(10_000, 0, alt);
    const replies = await Promise.all([
      mall.buy(characterId, buyMsg("promotion_token_gold"), T0),
      mall.buy(characterId, buyMsg("promotion_token_gold"), T0),
      otherMall.buy(alt, buyMsg("promotion_token_gold"), T0),
      otherMall.buy(alt, buyMsg("promotion_token_gold"), T0),
    ]);
    expect(replies.filter((r) => r.ok)).toHaveLength(2);
    expect(replies.filter((r) => !r.ok && r.reason === "purchase_limit")).toHaveLength(2);
    expect((await bag("promotion_token_gold")) + (await bag("promotion_token_gold", alt))).toBe(2);
    // Quantity counts too, and the limit resets on Monday (T0 is a Tuesday).
    const sunday = T0 + 5 * DAY;
    expect(await mall.buy(characterId, buyMsg("promotion_token_gold"), sunday)).toMatchObject({
      reason: "purchase_limit",
    });
    const monday = T0 + 6 * DAY;
    expect(
      await mall.buy(characterId, buyMsg("promotion_token_gold", { quantity: 3 }), monday),
    ).toMatchObject({
      reason: "purchase_limit",
    });
    expect((await mall.buy(characterId, buyMsg("promotion_token_gold", { quantity: 2 }), monday)).ok).toBe(
      true,
    );
    const st = await mall.state(characterId, monday);
    expect(st.bought.promotion_token_gold).toBe(2);
  });

  it("daily limits reset on the next server day", async () => {
    await jade(1000);
    for (let i = 0; i < 5; i++) expect((await mall.buy(characterId, buyMsg("exp_elixir"), T0)).ok).toBe(true);
    expect(await mall.buy(characterId, buyMsg("exp_elixir"), T0)).toMatchObject({ reason: "purchase_limit" });
    expect((await mall.buy(characterId, buyMsg("exp_elixir"), T0 + DAY)).ok).toBe(true);
  });
});

describe("effects", () => {
  it("edict tokens add bot seconds and are refused (uncharged) past the cap", async () => {
    await jade(1000);
    const r = await mall.buy(characterId, buyMsg("edict_tokens_2h"), T0);
    expect(r.ok && r.value.changed.botSeconds).toBe(7200);
    const c = await prisma.character.findUniqueOrThrow({ where: { id: characterId } });
    expect(c.botTokensSeconds).toBe(7200);
    await prisma.character.update({
      where: { id: characterId },
      data: { botTokensSeconds: data.bot.maxStoredSeconds - 3600 },
    });
    expect(await mall.buy(characterId, buyMsg("edict_tokens_2h"), T0)).toMatchObject({
      reason: "bot_time_full",
    });
    expect(await wallet()).toEqual({ jade: 950, boundJade: 0 });
  });

  it("bag slots grow the bag up to the maximum", async () => {
    await jade(10_000);
    const base = data.config.inventory.bagSize;
    expect((await mall.buy(characterId, buyMsg("bag_slots_10", { quantity: 2 }), T0)).ok).toBe(true);
    expect((await store.inventory(characterId)).bagSize).toBe(base + 20);
    expect(await mall.buy(characterId, buyMsg("bag_slots_10", { quantity: 3 }), T0)).toMatchObject({
      reason: "bag_slots_max",
    });
    // The new slots are used by the store.
    await prisma.itemInstance.createMany({
      data: Array.from({ length: base }, (_, i) => ({
        ownerId: characterId,
        itemDefId: "wooden_sword",
        grade: "white",
        location: "bag" as const,
        slot: i,
      })),
    });
    const to = await store.tx(characterId, (tx) => store.addItem(tx, characterId, "wooden_sword", 1, "test"));
    expect(to).toBe("bag");
  });

  it("barracks expansion adds a step up to the barracks maximum", async () => {
    await jade(10_000);
    const b = data.followers.config.barracks;
    expect((await mall.buy(characterId, buyMsg("barracks_expansion"), T0)).ok).toBe(true);
    const acc = await prisma.followerAccount.findUniqueOrThrow({ where: { characterId } });
    expect(acc.barracksCapacity).toBe(b.start + b.step);
    const steps = (b.max - acc.barracksCapacity) / b.step;
    expect(
      await mall.buy(characterId, buyMsg("barracks_expansion", { quantity: steps + 1 }), T0),
    ).toMatchObject({
      reason: "barracks_max",
    });
    expect((await mall.buy(characterId, buyMsg("barracks_expansion", { quantity: steps }), T0)).ok).toBe(
      true,
    );
  });

  it("general roster slots (ช่องขุนพล) add 5 at a time up to the roster maximum", async () => {
    await jade(100_000);
    const g = data.followers.config.generalRoster;
    const r = await mall.buy(characterId, buyMsg("general_slots_5"), T0);
    expect(r.ok && r.value.changed.barracks).toBe(true);
    const acc = await prisma.followerAccount.findUniqueOrThrow({ where: { characterId } });
    expect(acc.generalCapacity).toBe(g.start + 5);
    // Mercenary barracks untouched.
    expect(acc.barracksCapacity).toBe(data.followers.config.barracks.start);
    const left = (g.max - acc.generalCapacity) / 5;
    expect(await mall.buy(characterId, buyMsg("general_slots_5", { quantity: left + 1 }), T0)).toMatchObject({
      reason: "general_roster_max",
    });
    expect((await mall.buy(characterId, buyMsg("general_slots_5", { quantity: left }), T0)).ok).toBe(true);
    expect((await prisma.followerAccount.findUniqueOrThrow({ where: { characterId } })).generalCapacity).toBe(
      g.max,
    );
  });

  it("the training manual raises the offline-camp cap to 16 h while it runs", async () => {
    await jade(10_000);
    const afk = new AfkStore(store, data);
    const noRates = { rng: () => 0.5, rate: () => 1 };
    const logout = async (at: number) =>
      prisma.character.update({
        where: { id: characterId },
        data: { lastLogoutAt: new Date(at), campPending: undefined },
      });
    await logout(T0 - 30 * H);
    expect((await afk.login(characterId, { now: T0, ...noRates })).camp.pending).toMatchObject({
      capHours: 12,
    });
    await afk.claimCamp(characterId, { level: 20, exp: 0, qi: 0 });

    expect((await mall.buy(characterId, buyMsg("training_manual_30d"), T0)).ok).toBe(true);
    await logout(T0 + H);
    const p = (await afk.login(characterId, { now: T0 + 31 * H, ...noRates })).camp.pending!;
    expect(p).toMatchObject({
      capHours: data.camp.capHoursWithManual,
      elapsedSeconds: 16 * 3600,
      capped: true,
    });
    await afk.claimCamp(characterId, { level: 20, exp: 0, qi: 0 });
    // A second manual extends the first; once it has run out the cap is 12 h again.
    expect((await mall.buy(characterId, buyMsg("training_manual_30d"), T0)).ok).toBe(true);
    const perks = await prisma.characterPerks.findUniqueOrThrow({ where: { characterId } });
    expect(perks.campManualUntil!.getTime()).toBe(T0 + 60 * DAY);
    await logout(T0 + 61 * DAY);
    const q = (await afk.login(characterId, { now: T0 + 63 * DAY, ...noRates })).camp.pending!;
    expect(q.capHours).toBe(12);
  });

  it("the EXP elixir is used from the bag and its boost extends", async () => {
    await jade(1000);
    await mall.buy(characterId, buyMsg("exp_elixir", { quantity: 2 }), T0);
    const [it] = await prisma.itemInstance.findMany({
      where: { ownerId: characterId, itemDefId: "exp_elixir" },
    });
    expect(await mall.isElixir(characterId, it!.id)).toBe(true);
    const a = await mall.useExpElixir(characterId, it!.id, T0);
    expect(a).toEqual({ ok: true, value: { until: T0 + H, multiplier: 1.5 } });
    const b = await mall.useExpElixir(characterId, it!.id, T0 + 10 * 60_000);
    expect(b).toEqual({ ok: true, value: { until: T0 + 2 * H, multiplier: 1.5 } });
    expect(await mall.useExpElixir(characterId, it!.id, T0)).toMatchObject({
      ok: false,
      reason: "not_in_bag",
    });
    const potion = await prisma.itemInstance.create({
      data: { ownerId: characterId, itemDefId: "hp_potion_small", grade: "white", location: "bag", slot: 30 },
    });
    expect(await mall.isElixir(characterId, potion.id)).toBe(false);
  });

  it("Insight Pills ×2 / ×5 / ×10: the same kind extends, a stronger one replaces, a weaker one is refused", async () => {
    await jade(0, 10_000);
    for (const id of ["exp_boost_x2", "exp_boost_x5", "exp_boost_x10"])
      expect((await mall.buy(characterId, buyMsg(id, { quantity: 1, pay: "bound_jade" }), T0)).ok).toBe(true);
    await mall.buy(characterId, buyMsg("exp_boost_x2", { quantity: 1, pay: "bound_jade" }), T0);
    const pill = async (id: string) =>
      (await prisma.itemInstance.findFirstOrThrow({ where: { ownerId: characterId, itemDefId: id } })).id;
    const count = (id: string) =>
      prisma.itemInstance
        .aggregate({ where: { ownerId: characterId, itemDefId: id }, _sum: { qty: true } })
        .then((a) => a._sum.qty ?? 0);
    const M = 60_000;

    expect(await mall.useExpElixir(characterId, await pill("exp_boost_x2"), T0)).toEqual({
      ok: true,
      value: { until: T0 + 60 * M, multiplier: 2 },
    });
    // Same kind: +60 min on top of the running one.
    expect(await mall.useExpElixir(characterId, await pill("exp_boost_x2"), T0 + 10 * M)).toEqual({
      ok: true,
      value: { until: T0 + 120 * M, multiplier: 2 },
    });
    // Stronger: replaces, its own 15 minutes from now (not stretched over the ×2's time).
    expect(await mall.useExpElixir(characterId, await pill("exp_boost_x10"), T0 + 20 * M)).toEqual({
      ok: true,
      value: { until: T0 + 35 * M, multiplier: 10 },
    });
    // Weaker while ×10 runs: refused and the pill stays in the bag.
    expect(await mall.useExpElixir(characterId, await pill("exp_boost_x5"), T0 + 21 * M)).toEqual({
      ok: false,
      reason: "boost_stronger_active",
    });
    expect(await count("exp_boost_x5")).toBe(1);
    expect(await mall.expBoost(characterId)).toEqual({ until: T0 + 35 * M, multiplier: 10 });
    // Once the ×10 has run out the ×5 works: 30 minutes from now.
    expect(await mall.useExpElixir(characterId, await pill("exp_boost_x5"), T0 + 40 * M)).toEqual({
      ok: true,
      value: { until: T0 + 70 * M, multiplier: 5 },
    });
    expect(await count("exp_boost_x5")).toBe(0);
  });
});

describe("monthly package (เบี้ยหวัดขุนนาง)", () => {
  async function pass(startDay: string, endDay: string, lastClaimDay: string | null = null) {
    await prisma.monthlyPass.create({
      data: { characterId, startDay, endDay, boundJadePerDay: 100, lastClaimDay },
    });
  }
  const bound = async () => (await wallet()).boundJade;

  it("needs a package", async () => {
    expect(await mall.claimMonthly(characterId, T0)).toEqual({ ok: false, reason: "no_monthly" });
  });

  it("grants bound jade once per server day with a ledger row", async () => {
    await pass(TODAY, addDays(TODAY, 29));
    expect(await mall.claimMonthly(characterId, T0)).toEqual({
      ok: true,
      value: { amount: 100, day: TODAY },
    });
    expect(await mall.claimMonthly(characterId, T0 + H)).toEqual({ ok: false, reason: "monthly_claimed" });
    expect(await bound()).toBe(100);
    // Bangkok midnight is 17:00 UTC: T0 is 03:00 UTC, so +14 h is the next server day.
    expect((await mall.claimMonthly(characterId, T0 + 14 * H)).ok).toBe(true);
    expect(await bound()).toBe(200);
    const rows = await prisma.currencyLedger.findMany({ where: { characterId, reason: "monthly_stipend" } });
    expect(rows.map((r) => [r.currency, r.delta, r.refId])).toEqual([
      ["bound_jade", 100n, `monthly:${TODAY}`],
      ["bound_jade", 100n, `monthly:${addDays(TODAY, 1)}`],
    ]);
    const st = await mall.state(characterId, T0 + 14 * H);
    expect(st.monthly).toMatchObject({ claimedToday: true, daysLeft: 29, boundJadePerDay: 100 });
  });

  it("concurrent claims (two processes) grant once", async () => {
    await pass(TODAY, addDays(TODAY, 29));
    const r = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 ? otherMall : mall).claimMonthly(characterId, T0)),
    );
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await bound()).toBe(100);
  });

  it("cannot be claimed past its last day (nor saved up)", async () => {
    await pass(addDays(TODAY, -30), addDays(TODAY, -1), addDays(TODAY, -5));
    expect(await mall.claimMonthly(characterId, T0)).toEqual({ ok: false, reason: "monthly_expired" });
    expect(await bound()).toBe(0);
    const st = await mall.state(characterId, T0);
    expect(st.monthly).toMatchObject({ daysLeft: 0 });
  });

  it("the last day is still claimable", async () => {
    await pass(addDays(TODAY, -29), TODAY);
    expect((await mall.claimMonthly(characterId, T0)).ok).toBe(true);
    expect(await mall.claimMonthly(characterId, T0 + 14 * H)).toEqual({
      ok: false,
      reason: "monthly_expired",
    });
  });
});
