import type { KnownSkill, SkillDef } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { skillIcon } from "./skillIcons.ts";
import { formatNumber } from "./logic.ts";
import {
  comboViews,
  healPercent,
  skillDef,
  skillMultiplier,
  skillName,
  sortKnown,
  studyableScriptures,
  studyCost,
  upgradeCost,
} from "./progression.ts";
import { SKILL_DRAG_TYPE } from "./hotbar.ts";
import { GameWindow, type UiStore } from "./store.ts";

export interface SkillsActions {
  upgrade(skillId: string): void;
  study(itemId: string): void;
  /** Start click-to-assign on the hotbar. */
  pick(skillId: string | null): void;
  pickedSkill(): string | null;
  /** Ask for a fresh inventory (scriptures live in the bag). */
  requestInventory(): void;
}

/** Skills window (K): known skills, upgrades with qi, scripture study from the bag and the combo list. */
export class SkillsWindow extends GameWindow {
  private readonly unsubs: (() => void)[];

  constructor(
    private readonly store: UiStore,
    private readonly actions: SkillsActions,
  ) {
    super("skills", "skills.title", "gui-skills");
    this.unsubs = [
      store.subscribe(["skills", "inventory"], () => this.render()),
      // "me" changes constantly in combat; only qi and level matter here.
      store.onMeChange(
        (me) => `${me?.qi}|${me?.level}`,
        () => this.render(),
      ),
    ];
  }

  protected override onOpen() {
    this.actions.requestInventory();
  }

  protected renderBody(): Node[] {
    const skills = this.store.skills;
    if (!skills) return [h("p", { class: "gui-muted" }, t("skills.loading"))];
    const loc = getLocale();
    const qi = this.store.me?.qi ?? 0;
    const picked = this.actions.pickedSkill();
    const list = h("ul", { class: "gui-skill-list" });
    const known = sortKnown(skills.known, loc);
    if (known.length === 0) list.append(h("li", { class: "gui-muted" }, t("skills.none")));
    for (const k of known) {
      const def = skillDef(k.skillId);
      if (def) list.append(this.skillRow(def, k, qi, picked === k.skillId));
    }
    const out: Node[] = [
      h(
        "div",
        { class: "gui-skills-head" },
        h("span", { class: "gui-qi" }, t("hud.qi", { n: formatNumber(qi, loc) })),
        h("span", { class: "gui-hint" }, t("skills.hint")),
      ),
      list,
    ];
    if (skills.trialSkill)
      out.push(
        h("p", { class: "gui-trial-note" }, t("skills.trial", { name: skillName(skills.trialSkill, loc) })),
      );
    out.push(this.studySection(skills.known, qi), this.comboSection(skills.known));
    return out;
  }

  private skillRow(def: SkillDef, k: KnownSkill, qi: number, picked: boolean) {
    const loc = getLocale();
    const cost = upgradeCost(def, k.level);
    const haveSet =
      this.store.inventory?.items.some(
        (i) => i.itemDefId === "complete_scripture_set" && i.location === "bag",
      ) ?? true;
    const tags: Node[] = [h("span", { class: "gui-skill-lv" }, t("skills.level", { level: k.level }))];
    if (k.enlightened)
      tags.push(
        h("span", { class: "gui-tag enlightened", title: enlightenedText(def) }, t("skills.enlightened")),
      );
    if (!k.usable) tags.push(h("span", { class: "gui-tag locked" }, t("skills.locked")));
    if (def.type === "passive") tags.push(h("span", { class: "gui-tag" }, t("skills.passive")));
    const name = h(
      "div",
      { class: "gui-skill-name" },
      skillIcon(def.id),
      h("strong", {}, def.name[loc]),
      ...tags,
    );
    const facts = h("p", { class: "gui-skill-facts" }, skillFacts(def, k.level));
    const row = h(
      "li",
      {
        class: `gui-skill${k.usable ? "" : " locked"}${k.enlightened ? " enlightened" : ""}${picked ? " picked" : ""}`,
        draggable: def.type === "active" && k.usable ? "true" : undefined,
      },
      name,
      facts,
    );
    if (k.enlightened && def.enlightenedEffect)
      row.append(h("p", { class: "gui-skill-enl" }, enlightenedText(def)));
    if (!k.usable) row.append(h("p", { class: "gui-hint" }, t("skills.lockedHint")));
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData(SKILL_DRAG_TYPE, JSON.stringify({ skillId: def.id }));
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
    });
    const buttons = h("div", { class: "gui-skill-actions" });
    if (def.type === "active" && k.usable)
      buttons.append(
        h(
          "button",
          {
            type: "button",
            class: `small ghost${picked ? " active" : ""}`,
            "data-key": `pick:${def.id}`,
            "aria-pressed": picked ? "true" : "false",
            onclick: () => this.actions.pick(picked ? null : def.id),
          },
          picked ? t("skills.picking") : t("skills.toHotbar"),
        ),
      );
    if (cost) {
      const short = qi < cost.qi;
      const noSet = cost.needsSet && !haveSet;
      buttons.append(
        h(
          "button",
          {
            type: "button",
            class: "small gui-upgrade",
            "data-key": `up:${def.id}`,
            disabled: short || noSet || !k.usable,
            title: noSet ? t("skills.needSet") : short ? t("gerr.not_enough_qi") : "",
            onclick: () => this.actions.upgrade(def.id),
          },
          t(cost.needsSet ? "skills.upgradeSet" : "skills.upgrade", {
            level: k.level + 1,
            qi: formatNumber(cost.qi, loc),
          }),
        ),
      );
    } else buttons.append(h("span", { class: "gui-muted" }, t("skills.max")));
    row.append(buttons);
    return row;
  }

  private studySection(known: readonly KnownSkill[], qi: number) {
    const loc = getLocale();
    const inv = this.store.inventory;
    const level = this.store.level;
    const items = inv ? studyableScriptures(inv.items, known) : [];
    const list = items.length
      ? h(
          "ul",
          { class: "gui-study-list" },
          ...items.map(({ item, def, skill, alreadyKnown }) => {
            const cost = studyCost(skill);
            const lowLevel = level < def.levelReq;
            const reason = alreadyKnown
              ? t("skills.alreadyKnown")
              : lowLevel
                ? t("tip.levelReq", { level: def.levelReq })
                : qi < cost
                  ? t("gerr.not_enough_qi")
                  : "";
            return h(
              "li",
              { class: `grade-${def.grade}` },
              h("span", { class: "gui-item-name" }, def.name[loc]),
              item.qty > 1 ? h("span", { class: "gui-muted" }, `×${item.qty}`) : null,
              reason ? h("span", { class: "gui-req bad" }, reason) : null,
              h(
                "button",
                {
                  type: "button",
                  class: "small",
                  "data-key": `study:${item.id}`,
                  disabled: !!reason,
                  onclick: () => this.actions.study(item.id),
                },
                t("skills.study", { qi: formatNumber(cost, loc) }),
              ),
            );
          }),
        )
      : h("p", { class: "gui-muted" }, inv ? t("skills.noScriptures") : t("inv.loading"));
    return h(
      "section",
      { class: "gui-study" },
      h("h3", {}, t("skills.studyTitle")),
      h("p", { class: "gui-hint" }, t("skills.studyHint")),
      list,
    );
  }

  private comboSection(known: readonly KnownSkill[]) {
    const loc = getLocale();
    return h(
      "section",
      { class: "gui-combos" },
      h("h3", {}, t("skills.combos")),
      h(
        "ul",
        {},
        ...comboViews(known).map(({ combo, ready }) =>
          h(
            "li",
            { class: ready ? "ready" : "" },
            h("strong", {}, combo.name[loc]),
            h("span", { class: "gui-combo-seq" }, combo.sequence.map((s) => skillName(s, loc)).join(" → ")),
            h(
              "span",
              { class: "gui-muted" },
              t("skills.comboInfo", { s: combo.windowMs / 1000, x: combo.finisherMultiplier }),
            ),
          ),
        ),
      ),
    );
  }

  dispose() {
    for (const off of this.unsubs) off();
    this.el.remove();
  }
}

/** "Single target · range 9 m · 5 s · 16 MP · ×1.40" */
export function skillFacts(def: SkillDef, level: number): string {
  const parts = [t(`skills.target.${def.target}`)];
  if (def.range > 0) parts.push(t("skills.range", { m: def.range }));
  if (def.radius) parts.push(t("skills.radius", { m: def.radius }));
  if (def.cooldownMs > 0) parts.push(t("skills.cooldown", { s: def.cooldownMs / 1000 }));
  if (def.mpCost > 0) parts.push(t("skills.mp", { n: def.mpCost }));
  const mult = skillMultiplier(def, level);
  if (mult !== null) parts.push(t("skills.mult", { x: mult.toFixed(2) }));
  const heal = healPercent(def, level);
  if (heal !== null) parts.push(t("skills.heal", { pct: Math.round(heal * 1000) / 10 }));
  for (const b of def.buffs) parts.push(buffText(b));
  return parts.join(" · ");
}

export function buffText(b: { stat: string; value: number; durationMs: number; target: string }): string {
  const pct = Math.abs(b.value) < 1 && b.stat !== "stun" ? `${Math.round(b.value * 100)}%` : String(b.value);
  return t("skills.buff", {
    stat: t(`buff.${b.stat}`),
    v: b.value > 0 && !pct.startsWith("+") ? `+${pct}` : pct,
    s: b.durationMs / 1000,
    who: t(`buff.on.${b.target}`),
  });
}

function enlightenedText(def: SkillDef): string {
  return def.enlightenedEffect
    ? t("skills.enlightenedEffect", { effect: buffText(def.enlightenedEffect) })
    : t("skills.enlightened");
}
