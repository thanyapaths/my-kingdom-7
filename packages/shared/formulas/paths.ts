import type { PathsFile } from "../schemas/game.ts";

export interface PathCombatant {
  mainPath: string | null;
  subPath: string | null;
  hpFraction: number;
}

/** Rivalry multiplier for an attacker's main path against a defender's main path (GAME_SPEC 4.5 คู่ปรับ). */
export function rivalryMultiplier(cfg: PathsFile, attacker: string | null, defender: string | null): number {
  if (!attacker || !defender) return 1;
  return cfg.rivalries.find((r) => r.attacker === attacker && r.defender === defender)?.multiplier ?? 1;
}

/** Deva ↔ Asura: whichever side has the lower HP% deals +10%. */
export function lowerHpBonus(cfg: PathsFile, a: PathCombatant, d: PathCombatant): number {
  for (const pair of cfg.lowerHpBonusPairs) {
    const match =
      (a.mainPath === pair.a && d.mainPath === pair.b) || (a.mainPath === pair.b && d.mainPath === pair.a);
    if (match && a.hpFraction < d.hpFraction) return 1 + pair.bonus;
  }
  return 1;
}

/** ธาตุไฟเข้าแทรก: clashing main/sub paths. */
export function hasDeviation(cfg: PathsFile, main: string | null, sub: string | null): boolean {
  if (!main || !sub) return false;
  return cfg.deviations.some((d) => (d.a === main && d.b === sub) || (d.a === sub && d.b === main));
}

/** คู่ผสาน: returns the secret skill unlocked by this main/sub combination, if any. */
export function synergySkill(cfg: PathsFile, main: string | null, sub: string | null): string | null {
  if (!main || !sub) return null;
  for (const s of cfg.synergies) {
    if ((s.main === main && s.sub === sub) || (s.eitherOrder && s.main === sub && s.sub === main))
      return s.unlocksSkill;
  }
  return null;
}

/** Asura: up to +30% as HP falls (linear). Yaksha: +10% at night (server clock hour). */
export function styleBonus(
  cfg: PathsFile,
  mainPath: string | null,
  hpFraction: number,
  serverHour: number,
): number {
  if (mainPath === "asura") return 1 + cfg.asuraLowHp.maxBonus * (1 - Math.max(0, Math.min(1, hpFraction)));
  if (mainPath === "yaksha") {
    const { nightStartHour: s, nightEndHour: e } = cfg.yakshaNight;
    const night = s > e ? serverHour >= s || serverHour < e : serverHour >= s && serverHour < e;
    return night ? 1 + cfg.yakshaNight.bonus : 1;
  }
  return 1;
}

/** Every path effect that scales outgoing damage, combined into one pathModifier for computeDamage. */
export function pathModifier(
  cfg: PathsFile,
  attacker: PathCombatant,
  defender: PathCombatant | null,
  serverHour: number,
): number {
  let m = styleBonus(cfg, attacker.mainPath, attacker.hpFraction, serverHour);
  if (hasDeviation(cfg, attacker.mainPath, attacker.subPath)) m *= 1 + cfg.deviation.damageBonus;
  if (defender) {
    m *= rivalryMultiplier(cfg, attacker.mainPath, defender.mainPath);
    m *= lowerHpBonus(cfg, attacker, defender);
  }
  return m;
}
