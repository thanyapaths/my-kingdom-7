import type { BotMsg, CampMsg, CraftingMsg, ProgressMsg, QuestsMsg, SkillsMsg } from "@mk7/shared";
import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { makeDraggable } from "./drag.ts";
import type { InventoryMsg, MeMsg } from "./logic.ts";
import { ServerClock } from "./progression.ts";

export type StoreKey =
  | "me"
  | "skills"
  | "progress"
  | "quests"
  | "inventory"
  | "bot"
  | "camp"
  // phase 5: equipment
  | "crafting";

/**
 * Latest server snapshots shared by the phase 3 windows. Each window subscribes to the parts it shows, so a
 * frequent "me" (HP ticking in combat) does not rebuild a shop dialog with a half-typed quantity.
 */
export class UiStore {
  me: MeMsg | null = null;
  skills: SkillsMsg | null = null;
  progress: ProgressMsg | null = null;
  quests: QuestsMsg | null = null;
  inventory: InventoryMsg | null = null;
  /** Phase 4: loyal-guard bot state and the offline-camp summary. */
  bot: BotMsg | null = null;
  camp: CampMsg | null = null;
  /** Phase 5: equipment — crafting professions and known recipes. */
  crafting: CraftingMsg | null = null;
  readonly clock = new ServerClock();
  /** Offset samples from "bot" asOf stamps (kept apart: a stale asOf only makes the countdown lag). */
  readonly botClock = new ServerClock();
  private listeners = new Set<{ keys: readonly StoreKey[]; fn: () => void }>();

  subscribe(keys: readonly StoreKey[], fn: () => void): () => void {
    const entry = { keys, fn };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  /** Re-run `fn` on "me" only when `pick(me)` changes (HP/MP ticks would otherwise rebuild whole windows). */
  onMeChange(pick: (me: MeMsg | null) => string, fn: () => void): () => void {
    let last = pick(this.me);
    return this.subscribe(["me"], () => {
      const next = pick(this.me);
      if (next === last) return;
      last = next;
      fn();
    });
  }

  set<K extends StoreKey>(key: K, value: UiStore[K]) {
    (this as Record<StoreKey, unknown>)[key] = value;
    for (const l of [...this.listeners]) if (l.keys.includes(key)) l.fn();
  }

  get level() {
    return this.me?.level ?? 1;
  }

  /** Server time for the edict-token countdown: the best of the cast-synced clock and the bot stamps. */
  botServerNow(clientNow = Date.now()): number {
    if (this.clock.synced && this.botClock.synced)
      return Math.max(this.clock.now(clientNow), this.botClock.now(clientNow));
    if (this.botClock.synced) return this.botClock.now(clientNow);
    return this.clock.now(clientNow);
  }

  get silver() {
    return this.inventory?.silver ?? null;
  }
}

/**
 * Shared frame for the phase 3 windows: title bar with a close button, open/close/toggle with focus restore,
 * and a body the subclass fills in `renderBody`. Focus is kept across re-renders through `data-key`.
 */
export abstract class GameWindow {
  readonly el: HTMLElement;
  protected readonly body: HTMLElement;
  private readonly title: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  private restoreFocus: HTMLElement | null = null;
  private readonly drag: { place(): void };
  /** Called after open/close so the owner can track the window stack (Esc closes the latest). */
  onToggle: ((w: GameWindow, open: boolean) => void) | null = null;

  constructor(
    readonly id: string,
    private readonly titleKey: string,
    extraClass = "",
  ) {
    this.title = h("h2", { id: `gui-${id}-title` });
    this.closeBtn = h("button", { type: "button", class: "gui-close", onclick: () => this.close() }, "×");
    this.body = h("div", { class: "gui-win-body" });
    this.el = h(
      "section",
      {
        class: `gui-window gui-p3 ${extraClass}`.trim(),
        role: "dialog",
        "aria-labelledby": `gui-${id}-title`,
        hidden: true,
      },
      h("header", { class: "gui-window-head" }, this.title, this.closeBtn),
      this.body,
    );
    this.drag = makeDraggable(this.el, this.el.querySelector("header")!, id);
  }

  get isOpen() {
    return !this.el.hidden;
  }

  open() {
    if (this.isOpen) return;
    this.restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.hidden = false;
    this.drag.place();
    this.onOpen();
    this.render();
    this.closeBtn.focus();
    this.onToggle?.(this, true);
  }

  close() {
    if (!this.isOpen) return;
    this.el.hidden = true;
    this.onClose();
    const back = this.restoreFocus;
    this.restoreFocus = null;
    if (back?.isConnected) back.focus();
    else if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    this.onToggle?.(this, false);
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  protected onOpen() {}
  protected onClose() {}

  /** Title text (override for dynamic titles such as the NPC name). */
  protected titleText(): string {
    return t(this.titleKey);
  }

  render() {
    this.title.textContent = this.titleText();
    this.closeBtn.setAttribute("aria-label", t("inv.close"));
    this.closeBtn.title = t("inv.close");
    if (!this.isOpen) return;
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
    this.body.replaceChildren(...this.renderBody());
    if (focusKey) this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  protected abstract renderBody(): Node[];
}

/**
 * A button that needs two clicks: the first arms it (label changes to the confirm text), the second within
 * a few seconds runs the action. Replaces window.confirm for permanent choices.
 */
export function confirmButton(
  props: { class?: string; key: string; label: string; confirmLabel: string; disabled?: boolean },
  action: () => void,
): HTMLButtonElement {
  const btn = h(
    "button",
    {
      type: "button",
      class: `${props.class ?? ""} gui-confirm`.trim(),
      "data-key": props.key,
      disabled: props.disabled ?? false,
    },
    props.label,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
    btn.classList.remove("armed");
    btn.textContent = props.label;
  };
  btn.addEventListener("click", () => {
    if (btn.classList.contains("armed")) {
      disarm();
      action();
      return;
    }
    btn.classList.add("armed");
    btn.textContent = props.confirmLabel;
    timer = setTimeout(disarm, 4000);
  });
  btn.addEventListener("blur", () =>
    setTimeout(() => btn.isConnected && document.activeElement !== btn && disarm(), 150),
  );
  return btn;
}
