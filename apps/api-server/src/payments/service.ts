import { Prisma, type PaymentOrder, type PrismaClient } from "@mk7/db";
import {
  addDays,
  extendMonthly,
  serverDay,
  topupCredit,
  type CreatePaymentOrderBody,
  type GameData,
  type PaymentOrderView,
  type TopupCatalog,
  type WalletEvent,
} from "@mk7/shared";
import { audit } from "../audit.ts";
import { HttpError } from "../http.ts";
import type { WalletNotifier } from "./notify.ts";
import type { PaymentEvent, PaymentProvider } from "./provider.ts";

type Tx = Prisma.TransactionClient;

/** What happened to a verified webhook. Every outcome but "unknown_order" is answered 200 so the provider stops. */
export type WebhookOutcome =
  "credited" | "duplicate" | "failed" | "refunded" | "ignored" | "mismatch" | "unknown_order";

export function orderView(o: PaymentOrder, checkoutUrl: string | null = null): PaymentOrderView {
  return {
    id: o.id,
    packageId: o.packageId,
    characterId: o.characterId ?? "",
    amount: o.amount,
    currency: o.currency,
    status: o.status,
    jadeGranted: o.jadeGranted,
    bonusJade: o.bonusJade,
    checkoutUrl,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
  };
}

/**
 * GAME_SPEC 3.6 top-up: orders priced from topup.json on the server, jade credited only from a verified webhook.
 *
 * Exactly-once crediting: the webhook locks the order row (`SELECT … FOR UPDATE`) and credits only a PENDING order,
 * in the same transaction that writes PAID, the unique providerTxnId, the wallet and its ledger rows. Ten copies of
 * one webhook — sequential or concurrent — therefore credit once. Lock order is PaymentOrder → Account → Character
 * (the Item Mall takes Account → Character), so the two never deadlock.
 */
export class PaymentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly data: GameData,
    readonly provider: PaymentProvider | null,
    private readonly notifier: WalletNotifier,
    private readonly serverId: string,
    private readonly now: () => number = Date.now,
    private readonly log: (msg: string, extra?: Record<string, unknown>) => void = () => {},
  ) {}

  private get cfg() {
    return this.data.mall.topup;
  }

  private requireProvider(): PaymentProvider {
    if (!this.provider) throw new HttpError(503, "payments_disabled");
    return this.provider;
  }

  async catalog(accountId: string, mockPayments: boolean): Promise<TopupCatalog> {
    const used = await this.prisma.paymentOrder.count({ where: { accountId, firstTopup: true } });
    return {
      currency: this.cfg.currency,
      packages: this.cfg.packages,
      firstTopupBonusAvailable: used === 0,
      firstTopupMultiplier: this.cfg.firstTopup.multiplier,
      enabled: !!this.provider,
      mockPayments,
    };
  }

  async createOrder(accountId: string, body: CreatePaymentOrderBody, ip: string): Promise<PaymentOrderView> {
    const provider = this.requireProvider();
    const pkg = this.data.mall.packageById.get(body.packageId);
    if (!pkg) throw new HttpError(400, "unknown_package");
    const account = await this.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    if (this.cfg.requireVerifiedEmail && !account.emailVerified)
      throw new HttpError(403, "email_not_verified");
    const character = await this.prisma.character.findFirst({
      where: { id: body.characterId, accountId, serverId: this.serverId },
      select: { id: true },
    });
    if (!character) throw new HttpError(404, "character_not_found");
    const since = new Date(this.now() - this.cfg.orderTtlMinutes * 60_000);
    const pending = await this.prisma.paymentOrder.count({
      where: { accountId, status: "PENDING", createdAt: { gte: since } },
    });
    if (pending >= this.cfg.maxPendingOrders) throw new HttpError(429, "too_many_pending_orders");
    // Price and currency come from the server's config, never from the client (GAME_SPEC 3.6 step 2).
    const order = await this.prisma.paymentOrder.create({
      data: {
        accountId,
        characterId: character.id,
        packageId: pkg.id,
        amount: pkg.amount,
        currency: this.cfg.currency,
        provider: provider.name,
      },
    });
    const session = await provider.createCheckout({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      description: `My Kingdom 7 ${pkg.id}`,
    });
    const saved = await this.prisma.paymentOrder.update({
      where: { id: order.id },
      data: { providerRef: session.providerRef },
    });
    await audit(this.prisma, {
      actorId: accountId,
      action: "payment.order_created",
      payload: { orderId: order.id, packageId: pkg.id, amount: pkg.amount, characterId: character.id },
      ip,
    });
    return orderView(saved, session.checkoutUrl);
  }

  async getOrder(accountId: string, id: string): Promise<PaymentOrder> {
    const o = await this.prisma.paymentOrder.findFirst({ where: { id, accountId } });
    if (!o) throw new HttpError(404, "order_not_found");
    return o;
  }

  /** Apply a verified webhook event. Safe to call any number of times, concurrently, for the same event. */
  async handleEvent(ev: PaymentEvent, ip?: string): Promise<WebhookOutcome> {
    let notify: WalletEvent | null = null;
    let outcome: WebhookOutcome;
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "PaymentOrder" WHERE id = ${ev.orderId}::uuid FOR UPDATE`;
        if (!locked.length) return "unknown_order" as const;
        const order = await tx.paymentOrder.findUniqueOrThrow({ where: { id: ev.orderId } });
        if (order.provider !== this.provider?.name)
          return this.reject(tx, order, ev, "provider_mismatch", ip);
        if (ev.type === "payment.succeeded") {
          const r = await this.credit(tx, order, ev, ip);
          notify = r.notify;
          return r.outcome;
        }
        if (ev.type === "payment.failed") {
          if (order.status !== "PENDING") return "ignored" as const;
          await tx.paymentOrder.update({
            where: { id: order.id },
            data: { status: "FAILED", failReason: "provider_failed" },
          });
          await audit(tx, {
            actorId: order.accountId,
            action: "payment.failed",
            payload: { orderId: order.id },
          });
          return "failed" as const;
        }
        const r = await this.refund(tx, order, ev, ip);
        notify = r.notify;
        return r.outcome;
      });
    } catch (err) {
      // Another order already holds this provider transaction id: the same payment can never pay twice.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        await audit(this.prisma, {
          actorId: null,
          action: "payment.duplicate_txn",
          payload: { orderId: ev.orderId, providerTxnId: ev.providerTxnId },
          ip,
        });
        return "duplicate";
      }
      throw err;
    }
    if (notify)
      await this.notifier
        .publish(notify)
        .catch((err: unknown) => this.log("wallet notify failed", { err: String(err) }));
    return outcome;
  }

  private async reject(tx: Tx, order: PaymentOrder, ev: PaymentEvent, reason: string, ip?: string) {
    await audit(tx, {
      actorId: order.accountId,
      action: "payment.mismatch",
      payload: { orderId: order.id, reason, amount: ev.amount, currency: ev.currency, eventId: ev.eventId },
      ip,
    });
    if (order.status === "PENDING")
      await tx.paymentOrder.update({
        where: { id: order.id },
        data: { status: "FAILED", failReason: reason },
      });
    return "mismatch" as const;
  }

  private async lockOwner(tx: Tx, accountId: string, characterId: string) {
    await tx.$queryRaw`SELECT id FROM "Account" WHERE id = ${accountId}::uuid FOR UPDATE`;
    const c = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Character" WHERE id = ${characterId}::uuid FOR UPDATE`;
    return c.length > 0;
  }

  private async ledger(
    tx: Tx,
    characterId: string,
    delta: number,
    after: bigint,
    reason: string,
    refId: string,
  ) {
    await tx.currencyLedger.create({
      data: { characterId, currency: "jade", delta: BigInt(delta), balanceAfter: after, reason, refId },
    });
  }

  private async credit(
    tx: Tx,
    order: PaymentOrder,
    ev: PaymentEvent,
    ip?: string,
  ): Promise<{ outcome: WebhookOutcome; notify: WalletEvent | null }> {
    if (order.status !== "PENDING") {
      if (order.providerTxnId !== ev.providerTxnId)
        await audit(tx, {
          actorId: order.accountId,
          action: "payment.second_payment",
          payload: { orderId: order.id, providerTxnId: ev.providerTxnId, status: order.status },
          ip,
        });
      return { outcome: order.status === "FAILED" ? "ignored" : "duplicate", notify: null };
    }
    // GAME_SPEC 3.6 step 4: the paid amount and currency must match the order exactly.
    if (ev.amount !== order.amount || ev.currency !== order.currency)
      return { outcome: await this.reject(tx, order, ev, "amount_mismatch", ip), notify: null };
    const pkg = this.data.mall.packageById.get(order.packageId);
    if (!pkg) return { outcome: await this.reject(tx, order, ev, "unknown_package", ip), notify: null };
    if (!order.characterId || !(await this.lockOwner(tx, order.accountId, order.characterId)))
      return { outcome: await this.reject(tx, order, ev, "character_deleted", ip), notify: null };
    const characterId = order.characterId;
    const firstUsed =
      (await tx.paymentOrder.count({ where: { accountId: order.accountId, firstTopup: true } })) > 0;
    const c = topupCredit(pkg, this.cfg, firstUsed);
    await tx.paymentOrder.update({
      where: { id: order.id },
      data: {
        status: "PAID",
        providerTxnId: ev.providerTxnId,
        paidAt: new Date(this.now()),
        jadeGranted: c.jade + c.bonusJade,
        bonusJade: c.bonusJade,
        firstTopup: c.firstTopup,
      },
    });
    if (c.jade + c.bonusJade > 0) {
      const w = await tx.wallet.upsert({
        where: { characterId },
        create: { characterId, jade: BigInt(c.jade + c.bonusJade) },
        update: { jade: { increment: BigInt(c.jade + c.bonusJade) } },
      });
      if (c.jade > 0)
        await this.ledger(tx, characterId, c.jade, w.jade - BigInt(c.bonusJade), "topup", order.id);
      if (c.bonusJade > 0)
        await this.ledger(tx, characterId, c.bonusJade, w.jade, "topup_first_bonus", order.id);
    }
    if (pkg.monthly) {
      const today = serverDay(this.now(), this.cfg.timezone);
      const cur = await tx.monthlyPass.findUnique({ where: { characterId } });
      const next = extendMonthly(cur, today, pkg.monthly.days);
      await tx.monthlyPass.upsert({
        where: { characterId },
        create: { characterId, ...next, boundJadePerDay: pkg.monthly.boundJadePerDay },
        update: { ...next, boundJadePerDay: pkg.monthly.boundJadePerDay },
      });
    }
    await audit(tx, {
      actorId: order.accountId,
      action: "payment.paid",
      payload: {
        orderId: order.id,
        packageId: pkg.id,
        characterId,
        jade: c.jade,
        bonusJade: c.bonusJade,
        providerTxnId: ev.providerTxnId,
        eventId: ev.eventId,
      },
      ip,
    });
    return {
      outcome: "credited",
      notify: {
        characterId,
        kind: "topup",
        orderId: order.id,
        packageId: pkg.id,
        jade: c.jade,
        bonusJade: c.bonusJade,
        monthly: !!pkg.monthly,
      },
    };
  }

  /**
   * Refund / chargeback (GAME_SPEC 3.6): the credited jade is taken back even if that leaves the balance negative
   * (a negative balance blocks every jade purchase); a monthly package loses its days.
   * TODO(GAME_SPEC 3.6): further restrictions for accounts with a negative balance (trading, phase 8).
   */
  private async refund(
    tx: Tx,
    order: PaymentOrder,
    ev: PaymentEvent,
    ip?: string,
  ): Promise<{ outcome: WebhookOutcome; notify: WalletEvent | null }> {
    if (order.status !== "PAID")
      return { outcome: order.status === "REFUNDED" ? "duplicate" : "ignored", notify: null };
    await tx.paymentOrder.update({
      where: { id: order.id },
      data: { status: "REFUNDED", refundedAt: new Date(this.now()) },
    });
    const characterId = order.characterId;
    if (characterId && (await this.lockOwner(tx, order.accountId, characterId))) {
      if (order.jadeGranted > 0) {
        const w = await tx.wallet.upsert({
          where: { characterId },
          create: { characterId, jade: BigInt(-order.jadeGranted) },
          update: { jade: { decrement: BigInt(order.jadeGranted) } },
        });
        await this.ledger(tx, characterId, -order.jadeGranted, w.jade, "topup_refund", order.id);
      }
      const pkg = this.data.mall.packageById.get(order.packageId);
      if (pkg?.monthly) {
        const pass = await tx.monthlyPass.findUnique({ where: { characterId } });
        if (pass) {
          // Take this package's days off the end (days already claimed are not clawed back).
          const yesterday = addDays(serverDay(this.now(), this.cfg.timezone), -1);
          const shortened = addDays(pass.endDay, -pkg.monthly.days);
          const endDay = shortened > yesterday ? shortened : yesterday;
          if (endDay < pass.endDay) await tx.monthlyPass.update({ where: { characterId }, data: { endDay } });
        }
      }
    }
    await audit(tx, {
      actorId: order.accountId,
      action: "payment.refunded",
      payload: { orderId: order.id, jade: order.jadeGranted, eventId: ev.eventId },
      ip,
    });
    return {
      outcome: "refunded",
      notify: characterId
        ? {
            characterId,
            kind: "refund",
            orderId: order.id,
            packageId: order.packageId,
            jade: -order.jadeGranted,
            bonusJade: 0,
            monthly: false,
          }
        : null,
    };
  }
}
