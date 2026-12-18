import { beforeEach, describe, expect, it } from "vitest";
import { resetDb, testPrisma } from "@mk7/db/test-helpers";
import { gameData } from "@mk7/shared";
import { loadExamBank } from "@mk7/shared/exam";
import { GameStore } from "../src/store.ts";
import { ProgressStore } from "../src/progress.ts";
import { createCourtServices, type CourtServices } from "../src/courtRoom.ts";
import { CourtScheduler } from "../src/courtJobs.ts";
import type { CourtCtx } from "../src/court.ts";

/**
 * Phase 6 pass criteria (GAME_SPEC 7) against the database: ranks, favour, exams, memorials and the scheduled jobs.
 * "Two processes" are simulated with a second Prisma client + GameStore, which bypasses the in-process queue, so the
 * database locks and unique keys are what keep the results single.
 */

const prisma = testPrisma();
const prisma2 = testPrisma();
const data = gameData();
const store = new GameStore(prisma, data);
const store2 = new GameStore(prisma2, data);
const bank = loadExamBank();
const svc: CourtServices = createCourtServices(store, data, "s1", bank);
const svc2: CourtServices = createCourtServices(store2, data, "s1", bank);
const cfg = data.court.court;

/** Bangkok wall-clock time → epoch ms (UTC+7). */
const bkk = (y: number, mo: number, d: number, h = 12, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h - 7, mi, s);
const H = 3_600_000;
const DAY = 24 * H;
// Wednesday 2026-12-16 12:00 Bangkok, season 1 (Han Wudi).
const T0 = bkk(2026, 12, 16);
const D0 = "2026-12-16";
// The weekly exam: Saturday 2026-12-19 20:00–21:00 Bangkok.
const EXAM = bkk(2026, 12, 19, 20, 5);

let accountId: string;
beforeEach(async () => {
  await resetDb(prisma);
  const a = await prisma.account.create({
    data: { email: "court@example.com", passwordHash: "x", termsAcceptedAt: new Date() },
  });
  accountId = a.id;
});

async function makeChar(
  name: string,
  over: Partial<{
    level: number;
    rankMilitary: number;
    rankCivil: number;
    favor: number;
    silver: number;
  }> = {},
) {
  const c = await prisma.character.create({
    data: {
      accountId,
      serverId: "s1",
      name,
      stats: data.config.character.startingStats,
      level: over.level ?? 30,
      rankMilitary: over.rankMilitary ?? 0,
      rankCivil: over.rankCivil ?? 0,
      favor: over.favor ?? 0,
      zoneId: "test_plain",
      x: 0,
      z: 0,
    },
  });
  if (over.silver) await store.tx(c.id, (tx) => store.addSilver(tx, c.id, over.silver!, "test_setup"));
  return c.id;
}

/** Favour unlocked on `day` (as if the first edict was done then), with optional court fields. */
async function unlock(id: string, day = D0, extra: Record<string, unknown> = {}) {
  await prisma.courtState.upsert({
    where: { characterId: id },
    create: { characterId: id, favorSinceDay: day, lastSettledDay: day, lastEdictDay: day, ...extra },
    update: { favorSinceDay: day, lastSettledDay: day, lastEdictDay: day, ...extra },
  });
}

const ctx = (now: number, level = 30, school: string | null = null): CourtCtx => ({ now, level, school });
const silverOf = async (id: string) =>
  Number((await prisma.wallet.findUnique({ where: { characterId: id } }))?.silver ?? 0n);
const favorOf = async (id: string) => (await prisma.character.findUniqueOrThrow({ where: { id } })).favor;
const courtLedger = (id: string, kind?: string) =>
  prisma.courtLedger.findMany({
    where: { characterId: id, ...(kind ? { kind: kind as never } : {}) },
    orderBy: { createdAt: "asc" },
  });

describe("ranks (GAME_SPEC 7.1): promotion needs merit, exam grade and level", () => {
  it("refuses a recruit, a skipped rank, missing level / merit / exam grade / silver, and ranks 1–2", async () => {
    const recruit = await makeChar("Recruit", { silver: 10_000 });
    expect(await svc.court.promote(recruit, 8, ctx(T0))).toEqual({ ok: false, reason: "no_rank_line" });

    const soldier = await makeChar("Soldier", { rankMilitary: 9, silver: 10_000 });
    expect(await svc.court.promote(soldier, 7, ctx(T0))).toEqual({ ok: false, reason: "bad_rank_step" });
    expect(await svc.court.promote(soldier, 8, ctx(T0, 14))).toEqual({ ok: false, reason: "level_too_low" });
    expect(await svc.court.promote(soldier, 8, ctx(T0))).toEqual({ ok: false, reason: "not_enough_merit" });

    const clerk = await makeChar("Clerk", { rankCivil: 9, silver: 10_000 });
    await prisma.courtState.create({ data: { characterId: clerk, meritCivil: 1000 } });
    expect(await svc.court.promote(clerk, 8, ctx(T0))).toEqual({ ok: false, reason: "exam_grade_too_low" });
    await prisma.courtState.update({ where: { characterId: clerk }, data: { bestExamGrade: "xiucai" } });
    expect((await svc.court.promote(clerk, 8, ctx(T0))).ok).toBe(true);

    const poor = await makeChar("Poor", { rankMilitary: 9 });
    await prisma.courtState.create({ data: { characterId: poor, meritMilitary: 1000 } });
    expect(await svc.court.promote(poor, 8, ctx(T0))).toEqual({ ok: false, reason: "not_enough_silver" });
    expect((await prisma.character.findUniqueOrThrow({ where: { id: poor } })).rankMilitary).toBe(9);

    const minister = await makeChar("Minister", { rankMilitary: 3, favor: 9000, level: 120, silver: 10_000 });
    await prisma.courtState.create({ data: { characterId: minister, meritMilitary: 99_999 } });
    expect(await svc.court.promote(minister, 2, ctx(T0, 120))).toEqual({
      ok: false,
      reason: "rank_by_ranking",
    });
    // Exiled characters are not promoted.
    await prisma.courtState.update({
      where: { characterId: soldier },
      data: { status: "exiled", meritMilitary: 1000 },
    });
    expect(await svc.court.promote(soldier, 8, ctx(T0))).toEqual({ ok: false, reason: "court_status" });
  });

  it("promotes once with the fee and the rank change ledgered, even when the request is spammed", async () => {
    const id = await makeChar("Soldier", { rankMilitary: 9, silver: 1000 });
    await prisma.courtState.create({ data: { characterId: id, meritMilitary: 100 } });
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => svc.court.promote(id, 8, ctx(T0))),
      ...Array.from({ length: 4 }, () => svc2.court.promote(id, 8, ctx(T0))),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "bad_rank_step")).toBe(true);
    expect((await prisma.character.findUniqueOrThrow({ where: { id } })).rankMilitary).toBe(8);
    expect(await silverOf(id)).toBe(1000 - 200);
    const fee = await prisma.currencyLedger.findMany({
      where: { characterId: id, reason: "rank_promotion" },
    });
    expect(fee.map((l) => Number(l.delta))).toEqual([-200]);
    const ranks = await courtLedger(id, "rank_military");
    expect(ranks.map((l) => [l.delta, l.balanceAfter, l.reason])).toEqual([[1, 8, "promotion"]]);
  });

  it("the line is chosen when joining a school, ledgered in the same transaction", async () => {
    const progress = new ProgressStore(prisma, store, data);
    const grad = data.quests.find((q) => q.unlocks === "choose_school")!;
    const id = await makeChar("Scholar");
    await prisma.questProgress.create({
      data: { characterId: id, questId: grad.id, status: "completed", progress: {} },
    });
    const r = await progress.joinSchool(id, "confucian", "civil", (tx, line, rank) =>
      svc.court.joinedLine(tx, id, line, rank, T0),
    );
    expect(r.ok).toBe(true);
    const c = await prisma.character.findUniqueOrThrow({ where: { id } });
    expect([c.rankMilitary, c.rankCivil]).toEqual([0, 9]);
    expect((await courtLedger(id, "rank_civil")).map((l) => [l.balanceAfter, l.reason])).toEqual([
      [9, "school_join"],
    ]);
    const v = await svc.court.view(id, ctx(T0));
    expect([v.line, v.rank]).toEqual(["civil", 9]);
  });

  it("weekly ranking fills ranks 1–2 by merit once per week, across processes", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = await makeChar(`General${i}`, { rankMilitary: 3, favor: 5000, level: 120 });
      await prisma.courtState.create({ data: { characterId: id, meritMilitary: 30_000 + i * 100 } });
      ids.push(id);
    }
    const weak = await makeChar("WeakGeneral", { rankMilitary: 2, favor: 100, level: 120 });
    await prisma.courtState.create({ data: { characterId: weak, meritMilitary: 99_999 } });
    const [a, b] = await Promise.all([svc.court.weeklyRanking(T0), svc2.court.weeklyRanking(T0)]);
    expect([a.ran, b.ran].filter(Boolean)).toHaveLength(1);
    const ranks = await prisma.character.findMany({ where: { id: { in: [...ids, weak] } } });
    const rankOf = (id: string) => ranks.find((c) => c.id === id)!.rankMilitary;
    expect(rankOf(ids[6]!)).toBe(1); // most merit
    expect(ids.slice(1, 6).map(rankOf)).toEqual([2, 2, 2, 2, 2]);
    expect(rankOf(ids[0]!)).toBe(3); // no seat left
    expect(rankOf(weak)).toBe(3); // not eligible (favour) → back to the best direct rank
    expect((await courtLedger(weak, "rank_military")).map((l) => l.reason)).toEqual(["weekly_ranking"]);
    expect((await svc.court.weeklyRanking(T0 + H)).ran).toBe(false);
  });
});

describe("favour (GAME_SPEC 7.3): server clock, ledger, decay, exile", () => {
  it("the first edict unlocks favour; edict, merit and silver are paid once per day", async () => {
    const id = await makeChar("Envoy", { level: 10, rankMilitary: 9 });
    const v = await svc.court.view(id, ctx(T0, 10));
    expect(v.favorUnlocked).toBe(false);
    const edict = cfg.edicts.list.find((e) => e.id === v.edict!.id)!;
    expect(await svc.court.completeEdict(id, ctx(T0, 10))).toEqual({ ok: false, reason: "edict_incomplete" });
    await svc.court.flushKills(
      id,
      { kills: new Map([[edict.monsterId, { level: 10, count: edict.count }]]) },
      ctx(T0, 10),
    );
    const done = await svc.court.completeEdict(id, ctx(T0, 10));
    expect(done).toMatchObject({
      ok: true,
      value: { unlocked: true, favor: edict.favor, silver: edict.silver },
    });
    expect(await svc.court.completeEdict(id, ctx(T0, 10))).toEqual({ ok: false, reason: "edict_done" });
    expect(await favorOf(id)).toBe(cfg.favor.start + edict.favor);
    const fav = await courtLedger(id, "favor");
    expect(fav.map((l) => [l.reason, l.delta, l.seasonId])).toEqual([
      ["favor_unlocked", cfg.favor.start, "s1"],
      ["edict", edict.favor, "s1"],
    ]);
    expect((await courtLedger(id, "merit_military")).at(-1)).toMatchObject({
      reason: "edict",
      delta: edict.merit,
    });
  });

  it("decays 1% per server day once, adds the missed-edict penalty, and exiles below the threshold with an audit row", async () => {
    const id = await makeChar("Courtier", { rankMilitary: 9, favor: 1000 });
    await unlock(id);
    // Same server day: nothing.
    expect((await svc.court.settleCharacter(id, T0 + 6 * H)).changed).toBe(false);
    // Next day (after Bangkok midnight): 1% once, however often it runs.
    const r1 = await svc.court.settleCharacter(id, T0 + DAY);
    const r2 = await svc2.court.settleCharacter(id, T0 + DAY + H);
    expect([r1.changed, r2.changed]).toEqual([true, false]);
    expect(await favorOf(id)).toBe(990);
    // Four more days without an edict: decay each day, the penalty from the 3rd missed day on.
    await svc.court.settleCharacter(id, T0 + 5 * DAY);
    const rows = (await courtLedger(id, "favor")).map((l) => [l.reason, l.refId, l.delta]);
    expect(rows).toEqual([
      ["favor_decay", "2026-12-17", -10],
      ["favor_decay", "2026-12-18", -9],
      ["favor_decay", "2026-12-19", -9],
      ["favor_decay", "2026-12-20", -9],
      ["edict_missed", "2026-12-20", -cfg.favor.missedEdict.penalty],
      ["favor_decay", "2026-12-21", -9],
      ["edict_missed", "2026-12-21", -cfg.favor.missedEdict.penalty],
    ]);
    // Close to the line: the next drop exiles.
    await prisma.character.update({ where: { id }, data: { favor: 505 } });
    const ex = await svc.court.settleCharacter(id, T0 + 6 * DAY);
    expect(ex.exiled).toBe(true);
    const s = await prisma.courtState.findUniqueOrThrow({ where: { characterId: id } });
    expect(s.status).toBe("exiled");
    expect((await courtLedger(id, "status")).map((l) => l.reason)).toEqual([
      "loyal_to_exiled:favor_below_500",
    ]);
    expect(await prisma.auditLog.count({ where: { actorId: id, action: "court_exiled" } })).toBe(1);
  });

  it("favour gains follow the season emperor's multipliers", async () => {
    const id = await makeChar("Hunter", { rankMilitary: 9, favor: 1000 });
    await unlock(id);
    const boss = Object.entries(cfg.merit.bosses)[0]!;
    // Han Wudi (season 1) likes boss kills ×1.5; Song Huizong (season 3) ×0.8.
    const r1 = await svc.court.flushKills(
      id,
      { kills: new Map([[boss[0], { level: 30, count: 2 }]]) },
      ctx(T0),
    );
    expect(r1.favor).toBe(Math.round(boss[1].favor * 2 * 1.5));
    const s3 = bkk(2027, 5, 5);
    await prisma.courtState.update({ where: { characterId: id }, data: { lastSettledDay: "2027-05-05" } });
    const r3 = await svc.court.flushKills(
      id,
      { kills: new Map([[boss[0], { level: 30, count: 10 }]]) },
      ctx(s3),
    );
    expect(r3.favor).toBe(Math.round(boss[1].favor * 10 * 0.8));
    const seasons = (await courtLedger(id, "favor")).map((l) => l.seasonId);
    expect(seasons).toEqual(["s1", "s3"]);
  });

  it("tributes: silver and items ledgered, three per day, locked before the first edict", async () => {
    const id = await makeChar("Giver", { rankMilitary: 9, favor: 1000, silver: 10_000 });
    expect(await svc.court.tribute(id, "tribute_small", ctx(T0))).toEqual({
      ok: false,
      reason: "favor_locked",
    });
    await unlock(id);
    for (let i = 0; i < 3; i++) expect((await svc.court.tribute(id, "tribute_small", ctx(T0))).ok).toBe(true);
    expect(await svc.court.tribute(id, "tribute_small", ctx(T0))).toEqual({
      ok: false,
      reason: "tribute_limit",
    });
    expect(await silverOf(id)).toBe(7000);
    expect(await favorOf(id)).toBe(1075);
    expect(await svc.court.tribute(id, "tribute_rare", ctx(T0 + DAY))).toEqual({
      ok: false,
      reason: "not_enough_items",
    });
    expect(await silverOf(id)).toBe(7000); // rolled back
  });

  it("favour rewards: once per season, at the tier", async () => {
    const id = await makeChar("Favourite", { rankMilitary: 9, favor: 2000 });
    await unlock(id);
    expect(await svc.court.claimReward(id, "silver_grant", ctx(T0))).toEqual({
      ok: false,
      reason: "not_enough_favor",
    });
    const tries = await Promise.all([
      svc.court.claimReward(id, "title_favored", ctx(T0)),
      svc2.court.claimReward(id, "title_favored", ctx(T0)),
    ]);
    expect(tries.filter((r) => r.ok)).toHaveLength(1);
    const v = await svc.court.view(id, ctx(T0));
    expect(v.titles).toContain("favored_subject");
    expect(v.rewardsClaimed).toEqual(["title_favored"]);
    await prisma.character.update({ where: { id }, data: { favor: 9600 } });
    expect((await svc.court.claimReward(id, "marriage", ctx(T0))).ok).toBe(true);
    expect((await svc.court.view(id, ctx(T0))).buff).toEqual({ hp: 0.05, atk: 0.05, matk: 0.05, def: 0.05 });
    // The marriage buff belongs to its season.
    await prisma.courtState.update({ where: { characterId: id }, data: { lastSettledDay: "2027-02-01" } });
    expect((await svc.court.view(id, ctx(bkk(2027, 2, 1)))).buff).toEqual({});
    expect(await prisma.auditLog.count({ where: { actorId: id, action: "court_reward" } })).toBe(2);
  });

  it("eunuch event: one answer per week", async () => {
    const id = await makeChar("Target", { rankMilitary: 9, favor: 3000, silver: 50_000 });
    await unlock(id);
    const v = await svc.court.view(id, ctx(T0));
    const ev = cfg.eunuchEvents.find((e) => e.id === v.eunuch!.eventId)!;
    const choice = ev.choices[0]!;
    const res = await Promise.all([
      svc.court.eunuchRespond(id, choice.id, ctx(T0)),
      svc2.court.eunuchRespond(id, choice.id, ctx(T0)),
    ]);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(res.find((r) => !r.ok)).toEqual({ ok: false, reason: "eunuch_answered" });
  });

  it("exile → redeem: kills counted on the server, favour lifted with ledger rows; rebel is final", async () => {
    const id = await makeChar("Exile", { rankMilitary: 9, favor: 400 });
    await unlock(id, D0, { status: "exiled" });
    expect(await svc.court.redeemComplete(id, ctx(T0))).toEqual({ ok: false, reason: "not_redeeming" });
    expect((await svc.court.exileChoose(id, "redeem", ctx(T0))).ok).toBe(true);
    expect(await svc.court.exileChoose(id, "rebel", ctx(T0))).toEqual({
      ok: false,
      reason: "exile_path_chosen",
    });
    const need = cfg.exile.redemption.kills;
    await svc.court.flushKills(id, { kills: new Map([["wild_boar", { level: 2, count: need }]]) }, ctx(T0));
    // Monsters far below the character's level do not count.
    expect(await svc.court.redeemComplete(id, ctx(T0))).toEqual({
      ok: false,
      reason: "redemption_incomplete",
    });
    await svc.court.flushKills(id, { kills: new Map([["grey_wolf", { level: 25, count: need }]]) }, ctx(T0));
    expect(await svc.court.redeemComplete(id, ctx(T0))).toMatchObject({ ok: true, value: { favor: 1000 } });
    expect((await courtLedger(id, "status")).map((l) => l.reason)).toEqual(["exiled_to_loyal:redeemed"]);

    const rebel = await makeChar("Rebel", { rankMilitary: 9, favor: 100 });
    await unlock(rebel, D0, { status: "exiled" });
    expect((await svc.court.exileChoose(rebel, "rebel", ctx(T0))).ok).toBe(true);
    expect(await svc.court.exileChoose(rebel, "redeem", ctx(T0))).toEqual({
      ok: false,
      reason: "not_exiled",
    });
    expect(await prisma.auditLog.count({ where: { actorId: rebel, action: "court_rebel" } })).toBe(1);
  });
});

describe("exam (GAME_SPEC 7.1 สอบจอหงวน): server-side answers, one attempt per period", () => {
  const correctChoice = async (id: string, index: number) => {
    const a = await prisma.examAttempt.findFirstOrThrow({ where: { characterId: id } });
    const qid = (a.questionIds as string[])[index]!;
    const order = (a.orders as number[][])[index]!;
    return order.indexOf(bank.byId.get(qid)!.answer);
  };

  it("only while the window is open and from the level requirement", async () => {
    const id = await makeChar("Student");
    expect(await svc.exams.start(id, ctx(T0))).toEqual({ ok: false, reason: "exam_closed" });
    expect(await svc.exams.start(id, ctx(EXAM, cfg.exam.levelReq - 1))).toEqual({
      ok: false,
      reason: "level_too_low",
    });
  });

  it("sends no answers, refuses replays and wrong indexes, grades on the server once", async () => {
    const id = await makeChar("Student", { rankCivil: 9 });
    const started = await svc.exams.start(id, ctx(EXAM));
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const q = started.value.question!;
    expect(q.index).toBe(0);
    expect(q.choices).toHaveLength(4);
    expect(JSON.stringify(started.value)).not.toMatch(/"answer"|"source"/);
    expect(await svc.exams.start(id, ctx(EXAM))).toEqual({ ok: false, reason: "exam_in_progress" });
    expect(await svc.exams.answer(id, 3, 0, ctx(EXAM))).toEqual({ ok: false, reason: "exam_wrong_question" });

    let t = EXAM + 1000;
    for (let i = 0; i < cfg.exam.questions; i++) {
      const choice = await correctChoice(id, i);
      // Spammed: the same answer three times at once, from two "processes".
      const r = await Promise.all([
        svc.exams.answer(id, i, choice, ctx(t)),
        svc2.exams.answer(id, i, choice, ctx(t)),
        svc.exams.answer(id, i, choice, ctx(t)),
      ]);
      expect(r.filter((x) => x.ok)).toHaveLength(1);
      expect(r.filter((x) => !x.ok).every((x) => !x.ok && x.reason.startsWith("exam_"))).toBe(true);
      t += 1000;
    }
    const a = await prisma.examAttempt.findFirstOrThrow({ where: { characterId: id } });
    expect([a.score, a.grade]).toEqual([cfg.exam.questions, "jinshi"]);
    expect(await svc.exams.answer(id, 0, 0, ctx(t))).toEqual({ ok: false, reason: "exam_finished" });
    expect(await svc.exams.start(id, ctx(t))).toEqual({ ok: false, reason: "exam_taken" });
    // Rewards once: civil merit ledgered, silver ledgered, best grade kept.
    expect((await courtLedger(id, "merit_civil")).map((l) => l.delta)).toEqual([
      cfg.exam.rewards.jinshi!.merit,
    ]);
    expect(await prisma.currencyLedger.count({ where: { characterId: id, reason: "exam_reward" } })).toBe(1);
    expect((await prisma.courtState.findUniqueOrThrow({ where: { characterId: id } })).bestExamGrade).toBe(
      "jinshi",
    );
  });

  it("a late answer counts as wrong and the clock keeps running while away", async () => {
    const id = await makeChar("Slow");
    await svc.exams.start(id, ctx(EXAM));
    const late = EXAM + cfg.exam.secondsPerQuestion * 1000 + cfg.exam.graceMs + 1;
    expect(await svc.exams.answer(id, 0, await correctChoice(id, 0), ctx(late))).toEqual({
      ok: false,
      reason: "exam_question_closed",
    });
    const st = await svc.exams.state(id, ctx(late));
    expect(st.answered).toEqual([{ correct: false, late: true }]);
    expect(st.question?.index).toBe(1);
    // Gone for the rest of the exam: every question expires, graded on the next read.
    const end = await svc.exams.state(id, ctx(EXAM + 10 * 60_000));
    expect(end.status).toBe("finished");
    expect(end.score).toBe(0);
    expect(end.grade).toBeNull();
  });

  it("one attempt per period even when two processes start at once", async () => {
    const id = await makeChar("Twice");
    const r = await Promise.all([svc.exams.start(id, ctx(EXAM)), svc2.exams.start(id, ctx(EXAM))]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(await prisma.examAttempt.count({ where: { characterId: id } })).toBe(1);
  });

  it("titles go to the best three jinshi once the window's last answer is in, once", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 4; n++) {
      const id = await makeChar(`Candidate${n}`);
      ids.push(id);
      await svc.exams.start(id, ctx(EXAM));
      let t = EXAM + 1000;
      for (let i = 0; i < cfg.exam.questions; i++) {
        // Candidate n answers n questions wrong (all still jinshi or below).
        const right = await correctChoice(id, i);
        await svc.exams.answer(id, i, i < n ? (right + 1) % 4 : right, ctx(t));
        t += 1000 + n * 100;
      }
    }
    const w = svc.exams.lastClosed(bkk(2026, 12, 19, 23))!;
    expect((await svc.exams.rankPeriod(w.periodId, w.closesAt, w.closesAt + 1000)).ran).toBe(false); // answers pending
    const late = bkk(2026, 12, 19, 23);
    const [r1, r2] = await Promise.all([
      svc.exams.rankPeriod(w.periodId, w.closesAt, late),
      svc2.exams.rankPeriod(w.periodId, w.closesAt, late),
    ]);
    const ran = [r1, r2].find((r) => r.ran)!;
    expect([r1.ran, r2.ran].filter(Boolean)).toHaveLength(1);
    // Candidates 0, 1 and 2 reached jinshi (score ≥ 8); 3 did not.
    expect(ran.titles).toEqual([
      { characterId: ids[0], title: "zhuangyuan" },
      { characterId: ids[1], title: "bangyan" },
      { characterId: ids[2], title: "tanhua" },
    ]);
    const s = await prisma.courtState.findUniqueOrThrow({ where: { characterId: ids[0]! } });
    expect(s.titles).toEqual(["zhuangyuan"]);
  });
});

describe("memorials (GAME_SPEC 7.4 ฎีกากล่าวโทษ): charged once, resolved once", () => {
  async function minister(name: string, rank = 3, favor = 3000, silver = 20_000) {
    const id = await makeChar(name, { rankMilitary: rank, favor, silver, level: 90 });
    await unlock(id);
    return id;
  }

  it("refuses low ranks, self, unknown targets, and a second memorial in the week", async () => {
    const low = await minister("Low", 4);
    await minister("Accused");
    expect(await svc.memorials.file(low, "Accused", "corruption", ctx(T0))).toEqual({
      ok: false,
      reason: "rank_too_low",
    });
    const me = await minister("Me");
    expect(await svc.memorials.file(me, "Me", "corruption", ctx(T0))).toEqual({
      ok: false,
      reason: "memorial_self",
    });
    expect(await svc.memorials.file(me, "Nobody", "corruption", ctx(T0))).toEqual({
      ok: false,
      reason: "unknown_target",
    });
    expect(await svc.memorials.file(me, "Accused", "treason", ctx(T0))).toEqual({
      ok: false,
      reason: "unknown_charge",
    });
    const broke = await minister("Broke", 3, 3000, 0);
    expect(await svc.memorials.file(broke, "Accused", "corruption", ctx(T0))).toEqual({
      ok: false,
      reason: "not_enough_silver",
    });
    expect(await prisma.impeachment.count()).toBe(0);
  });

  it("concurrent spam from two processes files one memorial and charges the cost once", async () => {
    const me = await minister("Accuser");
    await minister("Accused");
    const r = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (i % 2 ? svc : svc2).memorials.file(me, "Accused", "corruption", ctx(T0)),
      ),
    );
    expect(r.filter((x) => x.ok)).toHaveLength(1);
    expect(r.filter((x) => !x.ok).every((x) => !x.ok && x.reason === "memorial_limit")).toBe(true);
    expect(await prisma.impeachment.count()).toBe(1);
    expect(await silverOf(me)).toBe(20_000 - cfg.memorial.costSilver);
    const charged = await prisma.currencyLedger.findMany({
      where: { characterId: me, reason: "memorial_filed" },
    });
    expect(charged.map((l) => Number(l.delta))).toEqual([-cfg.memorial.costSilver]);
    // Next week: allowed again.
    expect((await svc.memorials.file(me, "Accused", "negligence", ctx(T0 + 7 * DAY))).ok).toBe(true);
  });

  it("votes once per voter, only rank 2+, never the parties; resolves exactly once after the vote", async () => {
    const accuser = await minister("Accuser", 3, 3000);
    const target = await minister("Accused", 3, 600);
    const voter = await minister("Chancellor", 2);
    const low = await minister("Junior", 3);
    // Evidence from battle (phase 8 hook).
    await svc.memorials.recordBattleVictory(accuser, target);
    const filed = await svc.memorials.file(accuser, "Accused", "collusion", ctx(T0));
    expect(filed).toMatchObject({ ok: true, value: { evidence: 1 } });
    if (!filed.ok) return;
    const mid = filed.value.id;
    expect(await svc.memorials.vote(low, mid, true, ctx(T0))).toEqual({ ok: false, reason: "rank_too_low" });
    expect(await svc.memorials.vote(target, mid, false, ctx(T0))).toEqual({
      ok: false,
      reason: "rank_too_low",
    });
    await prisma.character.update({ where: { id: target }, data: { rankMilitary: 2 } });
    expect(await svc.memorials.vote(target, mid, false, ctx(T0))).toEqual({
      ok: false,
      reason: "memorial_party",
    });
    const votes = await Promise.all([
      svc.memorials.vote(voter, mid, true, ctx(T0)),
      svc2.memorials.vote(voter, mid, true, ctx(T0)),
    ]);
    expect(votes.filter((v) => v.ok)).toHaveLength(1);
    expect(votes.find((v) => !v.ok)).toEqual({ ok: false, reason: "memorial_voted" });

    // Not due yet.
    expect(await svc.memorials.resolve(mid, T0 + H)).toBeNull();
    const due = T0 + cfg.memorial.voteHours * H + 1;
    expect(await svc.memorials.vote(voter, mid, true, ctx(due))).toEqual({
      ok: false,
      reason: "memorial_closed",
    });
    const results = await Promise.all([
      svc.memorials.resolve(mid, due),
      svc2.memorials.resolve(mid, due),
      svc.memorials.resolve(mid, due),
      svc2.memorials.resolve(mid, due),
    ]);
    const done = results.filter((x) => x !== null);
    expect(done).toHaveLength(1);
    expect(done[0]!.success).toBe(true);
    // Han Wudi has no multiplier for "impeached": the full −800, clamped at 0 → −600, one ledger row.
    const t = await courtLedger(target, "favor");
    expect(t.map((l) => [l.reason, l.delta])).toEqual([["impeached", -600]]);
    expect((await courtLedger(accuser, "favor")).map((l) => l.reason)).toEqual(["impeachment_success"]);
    expect(await prisma.auditLog.count({ where: { action: "court_memorial_resolved" } })).toBe(1);
    // The target fell below the exile line.
    expect((await prisma.courtState.findUniqueOrThrow({ where: { characterId: target } })).status).toBe(
      "exiled",
    );
  });

  it("a failed memorial costs the accuser favour", async () => {
    const accuser = await minister("Accuser", 3, 1000);
    await minister("Accused", 3, 9000);
    const filed = await svc.memorials.file(accuser, "Accused", "negligence", ctx(T0));
    if (!filed.ok) throw new Error(filed.reason);
    const r = await svc.memorials.resolve(filed.value.id, T0 + 25 * H);
    expect(r).toMatchObject({ success: false, accuserDelta: cfg.memorial.failure.accuserFavor });
  });
});

describe("court scheduler (server clock, idempotent jobs)", () => {
  it("runs the daily sweep, weekly ranking, exam titles and memorial verdicts once each", async () => {
    const id = await makeChar("Sleeper", { rankMilitary: 9, favor: 1000 });
    await unlock(id);
    const accuser = await makeChar("Accuser", { rankMilitary: 3, favor: 3000, silver: 10_000 });
    await unlock(accuser);
    await makeChar("Accused", { rankMilitary: 3, favor: 3000 });
    const f = await svc.memorials.file(accuser, "Accused", "corruption", ctx(T0));
    expect(f.ok).toBe(true);

    let now = T0 + 2 * DAY;
    const changed: string[][] = [];
    const jobs = new CourtScheduler(svc, { now: () => now, onChanged: (ids) => changed.push(ids) });
    const jobs2 = new CourtScheduler(svc2, { now: () => now });
    const [a, b] = await Promise.all([jobs.runDue(now), jobs2.runDue(now)]);
    expect(a.settled + b.settled).toBe(2); // the sleeper and the accuser (favour unlocked); never twice
    expect(a.memorials + b.memorials).toBe(1);
    expect([a.ranking, b.ranking].filter((x) => x !== null)).toHaveLength(1);
    expect(await favorOf(id)).toBe(981); // two days of 1% (rounded down): 1000 → 990 → 981
    const again = await jobs.runDue(now);
    expect(again).toEqual({ settled: 0, ranking: null, examTitles: null, memorials: 0 });
    expect(changed.flat()).toEqual(expect.arrayContaining([id]));
    now = T0 + 3 * DAY;
    expect((await jobs.runDue(now)).settled).toBe(2);
    expect(await favorOf(id)).toBe(972);
  });
});
