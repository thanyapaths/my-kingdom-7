import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { setSkillIcon, skillIcon } from "./skillIcons.ts";
import {
  assignHotbar,
  canAssign,
  cooldownState,
  formatCooldown,
  hotbarKeyLabel,
  HOTBAR_SIZE,
  normalizeHotbar,
  skillDef,
  skillName,
  slotBlock,
  type SlotBlock,
} from "./progression.ts";
import type { UiStore } from "./store.ts";

export interface HotbarActions {
  /** Cast the skill in a slot (the world layer picks the target). */
  cast(skillId: string): void;
  setHotbar(slots: (string | null)[]): void;
  /** Local feedback when a slot can't be used (error code, e.g. "not_enough_mp"). */
  blocked(code: string): void;
}

const BLOCK_CODES: Record<Exclude<SlotBlock, null>, string> = {
  unknown: "unknown_skill",
  locked: "skill_locked",
  cooldown: "cooldown",
  mp: "not_enough_mp",
  dead: "dead",
};
/** A cooldown this close to done is left for the server to judge (our clock estimate may be a bit off). */
const COOLDOWN_GRACE_MS = 400;

/** MIME type used when dragging a skill from the skills window or another slot. */
export const SKILL_DRAG_TYPE = "application/x-mk7-skill";

const SWEEP_MS = 100;

/**
 * Ten skill slots bottom-centre (keys 1–0). Shows the cooldown as a conic sweep with seconds left, greys a
 * skill out when MP is short or the skill is locked, and accepts drops from the skills window. Clicking a
 * slot while a skill is "picked" in the skills window assigns it (click-to-assign for keyboard/touch).
 */
export class Hotbar {
  readonly el: HTMLElement;
  private readonly slots: {
    btn: HTMLButtonElement;
    icon: HTMLElement;
    name: HTMLElement;
    cd: HTMLElement;
    sweep: HTMLElement;
    cost: HTMLElement;
  }[] = [];
  private readonly hint = h("p", { class: "gui-hotbar-hint", role: "status" });
  /** Borrowed trial-ground skill (tutorial lesson 9), shown beside the bar while it lasts. */
  private readonly trial = h("button", { type: "button", class: "gui-hb-trial", hidden: true });
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Skill waiting to be placed (picked in the skills window). */
  private picking: string | null = null;
  private readonly unsub: () => void;
  onPickChange: ((skillId: string | null) => void) | null = null;

  constructor(
    private readonly store: UiStore,
    private readonly actions: HotbarActions,
  ) {
    const row = h("ol", { class: "gui-hotbar-row" });
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const name = h("span", { class: "gui-hb-name" });
      const icon = skillIcon(null, "gui-hb-icon");
      const cd = h("span", { class: "gui-hb-cd", "aria-hidden": "true" });
      const sweep = h("span", { class: "gui-hb-sweep", "aria-hidden": "true" });
      const cost = h("span", { class: "gui-hb-cost", "aria-hidden": "true" });
      const btn = h(
        "button",
        { type: "button", class: "gui-hb-slot empty", "data-slot": i },
        sweep,
        h("span", { class: "gui-hb-key", "aria-hidden": "true" }, hotbarKeyLabel(i)),
        icon,
        name,
        cost,
        cd,
      );
      btn.addEventListener("click", () => this.activate(i));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.clear(i);
      });
      btn.addEventListener("dragstart", (e) => {
        const id = this.bar()[i];
        if (!id || !e.dataTransfer) return e.preventDefault();
        e.dataTransfer.setData(SKILL_DRAG_TYPE, JSON.stringify({ skillId: id, from: i }));
        e.dataTransfer.effectAllowed = "move";
      });
      btn.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types.includes(SKILL_DRAG_TYPE)) {
          e.preventDefault();
          btn.classList.add("drop");
        }
      });
      btn.addEventListener("dragleave", () => btn.classList.remove("drop"));
      btn.addEventListener("drop", (e) => {
        btn.classList.remove("drop");
        const raw = e.dataTransfer?.getData(SKILL_DRAG_TYPE);
        if (!raw) return;
        e.preventDefault();
        try {
          const { skillId } = JSON.parse(raw) as { skillId: string };
          this.assign(i, skillId);
        } catch {
          /* not ours */
        }
      });
      this.slots.push({ btn, icon, name, cd, sweep, cost });
      row.append(h("li", {}, btn));
    }
    this.trial.addEventListener("click", () => {
      const id = this.store.skills?.trialSkill;
      if (!id) return;
      const block = this.blockOf(id);
      if (block) this.actions.blocked(BLOCK_CODES[block]);
      else this.actions.cast(id);
    });
    this.el = h(
      "section",
      { class: "gui-hotbar", "aria-label": "" },
      this.hint,
      h("div", { class: "gui-hotbar-main" }, this.trial, row),
    );
    this.unsub = store.subscribe(["skills", "me"], () => this.render());
    this.render();
  }

  private bar(): (string | null)[] {
    return normalizeHotbar(this.store.skills?.hotbar);
  }

  /** Start click-to-assign: the next slot click puts `skillId` there (Esc or picking null cancels). */
  pick(skillId: string | null) {
    this.picking = skillId;
    this.onPickChange?.(skillId);
    this.render();
  }

  get pickingSkill() {
    return this.picking;
  }

  assign(index: number, skillId: string | null) {
    const known = this.store.skills?.known ?? [];
    if (skillId !== null && !canAssign(skillId, known)) return;
    const next = assignHotbar(this.bar(), index, skillId);
    this.actions.setHotbar(next);
    // Optimistic: the server answers with a fresh "skills"; show the change right away meanwhile.
    if (this.store.skills) this.store.set("skills", { ...this.store.skills, hotbar: next });
  }

  clear(index: number) {
    if (this.bar()[index]) this.assign(index, null);
  }

  /** Key 1–0 or a click. */
  activate(index: number) {
    if (this.picking) {
      const id = this.picking;
      this.pick(null);
      this.assign(index, id);
      return;
    }
    const id = this.bar()[index];
    if (!id) return;
    const block = this.blockOf(id);
    if (block) return this.actions.blocked(BLOCK_CODES[block]);
    this.actions.cast(id);
    const btn = this.slots[index]?.btn;
    btn?.classList.remove("pressed");
    void btn?.offsetWidth;
    btn?.classList.add("pressed");
  }

  private blockOf(id: string): SlotBlock {
    const skills = this.store.skills;
    const me = this.store.me;
    const { remainingMs } = cooldownState(
      skills?.cooldowns?.[id],
      skillDef(id)?.cooldownMs ?? 0,
      this.store.clock.now(Date.now()),
    );
    return slotBlock(id, skills?.known ?? [], {
      mp: me?.mp ?? Infinity,
      dead: me?.dead ?? false,
      remainingMs: remainingMs > COOLDOWN_GRACE_MS ? remainingMs : 0,
      trialSkill: skills?.trialSkill ?? null,
    });
  }

  render() {
    const loc = getLocale();
    this.el.setAttribute("aria-label", t("hotbar.label"));
    this.hint.textContent = this.picking ? t("hotbar.pickHint", { name: skillName(this.picking, loc) }) : "";
    this.el.classList.toggle("picking", !!this.picking);
    const trial = this.store.skills?.trialSkill ?? null;
    this.trial.hidden = !trial;
    this.trial.textContent = trial ? t("hotbar.trial", { name: skillName(trial, loc) }) : "";
    const bar = this.bar();
    bar.forEach((id, i) => {
      const s = this.slots[i]!;
      const def = id ? skillDef(id) : undefined;
      s.btn.classList.toggle("empty", !id);
      s.btn.draggable = !!id;
      s.name.textContent = id ? skillName(id, loc) : "";
      setSkillIcon(s.icon, id);
      s.btn.classList.toggle("has-icon", !s.icon.hidden);
      s.cost.textContent = def && def.mpCost > 0 ? String(def.mpCost) : "";
      s.btn.setAttribute(
        "aria-label",
        id
          ? t("hotbar.slot", { key: hotbarKeyLabel(i), name: skillName(id, loc) })
          : t("hotbar.empty", { key: hotbarKeyLabel(i) }),
      );
      s.btn.title = id ? t("hotbar.slotHint") : this.picking ? "" : t("hotbar.emptyHint");
    });
    this.tick();
  }

  /** Update the cooldown sweep and the usable/greyed state; runs every 100 ms while anything cools down. */
  tick() {
    const skills = this.store.skills;
    const me = this.store.me;
    const bar = this.bar();
    const serverNow = this.store.clock.now(Date.now());
    let cooling = false;
    bar.forEach((id, i) => {
      const s = this.slots[i]!;
      const def = id ? skillDef(id) : undefined;
      const { remainingMs, fraction } = cooldownState(
        id ? skills?.cooldowns?.[id] : undefined,
        def?.cooldownMs ?? 0,
        serverNow,
      );
      if (remainingMs > 0) cooling = true;
      const block = id
        ? slotBlock(id, skills?.known ?? [], {
            mp: me?.mp ?? Infinity,
            dead: me?.dead ?? false,
            remainingMs,
            trialSkill: skills?.trialSkill ?? null,
          })
        : null;
      s.btn.dataset.state = block ?? "ready";
      s.btn.classList.toggle("no-mp", block === "mp");
      s.btn.classList.toggle("locked", block === "locked" || block === "unknown");
      s.sweep.style.setProperty("--cd", `${(fraction * 360).toFixed(1)}deg`);
      s.sweep.hidden = remainingMs <= 0;
      const label = formatCooldown(remainingMs);
      if (s.cd.textContent !== label) s.cd.textContent = label;
    });
    if (cooling && !this.timer) this.timer = setInterval(() => this.tick(), SWEEP_MS);
    else if (!cooling && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  dispose() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.unsub();
    this.el.remove();
  }
}
