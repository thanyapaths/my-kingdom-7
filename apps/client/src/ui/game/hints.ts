import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { getSettings, onSettings } from "../settings.ts";
import { canUpgradeSkill, statPointsToSpend } from "./dock.ts";
import { questDef } from "./progression.ts";
import type { UiStore } from "./store.ts";

/** Things the player did that finish a tip. */
export type HintEvent =
  "moved" | "goTo" | "attack" | "cast" | "open:inventory" | "open:character" | "open:skills" | "talked";

export interface HintDef {
  id: string;
  /** i18n key of the text. */
  key: string;
  /** Show it while this holds (and it is not done yet). */
  when: (s: Pick<UiStore, "me" | "quests" | "skills" | "progress" | "inventory">) => boolean;
  /** Any of these marks it done for good. */
  doneOn: HintEvent[];
}

const hasActive = (s: Pick<UiStore, "quests">, type: string) =>
  !!s.quests?.active.some((a) => {
    const def = questDef(a.questId);
    return !a.complete && !!def?.objectives.some((o, i) => o.type === type && (a.progress[i] ?? 0) < o.count);
  });

/**
 * The first ten minutes, one tip at a time in this order. Each shows only when it applies and disappears for
 * good once the player has done it (or closed it).
 */
export const HINTS: readonly HintDef[] = [
  { id: "move", key: "hint.move", when: () => true, doneOn: ["moved", "goTo"] },
  {
    id: "quest",
    key: "hint.quest",
    when: (s) => (s.quests?.available.length ?? 0) > 0 && (s.quests?.active.length ?? 0) === 0,
    doneOn: ["talked", "goTo"],
  },
  {
    id: "goTo",
    key: "hint.goTo",
    when: (s) => (s.quests?.active.length ?? 0) > 0,
    doneOn: ["goTo"],
  },
  { id: "attack", key: "hint.attack", when: (s) => hasActive(s, "kill"), doneOn: ["attack"] },
  {
    id: "skills",
    key: "hint.hotbar",
    when: (s) => !!s.skills?.hotbar.some(Boolean) && hasActive(s, "kill"),
    doneOn: ["cast"],
  },
  {
    id: "equip",
    key: "hint.equip",
    when: (s) => hasActive(s, "equip") || hasActive(s, "use_item"),
    doneOn: ["open:inventory"],
  },
  { id: "stats", key: "hint.stats", when: (s) => statPointsToSpend(s), doneOn: ["open:character"] },
  { id: "upgrade", key: "hint.upgrade", when: (s) => canUpgradeSkill(s), doneOn: ["open:skills"] },
];

const KEY = "mk7.hints.done";

/** The tip to show now: the first in order that applies and is not done. */
export function currentHint(
  store: Pick<UiStore, "me" | "quests" | "skills" | "progress" | "inventory">,
  done: ReadonlySet<string>,
  list: readonly HintDef[] = HINTS,
): HintDef | null {
  if (!store.me) return null;
  return list.find((x) => !done.has(x.id) && x.when(store)) ?? null;
}

function loadDone(): Set<string> {
  try {
    const raw = localStorage.getItem(KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Tip strip above the hotbar: one line of advice with a close button. Off in settings → hidden. */
export class Hints {
  readonly el = h("aside", { class: "gui-hints", hidden: true, role: "status" });
  private done = loadDone();
  private shown: HintDef | null = null;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly store: UiStore) {
    this.offs.push(store.subscribe(["me", "quests", "skills", "progress", "inventory"], () => this.render()));
    this.offs.push(onSettings(() => this.render()));
    const reset = () => {
      this.done.clear();
      this.save();
      this.render();
    };
    window.addEventListener("mk7:resetTips", reset);
    this.offs.push(() => window.removeEventListener("mk7:resetTips", reset));
    this.render();
  }

  /** The player did something: finish every tip that waits for it. */
  notify(ev: HintEvent) {
    let changed = false;
    for (const x of HINTS)
      if (x.doneOn.includes(ev) && !this.done.has(x.id)) {
        // Only tips that are showing or already applied count as learnt; later ones stay for their moment.
        if (x === this.shown || x.when(this.store)) {
          this.done.add(x.id);
          changed = true;
        }
      }
    if (changed) {
      this.save();
      this.render();
    }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify([...this.done]));
    } catch {
      // private mode: tips just come back next time
    }
  }

  render() {
    const hint = getSettings().tips ? currentHint(this.store, this.done) : null;
    this.shown = hint;
    this.el.hidden = !hint;
    if (!hint) return;
    this.el.replaceChildren(
      h("span", { class: "gui-hints-seal", "aria-hidden": "true" }, t("hint.seal")),
      h("span", { class: "gui-hints-text" }, t(hint.key)),
      h(
        "button",
        {
          type: "button",
          class: "gui-hints-x",
          title: t("hint.dismiss"),
          "aria-label": t("hint.dismiss"),
          onclick: () => {
            this.done.add(hint.id);
            this.save();
            this.render();
          },
        },
        "×",
      ),
    );
  }

  dispose() {
    for (const off of this.offs) off();
    this.el.remove();
  }
}
