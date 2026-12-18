import { Prisma } from "@mk7/db";
import {
  drawQuestions,
  examGradeFor,
  examHardEnd,
  examWindow,
  gradeIndex,
  shuffledOrder,
  EXAM_TITLES,
  type ExamGrade,
  type ExamMsg,
  type ExamTitle,
  type Rng,
} from "@mk7/shared";
import type { ExamBank } from "@mk7/shared/exam";
import type { CourtCtx, CourtStore } from "./court.ts";
import { cryptoRng } from "./cryptoRng.ts";
import type { StoreResult, Tx } from "./store.ts";

/**
 * GAME_SPEC 7.1 สอบจอหงวน — the weekly timed exam, decided on the server only.
 *
 * - One attempt per character and exam period (the server week): ExamAttempt is unique on (characterId, periodId),
 *   so a second start — also from another process — is refused.
 * - Questions are drawn and their choices shuffled per attempt on the server; the client gets the text and the
 *   shuffled choices only, never the answer (the bank is loaded from "@mk7/shared/exam", which the client never
 *   imports). After an answer the client learns only right/wrong.
 * - Answers name the question index; an index that is not the current question (a replay, a double click) is
 *   refused, and the attempt row is changed only inside the character's locked transaction.
 * - Deadlines are server time. A question left past its deadline (+ grace) counts as wrong and the next one starts
 *   from that deadline, so leaving and coming back cannot stop the clock.
 */

interface AnswerRecord {
  choice: number | null;
  correct: boolean;
  late: boolean;
  ms: number;
}

type AttemptRow = Prisma.ExamAttemptGetPayload<object>;

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

function parseAnswers(raw: unknown): AnswerRecord[] {
  return Array.isArray(raw)
    ? raw.map((a) => {
        const r = (a ?? {}) as Partial<AnswerRecord>;
        return {
          choice: typeof r.choice === "number" ? r.choice : null,
          correct: r.correct === true,
          late: r.late === true,
          ms: Number(r.ms) || 0,
        };
      })
    : [];
}
const strings = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
const orders = (raw: unknown): number[][] =>
  Array.isArray(raw) ? raw.map((o) => (Array.isArray(o) ? o.map(Number) : [])) : [];

export class ExamService {
  rng: Rng = cryptoRng;

  constructor(
    private readonly court: CourtStore,
    private readonly bank: ExamBank,
  ) {}

  private get cfg() {
    return this.court.cfg.exam;
  }

  private get questionMs() {
    return this.cfg.secondsPerQuestion * 1000;
  }

  /** Mark every question whose deadline (+ grace) passed as wrong; the next one starts from that deadline. */
  private expire(a: AttemptRow, now: number) {
    const answers = parseAnswers(a.answers);
    const ids = strings(a.questionIds);
    let current = a.current;
    let deadline = a.deadline.getTime();
    let askedAt = a.askedAt.getTime();
    let totalMs = a.totalMs;
    while (current < ids.length && now > deadline + this.cfg.graceMs) {
      answers.push({ choice: null, correct: false, late: true, ms: this.questionMs });
      totalMs += this.questionMs;
      current++;
      askedAt = deadline;
      deadline += this.questionMs;
    }
    return { answers, current, deadline, askedAt, totalMs, changed: current !== a.current };
  }

  /** Grade a finished attempt: grade, rewards (merit civil, favour, silver), best grade — inside its transaction. */
  private async finish(tx: Tx, a: AttemptRow, score: number, ctx: CourtCtx) {
    const grade = examGradeFor(this.court.cfg, score);
    await tx.examAttempt.update({ where: { id: a.id }, data: { finishedAt: new Date(ctx.now), grade } });
    if (!grade) return { grade };
    await this.reward(tx, a.characterId, grade, `${a.periodId}:${grade}`, ctx);
    const s = await tx.courtState.upsert({
      where: { characterId: a.characterId },
      create: { characterId: a.characterId },
      update: {},
    });
    if (gradeIndex(grade) > gradeIndex(s.bestExamGrade as ExamGrade | null))
      await tx.courtState.update({ where: { characterId: a.characterId }, data: { bestExamGrade: grade } });
    return { grade };
  }

  private async reward(tx: Tx, characterId: string, key: ExamGrade | ExamTitle, ref: string, ctx: CourtCtx) {
    const r = this.cfg.rewards[key];
    if (!r) return;
    if (r.merit > 0) await this.court.addMerit(tx, characterId, "civil", r.merit, "exam", ref, ctx.now);
    if (r.silver > 0) await this.court.store.addSilver(tx, characterId, r.silver, "exam_reward", ref);
    const s = await tx.courtState.findUnique({ where: { characterId } });
    if (r.favor > 0 && s?.favorSinceDay && s.status === "loyal")
      await this.court.changeFavor(
        tx,
        characterId,
        this.court.activityFavor(r.favor, "exam", ctx.now, ctx.school),
        "exam",
        ref,
        ctx.now,
      );
  }

  /** Apply expiries (and grading when the last question expired) and return the attempt as it stands. */
  private async settle(
    tx: Tx,
    characterId: string,
    periodId: string,
    ctx: CourtCtx,
  ): Promise<AttemptRow | null> {
    const a = await tx.examAttempt.findUnique({ where: { characterId_periodId: { characterId, periodId } } });
    if (!a || a.finishedAt) return a;
    const e = this.expire(a, ctx.now);
    if (!e.changed) return a;
    const ids = strings(a.questionIds);
    const updated = await tx.examAttempt.update({
      where: { id: a.id },
      data: {
        answers: e.answers as unknown as Prisma.InputJsonValue,
        current: e.current,
        deadline: new Date(e.deadline),
        askedAt: new Date(e.askedAt),
        totalMs: e.totalMs,
      },
    });
    if (e.current >= ids.length) await this.finish(tx, updated, updated.score, ctx);
    return tx.examAttempt.findUnique({ where: { id: a.id } });
  }

  private message(a: AttemptRow | null, ctx: CourtCtx, bestGrade: ExamGrade | null): ExamMsg {
    const w = examWindow(this.court.cfg, ctx.now);
    // An attempt of the window that just closed is still the one to show until the next window opens.
    const ids = a ? strings(a.questionIds) : [];
    const answers = a ? parseAnswers(a.answers) : [];
    let question: ExamMsg["question"] = null;
    if (a && !a.finishedAt && a.current < ids.length) {
      const q = this.bank.byId.get(ids[a.current]!);
      const order = orders(a.orders)[a.current] ?? [];
      if (q)
        question = {
          index: a.current,
          total: ids.length,
          text: q.question,
          choices: order.map((i) => q.choices[i]!),
          deadline: a.deadline.getTime(),
        };
    }
    return {
      asOf: ctx.now,
      periodId: a?.periodId ?? w.periodId,
      opensAt: w.opensAt,
      closesAt: w.closesAt,
      open: w.open,
      levelReq: this.cfg.levelReq,
      status: !a ? "none" : a.finishedAt ? "finished" : "active",
      total: a ? ids.length : this.cfg.questions,
      score: a?.score ?? 0,
      answered: answers.map((x) => ({ correct: x.correct, late: x.late })),
      question,
      grade: (a?.grade as ExamGrade | null) ?? null,
      title: (a?.title as ExamTitle | null) ?? null,
      bestGrade,
    };
  }

  /** The period whose attempt matters now: the open window's, or the last closed one until the next opens. */
  private periodNow(now: number): string {
    const w = examWindow(this.court.cfg, now);
    if (w.open) return w.periodId;
    const prev = examWindow(this.court.cfg, w.opensAt - 7 * 86_400_000);
    return prev.closesAt <= now ? prev.periodId : w.periodId;
  }

  state(characterId: string, ctx: CourtCtx): Promise<ExamMsg> {
    return this.court.store.tx(characterId, async (tx) => {
      const a = await this.settle(tx, characterId, this.periodNow(ctx.now), ctx);
      const s = await tx.courtState.findUnique({ where: { characterId } });
      return this.message(a, ctx, (s?.bestExamGrade as ExamGrade | null) ?? null);
    });
  }

  /** Sit this week's exam: window open, level reached, loyal, and no attempt yet for this period. */
  async start(characterId: string, ctx: CourtCtx): Promise<StoreResult<ExamMsg>> {
    const w = examWindow(this.court.cfg, ctx.now);
    if (!w.open) return fail("exam_closed");
    if (ctx.level < this.cfg.levelReq) return fail("level_too_low");
    try {
      return await this.court.store.tx(characterId, async (tx) => {
        const s = await tx.courtState.findUnique({ where: { characterId } });
        if (s && s.status !== "loyal") return fail("court_status");
        const existing = await tx.examAttempt.findUnique({
          where: { characterId_periodId: { characterId, periodId: w.periodId } },
        });
        if (existing) return fail(existing.finishedAt ? "exam_taken" : "exam_in_progress");
        const ids = drawQuestions(
          this.bank.questions.map((q) => q.id),
          this.cfg.questions,
          this.rng,
        );
        const a = await tx.examAttempt.create({
          data: {
            characterId,
            serverId: this.court.serverId,
            periodId: w.periodId,
            questionIds: ids,
            orders: ids.map((id) => shuffledOrder(this.bank.byId.get(id)!.choices.length, this.rng)),
            deadline: new Date(ctx.now + this.questionMs),
            askedAt: new Date(ctx.now),
          },
        });
        return ok(this.message(a, ctx, (s?.bestExamGrade as ExamGrade | null) ?? null));
      });
    } catch (err) {
      // Another process created the attempt first (unique characterId + periodId).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
        return fail("exam_taken");
      throw err;
    }
  }

  /**
   * Answer the current question. Checked against the server-side bank through this attempt's shuffled order; late
   * answers (server clock) count as wrong. Returns the new state and the verdict of this answer (right/wrong only).
   */
  answer(
    characterId: string,
    index: number,
    choice: number,
    ctx: CourtCtx,
  ): Promise<
    StoreResult<{
      msg: ExamMsg;
      correct: boolean;
      late: boolean;
      graded: { score: number; grade: ExamGrade | null } | null;
    }>
  > {
    return this.court.store.tx(characterId, async (tx) => {
      const periodId = this.periodNow(ctx.now);
      let a = await tx.examAttempt.findUnique({ where: { characterId_periodId: { characterId, periodId } } });
      if (!a) return fail("no_exam");
      if (a.finishedAt) return fail("exam_finished");
      const e = this.expire(a, ctx.now);
      const ids = strings(a.questionIds);
      if (e.current >= ids.length || index !== e.current) {
        // Expired questions are still written, then the stale / replayed answer is refused.
        if (e.changed) await this.settle(tx, characterId, periodId, ctx);
        return fail(index < e.current ? "exam_question_closed" : "exam_wrong_question");
      }
      const q = this.bank.byId.get(ids[index]!);
      const order = orders(a.orders)[index] ?? [];
      if (!q || choice >= order.length) return fail("exam_bad_choice");
      const late = ctx.now > e.deadline + this.cfg.graceMs; // cannot happen after expire(); kept for clarity
      const correct = !late && order[choice] === q.answer;
      const ms = Math.max(0, Math.min(this.questionMs, ctx.now - e.askedAt));
      const answers = [...e.answers, { choice, correct, late, ms }];
      const score = a.score + (correct ? 1 : 0);
      const next = index + 1;
      // Conditional on the question still being current: a second write for the same index changes nothing.
      const res = await tx.examAttempt.updateMany({
        where: { id: a.id, current: a.current, finishedAt: null },
        data: {
          answers: answers as unknown as Prisma.InputJsonValue,
          current: next,
          score,
          totalMs: e.totalMs + ms,
          askedAt: new Date(ctx.now),
          deadline: new Date(ctx.now + this.questionMs),
        },
      });
      if (res.count !== 1) return fail("exam_question_closed");
      a = await tx.examAttempt.findUniqueOrThrow({ where: { id: a.id } });
      let graded: { score: number; grade: ExamGrade | null } | null = null;
      if (next >= ids.length) {
        const f = await this.finish(tx, a, score, ctx);
        graded = { score, grade: f.grade };
        a = await tx.examAttempt.findUniqueOrThrow({ where: { id: a.id } });
      }
      const s = await tx.courtState.findUnique({ where: { characterId } });
      return ok({
        msg: this.message(a, ctx, (s?.bestExamGrade as ExamGrade | null) ?? null),
        correct,
        late,
        graded,
      });
    });
  }

  /**
   * After a window's last possible answer: finish every open attempt of the period, then award the top three titles
   * (จอหงวน, ปั้งเหยี่ยน, ทั่นฮวา) among jinshi grades by score, then time. Runs once per period and server (job key).
   */
  async rankPeriod(
    periodId: string,
    closesAt: number,
    now: number,
  ): Promise<{ ran: boolean; titles: { characterId: string; title: ExamTitle }[] }> {
    if (now < examHardEnd(this.court.cfg, { closesAt })) return { ran: false, titles: [] };
    const key = this.jobKey(periodId);
    if (await this.court.store.prisma.courtJobRun.findUnique({ where: { key } }))
      return { ran: false, titles: [] };
    // Unfinished attempts expire on their own clocks; settle each (own transaction, row locked).
    const open = await this.court.store.prisma.examAttempt.findMany({
      where: { serverId: this.court.serverId, periodId, finishedAt: null },
      select: { characterId: true },
    });
    for (const o of open)
      await this.court.store.tx(o.characterId, (tx) =>
        this.settle(tx, o.characterId, periodId, { now, level: 1, school: null }),
      );
    try {
      return await this.court.store.prisma.$transaction(async (tx) => {
        await tx.courtJobRun.create({ data: { key } });
        const best = await tx.examAttempt.findMany({
          where: { serverId: this.court.serverId, periodId, grade: "jinshi", finishedAt: { not: null } },
          orderBy: [{ score: "desc" }, { totalMs: "asc" }, { finishedAt: "asc" }],
          take: EXAM_TITLES.length,
        });
        const titles: { characterId: string; title: ExamTitle }[] = [];
        for (const [i, a] of best.entries()) {
          const title = EXAM_TITLES[i]!;
          await tx.$queryRaw`SELECT id FROM "Character" WHERE id = ${a.characterId}::uuid FOR UPDATE`;
          await tx.examAttempt.update({ where: { id: a.id }, data: { title } });
          const s = await tx.courtState.upsert({
            where: { characterId: a.characterId },
            create: { characterId: a.characterId },
            update: {},
          });
          const list = strings(s.titles);
          if (!list.includes(title))
            await tx.courtState.update({
              where: { characterId: a.characterId },
              data: { titles: [...list, title] },
            });
          await this.reward(tx, a.characterId, title, `${periodId}:${title}`, {
            now,
            level: 1,
            school: null,
          });
          titles.push({ characterId: a.characterId, title });
        }
        await tx.courtJobRun.update({ where: { key }, data: { result: { titles } } });
        await tx.auditLog.create({ data: { action: "court_exam_titles", payload: { periodId, titles } } });
        return { ran: true, titles };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
        return { ran: false, titles: [] };
      throw err;
    }
  }

  /** CourtJobRun key of a period's title ranking. */
  jobKey(periodId: string) {
    return `exam_rank:${this.court.serverId}:${periodId}`;
  }

  /** The window that closed most recently before `now` (for the scheduler). */
  lastClosed(now: number) {
    const w = examWindow(this.court.cfg, now);
    const prev = examWindow(this.court.cfg, w.opensAt - 7 * 86_400_000);
    return prev.closesAt <= now ? prev : null;
  }
}
