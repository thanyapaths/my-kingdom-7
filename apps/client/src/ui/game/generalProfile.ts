import { ERAS, gameData, type GeneralDef, type GeneralLoreDef, type Locale } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { GameWindow } from "./store.ts";

/**
 * General profiles (ทำเนียบขุนพล): the game's own drawn portrait and a few paragraphs of history for every general, so
 * players learn who the people behind the cards were. Where a historical painting survives it is shown too: public-domain
 * paintings from Wikimedia Commons (credited on the page and in public/assets/CREDITS.md). The text is written from
 * Wikipedia and links back to it.
 */

const fd = () => gameData().followers;

export function generalLore(id: string): GeneralLoreDef | undefined {
  return fd().loreById.get(id);
}

/**
 * A general's picture. "game" is the painted game art when it has been imported (portraits/art/<id>.webp), else the
 * game's own drawn portrait (portraits/game/<id>.svg, made by tools/portraits/draw_generals.py), which every general
 * has; "period" is the historical painting, or a silhouette
 * icon when no period likeness survives.
 */
export function generalPortrait(
  id: string,
  size: "thumb" | "full" = "thumb",
  kind: "game" | "period" = "game",
): HTMLElement {
  const lore = generalLore(id);
  const def = fd().generalById.get(id);
  const alt = def?.name[getLocale()] ?? id;
  if (kind === "game" && def)
    return h("img", {
      class: `gui-gen-portrait game ${size}`,
      src: `assets/${lore?.art ?? `portraits/game/${def.id}.svg`}`,
      alt,
      loading: "lazy",
      decoding: "async",
    });
  if (lore?.portrait)
    return h("img", {
      class: `gui-gen-portrait ${size}`,
      src: `assets/${lore.portrait.file}`,
      alt,
      loading: "lazy",
      decoding: "async",
    });
  // No likeness survives: a silhouette on a seal-red ground (the UI shows no Chinese script).
  return h(
    "span",
    { class: `gui-gen-portrait ${size} seal`, role: "img", "aria-label": alt },
    h("span", { class: "gui-gen-seal-icon" }),
  );
}

/** Generals in display order: by era, then rarity (USR first), then data order. */
export function codexOrder(generals: readonly GeneralDef[]): GeneralDef[] {
  const rank = { USR: 0, UR: 1, SSR: 2, SR: 3, R: 4 } as const;
  return generals
    .map((g, i) => ({ g, i }))
    .sort(
      (a, b) =>
        ERAS.indexOf(a.g.era) - ERAS.indexOf(b.g.era) || rank[a.g.rarity] - rank[b.g.rarity] || a.i - b.i,
    )
    .map((x) => x.g);
}

/** A grid of every general (the summon hall's "codex" tab); a click opens the profile. */
export function generalCodex(open: (id: string) => void, loc: Locale = getLocale()): HTMLElement {
  const byEra = new Map<string, GeneralDef[]>();
  for (const g of codexOrder(fd().generals)) byEra.set(g.era, [...(byEra.get(g.era) ?? []), g]);
  return h(
    "div",
    { class: "gui-gen-codex" },
    h("p", { class: "gui-hint" }, t("gen.codex.hint", { n: fd().generals.length })),
    ...[...byEra].map(([era, list]) =>
      h(
        "section",
        {},
        h("h4", {}, t(`fol.era.${era}`)),
        h(
          "ul",
          { class: "gui-gen-grid" },
          ...list.map((g) =>
            h(
              "li",
              {},
              h(
                "button",
                {
                  type: "button",
                  class: `gui-gen-tile rarity-${g.rarity}`,
                  "data-key": `codex:${g.id}`,
                  title: g.bio[loc],
                  onclick: () => open(g.id),
                },
                generalPortrait(g.id),
                h("span", { class: "gui-gen-tile-name" }, g.name[loc]),
                h("span", { class: `gui-tag rarity-${g.rarity}` }, g.rarity),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

export class GeneralProfileWindow extends GameWindow {
  private generalId: string | null = null;

  constructor() {
    super("general-profile", "gen.profile.title", "gui-gen-profile");
  }

  dispose() {
    this.el.remove();
  }

  show(generalId: string) {
    this.generalId = generalId;
    if (this.isOpen) this.render();
    else this.open();
    this.body.scrollTop = 0;
  }

  protected renderBody(): Node[] {
    const id = this.generalId;
    const f = fd();
    const def = id ? f.generalById.get(id) : undefined;
    if (!id || !def) return [h("p", { class: "gui-muted" }, t("gen.profile.none"))];
    const loc = getLocale();
    const other: Locale = loc === "th" ? "en" : "th";
    const lore = f.loreById.get(id);
    const p = lore?.portrait;
    const bonds = f.bonds.filter((b) => b.members.includes(id));
    const out: (HTMLElement | null)[] = [
      h(
        "div",
        { class: "gui-gen-head" },
        h("figure", { class: "gui-gen-figure game" }, generalPortrait(id, "full")),
        h(
          "div",
          { class: "gui-gen-id" },
          h("h3", {}, def.name[loc]),
          h("p", { class: "gui-gen-alt" }, def.name[other]),
          h(
            "p",
            { class: "gui-fol-title" },
            h("span", { class: `gui-tag rarity-${def.rarity}` }, def.rarity),
            h("span", { class: "gui-tag" }, t(`fol.era.${def.era}`)),
            h("span", { class: "gui-tag" }, t(`gen.role.${def.role}`)),
            lore && lore.historicity !== "historical"
              ? h(
                  "span",
                  { class: "gui-tag locked", title: t(`gen.historicity.${lore.historicity}.hint`) },
                  t(`gen.historicity.${lore.historicity}`),
                )
              : null,
          ),
          lore ? h("p", { class: "gui-gen-lived" }, lore.lived[loc]) : null,
          h("p", { class: "gui-gen-bio" }, def.bio[loc]),
          h(
            "p",
            { class: "gui-fol-line" },
            t("gen.profile.skills", {
              names: def.skills.map((s) => f.skillById.get(s)?.name[loc] ?? s).join(" · "),
            }),
          ),
          bonds.length
            ? h(
                "p",
                { class: "gui-fol-line" },
                t("gen.profile.bonds", { names: bonds.map((b) => b.name[loc]).join(" · ") }),
              )
            : null,
        ),
      ),
      h("h4", {}, t("gen.profile.history")),
      p
        ? h(
            "figure",
            { class: "gui-gen-figure period" },
            generalPortrait(id, "full", "period"),
            h(
              "figcaption",
              {},
              h("strong", {}, t("gen.profile.period")),
              h("span", {}, p.caption[loc]),
              h(
                "small",
                {},
                h("a", { href: p.sourceUrl, target: "_blank", rel: "noopener noreferrer" }, p.artist),
                ` · ${p.license}`,
              ),
            ),
          )
        : null,
      ...(lore?.history[loc] ?? []).map((para) => h("p", { class: "gui-gen-para" }, para)),
      lore
        ? h(
            "p",
            { class: "gui-gen-source" },
            t("gen.profile.readMore"),
            " ",
            ...[
              lore.wiki.th
                ? h(
                    "a",
                    { href: lore.wiki.th, target: "_blank", rel: "noopener noreferrer" },
                    "Wikipedia (ไทย)",
                  )
                : null,
              lore.wiki.th ? " · " : null,
              h(
                "a",
                { href: lore.wiki.en, target: "_blank", rel: "noopener noreferrer" },
                "Wikipedia (English)",
              ),
            ].filter((x) => x !== null),
          )
        : null,
    ];
    return out.filter((x): x is HTMLElement => x !== null);
  }
}
