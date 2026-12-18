import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PaymentOrderView, TopupCatalog } from "@mk7/shared";
import { loadEnv } from "../src/env.ts";
import { MockPaymentProvider } from "../src/payments/mock.ts";
import { bearer, makeApp, register, testEnv } from "./setup.ts";

/**
 * Phase 7 pass criteria (GAME_SPEC 12): the same webhook 10 times grants jade once, a webhook with a wrong signature
 * is rejected; plus the first top-up bonus (once per account), the monthly package purchase and the mock flow.
 */
let ctx: Awaited<ReturnType<typeof makeApp>>;
let token: string;
let accountId: string;
let characterId: string;

async function makeCharacter(tok: string, name: string) {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/characters",
    headers: bearer(tok),
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
}

beforeEach(async () => {
  ctx = await makeApp();
  token = (await register(ctx.app)).accessToken;
  characterId = await makeCharacter(token, "Payer");
  accountId = (await ctx.prisma.character.findUniqueOrThrow({ where: { id: characterId } })).accountId;
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});

async function order(packageId = "jade_60", tok = token, charId = characterId): Promise<PaymentOrderView> {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/payments/orders",
    headers: bearer(tok),
    payload: { packageId, characterId: charId },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

function webhook(signed: { body: string; headers: Record<string, string> }) {
  return ctx.app.inject({
    method: "POST",
    url: "/payments/webhook/mock",
    headers: signed.headers,
    payload: signed.body,
  });
}

const paid = (o: PaymentOrderView, extra: { eventId?: string; transactionId?: string } = {}) =>
  ctx.provider.signEvent({
    type: "payment.succeeded",
    orderId: o.id,
    amount: o.amount,
    currency: o.currency,
    ...extra,
  });

const jadeOf = async (id = characterId) =>
  (await ctx.prisma.wallet.findUnique({ where: { characterId: id } }))?.jade ?? 0n;
const jadeLedger = (id = characterId) =>
  ctx.prisma.currencyLedger.findMany({
    where: { characterId: id, currency: "jade" },
    orderBy: { createdAt: "asc" },
  });

describe("orders", () => {
  it("lists packages from topup.json and the first top-up offer", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/payments/packages", headers: bearer(token) });
    const cat = res.json() as TopupCatalog;
    expect(cat.packages.map((p) => p.id)).toContain("monthly_stipend");
    expect(cat).toMatchObject({
      currency: "THB",
      firstTopupBonusAvailable: true,
      enabled: true,
      mockPayments: true,
    });
  });

  it("prices the order on the server and refuses unknown packages or someone else's character", async () => {
    const o = await order("jade_300");
    const pkg = ctx.data.mall.packageById.get("jade_300")!;
    expect(o).toMatchObject({ status: "PENDING", amount: pkg.amount, currency: "THB", characterId });
    const bad = await ctx.app.inject({
      method: "POST",
      url: "/payments/orders",
      headers: bearer(token),
      payload: { packageId: "jade_999999", characterId },
    });
    expect(bad.json()).toMatchObject({ error: "unknown_package" });
    const other = (await register(ctx.app, "other@example.com")).accessToken;
    const otherChar = await makeCharacter(other, "Other");
    const res = await ctx.app.inject({
      method: "POST",
      url: "/payments/orders",
      headers: bearer(token),
      payload: { packageId: "jade_60", characterId: otherChar },
    });
    expect(res.statusCode).toBe(404);
    // Unauthenticated clients cannot create orders, and the amount is never read from the body.
    const anon = await ctx.app.inject({
      method: "POST",
      url: "/payments/orders",
      payload: { packageId: "jade_60" },
    });
    expect(anon.statusCode).toBe(401);
  });

  it("limits open orders per account", async () => {
    for (let i = 0; i < ctx.data.mall.topup.maxPendingOrders; i++) await order();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/payments/orders",
      headers: bearer(token),
      payload: { packageId: "jade_60", characterId },
    });
    expect(res.statusCode).toBe(429);
  });

  it("only the owner can read an order", async () => {
    const o = await order();
    const other = (await register(ctx.app, "other@example.com")).accessToken;
    const res = await ctx.app.inject({
      method: "GET",
      url: `/payments/orders/${o.id}`,
      headers: bearer(other),
    });
    expect(res.statusCode).toBe(404);
    const mine = await ctx.app.inject({
      method: "GET",
      url: `/payments/orders/${o.id}`,
      headers: bearer(token),
    });
    expect(mine.json()).toMatchObject({ id: o.id, status: "PENDING" });
  });
});

describe("webhook: exactly once", () => {
  it("credits jade (with the first top-up x2) in one transaction with ledger rows, and notifies the game", async () => {
    const o = await order("jade_60");
    const res = await webhook(paid(o));
    expect(res.json()).toEqual({ ok: true, result: "credited" });
    expect(await jadeOf()).toBe(120n);
    const rows = await jadeLedger();
    expect(rows.map((r) => [r.reason, r.delta, r.balanceAfter, r.refId])).toEqual([
      ["topup", 60n, 60n, o.id],
      ["topup_first_bonus", 60n, 120n, o.id],
    ]);
    const saved = await ctx.prisma.paymentOrder.findUniqueOrThrow({ where: { id: o.id } });
    expect(saved).toMatchObject({ status: "PAID", jadeGranted: 120, bonusJade: 60, firstTopup: true });
    expect(ctx.notifier.events).toEqual([
      {
        characterId,
        kind: "topup",
        orderId: o.id,
        packageId: "jade_60",
        jade: 60,
        bonusJade: 60,
        monthly: false,
      },
    ]);
  });

  it("the same webhook sent 10 times grants jade once", async () => {
    const o = await order("jade_300");
    const signed = paid(o);
    const results = [];
    for (let i = 0; i < 10; i++) results.push((await webhook(signed)).json().result);
    expect(results).toEqual(["credited", ...Array(9).fill("duplicate")]);
    expect(await jadeOf()).toBe(600n);
    expect(await jadeLedger()).toHaveLength(2);
    expect(ctx.notifier.events).toHaveLength(1);
  });

  it("10 copies arriving concurrently grant jade once", async () => {
    const o = await order("jade_980");
    const signed = paid(o);
    const res = await Promise.all(Array.from({ length: 10 }, () => webhook(signed)));
    expect(res.every((r) => r.statusCode === 200)).toBe(true);
    const results = res.map((r) => r.json().result as string);
    expect(results.filter((r) => r === "credited")).toHaveLength(1);
    expect(results.filter((r) => r === "duplicate")).toHaveLength(9);
    expect(await jadeOf()).toBe(1960n);
    expect(await jadeLedger()).toHaveLength(2);
    expect(ctx.notifier.events).toHaveLength(1);
  });

  it("10 different events for the same payment (concurrent retries with new event ids) still credit once", async () => {
    const o = await order("jade_60");
    const res = await Promise.all(
      Array.from({ length: 10 }, (_, i) => webhook(paid(o, { eventId: `evt_retry_${i}` }))),
    );
    expect(res.map((r) => r.json().result).filter((r) => r === "credited")).toHaveLength(1);
    expect(await jadeOf()).toBe(120n);
  });

  it("one provider transaction can never pay two orders", async () => {
    const a = await order("jade_60");
    const b = await order("jade_60");
    expect((await webhook(paid(a, { transactionId: "txn_same" }))).json().result).toBe("credited");
    expect((await webhook(paid(b, { transactionId: "txn_same" }))).json().result).toBe("duplicate");
    expect(await jadeOf()).toBe(120n);
    expect((await ctx.prisma.paymentOrder.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("PENDING");
  });

  it("an amount or currency that does not match the order credits nothing", async () => {
    const o = await order("jade_6480");
    const res = await webhook(
      ctx.provider.signEvent({ type: "payment.succeeded", orderId: o.id, amount: 100, currency: "THB" }),
    );
    expect(res.json()).toEqual({ ok: true, result: "mismatch" });
    expect(await jadeOf()).toBe(0n);
    expect(await ctx.prisma.paymentOrder.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({
      status: "FAILED",
      failReason: "amount_mismatch",
    });
    // A correct webhook afterwards does not resurrect the failed order.
    expect((await webhook(paid(o))).json().result).toBe("ignored");
    expect(await jadeOf()).toBe(0n);
  });

  it("an unknown order is answered 404", async () => {
    const res = await webhook(
      ctx.provider.signEvent({
        type: "payment.succeeded",
        orderId: crypto.randomUUID(),
        amount: 3500,
        currency: "THB",
      }),
    );
    expect(res.statusCode).toBe(404);
  });

  it("a failed payment marks the order and grants nothing", async () => {
    const o = await order();
    const res = await webhook(
      ctx.provider.signEvent({
        type: "payment.failed",
        orderId: o.id,
        amount: o.amount,
        currency: o.currency,
      }),
    );
    expect(res.json().result).toBe("failed");
    expect(await jadeOf()).toBe(0n);
  });
});

describe("webhook: signature", () => {
  it("rejects a wrong signature, a tampered body, a missing signature and a stale or missing timestamp", async () => {
    const o = await order("jade_60");
    const good = paid(o);
    const sig = good.headers["x-mk7-signature"]!;
    const t = /t=(\d+)/.exec(sig)![1]!;
    const forged = new MockPaymentProvider({
      secret: "a-completely-different-secret-of-enough-length",
      nodeEnv: "test",
      toleranceSeconds: 300,
    }).signEvent({ type: "payment.succeeded", orderId: o.id, amount: o.amount, currency: o.currency });
    const cases: { name: string; headers: Record<string, string>; body: string; reason: string }[] = [
      { name: "other secret", headers: forged.headers, body: forged.body, reason: "bad_signature" },
      {
        name: "flipped digit",
        headers: {
          ...good.headers,
          "x-mk7-signature": sig.replace(/v1=(.)/, (_, c: string) => `v1=${c === "0" ? "1" : "0"}`),
        },
        body: good.body,
        reason: "bad_signature",
      },
      {
        name: "tampered body",
        headers: good.headers,
        body: good.body.replace('"amount":3500', '"amount":3501'),
        reason: "bad_signature",
      },
      {
        name: "short signature",
        headers: { ...good.headers, "x-mk7-signature": `t=${t},v1=abcd` },
        body: good.body,
        reason: "bad_signature",
      },
      {
        name: "no header",
        headers: { "content-type": "application/json" },
        body: good.body,
        reason: "missing_signature",
      },
      {
        name: "no timestamp",
        headers: { ...good.headers, "x-mk7-signature": sig.replace(/t=\d+,/, "") },
        body: good.body,
        reason: "missing_timestamp",
      },
      {
        name: "stale",
        ...ctx.provider.signEvent(
          { type: "payment.succeeded", orderId: o.id, amount: o.amount, currency: o.currency },
          Date.now() - 10 * 60_000,
        ),
        reason: "stale_timestamp",
      },
      {
        name: "from the future",
        ...ctx.provider.signEvent(
          { type: "payment.succeeded", orderId: o.id, amount: o.amount, currency: o.currency },
          Date.now() + 10 * 60_000,
        ),
        reason: "stale_timestamp",
      },
    ];
    for (const c of cases) {
      const res = await webhook({ headers: c.headers, body: c.body });
      expect([c.name, res.statusCode, res.json()]).toEqual([
        c.name,
        401,
        { error: "invalid_signature", reason: c.reason },
      ]);
    }
    expect(await jadeOf()).toBe(0n);
    expect((await ctx.prisma.paymentOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PENDING");
    const rejected = await ctx.prisma.auditLog.count({ where: { action: "payment.webhook_rejected" } });
    expect(rejected).toBe(cases.length);
    // The genuine webhook still works afterwards.
    expect((await webhook(good)).json().result).toBe("credited");
  });

  it("a webhook for another provider name is not found", async () => {
    const o = await order();
    const s = paid(o);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/payments/webhook/stripe",
      headers: s.headers,
      payload: s.body,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("first top-up bonus", () => {
  it("is granted once per account, also across characters and concurrent payments", async () => {
    const second = await makeCharacter(token, "Alt");
    const a = await order("jade_60");
    const b = await order("jade_300", token, second);
    const c = await order("jade_60");
    const res = await Promise.all([webhook(paid(a)), webhook(paid(b)), webhook(paid(c))]);
    expect(res.map((r) => r.json().result)).toEqual(["credited", "credited", "credited"]);
    const orders = await ctx.prisma.paymentOrder.findMany({ where: { accountId } });
    expect(orders.filter((o) => o.firstTopup)).toHaveLength(1);
    expect(orders.reduce((s, o) => s + o.bonusJade, 0)).toBe(
      orders.find((o) => o.firstTopup)!.jadeGranted / 2,
    );
    const total = (await jadeOf()) + (await jadeOf(second));
    expect(total).toBe(BigInt(60 + 300 + 60 + orders.find((o) => o.firstTopup)!.bonusJade));
    const cat = await ctx.app.inject({ method: "GET", url: "/payments/packages", headers: bearer(token) });
    expect(cat.json().firstTopupBonusAvailable).toBe(false);
  });

  it("is not used up by the monthly package", async () => {
    const m = await order("monthly_stipend");
    await webhook(paid(m));
    const j = await order("jade_60");
    await webhook(paid(j));
    expect(await jadeOf()).toBe(120n);
  });
});

describe("monthly package purchase", () => {
  it("starts on today's server day for 30 days and a second purchase extends it", async () => {
    const m = await order("monthly_stipend");
    expect((await webhook(paid(m))).json().result).toBe("credited");
    const pass = await ctx.prisma.monthlyPass.findUniqueOrThrow({ where: { characterId } });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const end = new Date(Date.parse(`${today}T00:00:00Z`) + 29 * 86_400_000).toISOString().slice(0, 10);
    expect(pass).toMatchObject({ startDay: today, endDay: end, boundJadePerDay: 100, lastClaimDay: null });
    expect(ctx.notifier.events[0]).toMatchObject({ monthly: true, jade: 0 });
    const again = await order("monthly_stipend");
    await webhook(paid(again));
    const extended = await ctx.prisma.monthlyPass.findUniqueOrThrow({ where: { characterId } });
    expect(extended.startDay).toBe(today);
    expect(Date.parse(extended.endDay) - Date.parse(end)).toBe(30 * 86_400_000);
  });
});

describe("refunds", () => {
  it("take the credited jade back, even below zero", async () => {
    const o = await order("jade_60");
    await webhook(paid(o));
    await ctx.prisma.wallet.update({ where: { characterId }, data: { jade: 20n } });
    const refund = ctx.provider.signEvent({
      type: "payment.refunded",
      orderId: o.id,
      amount: o.amount,
      currency: o.currency,
    });
    expect((await webhook(refund)).json().result).toBe("refunded");
    expect((await webhook(refund)).json().result).toBe("duplicate");
    expect(await jadeOf()).toBe(-100n);
    const last = (await jadeLedger()).at(-1)!;
    expect(last).toMatchObject({ reason: "topup_refund", delta: -120n, balanceAfter: -100n });
  });
});

describe("mock provider (dev)", () => {
  it("simulates a completed payment through the signed webhook route, only for the order's owner", async () => {
    const o = await order("jade_60");
    const other = (await register(ctx.app, "other@example.com")).accessToken;
    const denied = await ctx.app.inject({
      method: "POST",
      url: `/payments/mock/orders/${o.id}/complete`,
      headers: bearer(other),
    });
    expect(denied.statusCode).toBe(404);
    const res = await ctx.app.inject({
      method: "POST",
      url: `/payments/mock/orders/${o.id}/complete`,
      headers: bearer(token),
    });
    expect(res.json()).toEqual({ ok: true, result: "credited" });
    const again = await ctx.app.inject({
      method: "POST",
      url: `/payments/mock/orders/${o.id}/complete`,
      headers: bearer(token),
    });
    expect(again.json()).toEqual({ ok: true, result: "duplicate" });
    expect(await jadeOf()).toBe(120n);
    const view = await ctx.app.inject({
      method: "GET",
      url: `/payments/orders/${o.id}`,
      headers: bearer(token),
    });
    expect(view.json()).toMatchObject({ status: "PAID", jadeGranted: 120, bonusJade: 60 });
  });

  it("cannot be enabled in production", () => {
    expect(
      () => new MockPaymentProvider({ secret: "x".repeat(40), nodeEnv: "production", toleranceSeconds: 300 }),
    ).toThrow(/production/);
    const base = {
      DATABASE_URL: "postgres://x",
      JWT_SECRET: testEnv.JWT_SECRET,
      PAYMENT_PROVIDER: "mock",
      MOCK_PAYMENT_WEBHOOK_SECRET: "y".repeat(40),
    };
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(/not allowed/);
    expect(() =>
      loadEnv({ ...base, NODE_ENV: "development", MOCK_PAYMENT_WEBHOOK_SECRET: undefined }),
    ).toThrow();
    expect(loadEnv({ ...base, NODE_ENV: "development" }).PAYMENT_PROVIDER).toBe("mock");
    expect(loadEnv({ DATABASE_URL: "postgres://x", JWT_SECRET: testEnv.JWT_SECRET }).PAYMENT_PROVIDER).toBe(
      "none",
    );
  });
});
