import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadGameData } from "../gameData.ts";
import {
  activeBonds,
  applyMercExp,
  bondTotals,
  counterMultiplier,
  followerSlots,
  generalCombatStats,
  lineChangeCheck,
  mercCombatStats,
  mercenaryName,
  mergeCheck,
  mergeOutcome,
  planAutoMerge,
  promotionCheck,
  rankMeets,
  rollApplicant,
  rollGrowth,
  totalExp,
  wageDay,
  zeroStats,
  type MergeSide,
} from "../formulas/followers.ts";
import { seededRng } from "../formulas/rng.ts";
import { MERC_STATS } from "../schemas/followers.ts";

const data = loadGameData();
const f = data.followers;
const cls = (id: string) => f.classById.get(id)!;

describe("follower data (GAME_SPEC 5.2.2)", () => {
  it("has a 5-tier tree with 6 main lines and 12 sub-lines at tier 5", () => {
    const byTier = (t: number) => f.merc.classes.filter((c) => c.tier === t);
    expect(byTier(1).map((c) => c.id)).toEqual(["recruit"]);
    expect(new Set(byTier(2).map((c) => c.line)).size).toBe(6);
    expect(byTier(3)).toHaveLength(12);
    expect(byTier(4)).toHaveLength(12);
    expect(byTier(5)).toHaveLength(12);
    expect(cls("stone_shield_host").parent).toBe("iron_shield_guard");
    expect(cls("shield_swordsman").growthRates.vit).toBeGreaterThan(cls("swordsman").growthRates.vit);
    // Spec example: sword line STR 60%, VIT 50%, AGI 35%, INT 10%, SPI 15%, HP 70%.
    expect(cls("swordsman").growthRates).toEqual({
      str: 0.6,
      agi: 0.35,
      int: 0.1,
      vit: 0.5,
      spi: 0.15,
      hp: 0.7,
    });
  });

  it("follower items, drops and NPCs are merged into the game data", () => {
    expect(data.itemById.get("promotion_token_gold")?.name.en).toBe("Gold Promotion Token");
    expect(data.itemById.get("soul_ur")).toBeDefined();
    expect(data.dropTables.tables.grey_wolf!.items.some((i) => i.itemId === "material_war_horn")).toBe(true);
    // The spec's original wooden-token drop is untouched.
    expect(data.dropTables.tables.grey_wolf!.items.some((i) => i.itemId === "promotion_token_wood")).toBe(
      true,
    );
  });
});

describe("slots and rank (GAME_SPEC 5.1, 5.3.4)", () => {
  it("follower slots grow with military rank", () => {
    expect(followerSlots(f.config, 0)).toEqual({ openWorld: 2, dungeon: 3, maxGenerals: 2 });
    expect(followerSlots(f.config, 7)).toEqual({ openWorld: 2, dungeon: 3, maxGenerals: 2 });
    expect(followerSlots(f.config, 5)).toEqual({ openWorld: 3, dungeon: 4, maxGenerals: 4 });
    expect(followerSlots(f.config, 1)).toEqual({ openWorld: 3, dungeon: 5, maxGenerals: 6 });
  });
  it("rank 9 is the lowest; rank 0 meets nothing", () => {
    expect(rankMeets(0, 9)).toBe(false);
    expect(rankMeets(9, 9)).toBe(true);
    expect(rankMeets(6, 5)).toBe(false);
    expect(rankMeets(5, 5)).toBe(true);
    expect(rankMeets(1, 5)).toBe(true);
  });
});

describe("mercenaries (GAME_SPEC 5.2)", () => {
  it("applicants have a quality, 1–2 compatible traits and the camp's region", () => {
    const rng = seededRng(3);
    const qualities = [0, 0, 0];
    for (let i = 0; i < 20_000; i++) {
      const a = rollApplicant(f.recruit, f.traits, "jizhou", rng);
      qualities[a.quality - 1]!++;
      expect(a.traits.length).toBeGreaterThanOrEqual(1);
      expect(a.traits.length).toBeLessThanOrEqual(2);
      expect(a.traits.includes("brave") && a.traits.includes("timid")).toBe(false);
      expect(a.originRegionId).toBe("jizhou");
      expect(a.hireCost).toBe(f.recruit.hireCostSilver[a.quality - 1]);
    }
    expect(qualities[2]! / 20_000).toBeCloseTo(f.recruit.qualityWeights[2]!, 1); // ★3 is rare
    expect(qualities[0]!).toBeGreaterThan(qualities[1]!);
  });

  it("names come from the seed in both languages", () => {
    expect(mercenaryName(21, f.recruit.names, "en")).toBe("Li Shan");
    expect(mercenaryName(21, f.recruit.names, "th")).toBe("หลี่ซาน");
  });

  it("growth roll: every level gains something, leaps are +2, quality raises the odds", () => {
    const rates = cls("swordsman").growthRates;
    // Nothing passes → +1 to the line's best stat (HP 70% for swords).
    const none = rollGrowth(rates, 1, [], f.merc.growth, () => 0.99);
    expect(none.guaranteed).toBe(true);
    expect(none.gains).toEqual({ ...zeroStats(), hp: 1 });
    // Everything passes and every pass leaps.
    const all = rollGrowth(rates, 1, [], f.merc.growth, () => 0);
    expect(MERC_STATS.every((k) => all.gains[k] === 2)).toBe(true);
    expect(all.leaps).toHaveLength(6);

    const avg = (quality: number) => {
      const rng = seededRng(11);
      let sum = 0;
      for (let i = 0; i < 20_000; i++) sum += rollGrowth(rates, quality, [], f.merc.growth, rng).gains.str;
      return sum / 20_000;
    };
    // E[str] ≈ p × (1 + leapChance): ★1 0.6 × 1.1 = 0.66, ★3 0.7 × 1.1 = 0.77.
    expect(avg(1)).toBeCloseTo(0.66, 1);
    expect(avg(3)).toBeCloseTo(0.77, 1);
    expect(avg(3)).toBeGreaterThan(avg(1));
  });

  it("traits change growth odds", () => {
    const nimble = f.traits.find((t) => t.id === "nimble")!;
    // 0.36 just misses the sword line's 35% AGI chance, but passes with nimble's +8%.
    const rng = () => 0.36;
    expect(rollGrowth(cls("swordsman").growthRates, 1, [], f.merc.growth, rng).gains.agi).toBe(0);
    expect(rollGrowth(cls("swordsman").growthRates, 1, [nimble], f.merc.growth, rng).gains.agi).toBe(1);
  });

  it("EXP stops at the tier's max level until promotion", () => {
    const r = applyMercExp({ level: 9, exp: 0 }, 1e9, f.merc, 1);
    expect(r).toEqual({ level: 10, exp: 0, levelsGained: 1 });
    expect(applyMercExp({ level: 10, exp: 0 }, 1000, f.merc, 1)).toEqual({
      level: 10,
      exp: 0,
      levelsGained: 0,
    });
    expect(applyMercExp({ level: 10, exp: 0 }, 1e9, f.merc, 2).level).toBe(25);
  });

  describe("promotion (GAME_SPEC 5.2.3)", () => {
    const merc = { classId: "recruit", tier: 1, level: 10 };
    const bag = (items: Record<string, number>) => (id: string) => items[id] ?? 0;

    it("is rejected without a token", () => {
      expect(promotionCheck(merc, "swordsman", f, bag({}), 99_999)).toEqual({
        ok: false,
        code: "no_promotion_token",
      });
    });
    it("is rejected below the tier's max level", () => {
      const low = { ...merc, level: 9 };
      expect(promotionCheck(low, "swordsman", f, bag({ promotion_token_wood: 5 }), 99_999)).toEqual({
        ok: false,
        code: "promotion_level_too_low",
      });
    });
    it("is rejected into a class that is not a child, or without the fee", () => {
      const have = bag({ promotion_token_wood: 1 });
      expect(promotionCheck(merc, "shield_swordsman", f, have, 99_999)).toMatchObject({
        code: "bad_promotion_class",
      });
      expect(promotionCheck(merc, "swordsman", f, have, 10)).toMatchObject({ code: "not_enough_silver" });
    });
    it("tier 3 → 4 also needs the line material; tier 5 is final", () => {
      const t3 = { classId: "shield_swordsman", tier: 3, level: 45 };
      const tokens = { promotion_token_silver: 1 };
      expect(promotionCheck(t3, "iron_shield_guard", f, bag(tokens), 1e9)).toMatchObject({
        code: "no_line_material",
      });
      const ok = promotionCheck(t3, "iron_shield_guard", f, bag({ ...tokens, material_sword_steel: 5 }), 1e9);
      expect(ok.ok && ok.cost).toEqual({
        tokenItemId: "promotion_token_silver",
        tokenQty: 1,
        materialItemId: "material_sword_steel",
        materialQty: 5,
        feeSilver: 8000,
      });
      const t5 = { classId: "stone_shield_host", tier: 5, level: 100 };
      expect(promotionCheck(t5, "x", f, bag({}), 1e9)).toMatchObject({ code: "max_tier" });
    });
    it("passes with the token at max level", () => {
      const r = promotionCheck(merc, "archer", f, bag({ promotion_token_wood: 1 }), 500);
      expect(r.ok).toBe(true);
    });
    it("a line-change manual moves to another class of the same tier only", () => {
      expect(lineChangeCheck({ classId: "swordsman", tier: 2 }, "archer", f.classById)).toBeNull();
      expect(lineChangeCheck({ classId: "swordsman", tier: 2 }, "swordsman", f.classById)).toBe(
        "bad_line_change",
      );
      expect(lineChangeCheck({ classId: "swordsman", tier: 2 }, "longbowman", f.classById)).toBe(
        "bad_line_change",
      );
      expect(lineChangeCheck({ classId: "recruit", tier: 1 }, "recruit", f.classById)).toBe(
        "bad_line_change",
      );
    });
  });

  it("wages: paid days raise morale, three unpaid days in a row make the mercenary desert", () => {
    const cfg = f.recruit.morale;
    let m = { morale: 80, unpaidDays: 0 };
    let d = wageDay(m, false, cfg);
    expect(d).toEqual({ paid: false, morale: 55, unpaidDays: 1, deserted: false });
    m = d;
    d = wageDay(m, true, cfg);
    expect(d).toEqual({ paid: true, morale: 60, unpaidDays: 0, deserted: false });
    m = { morale: 60, unpaidDays: 0 };
    for (let i = 0; i < 3; i++) m = d = wageDay(m, false, cfg);
    expect(d.deserted).toBe(true);
  });

  it("stats: quality, origin, morale and traits all count", () => {
    const base = {
      classId: "swordsman",
      level: 10,
      quality: 1,
      traits: [] as string[],
      originRegionId: "jizhou",
      morale: 100,
      stats: { spread: zeroStats(), growth: zeroStats() },
    };
    const s = (o: Partial<typeof base>) => mercCombatStats({ ...base, ...o }, f, data.stats);
    expect(s({ quality: 3 }).atk).toBeGreaterThan(s({}).atk);
    expect(s({ morale: 0 }).atk).toBeLessThan(s({}).atk);
    expect(s({ traits: ["sturdy"] }).maxHp).toBe(Math.round(s({}).maxHp * 1.1));
    // Yanzhou gives the sword line +3%.
    expect(s({ originRegionId: "yanzhou" }).atk).toBeGreaterThanOrEqual(s({}).atk);
  });

  it("a ★3 tier-5 mercenary is in the SR–SSR range of a general at the same level (GAME_SPEC 5.2.4)", () => {
    const rng = seededRng(5);
    const growth = zeroStats();
    const rates = cls("twin_swordsman").growthRates;
    for (let l = 1; l < 70; l++) {
      const g = rollGrowth(rates, 3, [], f.merc.growth, rng).gains;
      for (const k of MERC_STATS) growth[k] += g[k];
    }
    const merc = mercCombatStats(
      {
        classId: "shadow_blade_master",
        level: 70,
        quality: 3,
        traits: [],
        originRegionId: "yongzhou",
        morale: 100,
        stats: { spread: { str: 2, agi: 2, int: 2, vit: 2, spi: 2, hp: 2 }, growth },
      },
      f,
      data.stats,
    );
    const gen = (id: string) => generalCombatStats(f.generalById.get(id)!, 70, 1, f.stars);
    const sr = gen("li_si");
    const ur = gen("bai_qi");
    expect(merc.atk).toBeGreaterThan(sr.atk);
    expect(merc.atk).toBeLessThan(ur.atk * 1.15);
  });

  it("counters: spear → cavalry → bow → sword/axe → spear; support is neutral", () => {
    const c = f.merc.counters;
    expect(counterMultiplier(c, "spear", "cavalry")).toBe(1.2);
    expect(counterMultiplier(c, "cavalry", "spear")).toBe(0.85);
    expect(counterMultiplier(c, "bow", "axe")).toBe(1.2);
    expect(counterMultiplier(c, "axe", "spear")).toBe(1.2);
    expect(counterMultiplier(c, "support", "spear")).toBe(1);
    expect(counterMultiplier(c, "sword", "support")).toBe(1);
  });
});

describe("generals (GAME_SPEC 5.3)", () => {
  const side = (o: Partial<MergeSide>): MergeSide => ({
    id: "a",
    generalDefId: "guan_yu",
    stars: 1,
    level: 1,
    exp: 0,
    ...o,
  });

  it("stars need 1/2/4/8/16/32 copies and add 15% per star", () => {
    expect(f.stars.copiesPerStar).toEqual([1, 2, 4, 8, 16, 32]);
    const def = f.generalById.get("guan_yu")!;
    const s1 = generalCombatStats(def, 10, 1, f.stars);
    const s3 = generalCombatStats(def, 10, 3, f.stars);
    expect(s3.atk).toBe(Math.round(s1.atk * 1.3));
    expect(generalCombatStats(def, 10, 1, f.stars, 0.5).atk).toBe(Math.round(s1.atk * 0.5));
  });

  it("merging a different general is rejected", () => {
    expect(mergeCheck(side({}), side({ id: "b", generalDefId: "zhao_yun" }), f.stars, null)).toEqual({
      ok: false,
      code: "merge_different_general",
    });
  });
  it("merging a different star count is rejected", () => {
    expect(mergeCheck(side({ stars: 2 }), side({ id: "b", stars: 1 }), f.stars, null)).toEqual({
      ok: false,
      code: "merge_different_stars",
    });
  });
  it("merging with itself, past ★6 or with a deployed material is rejected", () => {
    expect(mergeCheck(side({}), side({}), f.stars, null)).toMatchObject({ code: "merge_same_unit" });
    expect(mergeCheck(side({ stars: 6 }), side({ id: "b", stars: 6 }), f.stars, null)).toMatchObject({
      code: "merge_max_stars",
    });
    expect(mergeCheck(side({}), side({ id: "b", active: true }), f.stars, null)).toMatchObject({
      code: "merge_material_deployed",
    });
  });
  it("same general, same stars → stars + 1; souls stand in for copies", () => {
    expect(mergeCheck(side({ stars: 3 }), side({ id: "b", stars: 3 }), f.stars, null)).toEqual({
      ok: true,
      soulsNeeded: 0,
    });
    expect(mergeCheck(side({ stars: 3 }), null, f.stars, { have: 3 })).toMatchObject({
      code: "not_enough_souls",
    });
    expect(mergeCheck(side({ stars: 3 }), null, f.stars, { have: 4 })).toEqual({ ok: true, soulsNeeded: 4 });
  });
  it("keeps the higher level and refunds 80% of the other's EXP as manuals", () => {
    const curve = f.stars.expCurve;
    const target = side({ level: 5, exp: 10 });
    const material = side({ id: "b", level: 20, exp: 0 });
    const out = mergeOutcome(target, material, f.stars);
    expect(out.stars).toBe(2);
    expect(out.level).toBe(20);
    expect(out.refundManuals).toBe(Math.floor((totalExp(5, 10, curve) * 0.8) / f.stars.expPerManual));
  });

  it("bonds activate with enough members deployed together", () => {
    expect(activeBonds(f.bonds, ["liu_bang", "han_xin"]).map((b) => b.id)).toEqual([]);
    expect(activeBonds(f.bonds, ["liu_bang", "han_xin", "zhang_liang"]).map((b) => b.id)).toEqual([
      "han_founders",
    ]);
    const t = bondTotals(activeBonds(f.bonds, ["lu_bu", "xiang_yu", "bai_qi", "meng_tian"]));
    expect(t).toEqual({
      atkPercent: 0.2,
      hpPercent: 0,
      mercDefPercent: 0.15,
      loyaltyLossPerMinuteInCombat: 1,
    });
  });
});

describe("general profiles (general_lore.json)", () => {
  const f = loadGameData().followers;
  const assets = new URL("../../../apps/client/public/assets/", import.meta.url);

  it("every general has a profile with history in both languages and a Wikipedia link", () => {
    expect(f.lore.map((l) => l.id).sort()).toEqual(f.generals.map((g) => g.id).sort());
    for (const l of f.lore) {
      expect(l.history.th.length, l.id).toBeGreaterThan(0);
      expect(l.history.en.length, l.id).toBe(l.history.th.length);
      expect(l.wiki.en, l.id).toMatch(/^https:\/\/en\.wikipedia\.org\/wiki\//);
    }
  });

  it("every portrait file exists and is credited with its Commons page", () => {
    for (const l of f.lore) {
      if (!l.portrait) continue;
      expect(existsSync(new URL(l.portrait.file, assets)), l.portrait.file).toBe(true);
      expect(l.portrait.sourceUrl, l.id).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    }
  });

  it("every general has the game's drawn portrait", () => {
    for (const g of f.generals)
      expect(existsSync(new URL(`portraits/game/${g.id}.svg`, assets)), g.id).toBe(true);
    for (const l of f.lore) if (l.art) expect(existsSync(new URL(l.art, assets)), l.art).toBe(true);
  });

  it("the Four Beauties and the women generals are summonable and share bonds", () => {
    const women = ["xi_shi", "wang_zhaojun", "diao_chan", "yang_guifei", "fu_hao", "lady_pingyang"];
    for (const id of [...women, "sun_shangxiang", "liang_hongyu", "qin_liangyu", "wu_zetian"])
      expect(f.generalById.has(id), id).toBe(true);
    expect(f.bonds.find((b) => b.id === "four_beauties")!.members).toEqual([
      "xi_shi",
      "wang_zhaojun",
      "diao_chan",
      "yang_guifei",
    ]);
    const banner = f.gacha.banners.find((b) => b.id === "beauties_and_heroines")!;
    expect(banner.rateUp!.generals).toEqual(expect.arrayContaining(women));
  });
});

describe("รวมดาวอัตโนมัติ (auto star-up)", () => {
  const g = (id: string, over: Partial<MergeSide> = {}): MergeSide => ({
    id,
    generalDefId: "guan_yu",
    stars: 1,
    level: 1,
    exp: 0,
    ...over,
  });

  it("a duplicate merges into the first copy; four ★1 cascade into one ★3", () => {
    expect(planAutoMerge([g("a"), g("b")], ["guan_yu"], f.stars)).toEqual([
      { targetId: "a", materialId: "b", stars: 2 },
    ]);
    const steps = planAutoMerge([g("a"), g("b"), g("c"), g("d")], ["guan_yu"], f.stars);
    expect(steps.map((s) => s.materialId).sort()).toEqual(["b", "c", "d"]);
    expect(steps.at(-1)).toEqual({ targetId: "a", materialId: expect.any(String), stars: 3 });
  });

  it("keeps the levelled or deployed copy and never uses one up", () => {
    expect(planAutoMerge([g("new"), g("old", { level: 20, exp: 5 })], ["guan_yu"], f.stars)).toEqual([
      { targetId: "old", materialId: "new", stars: 2 },
    ]);
    expect(planAutoMerge([g("a"), g("out", { active: true })], ["guan_yu"], f.stars)).toEqual([
      { targetId: "out", materialId: "a", stars: 2 },
    ]);
    // Two levelled copies, or a deployed one as the only spare: nothing happens without the player.
    expect(planAutoMerge([g("a", { level: 2 }), g("b", { level: 3 })], ["guan_yu"], f.stars)).toEqual([]);
  });

  it("only merges equal stars, other generals, or below the star cap", () => {
    expect(planAutoMerge([g("a", { stars: 2 }), g("b")], ["guan_yu"], f.stars)).toEqual([]);
    expect(
      planAutoMerge([g("a"), g("b", { generalDefId: "zhao_yun" })], ["guan_yu", "zhao_yun"], f.stars),
    ).toEqual([]);
    expect(planAutoMerge([g("a"), g("b")], ["zhao_yun"], f.stars)).toEqual([]);
    const cap = f.stars.copiesPerStar.length;
    expect(planAutoMerge([g("a", { stars: cap }), g("b", { stars: cap })], ["guan_yu"], f.stars)).toEqual([]);
  });
});
