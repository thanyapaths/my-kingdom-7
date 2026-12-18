/** GAME_SPEC 4.2 — expToNext(lv) = round(base * lv^exponent). */
export interface ExpCurve {
  base: number;
  exponent: number;
}

export function expToNext(level: number, curve: ExpCurve): number {
  if (!Number.isInteger(level) || level < 1) throw new RangeError(`invalid level ${level}`);
  return Math.round(curve.base * Math.pow(level, curve.exponent));
}

/**
 * Apply gained EXP to a character. Returns the new level/exp and how many levels were gained.
 * EXP beyond max level is discarded.
 */
export function applyExp(
  state: { level: number; exp: number },
  gained: number,
  curve: ExpCurve,
  maxLevel: number,
): { level: number; exp: number; levelsGained: number } {
  if (!Number.isFinite(gained) || gained < 0) throw new RangeError(`invalid exp gain ${gained}`);
  let { level, exp } = state;
  exp += Math.floor(gained);
  let levelsGained = 0;
  while (level < maxLevel) {
    const need = expToNext(level, curve);
    if (exp < need) break;
    exp -= need;
    level += 1;
    levelsGained += 1;
  }
  if (level >= maxLevel) exp = 0;
  return { level, exp, levelsGained };
}
