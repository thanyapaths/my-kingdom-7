import {
  discountPercent,
  gameData,
  productListed,
  productOnSale,
  unitPrice,
  type Locale,
  type MallMsg,
  type MallProduct,
  type MallResultMsg,
  type PaymentOrderView,
  type TopupCatalog,
  type TopupCreditedMsg,
  type TopupPackage,
  type WalletMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { productIcon } from "./itemIcons.ts";
import { formatNumber, itemName, remainingParts, type ToastSpec } from "./logic.ts";
import { confirmButton, GameWindow } from "./store.ts";

// ───────────────────────────── phase 7: Item Mall, top-up and wallet (GAME_SPEC 3.2, 3.5, 3.6) ─────────────────────────────

export { PHASE7_MALL_ERRORS } from "./mallErrors.ts";

/** Top-up REST calls (api-server /payments), bound to the playing character by the session. */
export interface TopupApi {
  catalog(): Promise<TopupCatalog>;
  createOrder(packageId: string): Promise<PaymentOrderView>;
  order(id: string): Promise<PaymentOrderView>;
  /** Dev only (mock provider): pretend the player paid. */
  simulate(orderId: string): Promise<unknown>;
}

const md = () => gameData().mall;

/** A fresh key per confirmed purchase: repeats of the same click/send are charged once by the server. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function productName(p: MallProduct, locale: Locale): string {
  if (p.name) return p.name[locale];
  if (p.effect.kind === "item")
    return itemName(gameData().itemById.get(p.effect.itemId), p.effect.itemId, locale);
  return p.id;
}

export interface ProductView {
  id: string;
  name: string;
  price: number;
  basePrice: number;
  discount: number;
  onSale: boolean;
  comingSoon: boolean;
  boundJade: boolean;
  /** Purchases left in the limit period (null = no limit). */
  limit: { left: number; max: number; period: string } | null;
  /** Sale end (ms) for time-limited products. */
  endsAt: number | null;
}

/** What a product card shows, from shop.json and the server's "mall" state (bought counts, clock). */
export function productView(p: MallProduct, mall: MallMsg | null, now: number, locale: Locale): ProductView {
  const bought = mall?.bought[p.id] ?? 0;
  return {
    id: p.id,
    name: productName(p, locale),
    price: unitPrice(p, now),
    basePrice: p.priceJade,
    discount: discountPercent(p, now),
    onSale: productOnSale(p, now),
    comingSoon: p.comingSoon,
    boundJade: p.boundJade,
    limit: p.limit
      ? { left: Math.max(0, p.limit.max - bought), max: p.limit.max, period: p.limit.period }
      : null,
    endsAt: p.availableUntil ? Date.parse(p.availableUntil) : null,
  };
}

/** Products of a category listed now (time-limited ones only inside their window). */
export function categoryProducts(category: string, now: number): MallProduct[] {
  return md().shop.products.filter((p) => p.category === category && productListed(p, now));
}

/** Minor units → "฿35.00" / "THB 35.00". */
export function formatMoney(amountMinor: number, currency: string, locale: Locale): string {
  return new Intl.NumberFormat(locale === "th" ? "th-TH" : "en-US", { style: "currency", currency }).format(
    amountMinor / 100,
  );
}

/** Toasts for mall / top-up events. */
export function mallToasts(
  ev:
    | { t: "result"; m: MallResultMsg }
    | { t: "credited"; m: TopupCreditedMsg }
    | { t: "monthly"; m: { amount: number } }
    | { t: "boost"; m: { until: number; multiplier: number } },
  locale: Locale,
): ToastSpec[] {
  switch (ev.t) {
    case "result": {
      if (ev.m.replayed) return [];
      const p = md().productById.get(ev.m.productId);
      return [
        {
          kind: "gain",
          key: "mall.toast.bought",
          vars: { name: p ? productName(p, locale) : ev.m.productId, qty: ev.m.quantity },
        },
      ];
    }
    case "credited":
      return ev.m.monthly
        ? [{ kind: "level", key: "topup.toast.monthly", vars: {}, rare: true }]
        : [
            {
              kind: "level",
              key: ev.m.bonusJade ? "topup.toast.creditedBonus" : "topup.toast.credited",
              vars: { jade: formatNumber(ev.m.jade, locale), bonus: formatNumber(ev.m.bonusJade, locale) },
              rare: true,
            },
          ];
    case "monthly":
      return [{ kind: "gain", key: "mall.toast.monthly", vars: { n: formatNumber(ev.m.amount, locale) } }];
    case "boost":
      return [{ kind: "gain", key: "mall.toast.boost", vars: { x: ev.m.multiplier } }];
  }
}

/** Latest wallet / mall state shared by the wallet chip and the two windows. */
export class MallUiState {
  wallet: WalletMsg | null = null;
  mall: MallMsg | null = null;
  private listeners = new Set<() => void>();
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed() {
    for (const l of [...this.listeners]) l();
  }
}

/** HUD wallet: jade and bound jade, click opens the Item Mall. */
export class WalletChip {
  readonly el: HTMLButtonElement;
  private readonly off: () => void;
  constructor(
    private readonly st: MallUiState,
    onClick: () => void,
  ) {
    this.el = h("button", { type: "button", class: "gui-wallet small", onclick: onClick });
    this.off = st.subscribe(() => this.render());
    this.render();
  }
  render() {
    const loc = getLocale();
    const w = this.st.wallet;
    this.el.title = t("wallet.hint");
    this.el.replaceChildren(
      h("span", { class: "gui-jade" }, t("wallet.jade", { n: formatNumber(w?.jade ?? 0, loc) })),
      h(
        "span",
        { class: "gui-bound-jade" },
        t("wallet.boundJade", { n: formatNumber(w?.boundJade ?? 0, loc) }),
      ),
    );
  }
  dispose() {
    this.off();
  }
}

export interface MallActions {
  send(type: string, payload: unknown): void;
  openTopup(): void;
}

/**
 * Item Mall window (GAME_SPEC 3.5): categories, prices from shop.json (the server charges its own copy), quantity,
 * buy with jade or bound jade after a confirmation click. Each confirmed purchase gets one idempotency key.
 */
export class MallWindow extends GameWindow {
  private category: string;
  private readonly qty = new Map<string, number>();
  /** idempotencyKey → productId of purchases waiting for the server. */
  private readonly pending = new Map<string, string>();
  private readonly off: () => void;

  constructor(
    private readonly st: MallUiState,
    private readonly actions: MallActions,
  ) {
    super("mall", "mall.title", "gui-mall");
    this.category = md().shop.categories[0]!.id;
    this.off = st.subscribe(() => this.render());
  }

  protected override onOpen() {
    this.actions.send("mallOpen", {});
  }

  get pendingKeys(): string[] {
    return [...this.pending.keys()];
  }

  /** Send a confirmed purchase. Returns the idempotency key used. */
  buy(productId: string, pay: "jade" | "bound_jade", quantity = this.qty.get(productId) ?? 1): string {
    const idempotencyKey = newIdempotencyKey();
    this.pending.set(idempotencyKey, productId);
    this.actions.send("mallBuy", { productId, quantity, idempotencyKey, pay });
    this.render();
    return idempotencyKey;
  }

  settled(idempotencyKey: string) {
    if (this.pending.delete(idempotencyKey)) this.render();
  }

  showCategory(id: string) {
    this.category = id;
    this.open();
    this.render();
  }

  protected renderBody(): Node[] {
    const loc = getLocale();
    const shop = md().shop;
    const now = this.st.mall?.asOf ?? Date.now();
    const w = this.st.wallet;
    const head = h(
      "div",
      { class: "gui-row gui-mall-head" },
      h(
        "span",
        {},
        t("mall.balance", {
          jade: formatNumber(w?.jade ?? 0, loc),
          bound: formatNumber(w?.boundJade ?? 0, loc),
        }),
      ),
      h(
        "button",
        {
          type: "button",
          class: "small gui-primary",
          "data-key": "topup",
          onclick: () => this.actions.openTopup(),
        },
        t("mall.topup"),
      ),
    );
    const tabs = h(
      "div",
      { class: "gui-seg", role: "tablist" },
      ...shop.categories.map((c) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: `small${this.category === c.id ? " active" : ""}`,
            "aria-selected": this.category === c.id ? "true" : "false",
            "data-key": `cat:${c.id}`,
            onclick: () => {
              this.category = c.id;
              this.render();
            },
          },
          c.name[loc],
        ),
      ),
    );
    const body = this.category === "monthly" ? this.monthlyPanel(loc) : this.productList(now, loc);
    return [head, tabs, body, h("p", { class: "gui-hint" }, t("mall.serverNote"))];
  }

  private productList(now: number, loc: Locale): HTMLElement {
    const list = categoryProducts(this.category, now);
    if (!list.length) return h("p", { class: "gui-muted" }, t("mall.empty"));
    return h("ul", { class: "gui-mall-list" }, ...list.map((p) => this.productCard(p, now, loc)));
  }

  private productCard(p: MallProduct, now: number, loc: Locale): HTMLElement {
    const v = productView(p, this.st.mall, now, loc);
    const busy = [...this.pending.values()].includes(p.id);
    const qty = Math.min(this.qty.get(p.id) ?? 1, v.limit?.left || 1);
    const total = v.price * qty;
    const w = this.st.wallet;
    const blocked = !v.onSale || busy || (v.limit !== null && v.limit.left < qty);
    const qtyInput = h("input", {
      type: "number",
      min: 1,
      max: Math.min(md().shop.maxQuantityPerPurchase, v.limit?.left ?? md().shop.maxQuantityPerPurchase) || 1,
      value: qty,
      class: "gui-qty",
      "aria-label": t("mall.qty"),
      "data-key": `qty:${p.id}`,
      disabled: !v.onSale,
    });
    qtyInput.addEventListener("change", () => {
      const n = Math.max(
        1,
        Math.min(md().shop.maxQuantityPerPurchase, Math.floor(Number(qtyInput.value) || 1)),
      );
      this.qty.set(p.id, n);
      this.render();
    });
    const buyBtn = (pay: "jade" | "bound_jade") => {
      const balance = pay === "jade" ? (w?.jade ?? 0) : (w?.boundJade ?? 0);
      const label = t(pay === "jade" ? "mall.buyJade" : "mall.buyBound", { n: formatNumber(total, loc) });
      return confirmButton(
        {
          class: `small${pay === "jade" ? " gui-primary" : ""}`,
          key: `buy:${p.id}:${pay}`,
          label,
          confirmLabel: t("mall.confirm", { name: v.name, qty, n: formatNumber(total, loc) }),
          disabled: blocked || balance < total,
        },
        () => this.buy(p.id, pay, qty),
      );
    };
    const price =
      v.discount > 0
        ? h(
            "span",
            { class: "gui-mall-price" },
            h("s", {}, formatNumber(v.basePrice, loc)),
            " ",
            t("mall.price", { n: formatNumber(v.price, loc) }),
            " ",
            h("span", { class: "gui-tag done" }, t("mall.discount", { pct: v.discount })),
          )
        : h("span", { class: "gui-mall-price" }, t("mall.price", { n: formatNumber(v.price, loc) }));
    const tags: (Node | null)[] = [
      v.boundJade ? h("span", { class: "gui-tag" }, t("mall.boundOk")) : null,
      v.limit
        ? h(
            "span",
            { class: "gui-tag" },
            t(`mall.limit.${v.limit.period}`, { left: v.limit.left, max: v.limit.max }),
          )
        : null,
      v.endsAt && v.onSale
        ? h("span", { class: "gui-tag" }, t("mall.endsIn", { time: timeLeft(v.endsAt - now) }))
        : null,
      v.comingSoon ? h("span", { class: "gui-tag locked" }, t("mall.comingSoon")) : null,
    ];
    return h(
      "li",
      { class: `gui-mall-item${v.onSale ? "" : " disabled"}`, "data-product": p.id },
      h(
        "div",
        { class: "gui-mall-name" },
        productIcon(p.effect),
        v.name,
        ...tags.filter((x): x is Node => !!x),
      ),
      h("p", { class: "gui-muted gui-mall-desc" }, t(`mall.effect.${p.effect.kind}`, effectVars(p))),
      h(
        "div",
        { class: "gui-row" },
        price,
        v.onSale ? qtyInput : null,
        v.onSale ? buyBtn("jade") : null,
        v.onSale && v.boundJade ? buyBtn("bound_jade") : null,
        busy ? h("span", { class: "gui-muted" }, t("mall.buying")) : null,
      ),
    );
  }

  private monthlyPanel(loc: Locale): HTMLElement {
    const m = this.st.mall?.monthly ?? null;
    const pkg = md().topup.packages.find((p) => p.kind === "monthly");
    const active = !!m && m.daysLeft > 0;
    return h(
      "div",
      { class: "gui-mall-monthly" },
      h("h3", {}, t("mall.monthly.name")),
      h(
        "p",
        {},
        t("mall.monthly.desc", {
          n: formatNumber(pkg?.monthly?.boundJadePerDay ?? 0, loc),
          days: pkg?.monthly?.days ?? 0,
        }),
      ),
      active
        ? h(
            "p",
            {},
            t("mall.monthly.active", { left: m.daysLeft, end: m.endDay }),
            " ",
            m.claimedToday
              ? h("span", { class: "gui-tag done" }, t("mall.monthly.claimed"))
              : h(
                  "button",
                  {
                    type: "button",
                    class: "small gui-primary",
                    "data-key": "monthly:claim",
                    onclick: () => this.actions.send("claimMonthly", {}),
                  },
                  t("mall.monthly.claim", { n: formatNumber(m.boundJadePerDay, loc) }),
                ),
          )
        : h("p", { class: "gui-muted" }, m ? t("mall.monthly.expired") : t("mall.monthly.none")),
      h(
        "button",
        {
          type: "button",
          class: "small",
          "data-key": "monthly:buy",
          onclick: () => this.actions.openTopup(),
        },
        active ? t("mall.monthly.extend") : t("mall.monthly.buy"),
      ),
    );
  }

  dispose() {
    this.off();
  }
}

function effectVars(p: MallProduct): Record<string, string | number> {
  const e = p.effect;
  switch (e.kind) {
    case "item":
      return { qty: e.qty };
    case "bot_seconds":
      return { h: e.seconds / 3600 };
    case "camp_manual":
      return { days: e.days, h: gameData().camp.capHoursWithManual };
    case "barracks_expand":
      return { n: gameData().followers.config.barracks.step * e.steps };
    case "general_slots":
    case "bag_slots":
      return { n: e.slots };
  }
}

function timeLeft(ms: number): string {
  const r = remainingParts(ms);
  return t(r.key, r.vars);
}

/**
 * Top-up window (GAME_SPEC 3.6): packages and prices from the api-server, "buy" creates an order there and the
 * player pays on the gateway's page. Jade is added only by the server after the gateway's signed webhook; the window
 * learns it from "topupCredited" (or by reading the order again). With the mock provider (dev) a "simulate payment"
 * button plays the gateway.
 */
export class TopupWindow extends GameWindow {
  private catalog: TopupCatalog | null = null;
  private order: PaymentOrderView | null = null;
  private busy = false;
  private errorKey: string | null = null;

  constructor(private readonly api: TopupApi | null) {
    super("topup", "topup.title", "gui-topup");
  }

  protected override onOpen() {
    void this.load();
  }

  async load() {
    if (!this.api) {
      this.errorKey = "topup.unavailable";
      this.render();
      return;
    }
    try {
      this.catalog = await this.api.catalog();
      this.errorKey = this.catalog.enabled ? null : "topup.unavailable";
    } catch {
      this.errorKey = "topup.loadFailed";
    }
    this.render();
  }

  get currentOrder() {
    return this.order;
  }

  async buy(pkg: TopupPackage) {
    if (!this.api || this.busy) return;
    this.busy = true;
    this.errorKey = null;
    this.render();
    try {
      this.order = await this.api.createOrder(pkg.id);
    } catch (err) {
      const code = (err as { code?: string }).code ?? "unknown";
      this.errorKey = `topup.err.${code}`;
    }
    this.busy = false;
    this.render();
  }

  async simulate() {
    if (!this.api || !this.order || this.busy) return;
    this.busy = true;
    this.render();
    try {
      await this.api.simulate(this.order.id);
      this.order = await this.api.order(this.order.id);
    } catch {
      this.errorKey = "topup.loadFailed";
    }
    this.busy = false;
    this.render();
  }

  /** "topupCredited" from the game server. */
  credited(m: TopupCreditedMsg) {
    if (this.order?.id === m.orderId)
      this.order = {
        ...this.order,
        status: "PAID",
        jadeGranted: m.jade + m.bonusJade,
        bonusJade: m.bonusJade,
      };
    if (this.catalog && m.bonusJade > 0) this.catalog = { ...this.catalog, firstTopupBonusAvailable: false };
    this.render();
  }

  protected renderBody(): Node[] {
    const loc = getLocale();
    const c = this.catalog;
    const out: Node[] = [];
    if (this.errorKey) out.push(h("p", { class: "gui-error", role: "alert" }, t(this.errorKey)));
    if (!c) {
      if (!this.errorKey) out.push(h("p", { class: "gui-muted" }, t("topup.loading")));
      return out;
    }
    if (c.firstTopupBonusAvailable)
      out.push(h("p", { class: "gui-topup-promo" }, t("topup.firstPromo", { x: c.firstTopupMultiplier })));
    out.push(
      h(
        "ul",
        { class: "gui-topup-list" },
        ...c.packages.map((p) =>
          h(
            "li",
            { class: "gui-topup-item", "data-package": p.id },
            h(
              "span",
              { class: "gui-topup-name" },
              p.kind === "monthly"
                ? t("topup.monthly", { n: p.monthly?.boundJadePerDay ?? 0, days: p.monthly?.days ?? 0 })
                : t("topup.jade", { n: formatNumber(p.jade, loc) }),
              c.firstTopupBonusAvailable && p.kind === "jade"
                ? h("span", { class: "gui-tag done" }, t("topup.bonus", { n: formatNumber(p.jade, loc) }))
                : null,
            ),
            confirmButton(
              {
                class: "small gui-primary",
                key: `topup:${p.id}`,
                label: formatMoney(p.amount, c.currency, loc),
                confirmLabel: t("topup.confirm", { price: formatMoney(p.amount, c.currency, loc) }),
                disabled: this.busy || !c.enabled,
              },
              () => void this.buy(p),
            ),
          ),
        ),
      ),
    );
    if (this.order) out.push(this.orderPanel(this.order, c, loc));
    out.push(h("p", { class: "gui-hint" }, t("topup.serverNote")));
    return out;
  }

  private orderPanel(o: PaymentOrderView, c: TopupCatalog, loc: Locale): HTMLElement {
    const paid = o.status === "PAID";
    return h(
      "div",
      { class: "gui-topup-order", "data-status": o.status },
      h(
        "p",
        {},
        t(`topup.status.${o.status}`, {
          price: formatMoney(o.amount, o.currency, loc),
          jade: formatNumber(o.jadeGranted, loc),
        }),
      ),
      !paid && o.status === "PENDING" && o.checkoutUrl && /^https:\/\//.test(o.checkoutUrl)
        ? h("a", { href: o.checkoutUrl, target: "_blank", rel: "noopener noreferrer" }, t("topup.pay"))
        : null,
      !paid && o.status === "PENDING" && c.mockPayments
        ? h(
            "button",
            {
              type: "button",
              class: "small",
              "data-key": "topup:simulate",
              disabled: this.busy,
              onclick: () => void this.simulate(),
            },
            t("topup.simulate"),
          )
        : null,
    );
  }
}
