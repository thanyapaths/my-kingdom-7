import type { PrismaClient } from "@mk7/db";
import {
  applyExp,
  meridianPointCost,
  rollEnlightenment,
  skillQiCost,
  StatBlock,
  synergySkill,
  unspentStatPoints,
  type GameData,
  type QuestDef,
  type Rng,
  type StanceId,
} from "@mk7/shared";
import { InsufficientFunds, type GameStore, type StoreResult, type Tx } from "./store.ts";
import { isComplete, parseProgress, type QuestState } from "./quests.ts";

export interface FormerSchool {
  schoolId: string;
  tier: number;
}

/** Everything about a character's build that phase 3 persists (GAME_SPEC 4.3–4.5, 9.8). */
export interface ProgressSnapshot {
  stats: StatBlock;
  freeStatResets: number;
  school: string | null;
  schoolTier: number;
  formerSchools: FormerSchool[];
  mainPath: string | null;
  subPath: string | null;
  stance: StanceId;
  hotbar: (string | null)[];
  rankMilitary: number;
  skills: { skillId: string; level: number; enlightened: boolean }[];
  meridians: Record<string, number>;
  quests: QuestState[];
}

/**
 * Qi is kept in memory by the World (authoritative, saved periodically like EXP). A spend reserves it from memory
 * synchronously inside the DB transaction and writes the post-spend value in the same transaction, so a crash can
 * never keep the purchase without the payment, and a periodic save can never resurrect spent qi.
 */
export interface QiWallet {
  /** Deduct `n` if affordable; returns the balance after, or null. */
  reserve(n: number): number | null;
  refund(n: number): void;
}

/**
 * Usable = the skill belongs to no school or to the character's current school. Skills of a school the character
 * resigned from stay learned but locked until they rejoin it (GAME_SPEC 4.3.2).
 */
export function skillStates(
  data: GameData,
  snap: Pick<ProgressSnapshot, "skills" | "school">,
): Map<string, { level: number; enlightened: boolean; usable: boolean }> {
  const m = new Map<string, { level: number; enlightened: boolean; usable: boolean }>();
  for (const k of snap.skills) {
    const def = data.skillById.get(k.skillId);
    m.set(k.skillId, {
      level: k.level,
      enlightened: k.enlightened,
      usable: !def?.school || def.school === snap.school,
    });
  }
  return m;
}

const STANCES = new Set<StanceId>(["balanced", "offense", "defense", "void"]);
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/**
 * Progression services: skills, meridians, stat points, NPC shop, schools, paths and quests.
 * Every call is one transaction holding the character row lock (GameStore.tx); silver and items go through the
 * ledgered GameStore helpers (GAME_SPEC 0).
 */
export class ProgressStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly store: GameStore,
    private readonly data: GameData,
  ) {}

  private starting() {
    return this.data.config.character.startingStats;
  }

  private parseStats(raw: unknown): StatBlock {
    const r = StatBlock.safeParse(raw);
    return r.success ? r.data : { ...this.starting() };
  }

  private parseFormer(raw: unknown): FormerSchool[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((x) =>
      x && typeof x === "object" && typeof (x as FormerSchool).schoolId === "string"
        ? [{ schoolId: (x as FormerSchool).schoolId, tier: Number((x as FormerSchool).tier) || 1 }]
        : [],
    );
  }

  private quest(id: string): QuestDef | undefined {
    return this.data.quests.find((q) => q.id === id);
  }

  /** Run a qi-spending transaction; refunds the reservation if the transaction throws. */
  private async withQi<T>(
    characterId: string,
    qi: QiWallet,
    fn: (tx: Tx, spend: (n: number) => number | null) => Promise<StoreResult<T>>,
  ): Promise<StoreResult<T>> {
    let reserved = 0;
    try {
      return await this.store.tx(characterId, (tx) =>
        fn(tx, (n) => {
          const after = qi.reserve(n);
          if (after !== null) reserved += n;
          return after;
        }),
      );
    } catch (err) {
      if (reserved > 0) qi.refund(reserved);
      throw err;
    }
  }

  // ───────────────────────────── load ─────────────────────────────

  /** Load the build on join. Recruit skills (GAME_SPEC 4.3.1) are granted here when missing. */
  loadProgress(characterId: string): Promise<ProgressSnapshot> {
    return this.store.tx(characterId, async (tx) => {
      const recruit = this.data.skills.filter((s) => s.learn === "recruit");
      await tx.skill.createMany({
        data: recruit.map((s) => ({ characterId, skillDefId: s.id, level: 1 })),
        skipDuplicates: true,
      });
      return this.snapshot(tx, characterId);
    });
  }

  async snapshot(tx: Tx, characterId: string): Promise<ProgressSnapshot> {
    const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
    const skills = await tx.skill.findMany({ where: { characterId }, orderBy: { createdAt: "asc" } });
    const meridians = await tx.meridian.findMany({ where: { characterId } });
    const quests = await tx.questProgress.findMany({ where: { characterId } });
    const hotbar = Array.isArray(c.hotbar)
      ? c.hotbar.map((x) => (typeof x === "string" && this.data.skillById.has(x) ? x : null))
      : [];
    return {
      stats: this.parseStats(c.stats),
      freeStatResets: c.freeStatResets,
      school: c.school,
      schoolTier: c.schoolTier,
      formerSchools: this.parseFormer(c.formerSchools),
      mainPath: c.mainPath,
      subPath: c.subPath,
      stance: STANCES.has(c.stance as StanceId) ? (c.stance as StanceId) : "balanced",
      hotbar,
      rankMilitary: c.rankMilitary,
      skills: skills
        .filter((s) => this.data.skillById.has(s.skillDefId))
        .map((s) => ({ skillId: s.skillDefId, level: s.level, enlightened: s.enlightened })),
      meridians: Object.fromEntries(meridians.map((m) => [m.meridianId, m.pointsOpened])),
      quests: quests.flatMap((q) => {
        const def = this.quest(q.questId);
        if (!def) return [];
        return [{ questId: q.questId, status: q.status, ...parseProgress(def, q.progress) }];
      }),
    };
  }

  // ───────────────────────────── skills (GAME_SPEC 4.4) ─────────────────────────────

  /** Study a scripture: consume it, pay qi = qiCostByLevel[0], roll enlightenment (SPI), learn level 1. */
  study(
    characterId: string,
    itemInstanceId: string,
    ctx: { level: number; spi: number; qi: QiWallet; rng: Rng },
  ): Promise<StoreResult<{ skillId: string; enlightened: boolean }>> {
    return this.withQi(characterId, ctx.qi, async (tx, spend) => {
      const it = await tx.itemInstance.findUnique({ where: { id: itemInstanceId } });
      if (!it || it.ownerId !== characterId || it.location !== "bag") return fail("not_in_bag");
      const item = this.data.itemById.get(it.itemDefId);
      const def =
        item?.type === "scripture" && item.teachesSkill ? this.data.skillById.get(item.teachesSkill) : null;
      if (!def) return fail("not_scripture");
      if (ctx.level < (def.levelReq ?? 1)) return fail("level_too_low");
      if (def.path) {
        const c = await tx.character.findUniqueOrThrow({
          where: { id: characterId },
          select: { mainPath: true, subPath: true },
        });
        if (c.mainPath !== def.path && c.subPath !== def.path) return fail("wrong_path");
      }
      const known = await tx.skill.findUnique({
        where: { characterId_skillDefId: { characterId, skillDefId: def.id } },
      });
      if (known) return fail("already_known");
      const cost = skillQiCost(def, 0) ?? 0;
      const after = spend(cost);
      if (after === null) return fail("not_enough_qi");
      const used = await this.store.consumeIn(tx, characterId, it.id, 1, "study");
      if (!used.ok) throw new Error(`study: consume failed after checks (${used.reason})`);
      const enlightened = rollEnlightenment(ctx.spi, this.data.config.progress, ctx.rng);
      await tx.skill.create({ data: { characterId, skillDefId: def.id, level: 1, enlightened } });
      await tx.character.update({ where: { id: characterId }, data: { qi: BigInt(Math.floor(after)) } });
      return ok({ skillId: def.id, enlightened });
    });
  }

  /** Raise a skill one level with qi; reaching level 10 also consumes a complete scripture set. */
  upgradeSkill(
    characterId: string,
    skillId: string,
    ctx: { school: string | null; qi: QiWallet },
  ): Promise<StoreResult<{ skillId: string; level: number }>> {
    return this.withQi(characterId, ctx.qi, async (tx, spend) => {
      const def = this.data.skillById.get(skillId);
      const row = await tx.skill.findUnique({
        where: { characterId_skillDefId: { characterId, skillDefId: skillId } },
      });
      if (!def || !row) return fail("unknown_skill");
      if (def.school && def.school !== ctx.school) return fail("skill_locked");
      const cost = skillQiCost(def, row.level);
      if (cost === null) return fail("max_level");
      const setId = "complete_scripture_set";
      if (row.level + 1 === 10) {
        const have = await tx.itemInstance.aggregate({
          where: { ownerId: characterId, location: "bag", itemDefId: setId },
          _sum: { qty: true },
        });
        if ((have._sum.qty ?? 0) < 1) return fail("needs_scripture_set");
      }
      const after = spend(cost);
      if (after === null) return fail("not_enough_qi");
      if (
        row.level + 1 === 10 &&
        !(await this.store.consumeByDef(tx, characterId, setId, 1, "skill_upgrade", skillId))
      )
        throw new Error("upgrade: scripture set vanished inside the transaction");
      await tx.skill.update({
        where: { characterId_skillDefId: { characterId, skillDefId: skillId } },
        data: { level: row.level + 1 },
      });
      await tx.character.update({ where: { id: characterId }, data: { qi: BigInt(Math.floor(after)) } });
      return ok({ skillId, level: row.level + 1 });
    });
  }

  /** Open the next point of a meridian with qi (level gated per meridian). */
  openMeridian(
    characterId: string,
    meridianId: string,
    ctx: { level: number; qi: QiWallet },
  ): Promise<StoreResult<{ meridianId: string; points: number }>> {
    return this.withQi(characterId, ctx.qi, async (tx, spend) => {
      const cfg = this.data.meridians;
      const index = cfg.meridians.findIndex((m) => m.id === meridianId);
      if (index < 0) return fail("unknown_meridian");
      const row = await tx.meridian.findUnique({
        where: { characterId_meridianId: { characterId, meridianId } },
      });
      const opened = row?.pointsOpened ?? 0;
      if (opened >= cfg.points) return fail("meridian_full");
      const cost = meridianPointCost(cfg, index, opened, ctx.level);
      if (cost === null) return fail("level_too_low");
      const after = spend(cost);
      if (after === null) return fail("not_enough_qi");
      await tx.meridian.upsert({
        where: { characterId_meridianId: { characterId, meridianId } },
        create: { characterId, meridianId, pointsOpened: 1 },
        update: { pointsOpened: opened + 1 },
      });
      await tx.character.update({ where: { id: characterId }, data: { qi: BigInt(Math.floor(after)) } });
      return ok({ meridianId, points: opened + 1 });
    });
  }

  saveHotbar(characterId: string, slots: (string | null)[]): Promise<void> {
    return this.store.run(characterId, async () => {
      await this.prisma.character.update({ where: { id: characterId }, data: { hotbar: slots } });
    });
  }

  saveStance(characterId: string, stance: StanceId): Promise<void> {
    return this.store.run(characterId, async () => {
      await this.prisma.character.update({ where: { id: characterId }, data: { stance } });
    });
  }

  // ───────────────────────────── stat points (GAME_SPEC 4.1–4.2) ─────────────────────────────

  allocateStats(characterId: string, add: StatBlock, level: number): Promise<StoreResult<StatBlock>> {
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({ where: { id: characterId }, select: { stats: true } });
      const stats = this.parseStats(c.stats);
      const total = add.str + add.agi + add.int + add.vit + add.spi;
      if (total <= 0) return fail("nothing_to_allocate");
      const free = unspentStatPoints(
        stats,
        this.starting(),
        level,
        this.data.config.character.statPointsPerLevel,
      );
      if (total > free) return fail("not_enough_points");
      const next: StatBlock = {
        str: stats.str + add.str,
        agi: stats.agi + add.agi,
        int: stats.int + add.int,
        vit: stats.vit + add.vit,
        spi: stats.spi + add.spi,
      };
      await tx.character.update({ where: { id: characterId }, data: { stats: next } });
      return ok(next);
    });
  }

  /** Refund every allocated point: the free reset from joining a school first, else a stat reset scroll. */
  resetStats(characterId: string): Promise<StoreResult<{ stats: StatBlock; usedScroll: boolean }>> {
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { stats: true, freeStatResets: true },
      });
      const stats = this.parseStats(c.stats);
      const start = this.starting();
      if ((Object.keys(start) as (keyof StatBlock)[]).every((k) => stats[k] === start[k]))
        return fail("nothing_to_reset");
      let usedScroll = false;
      if (c.freeStatResets > 0) {
        await tx.character.update({ where: { id: characterId }, data: { freeStatResets: { decrement: 1 } } });
      } else {
        if (!(await this.store.consumeByDef(tx, characterId, "stat_reset_scroll", 1, "stat_reset")))
          return fail("no_reset_scroll");
        usedScroll = true;
      }
      await tx.character.update({ where: { id: characterId }, data: { stats: { ...start } } });
      return ok({ stats: { ...start }, usedScroll });
    });
  }

  // ───────────────────────────── NPC shop ─────────────────────────────

  /** Buy from an NPC shop for silver. The shop opens once its unlock quest is completed. */
  async buy(
    characterId: string,
    shopId: string,
    itemId: string,
    qty: number,
  ): Promise<StoreResult<{ spent: number }>> {
    const shop = this.data.shops[shopId];
    const entry = shop?.items.find((i) => i.itemId === itemId);
    if (!shop || !entry) return fail("not_sold_here");
    try {
      return await this.store.tx(characterId, async (tx) => {
        if (shop.unlockQuestId) {
          const q = await tx.questProgress.findUnique({
            where: { characterId_questId: { characterId, questId: shop.unlockQuestId } },
          });
          if (q?.status !== "completed") return fail("shop_locked");
        }
        const total = entry.price * qty;
        await this.store.addSilver(tx, characterId, -total, "shop_buy", `${shopId}:${itemId}`);
        await this.store.addItem(tx, characterId, itemId, qty, "shop_buy", shopId);
        return ok({ spent: total });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  /** Sell bag items to an NPC for their sellPrice. */
  sell(characterId: string, itemInstanceId: string, qty: number): Promise<StoreResult<{ earned: number }>> {
    return this.store.tx(characterId, async (tx) => {
      const used = await this.store.consumeIn(tx, characterId, itemInstanceId, qty, "shop_sell", (def) =>
        def.sellPrice > 0 ? null : "not_sellable",
      );
      if (!used.ok) return used;
      const earned = used.value.sellPrice * qty;
      await this.store.addSilver(tx, characterId, earned, "shop_sell", itemInstanceId);
      return ok({ earned });
    });
  }

  // ───────────────────────────── schools (GAME_SPEC 4.3) ─────────────────────────────

  /**
   * Become a disciple: after the graduation quest, while not in a school. Tier 1, military rank 9 (GAME_SPEC 7.1:
   * rank 9 = the lowest of the nine ranks; 0 = recruit, outside the rank system), +1 free stat reset, the school's
   * starter weapon and its 3 basic skills. Returning to a school left earlier restores the tier reached there
   * (no second free reset or weapon).
   */
  async joinSchool(
    characterId: string,
    schoolId: string,
  ): Promise<StoreResult<{ tier: number; returning: boolean }>> {
    const school = this.data.schools.find((s) => s.id === schoolId);
    if (!school) return fail("unknown_school");
    const graduation = this.data.quests.find((q) => q.unlocks === "choose_school");
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
      if (c.school || c.schoolTier > 0) return fail("already_in_school");
      if (graduation) {
        const q = await tx.questProgress.findUnique({
          where: { characterId_questId: { characterId, questId: graduation.id } },
        });
        if (q?.status !== "completed") return fail("not_graduated");
      }
      const former = this.parseFormer(c.formerSchools);
      const back = former.find((f) => f.schoolId === schoolId);
      const firstEver = former.length === 0;
      const cfg = this.data.schoolTiers;
      await tx.character.update({
        where: { id: characterId },
        data: {
          school: schoolId,
          schoolTier: back ? back.tier : 1,
          formerSchools: former.filter((f) => f.schoolId !== schoolId).map((f) => ({ ...f })),
          rankMilitary: c.rankMilitary === 0 ? cfg.rankOnJoin : c.rankMilitary,
          freeStatResets: firstEver ? c.freeStatResets + cfg.freeStatResetsOnJoin : c.freeStatResets,
        },
      });
      if (!back) await this.store.addItem(tx, characterId, school.starterWeapon, 1, "school_join", schoolId);
      await tx.skill.createMany({
        data: school.basicSkills.map((id) => ({ characterId, skillDefId: id, level: 1 })),
        skipDuplicates: true,
      });
      return ok({ tier: back ? back.tier : 1, returning: !!back });
    });
  }

  /** Next tier at Lv 40 / 80: level, completed trial quest and the silver fee (ledgered). */
  async advanceTier(characterId: string, level: number): Promise<StoreResult<{ tier: number; fee: number }>> {
    try {
      return await this.store.tx(characterId, async (tx) => {
        const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
        if (!c.school) return fail("no_school");
        const next = this.data.schoolTiers.tiers.find((t) => t.tier === c.schoolTier + 1);
        if (!next) return fail("max_tier");
        if (level < next.levelReq) return fail("level_too_low");
        if (next.trialQuestId) {
          const q = await tx.questProgress.findUnique({
            where: { characterId_questId: { characterId, questId: next.trialQuestId } },
          });
          if (q?.status !== "completed") return fail("trial_incomplete");
        }
        if (next.fee > 0)
          await this.store.addSilver(tx, characterId, -next.fee, "school_tier", `${c.school}:${next.tier}`);
        await tx.character.update({ where: { id: characterId }, data: { schoolTier: next.tier } });
        return ok({ tier: next.tier, fee: next.fee });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  /**
   * Leave the school with a resignation letter. The school and the tier reached are remembered in formerSchools;
   * its skills stay learned but unusable until the character rejoins it. The character becomes schoolless
   * (tier 0) and may join any school again. Military rank is kept (it belongs to the court system).
   * TODO(GAME_SPEC 13): confirm with design whether rejoining should keep the tier or start over.
   */
  resignSchool(characterId: string): Promise<StoreResult<{ schoolId: string }>> {
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
      if (!c.school) return fail("no_school");
      if (
        !(await this.store.consumeByDef(
          tx,
          characterId,
          "school_resignation_letter",
          1,
          "school_resign",
          c.school,
        ))
      )
        return fail("no_resignation_letter");
      const former = this.parseFormer(c.formerSchools).filter((f) => f.schoolId !== c.school);
      former.push({ schoolId: c.school, tier: c.schoolTier });
      await tx.character.update({
        where: { id: characterId },
        data: { school: null, schoolTier: 0, formerSchools: former.map((f) => ({ ...f })) },
      });
      return ok({ schoolId: c.school });
    });
  }

  // ───────────────────────────── paths (GAME_SPEC 4.5) ─────────────────────────────

  /** Main path at Lv 20, sub path at Lv 60; permanent; a synergy pair teaches its secret skill. */
  choosePath(
    characterId: string,
    slot: "main" | "sub",
    pathId: string,
    level: number,
  ): Promise<StoreResult<{ synergySkill: string | null }>> {
    const cfg = this.data.paths;
    if (!cfg.paths.some((p) => p.id === pathId)) return Promise.resolve(fail("unknown_path"));
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
      if (slot === "main") {
        if (c.mainPath) return fail("path_already_chosen");
        if (level < cfg.mainPathLevel) return fail("level_too_low");
        await tx.character.update({ where: { id: characterId }, data: { mainPath: pathId } });
        return ok({ synergySkill: null });
      }
      if (c.subPath) return fail("path_already_chosen");
      if (!c.mainPath) return fail("main_path_first");
      if (level < cfg.subPathLevel) return fail("level_too_low");
      if (pathId === c.mainPath) return fail("same_path");
      await tx.character.update({ where: { id: characterId }, data: { subPath: pathId } });
      const secret = synergySkill(cfg, c.mainPath, pathId);
      if (secret)
        await tx.skill.createMany({
          data: [{ characterId, skillDefId: secret, level: 1 }],
          skipDuplicates: true,
        });
      return ok({ synergySkill: secret });
    });
  }

  // ───────────────────────────── quests (GAME_SPEC 9.8) ─────────────────────────────

  /** Accept a quest (the caller has checked availability); grants onAccept items in the same transaction. */
  acceptQuest(characterId: string, def: QuestDef, state: QuestState): Promise<StoreResult> {
    return this.store.tx(characterId, async (tx) => {
      const existing = await tx.questProgress.findUnique({
        where: { characterId_questId: { characterId, questId: def.id } },
      });
      if (existing) return fail("quest_taken");
      if (def.requires) {
        const req = await tx.questProgress.findUnique({
          where: { characterId_questId: { characterId, questId: def.requires } },
        });
        if (req?.status !== "completed") return fail("quest_unavailable");
      }
      await tx.questProgress.create({
        data: { characterId, questId: def.id, progress: { counts: state.counts, seen: state.seen } },
      });
      for (const it of def.onAccept?.items ?? [])
        await this.store.addItem(tx, characterId, it.itemId, it.qty, "quest_accept", def.id);
      return ok(undefined);
    });
  }

  /** Persist objective progress (queued behind other work for the character, so turn-in always sees it). */
  saveQuestProgress(characterId: string, state: QuestState): Promise<void> {
    return this.store.run(characterId, async () => {
      await this.prisma.questProgress.updateMany({
        where: { characterId, questId: state.questId, status: "active" },
        data: { progress: { counts: state.counts, seen: state.seen } },
      });
    });
  }

  /**
   * Mark bot_setup objectives done (tutorial lesson 5).
   * TODO(phase 4): called when the client first saves its bot settings; until then only tests and tools use it.
   * Online characters must also get the in-memory quest event (WorldRoom.questEvent) or the next save overwrites it.
   */
  recordBotSetup(characterId: string): Promise<string[]> {
    return this.store.tx(characterId, async (tx) => {
      const rows = await tx.questProgress.findMany({ where: { characterId, status: "active" } });
      const done: string[] = [];
      for (const row of rows) {
        const def = this.quest(row.questId);
        if (!def || !def.objectives.some((o) => o.type === "bot_setup")) continue;
        const p = parseProgress(def, row.progress);
        def.objectives.forEach((o, i) => {
          if (o.type === "bot_setup") p.counts[i] = o.count;
        });
        await tx.questProgress.update({
          where: { characterId_questId: { characterId, questId: row.questId } },
          data: { progress: { counts: p.counts, seen: p.seen } },
        });
        done.push(row.questId);
      }
      return done;
    });
  }

  /**
   * Turn in a finished quest: rewards are granted exactly once, in the transaction that marks it completed.
   * Silver and items are ledgered; bot seconds go to Character.botTokensSeconds. EXP lives in the World's memory, so
   * the post-reward level/EXP computed from `exp` (the in-memory snapshot) is written here too; the caller then
   * applies the same EXP in memory.
   */
  turnInQuest(
    characterId: string,
    def: QuestDef,
    exp: { level: number; exp: number },
  ): Promise<
    StoreResult<{ exp: number; silver: number; items: { itemId: string; qty: number }[]; botSeconds: number }>
  > {
    return this.store.tx(characterId, async (tx) => {
      const row = await tx.questProgress.findUnique({
        where: { characterId_questId: { characterId, questId: def.id } },
      });
      if (!row || row.status !== "active") return fail("quest_not_active");
      if (!isComplete(def, parseProgress(def, row.progress).counts)) return fail("quest_incomplete");
      await tx.questProgress.update({
        where: { characterId_questId: { characterId, questId: def.id } },
        data: { status: "completed", completedAt: new Date() },
      });
      const r = def.rewards;
      if (r.silver) await this.store.addSilver(tx, characterId, r.silver, "quest_reward", def.id);
      for (const it of r.items ?? [])
        await this.store.addItem(tx, characterId, it.itemId, it.qty, "quest_reward", def.id);
      const after = applyExp(exp, r.exp ?? 0, this.data.config.exp, this.data.config.character.maxLevel);
      await tx.character.update({
        where: { id: characterId },
        data: {
          level: after.level,
          exp: BigInt(after.exp),
          ...(r.botSeconds ? { botTokensSeconds: { increment: r.botSeconds } } : {}),
        },
      });
      return ok({
        exp: r.exp ?? 0,
        silver: r.silver ?? 0,
        items: r.items ?? [],
        botSeconds: r.botSeconds ?? 0,
      });
    });
  }
}
