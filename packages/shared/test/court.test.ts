import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import emperorsJson from "../data/emperors.json" with { type: "json" };
import courtJson from "../data/court.json" with { type: "json" };
import ranksJson from "../data/ranks.json" with { type: "json" };
import * as shared from "../index.ts";
import {
  activeSeason,
  courtRank,
  dailySettlement,
  examGradeFor,
  examHardEnd,
  examWindow,
  favorDelta,
  gameData,
  isoWeek,
  killMerit,
  loadCourtData,
  memorialVerdict,
  pickDailyEdict,
  promotionBlocker,
  rewardsReached,
  seasonEmperor,
  serverWeek,
  topRankEligible,
  validateEmperors,
  weeklyRanking,
  type PromotionContext,
} from "../index.ts";
import { loadExamBank, validateExamBank } from "../examData.ts";

const data = gameData();
const { ranks, emperors, court } = data.court;
/** Bangkok wall-clock time → epoch ms (UTC+7, no DST). */
const bkk = (y: number, mo: number, d: number, h = 12, mi = 0) => Date.UTC(y, mo - 1, d, h - 7, mi);

describe("court data (GAME_SPEC 7, 11)", () => {
  it("loads ranks, emperors and court config from JSON and passes the cross-file checks", () => {
    expect(ranks.ranks).toHaveLength(9);
    expect(emperors.emperors.map((e) => e.id)).toEqual(["han_wudi", "wu_zetian", "song_huizong"]);
    expect(emperors.seasons.map((s) => s.emperorId)).toEqual(["han_wudi", "wu_zetian", "song_huizong"]);
    expect(validateEmperors(emperors)).toEqual([]);
    expect(data.itemById.get("imperial_bestowed_jian")?.type).toBe("weapon");
  });

  it("rejects an emperor config with an unknown emperor, overlapping or wrong-length seasons", () => {
    const bad = structuredClone(emperorsJson);
    bad.seasons[0]!.emperorId = "nobody";
    bad.seasons[1]!.start = "2027-01-01T00:00:00+07:00"; // overlaps season 1
    bad.seasons[2]!.end = "2027-12-31T00:00:00+07:00"; // far longer than 12 weeks
    const errors = validateEmperors(loadCourtData({ emperors: bad }).emperors);
    expect(errors.join("\n")).toMatch(/unknown emperor nobody/);
    expect(errors.join("\n")).toMatch(/overlaps season s1/);
    expect(errors.join("\n")).toMatch(/expected 8–12/);
  });

  it("rejects malformed JSON through the Zod schemas", () => {
    const badMultiplier = structuredClone(emperorsJson) as Record<string, unknown>;
    (badMultiplier.emperors as { multipliers: Record<string, number> }[])[0]!.multipliers.not_an_activity = 2;
    expect(() => loadCourtData({ emperors: badMultiplier })).toThrow();
    const badDate = structuredClone(emperorsJson);
    badDate.seasons[0]!.start = "next tuesday";
    expect(() => loadCourtData({ emperors: badDate })).toThrow();
    const badCourt = structuredClone(courtJson) as Record<string, unknown>;
    (badCourt.favor as Record<string, unknown>).dailyDecayRate = 2;
    expect(() => loadCourtData({ court: badCourt })).toThrow();
    const badRanks = structuredClone(ranksJson);
    badRanks.ranks.pop();
    expect(() => loadCourtData({ ranks: badRanks })).toThrow();
  });

  it("keeps the exam answers out of the client: not exported, not in gameData, not imported by the client", () => {
    const bank = loadExamBank();
    expect(validateExamBank(bank, court.exam.questions)).toEqual([]);
    expect(bank.questions.length).toBeGreaterThanOrEqual(court.exam.questions * 3);
    expect(Object.keys(shared)).not.toContain("loadExamBank");
    const serialised = JSON.stringify(data);
    for (const q of bank.questions.slice(0, 10)) expect(serialised).not.toContain(q.question.en);
    // The client bundle is built from apps/client/src: nothing there may import the bank.
    const clientSrc = fileURLToPath(new URL("../../../apps/client/src", import.meta.url));
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    })(clientSrc);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/exam_questions|@mk7\/shared\/exam|examData/);
    }
  });
});

describe("ranks (GAME_SPEC 7.1)", () => {
  const ctx = (over: Partial<PromotionContext> = {}): PromotionContext => ({
    line: "military",
    rank: 9,
    level: 99,
    favor: 9999,
    merit: 999_999,
    bestExamGrade: "jinshi",
    status: "loyal",
    ...over,
  });

  it("reads the rank of the character's line", () => {
    expect(courtRank(0, 0)).toEqual({ line: null, rank: 0 });
    expect(courtRank(9, 0)).toEqual({ line: "military", rank: 9 });
    expect(courtRank(0, 7)).toEqual({ line: "civil", rank: 7 });
  });

  it("refuses a promotion without the merit, exam grade, level or favour, or out of order", () => {
    const p8 = ranks.ranks.find((r) => r.rank === 8)!.promotion!;
    expect(promotionBlocker(ranks, ctx(), 8)).toBeNull();
    expect(promotionBlocker(ranks, ctx({ merit: p8.military.merit - 1 }), 8)).toBe("not_enough_merit");
    expect(promotionBlocker(ranks, ctx({ level: p8.levelReq - 1 }), 8)).toBe("level_too_low");
    expect(promotionBlocker(ranks, ctx({ line: "civil", bestExamGrade: null }), 8)).toBe(
      "exam_grade_too_low",
    );
    expect(promotionBlocker(ranks, ctx({ line: "civil", bestExamGrade: "xiucai" }), 8)).toBeNull();
    // A top-three title counts as jinshi.
    expect(promotionBlocker(ranks, ctx({ line: "civil", rank: 5, bestExamGrade: "juren" }), 4)).toBe(
      "exam_grade_too_low",
    );
    const p6 = ranks.ranks.find((r) => r.rank === 6)!.promotion!;
    expect(promotionBlocker(ranks, ctx({ rank: 7, favor: p6.favorReq - 1 }), 6)).toBe("not_enough_favor");
    expect(promotionBlocker(ranks, ctx(), 7)).toBe("bad_rank_step");
    expect(promotionBlocker(ranks, ctx({ rank: 3 }), 2)).toBe("rank_by_ranking");
    expect(promotionBlocker(ranks, ctx({ rank: 0, line: null }), 9)).toBe("no_rank_line");
    expect(promotionBlocker(ranks, ctx({ status: "exiled" }), 8)).toBe("court_status");
  });

  it("re-ranks the limited ranks 1–2 every week by merit, demoting the rest to rank 3", () => {
    const limits = Object.fromEntries(ranks.ranks.map((r) => [r.rank, r.limitPerLine]));
    expect(limits[1]).toBe(1);
    const cands = Array.from({ length: 8 }, (_, i) => ({
      characterId: `c${i}`,
      rank: i === 7 ? 1 : 3,
      merit: 30_000 + i * 100,
      favor: 4000,
      eligible: i !== 6,
    }));
    const changes = weeklyRanking(ranks, cands);
    const to = Object.fromEntries(changes.map((c) => [c.characterId, c.to]));
    // c7 (most merit, already rank 1) stays; c6 is not eligible; c5..c1 fill the five rank-2 seats; c0 stays 3.
    expect(to.c7).toBeUndefined();
    expect(to.c6).toBeUndefined();
    expect([to.c5, to.c4, to.c3, to.c2, to.c1]).toEqual([2, 2, 2, 2, 2]);
    expect(to.c0).toBeUndefined();
    // Next week c7 is no longer eligible: drops to 3, c5 takes rank 1.
    const again = weeklyRanking(
      ranks,
      cands.map((c) => ({
        ...c,
        rank: to[c.characterId] ?? c.rank,
        eligible: c.characterId !== "c7" && c.eligible,
      })),
    );
    expect(again).toContainEqual({ characterId: "c7", from: 1, to: 3 });
    expect(again).toContainEqual({ characterId: "c5", from: 2, to: 1 });
    expect(topRankEligible(ranks, ctx({ rank: 3 }))).toBe(true);
    expect(topRankEligible(ranks, ctx({ rank: 4 }))).toBe(false);
  });
});

describe("season emperor (GAME_SPEC 7.2)", () => {
  it("picks the season by the server clock and its emperor's multipliers", () => {
    expect(activeSeason(emperors, bkk(2026, 12, 18)).id).toBe("s1");
    expect(seasonEmperor(emperors, activeSeason(emperors, bkk(2027, 2, 1))).id).toBe("wu_zetian");
    expect(activeSeason(emperors, bkk(2027, 5, 1)).emperorId).toBe("song_huizong");
    expect(activeSeason(emperors, bkk(2020, 1, 1)).id).toBe("s1");
    expect(activeSeason(emperors, bkk(2030, 1, 1)).id).toBe("s3");
    const wudi = seasonEmperor(emperors, activeSeason(emperors, bkk(2026, 12, 18)));
    const huizong = emperors.emperors.find((e) => e.id === "song_huizong")!;
    expect(favorDelta(10, "boss_kill", wudi)).toBe(15);
    expect(favorDelta(100, "rare_gift", huizong)).toBe(160);
    expect(favorDelta(100, "tribute", wudi, 0.1)).toBe(110);
    const wu = emperors.emperors.find((e) => e.id === "wu_zetian")!;
    expect(favorDelta(-400, "failed_impeachment", wu, 0.1)).toBe(-800); // losses ignore the school bonus
    expect(favorDelta(1, "battle_win", huizong)).toBe(1); // never rounds a gain to zero
  });
});

describe("favour (GAME_SPEC 7.3)", () => {
  it("decays 1% per server day, catches up after an absence, and settles a day only once", () => {
    const steps = dailySettlement(
      court,
      { favor: 1000, lastSettledDay: "2026-12-15", lastEdictDay: "2026-12-15" },
      "2026-12-17",
    );
    expect(steps.map((s) => [s.day, s.decay])).toEqual([
      ["2026-12-16", 10],
      ["2026-12-17", 9],
    ]);
    expect(steps.at(-1)!.favorAfter).toBe(981);
    expect(
      dailySettlement(court, { favor: 981, lastSettledDay: "2026-12-17", lastEdictDay: null }, "2026-12-17"),
    ).toEqual([]);
    expect(
      dailySettlement(court, { favor: 981, lastSettledDay: null, lastEdictDay: null }, "2026-12-17"),
    ).toEqual([]);
    const long = dailySettlement(
      court,
      { favor: 5000, lastSettledDay: "2025-01-01", lastEdictDay: null },
      "2026-12-17",
    );
    expect(long).toHaveLength(court.favor.maxCatchUpDays);
  });

  it("adds the missed-edict penalty once the edict was skipped graceDays days in a row", () => {
    const g = court.favor.missedEdict.graceDays;
    const steps = dailySettlement(
      court,
      { favor: 1000, lastSettledDay: "2026-12-10", lastEdictDay: "2026-12-10" },
      "2026-12-16",
    );
    // Day d has missed (d − 1 − 10) days: the penalty starts on 12-(11+g).
    const penalised = steps.filter((s) => s.missedPenalty > 0).map((s) => s.day);
    expect(penalised[0]).toBe(`2026-12-${11 + g}`);
    expect(
      steps.every((s) => s.missedPenalty === 0 || s.missedPenalty === court.favor.missedEdict.penalty),
    ).toBe(true);
  });

  it("lists the reward tiers reached", () => {
    expect(rewardsReached(court, 1999)).toEqual([]);
    expect(rewardsReached(court, 6000).map((r) => r.id)).toEqual([
      "title_favored",
      "silver_grant",
      "bestowed_weapon",
    ]);
  });
});

describe("edicts and merit", () => {
  it("gives the same edict all day per character and none below the level requirement", () => {
    const a = pickDailyEdict(court, "char-a", "2026-12-18", 20);
    expect(pickDailyEdict(court, "char-a", "2026-12-18", 20)).toBe(a);
    expect(pickDailyEdict(court, "char-a", "2026-12-18", court.edicts.levelReq - 1)).toBeNull();
    const seen = new Set(
      Array.from({ length: 30 }, (_, i) => pickDailyEdict(court, `c${i}`, "2026-12-18", 20)?.id),
    );
    expect(seen.size).toBeGreaterThan(1);
  });

  it("gives merit for bosses and nearby monsters only", () => {
    expect(killMerit(court, "bandit_chief", 10, 50)).toMatchObject({ merit: 50, boss: true });
    expect(killMerit(court, "wild_boar", 2, 10).merit).toBe(1);
    expect(killMerit(court, "wild_boar", 2, 40).merit).toBe(0);
  });
});

describe("exam schedule and grades", () => {
  it("opens once a week at the configured server time; the period id is the server week", () => {
    expect(isoWeek("2026-01-01")).toBe("2026-W01");
    expect(isoWeek("2021-01-03")).toBe("2020-W53");
    expect(isoWeek("2024-12-30")).toBe("2025-W01");
    expect(serverWeek(bkk(2026, 12, 18), court.timezone)).toBe("2026-W51");
    // 2026-12-19 is a Saturday; the window is 20:00–21:00 Bangkok time.
    const before = examWindow(court, bkk(2026, 12, 18, 12));
    expect(before).toMatchObject({ open: false, opensAt: bkk(2026, 12, 19, 20), periodId: "2026-W51" });
    expect(examWindow(court, bkk(2026, 12, 19, 20, 30))).toMatchObject({
      open: true,
      closesAt: bkk(2026, 12, 19, 21),
    });
    const after = examWindow(court, bkk(2026, 12, 19, 21, 0));
    expect(after).toMatchObject({ open: false, opensAt: bkk(2026, 12, 26, 20), periodId: "2026-W52" });
    expect(examHardEnd(court, before)).toBeGreaterThan(before.closesAt);
  });

  it("grades by score", () => {
    expect(examGradeFor(court, 3)).toBeNull();
    expect(examGradeFor(court, 4)).toBe("xiucai");
    expect(examGradeFor(court, 7)).toBe("juren");
    expect(examGradeFor(court, 10)).toBe("jinshi");
  });
});

describe("memorial verdict (GAME_SPEC 7.4)", () => {
  it("weighs evidence, both sides' favour and rank-2 votes", () => {
    const base = { evidence: 0, accuserFavor: 3000, targetFavor: 3000, support: 0, oppose: 0 };
    expect(memorialVerdict(court, base).success).toBe(false);
    expect(memorialVerdict(court, { ...base, evidence: 1 }).success).toBe(true);
    expect(memorialVerdict(court, { ...base, evidence: 1, oppose: 2 }).success).toBe(false);
    expect(memorialVerdict(court, { ...base, accuserFavor: 5000, support: 1 }).success).toBe(true);
  });
});
