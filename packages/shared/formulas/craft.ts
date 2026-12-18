import { GRADES, type Grade, type ItemDef } from "../schemas/game.ts";
import type {
  CraftGradeDef,
  CraftingFile,
  ItemOptionsData,
  ItemOptionsFile,
  OptionLine,
  RecipeDef,
} from "../schemas/equipment.ts";
import { pickWeighted, rollLines } from "./itemOptions.ts";
import type { Rng } from "./rng.ts";

export interface CraftBonusInput {
  craftLevel: number;
  recipeLevel: number;
  /** Average ingredient-grade bonus (materialBonus()). */
  materialBonus: number;
  school: string | null;
  /** Resolved craftGreatSuccess multiplier (rates.json × events). */
  rate: number;
}

/** GAME_SPEC 6.3 — higher grades get more likely with (craft level − recipe level), material quality and school. */
export function craftHighGradeMultiplier(cfg: CraftingFile, b: CraftBonusInput): number {
  const levelBonus = Math.min(
    cfg.bonus.maxLevelBonus,
    Math.max(0, b.craftLevel - b.recipeLevel) * cfg.bonus.perLevelAboveRecipe,
  );
  const schoolBonus = b.school ? (cfg.bonus.school[b.school] ?? 0) : 0;
  return b.rate * (1 + levelBonus + b.materialBonus + schoolBonus);
}

/**
 * Chances of each grade (same order as cfg.grades). Every grade above the first is multiplied by `multiplier`;
 * the first takes what is left. If the higher grades would pass 100% they are scaled down to fill it exactly.
 */
export function craftGradeChances(cfg: CraftingFile, multiplier = 1): number[] {
  const high = cfg.grades.slice(1).map((g) => g.chance * multiplier);
  const sumHigh = high.reduce((s, c) => s + c, 0);
  if (sumHigh >= 1) return [0, ...high.map((c) => c / sumHigh)];
  return [1 - sumHigh, ...high];
}

/** Inverse CDF from the lowest grade up: a larger `u` never gives a lower grade. */
export function craftGradeFor(cfg: CraftingFile, chances: readonly number[], u: number): CraftGradeDef {
  let acc = 0;
  for (let i = 0; i < cfg.grades.length; i++) {
    acc += chances[i] ?? 0;
    if (u < acc) return cfg.grades[i]!;
  }
  // Floating-point slack: the last grade with a non-zero chance.
  for (let i = cfg.grades.length - 1; i >= 0; i--) if ((chances[i] ?? 0) > 0) return cfg.grades[i]!;
  return cfg.grades[0]!;
}

/** Average ingredient-grade bonus, weighted by quantity ("คุณภาพวัตถุดิบ"). */
export function materialBonus(
  cfg: CraftingFile,
  materials: RecipeDef["materials"],
  itemById: ReadonlyMap<string, ItemDef>,
): number {
  let total = 0;
  let qty = 0;
  for (const m of materials) {
    const g = itemById.get(m.itemId)?.grade ?? "white";
    total += (cfg.bonus.materialGrade[g] ?? 0) * m.qty;
    qty += m.qty;
  }
  return qty ? total / qty : 0;
}

export interface CraftRoll {
  grade: CraftGradeDef;
  options: ItemOptionsData;
}

/**
 * Roll a crafted item's grade and options. Draw order: grade, then (pick, value) per line — the same order as
 * rollDropOptions, so the two can be compared on one random stream. A catalyst fixes the first line's option.
 */
export function rollCraft(
  optCfg: ItemOptionsFile,
  cfg: CraftingFile,
  def: ItemDef,
  chances: readonly number[],
  rng: Rng,
  catalystOptionId?: string,
): CraftRoll {
  const grade = craftGradeFor(cfg, chances, rng());
  const lines = rollLines(
    optCfg,
    def,
    {
      count: grade.lines,
      special: grade.special,
      valueRange: grade.valueRange,
      ...(catalystOptionId ? { fixedFirst: catalystOptionId } : {}),
    },
    rng,
  );
  return { grade, options: { source: "craft", craftGrade: grade.id, lines } };
}

/** Item colour of a crafted item: the grade's colour, never below the item's own. */
export function craftedColor(grade: CraftGradeDef, def: ItemDef): Grade {
  return GRADES.indexOf(grade.color) > GRADES.indexOf(def.grade) ? grade.color : def.grade;
}

/** EXP from craft level L to L+1. */
export function craftExpToNext(cfg: CraftingFile, level: number): number {
  return Math.round(cfg.expCurve.base * Math.pow(level, cfg.expCurve.exponent));
}

/** Craft EXP for one craft (สำนักม่อจื๊อ: +10%). */
export function craftExpGain(cfg: CraftingFile, recipe: RecipeDef, school: string | null): number {
  const bonus = school ? (cfg.schoolExpBonus[school] ?? 0) : 0;
  return Math.round(recipe.exp * (1 + bonus));
}

/** Add craft EXP; levels up as often as it fills, stopping (with no stored EXP) at the max level. */
export function applyCraftExp(
  cfg: CraftingFile,
  level: number,
  exp: number,
  gain: number,
): { level: number; exp: number } {
  let l = level;
  let e = exp + gain;
  while (l < cfg.maxLevel && e >= craftExpToNext(cfg, l)) {
    e -= craftExpToNext(cfg, l);
    l++;
  }
  if (l >= cfg.maxLevel) e = 0;
  return { level: l, exp: e };
}

/** Value range of a line for refining: the craft grade's range, or the drop source's. */
export function refineRange(
  optCfg: ItemOptionsFile,
  cfg: CraftingFile,
  options: ItemOptionsData,
): readonly [number, number] {
  if (options.source === "craft") {
    const g = cfg.grades.find((x) => x.id === options.craftGrade) ?? cfg.grades[0]!;
    return g.valueRange;
  }
  return optCfg.sources[options.source].valueRange;
}

/** Refining picks one unlocked line at random (locked lines are protected by option seals). */
export function pickRefineLine(lines: readonly OptionLine[], locked: ReadonlySet<number>, rng: Rng): number {
  const open = lines.map((_, i) => i).filter((i) => !locked.has(i));
  return pickWeighted(
    open.map((i) => ({ i, weight: 1 })),
    rng(),
  )!.i;
}

/** ย่อยไอเทม: materials by grade (each quantity rolled) + one option fragment per line. */
export function rollDismantle(
  cfg: CraftingFile,
  grade: Grade,
  optionLines: number,
  rng: Rng,
): { itemId: string; qty: number }[] {
  const out = new Map<string, number>();
  for (const e of cfg.dismantle.byGrade[grade] ?? []) {
    const qty = e.min + Math.floor(rng() * (e.max - e.min + 1));
    if (qty > 0) out.set(e.itemId, (out.get(e.itemId) ?? 0) + qty);
  }
  const frags = optionLines * cfg.dismantle.fragmentsPerLine;
  if (frags > 0) out.set(cfg.dismantle.fragmentItemId, (out.get(cfg.dismantle.fragmentItemId) ?? 0) + frags);
  return [...out].map(([itemId, qty]) => ({ itemId, qty }));
}
