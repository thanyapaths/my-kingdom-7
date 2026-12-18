import type { CampFile, MeridiansFile, SkillDef, BotFile } from "../schemas/game.ts";
import type { CampPending } from "../schemas/serverMessages.ts";
import { expToNext, type ExpCurve } from "./exp.ts";
import type { Rng } from "./rng.ts";

/** GAME_SPEC 4.4 — qi gained from a kill: monsterLevel × qiRate × multiplier. */
export function qiFromKill(monsterLevel: number, qiRate: number, multiplier: number): number {
  return Math.round(monsterLevel * qiRate * multiplier);
}

/** Qi needed to study (level 0 → 1) or to raise a skill from `currentLevel` to `currentLevel + 1`. */
export function skillQiCost(def: SkillDef, currentLevel: number): number | null {
  if (currentLevel < 0 || currentLevel >= 10) return null;
  return def.qiCostByLevel[currentLevel] ?? null;
}

/** ตรัสรู้: 5% + SPI bonus, capped. Rolled by the server when a scripture is studied. */
export function enlightenmentChance(spi: number, base: number, perSpi: number, max: number): number {
  return Math.min(max, base + spi * perSpi);
}

export function rollEnlightenment(
  spi: number,
  cfg: { enlightenmentBaseChance: number; enlightenmentPerSpi: number; enlightenmentMaxChance: number },
  rng: Rng,
): boolean {
  return (
    rng() <
    enlightenmentChance(spi, cfg.enlightenmentBaseChance, cfg.enlightenmentPerSpi, cfg.enlightenmentMaxChance)
  );
}

/** Qi to open the next point on a meridian; null when the meridian is full or the level is too low. */
export function meridianPointCost(
  cfg: MeridiansFile,
  meridianIndex: number,
  pointsOpened: number,
  level: number,
): number | null {
  if (pointsOpened >= cfg.points) return null;
  if (level < (cfg.levelReqByMeridian[meridianIndex] ?? Infinity)) return null;
  return Math.round(cfg.baseCostByPoint[pointsOpened]! * cfg.costMultiplierByMeridian[meridianIndex]!);
}

/** Sum of meridian bonuses: per point × points opened, plus the line bonus for complete meridians. */
export function meridianBonuses(cfg: MeridiansFile, opened: ReadonlyMap<string, number>) {
  const perPoint: Record<string, number> = {};
  const line: Record<string, number> = {};
  for (const m of cfg.meridians) {
    const n = opened.get(m.id) ?? 0;
    for (const [k, v] of Object.entries(m.perPoint)) perPoint[k] = (perPoint[k] ?? 0) + v * n;
    if (n >= cfg.points) for (const [k, v] of Object.entries(m.lineBonus)) line[k] = (line[k] ?? 0) + v;
  }
  return { perPoint, line };
}

export interface CampReward {
  elapsedSeconds: number;
  exp: number;
  qi: number;
  silver: number;
  items: { itemId: string; qty: number }[];
}

/**
 * GAME_SPEC 3.4 — offline camp training, always from server timestamps:
 *   elapsed = min(now − logoutAt, cap)
 *   reward  = baseRate(level, campTier) × elapsed × 0.5
 */
export function campReward(
  cfg: CampFile,
  curve: ExpCurve,
  level: number,
  campTier: number,
  logoutAtMs: number,
  nowMs: number,
  rng: Rng,
  capHours = cfg.capHours,
  rateMultipliers: { exp: number; qi: number; silver: number } = { exp: 1, qi: 1, silver: 1 },
): CampReward {
  const elapsedSeconds = Math.max(0, Math.min((nowMs - logoutAtMs) / 1000, capHours * 3600));
  if (elapsedSeconds < cfg.minElapsedSeconds) return { elapsedSeconds, exp: 0, qi: 0, silver: 0, items: [] };
  const hours = elapsedSeconds / 3600;
  const tier = cfg.tierMultipliers[Math.min(campTier, cfg.tierMultipliers.length - 1)] ?? 1;
  const k = hours * tier * cfg.efficiency;
  const items: CampReward["items"] = [];
  for (const d of cfg.dropsPerHour) {
    // Each full hour is one roll; the remainder rolls with proportional chance.
    let qty = 0;
    const whole = Math.floor(hours);
    for (let i = 0; i < whole; i++) if (rng() < d.chance) qty++;
    if (rng() < d.chance * (hours - whole)) qty++;
    if (qty > 0) items.push({ itemId: d.itemId, qty });
  }
  return {
    elapsedSeconds: Math.floor(elapsedSeconds),
    exp: Math.floor(expToNext(level, curve) * cfg.expPerHourFactor * k * rateMultipliers.exp),
    qi: Math.floor(level * cfg.qiPerHourPerLevel * k * rateMultipliers.qi),
    silver: Math.floor(level * cfg.silverPerHourPerLevel * k * rateMultipliers.silver),
    items,
  };
}

/**
 * One offline period as a pending camp reward, or null when it gives nothing (shorter than minElapsedSeconds).
 * `logoutAtMs` and `nowMs` are server timestamps; the period is capped at `capHours` on its own.
 */
export function campPendingFor(
  cfg: CampFile,
  reward: CampReward,
  logoutAtMs: number,
  nowMs: number,
  capHours = cfg.capHours,
): CampPending | null {
  if (reward.elapsedSeconds < cfg.minElapsedSeconds) return null;
  return {
    logoutAt: logoutAtMs,
    computedAt: nowMs,
    elapsedSeconds: reward.elapsedSeconds,
    capped: nowMs - logoutAtMs > capHours * 3_600_000,
    capHours,
    exp: reward.exp,
    qi: reward.qi,
    silver: reward.silver,
    items: reward.items.map((i) => ({ ...i })),
  };
}

/**
 * Add a new offline period to a reward that was not claimed yet: amounts and elapsed time are summed (each period
 * was already capped on its own), `logoutAt` stays the first logout and `computedAt` becomes the latest.
 */
export function mergeCampPending(prev: CampPending | null, next: CampPending | null): CampPending | null {
  if (!prev) return next;
  if (!next) return prev;
  const items = new Map<string, number>();
  for (const it of [...prev.items, ...next.items]) items.set(it.itemId, (items.get(it.itemId) ?? 0) + it.qty);
  return {
    logoutAt: Math.min(prev.logoutAt, next.logoutAt),
    computedAt: Math.max(prev.computedAt, next.computedAt),
    elapsedSeconds: prev.elapsedSeconds + next.elapsedSeconds,
    capped: prev.capped || next.capped,
    capHours: next.capHours,
    exp: prev.exp + next.exp,
    qi: prev.qi + next.qi,
    silver: prev.silver + next.silver,
    items: [...items].map(([itemId, qty]) => ({ itemId, qty })),
  };
}

/** Server-local calendar day (YYYY-MM-DD) in the configured timezone, used for daily resets. */
export function serverDay(nowMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowMs));
}

function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

/**
 * GAME_SPEC 3.3 — ป้ายราชโองการ: 4 free bot hours per server day, stored up to 12 hours.
 * Grants every day since `lastGrantDay` (inclusive of today when never granted).
 */
export function grantDailyBotTime(
  cfg: BotFile,
  storedSeconds: number,
  lastGrantDay: string | null,
  nowMs: number,
): { storedSeconds: number; lastGrantDay: string; grantedSeconds: number } {
  const today = serverDay(nowMs, cfg.timezone);
  const days = lastGrantDay ? Math.max(0, dayNumber(today) - dayNumber(lastGrantDay)) : 1;
  const before = storedSeconds;
  const after = Math.min(cfg.maxStoredSeconds, storedSeconds + days * cfg.dailyFreeSeconds);
  return {
    storedSeconds: Math.max(before, after),
    lastGrantDay: today,
    grantedSeconds: Math.max(0, after - before),
  };
}
