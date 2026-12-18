import {
  courtRank,
  gameData,
  promotionBlocker,
  type CourtEventMsg,
  type CourtMsg,
  type ExamMsg,
  type Locale,
  type RankDef,
  type RankLine,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { formatNumber, itemName, type InventoryMsg, type ToastSpec } from "./logic.ts";
import { ServerClock } from "./progression.ts";
import { confirmButton, GameWindow } from "./store.ts";

/**
 * Phase 6 court window (GAME_SPEC 7): ranks of both lines, imperial favour, the daily edict, tributes, favour
 * rewards, the audience, the weekly eunuch event, exile / redemption, the weekly exam and memorials.
 * Everything here only shows the server's "court" / "exam" state and sends intents; the server decides.
 */

export { PHASE6_COURT_ERRORS } from "./courtErrors.ts";

const court = () => gameData().court;

/** Rank name of a line (9 lowest … 1 highest); 0 = recruit, outside the ranks. */
export function rankName(line: RankLine | null, rank: number, loc: Locale): string {
  if (!line || rank <= 0) return t("court.noRank");
  const def = court().ranks.ranks.find((r) => r.rank === rank);
  return def ? def.names[line][loc] : String(rank);
}

/** "ขั้น 9 · นายสิบ" from the two rank columns (the better line counts). */
export function rankLabel(p: { rankMilitary: number; rankCivil: number }, loc: Locale): string {
  const r = courtRank(p.rankMilitary, p.rankCivil);
  if (!r.line) return t("court.noRank");
  return t("court.rankLabel", {
    n: r.rank,
    name: rankName(r.line, r.rank, loc),
    line: t(`court.line.${r.line}`),
  });
}

export interface PromotionView {
  toRank: number;
  def: RankDef;
  /** Server error code that would refuse it now (shown as the reason), or null when it can be requested. */
  blocker: string | null;
  merit: number;
}

/** The next rank and what is still missing (the server checks again; this is only the display). */
export function nextPromotion(c: CourtMsg, level: number): PromotionView | null {
  if (!c.line || c.rank <= 1) return null;
  const toRank = c.rank - 1;
  const def = court().ranks.ranks.find((r) => r.rank === toRank);
  if (!def) return null;
  const merit = c.line === "civil" ? c.meritCivil : c.meritMilitary;
  const blocker = promotionBlocker(
    court().ranks,
    {
      line: c.line,
      rank: c.rank,
      level,
      favor: c.favor,
      merit,
      bestExamGrade: c.bestExamGrade,
      status: c.status,
    },
    toRank,
  );
  return { toRank, def, blocker, merit };
}

/** The next favour reward tier not reached yet (null at the top). */
export function nextRewardTier(favor: number) {
  return court().court.rewards.find((r) => r.favor > favor) ?? null;
}

/** Seconds left on the current exam question, by the server clock. */
export function examSecondsLeft(exam: ExamMsg | null, serverNow: number): number | null {
  const q = exam?.question;
  if (!q) return null;
  return Math.max(0, Math.ceil((q.deadline - serverNow) / 1000));
}

/** Toasts for a court event (text resolved later with t()). */
export function courtToasts(ev: CourtEventMsg, loc: Locale): ToastSpec[] {
  switch (ev.kind) {
    case "favor":
      if (!ev.delta) return [];
      return [
        {
          kind: ev.delta > 0 ? "gain" : "error",
          key: ev.delta > 0 ? "court.toast.favorUp" : "court.toast.favorDown",
          vars: { n: Math.abs(ev.delta) },
        },
      ];
    case "rank":
      return [
        {
          kind: "level",
          key: "court.toast.rank",
          vars: { name: rankName(ev.line, ev.to, loc), n: ev.to },
          rare: ev.to <= 3,
        },
      ];
    case "unlocked":
      return [{ kind: "level", key: "court.toast.unlocked", vars: { n: ev.favor }, rare: true }];
    case "exiled":
      return [{ kind: "error", key: "court.toast.exiled", vars: {} }];
    case "redeemed":
      return [{ kind: "level", key: "court.toast.redeemed", vars: {} }];
    case "rebel":
      return [{ kind: "error", key: "court.toast.rebel", vars: {} }];
    case "reward": {
      const r = court().court.rewards.find((x) => x.id === ev.rewardId);
      return [
        { kind: "level", key: "court.toast.reward", vars: { name: r?.name[loc] ?? ev.rewardId }, rare: true },
      ];
    }
    case "eunuch":
      return [
        { kind: ev.favor < 0 ? "error" : "info", key: "court.toast.eunuch", vars: { text: ev.text[loc] } },
      ];
    case "examGraded":
      return [
        ev.grade
          ? {
              kind: "level",
              key: "court.toast.examPassed",
              vars: { grade: t(`court.grade.${ev.grade}`), score: ev.score },
              rare: ev.grade === "jinshi",
            }
          : { kind: "info", key: "court.toast.examFailed", vars: { score: ev.score } },
      ];
    case "examTitle":
      return [
        {
          kind: "level",
          key: "court.toast.examTitle",
          vars: { title: t(`court.title.${ev.title}`) },
          rare: true,
        },
      ];
    case "memorialFiled":
      return [{ kind: "info", key: "court.toast.memorialFiled", vars: { name: ev.targetName } }];
    case "memorialResolved":
      return [
        {
          kind: ev.success === (ev.role === "accuser") ? "gain" : "error",
          key: `court.toast.memorial.${ev.role}.${ev.success ? "upheld" : "rejected"}`,
          vars: {},
        },
      ];
    case "audience":
      return [{ kind: "info", key: "court.toast.audience", vars: { text: ev.line[loc] } }];
  }
}

export class CourtUiState {
  court: CourtMsg | null = null;
  exam: ExamMsg | null = null;
  inventory: InventoryMsg | null = null;
  level = 1;
  readonly clock = new ServerClock();
  private listeners = new Set<() => void>();
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed() {
    for (const l of [...this.listeners]) l();
  }
  /** Server time stamps of "court" / "exam" keep the exam countdown honest. */
  stamp(asOf: number, recvAt = Date.now()) {
    this.clock.add(asOf - recvAt);
  }
  bag(itemId: string): number {
    return (this.inventory?.items ?? [])
      .filter((i) => i.itemDefId === itemId && i.location === "bag")
      .reduce((s, i) => s + i.qty, 0);
  }
}

export interface CourtActions {
  send(type: string, payload: unknown): void;
}

type Tab = "court" | "favor" | "exam" | "memorials";

const compact = (xs: (Node | null | false | undefined)[]): Node[] => xs.filter((x): x is Node => !!x);

export class CourtWindow extends GameWindow {
  /** The envoy the window was opened at (actions need it in range); null when opened from the menu. */
  npcId: string | null = null;
  private tab: Tab = "court";
  private memorialTarget = "";
  private memorialCharge = "";
  private readonly off: () => void;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly st: CourtUiState,
    private readonly actions: CourtActions,
  ) {
    super("court", "court.title", "gui-court");
    this.off = st.subscribe(() => this.render());
  }

  show(npcId: string | null) {
    this.npcId = npcId;
    if (this.isOpen) this.render();
    else this.open();
  }

  dispose() {
    this.off();
    if (this.timer) clearInterval(this.timer);
  }

  protected override onOpen() {
    this.actions.send("court", {});
    this.timer = setInterval(() => {
      if (this.tab === "exam" && this.st.exam?.question) this.render();
    }, 1000);
  }

  protected override onClose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.npcId = null;
  }

  private send(type: string, payload: Record<string, unknown> = {}) {
    this.actions.send(type, this.npcId ? { npcId: this.npcId, ...payload } : payload);
  }

  private envoyButton(key: string, label: string, onclick: () => void, disabled = false) {
    return h(
      "button",
      {
        type: "button",
        class: "small",
        "data-key": key,
        disabled: disabled || !this.npcId,
        title: this.npcId ? "" : t("court.needEnvoy"),
        onclick,
      },
      label,
    );
  }

  protected renderBody(): Node[] {
    const c = this.st.court;
    if (!c) return [h("p", { class: "gui-muted" }, t("court.loading"))];
    const tabs = h(
      "div",
      { class: "gui-seg", role: "tablist" },
      ...(["court", "favor", "exam", "memorials"] as const).map((id) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: `small${this.tab === id ? " active" : ""}`,
            "aria-selected": String(this.tab === id),
            "data-key": `tab:${id}`,
            onclick: () => {
              this.tab = id;
              this.render();
            },
          },
          t(`court.tab.${id}`),
        ),
      ),
    );
    const body =
      this.tab === "court"
        ? this.courtTab(c)
        : this.tab === "favor"
          ? this.favorTab(c)
          : this.tab === "exam"
            ? this.examTab()
            : this.memorialTab(c);
    return [this.header(c), tabs, ...body];
  }

  private header(c: CourtMsg): Node {
    const loc = getLocale();
    const emp = court().emperors.emperors.find((e) => e.id === c.season.emperorId);
    return h(
      "div",
      { class: "gui-court-head" },
      h(
        "p",
        {},
        h("strong", {}, emp ? `${emp.name[loc]} (${emp.reign[loc]})` : c.season.emperorId),
        " · ",
        t("court.season", { n: c.season.number }),
      ),
      emp
        ? h(
            "p",
            { class: "gui-muted" },
            t("court.likes", { list: emp.likes.map((x) => x[loc]).join(", ") }),
            " · ",
            t("court.dislikes", { list: emp.dislikes.map((x) => x[loc]).join(", ") }),
          )
        : null,
      h(
        "p",
        {},
        rankLabel(c, loc),
        " · ",
        c.favorUnlocked ? t("court.favor", { n: formatNumber(c.favor, loc) }) : t("court.favorLocked"),
        " · ",
        t(`court.status.${c.status}`),
      ),
    );
  }

  private courtTab(c: CourtMsg): Node[] {
    const loc = getLocale();
    const cfg = court().court;
    const out: (Node | null)[] = [];
    // Merit of both lines.
    out.push(
      h(
        "p",
        { class: "gui-muted" },
        t("court.merit", {
          mil: formatNumber(c.meritMilitary, loc),
          civ: formatNumber(c.meritCivil, loc),
          today: c.killMeritToday,
          cap: cfg.merit.monsterKill.dailyCap,
        }),
      ),
    );
    if (c.bestExamGrade)
      out.push(
        h("p", { class: "gui-muted" }, t("court.bestGrade", { grade: t(`court.grade.${c.bestExamGrade}`) })),
      );
    if (c.titles.length)
      out.push(
        h(
          "p",
          { class: "gui-muted" },
          t("court.titles", { list: c.titles.map((x) => t(`court.title.${x}`)).join(", ") }),
        ),
      );

    // Exile.
    if (c.status === "exiled") {
      out.push(h("h4", {}, t("court.exile.title")));
      if (!c.exilePath)
        out.push(
          h("p", { class: "gui-hint" }, t("court.exile.hint")),
          h(
            "div",
            { class: "gui-row" },
            confirmButton(
              {
                class: "small",
                key: "exile:redeem",
                label: t("court.exile.redeem"),
                confirmLabel: t("court.confirm"),
              },
              () => this.actions.send("exileChoose", { path: "redeem" }),
            ),
            confirmButton(
              {
                class: "small danger",
                key: "exile:rebel",
                label: t("court.exile.rebel"),
                confirmLabel: t("court.exile.rebelConfirm"),
              },
              () => this.actions.send("exileChoose", { path: "rebel" }),
            ),
          ),
        );
      else {
        const need = cfg.exile.redemption.kills;
        out.push(
          h("p", {}, t("court.exile.progress", { n: c.redemptionKills, max: need })),
          this.envoyButton(
            "redeem",
            t("court.exile.report"),
            () => this.send("redeemComplete"),
            c.redemptionKills < need,
          ),
        );
      }
      return compact(out);
    }
    if (c.status === "rebel") return compact([...out, h("p", { class: "gui-hint" }, t("court.rebelHint"))]);

    // Daily edict.
    out.push(h("h4", {}, t("court.edict.title")));
    const edict = c.edict ? cfg.edicts.list.find((e) => e.id === c.edict!.id) : undefined;
    if (!c.edict || !edict)
      out.push(h("p", { class: "gui-muted" }, t("court.edict.none", { level: cfg.edicts.levelReq })));
    else
      out.push(
        h("p", {}, h("strong", {}, edict.name[loc])),
        h("p", { class: "gui-muted" }, edict.desc[loc]),
        h(
          "p",
          {},
          c.edict.done
            ? t("court.edict.done")
            : t("court.edict.progress", {
                n: c.edict.count,
                max: edict.count,
                favor: edict.favor,
                silver: edict.silver,
              }),
        ),
        c.edict.done
          ? null
          : this.envoyButton(
              "edict",
              t("court.edict.report"),
              () => this.send("edictComplete"),
              c.edict.count < edict.count,
            ),
      );

    // Promotion.
    out.push(h("h4", {}, t("court.promote.title")));
    const p = nextPromotion(c, this.st.level);
    if (!c.line) out.push(h("p", { class: "gui-muted" }, t("court.promote.noLine")));
    else if (!p) out.push(h("p", { class: "gui-muted" }, t("court.promote.top")));
    else {
      const req = p.def.promotion!;
      const lineReq = req[c.line];
      out.push(
        h("p", {}, t("court.promote.next", { n: p.toRank, name: rankName(c.line, p.toRank, loc) })),
        h(
          "p",
          { class: "gui-muted" },
          t("court.promote.req", {
            level: req.levelReq,
            merit: formatNumber(lineReq.merit, loc),
            have: formatNumber(p.merit, loc),
            favor: req.favorReq,
            fee: formatNumber(req.feeSilver, loc),
          }),
          lineReq.examGrade
            ? ` · ${t("court.promote.exam", { grade: t(`court.grade.${lineReq.examGrade}`) })}`
            : "",
        ),
        p.blocker === "rank_by_ranking"
          ? h("p", { class: "gui-hint" }, t("court.promote.ranking"))
          : p.blocker
            ? h("p", { class: "gui-hint" }, t(`gerr.${p.blocker}`))
            : confirmButton(
                {
                  class: "small gui-primary",
                  key: "promote",
                  label: t("court.promote.do", { name: rankName(c.line, p.toRank, loc) }),
                  confirmLabel: t("court.confirm"),
                  disabled: !this.npcId,
                },
                () => this.send("promoteRank", { toRank: p.toRank }),
              ),
      );
    }

    // Audience.
    if (c.line && c.rank > 0 && c.rank <= cfg.audience.maxRank)
      out.push(
        h("h4", {}, t("court.audience.title")),
        this.envoyButton(
          "audience",
          t("court.audience.do"),
          () => this.send("audience"),
          c.audienceToday || !c.favorUnlocked,
        ),
      );

    // Eunuch event.
    if (c.eunuch) {
      const ev = cfg.eunuchEvents.find((e) => e.id === c.eunuch!.eventId);
      if (ev) {
        out.push(h("h4", {}, t("court.eunuch.title", { name: ev.eunuch[loc] })), h("p", {}, ev.text[loc]));
        if (c.eunuch.outcome) out.push(h("p", { class: "gui-hint" }, c.eunuch.outcome[loc]));
        else
          out.push(
            h(
              "div",
              { class: "gui-row" },
              ...ev.choices.map((ch) =>
                confirmButton(
                  {
                    class: "small",
                    key: `eunuch:${ch.id}`,
                    label: ch.costSilver
                      ? `${ch.label[loc]} (${formatNumber(ch.costSilver, loc)})`
                      : ch.label[loc],
                    confirmLabel: t("court.confirm"),
                  },
                  () => this.actions.send("eunuchRespond", { choiceId: ch.id }),
                ),
              ),
            ),
          );
      }
    }
    return compact(out);
  }

  private favorTab(c: CourtMsg): Node[] {
    const loc = getLocale();
    const cfg = court().court;
    if (!c.favorUnlocked) return [h("p", { class: "gui-hint" }, t("court.favorLockedHint"))];
    const next = nextRewardTier(c.favor);
    const tributes = cfg.tributes.list.map((tr) => {
      const cost = tr.itemId
        ? `${itemName(gameData().itemById.get(tr.itemId), tr.itemId, loc)} ×${tr.qty ?? 1} (${this.st.bag(tr.itemId)})`
        : formatNumber(tr.silver, loc);
      return h(
        "li",
        { class: "gui-fol-card" },
        h("span", {}, `${tr.name[loc]} — ${cost} → +${tr.favor}`),
        this.envoyButton(
          `tribute:${tr.id}`,
          t("court.tribute.give"),
          () => this.send("tribute", { tributeId: tr.id }),
          c.tributesToday >= cfg.tributes.perDay || c.status !== "loyal",
        ),
      );
    });
    const rewards = cfg.rewards.map((r) => {
      const claimed = c.rewardsClaimed.includes(r.id);
      return h(
        "li",
        { class: "gui-fol-card" },
        h("span", {}, `${r.name[loc]} — ${formatNumber(r.favor, loc)}`),
        claimed
          ? h("span", { class: "gui-tag" }, t("court.reward.claimed"))
          : this.envoyButton(
              `reward:${r.id}`,
              t("court.reward.claim"),
              () => this.send("claimFavorReward", { rewardId: r.id }),
              c.favor < r.favor,
            ),
      );
    });
    return compact([
      h(
        "p",
        { class: "gui-muted" },
        t("court.favorRules", {
          decay: Math.round(cfg.favor.dailyDecayRate * 100),
          exile: cfg.favor.exileBelow,
          grace: cfg.favor.missedEdict.graceDays,
        }),
      ),
      next
        ? h(
            "p",
            {},
            t("court.reward.next", { name: next.name[loc], n: formatNumber(next.favor - c.favor, loc) }),
          )
        : null,
      h("h4", {}, t("court.tribute.title", { n: c.tributesToday, max: cfg.tributes.perDay })),
      h("ul", { class: "gui-fol-list" }, ...tributes),
      h("h4", {}, t("court.reward.title")),
      h("ul", { class: "gui-fol-list" }, ...rewards),
    ]);
  }

  private examTab(): Node[] {
    const loc = getLocale();
    const e = this.st.exam;
    if (!e) return [h("p", { class: "gui-muted" }, t("court.loading"))];
    const cfg = court().court.exam;
    const when = new Date(e.opensAt).toLocaleString(loc === "th" ? "th-TH" : "en-US", {
      weekday: "long",
      hour: "2-digit",
      minute: "2-digit",
    });
    const out: (Node | null)[] = [
      h(
        "p",
        { class: "gui-muted" },
        t("court.exam.rules", { when, n: cfg.questions, s: cfg.secondsPerQuestion, level: e.levelReq }),
      ),
    ];
    if (e.bestGrade)
      out.push(
        h("p", { class: "gui-muted" }, t("court.bestGrade", { grade: t(`court.grade.${e.bestGrade}`) })),
      );
    if (e.status === "none")
      out.push(
        e.open
          ? this.envoyButton(
              "examStart",
              t("court.exam.start"),
              () => this.send("examStart"),
              this.st.level < e.levelReq,
            )
          : h("p", { class: "gui-hint" }, t("court.exam.closed")),
      );
    else if (e.status === "active" && e.question) {
      const q = e.question;
      const left = examSecondsLeft(e, this.st.clock.now(Date.now())) ?? 0;
      out.push(
        h("p", {}, t("court.exam.progress", { i: q.index + 1, n: q.total, score: e.score, s: left })),
        h("p", { class: "gui-court-q" }, q.text[loc]),
        h(
          "div",
          { class: "gui-court-choices" },
          ...q.choices.map((ch, i) =>
            h(
              "button",
              {
                type: "button",
                class: "small",
                "data-key": `ans:${q.index}:${i}`,
                onclick: () => this.actions.send("examAnswer", { index: q.index, choice: i }),
              },
              `${"ABCD"[i]}. ${ch[loc]}`,
            ),
          ),
        ),
      );
    } else
      out.push(
        h(
          "p",
          {},
          t("court.exam.result", {
            score: e.score,
            n: e.total,
            grade: e.grade ? t(`court.grade.${e.grade}`) : t("court.exam.noGrade"),
          }),
        ),
        e.title ? h("p", { class: "gui-hint" }, t("court.title." + e.title)) : null,
      );
    if (e.answered.length)
      out.push(
        h(
          "p",
          { class: "gui-muted" },
          e.answered.map((a) => (a.correct ? "●" : a.late ? "◌" : "○")).join(" "),
        ),
      );
    return compact(out);
  }

  private memorialTab(c: CourtMsg): Node[] {
    const loc = getLocale();
    const cfg = court().court.memorial;
    const charges = cfg.charges;
    if (!this.memorialCharge) this.memorialCharge = charges[0]!.id;
    const chargeName = (id: string) => charges.find((x) => x.id === id)?.name[loc] ?? id;
    const row = (m: CourtMsg["memorials"]["mine"][number], vote: boolean) =>
      h(
        "li",
        { class: "gui-fol-card" },
        h(
          "span",
          {},
          t("court.memorial.row", {
            accuser: m.accuserName,
            target: m.targetName,
            charge: chargeName(m.charge),
            evidence: m.evidence,
            yes: m.support,
            no: m.oppose,
          }),
          " · ",
          m.status === "open"
            ? t("court.memorial.open", {
                at: new Date(m.resolveAt).toLocaleString(loc === "th" ? "th-TH" : "en-US"),
              })
            : t(m.success ? "court.memorial.upheld" : "court.memorial.rejected"),
        ),
        vote && m.myVote === null && m.status === "open"
          ? h(
              "span",
              {},
              h(
                "button",
                {
                  type: "button",
                  class: "small",
                  "data-key": `vote:${m.id}:y`,
                  onclick: () => this.actions.send("voteMemorial", { memorialId: m.id, support: true }),
                },
                t("court.memorial.support"),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "small",
                  "data-key": `vote:${m.id}:n`,
                  onclick: () => this.actions.send("voteMemorial", { memorialId: m.id, support: false }),
                },
                t("court.memorial.oppose"),
              ),
            )
          : null,
      );
    const canFile =
      !!c.line && c.rank > 0 && c.rank <= cfg.maxRank && c.status === "loyal" && !c.memorials.filedThisWeek;
    const target = h("input", {
      type: "text",
      maxlength: "32",
      "data-key": "memorial:target",
      value: this.memorialTarget,
      placeholder: t("court.memorial.target"),
      "aria-label": t("court.memorial.target"),
      oninput: (ev: Event) => (this.memorialTarget = (ev.target as HTMLInputElement).value),
    });
    const charge = h(
      "select",
      {
        "data-key": "memorial:charge",
        "aria-label": t("court.memorial.charge"),
        onchange: (ev: Event) => (this.memorialCharge = (ev.target as HTMLSelectElement).value),
      },
      ...charges.map((x) =>
        h("option", { value: x.id, selected: x.id === this.memorialCharge }, x.name[loc]),
      ),
    );
    return compact([
      h(
        "p",
        { class: "gui-muted" },
        t("court.memorial.rules", {
          rank: cfg.maxRank,
          cost: formatNumber(cfg.costSilver, loc),
          hours: cfg.voteHours,
          voter: cfg.voterMaxRank,
        }),
      ),
      c.trophies.length
        ? h(
            "p",
            { class: "gui-muted" },
            t("court.memorial.trophies", {
              list: c.trophies.map((x) => `${x.targetName} ×${x.count}`).join(", "),
            }),
          )
        : null,
      canFile
        ? h(
            "div",
            { class: "gui-row" },
            target,
            charge,
            confirmButton(
              {
                class: "small danger",
                key: "memorial:file",
                label: t("court.memorial.file"),
                confirmLabel: t("court.memorial.fileConfirm", { cost: formatNumber(cfg.costSilver, loc) }),
              },
              () => {
                const name = this.memorialTarget.trim();
                if (name)
                  this.actions.send("fileMemorial", { targetName: name, charge: this.memorialCharge });
              },
            ),
          )
        : h(
            "p",
            { class: "gui-hint" },
            c.memorials.filedThisWeek
              ? t("gerr.memorial_limit")
              : t("court.memorial.cannot", { rank: cfg.maxRank }),
          ),
      c.memorials.mine.length ? h("h4", {}, t("court.memorial.mine")) : null,
      c.memorials.mine.length
        ? h("ul", { class: "gui-fol-list" }, ...c.memorials.mine.map((m) => row(m, false)))
        : null,
      c.memorials.againstMe.length ? h("h4", {}, t("court.memorial.against")) : null,
      c.memorials.againstMe.length
        ? h("ul", { class: "gui-fol-list" }, ...c.memorials.againstMe.map((m) => row(m, false)))
        : null,
      c.memorials.votable.length ? h("h4", {}, t("court.memorial.votable")) : null,
      c.memorials.votable.length
        ? h("ul", { class: "gui-fol-list" }, ...c.memorials.votable.map((m) => row(m, true)))
        : null,
    ]);
  }
}
