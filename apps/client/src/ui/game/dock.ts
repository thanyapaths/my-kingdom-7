import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import type { MallUiState } from "./mall.ts";
import { skillDef, upgradeCost } from "./progression.ts";
import type { UiStore } from "./store.ts";
import { uiGlyph } from "./uiIcons.ts";

/** One dock button: an icon on a seal, a short label, the key, and an optional red dot. */
export interface DockEntry {
  id: string;
  /** Icon on the seal (a file in public/assets/icons/ui; decoration, the label carries the meaning). */
  icon: string;
  label: string;
  hint: string;
  key?: string;
  action: () => void;
  badge?: () => boolean;
}

/** Something to spend in the skills window: a usable skill whose next level costs no more qi than we have. */
export function canUpgradeSkill(store: Pick<UiStore, "skills" | "me">): boolean {
  const qi = store.me?.qi ?? 0;
  for (const k of store.skills?.known ?? []) {
    if (!k.usable) continue;
    const def = skillDef(k.skillId);
    if (!def || def.type === "passive") continue;
    const cost = upgradeCost(def, k.level);
    if (cost && !cost.needsSet && cost.qi > 0 && cost.qi <= qi) return true;
  }
  return false;
}

/** Red dot on the quest button: a quest to hand in, or a new one to pick up. */
export function questNeedsAttention(store: Pick<UiStore, "quests">): boolean {
  const q = store.quests;
  if (!q) return false;
  return q.active.some((a) => a.complete) || q.available.length > 0;
}

export function statPointsToSpend(store: Pick<UiStore, "progress">): boolean {
  return (store.progress?.unspentStatPoints ?? 0) > 0;
}

export function stipendToClaim(st: Pick<MallUiState, "mall">): boolean {
  const m = st.mall?.monthly;
  return !!m && !m.claimedToday && m.daysLeft > 0;
}

/**
 * Menu dock, bottom right: seal buttons in two rows instead of a wall of text buttons. Each shows its key in
 * the tooltip and a red dot when there is something to do inside.
 */
export class MenuDock {
  readonly el = h("nav", { class: "gui-dock", "aria-label": "" });
  private readonly buttons = new Map<string, { btn: HTMLButtonElement; dot: HTMLElement }>();
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly entries: DockEntry[],
    store: UiStore,
    mall: MallUiState,
  ) {
    for (const e of entries) {
      const dot = h("span", { class: "gui-dock-dot", hidden: true, "aria-hidden": "true" });
      const btn = h(
        "button",
        { type: "button", class: "gui-dock-btn", "data-dock": e.id, onclick: () => e.action() },
        h("span", { class: "gui-dock-seal", "aria-hidden": "true" }, uiGlyph(e.icon)),
        h("span", { class: "gui-dock-label" }),
        dot,
      ) as HTMLButtonElement;
      this.buttons.set(e.id, { btn, dot });
      this.el.append(btn);
    }
    this.offs.push(store.subscribe(["progress", "skills", "quests", "me"], () => this.refresh()));
    this.offs.push(mall.subscribe(() => this.refresh()));
    this.render();
  }

  /** Labels and tooltips (on mount and when the language changes). */
  render() {
    this.el.setAttribute("aria-label", t("menu.label"));
    for (const e of this.entries) {
      const b = this.buttons.get(e.id)!;
      (b.btn.querySelector(".gui-dock-label") as HTMLElement).textContent = t(e.label);
      const hint = t(e.hint);
      b.btn.title = e.key ? `${hint} [${e.key}]` : hint;
      b.btn.setAttribute("aria-label", b.btn.title);
    }
    this.refresh();
  }

  refresh() {
    for (const e of this.entries) {
      const b = this.buttons.get(e.id)!;
      const on = !!e.badge?.();
      b.dot.hidden = !on;
      b.btn.classList.toggle("has-dot", on);
    }
  }

  dispose() {
    for (const off of this.offs) off();
    this.el.remove();
  }
}
