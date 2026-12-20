import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { barFraction, formatNumber } from "./logic.ts";

/** What the world layer knows about the selected entity (from the synced room state). */
export interface TargetInfo {
  id: string;
  kind: string;
  name: string;
  level: number;
  hp: number;
  maxHp: number;
}

export type Difficulty = "trivial" | "easy" | "even" | "hard" | "deadly";

/** Colour band for a target `theirs` levels against `mine` (grey far below … red 5+ above). */
export function difficulty(mine: number, theirs: number): Difficulty {
  const d = theirs - mine;
  if (d >= 5) return "deadly";
  if (d >= 3) return "hard";
  if (d >= -2) return "even";
  if (d >= -5) return "easy";
  return "trivial";
}

/**
 * Target frame, top centre: name, level seal coloured by difficulty, and HP. The world layer calls `set` every
 * frame; the DOM only changes when something shown changes.
 */
export class TargetFrame {
  readonly el: HTMLElement;
  private readonly name = h("strong", { class: "gui-target-name" });
  private readonly level = h("span", { class: "gui-target-level" });
  private readonly tag = h("span", { class: "gui-target-tag" });
  private readonly fill = h("span", { class: "gui-bar-fill" });
  private readonly value = h("span", { class: "gui-bar-value" });
  private readonly bar: HTMLElement;
  private key = "";

  constructor(private readonly onClear: () => void) {
    this.bar = h(
      "div",
      { class: "gui-bar gui-bar-target", role: "progressbar", "aria-valuemin": 0 },
      this.fill,
      this.value,
    );
    this.el = h(
      "section",
      { class: "gui-target", hidden: true, "aria-live": "polite" },
      h("div", { class: "gui-target-head" }, this.level, this.name, this.tag),
      this.bar,
      h(
        "button",
        { type: "button", class: "gui-target-x", title: t("target.clear"), onclick: () => this.onClear() },
        "×",
      ),
    );
  }

  set(target: TargetInfo | null, myLevel: number) {
    const key = target
      ? `${target.id}|${target.name}|${target.level}|${target.hp}|${target.maxHp}|${myLevel}|${getLocale()}`
      : "";
    if (key === this.key) return;
    this.key = key;
    this.el.hidden = !target;
    if (!target) return;
    const loc = getLocale();
    const band = target.kind === "monster" ? difficulty(myLevel, target.level) : "friend";
    this.el.dataset.band = band;
    this.el.dataset.kind = target.kind;
    this.name.textContent = target.name;
    this.level.textContent = String(target.level);
    this.level.title = t("target.level", { level: target.level });
    this.tag.textContent = target.kind === "monster" ? t(`target.band.${band}`) : "";
    const f = barFraction(target.hp, target.maxHp);
    this.fill.style.width = `${(f * 100).toFixed(1)}%`;
    const pct = Math.ceil(f * 100);
    this.value.textContent = `${formatNumber(Math.max(0, Math.floor(target.hp)), loc)} / ${formatNumber(
      Math.floor(target.maxHp),
      loc,
    )} (${pct}%)`;
    this.bar.setAttribute("aria-label", t("target.hp", { name: target.name }));
    this.bar.setAttribute("aria-valuemax", String(Math.max(0, Math.floor(target.maxHp))));
    this.bar.setAttribute("aria-valuenow", String(Math.max(0, Math.floor(target.hp))));
  }
}
