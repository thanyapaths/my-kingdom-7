import type { ItemDef } from "../schemas/game.ts";
import type { EnhanceFile } from "../schemas/equipment.ts";
import type { Rng } from "./rng.ts";

export const MAX_ENHANCE = 10;

/**
 * GAME_SPEC 6.1 — chance of the attempt from +level:
 * min(1, base × enhanceSuccess rate + failStack × failStackBonus + (ยันต์มงคล ? fortuneBonus : 0)).
 * The rate multiplies the table chance only; fail stacks and the fortune talisman add flat points on top.
 */
export function enhanceChance(
  cfg: EnhanceFile,
  level: number,
  failStack: number,
  rate = 1,
  fortune = false,
): number {
  const step = cfg.steps[level];
  if (!step) return 0;
  const c = step.chance * rate + failStack * cfg.failStackBonus + (fortune ? cfg.fortuneBonus : 0);
  return Math.min(1, Math.max(0, c));
}

export interface EnhanceState {
  level: number;
  failStack: number;
}

export interface EnhanceOptions {
  rate?: number;
  fortune?: boolean;
  /** ยันต์คุ้มกัน: a failure keeps the level. */
  protect?: boolean;
}

export interface EnhanceOutcome {
  success: boolean;
  from: number;
  to: number;
  /** Fail stack after the attempt (reset on success, +1 on failure). */
  failStack: number;
  chance: number;
  /** A level would have been lost but the protection talisman kept it. */
  saved: boolean;
}

/** One enhancement attempt. Items never break; at worst they lose one level (steps with failDrop). */
export function rollEnhance(
  cfg: EnhanceFile,
  state: EnhanceState,
  opts: EnhanceOptions,
  rng: Rng,
): EnhanceOutcome {
  const from = state.level;
  const chance = enhanceChance(cfg, from, state.failStack, opts.rate ?? 1, opts.fortune ?? false);
  if (rng() < chance) return { success: true, from, to: from + 1, failStack: 0, chance, saved: false };
  const drop = cfg.steps[from]?.failDrop ?? 0;
  const saved = drop > 0 && !!opts.protect;
  return {
    success: false,
    from,
    to: saved ? from : Math.max(0, from - drop),
    failStack: state.failStack + 1,
    chance,
    saved,
  };
}

/** True when the step can lose a level, i.e. when a protection talisman does something. */
export function enhanceCanDrop(cfg: EnhanceFile, level: number): boolean {
  return (cfg.steps[level]?.failDrop ?? 0) > 0;
}

/** Enhancement stone for this item's level (หินตีบวก "ระดับตามเลเวลไอเทม"). */
export function enhanceStoneFor(cfg: EnhanceFile, def: ItemDef): string {
  return (cfg.stones.find((s) => def.levelReq <= s.maxItemLevel) ?? cfg.stones.at(-1)!).itemId;
}

/** Silver per attempt from +level. */
export function enhanceSilver(cfg: EnhanceFile, def: ItemDef, level: number): number {
  const step = cfg.steps[level];
  return step ? step.silver + Math.round(cfg.silverPerItemLevel * def.levelReq) : 0;
}
