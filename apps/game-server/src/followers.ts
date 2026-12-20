import { randomUUID } from "node:crypto";
import type { Prisma } from "@mk7/db";
import {
  applyExp,
  bannerPool,
  dailyWage,
  expToNext,
  generalCombatStats,
  lineChangeCheck,
  mercCombatStats,
  mercenaryName,
  mercPrimaryStats,
  mergeCheck,
  mergeOutcome,
  MercStatSet,
  planAutoMerge,
  promotionCheck,
  pull,
  rankMeets,
  rollApplicant,
  serverDay,
  wageDay,
  zeroStats,
  type Applicant,
  type ApplicantView,
  type GachaBanner,
  type GameData,
  type GeneralView,
  type MercenaryView,
  type MercStatRecord,
  type PityState,
  type PityTier,
  type Rarity,
  type Rng,
} from "@mk7/shared";
import { InsufficientFunds, type GameStore, type StoreResult, type Tx } from "./store.ts";

/**
 * GAME_SPEC 5 — everything about followers that touches the database: recruiting, wages and morale, promotions,
 * line changes, injuries, deployment, the barracks, summoning (gacha with pity), the summon-point shop and merging.
 * Every call is one transaction holding the character row lock (GameStore.tx: `SELECT … FOR UPDATE` plus a
 * per-character queue), and every silver / jade / item / summon-point change writes a ledger row (GAME_SPEC 0.3).
 * Concurrent requests therefore run one after another and re-read state, so a spammed promote spends one token.
 */

export type MercRow = Prisma.MercenaryGetPayload<object>;
export type GeneralRow = Prisma.GeneralGetPayload<object>;
export type FollowerKindArg = "mercenary" | "general";

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const DAY = 86_400_000;

export function parseMercStats(raw: unknown): MercStatRecord {
  const r = raw as Partial<MercStatRecord> | null;
  const spread = MercStatSet.safeParse(r?.spread);
  const growth = MercStatSet.safeParse(r?.growth);
  return {
    spread: spread.success ? spread.data : zeroStats(),
    growth: growth.success ? growth.data : zeroStats(),
  };
}

export function parseTraits(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function parseApplicant(raw: unknown): Applicant | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Applicant;
  if (typeof a.seed !== "number" || ![1, 2, 3].includes(a.quality)) return null;
  const spread = MercStatSet.safeParse(a.spread);
  return {
    seed: a.seed,
    quality: a.quality,
    traits: parseTraits(a.traits),
    originRegionId: String(a.originRegionId),
    spread: spread.success ? spread.data : zeroStats(),
    hireCost: Number(a.hireCost) || 0,
    dailyWage: Number(a.dailyWage) || 0,
  };
}

export interface Roster {
  mercenaries: MercRow[];
  generals: GeneralRow[];
  barracksCapacity: number;
  generalCapacity: number;
  autoMerge: boolean;
  summonPoints: number;
  jade: number;
  boundJade: number;
  pity: Record<string, PityState>;
}

export interface WageReport {
  paid: number;
  unpaidMercs: number;
  deserted: { id: string; seed: number }[];
}

export interface SummonOutcome {
  results: {
    generalId: string;
    rarity: Rarity;
    forced: PityTier | null;
    isNew: boolean;
    soulItemId?: string;
    rowId: string;
  }[];
  pointsGained: number;
  paidWith: "jade" | "bound_jade" | "ticket";
  autoMerged: AutoMerged[];
}

/** One general kept by รวมดาวอัตโนมัติ: its row, its def and its stars afterwards. */
export interface AutoMerged {
  rowId: string;
  generalId: string;
  stars: number;
}

export class FollowerStore {
  constructor(
    readonly store: GameStore,
    private readonly data: GameData,
  ) {}

  private get f() {
    return this.data.followers;
  }

  // ───────────────────────────── helpers ─────────────────────────────

  private async account(tx: Tx, characterId: string) {
    return tx.followerAccount.upsert({
      where: { characterId },
      create: {
        characterId,
        barracksCapacity: this.f.config.barracks.start,
        generalCapacity: this.f.config.generalRoster.start,
      },
      update: {},
    });
  }

  /** Mercenaries in the barracks (generals have their own roster, see generalsHeld). */
  private async owned(tx: Tx, characterId: string): Promise<number> {
    return tx.mercenary.count({ where: { characterId } });
  }

  /**
   * รวมดาวอัตโนมัติ: merge fresh duplicate copies of `generalDefIds` (planAutoMerge). Returns the generals kept, each
   * once with its final stars.
   */
  private async autoMergeIn(
    tx: Tx,
    characterId: string,
    generalDefIds: Iterable<string>,
  ): Promise<AutoMerged[]> {
    const ids = [...new Set(generalDefIds)];
    if (ids.length === 0) return [];
    const rows = await tx.general.findMany({
      where: { characterId, generalDefId: { in: ids } },
      orderBy: { createdAt: "asc" },
    });
    const steps = planAutoMerge(
      rows.map((g) => ({ ...g, active: g.activeSlot !== null })),
      ids,
      this.f.stars,
    );
    if (steps.length === 0) return [];
    // Replay the steps in memory, then write the end state in a few batched queries.
    const kept = new Map<string, AutoMerged>();
    const eaten = new Set<string>();
    const defOf = new Map(rows.map((g) => [g.id, g.generalDefId]));
    for (const s of steps) {
      eaten.add(s.materialId);
      kept.delete(s.materialId);
      kept.set(s.targetId, { rowId: s.targetId, generalId: defOf.get(s.targetId)!, stars: s.stars });
    }
    // TODO(phase 5 equipment): return the materials' gear to the bag once generals can wear gear.
    await tx.general.deleteMany({ where: { characterId, id: { in: [...eaten] } } });
    const byStars = new Map<number, string[]>();
    for (const k of kept.values()) byStars.set(k.stars, [...(byStars.get(k.stars) ?? []), k.rowId]);
    for (const [stars, ids] of byStars)
      await tx.general.updateMany({ where: { characterId, id: { in: ids } }, data: { stars } });
    return [...kept.values()];
  }

  /** Turn รวมดาวอัตโนมัติ on or off; turning it on merges the duplicates already held. */
  setAutoMerge(characterId: string, enabled: boolean): Promise<StoreResult<AutoMerged[]>> {
    return this.store.tx(characterId, async (tx) => {
      await this.account(tx, characterId);
      await tx.followerAccount.update({ where: { characterId }, data: { autoMergeGenerals: enabled } });
      if (!enabled) return ok([]);
      const defs = await tx.general.findMany({ where: { characterId }, select: { generalDefId: true } });
      return ok(
        await this.autoMergeIn(
          tx,
          characterId,
          defs.map((d) => d.generalDefId),
        ),
      );
    });
  }

  /** Generals held against the ช่องขุนพล roster. */
  private async generalsHeld(tx: Tx, characterId: string): Promise<number> {
    return tx.general.count({ where: { characterId } });
  }

  private async bagCount(tx: Tx, characterId: string, itemDefId: string): Promise<number> {
    const rows = await tx.itemInstance.findMany({
      where: { ownerId: characterId, location: "bag", itemDefId },
      select: { qty: true },
    });
    return rows.reduce((s, r) => s + r.qty, 0);
  }

  private async silver(tx: Tx, characterId: string): Promise<number> {
    const w = await tx.wallet.findUnique({ where: { characterId } });
    return Number(w?.silver ?? 0n);
  }

  /** Spend jade or bound jade with a ledger row; refuses (throws InsufficientFunds) below zero. */
  private async addJade(
    tx: Tx,
    characterId: string,
    currency: "jade" | "bound_jade",
    delta: number,
    reason: string,
    refId: string,
  ) {
    const d = BigInt(Math.trunc(delta));
    const w = await tx.wallet.upsert({
      where: { characterId },
      create: { characterId, ...(currency === "jade" ? { jade: d } : { boundJade: d }) },
      update: currency === "jade" ? { jade: { increment: d } } : { boundJade: { increment: d } },
    });
    const after = currency === "jade" ? w.jade : w.boundJade;
    if (after < 0n) throw new InsufficientFunds();
    await tx.currencyLedger.create({
      data: { characterId, currency, delta: d, balanceAfter: after, reason, refId },
    });
  }

  private async addPoints(tx: Tx, characterId: string, delta: number, reason: string, refId: string) {
    const acc = await tx.followerAccount.update({
      where: { characterId },
      data: { summonPoints: { increment: delta } },
    });
    if (acc.summonPoints < 0) throw new InsufficientFunds();
    if (delta !== 0)
      await tx.currencyLedger.create({
        data: {
          characterId,
          currency: "summon_points",
          delta: BigInt(delta),
          balanceAfter: BigInt(acc.summonPoints),
          reason,
          refId,
        },
      });
  }

  /** Run a transaction, turning InsufficientFunds into a clean refusal. */
  private async money<T>(
    characterId: string,
    code: string,
    fn: (tx: Tx) => Promise<StoreResult<T>>,
  ): Promise<StoreResult<T>> {
    try {
      return await this.store.tx(characterId, fn);
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail(code);
      throw err;
    }
  }

  // ───────────────────────────── roster ─────────────────────────────

  roster(characterId: string): Promise<Roster> {
    return this.store.tx(characterId, async (tx) => {
      const acc = await this.account(tx, characterId);
      const mercenaries = await tx.mercenary.findMany({
        where: { characterId },
        orderBy: { hiredAt: "asc" },
      });
      const generals = await tx.general.findMany({ where: { characterId }, orderBy: { createdAt: "asc" } });
      const pityRows = await tx.gachaPity.findMany({ where: { characterId } });
      const w = await tx.wallet.findUnique({ where: { characterId } });
      return {
        jade: Number(w?.jade ?? 0n),
        boundJade: Number(w?.boundJade ?? 0n),
        mercenaries,
        generals,
        barracksCapacity: acc.barracksCapacity,
        generalCapacity: acc.generalCapacity,
        autoMerge: acc.autoMergeGenerals,
        summonPoints: acc.summonPoints,
        pity: Object.fromEntries(
          pityRows.map((p) => [
            p.bannerId,
            {
              sinceSR: p.pullsSinceSR,
              sinceSSR: p.pullsSinceSSR,
              sinceUR: p.pullsSinceUR,
              sinceUSR: p.pullsSinceUSR,
            },
          ]),
        ),
      };
    });
  }

  mercView(m: MercRow, now: number): MercenaryView {
    const f = this.f;
    const stats = parseMercStats(m.stats);
    const traits = parseTraits(m.traits);
    const combat = mercCombatStats(
      {
        classId: m.classId,
        level: m.level,
        quality: m.quality,
        traits,
        originRegionId: m.originRegionId,
        morale: m.morale,
        stats,
      },
      f,
      this.data.stats,
    );
    const cap = f.merc.tiers.find((t) => t.tier === m.tier)?.maxLevel ?? f.merc.maxLevel;
    return {
      id: m.id,
      seed: m.appearanceSeed,
      classId: m.classId,
      tier: m.tier,
      level: m.level,
      exp: m.exp,
      expToNext: m.level >= cap ? 0 : expToNext(m.level, f.merc.expCurve),
      quality: m.quality,
      traits,
      originRegionId: m.originRegionId,
      morale: m.morale,
      unpaidDays: m.unpaidDays,
      dailyWage: dailyWage(
        f.recruit,
        m.quality,
        traits.flatMap((id) => f.traits.find((t) => t.id === id) ?? []),
      ),
      primary: mercPrimaryStats(f.classById, m.classId, stats),
      combat: { maxHp: combat.maxHp, atk: combat.atk, def: combat.def },
      tonic: m.tonic,
      injuredUntil: m.injuredUntil && m.injuredUntil.getTime() > now ? m.injuredUntil.getTime() : null,
      deployed: m.activeSlot !== null,
    };
  }

  generalView(g: GeneralRow, rankMilitary: number, now: number): GeneralView {
    const def = this.f.generalById.get(g.generalDefId)!;
    const rankMet = rankMeets(rankMilitary, def.requiredRank);
    const eff = rankMet ? 1 : this.f.stars.loyalty.underRankEffectiveness;
    const c = generalCombatStats(def, g.level, g.stars, this.f.stars, eff);
    return {
      id: g.id,
      generalDefId: g.generalDefId,
      level: g.level,
      exp: g.exp,
      expToNext: g.level >= this.f.stars.maxLevel ? 0 : expToNext(g.level, this.f.stars.expCurve),
      stars: g.stars,
      loyalty: g.loyalty,
      rankMet,
      combat: { maxHp: c.maxHp, atk: c.atk, def: c.def },
      injuredUntil: g.injuredUntil && g.injuredUntil.getTime() > now ? g.injuredUntil.getTime() : null,
      deployed: g.activeSlot !== null,
    };
  }

  // ───────────────────────────── wages (GAME_SPEC 5.2.1) ─────────────────────────────

  /**
   * Daily wages, automatically taken from silver for every server day since the last settlement (at most
   * maxWageDaysPerSettle days). A day that cannot be paid lowers morale; three unpaid days in a row and the
   * mercenary deserts. The first call only starts the clock.
   */
  settleWages(characterId: string, now: number): Promise<WageReport> {
    const cfg = this.f.recruit;
    return this.store.tx(characterId, async (tx) => {
      const report: WageReport = { paid: 0, unpaidMercs: 0, deserted: [] };
      const acc = await this.account(tx, characterId);
      const today = serverDay(now, cfg.timezone);
      if (acc.lastWageDay === today) return report;
      await tx.followerAccount.update({ where: { characterId }, data: { lastWageDay: today } });
      if (!acc.lastWageDay) return report;
      const days = Math.min(
        cfg.maxWageDaysPerSettle,
        Math.max(
          0,
          Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${acc.lastWageDay}T00:00:00Z`)) / DAY),
        ),
      );
      if (days === 0) return report;
      const mercs = await tx.mercenary.findMany({ where: { characterId }, orderBy: { hiredAt: "asc" } });
      let silver = await this.silver(tx, characterId);
      for (const m of mercs) {
        const traits = parseTraits(m.traits).flatMap((id) => this.f.traits.find((t) => t.id === id) ?? []);
        const wage = dailyWage(cfg, m.quality, traits);
        let state = { morale: m.morale, unpaidDays: m.unpaidDays };
        let deserted = false;
        let anyUnpaid = false;
        for (let d = 0; d < days && !deserted; d++) {
          const paid = silver >= wage;
          if (paid && wage > 0) {
            await this.store.addSilver(tx, characterId, -wage, "mercenary_wage", `${m.id}:${today}:${d}`);
            silver -= wage;
            report.paid += wage;
          }
          const r = wageDay(state, paid, cfg.morale);
          state = { morale: r.morale, unpaidDays: r.unpaidDays };
          deserted = r.deserted;
          anyUnpaid ||= !paid;
        }
        if (anyUnpaid) report.unpaidMercs++;
        if (deserted) {
          // หนีทัพ. TODO(phase 5 equipment): return the mercenary's gear to the player once mercenaries can wear any.
          await tx.mercenary.delete({ where: { id: m.id } });
          report.deserted.push({ id: m.id, seed: m.appearanceSeed });
        } else await tx.mercenary.update({ where: { id: m.id }, data: state });
      }
      return report;
    });
  }

  // ───────────────────────────── recruiting (GAME_SPEC 5.2.1) ─────────────────────────────

  applicantView(slot: number, a: Applicant): ApplicantView {
    return {
      slot,
      seed: a.seed,
      quality: a.quality,
      traits: a.traits,
      originRegionId: a.originRegionId,
      hireCost: a.hireCost,
      dailyWage: a.dailyWage,
      primary: mercPrimaryStats(this.f.classById, "recruit", { spread: a.spread, growth: zeroStats() }),
    };
  }

  private async rollPool(
    tx: Tx,
    characterId: string,
    campId: string,
    regionId: string,
    now: number,
    rng: Rng,
  ) {
    const cfg = this.f.recruit;
    const expiresAt = new Date(now + cfg.refreshHours * 3_600_000);
    await tx.recruitPool.deleteMany({ where: { characterId, campId } });
    const out: (Applicant | null)[] = [];
    for (let slot = 0; slot < cfg.applicantsPerCamp; slot++) {
      const a = rollApplicant(cfg, this.f.traits, regionId, rng);
      out.push(a);
      await tx.recruitPool.create({ data: { characterId, campId, slot, candidate: { ...a }, expiresAt } });
    }
    return { applicants: out, expiresAt: expiresAt.getTime() };
  }

  /** The camp's applicants, rolled again every refreshHours (server clock). */
  recruitPool(characterId: string, campId: string, regionId: string, now: number, rng: Rng) {
    return this.store.tx(characterId, async (tx) => {
      const rows = await tx.recruitPool.findMany({
        where: { characterId, campId },
        orderBy: { slot: "asc" },
      });
      if (rows.length === 0 || rows[0]!.expiresAt.getTime() <= now)
        return this.rollPool(tx, characterId, campId, regionId, now, rng);
      return {
        applicants: rows.map((r) => parseApplicant(r.candidate)),
        expiresAt: rows[0]!.expiresAt.getTime(),
      };
    });
  }

  /** Re-roll the camp now, for silver or an "urgent recruitment notice" item (Item Mall, phase 7). */
  refreshPool(
    characterId: string,
    campId: string,
    regionId: string,
    now: number,
    rng: Rng,
    useNotice: boolean,
  ): Promise<StoreResult<{ applicants: (Applicant | null)[]; expiresAt: number }>> {
    const cfg = this.f.recruit;
    return this.money(characterId, "not_enough_silver", async (tx) => {
      const ref = `${campId}:${now}`;
      if (useNotice) {
        if (!(await this.store.consumeByDef(tx, characterId, cfg.refreshItemId, 1, "recruit_refresh", ref)))
          return fail("no_recruit_notice");
      } else await this.store.addSilver(tx, characterId, -cfg.refreshCostSilver, "recruit_refresh", ref);
      return ok(await this.rollPool(tx, characterId, campId, regionId, now, rng));
    });
  }

  /** Hire one applicant: silver (ledgered), a free barracks place, and the applicant leaves the camp. */
  hire(characterId: string, campId: string, slot: number, now: number): Promise<StoreResult<MercRow>> {
    return this.money(characterId, "not_enough_silver", async (tx) => {
      const row = await tx.recruitPool.findUnique({
        where: { characterId_campId_slot: { characterId, campId, slot } },
      });
      const a = row && row.expiresAt.getTime() > now ? parseApplicant(row.candidate) : null;
      if (!a) return fail("no_applicant");
      const acc = await this.account(tx, characterId);
      if ((await this.owned(tx, characterId)) >= acc.barracksCapacity) return fail("barracks_full");
      const merc = await tx.mercenary.create({
        data: {
          characterId,
          name: mercenaryName(a.seed, this.f.recruit.names, "en"),
          appearanceSeed: a.seed,
          classId: "recruit",
          tier: 1,
          quality: a.quality,
          traits: a.traits,
          originRegionId: a.originRegionId,
          morale: this.f.recruit.morale.start,
          stats: { spread: a.spread, growth: zeroStats() },
        },
      });
      await this.store.addSilver(tx, characterId, -a.hireCost, "mercenary_hire", merc.id);
      // The applicant leaves the camp: the slot stays (with its expiry) but holds no candidate.
      await tx.$executeRaw`UPDATE "RecruitPool" SET candidate = NULL WHERE "characterId" = ${characterId}::uuid AND "campId" = ${campId} AND slot = ${slot}`;
      return ok(merc);
    });
  }

  /**
   * ปลดขุนพล: release a general for good (not while deployed). Nothing is refunded; SSR/UR generals and generals with
   * levels or stars need `confirm` (the client's second confirmation step).
   */
  releaseGeneral(characterId: string, generalId: string, confirm: boolean): Promise<StoreResult> {
    return this.store.tx(characterId, async (tx) => {
      const g = await tx.general.findUnique({ where: { id: generalId } });
      if (!g || g.characterId !== characterId) return fail("unknown_follower");
      if (g.activeSlot !== null) return fail("recall_first");
      const rarity = this.f.generalById.get(g.generalDefId)?.rarity ?? "R";
      const valuable =
        rarity === "SSR" || rarity === "UR" || rarity === "USR" || g.level > 1 || g.exp > 0 || g.stars > 1;
      if (valuable && !confirm) return fail("release_needs_confirm");
      // TODO(phase 5 equipment): return worn gear to the bag once generals can wear gear.
      await tx.general.delete({ where: { id: g.id } });
      const owner = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { accountId: true },
      });
      await tx.auditLog.create({
        data: {
          actorId: owner.accountId,
          action: "general.release",
          payload: {
            characterId,
            generalId: g.id,
            generalDefId: g.generalDefId,
            level: g.level,
            stars: g.stars,
          },
        },
      });
      return ok(undefined);
    });
  }

  /** Release a mercenary for good (not while deployed). */
  dismiss(characterId: string, mercenaryId: string): Promise<StoreResult> {
    return this.store.tx(characterId, async (tx) => {
      const m = await tx.mercenary.findUnique({ where: { id: mercenaryId } });
      if (!m || m.characterId !== characterId) return fail("unknown_follower");
      if (m.activeSlot !== null) return fail("recall_first");
      // TODO(phase 5 equipment): "คืนอุปกรณ์ที่ใส่ให้ผู้เล่น" once mercenaries can wear gear.
      await tx.mercenary.delete({ where: { id: m.id } });
      return ok(undefined);
    });
  }

  // ───────────────────────────── promotion (GAME_SPEC 5.2.3) ─────────────────────────────

  /**
   * Promote at a drill master: level at the tier cap, the token (+ line material from tier 3), the silver fee.
   * Everything is re-read inside the locked transaction, so a second concurrent request sees the new tier and is
   * refused: the token is spent exactly once.
   */
  promote(characterId: string, mercenaryId: string, classId: string): Promise<StoreResult<MercRow>> {
    return this.money(characterId, "not_enough_silver", async (tx) => {
      const m = await tx.mercenary.findUnique({ where: { id: mercenaryId } });
      if (!m || m.characterId !== characterId) return fail("unknown_follower");
      const counts = new Map<string, number>();
      const tier = this.f.merc.tiers.find((t) => t.tier === m.tier);
      for (const id of [tier?.promotion?.tokenItemId, ...Object.values(this.f.merc.lineMaterials)])
        if (id) counts.set(id, await this.bagCount(tx, characterId, id));
      const check = promotionCheck(
        m,
        classId,
        this.f,
        (id) => counts.get(id) ?? 0,
        await this.silver(tx, characterId),
      );
      if (!check.ok) return fail(check.code);
      const c = check.cost;
      const ref = `${m.id}:tier${m.tier + 1}`;
      await this.store.consumeByDef(tx, characterId, c.tokenItemId, c.tokenQty, "mercenary_promote", ref);
      if (c.materialItemId)
        await this.store.consumeByDef(
          tx,
          characterId,
          c.materialItemId,
          c.materialQty,
          "mercenary_promote",
          ref,
        );
      if (c.feeSilver > 0)
        await this.store.addSilver(tx, characterId, -c.feeSilver, "mercenary_promote", ref);
      return ok(
        await tx.mercenary.update({
          where: { id: m.id },
          data: { classId: check.target.id, tier: m.tier + 1 },
        }),
      );
    });
  }

  /** ตำราเปลี่ยนสาย: another class of the same tier; growth rolls are kept (GAME_SPEC 5.2.3). */
  changeLine(characterId: string, mercenaryId: string, classId: string): Promise<StoreResult<MercRow>> {
    return this.money(characterId, "not_enough_silver", async (tx) => {
      const m = await tx.mercenary.findUnique({ where: { id: mercenaryId } });
      if (!m || m.characterId !== characterId) return fail("unknown_follower");
      const code = lineChangeCheck(m, classId, this.f.classById);
      if (code) return fail(code);
      const ref = `${m.id}:${classId}`;
      if (
        !(await this.store.consumeByDef(tx, characterId, this.f.merc.lineChangeItemId, 1, "line_change", ref))
      )
        return fail("no_line_change_manual");
      if (this.f.merc.lineChangeFeeSilver > 0)
        await this.store.addSilver(tx, characterId, -this.f.merc.lineChangeFeeSilver, "line_change", ref);
      return ok(await tx.mercenary.update({ where: { id: m.id }, data: { classId } }));
    });
  }

  /** ยาบำรุงกำลัง: the next level-up's growth roll gets +15% on every stat. */
  useTonic(characterId: string, mercenaryId: string): Promise<StoreResult> {
    return this.store.tx(characterId, async (tx) => {
      const m = await tx.mercenary.findUnique({ where: { id: mercenaryId } });
      if (!m || m.characterId !== characterId) return fail("unknown_follower");
      if (m.tonic) return fail("tonic_active");
      const item = this.f.merc.growth.tonicItemId;
      if (!(await this.store.consumeByDef(tx, characterId, item, 1, "growth_tonic", m.id)))
        return fail("not_enough");
      await tx.mercenary.update({ where: { id: m.id }, data: { tonic: true } });
      return ok(undefined);
    });
  }

  // ───────────────────────────── injury, deployment, barracks ─────────────────────────────

  injure(characterId: string, kind: FollowerKindArg, id: string, until: Date): Promise<void> {
    return this.store.run(characterId, async () => {
      if (kind === "mercenary")
        await this.store.prisma.mercenary.updateMany({
          where: { id, characterId },
          data: { injuredUntil: until },
        });
      else
        await this.store.prisma.general.updateMany({
          where: { id, characterId },
          data: { injuredUntil: until },
        });
    });
  }

  /** ยาสมานแผล: back from the injury rest at once. */
  heal(characterId: string, kind: FollowerKindArg, id: string, now: number): Promise<StoreResult> {
    return this.store.tx(characterId, async (tx) => {
      const row =
        kind === "mercenary"
          ? await tx.mercenary.findUnique({ where: { id } })
          : await tx.general.findUnique({ where: { id } });
      if (!row || row.characterId !== characterId) return fail("unknown_follower");
      if (!row.injuredUntil || row.injuredUntil.getTime() <= now) return fail("not_injured");
      const item = this.f.config.injury.healItemId;
      if (!(await this.store.consumeByDef(tx, characterId, item, 1, "follower_heal", id)))
        return fail("no_wound_salve");
      if (kind === "mercenary") await tx.mercenary.update({ where: { id }, data: { injuredUntil: null } });
      else await tx.general.update({ where: { id }, data: { injuredUntil: null } });
      return ok(undefined);
    });
  }

  /**
   * Deploy (ออกรบ) or recall a follower. Deploying checks the slot limits for the owner's rank (GAME_SPEC 5.1):
   * `slots` total and at most `maxGenerals` generals; injured followers rest first.
   */
  setDeployed(
    characterId: string,
    kind: FollowerKindArg,
    id: string,
    deploy: boolean,
    limits: { slots: number; maxGenerals: number },
    now: number,
  ): Promise<StoreResult<number | null>> {
    return this.store.tx(characterId, async (tx) => {
      const row =
        kind === "mercenary"
          ? await tx.mercenary.findUnique({ where: { id } })
          : await tx.general.findUnique({ where: { id } });
      if (!row || row.characterId !== characterId) return fail("unknown_follower");
      if (!deploy) {
        if (kind === "mercenary") await tx.mercenary.update({ where: { id }, data: { activeSlot: null } });
        else await tx.general.update({ where: { id }, data: { activeSlot: null } });
        return ok(null);
      }
      if (row.activeSlot !== null) return ok(row.activeSlot);
      if (row.injuredUntil && row.injuredUntil.getTime() > now) return fail("follower_injured");
      const mercs = await tx.mercenary.findMany({
        where: { characterId, activeSlot: { not: null } },
        select: { activeSlot: true },
      });
      const gens = await tx.general.findMany({
        where: { characterId, activeSlot: { not: null } },
        select: { activeSlot: true, generalDefId: true },
      });
      if (mercs.length + gens.length >= limits.slots) return fail("follower_slots_full");
      if (kind === "general") {
        if (gens.length >= limits.maxGenerals) return fail("general_slots_full");
        const g = row as GeneralRow;
        if (gens.some((x) => x.generalDefId === g.generalDefId)) return fail("general_already_deployed");
      }
      const used = new Set([...mercs, ...gens].map((x) => x.activeSlot));
      let slot = 0;
      while (used.has(slot)) slot++;
      if (kind === "mercenary") await tx.mercenary.update({ where: { id }, data: { activeSlot: slot } });
      else await tx.general.update({ where: { id }, data: { activeSlot: slot } });
      return ok(slot);
    });
  }

  /** Expand the barracks by one step for silver (GAME_SPEC 5.1: 10 → 40). */
  expandBarracks(characterId: string): Promise<StoreResult<number>> {
    const b = this.f.config.barracks;
    return this.money(characterId, "not_enough_silver", async (tx) => {
      const acc = await this.account(tx, characterId);
      if (acc.barracksCapacity >= b.max) return fail("barracks_max");
      const step = Math.floor((acc.barracksCapacity - b.start) / b.step);
      const cost = b.expandCostSilver[Math.min(step, b.expandCostSilver.length - 1)]!;
      const next = Math.min(b.max, acc.barracksCapacity + b.step);
      await this.store.addSilver(tx, characterId, -cost, "barracks_expand", `cap:${next}`);
      await tx.followerAccount.update({ where: { characterId }, data: { barracksCapacity: next } });
      return ok(next);
    });
  }

  nextExpandCost(capacity: number): number | null {
    const b = this.f.config.barracks;
    if (capacity >= b.max) return null;
    const step = Math.floor((capacity - b.start) / b.step);
    return b.expandCostSilver[Math.min(step, b.expandCostSilver.length - 1)] ?? null;
  }

  /** Persist EXP / level / growth / loyalty / tonic changes made in memory by the follower simulation. */
  saveProgress(
    characterId: string,
    updates: {
      mercenaries: { id: string; level: number; exp: number; stats?: MercStatRecord; tonic?: boolean }[];
      generals: { id: string; level: number; exp: number; loyalty: number }[];
    },
  ): Promise<void> {
    if (updates.mercenaries.length === 0 && updates.generals.length === 0) return Promise.resolve();
    return this.store.tx(characterId, async (tx) => {
      for (const m of updates.mercenaries)
        await tx.mercenary.updateMany({
          where: { id: m.id, characterId },
          data: {
            level: m.level,
            exp: Math.floor(m.exp),
            ...(m.stats ? { stats: { spread: m.stats.spread, growth: m.stats.growth } } : {}),
            ...(m.tonic !== undefined ? { tonic: m.tonic } : {}),
          },
        });
      for (const g of updates.generals)
        await tx.general.updateMany({
          where: { id: g.id, characterId },
          data: { level: g.level, exp: Math.floor(g.exp), loyalty: Math.round(g.loyalty) },
        });
    });
  }

  // ───────────────────────────── summoning (GAME_SPEC 5.3.2) ─────────────────────────────

  bannerOpen(b: GachaBanner, now: number): boolean {
    return (!b.startAt || Date.parse(b.startAt) <= now) && (!b.endAt || now < Date.parse(b.endAt));
  }

  /**
   * Summon 1 or 10 generals. Payment (jade / bound jade with ledger rows, or summon tickets), the pity counters, the
   * new General rows, pity souls, summon points and the GachaLog all change in one transaction. The barracks must
   * have room for every result, so nothing pulled is ever lost.
   * Phase 7: jade comes from top-ups (api-server webhook → Wallet); summons spend the same per-character Wallet.
   */
  summon(
    characterId: string,
    bannerId: string,
    count: 1 | 10,
    pay: "jade" | "bound_jade" | "ticket",
    now: number,
    rng: Rng,
  ): Promise<StoreResult<SummonOutcome>> {
    const cfg = this.f.gacha;
    const banner = cfg.banners.find((b) => b.id === bannerId);
    if (!banner || !this.bannerOpen(banner, now)) return Promise.resolve(fail("unknown_banner"));
    return this.money(characterId, pay === "ticket" ? "no_summon_ticket" : "not_enough_jade", async (tx) => {
      const acc = await this.account(tx, characterId);
      if ((await this.generalsHeld(tx, characterId)) + count > acc.generalCapacity)
        return fail("general_roster_full");
      const ref = `${bannerId}:${now}:${count}`;
      if (pay === "ticket") {
        if (
          !(await this.store.consumeByDef(tx, characterId, banner.ticketItemId, count, "gacha_summon", ref))
        )
          return fail("no_summon_ticket");
      } else {
        const price = count === 10 ? banner.costJadeTen : banner.costJade;
        await this.addJade(tx, characterId, pay, -price, "gacha_summon", ref);
      }
      const p = await tx.gachaPity.upsert({
        where: { characterId_bannerId: { characterId, bannerId } },
        create: { characterId, bannerId },
        update: {},
      });
      let pity: PityState = {
        sinceSR: p.pullsSinceSR,
        sinceSSR: p.pullsSinceSSR,
        sinceUR: p.pullsSinceUR,
        sinceUSR: p.pullsSinceUSR,
      };
      const ownedDefs = new Set(
        (await tx.general.findMany({ where: { characterId }, select: { generalDefId: true } })).map(
          (g) => g.generalDefId,
        ),
      );
      // All rows are written in batches: a ten-pull is a handful of round trips, not dozens (the interactive
      // transaction has a time limit, and a remote database makes every round trip count).
      const results: SummonOutcome["results"] = [];
      const souls = new Map<string, { itemId: string; qty: number; reason: string }>();
      const addSoul = (itemId: string, qty: number, reason: string) => {
        const k = `${reason}:${itemId}`;
        const cur = souls.get(k);
        if (cur) cur.qty += qty;
        else souls.set(k, { itemId, qty, reason });
      };
      for (let i = 0; i < count; i++) {
        const r = pull(banner, pity, this.f.generals, rng);
        pity = r.pity;
        const isNew = !ownedDefs.has(r.generalId);
        ownedDefs.add(r.generalId);
        let soulItemId: string | undefined;
        // The frequent SR tier gives no soul; the SSR / UR / USR tiers do.
        if (r.forced && r.forced !== "sr" && cfg.soulOnPity) {
          soulItemId = this.f.stars.soulItemByRarity[r.rarity];
          addSoul(soulItemId, 1, "gacha_pity_soul");
        }
        if (!isNew && cfg.soulsPerDuplicate > 0)
          addSoul(this.f.stars.soulItemByRarity[r.rarity], cfg.soulsPerDuplicate, "gacha_duplicate_soul");
        results.push({
          generalId: r.generalId,
          rarity: r.rarity,
          forced: r.forced,
          isNew,
          soulItemId,
          rowId: randomUUID(),
        });
      }
      await tx.general.createMany({
        data: results.map((r) => ({
          id: r.rowId,
          characterId,
          generalDefId: r.generalId,
          loyalty: this.f.stars.loyalty.start,
        })),
      });
      await tx.gachaLog.createMany({
        data: results.map((r) => ({
          characterId,
          bannerId,
          resultDefId: r.generalId,
          rarity: r.rarity,
          forced: r.forced,
          paidWith: pay,
        })),
      });
      for (const soul of souls.values())
        await this.store.addItem(tx, characterId, soul.itemId, soul.qty, soul.reason, ref);
      await tx.gachaPity.update({
        where: { characterId_bannerId: { characterId, bannerId } },
        data: {
          pullsSinceSR: pity.sinceSR,
          pullsSinceSSR: pity.sinceSSR,
          pullsSinceUR: pity.sinceUR,
          pullsSinceUSR: pity.sinceUSR ?? 0,
          totalPulls: { increment: count },
        },
      });
      const points = cfg.pointsPerPull * count;
      await this.addPoints(tx, characterId, points, "gacha_summon", ref);
      const autoMerged = acc.autoMergeGenerals
        ? await this.autoMergeIn(
            tx,
            characterId,
            results.map((x) => x.generalId),
          )
        : [];
      return ok({ results, pointsGained: points, paidWith: pay, autoMerged });
    });
  }

  /** ร้านแลกแต้มอัญเชิญ: souls, or a general of the offer's rarity chosen by the player. */
  shopBuy(characterId: string, offerId: string, generalId: string | undefined): Promise<StoreResult<string>> {
    const offer = this.f.gacha.shop.find((o) => o.id === offerId);
    if (!offer) return Promise.resolve(fail("unknown_offer"));
    return this.money(characterId, "not_enough_points", async (tx) => {
      await this.account(tx, characterId);
      const ref = `shop:${offerId}`;
      if (offer.kind === "item") {
        await this.addPoints(tx, characterId, -offer.price, "summon_shop", ref);
        await this.store.addItem(tx, characterId, offer.itemId!, offer.qty, "summon_shop", ref);
        return ok(offer.itemId!);
      }
      const standard = this.f.gacha.banners.find((b) => b.kind === "standard") ?? this.f.gacha.banners[0]!;
      const pool = bannerPool(standard, this.f.generals, offer.rarity!);
      if (!generalId || !pool.some((g) => g.id === generalId)) return fail("bad_general_choice");
      const acc = await this.account(tx, characterId);
      if ((await this.generalsHeld(tx, characterId)) >= acc.generalCapacity)
        return fail("general_roster_full");
      await this.addPoints(tx, characterId, -offer.price, "summon_shop", ref);
      const row = await tx.general.create({
        data: { characterId, generalDefId: generalId, loyalty: this.f.stars.loyalty.start },
      });
      await tx.gachaLog.create({
        data: {
          characterId,
          bannerId: "shop",
          resultDefId: generalId,
          rarity: offer.rarity!,
          paidWith: "shop",
        },
      });
      if (acc.autoMergeGenerals) await this.autoMergeIn(tx, characterId, [generalId]);
      return ok(row.id);
    });
  }

  // ───────────────────────────── merging (GAME_SPEC 5.3.0) ─────────────────────────────

  /**
   * Merge two copies of the same general with the same stars (or the target plus stand-in souls) into stars + 1.
   * The higher level is kept and 80% of the other's EXP comes back as EXP manuals. A material with levels needs
   * `confirm` (the client's second confirmation step). One transaction.
   */
  merge(
    characterId: string,
    targetId: string,
    materialId: string | null,
    confirm: boolean,
  ): Promise<StoreResult<{ stars: number; manuals: number }>> {
    return this.store.tx(characterId, async (tx) => {
      const target = await tx.general.findUnique({ where: { id: targetId } });
      if (!target || target.characterId !== characterId) return fail("unknown_follower");
      const material = materialId ? await tx.general.findUnique({ where: { id: materialId } }) : null;
      if (materialId && (!material || material.characterId !== characterId)) return fail("unknown_follower");
      const def = this.f.generalById.get(target.generalDefId)!;
      const soulItem = this.f.stars.soulItemByRarity[def.rarity];
      const side = (g: GeneralRow) => ({ ...g, active: g.activeSlot !== null });
      const check = mergeCheck(
        side(target),
        material ? side(material) : null,
        this.f.stars,
        material ? null : { have: await this.bagCount(tx, characterId, soulItem) },
      );
      if (!check.ok) return fail(check.code);
      if (material && (material.level > 1 || material.exp > 0) && !confirm)
        return fail("merge_needs_confirm");
      const out = mergeOutcome(target, material, this.f.stars);
      const ref = `merge:${target.id}`;
      if (material) {
        // TODO(phase 5 equipment): "อุปกรณ์ที่ใส่อยู่คืนเข้ากระเป๋า" once generals can wear gear.
        await tx.general.delete({ where: { id: material.id } });
      } else
        await this.store.consumeByDef(tx, characterId, soulItem, check.soulsNeeded, "general_merge", ref);
      await tx.general.update({
        where: { id: target.id },
        data: { stars: out.stars, level: out.level, exp: out.exp },
      });
      if (out.refundManuals > 0)
        await this.store.addItem(
          tx,
          characterId,
          this.f.stars.expManualItemId,
          out.refundManuals,
          "general_merge",
          ref,
        );
      return ok({ stars: out.stars, manuals: out.refundManuals });
    });
  }

  /** ตำราประสบการณ์ → general EXP. */
  useExpManual(characterId: string, generalId: string, qty: number): Promise<StoreResult<GeneralRow>> {
    return this.store.tx(characterId, async (tx) => {
      const g = await tx.general.findUnique({ where: { id: generalId } });
      if (!g || g.characterId !== characterId) return fail("unknown_follower");
      if (g.level >= this.f.stars.maxLevel) return fail("max_level");
      const item = this.f.stars.expManualItemId;
      if (!(await this.store.consumeByDef(tx, characterId, item, qty, "general_exp_manual", g.id)))
        return fail("not_enough");
      const r = applyExp(g, qty * this.f.stars.expPerManual, this.f.stars.expCurve, this.f.stars.maxLevel);
      return ok(await tx.general.update({ where: { id: g.id }, data: { level: r.level, exp: r.exp } }));
    });
  }
}
