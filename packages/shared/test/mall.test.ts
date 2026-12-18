import { describe, expect, it } from "vitest";
import {
  addDays,
  canClaimMonthly,
  discountPercent,
  extendMonthly,
  gameData,
  limitDays,
  MallBuyMsg,
  monthlyDaysLeft,
  productListed,
  productOnSale,
  topupCredit,
  unitPrice,
  type MallProduct,
} from "../index.ts";

const data = gameData();
const product = (over: Partial<MallProduct>): MallProduct => ({
  id: "p",
  category: "convenience",
  priceJade: 100,
  boundJade: false,
  comingSoon: false,
  effect: { kind: "item", itemId: "summon_ticket", qty: 1 },
  ...over,
});

describe("Item Mall catalog (shop.json, GAME_SPEC 3.5)", () => {
  it("has every category of the spec and only known items", () => {
    expect(data.mall.shop.categories.map((c) => c.id)).toEqual([
      "fashion",
      "mounts",
      "summon",
      "mercenary",
      "convenience",
      "monthly",
    ]);
    for (const p of data.mall.shop.products)
      if (p.effect.kind === "item") expect(data.itemById.has(p.effect.itemId)).toBe(true);
  });

  it("gold promotion tokens are limited to 2 per week", () => {
    expect(data.mall.productById.get("promotion_token_gold")!.limit).toEqual({ max: 2, period: "week" });
  });

  it("top-up packages: first top-up x2, monthly package = bound jade daily for 30 days", () => {
    expect(data.mall.topup.firstTopup.multiplier).toBe(2);
    expect(data.mall.packageById.get("monthly_stipend")!.monthly).toEqual({ days: 30, boundJadePerDay: 100 });
  });
});

describe("prices and sale windows", () => {
  const from = Date.UTC(2027, 0, 1);
  const until = Date.UTC(2027, 0, 15);
  const p = product({
    availableFrom: new Date(from).toISOString(),
    availableUntil: new Date(until).toISOString(),
    discount: { percent: 15 },
  });

  it("is on sale only inside its window, and coming-soon products are listed but not sold", () => {
    expect(productOnSale(p, from - 1)).toBe(false);
    expect(productOnSale(p, from)).toBe(true);
    expect(productOnSale(p, until)).toBe(false);
    const soon = product({ comingSoon: true });
    expect(productOnSale(soon, from)).toBe(false);
    expect(productListed(soon, from)).toBe(true);
    expect(productListed(p, until)).toBe(false);
  });

  it("discounts round up and follow their own window when given", () => {
    expect(unitPrice(p, from)).toBe(85);
    expect(unitPrice(product({ priceJade: 99, discount: { percent: 50 } }), from)).toBe(50);
    const flash = product({
      discount: {
        percent: 50,
        from: new Date(from).toISOString(),
        until: new Date(from + 3_600_000).toISOString(),
      },
    });
    expect(discountPercent(flash, from + 1000)).toBe(50);
    expect(unitPrice(flash, from + 3_600_000)).toBe(100);
  });
});

describe("limit periods", () => {
  it("day = today; week = Monday to Sunday; lifetime = everything", () => {
    expect(limitDays("day", "2026-03-10")).toEqual(["2026-03-10"]);
    // 2026-03-10 is a Tuesday.
    expect(limitDays("week", "2026-03-10")).toEqual([
      "2026-03-09",
      "2026-03-10",
      "2026-03-11",
      "2026-03-12",
      "2026-03-13",
      "2026-03-14",
      "2026-03-15",
    ]);
    expect(limitDays("week", "2026-03-15")![0]).toBe("2026-03-09");
    expect(limitDays("week", "2026-03-16")![0]).toBe("2026-03-16");
    expect(limitDays("lifetime", "2026-03-10")).toBeNull();
  });
});

describe("top-up credit", () => {
  const cfg = data.mall.topup;
  const jade60 = data.mall.packageById.get("jade_60")!;
  const monthly = data.mall.packageById.get("monthly_stipend")!;
  it("doubles the first jade top-up of an account only", () => {
    expect(topupCredit(jade60, cfg, false)).toEqual({ jade: 60, bonusJade: 60, firstTopup: true });
    expect(topupCredit(jade60, cfg, true)).toEqual({ jade: 60, bonusJade: 0, firstTopup: false });
    expect(topupCredit(monthly, cfg, false)).toEqual({ jade: 0, bonusJade: 0, firstTopup: false });
  });
});

describe("monthly package days", () => {
  it("runs 30 server days from purchase and extends from its end", () => {
    expect(extendMonthly(null, "2026-03-10", 30)).toEqual({ startDay: "2026-03-10", endDay: "2026-04-08" });
    expect(extendMonthly({ startDay: "2026-03-10", endDay: "2026-04-08" }, "2026-04-01", 30)).toEqual({
      startDay: "2026-03-10",
      endDay: "2026-05-08",
    });
    // An expired pass starts over.
    expect(extendMonthly({ startDay: "2026-01-01", endDay: "2026-01-30" }, "2026-03-10", 30).startDay).toBe(
      "2026-03-10",
    );
  });

  it("claims once per day, never after the last day", () => {
    const pass = { startDay: "2026-03-10", endDay: "2026-04-08", lastClaimDay: null };
    expect(canClaimMonthly(null, "2026-03-10")).toEqual({ ok: false, reason: "no_monthly" });
    expect(canClaimMonthly(pass, "2026-03-10")).toEqual({ ok: true });
    expect(canClaimMonthly({ ...pass, lastClaimDay: "2026-03-10" }, "2026-03-10")).toMatchObject({
      reason: "monthly_claimed",
    });
    expect(canClaimMonthly(pass, "2026-04-08")).toEqual({ ok: true });
    expect(canClaimMonthly(pass, "2026-04-09")).toMatchObject({ reason: "monthly_expired" });
    expect(monthlyDaysLeft(pass, "2026-03-10")).toBe(30);
    expect(monthlyDaysLeft(pass, "2026-04-09")).toBe(0);
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  });
});

describe("mallBuy message", () => {
  it("accepts only intents: product, quantity, key and currency", () => {
    const ok = { productId: "exp_elixir", quantity: 2, idempotencyKey: "abc_DEF-123", pay: "jade" };
    expect(MallBuyMsg.safeParse(ok).success).toBe(true);
    expect(MallBuyMsg.safeParse({ ...ok, idempotencyKey: "short" }).success).toBe(false);
    expect(MallBuyMsg.safeParse({ ...ok, idempotencyKey: "has space!" }).success).toBe(false);
    expect(MallBuyMsg.safeParse({ ...ok, quantity: 0 }).success).toBe(false);
    expect(MallBuyMsg.safeParse({ ...ok, pay: "silver" }).success).toBe(false);
    // A price sent by the client is ignored (stripped).
    expect(MallBuyMsg.parse({ ...ok, price: 1 })).not.toHaveProperty("price");
  });
});
