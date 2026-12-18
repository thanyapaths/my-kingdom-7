import { Prisma } from "@mk7/db";
import { courtRank, memorialVerdict, type CourtMsg, type MemorialView } from "@mk7/shared";
import type { CourtCtx, CourtStore } from "./court.ts";
import { InsufficientFunds, type StoreResult } from "./store.ts";

/**
 * GAME_SPEC 7.4 ฎีกากล่าวโทษ — memorials impeaching another player.
 *
 * - Filing: rank 3 or better (either line), loyal, once per server week. The silver cost, the Impeachment row and
 *   the evidence (unused BattleTrophy rows against the target) are written in one transaction on the accuser's
 *   locked row, and (accuserId, periodKey) is unique, so concurrent spam — also across processes — is charged once.
 * - Voting: rank 2 or better, one vote per memorial, while open; not the accuser or the target.
 * - Resolution: after voteHours, by the scheduler. The memorial row is locked (`FOR UPDATE`) and moved from open to
 *   resolved in the transaction that applies the favour changes, so it resolves exactly once however many
 *   resolvers race.
 * TODO(phase 8): memorials against guilds (needs guilds); trophies come from PvP / sieges.
 */

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

type ImpeachmentWithNames = Prisma.ImpeachmentGetPayload<{
  include: { accuser: { select: { name: true } }; target: { select: { name: true } }; votes: true };
}>;

export class MemorialStore {
  constructor(private readonly court: CourtStore) {}

  private get cfg() {
    return this.court.cfg.memorial;
  }

  private get prisma() {
    return this.court.store.prisma;
  }

  async file(
    characterId: string,
    targetName: string,
    charge: string,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ id: string; evidence: number; targetId: string }>> {
    if (!this.cfg.charges.some((c) => c.id === charge)) return fail("unknown_charge");
    try {
      return await this.court.store.tx(characterId, async (tx) => {
        const { c, s } = await this.court.load(tx, characterId);
        const r = courtRank(c.rankMilitary, c.rankCivil);
        if (r.rank === 0 || r.rank > this.cfg.maxRank) return fail("rank_too_low");
        if (s.status !== "loyal" || !s.favorSinceDay) return fail("court_status");
        const target = await tx.character.findUnique({
          where: { serverId_name: { serverId: c.serverId, name: targetName } },
        });
        if (!target) return fail("unknown_target");
        if (target.id === characterId) return fail("memorial_self");
        const periodKey = this.court.week(ctx.now);
        const filed = await tx.impeachment.findUnique({
          where: { accuserId_periodKey: { accuserId: characterId, periodKey } },
        });
        if (filed) return fail("memorial_limit");
        const trophies = await tx.battleTrophy.findMany({
          where: { ownerId: characterId, victimId: target.id, usedIn: null },
          orderBy: { createdAt: "asc" },
          take: this.cfg.evidenceMax,
        });
        const m = await tx.impeachment.create({
          data: {
            serverId: c.serverId,
            accuserId: characterId,
            targetId: target.id,
            periodKey,
            charge,
            evidence: trophies.map((t) => t.id),
            costSilver: this.cfg.costSilver,
            resolveAt: new Date(ctx.now + this.cfg.voteHours * 3_600_000),
          },
        });
        await this.court.store.addSilver(tx, characterId, -this.cfg.costSilver, "memorial_filed", m.id);
        if (trophies.length)
          await tx.battleTrophy.updateMany({
            where: { id: { in: trophies.map((t) => t.id) } },
            data: { usedIn: m.id },
          });
        await tx.auditLog.create({
          data: {
            actorId: characterId,
            action: "court_memorial_filed",
            payload: { id: m.id, targetId: target.id, charge, evidence: trophies.length },
          },
        });
        return ok({ id: m.id, evidence: trophies.length, targetId: target.id });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      // The same accuser filed this week from another process at the same moment.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
        return fail("memorial_limit");
      throw err;
    }
  }

  async vote(
    characterId: string,
    memorialId: string,
    support: boolean,
    ctx: CourtCtx,
  ): Promise<StoreResult<{ id: string }>> {
    try {
      return await this.court.store.tx(characterId, async (tx) => {
        const { c, s } = await this.court.load(tx, characterId);
        const r = courtRank(c.rankMilitary, c.rankCivil);
        if (r.rank === 0 || r.rank > this.cfg.voterMaxRank) return fail("rank_too_low");
        if (s.status !== "loyal") return fail("court_status");
        const m = await tx.impeachment.findUnique({ where: { id: memorialId } });
        if (!m || m.serverId !== c.serverId) return fail("unknown_memorial");
        if (m.status !== "open" || m.resolveAt.getTime() <= ctx.now) return fail("memorial_closed");
        if (m.accuserId === characterId || m.targetId === characterId) return fail("memorial_party");
        await tx.impeachmentVote.create({ data: { impeachmentId: m.id, voterId: characterId, support } });
        return ok({ id: m.id });
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
        return fail("memorial_voted");
      throw err;
    }
  }

  /** Open memorials whose vote is over, oldest first (for the scheduler). */
  async due(now: number): Promise<string[]> {
    const rows = await this.prisma.impeachment.findMany({
      where: { serverId: this.court.serverId, status: "open", resolveAt: { lte: new Date(now) } },
      orderBy: { resolveAt: "asc" },
      select: { id: true },
      take: 200,
    });
    return rows.map((r) => r.id);
  }

  /**
   * Decide a memorial: evidence + accuser favour + support vs target favour + opposition + base defence. Success
   * costs the target favour and rewards the accuser a little; failure costs the accuser (the emperor's multipliers
   * apply, e.g. Wu Zetian dislikes false accusations). Resolves once: returns null when it was not open or not due.
   */
  async resolve(id: string, now: number) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Impeachment" WHERE id = ${id}::uuid AND status = 'open' AND "resolveAt" <= ${new Date(now)} FOR UPDATE`;
      if (locked.length === 0) return null;
      const m = await tx.impeachment.findUniqueOrThrow({ where: { id }, include: { votes: true } });
      const ids = [m.accuserId, m.targetId].sort();
      await tx.$queryRaw`SELECT id FROM "Character" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
      const accuser = await tx.character.findUniqueOrThrow({ where: { id: m.accuserId } });
      const target = await tx.character.findUniqueOrThrow({ where: { id: m.targetId } });
      const evidence = Array.isArray(m.evidence) ? m.evidence.length : 0;
      const support = m.votes.filter((v) => v.support).length;
      const oppose = m.votes.length - support;
      const v = memorialVerdict(this.court.cfg, {
        evidence,
        accuserFavor: accuser.favor,
        targetFavor: target.favor,
        support,
        oppose,
      });
      const ref = `memorial:${m.id}`;
      let targetDelta = 0;
      let accuserDelta = 0;
      if (v.success) {
        const t = await this.court.changeFavor(
          tx,
          m.targetId,
          this.court.activityFavor(this.cfg.success.targetFavor, "impeached", now, null),
          "impeached",
          ref,
          now,
        );
        targetDelta = t.applied;
        const accState = await tx.courtState.findUnique({ where: { characterId: m.accuserId } });
        if (accState?.status === "loyal") {
          const a = await this.court.changeFavor(
            tx,
            m.accuserId,
            this.court.activityFavor(this.cfg.success.accuserFavor, "impeachment_success", now, null),
            "impeachment_success",
            ref,
            now,
          );
          accuserDelta = a.applied;
        }
      } else {
        const a = await this.court.changeFavor(
          tx,
          m.accuserId,
          this.court.activityFavor(this.cfg.failure.accuserFavor, "failed_impeachment", now, null),
          "failed_impeachment",
          ref,
          now,
        );
        accuserDelta = a.applied;
      }
      const result = { ...v, evidence, support, oppose, targetDelta, accuserDelta };
      await tx.impeachment.update({
        where: { id },
        data: { status: "resolved", resolvedAt: new Date(now), result },
      });
      await tx.auditLog.create({ data: { action: "court_memorial_resolved", payload: { id, ...result } } });
      return {
        id,
        accuserId: m.accuserId,
        targetId: m.targetId,
        success: v.success,
        targetDelta,
        accuserDelta,
      };
    });
  }

  /**
   * Phase 8 hook: a win over another player in battle leaves a trophy usable as evidence (GAME_SPEC 7.4).
   * TODO(phase 8): call from PvP / siege kills.
   */
  async recordBattleVictory(winnerId: string, loserId: string) {
    if (winnerId === loserId) return null;
    return this.prisma.battleTrophy.create({ data: { ownerId: winnerId, victimId: loserId } });
  }

  private view(m: ImpeachmentWithNames, me: string): MemorialView {
    const support = m.votes.filter((v) => v.support).length;
    const mine = m.votes.find((v) => v.voterId === me);
    const result = m.result as { success?: boolean } | null;
    return {
      id: m.id,
      accuserName: m.accuser.name,
      targetName: m.target.name,
      charge: m.charge,
      evidence: Array.isArray(m.evidence) ? m.evidence.length : 0,
      status: m.status,
      resolveAt: m.resolveAt.getTime(),
      support,
      oppose: m.votes.length - support,
      myVote: mine ? mine.support : null,
      success: m.status === "resolved" ? result?.success === true : null,
    };
  }

  /** Fill the memorial and trophy parts of a "court" message. */
  async decorate(characterId: string, msg: CourtMsg, now: number): Promise<CourtMsg> {
    const include = {
      accuser: { select: { name: true } },
      target: { select: { name: true } },
      votes: true,
    } as const;
    const recent = new Date(now - 14 * 86_400_000);
    const mine = await this.prisma.impeachment.findMany({
      where: { accuserId: characterId, createdAt: { gte: recent } },
      include,
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const against = await this.prisma.impeachment.findMany({
      where: { targetId: characterId, createdAt: { gte: recent } },
      include,
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const votable =
      msg.rank >= 1 && msg.rank <= this.cfg.voterMaxRank
        ? await this.prisma.impeachment.findMany({
            where: {
              serverId: this.court.serverId,
              status: "open",
              resolveAt: { gt: new Date(now) },
              accuserId: { not: characterId },
              targetId: { not: characterId },
            },
            include,
            orderBy: { resolveAt: "asc" },
            take: 20,
          })
        : [];
    const trophies = await this.prisma.battleTrophy.groupBy({
      by: ["victimId"],
      where: { ownerId: characterId, usedIn: null },
      _count: { _all: true },
    });
    const names = trophies.length
      ? await this.prisma.character.findMany({
          where: { id: { in: trophies.map((t) => t.victimId) } },
          select: { id: true, name: true },
        })
      : [];
    return {
      ...msg,
      memorials: {
        filedThisWeek: mine.some((m) => m.periodKey === msg.week),
        mine: mine.map((m) => this.view(m, characterId)),
        againstMe: against.map((m) => this.view(m, characterId)),
        votable: votable.map((m) => this.view(m, characterId)),
      },
      trophies: trophies.map((t) => ({
        targetName: names.find((n) => n.id === t.victimId)?.name ?? "?",
        count: t._count._all,
      })),
    };
  }
}
