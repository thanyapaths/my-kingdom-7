import type { RateEvent, RateKey, RatesFile } from "../schemas/data.ts";

export interface RateContext {
  now: Date;
  zoneId: string;
  level: number;
  /** Minutes since local midnight in the server timezone, used for daily windows (e.g. golden hour). */
  localMinutesOfDay: number;
}

function inDailyWindow(minutes: number, window: { start: string; end: string }): boolean {
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const start = toMin(window.start);
  const end = toMin(window.end);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

export function isEventActive(event: RateEvent, ctx: RateContext): boolean {
  const t = ctx.now.getTime();
  if (t < Date.parse(event.start) || t > Date.parse(event.end)) return false;
  const { scope } = event;
  if (scope.zones !== "*" && !scope.zones.includes(ctx.zoneId)) return false;
  if (ctx.level < scope.levelMin || ctx.level > scope.levelMax) return false;
  if (scope.dailyWindow && !inDailyWindow(ctx.localMinutesOfDay, scope.dailyWindow)) return false;
  return true;
}

/**
 * GAME_SPEC 3.9 — final = base × rates.json × Π(active events) × personal buffs, clamped to the configured cap.
 * Returns the multiplier only; callers multiply their own base value.
 */
export function resolveMultiplier(
  key: RateKey,
  rates: RatesFile,
  events: readonly RateEvent[],
  ctx: RateContext,
  personalBuff = 1,
): number {
  let m = rates.base[key] ?? 1;
  for (const ev of events) {
    const em = ev.multipliers[key];
    if (em !== undefined && isEventActive(ev, ctx)) m *= em;
  }
  m *= personalBuff;
  const cap = rates.caps[key];
  return cap !== undefined ? Math.min(m, cap) : m;
}

/** Drop chance after multipliers never exceeds 100%. */
export function applyDropChance(baseChance: number, multiplier: number): number {
  return Math.min(1, Math.max(0, baseChance * multiplier));
}
