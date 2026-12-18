import type {
  CourtFile,
  EmperorDef,
  EmperorsFile,
  ExamGrade,
  ExamTitle,
  FavorActivity,
  RankDef,
  RankLine,
  RanksFile,
  SeasonDef,
} from "../schemas/court.ts";
import { EXAM_GRADES } from "../schemas/court.ts";
import { serverDay } from "./progression.ts";
import type { Rng } from "./rng.ts";

/**
 * GAME_SPEC 7 — court formulas (phase 6). The server uses them to decide; the client only to show what the server
 * sent. Every time is the server's clock.
 */

const DAY_MS = 86_400_000;

// ───────────────────────────── days and weeks ─────────────────────────────

/** Days since the epoch for a server day string (YYYY-MM-DD). */
export function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

export function dayFromNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** ISO-8601 week id ("2026-W51") of a server day. Weeks start on Monday. */
export function isoWeek(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow + 3); // Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week =
    1 + Math.round(((d.getTime() - jan4.getTime()) / DAY_MS - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Server week id at a server time. */
export function serverWeek(nowMs: number, timeZone: string): string {
  return isoWeek(serverDay(nowMs, timeZone));
}

/** Offset (ms) of a timezone at a moment: local wall-clock time − UTC. */
export function tzOffsetMs(nowMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(nowMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(nowMs / 1000) * 1000;
}

// ───────────────────────────── ranks (GAME_SPEC 7.1) ─────────────────────────────

/** The rank of the character's line (0 = พลทหาร, outside the nine ranks). */
export function courtRank(rankMilitary: number, rankCivil: number): { line: RankLine | null; rank: number } {
  if (rankMilitary > 0 && (rankCivil === 0 || rankMilitary <= rankCivil))
    return { line: "military", rank: rankMilitary };
  if (rankCivil > 0) return { line: "civil", rank: rankCivil };
  return { line: null, rank: 0 };
}

export function rankDef(cfg: RanksFile, rank: number): RankDef | undefined {
  return cfg.ranks.find((r) => r.rank === rank);
}

/** Best exam grade reached; any of the top three titles counts as jinshi. */
export function gradeIndex(grade: ExamGrade | ExamTitle | null | undefined): number {
  if (!grade) return -1;
  const i = EXAM_GRADES.indexOf(grade as ExamGrade);
  return i >= 0 ? i : EXAM_GRADES.length - 1;
}

export interface PromotionContext {
  line: RankLine | null;
  rank: number;
  level: number;
  favor: number;
  merit: number;
  bestExamGrade: ExamGrade | null;
  status: "loyal" | "exiled" | "rebel";
}

/**
 * Can the character be promoted to `toRank` now (one step up, ranks 8..directPromotionUpTo)? Returns an error code,
 * or null when every requirement is met. Ranks better than directPromotionUpTo come only from the weekly ranking.
 */
export function promotionBlocker(cfg: RanksFile, ctx: PromotionContext, toRank: number): string | null {
  if (!ctx.line || ctx.rank === 0) return "no_rank_line";
  if (ctx.status !== "loyal") return "court_status";
  if (toRank !== ctx.rank - 1) return "bad_rank_step";
  if (toRank < cfg.directPromotionUpTo) return "rank_by_ranking";
  const def = rankDef(cfg, toRank);
  const p = def?.promotion;
  if (!p) return "bad_rank_step";
  if (ctx.level < p.levelReq) return "level_too_low";
  if (ctx.favor < p.favorReq) return "not_enough_favor";
  const req = p[ctx.line];
  if (ctx.merit < req.merit) return "not_enough_merit";
  if (req.examGrade && gradeIndex(ctx.bestExamGrade) < gradeIndex(req.examGrade)) return "exam_grade_too_low";
  return null;
}

/** Eligible for the weekly ranking of ranks 1–2 (meets rank 2's promotion requirements, at rank 3 or better). */
export function topRankEligible(cfg: RanksFile, ctx: PromotionContext): boolean {
  if (!ctx.line || ctx.rank === 0 || ctx.rank > cfg.directPromotionUpTo || ctx.status !== "loyal")
    return false;
  const p = rankDef(cfg, cfg.directPromotionUpTo - 1)?.promotion;
  if (!p) return false;
  const req = p[ctx.line];
  return (
    ctx.level >= p.levelReq &&
    ctx.favor >= p.favorReq &&
    ctx.merit >= req.merit &&
    (!req.examGrade || gradeIndex(ctx.bestExamGrade) >= gradeIndex(req.examGrade))
  );
}

export interface RankCandidate {
  characterId: string;
  rank: number;
  merit: number;
  favor: number;
  eligible: boolean;
}

/**
 * Weekly re-ranking of the limited ranks (GAME_SPEC 7.1 "ขั้น 1–2 มีจำนวนจำกัด จัดอันดับใหม่ทุกสัปดาห์"): eligible
 * candidates sorted by merit, then favour, then id fill rank 1, then rank 2; everyone else at rank 1–2 drops to the
 * best directly reachable rank. Returns only the changes.
 */
export function weeklyRanking(
  cfg: RanksFile,
  candidates: RankCandidate[],
): { characterId: string; from: number; to: number }[] {
  const floor = cfg.directPromotionUpTo;
  const limited = cfg.ranks
    .filter((r) => r.rank < floor)
    .sort((a, b) => a.rank - b.rank)
    .map((r) => ({ rank: r.rank, limit: r.limitPerLine ?? 0 }));
  const sorted = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => b.merit - a.merit || b.favor - a.favor || (a.characterId < b.characterId ? -1 : 1));
  const target = new Map<string, number>();
  let i = 0;
  for (const l of limited)
    for (let n = 0; n < l.limit && i < sorted.length; n++) target.set(sorted[i++]!.characterId, l.rank);
  const out: { characterId: string; from: number; to: number }[] = [];
  for (const c of candidates) {
    const to = target.get(c.characterId) ?? (c.rank < floor ? floor : c.rank);
    if (to !== c.rank) out.push({ characterId: c.characterId, from: c.rank, to });
  }
  return out;
}

// ───────────────────────────── seasons and the emperor (GAME_SPEC 7.2) ─────────────────────────────

/**
 * The season at `now`; between seasons the last one that started (before the first: the first).
 * TODO(GAME_SPEC 13): real season dates follow the launch date (emperors.json has placeholders from 2026-11-02);
 * what resets at a season change (favour back to start? titles kept?) is still open — today only the season buff
 * and the once-per-season reward claims are tied to the season id.
 */
export function activeSeason(cfg: EmperorsFile, nowMs: number): SeasonDef {
  const sorted = [...cfg.seasons].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  let current = sorted[0]!;
  for (const s of sorted) if (Date.parse(s.start) <= nowMs) current = s;
  return current;
}

export function seasonEmperor(cfg: EmperorsFile, season: SeasonDef): EmperorDef {
  const e = cfg.emperors.find((x) => x.id === season.emperorId);
  if (!e) throw new Error(`season ${season.id}: unknown emperor ${season.emperorId}`);
  return e;
}

/** Validation beyond the schema: known emperors, seasons ordered without overlap, 8–12 weeks each. */
export function validateEmperors(cfg: EmperorsFile): string[] {
  const errors: string[] = [];
  const ids = new Set(cfg.emperors.map((e) => e.id));
  if (ids.size !== cfg.emperors.length) errors.push("emperors: duplicate ids");
  if (new Set(cfg.seasons.map((s) => s.id)).size !== cfg.seasons.length)
    errors.push("seasons: duplicate ids");
  const sorted = [...cfg.seasons].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  sorted.forEach((s, i) => {
    if (!ids.has(s.emperorId)) errors.push(`season ${s.id}: unknown emperor ${s.emperorId}`);
    const start = Date.parse(s.start);
    const end = Date.parse(s.end);
    const weeks = (end - start) / (7 * DAY_MS);
    if (!(end > start)) errors.push(`season ${s.id}: end must be after start`);
    else if (weeks < cfg.seasonWeeks.min || weeks > cfg.seasonWeeks.max)
      errors.push(
        `season ${s.id}: ${weeks.toFixed(1)} weeks, expected ${cfg.seasonWeeks.min}–${cfg.seasonWeeks.max}`,
      );
    const prev = sorted[i - 1];
    if (prev && Date.parse(prev.end) > start) errors.push(`season ${s.id}: overlaps season ${prev.id}`);
    if (s.number !== i + 1) errors.push(`season ${s.id}: numbers must count up from 1 in start order`);
  });
  return errors;
}

// ───────────────────────────── favour (GAME_SPEC 7.3) ─────────────────────────────

export function clampFavor(cfg: CourtFile, v: number): number {
  return Math.max(cfg.favor.min, Math.min(cfg.favor.max, Math.round(v)));
}

/**
 * A favour change from an activity: the emperor's multiplier scales gains and losses alike; gains also get the
 * school bonus (สำนักขงจื๊อ). Rounded to whole points, never flipping sign.
 */
export function favorDelta(
  base: number,
  activity: FavorActivity,
  emperor: Pick<EmperorDef, "multipliers">,
  schoolBonus = 0,
): number {
  const m = emperor.multipliers[activity] ?? 1;
  const v = base * m * (base > 0 ? 1 + schoolBonus : 1);
  return base > 0 ? Math.max(1, Math.round(v)) : base < 0 ? Math.min(-1, Math.round(v)) : 0;
}

/** One day's decay: 1% of the balance, rounded down. */
export function dailyDecay(cfg: CourtFile, favor: number): number {
  return Math.floor(favor * cfg.favor.dailyDecayRate);
}

export interface DailySettleInput {
  favor: number;
  /** Last server day already settled (decay applied), or null = start from today (nothing to settle). */
  lastSettledDay: string | null;
  /** Last server day a daily edict was completed (or favour was unlocked), for the missed-edict penalty. */
  lastEdictDay: string | null;
}

export interface DailySettleStep {
  day: string;
  decay: number;
  missedPenalty: number;
  favorAfter: number;
}

/**
 * Settle every server day after `lastSettledDay` up to `today` (decay at the start of each day, then the
 * missed-edict penalty once the edict has been missed graceDays days in a row). At most maxCatchUpDays days are
 * settled; older ones are skipped. Pure: the caller writes one ledger row per non-zero step.
 */
export function dailySettlement(cfg: CourtFile, input: DailySettleInput, today: string): DailySettleStep[] {
  if (!input.lastSettledDay) return [];
  const from = dayNumber(input.lastSettledDay) + 1;
  const to = dayNumber(today);
  if (to < from) return [];
  const start = Math.max(from, to - cfg.favor.maxCatchUpDays + 1);
  const lastEdict = input.lastEdictDay ? dayNumber(input.lastEdictDay) : null;
  let favor = input.favor;
  const steps: DailySettleStep[] = [];
  for (let d = start; d <= to; d++) {
    const decay = dailyDecay(cfg, favor);
    favor -= decay;
    // Days without an edict before day d (d − 1 back to the last edict day).
    const missed = lastEdict === null ? 0 : d - 1 - lastEdict;
    const missedPenalty =
      missed >= cfg.favor.missedEdict.graceDays ? Math.min(favor, cfg.favor.missedEdict.penalty) : 0;
    favor -= missedPenalty;
    steps.push({ day: dayFromNumber(d), decay, missedPenalty, favorAfter: favor });
  }
  return steps;
}

/** Favour reward tiers reached (GAME_SPEC 7.3 ระดับรางวัล). */
export function rewardsReached(cfg: CourtFile, favor: number) {
  return cfg.rewards.filter((r) => favor >= r.favor);
}

// ───────────────────────────── edicts and merit ─────────────────────────────

/** Small deterministic hash for picking the daily edict (same character + day → same edict on every process). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Today's ราชโองการ for a character: one of the edicts open to its level, the same all day. */
export function pickDailyEdict(cfg: CourtFile, characterId: string, day: string, level: number) {
  if (level < cfg.edicts.levelReq) return null;
  const open = cfg.edicts.list.filter((e) => e.minLevel <= level);
  if (open.length === 0) return null;
  return open[hashString(`${characterId}:${day}`) % open.length]!;
}

/** Military merit for one kill (ผลงานรบ): bosses by table, other monsters if not far below the character. */
export function killMerit(cfg: CourtFile, monsterId: string, monsterLevel: number, playerLevel: number) {
  const boss = cfg.merit.bosses[monsterId];
  if (boss) return { merit: boss.merit, favor: boss.favor, boss: true };
  const k = cfg.merit.monsterKill;
  return { merit: monsterLevel >= playerLevel - k.levelWindow ? k.points : 0, favor: 0, boss: false };
}

// ───────────────────────────── exams (GAME_SPEC 7.1 สอบจอหงวน) ─────────────────────────────

export interface ExamWindow {
  /** Exam period id: the server week of the window. */
  periodId: string;
  opensAt: number;
  closesAt: number;
  open: boolean;
}

/**
 * The weekly exam window that is open at `now`, or otherwise the next one. One window per server week, at
 * exam.weekday hour:minute in the court timezone.
 */
export function examWindow(cfg: CourtFile, nowMs: number): ExamWindow {
  const e = cfg.exam;
  const tz = cfg.timezone;
  const today = dayNumber(serverDay(nowMs, tz));
  // dayNumber 0 (1970-01-01) was a Thursday: weekday = (n + 4) % 7 with Sunday = 0.
  const weekday = (today + 4) % 7;
  for (const delta of [-7, 0, 7]) {
    const day = today + ((e.weekday - weekday + 7) % 7) + delta;
    const localStart = day * DAY_MS + (e.hour * 60 + e.minute) * 60_000;
    const opensAt = localStart - tzOffsetMs(localStart, tz);
    const closesAt = opensAt + e.durationMinutes * 60_000;
    if (nowMs < closesAt)
      return { periodId: isoWeek(dayFromNumber(day)), opensAt, closesAt, open: nowMs >= opensAt };
  }
  throw new Error("examWindow: no window found");
}

/** Latest moment an attempt of this window can still be answering (last question started at closing time). */
export function examHardEnd(cfg: CourtFile, w: Pick<ExamWindow, "closesAt">): number {
  return w.closesAt + cfg.exam.questions * (cfg.exam.secondsPerQuestion * 1000 + cfg.exam.graceMs);
}

export function examGradeFor(cfg: CourtFile, score: number): ExamGrade | null {
  let best: ExamGrade | null = null;
  for (const g of cfg.exam.grades) if (score >= g.minScore) best = g.id;
  return best;
}

/** A random permutation of 0..n−1 (server RNG). */
export function shuffledOrder(n: number, rng: Rng): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Draw `n` distinct question ids. */
export function drawQuestions(ids: readonly string[], n: number, rng: Rng): string[] {
  return shuffledOrder(ids.length, rng)
    .slice(0, n)
    .map((i) => ids[i]!);
}

// ───────────────────────────── memorials (GAME_SPEC 7.4 ฎีกากล่าวโทษ) ─────────────────────────────

export interface VerdictInput {
  evidence: number;
  accuserFavor: number;
  targetFavor: number;
  support: number;
  oppose: number;
}

/** หลักฐาน + ความโปรดปรานผู้กล่าวหา + โหวตสนับสนุน vs ความโปรดปรานผู้ถูกกล่าวหา + โหวตคัดค้าน + ค่าป้องกันพื้นฐาน. */
export function memorialVerdict(cfg: CourtFile, v: VerdictInput) {
  const w = cfg.memorial.weights;
  const accuserScore = v.evidence * w.evidence + v.accuserFavor * w.favor + v.support * w.vote;
  const targetScore = v.targetFavor * w.favor + v.oppose * w.vote + w.defense;
  return { accuserScore, targetScore, success: accuserScore > targetScore };
}
