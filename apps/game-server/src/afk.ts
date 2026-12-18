import { Prisma } from "@mk7/db";
import {
  applyExp,
  BotSettings,
  campPendingFor,
  campReward,
  grantDailyBotTime,
  mergeCampPending,
  serverDay,
  type CampMsg,
  type CampPending,
  type GameData,
  type Rng,
} from "@mk7/shared";
import { parseProgress } from "./quests.ts";
import { InsufficientFunds, type GameStore, type StoreResult, type Tx } from "./store.ts";

/** Bot (ป้ายราชโองการ) state as stored on the character. */
export interface BotRecord {
  settings: BotSettings | null;
  storedSeconds: number;
  lastGrantDay: string | null;
  purchaseDay: string | null;
  purchasesToday: number;
}

export interface LoginResult {
  bot: BotRecord;
  /** Free daily seconds granted by this login (0 when already granted today). */
  grantedSeconds: number;
  camp: CampMsg;
}

export interface ClaimResult {
  pending: CampPending;
  /** Level and EXP after the camp EXP, computed from the in-memory snapshot passed in. */
  level: number;
  exp: number;
}

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

/** Parse a stored CampPending defensively (null for anything that does not look like one). */
export function parseCampPending(raw: unknown): CampPending | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<CampPending>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  if (typeof r.logoutAt !== "number" || typeof r.computedAt !== "number") return null;
  return {
    logoutAt: r.logoutAt,
    computedAt: r.computedAt,
    elapsedSeconds: num(r.elapsedSeconds),
    capped: r.capped === true,
    capHours: num(r.capHours),
    exp: num(r.exp),
    qi: num(r.qi),
    silver: num(r.silver),
    items: Array.isArray(r.items)
      ? r.items.flatMap((i) =>
          i && typeof i.itemId === "string" && num(i.qty) > 0 ? [{ itemId: i.itemId, qty: num(i.qty) }] : [],
        )
      : [],
  };
}

/**
 * GAME_SPEC 3.3–3.4: edict tokens (bot time), bot settings and the offline training camp.
 * Every call is one transaction holding the character row lock (GameStore.tx). Every time is the server's: callers
 * pass `now` from the server clock, never anything the client sent. Silver, items and bot seconds are ledgered.
 */
export class AfkStore {
  constructor(
    private readonly store: GameStore,
    private readonly data: GameData,
  ) {}

  private botRecord(c: {
    botSettings: unknown;
    botTokensSeconds: number;
    botLastGrantDay: string | null;
    botPurchaseDay: string | null;
    botPurchasesToday: number;
  }): BotRecord {
    const settings = BotSettings.safeParse(c.botSettings);
    return {
      settings: settings.success ? settings.data : null,
      storedSeconds: c.botTokensSeconds,
      lastGrantDay: c.botLastGrantDay,
      purchaseDay: c.botPurchaseDay,
      purchasesToday: c.botPurchasesToday,
    };
  }

  campMessage(campTier: number, pending: CampPending | null): CampMsg {
    return {
      pending,
      campTier,
      nextUpgradeCost: this.data.camp.tierUpgradeCost[campTier] ?? null,
    };
  }

  /** The free daily grant inside a transaction: every server day since the last grant, up to the cap. */
  private async grantDaily(tx: Tx, characterId: string, now: number) {
    const c = await tx.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { botTokensSeconds: true, botLastGrantDay: true },
    });
    const g = grantDailyBotTime(this.data.bot, c.botTokensSeconds, c.botLastGrantDay, now);
    if (g.lastGrantDay === c.botLastGrantDay) return { granted: 0, day: g.lastGrantDay };
    const r = await this.store.addBotSeconds(tx, characterId, g.grantedSeconds, "bot_daily", g.lastGrantDay);
    await tx.character.update({ where: { id: characterId }, data: { botLastGrantDay: g.lastGrantDay } });
    return { granted: r.applied, day: g.lastGrantDay };
  }

  /**
   * On join, in one transaction: the daily bot-time grant, then the offline camp. If the character has a logout
   * time, the camp reward for (now − logoutAt), capped at 12 h, is added to any unclaimed reward and the logout time
   * is cleared, so the same offline period can never be counted twice.
   */
  login(
    characterId: string,
    ctx: { now: number; rng: Rng; rate: (key: "exp" | "qi" | "silver", level: number) => number },
  ): Promise<LoginResult> {
    return this.store.tx(characterId, async (tx) => {
      const daily = await this.grantDaily(tx, characterId, ctx.now);
      const c = await tx.character.findUniqueOrThrow({ where: { id: characterId } });
      let pending = parseCampPending(c.campPending);
      if (c.lastLogoutAt) {
        const logoutAt = c.lastLogoutAt.getTime();
        // Phase 7: a training manual (Item Mall) running when the character logged out raises the cap to
        // camp.capHoursWithManual (16 h).
        const perks = await tx.characterPerks.findUnique({
          where: { characterId },
          select: { campManualUntil: true },
        });
        const manual = !!perks?.campManualUntil && perks.campManualUntil.getTime() > logoutAt;
        const capHours = manual ? this.data.camp.capHoursWithManual : this.data.camp.capHours;
        const reward = campReward(
          this.data.camp,
          this.data.config.exp,
          c.level,
          c.campTier,
          logoutAt,
          ctx.now,
          ctx.rng,
          capHours,
          { exp: ctx.rate("exp", c.level), qi: ctx.rate("qi", c.level), silver: ctx.rate("silver", c.level) },
        );
        pending = mergeCampPending(
          pending,
          campPendingFor(this.data.camp, reward, logoutAt, ctx.now, capHours),
        );
        await tx.character.update({
          where: { id: characterId },
          data: { lastLogoutAt: null, campPending: pending ? { ...pending } : undefined },
        });
      }
      return {
        bot: this.botRecord(c),
        grantedSeconds: daily.granted,
        camp: this.campMessage(c.campTier, pending),
      };
    });
  }

  /** Daily grant while online (server-day rollover). */
  dailyGrant(characterId: string, now: number): Promise<{ granted: number; day: string }> {
    return this.store.tx(characterId, (tx) => this.grantDaily(tx, characterId, now));
  }

  /** Record bot time used (one ledger row per bot run, written when the bot stops or the player leaves). */
  useBotSeconds(characterId: string, seconds: number, refId?: string): Promise<number> {
    if (seconds <= 0) return Promise.resolve(0);
    return this.store.tx(characterId, async (tx) => {
      const r = await this.store.addBotSeconds(tx, characterId, -seconds, "bot_use", refId);
      return -r.applied;
    });
  }

  /**
   * Buy one block of bot time with silver: limited per server day, refused at the cap, clamped to it otherwise.
   * Silver and bot seconds change in the same transaction, each with its ledger row.
   */
  async buyBotTime(
    characterId: string,
    now: number,
  ): Promise<StoreResult<{ added: number; purchasesToday: number; day: string }>> {
    const cfg = this.data.bot;
    const day = serverDay(now, cfg.timezone);
    try {
      return await this.store.tx(characterId, async (tx) => {
        const c = await tx.character.findUniqueOrThrow({
          where: { id: characterId },
          select: { botTokensSeconds: true, botPurchaseDay: true, botPurchasesToday: true },
        });
        const today = c.botPurchaseDay === day ? c.botPurchasesToday : 0;
        if (today >= cfg.purchase.maxPerDay) return fail("bot_purchase_limit");
        if (c.botTokensSeconds + cfg.purchase.seconds > cfg.maxStoredSeconds) return fail("bot_time_full");
        const ref = `${day}#${today + 1}`;
        await this.store.addSilver(tx, characterId, -cfg.purchase.priceSilver, "bot_time_purchase", ref);
        const r = await this.store.addBotSeconds(
          tx,
          characterId,
          cfg.purchase.seconds,
          "bot_time_purchase",
          ref,
        );
        await tx.character.update({
          where: { id: characterId },
          data: { botPurchaseDay: day, botPurchasesToday: today + 1 },
        });
        return ok({ added: r.applied, purchasesToday: today + 1, day });
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  /**
   * Save validated bot settings and complete bot_setup objectives (tutorial lesson 5) in the same transaction.
   * Returns the quests whose bot_setup objective was completed; the room applies the same event in memory.
   */
  saveBotSettings(characterId: string, settings: BotSettings): Promise<string[]> {
    return this.store.tx(characterId, async (tx) => {
      await tx.character.update({ where: { id: characterId }, data: { botSettings: { ...settings } } });
      const rows = await tx.questProgress.findMany({ where: { characterId, status: "active" } });
      const done: string[] = [];
      for (const row of rows) {
        const def = this.data.quests.find((q) => q.id === row.questId);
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
   * Claim the pending camp reward: silver and items (ledgered, bag overflow rules as usual), EXP and qi, then clear
   * it — all in one transaction with the row locked, so concurrent or repeated claims grant it once.
   * EXP and qi live in the World's memory: the values after the reward, computed from `mem`, are written here and the
   * caller applies the same amounts in memory (as turnInQuest does).
   */
  claimCamp(
    characterId: string,
    mem: { level: number; exp: number; qi: number },
  ): Promise<StoreResult<ClaimResult>> {
    return this.store.tx(characterId, async (tx) => {
      const c = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { campPending: true },
      });
      const pending = parseCampPending(c.campPending);
      if (!pending) return fail("nothing_to_claim");
      const ref = `camp:${pending.logoutAt}-${pending.computedAt}`;
      const after = applyExp(
        { level: mem.level, exp: mem.exp },
        pending.exp,
        this.data.config.exp,
        this.data.config.character.maxLevel,
      );
      await tx.character.update({
        where: { id: characterId },
        data: {
          campPending: Prisma.DbNull,
          level: after.level,
          exp: BigInt(Math.floor(after.exp)),
          qi: BigInt(Math.floor(mem.qi + pending.qi)),
        },
      });
      if (pending.silver > 0) await this.store.addSilver(tx, characterId, pending.silver, "camp_reward", ref);
      for (const it of pending.items) {
        if (!this.data.itemById.has(it.itemId)) continue;
        await this.store.addItem(tx, characterId, it.itemId, it.qty, "camp_reward", ref);
      }
      return ok({ pending, level: after.level, exp: after.exp });
    });
  }

  /** Upgrade the training camp one tier for camp.json tierUpgradeCost[campTier] silver (ledgered). */
  async upgradeCamp(characterId: string): Promise<StoreResult<CampMsg>> {
    try {
      return await this.store.tx(characterId, async (tx) => {
        const c = await tx.character.findUniqueOrThrow({
          where: { id: characterId },
          select: { campTier: true, campPending: true },
        });
        const cost = this.data.camp.tierUpgradeCost[c.campTier];
        if (cost === undefined) return fail("max_tier");
        await this.store.addSilver(tx, characterId, -cost, "camp_upgrade", `tier:${c.campTier + 1}`);
        await tx.character.update({ where: { id: characterId }, data: { campTier: c.campTier + 1 } });
        return ok(this.campMessage(c.campTier + 1, parseCampPending(c.campPending)));
      });
    } catch (err) {
      if (err instanceof InsufficientFunds) return fail("not_enough_silver");
      throw err;
    }
  }

  /** Current camp state (for messages after a failed action). */
  async camp(characterId: string): Promise<CampMsg> {
    const c = await this.store.prisma.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { campTier: true, campPending: true },
    });
    return this.campMessage(c.campTier, parseCampPending(c.campPending));
  }
}
