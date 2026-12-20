import type { QuestDef, QuestState } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { gameData, type Locale } from "@mk7/shared";
import { h } from "../dom.ts";
import { itemIcon } from "./itemIcons.ts";
import { objectiveLines, questDef, rewardParts, trackedQuests } from "./progression.ts";
import { GameWindow, type UiStore } from "./store.ts";

const npcName = (id: string, loc: Locale) => gameData().npcs.find((n) => n.id === id)?.name[loc] ?? id;

function objectiveList(def: QuestDef, state: QuestState | undefined) {
  const loc = getLocale();
  return h(
    "ul",
    { class: "gui-obj" },
    ...objectiveLines(def, state, loc).map((o) => h("li", { class: o.done ? "done" : "" }, t(o.key, o.vars))),
  );
}

export function rewardList(def: QuestDef) {
  const loc = getLocale();
  const parts = rewardParts(def, loc);
  return h(
    "ul",
    { class: "gui-rewards" },
    ...parts.map((r) =>
      h(
        "li",
        { class: r.grade ? `grade-${r.grade}` : "" },
        r.itemId ? itemIcon(r.itemId, "", r.grade) : null,
        t(r.key, r.vars),
      ),
    ),
  );
}

/** Top-right list of active quests with live objective progress. Click a quest to open the log. */
export class QuestTracker {
  readonly el = h("section", { class: "gui-tracker", "aria-label": "" });
  private collapsed = false;
  private readonly unsub: () => void;

  constructor(
    private readonly store: UiStore,
    private readonly openLog: (questId: string) => void,
    /** "Go" button: walk to the quest's next step (or open the window it needs). */
    private readonly go: ((questId: string) => void) | null = null,
  ) {
    this.unsub = store.subscribe(["quests"], () => this.render());
    this.render();
  }

  render() {
    const loc = getLocale();
    const list = trackedQuests(this.store.quests);
    this.el.setAttribute("aria-label", t("quest.tracker"));
    this.el.hidden = list.length === 0 && (this.store.quests?.available.length ?? 0) === 0;
    const toggle = h(
      "button",
      {
        type: "button",
        class: "gui-tracker-toggle",
        "aria-expanded": this.collapsed ? "false" : "true",
        onclick: () => {
          this.collapsed = !this.collapsed;
          this.render();
        },
      },
      t("quest.tracker"),
      h("span", { "aria-hidden": "true" }, this.collapsed ? " ▸" : " ▾"),
    );
    const items = this.collapsed
      ? []
      : list.map(({ def, state }) =>
          h(
            "li",
            { class: state.complete ? "complete" : "" },
            h(
              "div",
              { class: "gui-tracker-row" },
              h(
                "button",
                { type: "button", class: "gui-tracker-name", onclick: () => this.openLog(def.id) },
                def.name[loc],
              ),
              this.go
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "gui-tracker-go",
                      "data-quest": def.id,
                      title: t(state.complete ? "quest.goTurnIn" : "quest.goHint"),
                      onclick: () => this.go?.(def.id),
                    },
                    t("quest.go"),
                  )
                : null,
            ),
            state.complete
              ? h("p", { class: "gui-tracker-done" }, t("quest.readyToTurnIn"))
              : objectiveList(def, state),
          ),
        );
    const avail = this.store.quests?.available.length ?? 0;
    const body: Node[] = [toggle];
    if (!this.collapsed) {
      body.push(h("ol", { class: "gui-tracker-list" }, ...items));
      if (avail > 0) {
        // Name where the next new quest is handed out, with a button that walks there.
        const firstId = this.store.quests!.available[0]!;
        const first = questDef(firstId);
        const giver = first?.giver && first.giver !== "school_master" ? npcName(first.giver, loc) : null;
        body.push(
          h(
            "div",
            { class: "gui-tracker-row gui-tracker-new" },
            h(
              "p",
              { class: "gui-hint" },
              giver
                ? t("quest.availableAt", { n: avail, npc: giver })
                : t("quest.availableCount", { n: avail }),
            ),
            this.go && giver
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "gui-tracker-go",
                    "data-quest": firstId,
                    title: t("quest.goAccept"),
                    onclick: () => this.go?.(firstId),
                  },
                  t("quest.go"),
                )
              : null,
          ),
        );
      }
    }
    this.el.replaceChildren(...body);
  }

  dispose() {
    this.unsub();
    this.el.remove();
  }
}

/** Quest log (L): active quests with description, objectives and rewards; completed and available lists. */
export class QuestLog extends GameWindow {
  private selected: string | null = null;
  private readonly unsub: () => void;

  constructor(private readonly store: UiStore) {
    super("quests", "quest.log", "gui-quests");
    this.unsub = store.subscribe(["quests"], () => this.render());
  }

  show(questId: string) {
    this.selected = questId;
    if (this.isOpen) this.render();
    else this.open();
  }

  protected renderBody(): Node[] {
    const q = this.store.quests;
    if (!q) return [h("p", { class: "gui-muted" }, t("skills.loading"))];
    const loc = getLocale();
    const active = trackedQuests(q);
    const sel =
      active.find((a) => a.def.id === this.selected) ??
      (this.selected && questDef(this.selected)
        ? { def: questDef(this.selected)!, state: undefined }
        : null) ??
      active[0] ??
      null;
    const entry = (id: string, cls: string, label: string) =>
      h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: `gui-quest-item ${cls}${sel?.def.id === id ? " active" : ""}`,
            "data-key": `q:${id}`,
            onclick: () => {
              this.selected = id;
              this.render();
            },
          },
          label,
        ),
      );
    const nav = h(
      "nav",
      { class: "gui-quest-nav" },
      h("h3", {}, t("quest.active", { n: active.length })),
      active.length
        ? h(
            "ul",
            {},
            ...active.map(({ def, state }) => entry(def.id, state.complete ? "complete" : "", def.name[loc])),
          )
        : h("p", { class: "gui-muted" }, t("quest.noneActive")),
      h("h3", {}, t("quest.available", { n: q.available.length })),
      q.available.length
        ? h("ul", {}, ...q.available.map((id) => entry(id, "available", questDef(id)?.name[loc] ?? id)))
        : h("p", { class: "gui-muted" }, t("quest.noneAvailable")),
      h("h3", {}, t("quest.completed", { n: q.completed.length })),
      q.completed.length
        ? h("ul", {}, ...q.completed.map((id) => entry(id, "done", questDef(id)?.name[loc] ?? id)))
        : h("p", { class: "gui-muted" }, "–"),
    );
    const detail = sel
      ? h(
          "article",
          { class: "gui-quest-detail" },
          h("h3", {}, sel.def.name[loc]),
          h(
            "p",
            { class: "gui-muted" },
            sel.state
              ? sel.state.complete
                ? t("quest.readyToTurnIn")
                : t("quest.inProgress")
              : q.completed.includes(sel.def.id)
                ? t("quest.done")
                : t("quest.notStarted", { level: sel.def.levelReq }),
          ),
          h("p", {}, sel.def.desc[loc]),
          h("h4", {}, t("quest.objectives")),
          objectiveList(
            sel.def,
            sel.state ?? (q.completed.includes(sel.def.id) ? doneState(sel.def) : undefined),
          ),
          h("h4", {}, t("quest.rewards")),
          rewardList(sel.def),
        )
      : h("p", { class: "gui-muted" }, t("quest.noneActive"));
    return [h("div", { class: "gui-quest-cols" }, nav, detail)];
  }

  dispose() {
    this.unsub();
    this.el.remove();
  }
}

function doneState(def: QuestDef): QuestState {
  return { questId: def.id, progress: def.objectives.map((o) => o.count), complete: true };
}
