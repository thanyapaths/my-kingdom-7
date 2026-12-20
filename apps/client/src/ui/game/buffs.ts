import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { uiGlyph } from "./uiIcons.ts";

export interface ActiveBuff {
  stat: string;
  /** Local clock (Date.now) when it ends. */
  until: number;
  durationMs: number;
  down: boolean;
}

/** Stats that always hurt the one who has them (same rule as the world's ▲/▼ text). */
export function buffIsDebuff(stat: string, value?: number): boolean {
  if (stat === "slow" || stat === "stun" || stat === "bleed") return true;
  if (typeof value !== "number") return false;
  if (stat === "damageTaken") return value > 0;
  return value < 0;
}

/** Add or refresh a buff (a recast of the same stat replaces the old timer). Drops anything already over. */
export function addBuff(list: ActiveBuff[], b: ActiveBuff, now: number): ActiveBuff[] {
  return [...list.filter((x) => x.stat !== b.stat && x.until > now), b].sort((a, z) => a.until - z.until);
}

/** Seconds left, rounded up, for the badge ("12", "1:05"). */
export function buffTimeText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return String(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Icon per stat inside the badge (decoration; the tooltip carries the name). */
const GLYPH: Record<string, string> = {
  atk: "sword-brandish",
  def: "shield",
  speed: "running-shoe",
  damageTaken: "broken-shield",
  slow: "snail",
  stun: "knockout",
  bleed: "bleeding-wound",
  reflect: "shield-reflect",
  evasion: "dodging",
  regen: "healing",
  crit: "targeted",
};

export function buffIcon(stat: string): string {
  return GLYPH[stat] ?? "aura";
}

/**
 * Own buffs and debuffs under the player box: an icon per effect with seconds left and a draining ring.
 * Fed from "buff" fx aimed at the player (the server sends stat + duration).
 */
export class BuffBar {
  readonly el = h("ul", { class: "gui-buffs", "aria-label": "" });
  private list: ActiveBuff[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  add(stat: string, durationMs: number, value?: number, now = Date.now()) {
    if (!(durationMs > 0)) return;
    this.list = addBuff(
      this.list,
      { stat, until: now + durationMs, durationMs, down: buffIsDebuff(stat, value) },
      now,
    );
    this.render(now);
    this.timer ??= setInterval(() => this.render(Date.now()), 250);
  }

  clear() {
    this.list = [];
    this.render(Date.now());
  }

  render(now: number) {
    this.list = this.list.filter((b) => b.until > now);
    this.el.setAttribute("aria-label", t("buff.bar"));
    if (this.list.length === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.el.replaceChildren(
      ...this.list.map((b) => {
        const left = b.until - now;
        const frac = Math.max(0, Math.min(1, left / b.durationMs));
        const name = t(`buff.${b.stat}`);
        return h(
          "li",
          {
            class: `gui-buff ${b.down ? "down" : "up"}`,
            title: t(b.down ? "buff.tipDown" : "buff.tipUp", { name, s: buffTimeText(left) }),
            style: `--left:${(frac * 360).toFixed(0)}deg`,
          },
          h("span", { class: "gui-buff-glyph", "aria-hidden": "true" }, uiGlyph(buffIcon(b.stat))),
          h("span", { class: "gui-buff-arrow", "aria-hidden": "true" }, b.down ? "▼" : "▲"),
          h("span", { class: "gui-buff-time" }, buffTimeText(left)),
        );
      }),
    );
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.el.remove();
  }
}
