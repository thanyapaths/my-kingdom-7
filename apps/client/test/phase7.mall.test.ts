import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../../../locales/en.json";
import {
  gameData,
  type MallMsg,
  type PaymentOrderView,
  type TopupCatalog,
  type WalletMsg,
} from "@mk7/shared";
import { setLocale, t } from "../src/i18n.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import { gameErrorKey } from "../src/ui/game/logic.ts";
import {
  categoryProducts,
  formatMoney,
  mallToasts,
  PHASE7_MALL_ERRORS,
  productView,
  type TopupApi,
} from "../src/ui/game/mall.ts";

const mall = gameData().mall;
const T0 = Date.UTC(2026, 2, 10, 3);

const mallMsg = (over: Partial<MallMsg> = {}): MallMsg => ({
  wallet: { jade: 1000, boundJade: 300 },
  bought: { promotion_token_gold: 1 },
  monthly: null,
  perks: { campManualUntil: null, expBoostUntil: null, bagSlotsBonus: 0 },
  serverDay: "2026-03-10",
  asOf: T0,
  ...over,
});

describe("mall logic", () => {
  it("shows prices, discounts and what is left of a limit from the server's counts", () => {
    const gold = productView(mall.productById.get("promotion_token_gold")!, mallMsg(), T0, "en");
    expect(gold).toMatchObject({ price: 600, discount: 0, onSale: true, boundJade: false });
    expect(gold.limit).toEqual({ left: 1, max: 2, period: "week" });
    const ny = mall.productById.get("summon_ticket_10_newyear")!;
    const inside = Date.parse(ny.availableFrom!) + 1000;
    expect(productView(ny, null, inside, "th")).toMatchObject({ price: 1080, basePrice: 1350, discount: 20 });
    expect(categoryProducts("summon", T0).map((p) => p.id)).not.toContain(ny.id);
    expect(categoryProducts("summon", inside).map((p) => p.id)).toContain(ny.id);
    const outfit = productView(mall.productById.get("outfit_crimson_hanfu")!, null, T0, "en");
    expect(outfit).toMatchObject({ comingSoon: true, onSale: false, name: "Cinnabar Hanfu" });
    // Mounts are on sale since riding exists.
    const horse = productView(mall.productById.get("mount_ferghana_horse")!, null, T0, "en");
    expect(horse).toMatchObject({ comingSoon: false, onSale: true, name: "Blood-Sweating Horse of Dayuan" });
  });

  it("formats baht from satang and maps every mall error to a text", () => {
    expect(formatMoney(3500, "THB", "en")).toContain("35.00");
    for (const code of PHASE7_MALL_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
    for (const kind of ["item", "bot_seconds", "camp_manual", "barracks_expand", "bag_slots"])
      expect(en).toHaveProperty(`mall.effect.${kind}`);
    for (const s of ["PENDING", "PAID", "FAILED", "REFUNDED"]) expect(en).toHaveProperty(`topup.status.${s}`);
    for (const c of mall.shop.products)
      if (c.limit) expect(en).toHaveProperty(`mall.limit.${c.limit.period}`);
  });

  it("toasts: a replayed result is silent, a first top-up shows the bonus", () => {
    const m = {
      idempotencyKey: "k",
      purchaseId: "p",
      productId: "exp_elixir",
      quantity: 2,
      pay: "jade" as const,
      price: 160,
      replayed: false,
    };
    expect(mallToasts({ t: "result", m }, "en")).toHaveLength(1);
    expect(mallToasts({ t: "result", m: { ...m, replayed: true } }, "en")).toEqual([]);
    const c = mallToasts(
      { t: "credited", m: { orderId: "o", packageId: "jade_60", jade: 60, bonusJade: 60, monthly: false } },
      "en",
    );
    expect(c[0]).toMatchObject({ key: "topup.toast.creditedBonus", vars: { jade: "60", bonus: "60" } });
  });
});

describe("mall windows (jsdom)", () => {
  type Handler = (payload: never) => void;
  function fakeRoom() {
    const handlers = new Map<string, Handler>();
    const sent: [string, unknown][] = [];
    const room: UiRoom = {
      onMessage(type, cb) {
        handlers.set(type, cb);
        return () => handlers.delete(type);
      },
      send(type, payload) {
        sent.push([type, payload]);
      },
    };
    const emit = (type: string, payload: unknown) => handlers.get(type)?.(payload as never);
    return { room, sent, emit };
  }
  const key = (k: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  const button = (root: ParentNode, text: string) => {
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent?.includes(text));
    if (!b) throw new Error(`missing button ${text}`);
    return b;
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  let root: HTMLElement;
  beforeEach(() => {
    setLocale("en");
    root = document.createElement("div");
    document.body.append(root);
  });
  afterEach(() => {
    document.body.replaceChildren();
    setLocale("th");
  });

  it("shows the wallet and buys with a confirmation; one key per confirmed purchase", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    const wallet: WalletMsg = { jade: 1234, boundJade: 56 };
    emit("wallet", wallet);
    const chip = root.querySelector<HTMLElement>(".gui-wallet")!;
    expect(chip.textContent).toContain("Jade 1,234");
    expect(chip.textContent).toContain("Bound 56");
    key("j");
    const win = root.querySelector<HTMLElement>(".gui-mall")!;
    expect(win.hidden).toBe(false);
    expect(sent).toContainEqual(["mallOpen", {}]);
    emit("mall", mallMsg({ wallet }));
    button(win, "General Summons").click();
    const card = win.querySelector<HTMLElement>('[data-product="summon_ticket_1"]')!;
    const buy = button(card, "Buy · 150 jade");
    buy.click(); // arms only
    expect(sent.filter(([t]) => t === "mallBuy")).toHaveLength(0);
    buy.click();
    const buys = sent.filter(([t]) => t === "mallBuy").map(([, p]) => p as { idempotencyKey: string });
    expect(buys).toHaveLength(1);
    expect(buys[0]).toMatchObject({ productId: "summon_ticket_1", quantity: 1, pay: "jade" });
    expect(buys[0]!.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    // While waiting the product cannot be bought again.
    const again = win.querySelector<HTMLElement>('[data-product="summon_ticket_1"]')!;
    expect(again.textContent).toContain("Buying");
    emit("mallResult", {
      idempotencyKey: buys[0]!.idempotencyKey,
      purchaseId: "p1",
      productId: "summon_ticket_1",
      quantity: 1,
      pay: "jade",
      price: 150,
      replayed: false,
    });
    const card2 = win.querySelector<HTMLElement>('[data-product="summon_ticket_1"]')!;
    expect(card2.textContent).not.toContain("Buying");
    const buy2 = button(card2, "Buy · 150 jade");
    buy2.click();
    buy2.click();
    const keys = sent
      .filter(([t]) => t === "mallBuy")
      .map(([, p]) => (p as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    ui.dispose();
  });

  it("coming-soon products cannot be bought and the monthly tab claims the stipend", () => {
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    key("j");
    const win = root.querySelector<HTMLElement>(".gui-mall")!;
    emit(
      "mall",
      mallMsg({
        monthly: {
          startDay: "2026-03-01",
          endDay: "2026-03-30",
          boundJadePerDay: 100,
          claimedToday: false,
          daysLeft: 21,
        },
      }),
    );
    button(win, "Outfits & Weapon Skins").click();
    const outfit = win.querySelector<HTMLElement>('[data-product="outfit_crimson_hanfu"]')!;
    expect(outfit.textContent).toContain("Coming soon");
    expect(outfit.querySelector("button")).toBeNull();
    button(win, "Monthly Package").click();
    expect(win.textContent).toContain("21 days left");
    button(win, "Claim 100 bound jade").click();
    expect(sent).toContainEqual(["claimMonthly", {}]);
    ui.dispose();
  });

  it("top-up: creates an order on the api, the dev mock pays it, the server's push marks it paid", async () => {
    const calls: string[] = [];
    const catalog: TopupCatalog = {
      currency: "THB",
      packages: mall.topup.packages,
      firstTopupBonusAvailable: true,
      firstTopupMultiplier: 2,
      enabled: true,
      mockPayments: true,
    };
    const order: PaymentOrderView = {
      id: "00000000-0000-4000-8000-000000000001",
      packageId: "jade_60",
      characterId: "c",
      amount: 3500,
      currency: "THB",
      status: "PENDING",
      jadeGranted: 0,
      bonusJade: 0,
      checkoutUrl: null,
      createdAt: new Date(T0).toISOString(),
      paidAt: null,
    };
    const api: TopupApi = {
      catalog: () => (calls.push("catalog"), Promise.resolve(catalog)),
      createOrder: (id) => (calls.push(`order:${id}`), Promise.resolve(order)),
      order: () => (calls.push("get"), Promise.resolve(order)),
      simulate: (id) => (calls.push(`simulate:${id}`), Promise.resolve({ ok: true })),
    };
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room, { payments: api });
    key("j");
    const mallWin = root.querySelector<HTMLElement>(".gui-mall")!;
    button(mallWin, "Top up").click();
    await flush();
    const win = root.querySelector<HTMLElement>(".gui-topup")!;
    expect(win.hidden).toBe(false);
    expect(win.textContent).toContain(t("topup.firstPromo", { x: 2 }));
    const item = win.querySelector<HTMLElement>('[data-package="jade_60"]')!;
    const pay = item.querySelector("button")!;
    pay.click();
    expect(calls).not.toContain("order:jade_60");
    pay.click();
    await flush();
    expect(calls).toContain("order:jade_60");
    expect(win.textContent).toContain("Waiting for payment");
    button(win, "Simulate payment").click();
    await flush();
    expect(calls).toContain(`simulate:${order.id}`);
    emit("topupCredited", {
      orderId: order.id,
      packageId: "jade_60",
      jade: 60,
      bonusJade: 60,
      monthly: false,
    });
    expect(win.textContent).toContain("Paid — 120 jade added");
    expect(win.textContent).not.toContain(t("topup.firstPromo", { x: 2 }));
    ui.dispose();
  });

  it("without the api the top-up window says it is unavailable", async () => {
    const { room } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    key("j");
    button(root.querySelector<HTMLElement>(".gui-mall")!, "Top up").click();
    await flush();
    expect(root.querySelector<HTMLElement>(".gui-topup")!.textContent).toContain(t("topup.unavailable"));
    ui.dispose();
  });
});
