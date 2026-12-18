import { describe, expect, it } from "vitest";
import { computeDamage, hitChance } from "../formulas/damage.ts";
import { deriveStats, unspentStatPoints } from "../formulas/stats.ts";
import {
  hasDeviation,
  lowerHpBonus,
  pathModifier,
  rivalryMultiplier,
  styleBonus,
  synergySkill,
} from "../formulas/paths.ts";
import { lootEligible, rollDrops } from "../formulas/drops.ts";
import { seededRng } from "../formulas/rng.ts";
import { gameData } from "../gameData.ts";

const fixed = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};
const base = {
  skillMultiplier: 1,
  critDamage: 1.5,
  defMitigation: 0.5,
  variance: [0.95, 1.05] as const,
};

describe("computeDamage (GAME_SPEC 4.6)", () => {
  it("raw − DEF×0.5 at the middle of the variance, no crit", () => {
    // variance roll 0.5 → ×1.00; crit roll 0.99 → no crit at 5%
    const r = computeDamage({ ...base, attack: 100, defense: 40, critChancePercent: 5 }, fixed(0.5, 0.99));
    expect(r).toEqual({ damage: 80, crit: false });
  });
  it("applies the skill multiplier, path modifier and era bonus", () => {
    const r = computeDamage(
      {
        ...base,
        attack: 100,
        skillMultiplier: 1.2,
        defense: 40,
        pathModifier: 1.25,
        eraBonus: 1.05,
        critChancePercent: 0,
      },
      fixed(0.5, 0.99),
    );
    expect(r.damage).toBe(Math.round((120 - 20) * 1.25 * 1.05));
  });
  it("never goes below 1 even against huge DEF", () => {
    const r = computeDamage({ ...base, attack: 5, defense: 10_000, critChancePercent: 0 }, fixed(0, 0.99));
    expect(r.damage).toBe(1);
  });
  it("crit multiplies by 1.5 + critDamageBonus", () => {
    const r = computeDamage(
      { ...base, attack: 100, defense: 0, critChancePercent: 100, critDamageBonus: 0.25 },
      fixed(0.5, 0),
    );
    expect(r).toEqual({ damage: 175, crit: true });
  });
  it("stays inside the ±5% variance band", () => {
    const rng = seededRng(7);
    for (let i = 0; i < 500; i++) {
      const { damage } = computeDamage({ ...base, attack: 1000, defense: 0, critChancePercent: 0 }, rng);
      expect(damage).toBeGreaterThanOrEqual(950);
      expect(damage).toBeLessThanOrEqual(1050);
    }
  });
  it("armour piercing ignores part of DEF", () => {
    const r = computeDamage(
      { ...base, attack: 100, defense: 100, ignoreDef: 0.5, critChancePercent: 0 },
      fixed(0.5, 0.99),
    );
    expect(r.damage).toBe(75);
  });
  it("hit chance is clamped", () => {
    expect(hitChance(200, 10, 50, 100)).toBe(100);
    expect(hitChance(60, 40, 50, 100)).toBe(50);
    expect(hitChance(95, 20, 50, 100)).toBe(75);
  });
});

describe("deriveStats", () => {
  const { stats, config } = gameData();
  it("derives secondary stats from stats.json coefficients", () => {
    const d = deriveStats(config.character.startingStats, 1, stats);
    expect(d.maxHp).toBe(80 + 15 * 5 + 12);
    expect(d.atk).toBe(Math.round(8 + 2 * 5 + 0.5 * 5 + 1.5));
    expect(d.speedMul).toBeCloseTo(1.01);
  });
  it("adds gear and percentage bonuses", () => {
    const d0 = deriveStats(config.character.startingStats, 1, stats);
    const d = deriveStats(config.character.startingStats, 1, stats, [{ atk: 10 }], {
      flat: {},
      percent: { atk: 0.1 },
    });
    expect(d.atk).toBe(Math.round((d0.atk + 10) * 1.1));
  });
  it("counts unspent stat points", () => {
    const start = config.character.startingStats;
    expect(unspentStatPoints(start, start, 1, 5)).toBe(0);
    expect(unspentStatPoints({ ...start, str: start.str + 3 }, start, 3, 5)).toBe(7);
  });
});

describe("eight paths (GAME_SPEC 4.5)", () => {
  const cfg = gameData().paths;
  const c = (mainPath: string | null, hpFraction = 1, subPath: string | null = null) => ({
    mainPath,
    subPath,
    hpFraction,
  });
  it("rivalries", () => {
    expect(rivalryMultiplier(cfg, "garuda", "naga")).toBe(1.25);
    expect(rivalryMultiplier(cfg, "naga", "garuda")).toBe(0.85);
    expect(rivalryMultiplier(cfg, "garuda", "mahoraga")).toBe(1.15);
    expect(rivalryMultiplier(cfg, "mahoraga", "garuda")).toBe(1);
    expect(rivalryMultiplier(cfg, null, "naga")).toBe(1);
  });
  it("deva ↔ asura: the side with lower HP% gets +10%", () => {
    expect(lowerHpBonus(cfg, c("deva", 0.3), c("asura", 0.8))).toBeCloseTo(1.1);
    expect(lowerHpBonus(cfg, c("asura", 0.3), c("deva", 0.8))).toBeCloseTo(1.1);
    expect(lowerHpBonus(cfg, c("asura", 0.9), c("deva", 0.8))).toBe(1);
    expect(lowerHpBonus(cfg, c("naga", 0.1), c("deva", 0.8))).toBe(1);
  });
  it("synergy: gandharva + kinnara in either order unlocks the secret skill", () => {
    expect(synergySkill(cfg, "gandharva", "kinnara")).toBe("celestial_pageant");
    expect(synergySkill(cfg, "kinnara", "gandharva")).toBe("celestial_pageant");
    expect(synergySkill(cfg, "deva", "kinnara")).toBeNull();
  });
  it("deviation: clashing main/sub paths", () => {
    expect(hasDeviation(cfg, "deva", "asura")).toBe(true);
    expect(hasDeviation(cfg, "naga", "garuda")).toBe(true);
    expect(hasDeviation(cfg, "deva", "naga")).toBe(false);
  });
  it("asura grows stronger as HP falls; yaksha at night", () => {
    expect(styleBonus(cfg, "asura", 1, 12)).toBe(1);
    expect(styleBonus(cfg, "asura", 0, 12)).toBeCloseTo(1.3);
    expect(styleBonus(cfg, "yaksha", 1, 23)).toBeCloseTo(1.1);
    expect(styleBonus(cfg, "yaksha", 1, 3)).toBeCloseTo(1.1);
    expect(styleBonus(cfg, "yaksha", 1, 12)).toBe(1);
  });
  it("combines every effect into one pathModifier", () => {
    // garuda/naga deviation (+15%) hitting a naga (×1.25)
    expect(pathModifier(cfg, c("garuda", 1, "naga"), c("naga"), 12)).toBeCloseTo(1.15 * 1.25);
    expect(pathModifier(cfg, c(null), null, 12)).toBe(1);
  });
  it("rivalries need a defender with a path (monsters have none); style bonuses still apply", () => {
    expect(pathModifier(cfg, c("garuda"), null, 12)).toBe(1);
    expect(pathModifier(cfg, c("garuda"), c("mahoraga"), 12)).toBeCloseTo(1.15);
    expect(pathModifier(cfg, c("asura", 0), null, 12)).toBeCloseTo(1.3);
  });
});

describe("skill damage by level (GAME_SPEC 4.4 / 4.6)", () => {
  const data = gameData();
  const noCrit = fixed(0.5, 0.99);
  const hit = (skillId: string, level: number, pathMod = 1) => {
    const def = data.skillById.get(skillId)!;
    return computeDamage(
      {
        ...base,
        attack: 200,
        defense: 40,
        skillMultiplier: def.damage!.multiplierByLevel[level - 1]!,
        ignoreDef: def.ignoreDefPercent ?? 0,
        pathModifier: pathMod,
        critChancePercent: 0,
      },
      noCrit,
    ).damage;
  };
  it("uses multiplierByLevel[level − 1] and grows with the level", () => {
    expect(hit("recruit_basic_slash", 1)).toBe(Math.round(200 * 1.2 - 20));
    expect(hit("recruit_basic_slash", 10)).toBe(Math.round(200 * 1.65 - 20));
    for (let l = 2; l <= 10; l++)
      expect(hit("naga_wave_palm", l)).toBeGreaterThan(hit("naga_wave_palm", l - 1));
  });
  it("armour piercing skills ignore part of DEF; path modifiers scale the result", () => {
    // Golden Wing ignores 30% DEF: mitigation 40 × 0.7 × 0.5 = 14.
    expect(hit("garuda_golden_wing", 1)).toBe(Math.round(200 * 1.6 - 14));
    const who = (mainPath: string) => ({ mainPath, subPath: null, hpFraction: 1 });
    const rival = pathModifier(data.paths, who("garuda"), who("naga"), 12);
    expect(hit("garuda_golden_wing", 1, rival)).toBe(Math.round((200 * 1.6 - 14) * 1.25));
  });
  it("every enlightened skill has exactly one extra effect, and damage tables have 10 levels", () => {
    for (const s of data.skills) {
      if (s.damage) expect(s.damage.multiplierByLevel).toHaveLength(10);
      if (s.learn !== "secret") expect(s.enlightenedEffect).toBeDefined();
    }
  });
});

describe("drops (GAME_SPEC 3.8)", () => {
  const { dropTables } = gameData();
  it("is deterministic for a seed and only yields table items", () => {
    const a = rollDrops(dropTables, "bandit_scout", 1, 1, seededRng(42));
    const b = rollDrops(dropTables, "bandit_scout", 1, 1, seededRng(42));
    expect(a).toEqual(b);
    const allowed = new Set(dropTables.tables.bandit_scout!.items.map((i) => i.itemId));
    for (const it of a.items) expect(allowed.has(it.itemId)).toBe(true);
  });
  it("drop rate multiplier raises the observed rate (capped at 100%)", () => {
    const count = (mult: number) => {
      const rng = seededRng(1);
      let n = 0;
      for (let i = 0; i < 4000; i++)
        if (rollDrops(dropTables, "wild_boar", mult, 1, rng).items.some((x) => x.itemId === "boar_hide")) n++;
      return n / 4000;
    };
    expect(count(1)).toBeGreaterThan(0.45);
    expect(count(1)).toBeLessThan(0.55);
    expect(count(2)).toBeGreaterThan(0.97);
  });
  it("pool entries resolve to scripture items", () => {
    const r = rollDrops(
      { ...dropTables, tables: { t: { items: [{ pool: "path_all", chance: 1, min: 1, max: 1 }] } } },
      "t",
      1,
      1,
      seededRng(3),
    );
    expect(r.items[0]!.itemId.startsWith("scripture:")).toBe(true);
    expect(gameData().itemById.has(r.items[0]!.itemId)).toBe(true);
  });
  it("loot eligibility needs ≥10% of max HP", () => {
    const dmg = new Map([
      ["a", 95],
      ["b", 10],
      ["c", 9],
    ]);
    expect(lootEligible(dmg, 100, 0.1)).toEqual(["a", "b"]);
  });
});
