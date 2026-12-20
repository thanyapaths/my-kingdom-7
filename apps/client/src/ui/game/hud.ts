import type { RateEvent } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { uiGlyph } from "./uiIcons.ts";
import {
  activeRateEvents,
  barFraction,
  eventMultipliers,
  formatMultiplier,
  formatNumber,
  remainingParts,
  type MeMsg,
} from "./logic.ts";

class Bar {
  readonly fill = h("span", { class: "gui-bar-fill" });
  readonly label = h("span", { class: "gui-bar-label" });
  readonly value = h("span", { class: "gui-bar-value" });
  readonly el: HTMLElement;

  constructor(kind: "hp" | "mp" | "exp") {
    this.el = h(
      "div",
      { class: `gui-bar gui-bar-${kind}`, role: "progressbar", "aria-valuemin": 0 },
      this.fill,
      this.label,
      this.value,
    );
  }

  set(label: string, cur: number, max: number, text: string) {
    const f = barFraction(cur, max);
    this.fill.style.width = `${(f * 100).toFixed(1)}%`;
    this.label.textContent = label;
    this.value.textContent = text;
    this.el.setAttribute("aria-label", label);
    this.el.setAttribute("aria-valuemax", String(Math.max(0, Math.floor(max))));
    this.el.setAttribute("aria-valuenow", String(Math.max(0, Math.floor(cur))));
    this.el.setAttribute("aria-valuetext", text);
  }
}

/** Player frame (bottom-left) and active rate-event banner (top centre). */
export class Hud {
  /** Level badge: in the player frame, or moved to the top bar when the session gives one. */
  readonly level = h("span", { class: "gui-level" });
  private readonly hp = new Bar("hp");
  private readonly mp = new Bar("mp");
  private readonly exp = new Bar("exp");
  private readonly qi = h("span", { class: "gui-stat gui-qi" });
  private readonly silver = h("span", { class: "gui-stat gui-silver" });
  readonly bagButton: HTMLButtonElement;
  readonly frame: HTMLElement;
  readonly events = h("ul", { class: "gui-events", "aria-label": "" });
  /** Running EXP elixir / Insight Pill: "EXP ×10 · 14 min left" under the frame head, hidden when none runs. */
  readonly boost = h("div", { class: "gui-boost", role: "status", hidden: true });

  private me: MeMsg | null = null;
  private silverValue: number | null = null;
  private rateEvents: RateEvent[] = [];
  private expBoost: { until: number; multiplier: number } | null = null;

  constructor(onBag: () => void, name = "") {
    this.bagButton = h("button", { type: "button", class: "gui-bag-btn", onclick: onBag });
    this.frame = h(
      "section",
      { class: "gui-frame" },
      h(
        "div",
        { class: "gui-frame-head" },
        this.level,
        name ? h("strong", { class: "gui-frame-name" }, name) : null,
        this.qi,
        this.silver,
      ),
      this.boost,
      this.hp.el,
      this.mp.el,
      this.exp.el,
      this.bagButton,
    );
    this.render();
  }

  setMe(me: MeMsg) {
    this.me = me;
    this.render();
  }

  setSilver(silver: number) {
    this.silverValue = silver;
    this.render();
  }

  setEvents(events: RateEvent[]) {
    this.rateEvents = events;
    this.renderEvents(Date.now());
  }

  setExpBoost(boost: { until: number; multiplier: number } | null) {
    this.expBoost = boost;
    this.renderBoost(Date.now());
  }

  /** Called periodically so finished events and boosts disappear and remaining time counts down. */
  tick(now: number) {
    this.renderEvents(now);
    this.renderBoost(now);
  }

  private renderBoost(now: number) {
    const b = this.expBoost;
    if (!b || b.until <= now) {
      this.expBoost = null;
      this.boost.hidden = true;
      this.boost.replaceChildren();
      return;
    }
    const left = remainingParts(b.until - now);
    const time = t(left.key, left.vars);
    this.boost.hidden = false;
    this.boost.title = t("hud.boostTitle", { x: formatMultiplier(b.multiplier), time });
    this.boost.replaceChildren(
      h("span", { class: "gui-boost-seal", "aria-hidden": "true" }, uiGlyph("upgrade")),
      h("strong", {}, t("hud.boost", { x: formatMultiplier(b.multiplier) })),
      h("span", { class: "gui-boost-left" }, t("event.left", { time })),
    );
  }

  render() {
    const loc = getLocale();
    const me = this.me;
    const n = (v: number) => formatNumber(Math.floor(v), loc);
    this.level.textContent = me ? t("hud.level", { level: me.level }) : t("hud.level", { level: "–" });
    this.hp.set(t("hud.hp"), me?.hp ?? 0, me?.maxHp ?? 0, me ? `${n(me.hp)} / ${n(me.maxHp)}` : "–");
    this.mp.set(t("hud.mp"), me?.mp ?? 0, me?.maxMp ?? 0, me ? `${n(me.mp)} / ${n(me.maxMp)}` : "–");
    const pct = me && me.expToNext > 0 ? Math.floor(barFraction(me.exp, me.expToNext) * 1000) / 10 : 0;
    this.exp.set(
      t("hud.exp"),
      me?.exp ?? 0,
      me?.expToNext ?? 0,
      me ? (me.expToNext > 0 ? `${n(me.exp)} / ${n(me.expToNext)} (${pct}%)` : t("hud.expMax")) : "–",
    );
    this.qi.textContent = t("hud.qi", { n: me ? n(me.qi) : "–" });
    this.silver.textContent = t("hud.silver", {
      n: this.silverValue === null ? "–" : n(this.silverValue),
    });
    this.bagButton.textContent = t("inv.openButton");
    this.bagButton.title = t("inv.toggleHint");
    this.events.setAttribute("aria-label", t("event.label"));
    this.renderEvents(Date.now());
    this.renderBoost(Date.now());
  }

  private renderEvents(now: number) {
    const loc = getLocale();
    const active = activeRateEvents(this.rateEvents, now);
    const dateFmt = new Intl.DateTimeFormat(loc === "th" ? "th-TH" : "en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    this.events.replaceChildren(
      ...active.map((e) => {
        const end = Date.parse(e.end);
        const left = remainingParts(end - now);
        const mults = eventMultipliers(e).map(([k, v]) =>
          h("span", { class: "gui-mult" }, t("event.mult", { rate: t(`rate.${k}`), x: formatMultiplier(v) })),
        );
        return h(
          "li",
          { class: "gui-event", title: t("event.until", { time: dateFmt.format(end) }) },
          h("span", { class: "gui-event-seal", "aria-hidden": "true" }, uiGlyph("upgrade")),
          h("strong", {}, e.name[loc]),
          ...mults,
          h("span", { class: "gui-event-left" }, t("event.left", { time: t(left.key, left.vars) })),
        );
      }),
    );
  }
}
