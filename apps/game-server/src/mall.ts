import { randomUUID } from "node:crypto";
import { Prisma } from "@mk7/db";
import {
  canClaimMonthly,
  limitDays,
  monthlyDaysLeft,
  productOnSale,
  serverDay,
  unitPrice,
  type GameData,
  type MallBuyMsg,
  type MallMsg,
  type MallProduct,
  type MallResultMsg,
  type MonthlyPassView,
  type WalletMsg,
} from "@mk7/shared";
import { InsufficientFunds, type GameStore, type StoreResult, type Tx } from "./store.ts";

/**
 * GAME_SPEC 3.5 — the Item Mall, the monthly package claim and the EXP elixir (phase 7).
 *
 * A purchase is one DB transaction: the client sends only {productId, quantity, idempotencyKey, pay}; the price comes
 * from shop.json here; jade (or bound jade) is taken with a ledger row, the product is delivered, and a ShopPurchase
 * row stores the result under the idempotency key. Same key again → the stored result, nothing charged.
 *
 * Locks: Account then Character (`SELECT … FOR UPDATE`), the same order as the api-server webhook, so purchases of one
 * account (whose limits are per account) are serialised across processes and never deadlock with a top-up. Within a
 * process the GameStore per-character queue also orders them behind bot-time settles.
 */

const DAY = 86_400_000;
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

export interface MallBuyOutcome {
  result: MallResultMsg;
  /** What changed besides the wallet, so the room refreshes the right state. */
  changed: { inventory: boolean; botSeconds: number; barracks: boolean; perks: boolean };
}

export interface ExpBoost {
  until: number;
  multiplier: number;
}

export class MallStore {
  constructor(
    private readonly store: GameStore,
    private readonly data: GameData,
  ) {}

  private get prisma() {
    return this.store.prisma;
  }

  private get shop() {
    return this.data.mall.shop;
  }

  product(id: string): MallProduct | undefined {
    return this.data.mall.productById.get(id);
  }

  /** The bag item is an EXP elixir owned by the character. */
  async isElixir(characterId: string, itemInstanceId: string): Promise<boolean> {
    const it = await this.prisma.itemInstance.findUnique({
      where: { id: itemInstanceId },
      select: { ownerId: true, itemDefId: true },
    });
    return !!it && it.ownerId === characterId && !!this.data.itemById.get(it.itemDefId)?.use?.expBoost;
  }

  async wallet(characterId: string): Promise<WalletMsg> {
    const w = await this.prisma.wallet.findUnique({ where: { characterId } });
    return { jade: Number(w?.jade ?? 0n), boundJade: Number(w?.boundJade ?? 0n) };
  }

  /** Units of `p` bought by the account in the product's current limit period. */
  private async boughtInPeriod(db: Tx, accountId: string, p: MallProduct, today: string): Promise<number> {
    if (!p.limit) return 0;
    const days = limitDays(p.limit.period, today);
    const agg = await db.shopPurchase.aggregate({
      where: { accountId, productId: p.id, ...(days ? { day: { in: days } } : {}) },
      _sum: { qty: true },
    });
    return agg._sum.qty ?? 0;
  }

  monthlyView(
    pass: { startDay: string; endDay: string; boundJadePerDay: number; lastClaimDay: string | null } | null,
    now: number,
  ): MonthlyPassView | null {
    if (!pass) return null;
    const today = serverDay(now, this.data.mall.topup.timezone);
    return {
      startDay: pass.startDay,
      endDay: pass.endDay,
      boundJadePerDay: pass.boundJadePerDay,
      claimedToday: pass.lastClaimDay === today,
      daysLeft: monthlyDaysLeft(pass, today),
    };
  }

  /** Everything the Item Mall window shows. */
  async state(characterId: string, now: number): Promise<MallMsg> {
    const c = await this.prisma.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { accountId: true },
    });
    const today = serverDay(now, this.shop.timezone);
    const bought: Record<string, number> = {};
    for (const p of this.shop.products)
      if (p.limit) bought[p.id] = await this.boughtInPeriod(this.prisma, c.accountId, p, today);
    const pass = await this.prisma.monthlyPass.findUnique({ where: { characterId } });
    const perks = await this.prisma.characterPerks.findUnique({ where: { characterId } });
    return {
      wallet: await this.wallet(characterId),
      bought,
      monthly: this.monthlyView(pass, now),
      perks: {
        campManualUntil: perks?.campManualUntil?.getTime() ?? null,
        expBoostUntil: perks?.expBoostUntil?.getTime() ?? null,
        bagSlotsBonus: perks?.bagSlotsBonus ?? 0,
      },
      serverDay: today,
      asOf: now,
    };
  }

  /** The stored result for a repeated idempotency key (a different request under the same key is refused). */
  private async replay(
    db: Tx,
    characterId: string,
    m: MallBuyMsg,
  ): Promise<StoreResult<MallBuyOutcome> | null> {
    const prior = await db.shopPurchase.findUnique({
      where: { characterId_idempotencyKey: { characterId, idempotencyKey: m.idempotencyKey } },
    });
    if (!prior) return null;
    if (prior.productId !== m.productId || prior.qty !== m.quantity || prior.currency !== m.pay)
      return fail("idempotency_key_reused");
    const result = { ...(prior.result as unknown as MallResultMsg), replayed: true };
    return ok({ result, changed: { inventory: false, botSeconds: 0, barracks: false, perks: false } });
  }

  async buy(characterId: string, m: MallBuyMsg, now: number): Promise<StoreResult<MallBuyOutcome>> {
    // A key that already bought something answers with that purchase, whatever the catalog says now.
    const early = await this.replay(this.prisma, characterId, m);
    if (early) return early;
    const p = this.data.mall.productById.get(m.productId);
    if (!p) return fail("unknown_product");
    if (!productOnSale(p, now)) return fail("not_on_sale");
    if (m.quantity > this.shop.maxQuantityPerPurchase) return fail("bad_quantity");
    if (m.pay === "bound_jade" && !p.boundJade) return fail("bound_jade_not_accepted");
    try {
      return await this.store.run(characterId, () =>
        this.prisma.$transaction((tx) => this.buyIn(tx, characterId, p, m, now)),
      );
    } catch (err) {
      if (err instanceof InsufficientFunds)
        return fail(m.pay === "jade" ? "not_enough_jade" : "not_enough_bound_jade");
      // Another process inserted the same key first: answer with its result.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const r = await this.replay(this.prisma, characterId, m);
        if (r) return r;
      }
      throw err;
    }
  }

  private async buyIn(
    tx: Tx,
    characterId: string,
    p: MallProduct,
    m: MallBuyMsg,
    now: number,
  ): Promise<StoreResult<MallBuyOutcome>> {
    const owner = await tx.character.findUniqueOrThrow({
      where: { id: characterId },
      select: { accountId: true },
    });
    await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${owner.accountId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Character" WHERE id = ${characterId}::uuid FOR UPDATE`;
    const again = await this.replay(tx, characterId, m);
    if (again) return again;

    const today = serverDay(now, this.shop.timezone);
    if (p.limit && (await this.boughtInPeriod(tx, owner.accountId, p, today)) + m.quantity > p.limit.max)
      return fail("purchase_limit");
    const blocked = await this.effectBlocked(tx, characterId, p, m.quantity);
    if (blocked) return fail(blocked);

    const price = unitPrice(p, now) * m.quantity;
    const purchaseId = randomUUID();
    await this.spend(tx, characterId, m.pay, price, purchaseId);
    const changed = await this.deliver(tx, characterId, p, m.quantity, purchaseId, now);

    const result: MallResultMsg = {
      idempotencyKey: m.idempotencyKey,
      purchaseId,
      productId: p.id,
      quantity: m.quantity,
      pay: m.pay,
      price,
      replayed: false,
    };
    await tx.shopPurchase.create({
      data: {
        id: purchaseId,
        accountId: owner.accountId,
        characterId,
        productId: p.id,
        qty: m.quantity,
        currency: m.pay,
        priceJade: price,
        idempotencyKey: m.idempotencyKey,
        day: today,
        result: { ...result },
      },
    });
    // GAME_SPEC 3.7: purchases are audited.
    await tx.auditLog.create({
      data: {
        actorId: owner.accountId,
        action: "mall.purchase",
        payload: { characterId, purchaseId, productId: p.id, quantity: m.quantity, pay: m.pay, price },
      },
    });
    return ok({ result, changed });
  }

  /** Take jade or bound jade (ledgered); throws InsufficientFunds below zero, which rolls everything back. */
  private async spend(tx: Tx, characterId: string, pay: "jade" | "bound_jade", price: number, ref: string) {
    const d = BigInt(-price);
    const field = pay === "jade" ? "jade" : "boundJade";
    const w = await tx.wallet.upsert({
      where: { characterId },
      create: { characterId, [field]: d },
      update: { [field]: { increment: d } },
    });
    const after = pay === "jade" ? w.jade : w.boundJade;
    if (after < 0n) throw new InsufficientFunds();
    await tx.currencyLedger.create({
      data: {
        characterId,
        currency: pay,
        delta: d,
        balanceAfter: after,
        reason: "mall_purchase",
        refId: ref,
      },
    });
  }

  /** Why the product cannot be delivered (checked before anything is charged), or null. */
  private async effectBlocked(
    tx: Tx,
    characterId: string,
    p: MallProduct,
    qty: number,
  ): Promise<string | null> {
    const e = p.effect;
    if (e.kind === "bot_seconds") {
      const c = await tx.character.findUniqueOrThrow({
        where: { id: characterId },
        select: { botTokensSeconds: true },
      });
      if (c.botTokensSeconds + e.seconds * qty > this.data.bot.maxStoredSeconds) return "bot_time_full";
    } else if (e.kind === "barracks_expand") {
      const b = this.data.followers.config.barracks;
      const acc = await tx.followerAccount.findUnique({ where: { characterId } });
      if ((acc?.barracksCapacity ?? b.start) + b.step * e.steps * qty > b.max) return "barracks_max";
    } else if (e.kind === "general_slots") {
      const g = this.data.followers.config.generalRoster;
      const acc = await tx.followerAccount.findUnique({ where: { characterId } });
      if ((acc?.generalCapacity ?? g.start) + e.slots * qty > g.max) return "general_roster_max";
    } else if (e.kind === "bag_slots") {
      const perks = await tx.characterPerks.findUnique({ where: { characterId } });
      if ((perks?.bagSlotsBonus ?? 0) + e.slots * qty > this.shop.maxBagSlotsBonus) return "bag_slots_max";
    }
    return null;
  }

  private async deliver(
    tx: Tx,
    characterId: string,
    p: MallProduct,
    qty: number,
    ref: string,
    now: number,
  ): Promise<MallBuyOutcome["changed"]> {
    const changed = { inventory: false, botSeconds: 0, barracks: false, perks: false };
    const e = p.effect;
    switch (e.kind) {
      case "item":
        // TODO(phase 8): items bought with bound jade become bound (untradeable) once the market exists.
        await this.store.addItem(tx, characterId, e.itemId, e.qty * qty, "mall_purchase", ref);
        changed.inventory = true;
        break;
      case "bot_seconds": {
        const r = await this.store.addBotSeconds(tx, characterId, e.seconds * qty, "mall_purchase", ref);
        changed.botSeconds = r.applied;
        break;
      }
      case "camp_manual": {
        const perks = await tx.characterPerks.findUnique({ where: { characterId } });
        const from = Math.max(now, perks?.campManualUntil?.getTime() ?? 0);
        const until = new Date(from + e.days * qty * DAY);
        await tx.characterPerks.upsert({
          where: { characterId },
          create: { characterId, campManualUntil: until },
          update: { campManualUntil: until },
        });
        changed.perks = true;
        break;
      }
      case "barracks_expand": {
        const b = this.data.followers.config.barracks;
        const acc = await tx.followerAccount.upsert({
          where: { characterId },
          create: {
            characterId,
            barracksCapacity: b.start,
            generalCapacity: this.data.followers.config.generalRoster.start,
          },
          update: {},
        });
        await tx.followerAccount.update({
          where: { characterId },
          data: { barracksCapacity: acc.barracksCapacity + b.step * e.steps * qty },
        });
        changed.barracks = true;
        break;
      }
      case "general_slots": {
        const acc = await tx.followerAccount.upsert({
          where: { characterId },
          create: {
            characterId,
            barracksCapacity: this.data.followers.config.barracks.start,
            generalCapacity: this.data.followers.config.generalRoster.start,
          },
          update: {},
        });
        await tx.followerAccount.update({
          where: { characterId },
          data: { generalCapacity: acc.generalCapacity + e.slots * qty },
        });
        changed.barracks = true;
        break;
      }
      case "bag_slots":
        await tx.characterPerks.upsert({
          where: { characterId },
          create: { characterId, bagSlotsBonus: e.slots * qty },
          update: { bagSlotsBonus: { increment: e.slots * qty } },
        });
        changed.inventory = true;
        changed.perks = true;
        break;
    }
    return changed;
  }

  /**
   * เบี้ยหวัดขุนนาง: today's bound jade, once per server day, only while the package runs (one transaction with the
   * character row locked, so repeated or concurrent claims grant once).
   */
  claimMonthly(characterId: string, now: number): Promise<StoreResult<{ amount: number; day: string }>> {
    return this.store.tx(characterId, async (tx) => {
      const today = serverDay(now, this.data.mall.topup.timezone);
      const pass = await tx.monthlyPass.findUnique({ where: { characterId } });
      const check = canClaimMonthly(pass, today);
      if (!check.ok) return fail(check.reason);
      const amount = pass!.boundJadePerDay;
      await tx.monthlyPass.update({ where: { characterId }, data: { lastClaimDay: today } });
      const w = await tx.wallet.upsert({
        where: { characterId },
        create: { characterId, boundJade: BigInt(amount) },
        update: { boundJade: { increment: BigInt(amount) } },
      });
      await tx.currencyLedger.create({
        data: {
          characterId,
          currency: "bound_jade",
          delta: BigInt(amount),
          balanceAfter: w.boundJade,
          reason: "monthly_stipend",
          refId: `monthly:${today}`,
        },
      });
      return ok({ amount, day: today });
    });
  }

  /**
   * An EXP elixir / Insight Pill: one from the bag, and the boost runs by the server clock. One boost at a time: the
   * same multiplier adds its minutes to the running one, a stronger one replaces it (its own minutes from now), and a
   * weaker one is refused while a stronger one runs, so a cheap pill can never stretch a ×10.
   */
  useExpElixir(characterId: string, itemInstanceId: string, now: number): Promise<StoreResult<ExpBoost>> {
    return this.store.tx(characterId, async (tx) => {
      const perks = await tx.characterPerks.findUnique({ where: { characterId } });
      const running = perks?.expBoostUntil && perks.expBoostUntil.getTime() > now ? perks : null;
      // A weaker pill is refused before it is taken from the bag.
      const used = await this.store.consumeIn(tx, characterId, itemInstanceId, 1, "use_item", (def) => {
        const b = def.use?.expBoost;
        if (!b) return "not_usable";
        return running && running.expBoostMultiplier > b.multiplier ? "boost_stronger_active" : null;
      });
      if (!used.ok) return used;
      const boost = used.value.use!.expBoost!;
      const extend = running && running.expBoostMultiplier === boost.multiplier;
      const until = (extend ? running.expBoostUntil!.getTime() : now) + boost.minutes * 60_000;
      const multiplier = boost.multiplier;
      await tx.characterPerks.upsert({
        where: { characterId },
        create: { characterId, expBoostUntil: new Date(until), expBoostMultiplier: multiplier },
        update: { expBoostUntil: new Date(until), expBoostMultiplier: multiplier },
      });
      return ok({ until, multiplier });
    });
  }

  async expBoost(characterId: string): Promise<ExpBoost | null> {
    const perks = await this.prisma.characterPerks.findUnique({ where: { characterId } });
    if (!perks?.expBoostUntil) return null;
    return { until: perks.expBoostUntil.getTime(), multiplier: perks.expBoostMultiplier };
  }
}
