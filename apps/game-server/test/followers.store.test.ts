import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData, seededRng } from "@mk7/shared";
import { GameStore } from "../src/store.ts";
import { FollowerStore } from "../src/followers.ts";

const prisma = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const followers = new FollowerStore(store, data);
const f = data.followers;
const H = 3_600_000;
// 2026-03-10 10:00 in Bangkok (03:00 UTC): far from a day boundary.
const T0 = Date.UTC(2026, 2, 10, 3);
const CAMP = "test_plain:recruit_officer";

let characterId: string;
beforeEach(async () => {
  await resetDb(prisma);
  const account = await prisma.account.create({
    data: { email: "f@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  const c = await prisma.character.create({
    data: {
      accountId: account.id,
      serverId: "s1",
      name: "Commander",
      stats: data.config.character.startingStats,
      level: 30,
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  characterId = c.id;
});

async function silver(n: number) {
  await store.tx(characterId, (tx) => store.addSilver(tx, characterId, n, "test_setup"));
}
async function give(itemDefId: string, qty: number) {
  await store.tx(characterId, (tx) => store.addItem(tx, characterId, itemDefId, qty, "test_setup"));
}
async function jade(n: number, currency: "jade" | "bound_jade" = "jade") {
  await prisma.wallet.upsert({
    where: { characterId },
    create: { characterId, [currency === "jade" ? "jade" : "boundJade"]: BigInt(n) },
    update: { [currency === "jade" ? "jade" : "boundJade"]: BigInt(n) },
  });
}
const wallet = () => prisma.wallet.findUniqueOrThrow({ where: { characterId } });
const bag = async (itemDefId: string) =>
  (
    await prisma.itemInstance.findMany({ where: { ownerId: characterId, location: "bag", itemDefId } })
  ).reduce((s, r) => s + r.qty, 0);

async function merc(
  over: Partial<{ classId: string; tier: number; level: number; activeSlot: number | null }> = {},
) {
  return prisma.mercenary.create({
    data: {
      characterId,
      name: "Test",
      appearanceSeed: 7,
      classId: over.classId ?? "recruit",
      tier: over.tier ?? 1,
      level: over.level ?? 10,
      quality: 2,
      traits: [],
      originRegionId: "yongzhou",
      morale: 80,
      stats: { spread: {}, growth: {} },
      activeSlot: over.activeSlot ?? null,
    },
  });
}
async function general(generalDefId: string, stars = 1, level = 1, exp = 0) {
  return prisma.general.create({ data: { characterId, generalDefId, stars, level, exp, loyalty: 70 } });
}

describe("recruit camp (GAME_SPEC 5.2.1)", () => {
  it("rolls applicants per camp, hires one for ledgered silver and empties its slot", async () => {
    const pool = await followers.recruitPool(characterId, CAMP, "yongzhou", T0, seededRng(3));
    expect(pool.applicants).toHaveLength(f.recruit.applicantsPerCamp);
    // Same pool until it expires.
    const again = await followers.recruitPool(characterId, CAMP, "yongzhou", T0 + H, seededRng(4));
    expect(again.applicants.map((a) => a?.seed)).toEqual(pool.applicants.map((a) => a?.seed));
    const a = pool.applicants[0]!;
    expect(await followers.hire(characterId, CAMP, 0, T0)).toEqual({
      ok: false,
      reason: "not_enough_silver",
    });
    await silver(a.hireCost + 10);
    const r = await followers.hire(characterId, CAMP, 0, T0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      classId: "recruit",
      tier: 1,
      quality: a.quality,
      appearanceSeed: a.seed,
    });
    expect((await wallet()).silver).toBe(10n);
    const row = await prisma.currencyLedger.findFirstOrThrow({
      where: { characterId, reason: "mercenary_hire" },
    });
    expect(Number(row.delta)).toBe(-a.hireCost);
    // The slot is empty now; hiring it again is refused.
    expect(await followers.hire(characterId, CAMP, 0, T0)).toEqual({ ok: false, reason: "no_applicant" });
    const after = await followers.recruitPool(characterId, CAMP, "yongzhou", T0, seededRng(5));
    expect(after.applicants[0]).toBeNull();
    // Expired: a new pool.
    const fresh = await followers.recruitPool(characterId, CAMP, "yongzhou", T0 + 5 * H, seededRng(6));
    expect(fresh.applicants.every((x) => x !== null)).toBe(true);
  });

  it("refuses to hire when the barracks is full", async () => {
    for (let i = 0; i < f.config.barracks.start; i++) await merc();
    await followers.recruitPool(characterId, CAMP, "yongzhou", T0, seededRng(3));
    await silver(100_000);
    expect(await followers.hire(characterId, CAMP, 1, T0)).toEqual({ ok: false, reason: "barracks_full" });
  });

  it("re-rolls the camp for silver or a recruitment notice", async () => {
    await followers.recruitPool(characterId, CAMP, "yongzhou", T0, seededRng(3));
    expect(await followers.refreshPool(characterId, CAMP, "yongzhou", T0, seededRng(9), false)).toEqual({
      ok: false,
      reason: "not_enough_silver",
    });
    await silver(f.recruit.refreshCostSilver);
    expect((await followers.refreshPool(characterId, CAMP, "yongzhou", T0, seededRng(9), false)).ok).toBe(
      true,
    );
    expect((await wallet()).silver).toBe(0n);
    expect(await followers.refreshPool(characterId, CAMP, "yongzhou", T0, seededRng(9), true)).toEqual({
      ok: false,
      reason: "no_recruit_notice",
    });
    await give(f.recruit.refreshItemId, 1);
    expect((await followers.refreshPool(characterId, CAMP, "yongzhou", T0, seededRng(9), true)).ok).toBe(
      true,
    );
    expect(await bag(f.recruit.refreshItemId)).toBe(0);
  });
});

describe("promotion (GAME_SPEC 5.2.3)", () => {
  it("is rejected without a promotion token", async () => {
    const m = await merc({ level: 10 });
    await silver(10_000);
    expect(await followers.promote(characterId, m.id, "swordsman")).toEqual({
      ok: false,
      reason: "no_promotion_token",
    });
    expect((await prisma.mercenary.findUniqueOrThrow({ where: { id: m.id } })).tier).toBe(1);
    expect((await wallet()).silver).toBe(10_000n);
  });

  it("is rejected below the tier's max level", async () => {
    const m = await merc({ level: 9 });
    await silver(10_000);
    await give("promotion_token_wood", 1);
    expect(await followers.promote(characterId, m.id, "swordsman")).toEqual({
      ok: false,
      reason: "promotion_level_too_low",
    });
    expect(await bag("promotion_token_wood")).toBe(1);
  });

  it("spends the token, the line material and the fee in one ledgered transaction", async () => {
    const m = await merc({ classId: "shield_swordsman", tier: 3, level: 45 });
    await silver(8000);
    await give("promotion_token_silver", 1);
    await give("material_sword_steel", 4);
    expect(await followers.promote(characterId, m.id, "iron_shield_guard")).toEqual({
      ok: false,
      reason: "no_line_material",
    });
    await give("material_sword_steel", 1);
    const r = await followers.promote(characterId, m.id, "iron_shield_guard");
    expect(r.ok && r.value).toMatchObject({ classId: "iron_shield_guard", tier: 4 });
    expect(await bag("promotion_token_silver")).toBe(0);
    expect(await bag("material_sword_steel")).toBe(0);
    expect((await wallet()).silver).toBe(0n);
    const items = await prisma.itemLedger.findMany({ where: { characterId, reason: "mercenary_promote" } });
    expect(items.map((i) => [i.itemDefId, i.delta]).sort()).toEqual([
      ["material_sword_steel", -5],
      ["promotion_token_silver", -1],
    ]);
  });

  it("spamming promote (concurrent, across two server processes) spends the token exactly once", async () => {
    const m = await merc({ level: 10 });
    await silver(100_000);
    await give("promotion_token_wood", 5);
    // A second GameStore stands in for another process: only the database row lock serialises the two.
    const other = new FollowerStore(new GameStore(prisma, data), data);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        (i % 2 ? other : followers).promote(characterId, m.id, i % 3 ? "swordsman" : "archer"),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    // Every other request saw the mercenary already at tier 2 and was refused (not tier 2's class, or below its cap).
    for (const r of results.filter((x) => !x.ok))
      expect(["promotion_level_too_low", "bad_promotion_class"]).toContain(!r.ok && r.reason);
    expect(await bag("promotion_token_wood")).toBe(4);
    expect((await wallet()).silver).toBe(BigInt(100_000 - 500));
    expect(await prisma.itemLedger.count({ where: { characterId, reason: "mercenary_promote" } })).toBe(1);
    expect(await prisma.currencyLedger.count({ where: { characterId, reason: "mercenary_promote" } })).toBe(
      1,
    );
    expect((await prisma.mercenary.findUniqueOrThrow({ where: { id: m.id } })).tier).toBe(2);
  });

  it("changes line within a tier with a manual", async () => {
    const m = await merc({ classId: "swordsman", tier: 2, level: 12 });
    expect(await followers.changeLine(characterId, m.id, "archer")).toEqual({
      ok: false,
      reason: "no_line_change_manual",
    });
    await give(f.merc.lineChangeItemId, 1);
    await silver(f.merc.lineChangeFeeSilver);
    expect(await followers.changeLine(characterId, m.id, "longbowman")).toEqual({
      ok: false,
      reason: "bad_line_change",
    });
    const r = await followers.changeLine(characterId, m.id, "archer");
    expect(r.ok && r.value.classId).toBe("archer");
    expect(await bag(f.merc.lineChangeItemId)).toBe(0);
  });
});

describe("wages, morale and desertion (GAME_SPEC 5.2.1)", () => {
  it("pays daily wages from silver; unpaid days lower morale and three in a row make a mercenary desert", async () => {
    const m = await merc();
    expect(await followers.settleWages(characterId, T0)).toEqual({ paid: 0, unpaidMercs: 0, deserted: [] });
    const wage = f.recruit.dailyWageSilver[1]!;
    await silver(wage);
    const day1 = await followers.settleWages(characterId, T0 + 24 * H);
    expect(day1).toEqual({ paid: wage, unpaidMercs: 0, deserted: [] });
    expect((await prisma.mercenary.findUniqueOrThrow({ where: { id: m.id } })).morale).toBe(
      80 + f.recruit.morale.paidGain,
    );
    // Two days, no silver.
    const day3 = await followers.settleWages(characterId, T0 + 3 * 24 * H);
    expect(day3.unpaidMercs).toBe(1);
    expect((await prisma.mercenary.findUniqueOrThrow({ where: { id: m.id } })).unpaidDays).toBe(2);
    const day4 = await followers.settleWages(characterId, T0 + 4 * 24 * H);
    expect(day4.deserted.map((d) => d.id)).toEqual([m.id]);
    expect(await prisma.mercenary.count({ where: { characterId } })).toBe(0);
    expect(await prisma.currencyLedger.count({ where: { characterId, reason: "mercenary_wage" } })).toBe(1);
  });
});

describe("barracks and deployment (GAME_SPEC 5.1)", () => {
  it("expands 10 → 40 for silver, ledgered", async () => {
    await silver(1_000_000);
    const caps: number[] = [];
    for (;;) {
      const r = await followers.expandBarracks(characterId);
      if (!r.ok) {
        expect(r.reason).toBe("barracks_max");
        break;
      }
      caps.push(r.value);
    }
    expect(caps).toEqual([15, 20, 25, 30, 35, 40]);
    const spent = f.config.barracks.expandCostSilver.reduce((a, b) => a + b, 0);
    expect((await wallet()).silver).toBe(BigInt(1_000_000 - spent));
  });

  it("deploys within the rank's slots and general limit; injured followers rest", async () => {
    const lim = { slots: 2, maxGenerals: 1 };
    const a = await merc();
    const b = await merc();
    const c = await merc();
    const g1 = await general("li_si");
    const g2 = await general("zhang_han");
    expect(await followers.setDeployed(characterId, "general", g1.id, true, lim, T0)).toEqual({
      ok: true,
      value: 0,
    });
    expect(await followers.setDeployed(characterId, "general", g2.id, true, lim, T0)).toEqual({
      ok: false,
      reason: "general_slots_full",
    });
    expect((await followers.setDeployed(characterId, "mercenary", a.id, true, lim, T0)).ok).toBe(true);
    expect(await followers.setDeployed(characterId, "mercenary", b.id, true, lim, T0)).toEqual({
      ok: false,
      reason: "follower_slots_full",
    });
    await followers.injure(characterId, "mercenary", c.id, new Date(T0 + 60_000));
    await followers.setDeployed(characterId, "mercenary", a.id, false, lim, T0);
    expect(await followers.setDeployed(characterId, "mercenary", c.id, true, lim, T0)).toEqual({
      ok: false,
      reason: "follower_injured",
    });
    expect(await followers.heal(characterId, "mercenary", c.id, T0)).toEqual({
      ok: false,
      reason: "no_wound_salve",
    });
    await give(f.config.injury.healItemId, 1);
    expect((await followers.heal(characterId, "mercenary", c.id, T0)).ok).toBe(true);
    expect((await followers.setDeployed(characterId, "mercenary", c.id, true, lim, T0)).ok).toBe(true);
  });
});

describe("summoning (GAME_SPEC 5.3.2)", () => {
  it("spends jade with a ledger row, keeps pity, logs every pull and grants summon points", async () => {
    await jade(1350);
    const r = await followers.summon(characterId, "standard", 10, "jade", T0, seededRng(42));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.results).toHaveLength(10);
    expect((await wallet()).jade).toBe(0n);
    const jl = await prisma.currencyLedger.findMany({ where: { characterId, currency: "jade" } });
    expect(jl.map((x) => [Number(x.delta), Number(x.balanceAfter), x.reason])).toEqual([
      [-1350, 0, "gacha_summon"],
    ]);
    // Duplicates auto-merge (a ★n holds 2^(n-1) copies), so the copies add up to the ten pulls.
    const held = await prisma.general.findMany({ where: { characterId } });
    expect(held.reduce((n, g) => n + 2 ** (g.stars - 1), 0)).toBe(10);
    expect(await prisma.gachaLog.count({ where: { characterId, bannerId: "standard" } })).toBe(10);
    const pity = await prisma.gachaPity.findUniqueOrThrow({
      where: { characterId_bannerId: { characterId, bannerId: "standard" } },
    });
    expect(pity.totalPulls).toBe(10);
    const ssrPlus = r.value.results.filter((x) => x.rarity === "SSR" || x.rarity === "UR").length;
    if (ssrPlus === 0) expect(pity.pullsSinceSSR).toBe(10);
    const acc = await prisma.followerAccount.findUniqueOrThrow({ where: { characterId } });
    expect(acc.summonPoints).toBe(10 * data.followers.gacha.pointsPerPull);
    expect(await prisma.currencyLedger.count({ where: { characterId, currency: "summon_points" } })).toBe(1);
  });

  it("refuses without enough jade and changes nothing", async () => {
    await jade(149);
    expect(await followers.summon(characterId, "standard", 1, "jade", T0, seededRng(1))).toEqual({
      ok: false,
      reason: "not_enough_jade",
    });
    expect((await wallet()).jade).toBe(149n);
    expect(await prisma.general.count({ where: { characterId } })).toBe(0);
    expect(await prisma.gachaPity.count({ where: { characterId } })).toBe(0);
    expect(await prisma.currencyLedger.count({ where: { characterId } })).toBe(0);
  });

  it("pity carries across sessions: the 100th pull is SSR or better even with the worst luck", async () => {
    await prisma.followerAccount.create({ data: { characterId, barracksCapacity: 40 } });
    await prisma.gachaPity.create({
      data: {
        characterId,
        bannerId: "standard",
        pullsSinceSR: 9,
        pullsSinceSSR: 99,
        pullsSinceUR: 99,
        totalPulls: 99,
      },
    });
    await give("summon_ticket", 1);
    const r = await followers.summon(characterId, "standard", 1, "ticket", T0, () => 0.999_999);
    expect(r.ok && r.value.results[0]).toMatchObject({ forced: "ssr" });
    expect(r.ok && ["SSR", "UR"].includes(r.value.results[0]!.rarity)).toBe(true);
    const pity = await prisma.gachaPity.findUniqueOrThrow({
      where: { characterId_bannerId: { characterId, bannerId: "standard" } },
    });
    expect(pity).toMatchObject({ pullsSinceSR: 0, pullsSinceSSR: 0 });
    // A pity-forced SSR+ pull also gives a soul of its rarity.
    expect(await bag(`soul_${r.ok ? r.value.results[0]!.rarity.toLowerCase() : "x"}`)).toBe(1);
  });

  it("a ten-pull always holds an SR or better (the first pity tier, no soul)", async () => {
    await jade(1350);
    const r = await followers.summon(characterId, "standard", 10, "jade", T0, () => 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.results.map((x) => x.rarity)).toEqual([...Array(9).fill("R"), "SR"]);
    expect(r.value.results[9]).toMatchObject({ forced: "sr" });
    expect(r.value.results[9]!.soulItemId).toBeUndefined();
    expect(await bag("soul_sr")).toBe(0);
    const pity = await prisma.gachaPity.findUniqueOrThrow({
      where: { characterId_bannerId: { characterId, bannerId: "standard" } },
    });
    expect(pity).toMatchObject({ pullsSinceSR: 0, pullsSinceSSR: 10, pullsSinceUR: 10 });
  });

  it("generals use their own roster: mercenaries do not block a summon, a full roster does", async () => {
    await jade(10_000);
    // A barracks full of mercenaries no longer stops summoning.
    for (let i = 0; i < f.config.barracks.start; i++) await merc();
    expect((await followers.summon(characterId, "standard", 1, "jade", T0, seededRng(1))).ok).toBe(true);
    for (let i = 0; i < f.config.generalRoster.start - 5; i++) await general("guan_yu");
    expect(await prisma.general.count({ where: { characterId } })).toBe(f.config.generalRoster.start - 4);
    expect(await followers.summon(characterId, "standard", 10, "jade", T0, seededRng(1))).toEqual({
      ok: false,
      reason: "general_roster_full",
    });
    expect((await wallet()).jade).toBe(10_000n - 150n);
  });

  it("รวมดาวอัตโนมัติ: a duplicate from a summon merges into the held copy and frees its slot", async () => {
    const held = await general("guan_yu", 1, 12, 30);
    await prisma.followerAccount.create({ data: { characterId, barracksCapacity: 10, summonPoints: 400 } });
    // pick_ssr in the point shop gives a chosen guan_yu: it merges at once.
    expect((await followers.shopBuy(characterId, "pick_ssr", "guan_yu")).ok).toBe(true);
    let rows = await prisma.general.findMany({ where: { characterId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: held.id, stars: 2, level: 12, exp: 30 });
    // Turned off, the next copy stays apart; turning it back on merges what is held.
    expect((await followers.setAutoMerge(characterId, false)).ok).toBe(true);
    await prisma.followerAccount.update({ where: { characterId }, data: { summonPoints: 1000 } });
    expect((await followers.shopBuy(characterId, "pick_ssr", "guan_yu")).ok).toBe(true);
    expect((await followers.shopBuy(characterId, "pick_ssr", "guan_yu")).ok).toBe(true);
    expect(await prisma.general.count({ where: { characterId } })).toBe(3);
    const on = await followers.setAutoMerge(characterId, true);
    expect(on.ok && on.value).toEqual([{ rowId: held.id, generalId: "guan_yu", stars: 3 }]);
    rows = await prisma.general.findMany({ where: { characterId } });
    expect(rows.map((r) => [r.id, r.stars])).toEqual([[held.id, 3]]);
  });

  it("รวมดาวอัตโนมัติ after a ten-pull reports the generals it starred up", async () => {
    await jade(1350);
    // rng 0 → every pull is the first R general of the pool (and the 10th an SR): 9 copies of one R general.
    const r = await followers.summon(characterId, "standard", 10, "jade", T0, () => 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rows = await prisma.general.findMany({ where: { characterId } });
    // 9 ★1 copies → ★4 + ★1 (8 + 1), plus the SR.
    expect(rows).toHaveLength(3);
    expect(r.value.autoMerged).toHaveLength(1);
    expect(r.value.autoMerged[0]!.stars).toBe(4);
    expect(rows.map((x) => x.stars).sort()).toEqual([1, 1, 4]);
  });

  it("a ten-pull with a full roster of duplicates merges in batches and keeps every copy accounted for", async () => {
    await jade(1350);
    await prisma.followerAccount.create({
      data: { characterId, barracksCapacity: 10, generalCapacity: f.config.generalRoster.max },
    });
    // 40 fresh copies of the first R general (what rng 0 pulls) with auto star-up off, then switch it on: one
    // batched merge of 40 copies (★6 + ★4), then the ten-pull merges again on top.
    const first = data.followers.generals.find((g) => g.rarity === "R")!.id;
    await prisma.general.createMany({
      data: Array.from({ length: 40 }, () => ({ characterId, generalDefId: first, loyalty: 70 })),
    });
    const on = await followers.setAutoMerge(characterId, true);
    expect(on.ok).toBe(true);
    const copies = async () =>
      (await prisma.general.findMany({ where: { characterId, generalDefId: first } })).reduce(
        (n, g) => n + 2 ** (g.stars - 1),
        0,
      );
    expect(await copies()).toBe(40);
    const t0 = Date.now();
    const r = await followers.summon(characterId, "standard", 10, "jade", T0, () => 0);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.ok).toBe(true);
    expect(await copies()).toBe(49); // 9 R pulls of the same general; the 10th is the SR guarantee
    expect(await prisma.gachaLog.count({ where: { characterId } })).toBe(10);
    // No two fresh copies with the same stars are left unmerged below the cap.
    const rows = await prisma.general.findMany({ where: { characterId, generalDefId: first } });
    const cap = f.stars.copiesPerStar.length;
    for (const st of new Set(rows.map((x) => x.stars)))
      if (st < cap) expect(rows.filter((x) => x.stars === st).length).toBeLessThan(2);
  });

  it("releases an unwanted general; deployed ones need a recall, valuable ones a confirmation", async () => {
    const r = await general("xu_huang");
    const ssr = await general("guan_yu");
    const levelled = await general("xu_huang", 1, 5);
    const out = await general("fan_kuai");
    await prisma.general.update({ where: { id: out.id }, data: { activeSlot: 0 } });
    expect(await followers.releaseGeneral(characterId, out.id, true)).toEqual({
      ok: false,
      reason: "recall_first",
    });
    expect(await followers.releaseGeneral(characterId, ssr.id, false)).toEqual({
      ok: false,
      reason: "release_needs_confirm",
    });
    expect(await followers.releaseGeneral(characterId, levelled.id, false)).toEqual({
      ok: false,
      reason: "release_needs_confirm",
    });
    expect(await followers.releaseGeneral(characterId, r.id, false)).toEqual({ ok: true, value: undefined });
    expect(await followers.releaseGeneral(characterId, ssr.id, true)).toEqual({ ok: true, value: undefined });
    expect(await followers.releaseGeneral(characterId, r.id, true)).toEqual({
      ok: false,
      reason: "unknown_follower",
    });
    expect((await prisma.general.findMany({ where: { characterId } })).map((g) => g.id).sort()).toEqual(
      [levelled.id, out.id].sort(),
    );
    expect(await prisma.auditLog.count({ where: { action: "general.release" } })).toBeGreaterThanOrEqual(2);
  });

  it("the summon-point shop sells souls and a chosen general", async () => {
    await prisma.followerAccount.create({ data: { characterId, barracksCapacity: 10, summonPoints: 250 } });
    expect(await followers.shopBuy(characterId, "pick_ssr", "bai_qi")).toEqual({
      ok: false,
      reason: "bad_general_choice",
    });
    const r = await followers.shopBuy(characterId, "pick_ssr", "guan_yu");
    expect(r.ok).toBe(true);
    expect(await followers.shopBuy(characterId, "soul_ssr", undefined)).toEqual({
      ok: false,
      reason: "not_enough_points",
    });
    expect((await followers.shopBuy(characterId, "soul_sr", undefined)).ok).toBe(true);
    expect(await bag("soul_sr")).toBe(1);
    const acc = await prisma.followerAccount.findUniqueOrThrow({ where: { characterId } });
    expect(acc.summonPoints).toBe(250 - 200 - 40);
  });
});

describe("merging (GAME_SPEC 5.3.0)", () => {
  it("merging a different general is rejected", async () => {
    const a = await general("guan_yu");
    const b = await general("zhang_fei");
    expect(await followers.merge(characterId, a.id, b.id, true)).toEqual({
      ok: false,
      reason: "merge_different_general",
    });
    expect(await prisma.general.count({ where: { characterId } })).toBe(2);
  });

  it("merging a different star count is rejected", async () => {
    const a = await general("guan_yu", 2);
    const b = await general("guan_yu", 1);
    expect(await followers.merge(characterId, a.id, b.id, true)).toEqual({
      ok: false,
      reason: "merge_different_stars",
    });
    expect((await prisma.general.findUniqueOrThrow({ where: { id: a.id } })).stars).toBe(2);
  });

  it("two copies with the same stars make stars + 1; a levelled material needs the second confirmation", async () => {
    const a = await general("guan_yu", 1, 5);
    const b = await general("guan_yu", 1, 10, 100);
    expect(await followers.merge(characterId, a.id, b.id, false)).toEqual({
      ok: false,
      reason: "merge_needs_confirm",
    });
    const r = await followers.merge(characterId, a.id, b.id, true);
    expect(r.ok && r.value.stars).toBe(2);
    const after = await prisma.general.findUniqueOrThrow({ where: { id: a.id } });
    // The higher level is kept; 80% of the other's EXP comes back as manuals.
    expect(after).toMatchObject({ stars: 2, level: 10, exp: 100 });
    expect(await prisma.general.count({ where: { characterId } })).toBe(1);
    expect(await bag("general_exp_manual")).toBe(r.ok ? r.value.manuals : -1);
  });

  it("souls stand in for copies", async () => {
    const a = await general("li_si", 2);
    await give("soul_sr", 1);
    expect(await followers.merge(characterId, a.id, null, true)).toEqual({
      ok: false,
      reason: "not_enough_souls",
    });
    await give("soul_sr", 1);
    const r = await followers.merge(characterId, a.id, null, true);
    expect(r.ok && r.value.stars).toBe(3);
    expect(await bag("soul_sr")).toBe(0);
  });
});
