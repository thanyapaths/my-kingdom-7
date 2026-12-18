import { gameData } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { formatNumber } from "./logic.ts";
import { bonusParts, meridianViews } from "./progression.ts";
import { GameWindow, type UiStore } from "./store.ts";

/** Meridians window (M): 12 lines × 5 points, each opened with qi from a character level onwards. */
export class MeridiansWindow extends GameWindow {
  private readonly unsubs: (() => void)[];

  constructor(
    private readonly store: UiStore,
    private readonly open_: (meridianId: string) => void,
  ) {
    super("meridians", "mer.title", "gui-meridians");
    this.unsubs = [
      store.subscribe(["progress"], () => this.render()),
      store.onMeChange(
        (me) => `${me?.qi}|${me?.level}`,
        () => this.render(),
      ),
    ];
  }

  protected renderBody(): Node[] {
    const p = this.store.progress;
    const me = this.store.me;
    if (!p) return [h("p", { class: "gui-muted" }, t("skills.loading"))];
    const loc = getLocale();
    const defs = gameData().meridians.meridians;
    const qi = me?.qi ?? 0;
    const views = meridianViews(p.meridians ?? {}, this.store.level, qi);
    const total = views.reduce((n, v) => n + v.opened, 0);
    const bonus = (b: Record<string, number>) =>
      bonusParts(b)
        .map((x) => t("mer.bonus", { stat: t(`stat.${x.stat}`), v: x.value }))
        .join(", ");
    return [
      h(
        "div",
        { class: "gui-skills-head" },
        h("span", { class: "gui-qi" }, t("hud.qi", { n: formatNumber(qi, loc) })),
        h(
          "span",
          { class: "gui-muted" },
          t("mer.total", { n: total, max: views.length * (views[0]?.points ?? 5) }),
        ),
      ),
      h(
        "ol",
        { class: "gui-mer-list" },
        ...views.map((v) => {
          const def = defs[v.index]!;
          const dots = h(
            "span",
            {
              class: "gui-mer-dots",
              role: "img",
              "aria-label": t("mer.progress", { n: v.opened, max: v.points }),
            },
            ...Array.from({ length: v.points }, (_, i) =>
              h("span", {
                class: i < v.opened ? "dot on" : i === v.opened && v.state === "open" ? "dot next" : "dot",
              }),
            ),
          );
          const action =
            v.state === "complete"
              ? h("span", { class: "gui-tag done" }, t("mer.complete"))
              : h(
                  "button",
                  {
                    type: "button",
                    class: "small",
                    "data-key": `mer:${v.id}`,
                    disabled: v.state !== "open",
                    title:
                      v.state === "locked_level"
                        ? t("tip.levelReq", { level: v.levelReq })
                        : v.state === "no_qi"
                          ? t("gerr.not_enough_qi")
                          : "",
                    onclick: () => this.open_(v.id),
                  },
                  t("mer.open", { qi: formatNumber(v.nextCost ?? 0, loc) }),
                );
          return h(
            "li",
            { class: `gui-mer mer-${v.state}` },
            h(
              "div",
              { class: "gui-mer-head" },
              h("strong", {}, def.name[loc]),
              dots,
              v.state === "locked_level"
                ? h("span", { class: "gui-req bad" }, t("tip.levelReq", { level: v.levelReq }))
                : null,
              action,
            ),
            h(
              "p",
              { class: "gui-hint" },
              t("mer.perPoint", { b: bonus(def.perPoint) }),
              " · ",
              h(
                "span",
                { class: v.opened >= v.points ? "gui-path-good" : "" },
                t("mer.line", { b: bonus(def.lineBonus) }),
              ),
            ),
          );
        }),
      ),
    ];
  }

  dispose() {
    for (const off of this.unsubs) off();
    this.el.remove();
  }
}
