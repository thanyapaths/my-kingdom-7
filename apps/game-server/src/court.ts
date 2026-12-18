import { Prisma } from "@mk7/db";
import {
  activeSeason,
  clampFavor,
  courtRank,
  dailySettlement,
  favorDelta,
  killMerit,
  pickDailyEdict,
  pickWeighted,
  promotionBlocker,
  seasonEmperor,
  serverDay,
  serverWeek,
  topRankEligible,
  weeklyRanking,
  type CourtFile,
  type CourtMsg,
  type CourtStatus,
  type EmperorDef,
  type ExamGrade,
  type FavorActivity,
  type FavorRewardDef,
  type GameData,
  type LocalizedText,
  type RankLine,
  type Rng,
} from "@mk7/shared";
import { cryptoRng } from "./cryptoRng.ts";
import { InsufficientFunds, type GameStore, type StoreResult, type Tx } from "./store.ts";

/**
 * GAME_SPEC 7 — the court side of a character in the database: ranks of both lines, merit, imperial favour (gains
 * by the season emperor's multipliers, the daily 1% decay and the missed-edict penalty by server day, exile and the
 * rebel path), daily edicts, tributes, favour rewards, audiences and the weekly eunuch event.
 *
 * Every call is one transaction holding the character row lock (GameStore.tx), and every change of favour, merit,
 * rank or court status writes a CourtLedger row in that transaction (silver and items use the usual ledgers).
 * Every time is the server's clock, passed in by the caller (`now`), never anything the client sent.
 * Exams live in exam.ts and memorials in memorials.ts; they use the ledgered primitives exported here.
 */

export type CourtRow = Prisma.CourtStateGetPayload<object>;
export type CharacterRow = Prisma.CharacterGetPayload<object>;

export interface CourtCtx {
  now: number;
  /** In-memory level (the World is ahead of the database between saves). */
  level: number;
  school: string | null;
}

/** Kill credit gathered in memory by the room and written in one transaction (see CourtController). */
export interface KillBatch {
  /** monsterId → kills since the last flush, with the monster's level. */
  kills: Map<string, { level: number; count: number }>;
}

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const strings = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];

/** Stored season buff → the buff when it belongs to `seasonId`. */
export function parseSeasonBuff(raw: unknown, seasonId: string): CourtMsg["buff"] {
  const r = raw as { seasonId?: unknown; buff?: Record<string, unknown> } | null;
  if (!r || r.seasonId !== seasonId || !r.buff) return {};
  const out: CourtMsg["buff"] = {};
  for (const k of ["hp", "atk", "matk", "def"] as const) {
    const v = r.buff[k];
    if (typeof v === "number" && v > 0 && v < 1) out[k] = v;
  }
  return out;
}

function parseOutcome(raw: unknown): { text: LocalizedText; favor: number } | null {
  const r = raw as { text?: LocalizedText; favor?: unknown } | null;
  if (!r?.text || typeof r.text.th !== "string" || typeof r.text.en !== "string") return null;
  return { text: r.text, favor: typeof r.favor === "number" ? r.favor : 0 };
}

export class CourtStore {
  /** Server-side RNG (eunuch events, audience lines). Crypto-backed; tests may replace it. */
  rng: Rng = cryptoRng;

  constructor(
    readonly store: GameStore,
    readonly data: GameData,
    readonly serverId: string,
  ) {}

  get cfg(): CourtFile {
    return this.data.court.court;
  }

  day(now: number) {
    return serverDay(now, this.cfg.timezone);
  }

  week(now: number) {
    return serverWeek(now, this.cfg.timezone);
  }

  season(now: number) {
    return activeSeason(this.data.court.emperors, now);
  }

  emperor(now: number): EmperorDef {
    return seasonEmperor(this.data.court.emperors, this.season(now));
  }

  // ───────────────────────────── ledgered primitives (inside a transaction) ─────────────────────────────

  /** Both rows, the court row created on first use. The caller holds the character row lock. */
  async load(tx: Tx, characterId: string): Promise<{ c: CharacterRow; s: CourtRow }> {
    const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
    const s = await tx.courtState.upsert({ where: { characterId }, create: { characterId }, update: {} });
    return { c, s };
  }

  private async ledger(
    tx: Tx,
    characterId: string,
    kind: Prisma.CourtLedgerCreateInput["kind"],
    delta: number,
    balanceAfter: number,
    reason: string,
    refId: string | null,
    now: number,
  ) {
    await tx.courtLedger.create({
      data: { characterId, kind, delta, balanceAfter, reason, refId, seasonId: this.season(now).id },
    });
  }

  /**
   * Change favour by `delta` (already scaled), clamped to 0..max, with a ledger row. A loyal character with favour
   * unlocked who falls below favor.exileBelow is exiled in the same transaction (status ledger row + audit log).
   */
  async changeFavor(
    tx: Tx,
    characterId: string,
    delta: number,
    reason: string,
    refId: string | null,
    now: number,
  ): Promise<{ applied: number; favor: number; exiled: boolean }> {
    const c = await tx.character.findUniqueOrThrow({ where: { id: characterId }, select: { favor: true } });
    const after = clampFavor(this.cfg, c.favor + Math.trunc(delta));
    const applied = after - c.favor;
    if (applied !== 0) {
      await tx.character.update({ where: { id: characterId }, data: { favor: after } });
      await this.ledger(tx, characterId, "favor", applied, after, reason, refId, now);
    }
    let exiled = false;
    if (applied < 0 && after < this.cfg.favor.exileBelow) {
      const s = await tx.courtState.findUnique({ where: { characterId } });
      if (s?.favorSinceDay && s.status === "loyal") {
        await this.setStatus(
          tx,
          characterId,
          "exiled",
          s.status,
          `favor_below_${this.cfg.favor.exileBelow}`,
          refId,
          now,
        );
        exiled = true;
      }
    }
    return { applied, favor: after, exiled };
  }

  /** A favour change from an activity: the season emperor's multiplier (and the school bonus on gains). */
  activityFavor(base: number, activity: FavorActivity, now: number, school: string | null): number {
    return favorDelta(
      base,
      activity,
      this.emperor(now),
      school ? (this.cfg.schoolFavorBonus[school] ?? 0) : 0,
    );
  }

  async setStatus(
    tx: Tx,
    characterId: string,
    to: CourtStatus,
    from: CourtStatus,
    reason: string,
    refId: string | null,
    now: number,
  ) {
    const code = { loyal: 0, exiled: 1, rebel: 2 } as const;
    await tx.courtState.update({
      where: { characterId },
      data: {
        status: to,
        statusSince: new Date(now),
        ...(to !== "exiled" ? { exilePath: null, redemptionKills: 0 } : {}),
      },
    });
    await this.ledger(
      tx,
      characterId,
      "status",
      code[to] - code[from],
      code[to],
      `${from}_to_${to}:${reason}`,
      refId,
      now,
    );
    await tx.auditLog.create({
      data: { actorId: characterId, action: `court_${to}`, payload: { from, reason, refId, at: now } },
    });
  }

  async addMerit(
    tx: Tx,
    characterId: string,
    line: RankLine,
    delta: number,
    reason: string,
    refId: string | null,
    now: number,
  ) {
    const d = Math.trunc(delta);
    if (d === 0) return;
    const field = line === "military" ? "meritMilitary" : "meritCivil";
    const s = await tx.courtState.upsert({
      where: { characterId },
      create: { characterId, [field]: d },
      update: { [field]: { increment: d } },
    });
    await this.ledger(
      tx,
      characterId,
      line === "military" ? "merit_military" : "merit_civil",
      d,
      s[field],
      reason,
      refId,
      now,
    );
  }

  /** Set the rank of a line (ledger delta = ranks gained: 9 → 8 is +1). */
  async setRank(
    tx: Tx,
    characterId: string,
    line: RankLine,
    from: number,
    to: number,
    reason: string,
    refId: string | null,
    now: number,
  ) {
    if (from === to) return;
    await tx.character.update({
      where: { id: characterId },
      data: line === "military" ? { rankMilitary: to } : { rankCivil: to },
    });
    await this.ledger(
      tx,
      characterId,
      line === "military" ? "rank_military" : "rank_civil",
      from - to,
      to,
      reason,
      refId,
      now,
    );
  }

  // ───────────────────────────── daily settlement (decay, missed edicts) ─────────────────────────────

  /**
   * Settle every server day since the last settlement: 1% decay, then the missed-edict penalty (loyal characters
   * only). Idempotent per day (lastSettledDay), so the login path and the scheduled sweep can both call it.
   */
  async settle(tx: Tx, characterId: string, now: number): Promise<{ changed: boolean; exiled: boolean }> {
    const { c, s } = await this.load(tx, characterId);
    const today = this.day(now);
    if (!s.favorSinceDay || !s.lastSettledDay || s.lastSettledDay >= today)
      return { changed: false, exiled: false };
    const steps = dailySettlement(
      this.cfg,
      {
        favor: c.favor,
        lastSettledDay: s.lastSettledDay,
        lastEdictDay: s.status === "loyal" ? s.lastEdictDay : null,
      },
      today,
    );
    let exiled = false;
    for (const st of steps) {
      if (st.decay > 0)
        exiled =
          (await this.changeFavor(tx, characterId, -st.decay, "favor_decay", st.day, now)).exiled || exiled;
      if (st.missedPenalty > 0)
        exiled =
          (await this.changeFavor(tx, characterId, -st.missedPenalty, "edict_missed", st.day, now)).exiled ||
          exiled;
    }
    await tx.courtState.update({ where: { characterId }, data: { lastSettledDay: today } });
    return { changed: steps.length > 0, exiled };
  }

  /** The sweep job's unit of work: one character, own transaction. */
  settleCharacter(characterId: string, now: number) {
    return this.store.tx(characterId, (tx) => this.settle(tx, characterId, now));
  }

  /** Characters of this server whose favour needs settling today (for the scheduled sweep). */
  async unsettled(now: number): Promise<string[]> {
    const rows = await this.store.prisma.courtState.findMany({
      where: {
        favorSinceDay: { not: null },
        lastSettledDay: { lt: this.day(now) },
        character: { serverId: this.serverId },
      },
      select: { characterId: true },
      take: 5000,
    });
    return rows.map((r) => r.characterId);
  }

  // ───────────────────────────── state and the "court" message ─────────────────────────────

  /**
   * Bring the court row up to date (daily settlement, today's edict, this week's eunuch event) and build the
   * "court" message. Memorials and trophies are filled in by MemorialStore.decorate.
   */
  view(characterId: string, ctx: CourtCtx): Promise<CourtMsg> {
    return this.store.tx(characterId, async (tx) => {
      await this.settle(tx, characterId, ctx.now);
      await this.refreshDaily(tx, characterId, ctx);
      const { c, s } = await this.load(tx, characterId);
      return this.message(c, s, ctx.now);
    });
  }

  /** Today's edict and this week's eunuch event, rolled when the server day / week changes. */
  private async refreshDaily(tx: Tx, characterId: string, ctx: CourtCtx) {
    const { s } = await this.load(tx, characterId);
    const today = this.day(ctx.now);
    const week = this.week(ctx.now);
    const data: Prisma.CourtStateUpdateInput = {};
    if (s.edictDay !== today) {
      const edict = s.status === "loyal" ? pickDailyEdict(this.cfg, characterId, today, ctx.level) : null;
      Object.assign(data, { edictDay: today, edictId: edict?.id ?? null, edictCount: 0, edictDone: false });
    } else if (!s.edictId && s.status === "loyal" && !s.edictDone) {
      // Reached the edict level today.
      const edict = pickDailyEdict(this.cfg, characterId, today, ctx.level);
      if (edict) Object.assign(data, { edictId: edict.id, edictCount: 0 });
    }
    if (s.eunuchWeek !== week && s.favorSinceDay && s.status === "loyal") {
      const events = this.cfg.eunuchEvents;
      const ev = events[Math.floor(this.rng() * events.length)]!;
      Object.assign(data, {
        eunuchWeek: week,
        eunuchEventId: ev.id,
        eunuchChoice: null,
        eunuchOutcome: Prisma.DbNull,
      });
    }
    if (Object.keys(data).length) await tx.courtState.update({ where: { characterId }, data });
  }

  message(c: CharacterRow, s: CourtRow, now: number): CourtMsg {
    const season = this.season(now);
    const r = courtRank(c.rankMilitary, c.rankCivil);
    const today = this.day(now);
    const week = this.week(now);
    const outcome = parseOutcome(s.eunuchOutcome);
    return {
      asOf: now,
      day: today,
      week,
      season: {
        id: season.id,
        number: season.number,
        emperorId: season.emperorId,
        start: season.start,
        end: season.end,
      },
      line: r.line,
      rankMilitary: c.rankMilitary,
      rankCivil: c.rankCivil,
      rank: r.rank,
      meritMilitary: s.meritMilitary,
      meritCivil: s.meritCivil,
      favor: c.favor,
      favorUnlocked: !!s.favorSinceDay,
      status: s.status,
      exilePath: s.exilePath === "redeem" ? "redeem" : null,
      redemptionKills: s.redemptionKills,
      bestExamGrade: (s.bestExamGrade as ExamGrade | null) ?? null,
      titles: strings(s.titles),
      rewardsClaimed: strings(s.rewardsClaimed)
        .filter((x) => x.startsWith(`${season.id}:`))
        .map((x) => x.slice(season.id.length + 1)),
      edict:
        s.edictDay === today && s.edictId ? { id: s.edictId, count: s.edictCount, done: s.edictDone } : null,
      tributesToday: s.tributeDay === today ? s.tributesToday : 0,
      audienceToday: s.audienceDay === today,
      killMeritToday: s.killMeritDay === today ? s.killMeritToday : 0,
      eunuch:
        s.eunuchWeek === week && s.eunuchEventId
          ? {
              eventId: s.eunuchEventId,
              choiceId: s.eunuchChoice,
              outcome: outcome?.text ?? null,
              favor: outcome?.favor ?? null,
            }
          : null,
      memorials: { filedThisWeek: false, mine: [], againstMe: [], votable: [] },
      trophies: [],
      buff: parseSeasonBuff(s.seasonBuff, season.id),
    };
  }

  // ───────────────────────────── kills: merit, boss favour, edict and redemption progress ─────────────────────────────

  /**
   * Write kill credit gathered in memory: military merit (daily cap on ordinary monsters, bosses uncapped), boss
   * favour, today's edict progress and the redemption task. Returns what changed for the room to show.
   */
  flushKills(characterId: string, batch: KillBatch, ctx: CourtCtx) {
    return this.store.tx(characterId, async (tx) => {
      await this.settle(tx, characterId, ctx.now);
      await this.refreshDaily(tx, characterId, ctx);
      const { c, s } = await this.load(tx, characterId);
      const today = this.day(ctx.now);
      const line = courtRank(c.rankMilitary, c.rankCivil).line;
      let capped = s.killMeritDay === today ? s.killMeritToday : 0;
      let merit = 0;
      let bossMerit = 0;
      let favor = 0;
      let edictAdd = 0;
      let redemption = 0;
      const edict =
        s.edictDay === today && s.edictId ? this.cfg.edicts.list.find((e) => e.id === s.edictId) : undefined;
      for (const [monsterId, k] of batch.kills) {
        const m = killMerit(this.cfg, monsterId, k.level, ctx.level);
        if (m.boss) {
          bossMerit += m.merit * k.count;
          favor += m.favor * k.count;
        } else if (m.merit > 0) {
          const room = Math.max(0, this.cfg.merit.monsterKill.dailyCap - capped);
          const got = Math.min(room, m.merit * k.count);
          merit += got;
          capped += got;
        }
        if (edict && !s.edictDone && edict.monsterId === monsterId) edictAdd += k.count;
        if (
          s.status === "exiled" &&
          s.exilePath === "redeem" &&
          k.level >= ctx.level - this.cfg.exile.redemption.levelWindow
        )
          redemption += k.count;
      }
      // Merit counts for the military line from the first rank on (recruits have no line yet).
      if (line && merit + bossMerit > 0)
        await this.addMerit(tx, characterId, "military", merit + bossMerit, "monster_kills", today, ctx.now);
      const data: Prisma.CourtStateUpdateInput = { killMeritDay: today, killMeritToday: capped };
      if (edict && edictAdd > 0) data.edictCount = Math.min(edict.count, s.edictCount + edictAdd);
      if (redemption > 0)
        data.redemptionKills = Math.min(this.cfg.exile.redemption.kills, s.redemptionKills + redemption);
      await tx.courtState.update({ where: { characterId }, data });
      let favorApplied = 0;
      if (favor > 0 && s.favorSinceDay && s.status === "loyal")
        favorApplied = (
          await this.changeFavor(
            tx,
            characterId,
            this.activityFavor(favor, "boss_kill", ctx.now, ctx.school),
            "boss_kill",
            today,
            ctx.now,
          )
        ).applied;
      return { merit: line ? merit + bossMerit : 0, favor: favorApplied, edictAdd, redemption };
    });
  }

  // ───────────────────────────── edicts (ราชโองการรายวัน) ─────────────────────────────

  /**
   * Report today's finished edict: favour (the first one ever unlocks favour at favor.start), merit for the line,
   * silver — all in one transaction, once per server day.
   */
  completeEdict(
    characterId: string,
    ctx: CourtCtx,
  ): Promise<
    StoreResult<{ edictId: string; unlocked: boolean; favor: number; merit: number; silver: number }>
  > {
    return this.store.tx(characterId, async (tx) => {
      await this.settle(tx, characterId, ctx.now);
      await this.refreshDaily(tx, characterId, ctx);
      const { c, s } = await this.load(tx, characterId);
      const today = this.day(ctx.now);
      if (s.status !== "loyal") return fail("court_status");
      const edict =
        s.edictDay === today && s.edictId ? this.cfg.edicts.list.find((e) => e.id === s.edictId) : undefined;
      if (!edict) return fail("no_edict");
      if (s.edictDone) return fail("edict_done");
      if (s.edictCount < edict.count) return fail("edict_incomplete");
      const unlocked = !s.favorSinceDay;
      if (unlocked) {
        // Favour starts here (tutorial lesson 8): the start value, ledgered, then the edict's own favour.
        await this.changeFavor(
          tx,
          characterId,
          this.cfg.favor.start - c.favor,
          "favor_unlocked",
          today,
          ctx.now,
        );
        await tx.courtState.update({
          where: { characterId },
          data: { favorSinceDay: today, lastSettledDay: today },
        });
      }
      const gain = this.activityFavor(edict.favor, "edict", ctx.now, ctx.school);
      const f = await this.changeFavor(tx, characterId, gain, "edict", `${today}:${edict.id}`, ctx.now);
      const line = courtRank(c.rankMilitary, c.rankCivil).line;
      if (line)
        await this.addMerit(tx, characterId, line, edict.merit, "edict", `${today}:${edict.id}`, ctx.now);
      if (edict.silver > 0)
        await this.store.addSilver(tx, characterId, edict.silver, "court_edict", `${today}:${edict.id}`);
      await tx.courtState.update({ where: { characterId }, data: { edictDone: true, lastEdictDay: today } });
      return ok({
        edictId: edict.id,
        unlocked,
        favor: f.applied,
        merit: line ? edict.merit : 0,
        silver: edict.silver,
      });
    });
  }

  // ───────────────────────────── tribute (ถวายบรรณาการ) ─────────────────────────────

  async tribute(
    characterId: string,
    tributeId: string,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ favor: number }>> {
    const t = this.cfg.tributes.list.find((x) => x.id === tributeId);
    if (!t) return fail("unknown_tribute");
    try {
      return await this.store.tx(characterId, async (tx) => {
        await this.settle(tx, characterId, ctx.now);
        const { s } = await this.load(tx, characterId);
        if (!s.favorSinceDay) return fail("favor_locked");
        if (s.status !== "loyal") return fail("court_status");
        const today = this.day(ctx.now);
        const done = s.tributeDay === today ? s.tributesToday : 0;
        if (done >= this.cfg.tributes.perDay) return fail("tribute_limit");
        const ref = `${today}#${done + 1}:${t.id}`;
        if (t.silver > 0) await this.store.addSilver(tx, characterId, -t.silver, "court_tribute", ref);
        if (
          t.itemId &&
          !(await this.store.consumeByDef(tx, characterId, t.itemId, t.qty ?? 1, "court_tribute", ref))
        )
          throw new MissingItems();
        await tx.courtState.update({
          where: { characterId },
          data: { tributeDay: today, tributesToday: done + 1 },
        });
        const f = await this.changeFavor(
          tx,
          characterId,
          this.activityFavor(t.favor, t.activity, ctx.now, ctx.school),
          t.activity,
          ref,
          ctx.now,
        );
        return ok({ favor: f.applied });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      if (err instanceof MissingItems) return fail("not_enough_items");
      throw err;
    }
  }

  // ───────────────────────────── ranks (GAME_SPEC 7.1) ─────────────────────────────

  /**
   * Promote one rank in the character's line. `toRank` must be exactly the next rank, so a spammed request promotes
   * once. Level, merit (and exam grade for the civil line), favour and the silver fee are checked; the fee and the
   * rank change are ledgered in the same transaction.
   */
  async promote(
    characterId: string,
    toRank: number,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ line: RankLine; from: number; to: number }>> {
    try {
      return await this.store.tx(characterId, async (tx) => {
        await this.settle(tx, characterId, ctx.now);
        const { c, s } = await this.load(tx, characterId);
        const r = courtRank(c.rankMilitary, c.rankCivil);
        const blocker = promotionBlocker(
          this.data.court.ranks,
          {
            line: r.line,
            rank: r.rank,
            level: ctx.level,
            favor: c.favor,
            merit: r.line === "civil" ? s.meritCivil : s.meritMilitary,
            bestExamGrade: (s.bestExamGrade as ExamGrade | null) ?? null,
            status: s.status,
          },
          toRank,
        );
        if (blocker) return fail(blocker);
        const line = r.line!;
        const fee = this.data.court.ranks.ranks.find((x) => x.rank === toRank)!.promotion!.feeSilver;
        if (fee > 0) await this.store.addSilver(tx, characterId, -fee, "rank_promotion", `${line}:${toRank}`);
        await this.setRank(tx, characterId, line, r.rank, toRank, "promotion", `${line}:${toRank}`, ctx.now);
        return ok({ line, from: r.rank, to: toRank });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  /**
   * Weekly ranking of the limited ranks 1–2 per line (GAME_SPEC 7.1), once per server week across every process:
   * the job key row is inserted in the same transaction as the rank changes.
   */
  async weeklyRanking(
    now: number,
  ): Promise<{ ran: boolean; changes: { characterId: string; line: RankLine; from: number; to: number }[] }> {
    const week = this.week(now);
    const key = `rank_top:${this.serverId}:${week}`;
    const floor = this.data.court.ranks.directPromotionUpTo;
    try {
      return await this.store.prisma.$transaction(async (tx) => {
        await tx.courtJobRun.create({ data: { key } });
        const out: { characterId: string; line: RankLine; from: number; to: number }[] = [];
        for (const line of ["military", "civil"] as const) {
          const field = line === "military" ? "rankMilitary" : "rankCivil";
          const rows = await tx.character.findMany({
            where: { serverId: this.serverId, [field]: { gte: 1, lte: floor } },
            include: { court: true },
            orderBy: { id: "asc" },
          });
          if (rows.length === 0) continue;
          await tx.$queryRaw`SELECT id FROM "Character" WHERE id = ANY(${rows.map((r) => r.id)}::uuid[]) ORDER BY id FOR UPDATE`;
          const cands = rows
            .filter((c) => courtRank(c.rankMilitary, c.rankCivil).line === line)
            .map((c) => ({
              characterId: c.id,
              rank: c[field],
              merit: line === "military" ? (c.court?.meritMilitary ?? 0) : (c.court?.meritCivil ?? 0),
              favor: c.favor,
              eligible: topRankEligible(this.data.court.ranks, {
                line,
                rank: c[field],
                level: c.level,
                favor: c.favor,
                merit: line === "military" ? (c.court?.meritMilitary ?? 0) : (c.court?.meritCivil ?? 0),
                bestExamGrade: (c.court?.bestExamGrade as ExamGrade | null) ?? null,
                status: c.court?.status ?? "loyal",
              }),
            }));
          for (const ch of weeklyRanking(this.data.court.ranks, cands)) {
            await this.setRank(tx, ch.characterId, line, ch.from, ch.to, "weekly_ranking", week, now);
            out.push({ ...ch, line });
          }
        }
        await tx.courtJobRun.update({ where: { key }, data: { result: { changes: out.length } } });
        if (out.length)
          await tx.auditLog.create({
            data: { action: "court_weekly_ranking", payload: { week, changes: out } },
          });
        return { ran: true, changes: out };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
        return { ran: false, changes: [] };
      throw err;
    }
  }

  // ───────────────────────────── favour rewards, audience (GAME_SPEC 7.1, 7.3) ─────────────────────────────

  async claimReward(
    characterId: string,
    rewardId: string,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ reward: FavorRewardDef }>> {
    const reward = this.cfg.rewards.find((r) => r.id === rewardId);
    if (!reward) return fail("unknown_reward");
    return this.store.tx(characterId, async (tx) => {
      await this.settle(tx, characterId, ctx.now);
      const { c, s } = await this.load(tx, characterId);
      if (s.status !== "loyal") return fail("court_status");
      if (c.favor < reward.favor) return fail("not_enough_favor");
      const season = this.season(ctx.now).id;
      const key = `${season}:${reward.id}`;
      const claimed = strings(s.rewardsClaimed);
      if (claimed.includes(key)) return fail("reward_claimed");
      const titles = strings(s.titles);
      const data: Prisma.CourtStateUpdateInput = { rewardsClaimed: [...claimed, key] };
      // TODO(phase 8): the "guard" reward (ตำแหน่งราชองครักษ์) is a title until palace duties and sieges exist.
      if (reward.title && !titles.includes(reward.title)) data.titles = [...titles, reward.title];
      if (reward.buff) data.seasonBuff = { seasonId: season, buff: reward.buff };
      await tx.courtState.update({ where: { characterId }, data });
      if (reward.silver) await this.store.addSilver(tx, characterId, reward.silver, "favor_reward", key);
      if (reward.itemId) await this.store.addItem(tx, characterId, reward.itemId, 1, "favor_reward", key);
      await tx.auditLog.create({
        data: { actorId: characterId, action: "court_reward", payload: { key, favor: c.favor } },
      });
      return ok({ reward });
    });
  }

  /** TODO(phase 8): the audience moves to the palace in the season capital; until then the court envoy hosts it. */
  audience(characterId: string, ctx: CourtCtx): Promise<StoreResult<{ line: LocalizedText; favor: number }>> {
    return this.store.tx(characterId, async (tx) => {
      await this.settle(tx, characterId, ctx.now);
      const { c, s } = await this.load(tx, characterId);
      const r = courtRank(c.rankMilitary, c.rankCivil);
      if (r.rank === 0 || r.rank > this.cfg.audience.maxRank) return fail("rank_too_low");
      if (s.status !== "loyal" || !s.favorSinceDay) return fail("court_status");
      const today = this.day(ctx.now);
      if (s.audienceDay === today) return fail("audience_done");
      await tx.courtState.update({ where: { characterId }, data: { audienceDay: today } });
      const f = await this.changeFavor(
        tx,
        characterId,
        this.activityFavor(this.cfg.audience.favor, "audience", ctx.now, ctx.school),
        "audience",
        today,
        ctx.now,
      );
      const lines = this.emperor(ctx.now).audienceLines;
      return ok({ line: lines[Math.floor(this.rng() * lines.length)]!, favor: f.applied });
    });
  }

  // ───────────────────────────── eunuch events (GAME_SPEC 7.4) ─────────────────────────────

  async eunuchRespond(
    characterId: string,
    choiceId: string,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ text: LocalizedText; favor: number; silver: number }>> {
    try {
      return await this.store.tx(characterId, async (tx) => {
        await this.settle(tx, characterId, ctx.now);
        await this.refreshDaily(tx, characterId, ctx);
        const { s } = await this.load(tx, characterId);
        const week = this.week(ctx.now);
        const ev = this.cfg.eunuchEvents.find((e) => e.id === s.eunuchEventId);
        if (!ev || s.eunuchWeek !== week) return fail("no_eunuch_event");
        if (s.eunuchChoice) return fail("eunuch_answered");
        if (s.status !== "loyal") return fail("court_status");
        const choice = ev.choices.find((x) => x.id === choiceId);
        if (!choice) return fail("unknown_choice");
        const ref = `${week}:${ev.id}:${choice.id}`;
        if (choice.costSilver > 0)
          await this.store.addSilver(tx, characterId, -choice.costSilver, "eunuch_event", ref);
        const out = pickWeighted(choice.outcomes, this.rng())!;
        const f =
          out.favor !== 0
            ? await this.changeFavor(
                tx,
                characterId,
                this.activityFavor(out.favor, "eunuch", ctx.now, ctx.school),
                "eunuch_event",
                ref,
                ctx.now,
              )
            : { applied: 0 };
        if (out.silver) await this.store.addSilver(tx, characterId, out.silver, "eunuch_event", ref);
        await tx.courtState.update({
          where: { characterId },
          data: { eunuchChoice: choice.id, eunuchOutcome: { text: out.text, favor: f.applied } },
        });
        return ok({ text: out.text, favor: f.applied, silver: (out.silver ?? 0) - choice.costSilver });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  // ───────────────────────────── exile and the rebel path (GAME_SPEC 7.3) ─────────────────────────────

  exileChoose(
    characterId: string,
    path: "redeem" | "rebel",
    ctx: CourtCtx,
  ): Promise<StoreResult<{ path: "redeem" | "rebel" }>> {
    return this.store.tx(characterId, async (tx) => {
      const { s } = await this.load(tx, characterId);
      if (s.status !== "exiled") return fail("not_exiled");
      if (s.exilePath) return fail("exile_path_chosen");
      if (path === "redeem") {
        await tx.courtState.update({
          where: { characterId },
          data: { exilePath: "redeem", redemptionKills: 0 },
        });
      } else {
        // TODO(phase 8): rebels join the rebel faction: siege damage bonus, bounty hunters, amnesty rules.
        await this.setStatus(tx, characterId, "rebel", "exiled", "chose_rebel", null, ctx.now);
      }
      return ok({ path });
    });
  }

  /** Report the finished redemption task: back to loyal, favour lifted to favorOnRedeem (ledgered). */
  redeemComplete(characterId: string, ctx: CourtCtx): Promise<StoreResult<{ favor: number }>> {
    return this.store.tx(characterId, async (tx) => {
      const { c, s } = await this.load(tx, characterId);
      if (s.status !== "exiled" || s.exilePath !== "redeem") return fail("not_redeeming");
      if (s.redemptionKills < this.cfg.exile.redemption.kills) return fail("redemption_incomplete");
      const today = this.day(ctx.now);
      await this.setStatus(tx, characterId, "loyal", "exiled", "redeemed", null, ctx.now);
      // A fresh start for the missed-edict streak.
      await tx.courtState.update({ where: { characterId }, data: { lastEdictDay: today } });
      const lift = Math.max(0, this.cfg.exile.redemption.favorOnRedeem - c.favor);
      const f = await this.changeFavor(tx, characterId, lift, "redemption", today, ctx.now);
      return ok({ favor: f.favor });
    });
  }

  // ───────────────────────────── rank line on joining a school (GAME_SPEC 4.3.2) ─────────────────────────────

  /**
   * Ledger the first rank given by joinSchool (called inside its transaction).
   * TODO(GAME_SPEC 13): switching lines later (cost, what happens to merit) is not specified; the line is fixed.
   */
  async joinedLine(tx: Tx, characterId: string, line: RankLine, rank: number, now: number) {
    await tx.courtState.upsert({ where: { characterId }, create: { characterId }, update: {} });
    await this.ledger(
      tx,
      characterId,
      line === "military" ? "rank_military" : "rank_civil",
      1,
      rank,
      "school_join",
      null,
      now,
    );
  }
}

class MissingItems extends Error {
  constructor() {
    super("not_enough_items");
  }
}
