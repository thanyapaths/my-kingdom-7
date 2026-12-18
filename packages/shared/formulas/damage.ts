import type { Rng } from "./rng.ts";

export interface DamageInput {
  /** ATK for weapon skills, M.ATK for magic. */
  attack: number;
  skillMultiplier: number;
  defense: number;
  /** Combined path modifier (rivalry × deviation × asura/yaksha bonuses …). */
  pathModifier?: number;
  /** GAME_SPEC 4.5 โบนัสพ้องยุค (generals arrive in phase 5; 1 until then). */
  eraBonus?: number;
  critChancePercent: number;
  critDamage: number;
  critDamageBonus?: number;
  /** Fraction of DEF ignored (armour piercing). */
  ignoreDef?: number;
  defMitigation: number;
  variance: readonly [number, number];
}

export interface DamageResult {
  damage: number;
  crit: boolean;
}

/**
 * GAME_SPEC 4.6
 *   raw      = ATK × skillMultiplier
 *   mitigate = DEF × 0.5
 *   dmg      = max(1, raw − mitigate) × pathModifier × eraBonus × random(0.95, 1.05)
 *   if crit: dmg ×= 1.5 + critDamageBonus
 * Shared by server (authoritative) and client (preview only).
 */
export function computeDamage(i: DamageInput, rng: Rng): DamageResult {
  const raw = i.attack * i.skillMultiplier;
  const mitigate = i.defense * (1 - (i.ignoreDef ?? 0)) * i.defMitigation;
  const [lo, hi] = i.variance;
  let dmg =
    Math.max(1, raw - mitigate) * (i.pathModifier ?? 1) * (i.eraBonus ?? 1) * (lo + rng() * (hi - lo));
  const crit = rng() * 100 < i.critChancePercent;
  if (crit) dmg *= i.critDamage + (i.critDamageBonus ?? 0);
  return { damage: Math.max(1, Math.round(dmg)), crit };
}

/** Hit chance in percent, clamped (GAME_SPEC 4.1 HIT/EVA). */
export function hitChance(hit: number, eva: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, hit - eva));
}
