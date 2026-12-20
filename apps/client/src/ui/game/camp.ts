import { gameData, type CampMsg, type ItemDef, type Locale } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { itemIcon } from "./itemIcons.ts";
import { durationParts } from "./bot.ts";
import { formatMultiplier, formatNumber, itemName, toGrade } from "./logic.ts";
import { confirmButton } from "./store.ts";

export interface CampSummary {
  elapsed: { key: string; vars: Record<string, number> };
  capped: boolean;
  capHours: number;
  exp: string;
  qi: string;
  silver: string;
  items: { itemId: string; name: string; qty: number; grade: string }[];
  /** 1-based tier for display (the server's campTier starts at 0). */
  tier: number;
  maxTier: number;
  multiplier: string;
  nextUpgradeCost: string | null;
}

/** Everything the summary shows, straight from the server's numbers (nothing is computed from the client clock). */
export function campSummary(
  msg: CampMsg,
  locale: Locale,
  lookup: (id: string) => ItemDef | undefined = (id) => gameData().itemById.get(id),
): CampSummary | null {
  const p = msg.pending;
  if (!p) return null;
  const cfg = gameData().camp;
  const n = (v: number) => formatNumber(Math.floor(v), locale);
  return {
    elapsed: durationParts(p.elapsedSeconds),
    capped: p.capped,
    capHours: p.capHours,
    exp: n(p.exp),
    qi: n(p.qi),
    silver: n(p.silver),
    items: p.items.map((it) => {
      const def = lookup(it.itemId);
      return {
        itemId: it.itemId,
        name: itemName(def, it.itemId, locale),
        qty: it.qty,
        grade: toGrade(def?.grade),
      };
    }),
    tier: msg.campTier + 1,
    maxTier: cfg.tierMultipliers.length,
    multiplier: formatMultiplier(cfg.tierMultipliers[msg.campTier] ?? 1),
    nextUpgradeCost: msg.nextUpgradeCost === null ? null : n(msg.nextUpgradeCost),
  };
}

export interface CampActions {
  claim(): void;
  upgrade(): void;
}

/**
 * Offline-camp summary ("training in camp", GAME_SPEC 3.4): shown when "camp" arrives with a pending reward,
 * "รับ" sends claimCamp and the server adds the reward; the next "camp" with pending null closes it. "Later"
 * only hides it (the reward stays pending on the server and can be reopened from the loyal-guard window).
 */
export class CampModal {
  readonly el: HTMLElement;
  private readonly box: HTMLElement;
  private msg: CampMsg | null = null;
  private claiming = false;
  private dismissed = false;

  constructor(private readonly actions: CampActions) {
    this.box = h("div", { class: "gui-camp-box" });
    this.el = h(
      "div",
      {
        class: "gui-camp",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "gui-camp-title",
        hidden: true,
      },
      this.box,
    );
  }

  get isOpen() {
    return !this.el.hidden;
  }

  set(msg: CampMsg) {
    const hadPending = !!this.msg?.pending;
    this.msg = msg;
    this.claiming = false;
    if (!msg.pending) this.dismissed = false;
    const show = !!msg.pending && !this.dismissed;
    this.el.hidden = !show;
    this.render();
    if (show && !hadPending) this.box.querySelector<HTMLElement>(".gui-camp-claim")?.focus();
  }

  /** A server error arrived: let "รับ" be pressed again (the reward is still pending). */
  failed() {
    if (!this.claiming) return;
    this.claiming = false;
    this.render();
  }

  /** Reopen after "later". */
  open() {
    if (!this.msg?.pending) return;
    this.dismissed = false;
    this.el.hidden = false;
    this.render();
    this.box.querySelector<HTMLElement>(".gui-camp-claim")?.focus();
  }

  close() {
    this.dismissed = true;
    this.el.hidden = true;
  }

  render() {
    const msg = this.msg;
    const loc = getLocale();
    const s = msg ? campSummary(msg, loc) : null;
    if (!msg || !s) {
      this.box.replaceChildren();
      return;
    }
    const rows: [string, string][] = [
      [t("camp.exp"), s.exp],
      [t("camp.qi"), s.qi],
      [t("camp.silver"), s.silver],
    ];
    const items = s.items.length
      ? h(
          "ul",
          { class: "gui-camp-items" },
          ...s.items.map((it) =>
            h(
              "li",
              { class: `grade-${it.grade}` },
              itemIcon(it.itemId, "", it.grade),
              t("camp.item", { name: it.name, qty: it.qty }),
            ),
          ),
        )
      : h("p", { class: "gui-muted" }, t("camp.noItems"));
    this.box.replaceChildren(
      h("h2", { id: "gui-camp-title" }, t("camp.title")),
      h(
        "p",
        { class: "gui-camp-tier" },
        t("camp.tier", { n: s.tier, max: s.maxTier }),
        " · ",
        t("camp.mult", { x: s.multiplier }),
      ),
      h(
        "p",
        { class: "gui-camp-elapsed" },
        t("camp.elapsed", { time: t(s.elapsed.key, s.elapsed.vars) }),
        s.capped ? h("span", { class: "gui-camp-capped" }, t("camp.capped", { h: s.capHours })) : null,
      ),
      h(
        "dl",
        { class: "gui-dl gui-camp-rewards" },
        ...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]),
      ),
      items,
      h("p", { class: "gui-hint" }, t("camp.serverNote")),
      h(
        "div",
        { class: "gui-row gui-camp-actions" },
        h(
          "button",
          {
            type: "button",
            class: "gui-primary gui-camp-claim",
            disabled: this.claiming,
            onclick: () => {
              if (this.claiming) return;
              this.claiming = true;
              this.render();
              this.actions.claim();
            },
          },
          this.claiming ? t("camp.claiming") : t("camp.claim"),
        ),
        s.nextUpgradeCost === null
          ? h("span", { class: "gui-tag done" }, t("camp.maxTier"))
          : confirmButton(
              {
                class: "small",
                key: "camp:upgrade",
                label: t("camp.upgrade", { cost: s.nextUpgradeCost }),
                confirmLabel: t("camp.upgradeConfirm"),
              },
              () => this.actions.upgrade(),
            ),
        h("button", { type: "button", class: "small ghost", onclick: () => this.close() }, t("camp.later")),
      ),
    );
  }

  dispose() {
    this.el.remove();
  }
}
