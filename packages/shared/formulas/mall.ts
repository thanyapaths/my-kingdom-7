import type { LimitPeriod, MallProduct, TopupFile, TopupPackage } from "../schemas/mall.ts";

// ───────────────────────────── phase 7: Item Mall and top-up formulas (GAME_SPEC 3.5, 3.6) ─────────────────────────────

const DAY_MS = 86_400_000;
const time = (iso: string | undefined) => (iso ? Date.parse(iso) : undefined);

/** Day number of a YYYY-MM-DD server day (days since 1970-01-01). */
export function dayIndex(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

/** `day` shifted by `n` days (YYYY-MM-DD in, YYYY-MM-DD out). */
export function addDays(day: string, n: number): string {
  return new Date((dayIndex(day) + n) * DAY_MS).toISOString().slice(0, 10);
}

/** The product can be bought now: not "coming soon" and inside its sale window. */
export function productOnSale(p: MallProduct, now: number): boolean {
  if (p.comingSoon) return false;
  const from = time(p.availableFrom);
  const until = time(p.availableUntil);
  return (from === undefined || now >= from) && (until === undefined || now < until);
}

/** Listed in the mall now: on sale, or "coming soon" (shown greyed out). Ended or future sales are hidden. */
export function productListed(p: MallProduct, now: number): boolean {
  return p.comingSoon ? true : productOnSale(p, now);
}

/** Discount percent in effect at `now` (0 when none). */
export function discountPercent(p: MallProduct, now: number): number {
  const d = p.discount;
  if (!d) return 0;
  const from = time(d.from) ?? time(p.availableFrom);
  const until = time(d.until) ?? time(p.availableUntil);
  if (from !== undefined && now < from) return 0;
  if (until !== undefined && now >= until) return 0;
  return d.percent;
}

/** Unit price in jade at `now` (discount rounded up, never below 1). */
export function unitPrice(p: MallProduct, now: number): number {
  const pct = discountPercent(p, now);
  return Math.max(1, Math.ceil((p.priceJade * (100 - pct)) / 100));
}

/**
 * Server days that count towards a purchase limit: today ("day"), Monday–Sunday of today's week ("week"), or null
 * for a lifetime limit (every purchase counts).
 */
export function limitDays(period: LimitPeriod, today: string): string[] | null {
  if (period === "lifetime") return null;
  if (period === "day") return [today];
  const idx = dayIndex(today);
  // 1970-01-01 was a Thursday: (idx + 3) % 7 is 0 on Mondays.
  const monday = idx - ((idx + 3) % 7);
  return Array.from({ length: 7 }, (_, i) => new Date((monday + i) * DAY_MS).toISOString().slice(0, 10));
}

/** Jade credited for a paid package: the package jade plus the first top-up bonus when it applies. */
export function topupCredit(
  pkg: TopupPackage,
  cfg: TopupFile,
  firstTopupUsed: boolean,
): { jade: number; bonusJade: number; firstTopup: boolean } {
  const eligible = !firstTopupUsed && cfg.firstTopup.kinds.includes(pkg.kind) && pkg.jade > 0;
  const bonusJade = eligible ? pkg.jade * (cfg.firstTopup.multiplier - 1) : 0;
  return { jade: pkg.jade, bonusJade, firstTopup: eligible && bonusJade > 0 };
}

/**
 * เบี้ยหวัดขุนนาง after a purchase on server day `today`: a new pass runs today … today + days − 1; buying while one
 * is running extends it by `days` from its current end.
 */
export function extendMonthly(
  current: { startDay: string; endDay: string } | null,
  today: string,
  days: number,
): { startDay: string; endDay: string } {
  if (current && dayIndex(current.endDay) >= dayIndex(today))
    return { startDay: current.startDay, endDay: addDays(current.endDay, days) };
  return { startDay: today, endDay: addDays(today, days - 1) };
}

export type MonthlyClaimCheck =
  { ok: true } | { ok: false; reason: "no_monthly" | "monthly_expired" | "monthly_claimed" };

/** Whether the pass can be claimed on server day `today` (once per day, only between startDay and endDay). */
export function canClaimMonthly(
  pass: { startDay: string; endDay: string; lastClaimDay: string | null } | null,
  today: string,
): MonthlyClaimCheck {
  if (!pass) return { ok: false, reason: "no_monthly" };
  const d = dayIndex(today);
  if (d > dayIndex(pass.endDay) || d < dayIndex(pass.startDay))
    return { ok: false, reason: "monthly_expired" };
  if (pass.lastClaimDay === today) return { ok: false, reason: "monthly_claimed" };
  return { ok: true };
}

/** Claimable days left including today (0 once expired). */
export function monthlyDaysLeft(pass: { endDay: string }, today: string): number {
  return Math.max(0, dayIndex(pass.endDay) - dayIndex(today) + 1);
}
