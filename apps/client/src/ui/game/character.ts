import { gameData, type ProgressMsg, type StanceId, type StatBlock } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { formatNumber, secondsUntil, speedBonusText } from "./logic.ts";
import {
  adjustAllocation,
  allocationTotal,
  derivedStatLines,
  emptyAllocation,
  nextTier,
  pairOutcome,
  pathRelations,
  pathSlotState,
  schoolDef,
  skillName,
  STAT_KEYS,
  statContribution,
  tierInfo,
  validateAllocation,
  type PathRelation,
  type StatKey,
} from "./progression.ts";
import { confirmButton, GameWindow, type UiStore } from "./store.ts";
import { rankLabel } from "./court.ts"; // phase 6

export interface CharacterActions {
  allocate(points: StatBlock): void;
  resetStats(): void;
  setStance(stance: StanceId): void;
  resign(): void;
  choosePath(slot: "main" | "sub", pathId: string): void;
  /** Get on the fastest horse in the bag, or off (R). */
  toggleMount(): void;
}

/** Character window (C): stats and point allocation, stance, school/rank and the eight paths. */
export class CharacterWindow extends GameWindow {
  private alloc: StatBlock = emptyAllocation();
  private pathPreview: string | null = null;
  private readonly unsubs: (() => void)[];
  private stanceTimer: ReturnType<typeof setInterval> | undefined;
  private stanceWait = h("span");

  constructor(
    private readonly store: UiStore,
    private readonly actions: CharacterActions,
  ) {
    super("char", "char.title", "gui-char");
    this.unsubs = [
      store.subscribe(["progress"], () => {
        // Points were spent or refunded: drop a pending allocation that no longer fits.
        const unspent = store.progress?.unspentStatPoints ?? 0;
        if (allocationTotal(this.alloc) > unspent) this.alloc = emptyAllocation();
        this.render();
      }),
      store.subscribe(["inventory"], () => this.render()),
      store.onMeChange(
        (me) =>
          me ? `${me.level}|${me.maxHp}|${me.maxMp}|${me.speed}|${me.mount}|${JSON.stringify(me.stats)}` : "",
        () => this.render(),
      ),
    ];
  }

  protected override onClose() {
    this.alloc = emptyAllocation();
    this.pathPreview = null;
    clearInterval(this.stanceTimer);
    this.stanceTimer = undefined;
  }

  protected renderBody(): Node[] {
    const p = this.store.progress;
    if (!p) return [h("p", { class: "gui-muted" }, t("skills.loading"))];
    return [
      h(
        "div",
        { class: "gui-char-cols" },
        h("div", { class: "gui-char-col" }, this.statsSection(p), this.derivedSection()),
        h(
          "div",
          { class: "gui-char-col" },
          this.stanceSection(p),
          this.schoolSection(p),
          this.pathSection(p),
        ),
      ),
    ];
  }

  private statsSection(p: ProgressMsg) {
    const loc = getLocale();
    const unspent = p.unspentStatPoints;
    const left = unspent - allocationTotal(this.alloc);
    const rows = STAT_KEYS.map((k) => {
      const add = this.alloc[k];
      const contrib = statContribution(k)
        .map(([d, v]) => t("char.perPoint", { stat: t(`stat.${d}`), v }))
        .join(", ");
      return h(
        "tr",
        {},
        h("th", { scope: "row", title: contrib }, t(`base.${k}`), h("small", {}, k.toUpperCase())),
        h("td", { class: "num" }, formatNumber(p.baseStats[k], loc)),
        h("td", { class: "num add" }, add ? `+${add}` : ""),
        h(
          "td",
          { class: "gui-alloc-btns" },
          h(
            "button",
            {
              type: "button",
              class: "small",
              "data-key": `minus:${k}`,
              "aria-label": t("char.minus", { stat: t(`base.${k}`) }),
              disabled: add <= 0,
              onclick: () => this.adjust(k, -1, unspent),
            },
            "−",
          ),
          h(
            "button",
            {
              type: "button",
              class: "small",
              "data-key": `plus:${k}`,
              "aria-label": t("char.plus", { stat: t(`base.${k}`) }),
              disabled: left <= 0,
              onclick: (e) => this.adjust(k, (e as MouseEvent).shiftKey ? 5 : 1, unspent),
            },
            "+",
          ),
        ),
      );
    });
    const problem = validateAllocation(this.alloc, unspent);
    const resets = p.freeStatResets;
    const scrolls =
      this.store.inventory?.items
        .filter((i) => i.itemDefId === "stat_reset_scroll" && i.location === "bag")
        .reduce((n, i) => n + i.qty, 0) ?? 0;
    return h(
      "section",
      { class: "gui-stats" },
      h(
        "div",
        { class: "gui-bag-head" },
        h("h3", {}, t("char.stats")),
        h("span", { class: unspent > 0 ? "gui-points has" : "gui-points" }, t("char.points", { n: left })),
      ),
      h("table", { class: "gui-stat-table" }, h("tbody", {}, ...rows)),
      h(
        "div",
        { class: "gui-row" },
        h(
          "button",
          {
            type: "button",
            class: "small",
            "data-key": "alloc:confirm",
            disabled: problem !== null,
            onclick: () => this.confirmAlloc(unspent),
          },
          t("char.confirm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "small danger",
            "data-key": "alloc:clear",
            disabled: allocationTotal(this.alloc) === 0,
            onclick: () => {
              this.alloc = emptyAllocation();
              this.render();
            },
          },
          t("char.clear"),
        ),
        confirmButton(
          {
            class: "small danger",
            key: "reset",
            label: t("char.reset"),
            confirmLabel: t("char.resetConfirm"),
            disabled: resets <= 0 && scrolls <= 0,
          },
          () => this.actions.resetStats(),
        ),
      ),
      h(
        "p",
        { class: "gui-hint" },
        resets > 0 ? t("char.freeResets", { n: resets }) : t("char.resetScrolls", { n: scrolls }),
      ),
    );
  }

  private adjust(k: StatKey, delta: number, unspent: number) {
    this.alloc = adjustAllocation(this.alloc, k, delta, unspent);
    this.render();
  }

  private confirmAlloc(unspent: number) {
    if (validateAllocation(this.alloc, unspent) !== null) return;
    this.actions.allocate({ ...this.alloc });
    this.alloc = emptyAllocation();
    this.render();
  }

  private derivedSection() {
    const loc = getLocale();
    const me = this.store.me;
    const rows: [string, string][] = [];
    if (me) {
      rows.push([t("hud.hp"), formatNumber(me.maxHp, loc)], [t("hud.mp"), formatNumber(me.maxMp, loc)]);
      for (const [k, v] of derivedStatLines(me.stats)) rows.push([t(`stat.${k}`), formatNumber(v, loc)]);
      if (typeof me.speed === "number")
        rows.push([
          t("stat.speed"),
          t("char.speed", { v: me.speed.toFixed(2) }) +
            (me.speedMul !== undefined ? ` (${speedBonusText(me.speedMul)})` : ""),
        ]);
      const mount = me.mount ? gameData().itemById.get(me.mount) : undefined;
      rows.push([t("char.mount"), mount ? mount.name[loc] : t("char.onFoot")]);
    }
    const hasHorse = (this.store.inventory?.items ?? []).some(
      (i) => i.location === "bag" && !!gameData().itemById.get(i.itemDefId)?.mount,
    );
    return h(
      "section",
      { class: "gui-derived" },
      h("h3", {}, t("char.derived")),
      rows.length
        ? h("dl", { class: "gui-dl" }, ...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]))
        : h("p", { class: "gui-muted" }, "–"),
      me
        ? h(
            "button",
            {
              type: "button",
              class: "small",
              "data-key": "mount",
              disabled: !me.mount && !hasHorse,
              title: hasHorse || me.mount ? "" : t("char.noHorse"),
              onclick: () => this.actions.toggleMount(),
            },
            t(me.mount ? "char.dismount" : "char.ride"),
          )
        : null,
    );
  }

  private stanceSection(p: ProgressMsg) {
    const loc = getLocale();
    const serverNow = this.store.clock.now(Date.now());
    const wait = secondsUntil(p.stanceReadyAt, serverNow);
    if (wait > 0 && !this.stanceTimer)
      this.stanceTimer = setInterval(() => {
        // Only the countdown text changes each second; a full re-render would disarm confirm buttons.
        const left = secondsUntil(this.store.progress?.stanceReadyAt ?? 0, this.store.clock.now(Date.now()));
        if (left > 0) this.stanceWait.textContent = t("char.stanceWait", { s: left });
        else {
          clearInterval(this.stanceTimer);
          this.stanceTimer = undefined;
          this.render();
        }
      }, 1000);
    const stances = gameData().stances.stances;
    return h(
      "section",
      { class: "gui-stance" },
      h(
        "div",
        { class: "gui-bag-head" },
        h("h3", {}, t("char.stance")),
        (this.stanceWait = h(
          "span",
          { class: "gui-muted" },
          wait > 0 ? t("char.stanceWait", { s: wait }) : "",
        )),
      ),
      h(
        "div",
        { class: "gui-seg", role: "radiogroup", "aria-label": t("char.stance") },
        ...stances.map((s) => {
          const mods = Object.entries(s.modifiers)
            .map(([m, v]) => t(`stance.${m}`, { v: `${v > 0 ? "+" : ""}${Math.round(v * 100)}%` }))
            .join(", ");
          const active = p.stance === s.id;
          return h(
            "button",
            {
              type: "button",
              role: "radio",
              "aria-checked": active ? "true" : "false",
              class: `small${active ? " active" : ""}`,
              "data-key": `stance:${s.id}`,
              disabled: !active && wait > 0,
              title: mods || t("stance.none"),
              onclick: () => !active && this.actions.setStance(s.id),
            },
            s.name[loc],
          );
        }),
      ),
      h(
        "p",
        { class: "gui-hint" },
        (() => {
          const cur = stances.find((s) => s.id === p.stance);
          const mods = Object.entries(cur?.modifiers ?? {})
            .map(([m, v]) => t(`stance.${m}`, { v: `${v > 0 ? "+" : ""}${Math.round(v * 100)}%` }))
            .join(", ");
          return mods || t("stance.none");
        })(),
      ),
    );
  }

  private schoolSection(p: ProgressMsg) {
    const loc = getLocale();
    const school = schoolDef(p.school);
    const tier = tierInfo(p.schoolTier);
    const next = school ? nextTier(p.schoolTier) : null;
    const letters =
      this.store.inventory?.items
        .filter((i) => i.itemDefId === "school_resignation_letter" && i.location === "bag")
        .reduce((n, i) => n + i.qty, 0) ?? 0;
    const lines: Node[] = [
      h(
        "p",
        { class: "gui-school-name" },
        school ? school.name[loc] : t("char.recruit"),
        tier ? h("span", { class: "gui-tag" }, tier.name[loc]) : null,
      ),
    ];
    if (school) lines.push(h("p", { class: "gui-muted" }, school.role[loc]));
    lines.push(
      h(
        "p",
        { class: "gui-muted" },
        // phase 6: the rank of the character's line, by name (ยศสองสาย)
        p.rankMilitary > 0 || p.rankCivil > 0 ? rankLabel(p, loc) : t("char.rankPrivate"),
      ),
    );
    if (next)
      lines.push(
        h(
          "p",
          { class: "gui-hint" },
          t("char.nextTier", {
            name: next.name[loc],
            level: next.levelReq,
            fee: formatNumber(next.fee, loc),
          }),
        ),
      );
    if (p.formerSchools.length)
      lines.push(
        h(
          "p",
          { class: "gui-hint" },
          t("char.formerSchools", {
            list: p.formerSchools.map((s) => schoolDef(s)?.name[loc] ?? s).join(", "),
          }),
        ),
      );
    if (school)
      lines.push(
        confirmButton(
          {
            class: "small danger",
            key: "resign",
            label: t("char.resign"),
            confirmLabel: t("char.resignConfirm"),
            disabled: letters <= 0 && this.store.inventory !== null,
          },
          () => this.actions.resign(),
        ),
        h("p", { class: "gui-hint" }, t("char.resignHint", { n: letters })),
      );
    return h("section", { class: "gui-school" }, h("h3", {}, t("char.school")), ...lines);
  }

  private pathSection(p: ProgressMsg) {
    const loc = getLocale();
    const data = gameData().paths;
    const level = this.store.level;
    const name = (id: string | null) => (id ? (data.paths.find((x) => x.id === id)?.name[loc] ?? id) : "–");
    const mainState = pathSlotState("main", p, level);
    const subState = pathSlotState("sub", p, level);
    const slot: "main" | "sub" | null = mainState === "open" ? "main" : subState === "open" ? "sub" : null;
    const out: Node[] = [
      h("h3", {}, t("char.paths")),
      h(
        "dl",
        { class: "gui-dl" },
        h("dt", {}, t("char.mainPath")),
        h("dd", {}, p.mainPath ? name(p.mainPath) : slotText(mainState, data.mainPathLevel)),
        h("dt", {}, t("char.subPath")),
        h("dd", {}, p.subPath ? name(p.subPath) : slotText(subState, data.subPathLevel)),
      ),
    ];
    if (p.synergySkill)
      out.push(
        h("p", { class: "gui-path-good" }, t("path.synergyActive", { name: skillName(p.synergySkill, loc) })),
      );
    if (p.deviation)
      out.push(
        h(
          "p",
          { class: "gui-path-bad" },
          t("path.deviationActive", {
            dmg: Math.round(data.deviation.damageBonus * 100),
            hp: Math.round(data.deviation.hpLossPercent * 100),
            s: data.deviation.intervalMs / 1000,
          }),
        ),
      );
    if (slot) {
      out.push(
        h("p", { class: "gui-hint" }, t(slot === "main" ? "path.chooseMainHint" : "path.chooseSubHint")),
      );
      const taken = new Set([p.mainPath, p.subPath]);
      out.push(
        h(
          "div",
          { class: "gui-path-grid" },
          ...data.paths
            .filter((x) => !taken.has(x.id))
            .map((x) =>
              h(
                "button",
                {
                  type: "button",
                  class: `gui-path-card${this.pathPreview === x.id ? " active" : ""}`,
                  "data-key": `path:${x.id}`,
                  "aria-pressed": this.pathPreview === x.id ? "true" : "false",
                  onclick: () => {
                    this.pathPreview = x.id;
                    this.render();
                  },
                },
                h("strong", {}, x.name[loc]),
                h("span", { class: "gui-muted" }, x.style[loc]),
              ),
            ),
        ),
      );
      const pick = this.pathPreview && !taken.has(this.pathPreview) ? this.pathPreview : null;
      if (pick) out.push(this.pathDetail(slot, pick, p.mainPath));
    }
    return h("section", { class: "gui-paths" }, ...out);
  }

  private pathDetail(slot: "main" | "sub", pathId: string, main: string | null) {
    const loc = getLocale();
    const data = gameData().paths;
    const def = data.paths.find((x) => x.id === pathId)!;
    const rel = pathRelations(pathId).map((r) => h("li", { class: `rel-${r.kind}` }, relationText(r)));
    const pair = slot === "sub" && main ? pairOutcome(main, pathId) : null;
    return h(
      "div",
      { class: "gui-path-detail" },
      h("h4", {}, def.name[loc], " · ", def.style[loc]),
      rel.length
        ? h("ul", { class: "gui-path-rel" }, ...rel)
        : h("p", { class: "gui-muted" }, t("path.noRelations")),
      pair === "synergy"
        ? h(
            "p",
            { class: "gui-path-good" },
            t("path.pairSynergy", {
              name: skillName(
                data.synergies.find((s) => [s.main, s.sub].includes(pathId))?.unlocksSkill ?? "",
                loc,
              ),
            }),
          )
        : null,
      pair === "deviation"
        ? h(
            "p",
            { class: "gui-path-bad" },
            t("path.pairDeviation", {
              dmg: Math.round(data.deviation.damageBonus * 100),
              hp: Math.round(data.deviation.hpLossPercent * 100),
              s: data.deviation.intervalMs / 1000,
            }),
          )
        : null,
      h("p", { class: "gui-warn" }, t("path.permanent")),
      confirmButton(
        {
          class: "gui-path-confirm",
          key: `choose:${pathId}`,
          label: t(slot === "main" ? "path.chooseMain" : "path.chooseSub", { name: def.name[loc] }),
          confirmLabel: t("path.confirm", { name: def.name[loc] }),
        },
        () => this.actions.choosePath(slot, pathId),
      ),
    );
  }

  dispose() {
    for (const off of this.unsubs) off();
    clearInterval(this.stanceTimer);
    this.el.remove();
  }
}

function slotText(state: string, level: number): string {
  if (state === "locked_main") return t("path.needMain");
  if (state === "locked_level") return t("path.atLevel", { level });
  return t("path.open");
}

function pathName(id: string): string {
  return gameData().paths.paths.find((x) => x.id === id)?.name[getLocale()] ?? id;
}

export function relationText(r: PathRelation): string {
  switch (r.kind) {
    case "strong":
      return t("path.rel.strong", { other: pathName(r.other), x: r.multiplier });
    case "weak":
      return t("path.rel.weak", { other: pathName(r.other), x: r.multiplier });
    case "lowerHp":
      return t("path.rel.lowerHp", { other: pathName(r.other), pct: Math.round(r.bonus * 100) });
    case "synergy":
      return t("path.rel.synergy", { other: pathName(r.other), name: skillName(r.skillId, getLocale()) });
    case "deviation":
      return t("path.rel.deviation", { other: pathName(r.other) });
  }
}
