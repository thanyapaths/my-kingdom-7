import { describe, expect, it } from "vitest";
import { loadGameData } from "../gameData.ts";
import { parseClientMessage } from "../schemas/messages.ts";
import { seededRng } from "../formulas/rng.ts";
import {
  enhanceChance,
  enhanceSilver,
  enhanceStoneFor,
  rollEnhance,
  type EnhanceState,
} from "../formulas/enhance.ts";
import {
  compareOptionSets,
  enhancedStats,
  gearContribution,
  isEquipment,
  optionMax,
  optionPool,
  rollDropOptions,
} from "../formulas/itemOptions.ts";
import {
  applyCraftExp,
  craftedColor,
  craftExpGain,
  craftExpToNext,
  craftGradeChances,
  craftGradeFor,
  craftHighGradeMultiplier,
  materialBonus,
  rollCraft,
  rollDismantle,
} from "../formulas/craft.ts";

const d = loadGameData();
const N = 1_000_000;
const TOL = 0.001; // ±0.1 percentage points
const equipment = d.items.filter(isEquipment);
const jian = d.itemById.get("iron_jian")!;

describe("enhancement (GAME_SPEC 6.1)", () => {
  it("simulating 1,000,000 attempts per step gives the success rates of enhance.json (±0.1%)", () => {
    const rng = seededRng(61);
    for (let level = 0; level < 10; level++) {
      let ok = 0;
      for (let i = 0; i < N; i++) if (rollEnhance(d.enhance, { level, failStack: 0 }, {}, rng).success) ok++;
      expect(Math.abs(ok / N - d.enhance.steps[level]!.chance), `+${level}→+${level + 1}`).toBeLessThan(TOL);
    }
  });

  it("simulating 1,000,000 enhancements with fail stacks, talismans and an event rate matches the configured chances (±0.1%)", () => {
    const rng = seededRng(62);
    const rate = 1.5;
    let item: EnhanceState = { level: 0, failStack: 0 };
    let expected = 0;
    let successes = 0;
    let bad = 0;
    // Per step: attempts and successes, compared with the mean configured chance of the attempts made there.
    const perStep = Array.from({ length: 10 }, () => ({ n: 0, ok: 0, expected: 0 }));
    for (let i = 0; i < N; i++) {
      const fortune = i % 3 === 0;
      const protect = i % 5 === 0;
      const chance = enhanceChance(d.enhance, item.level, item.failStack, rate, fortune);
      const out = rollEnhance(d.enhance, item, { rate, fortune, protect }, rng);
      if (out.chance !== chance || out.to < 0) bad++;
      expected += chance;
      const st = perStep[item.level]!;
      st.n++;
      st.expected += chance;
      if (out.success) {
        successes++;
        st.ok++;
      }
      item = out.to >= 10 ? { level: 0, failStack: 0 } : { level: out.to, failStack: out.failStack };
    }
    // Items never break and never drop below +0.
    expect(bad).toBe(0);
    expect(Math.abs(successes / N - expected / N)).toBeLessThan(TOL);
    for (const [lvl, st] of perStep.entries())
      if (st.n > 100_000)
        expect(Math.abs(st.ok / st.n - st.expected / st.n), `step ${lvl}`).toBeLessThan(TOL);
  });

  it("chance = base × rate + 3% per stacked failure + 10% fortune, capped at 100%", () => {
    expect(enhanceChance(d.enhance, 5, 0)).toBeCloseTo(0.6);
    expect(enhanceChance(d.enhance, 5, 2)).toBeCloseTo(0.66);
    expect(enhanceChance(d.enhance, 9, 0, 1, true)).toBeCloseTo(0.2);
    expect(enhanceChance(d.enhance, 9, 1, 2, true)).toBeCloseTo(0.33);
    expect(enhanceChance(d.enhance, 2, 10, 1, true)).toBe(1);
    expect(enhanceChance(d.enhance, 10, 0)).toBe(0);
  });

  it("failures keep the level below +5, lose one level from +5 up unless protected; fail stacks reset on success", () => {
    const never = () => 0.999999;
    const always = () => 0;
    expect(rollEnhance(d.enhance, { level: 3, failStack: 1 }, {}, never)).toMatchObject({
      success: false,
      to: 3,
      failStack: 2,
      saved: false,
    });
    expect(rollEnhance(d.enhance, { level: 7, failStack: 0 }, {}, never)).toMatchObject({
      to: 6,
      failStack: 1,
    });
    expect(rollEnhance(d.enhance, { level: 7, failStack: 0 }, { protect: true }, never)).toMatchObject({
      to: 7,
      saved: true,
    });
    // Protection on a step that cannot lose a level saves nothing.
    expect(rollEnhance(d.enhance, { level: 2, failStack: 0 }, { protect: true }, never).saved).toBe(false);
    expect(rollEnhance(d.enhance, { level: 7, failStack: 4 }, {}, always)).toMatchObject({
      success: true,
      to: 8,
      failStack: 0,
    });
  });

  it("main stats grow by the cumulative bonus; stones follow the item level; silver grows with level", () => {
    expect(enhancedStats(jian, 0, d.enhance)).toEqual({ atk: 22 });
    expect(enhancedStats(jian, 10, d.enhance)).toEqual({ atk: Math.round(22 * 1.65) });
    expect(enhanceStoneFor(d.enhance, jian)).toBe("enhance_stone_low");
    expect(enhanceStoneFor(d.enhance, { ...jian, levelReq: 50 })).toBe("enhance_stone_mid");
    expect(enhanceStoneFor(d.enhance, { ...jian, levelReq: 120 })).toBe("enhance_stone_high");
    expect(enhanceSilver(d.enhance, jian, 9)).toBeGreaterThan(enhanceSilver(d.enhance, jian, 0));
  });
});

describe("item options (GAME_SPEC 6.2)", () => {
  it("drops roll 0–2 lines at 40–80% from monsters and 1–3 at 50–90% from bosses, fitting the slot, no repeats", () => {
    const rng = seededRng(7);
    for (const def of equipment)
      for (let i = 0; i < 300; i++) {
        for (const source of ["monster", "boss"] as const) {
          const o = rollDropOptions(d.itemOptions, def, source, rng);
          const src = d.itemOptions.sources[source];
          const counts = src.lines.map((l) => l.count);
          expect(o.lines.length).toBeGreaterThanOrEqual(Math.min(...counts));
          expect(o.lines.length).toBeLessThanOrEqual(Math.max(...counts));
          expect(new Set(o.lines.map((l) => l.id)).size).toBe(o.lines.length);
          for (const l of o.lines) {
            const opt = d.optionById.get(l.id)!;
            expect(opt.slots).toContain(def.slot);
            expect(l.roll).toBeGreaterThanOrEqual(src.valueRange[0]);
            expect(l.roll).toBeLessThanOrEqual(src.valueRange[1]);
            expect(l.value).toBeLessThanOrEqual(optionMax(opt, def, d.itemOptions) + 1);
            if (source === "monster") expect(l.special).toBeUndefined();
          }
        }
      }
  });

  it("crafted items have more options than dropped items in every case of the test set", () => {
    /*
     * Test set: every equipment item × 2,000 seeds × {monster, boss} drops × {no bonus, Mohist crafter 20 levels
     * above the recipe during a ×2 event}. Each case crafts the item and drops the same item from one random stream
     * (same luck), so the comparison isolates the source. "More options" = more option lines, or the same number of
     * lines with every line rolled higher (GAME_SPEC 6.2: ของคราฟต์ดีกว่าของดรอปเสมอในแง่ออปชั่น).
     */
    const bonuses = [
      craftGradeChances(d.crafting, 1),
      craftGradeChances(
        d.crafting,
        craftHighGradeMultiplier(d.crafting, {
          craftLevel: 21,
          recipeLevel: 1,
          materialBonus: 0.05,
          school: "mohist",
          rate: 2,
        }),
      ),
    ];
    let cases = 0;
    let moreLines = 0;
    const failures: string[] = [];
    for (const def of equipment)
      for (let seed = 1; seed <= 2000; seed++)
        for (const source of ["monster", "boss"] as const)
          for (const chances of bonuses) {
            const crafted = rollCraft(d.itemOptions, d.crafting, def, chances, seededRng(seed)).options.lines;
            const dropped = rollDropOptions(d.itemOptions, def, source, seededRng(seed)).lines;
            cases++;
            const better =
              compareOptionSets(crafted, dropped) > 0 &&
              crafted.length >= dropped.length &&
              dropped.every((l, i) => crafted[i]!.roll > l.roll);
            if (!better) failures.push(`${def.id} seed ${seed} ${source}`);
            if (crafted.length > dropped.length) moreLines++;
          }
    expect(failures).toEqual([]);
    expect(cases).toBe(equipment.length * 2000 * 4);
    expect(moreLines / cases).toBeGreaterThan(0.6);
  });

  it("option lines feed the character: flat stats, percent bonuses, qi gain; unsupported effects are kept aside", () => {
    const g = gearContribution(
      jian,
      5,
      {
        source: "craft",
        craftGrade: "fine",
        lines: [
          { id: "str", value: 6, roll: 0.75 },
          { id: "atk_pct", value: 0.05, roll: 0.8 },
          { id: "lifesteal", value: 0.02, roll: 0.7 },
        ],
      },
      d.enhance,
      d.optionById,
    );
    expect(g.stats.atk).toBe(Math.round(22 * 1.19));
    expect(g.flat.str).toBe(6);
    expect(g.percent.atk).toBe(0.05);
    expect(g.percent.matk).toBe(0.05);
    expect(g.pending.lifesteal).toBe(0.02);
    expect(gearContribution(jian, 0, null, d.enhance, d.optionById).flat).toEqual({});
  });
});

describe("crafting (GAME_SPEC 6.3)", () => {
  it("simulating 1,000,000 crafts gives the grade rates of crafting.json (±0.1%)", () => {
    const rng = seededRng(63);
    const chances = craftGradeChances(d.crafting, 1);
    expect(chances).toEqual(d.crafting.grades.map((g) => g.chance));
    const counts = new Map<string, number>();
    let wrongLines = 0;
    for (let i = 0; i < N; i++) {
      const r = rollCraft(d.itemOptions, d.crafting, jian, chances, rng);
      counts.set(r.grade.id, (counts.get(r.grade.id) ?? 0) + 1);
      if (r.options.lines.length !== r.grade.lines) wrongLines++;
    }
    expect(wrongLines).toBe(0);
    for (const g of d.crafting.grades)
      expect(Math.abs((counts.get(g.id) ?? 0) / N - g.chance), g.id).toBeLessThan(TOL);
  });

  it("simulating 1,000,000 grade rolls during a craftGreatSuccess ×2 event matches the boosted chances (±0.1%)", () => {
    const rng = seededRng(64);
    const chances = craftGradeChances(d.crafting, 2);
    expect(chances[0]).toBeCloseTo(1 - 2 * (0.28 + 0.1 + 0.02));
    const counts = d.crafting.grades.map(() => 0);
    for (let i = 0; i < N; i++) {
      const g = craftGradeFor(d.crafting, chances, rng());
      counts[d.crafting.grades.indexOf(g)]!++;
    }
    counts.forEach((c, i) => expect(Math.abs(c / N - chances[i]!)).toBeLessThan(TOL));
  });

  it("grades: common 2 lines, fine 3, superior 3 at ≥80%, masterwork 4 with one special; colour and signature", () => {
    const byGrade = (u: number) => {
      // First draw picks the grade; the rest come from a seeded stream.
      const rest = seededRng(5);
      let first = true;
      return rollCraft(d.itemOptions, d.crafting, jian, craftGradeChances(d.crafting, 1), () => {
        if (first) {
          first = false;
          return u;
        }
        return rest();
      });
    };
    const common = byGrade(0.1);
    expect(common.grade.id).toBe("common");
    expect(common.options.lines).toHaveLength(2);
    const superior = byGrade(0.95);
    expect(superior.grade.id).toBe("superior");
    expect(superior.options.lines).toHaveLength(3);
    for (const l of superior.options.lines) expect(l.roll).toBeGreaterThanOrEqual(0.8);
    const master = byGrade(0.995);
    expect(master.grade.id).toBe("masterwork");
    expect(master.options.lines).toHaveLength(4);
    expect(master.options.lines.filter((l) => l.special)).toHaveLength(1);
    expect(craftedColor(master.grade, jian)).toBe("gold");
    expect(craftedColor(common.grade, d.itemById.get("crescent_glaive")!)).toBe("blue");
    expect(master.grade.signature).toBe(true);
    expect(common.grade.signature).toBe(false);
  });

  it("a catalyst fixes the first line; bonuses raise only the higher grades", () => {
    const r = rollCraft(
      d.itemOptions,
      d.crafting,
      jian,
      craftGradeChances(d.crafting, 1),
      seededRng(3),
      "crit",
    );
    expect(r.options.lines[0]!.id).toBe("crit");
    const base = craftHighGradeMultiplier(d.crafting, {
      craftLevel: 1,
      recipeLevel: 1,
      materialBonus: 0,
      school: null,
      rate: 1,
    });
    expect(base).toBe(1);
    const mohist = craftHighGradeMultiplier(d.crafting, {
      craftLevel: 200,
      recipeLevel: 1,
      materialBonus: 0.1,
      school: "mohist",
      rate: 1,
    });
    expect(mohist).toBeCloseTo(1 + d.crafting.bonus.maxLevelBonus + 0.1 + 0.05);
    // Absurd multipliers fill 100% with the higher grades only.
    const capped = craftGradeChances(d.crafting, 100);
    expect(capped[0]).toBe(0);
    expect(capped.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    const recipe = d.recipeById.get("iron_jian")!;
    expect(materialBonus(d.crafting, recipe.materials, d.itemById)).toBe(0);
    expect(
      materialBonus(d.crafting, d.recipeById.get("crescent_glaive")!.materials, d.itemById),
    ).toBeGreaterThan(0);
  });

  it("craft EXP: Mohists +10%, levels up across thresholds, stops at the max level", () => {
    const recipe = d.recipeById.get("iron_jian")!;
    expect(craftExpGain(d.crafting, recipe, null)).toBe(recipe.exp);
    expect(craftExpGain(d.crafting, recipe, "mohist")).toBe(Math.round(recipe.exp * 1.1));
    const need = craftExpToNext(d.crafting, 1);
    expect(applyCraftExp(d.crafting, 1, need - 1, 1)).toEqual({ level: 2, exp: 0 });
    expect(applyCraftExp(d.crafting, 1, 0, need - 1)).toEqual({ level: 1, exp: need - 1 });
    expect(applyCraftExp(d.crafting, d.crafting.maxLevel - 1, 0, 1e12)).toEqual({
      level: d.crafting.maxLevel,
      exp: 0,
    });
  });

  it("dismantling gives the grade's materials and one fragment per option line", () => {
    const out = rollDismantle(d.crafting, "purple", 3, seededRng(9));
    expect(out.find((o) => o.itemId === "option_fragment")?.qty).toBe(3);
    expect(out.find((o) => o.itemId === "fine_steel")!.qty).toBeGreaterThanOrEqual(2);
    expect(
      rollDismantle(d.crafting, "white", 0, seededRng(9)).some((o) => o.itemId === "option_fragment"),
    ).toBe(false);
  });

  it("data: every equipment slot has enough options and a special one; recipes reference real items", () => {
    for (const def of equipment) {
      expect(optionPool(d.itemOptions, def, false).length).toBeGreaterThanOrEqual(4);
      expect(optionPool(d.itemOptions, def, true).length).toBeGreaterThan(0);
    }
    for (const r of d.recipes) expect(d.itemById.has(r.output)).toBe(true);
  });
});

describe("phase 5 client messages", () => {
  it("validate equipment intents", () => {
    const id = crypto.randomUUID();
    expect(parseClientMessage("enhance", { itemId: id })).toEqual({
      itemId: id,
      protect: false,
      fortune: false,
    });
    expect(parseClientMessage("enhance", { itemId: "not-a-uuid" })).toBeNull();
    expect(parseClientMessage("enhance", { itemId: id, protect: "yes" })).toBeNull();
    expect(
      parseClientMessage("craft", { recipeId: "iron_jian", catalystItemId: "catalyst_crit" }),
    ).not.toBeNull();
    expect(parseClientMessage("craft", { recipeId: "" })).toBeNull();
    expect(parseClientMessage("refine", { itemId: id, locks: [0, 1] })).not.toBeNull();
    expect(parseClientMessage("refine", { itemId: id, locks: [9] })).toBeNull();
    expect(parseClientMessage("learnProfession", { craftType: "alchemist" })).toBeNull();
    expect(parseClientMessage("learnProfession", { craftType: "tailor" })).not.toBeNull();
    expect(parseClientMessage("dismantle", { itemId: id })).not.toBeNull();
    expect(parseClientMessage("crafting", { x: 1 })).toBeNull();
  });
});
