import {
  gameData,
  mercenaryName,
  NO_PITY,
  publishedRates,
  RARITIES,
  type ApplicantView,
  type FollowerEventMsg,
  type FollowerGrowthMsg,
  type FollowerMode,
  type FollowersMsg,
  type GachaBanner,
  type GeneralView,
  type Locale,
  type MercenaryView,
  type PublishedRates,
  type Rarity,
  type RecruitCampMsg,
  type SummonResultMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { generalCodex, generalPortrait } from "./generalProfile.ts";
import { generalIcon, itemIcon } from "./itemIcons.ts";
import { formatNumber, itemName, remainingParts, type InventoryMsg, type ToastSpec } from "./logic.ts";
import { confirmButton, GameWindow } from "./store.ts";

/**
 * GAME_SPEC 5 — follower windows: the barracks (mercenaries, generals, bonds, commands), the recruit camp, the drill
 * master (promotion and line change) and the summon hall (published rates, pity, the summon-point shop). Every number
 * comes from the server's "followers" / "recruitCamp" / "summonResult" messages; the client only displays them and
 * sends intents.
 */

export { PHASE5_FOLLOWER_ERRORS } from "./followerErrors.ts";

// ───────────── pure helpers ─────────────

const fd = () => gameData().followers;

export function mercName(seed: number, locale: Locale = getLocale()): string {
  return mercenaryName(seed, fd().recruit.names, locale);
}

export function className(classId: string, locale: Locale = getLocale()): string {
  return fd().classById.get(classId)?.name[locale] ?? classId;
}

export function generalName(id: string, locale: Locale = getLocale()): string {
  return fd().generalById.get(id)?.name[locale] ?? id;
}

export function traitName(id: string, locale: Locale = getLocale()): string {
  return fd().traits.find((x) => x.id === id)?.name[locale] ?? id;
}

export function regionName(id: string, locale: Locale = getLocale()): string {
  return fd().recruit.origins.find((o) => o.regionId === id)?.name[locale] ?? id;
}

/** Drop the empty (null) entries of a child list. */
const compact = (xs: (Node | null)[]): Node[] => xs.filter((x): x is Node => x !== null);

export const stars = (n: number) => "★".repeat(Math.max(0, n));

export const percent = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;

export interface PromotionOption {
  classId: string;
  tier: number;
  tokenItemId: string;
  tokenQty: number;
  materialItemId: string | null;
  materialQty: number;
  feeSilver: number;
  levelReq: number;
  /** Why it cannot be done right now (display hint; the server checks again). */
  blocked: "level" | "token" | "material" | "silver" | null;
}

/** Next-tier classes a mercenary can be promoted into, with costs (GAME_SPEC 5.2.3). */
export function promotionOptions(
  m: Pick<MercenaryView, "classId" | "tier" | "level">,
  bagCount: (itemId: string) => number,
  silver: number,
): PromotionOption[] {
  const f = fd();
  const tier = f.merc.tiers.find((x) => x.tier === m.tier);
  if (!tier?.promotion) return [];
  const p = tier.promotion;
  return f.merc.classes
    .filter((c) => c.parent === m.classId && c.tier === m.tier + 1)
    .map((c) => {
      const materialItemId = p.materialQty > 0 && c.line ? f.merc.lineMaterials[c.line] : null;
      const blocked =
        m.level < tier.maxLevel
          ? "level"
          : bagCount(p.tokenItemId) < p.tokenQty
            ? "token"
            : materialItemId && bagCount(materialItemId) < p.materialQty
              ? "material"
              : silver < p.feeSilver
                ? "silver"
                : null;
      return {
        classId: c.id,
        tier: c.tier,
        tokenItemId: p.tokenItemId,
        tokenQty: p.tokenQty,
        materialItemId: materialItemId ?? null,
        materialQty: materialItemId ? p.materialQty : 0,
        feeSilver: p.feeSilver,
        levelReq: tier.maxLevel,
        blocked,
      };
    });
}

/** Other classes of the same tier (ตำราเปลี่ยนสาย), tier 2 and up. */
export function lineChangeOptions(m: Pick<MercenaryView, "classId" | "tier">): string[] {
  if (m.tier < 2) return [];
  return fd()
    .merc.classes.filter((c) => c.tier === m.tier && c.id !== m.classId)
    .map((c) => c.id);
}

/** Releasing this general loses something worth a stronger warning (the server asks for the same confirmation). */
export function releaseIsValuable(
  g: Pick<GeneralView, "level" | "exp" | "stars">,
  rarity: Rarity | undefined,
): boolean {
  return rarity === "SSR" || rarity === "UR" || rarity === "USR" || g.level > 1 || g.exp > 0 || g.stars > 1;
}

/** Copies that can be merged into `target`: same general, same stars, not deployed. */
export function mergeCandidates(generals: readonly GeneralView[], target: GeneralView): GeneralView[] {
  return generals.filter(
    (g) =>
      g.id !== target.id && g.generalDefId === target.generalDefId && g.stars === target.stars && !g.deployed,
  );
}

/** Souls a general needs to gain one star without a copy. */
export function soulsForNextStar(target: Pick<GeneralView, "generalDefId" | "stars">) {
  const f = fd();
  const def = f.generalById.get(target.generalDefId);
  const need = f.stars.copiesPerStar[target.stars - 1];
  if (!def || need === undefined || target.stars >= f.stars.copiesPerStar.length) return null;
  return { itemId: f.stars.soulItemByRarity[def.rarity], qty: need };
}

const rateCache = new Map<string, PublishedRates>();
/** Published rates (base and with pity) for a banner, computed once. */
export function bannerRates(banner: GachaBanner): PublishedRates {
  let r = rateCache.get(banner.id);
  if (!r) {
    r = publishedRates(banner, [...fd().generalById.values()]);
    rateCache.set(banner.id, r);
  }
  return r;
}

/** Toasts for follower events and growth. */
export function followerToasts(ev: FollowerEventMsg, locale: Locale = getLocale()): ToastSpec[] {
  switch (ev.kind) {
    case "injured":
      return [{ kind: "error", key: "fol.toast.injured", vars: {} }];
    case "deserted":
      return [
        {
          kind: "error",
          key: "fol.toast.deserted",
          vars: { names: ev.names.map((s) => mercName(s, locale)).join(", ") },
        },
      ];
    case "wages":
      return ev.unpaid > 0
        ? [{ kind: "error", key: "fol.toast.unpaid", vars: { n: ev.unpaid } }]
        : [{ kind: "silver", key: "fol.toast.wages", vars: { n: formatNumber(ev.paid, locale) } }];
    case "disobeyed":
      return [
        { kind: "error", key: "fol.toast.disobeyed", vars: { name: generalName(ev.generalDefId, locale) } },
      ];
    case "promoted":
      return [
        {
          kind: "level",
          key: "fol.toast.promoted",
          vars: { name: className(ev.classId, locale) },
          rare: true,
        },
      ];
    case "merged":
      return [{ kind: "level", key: "fol.toast.merged", vars: { stars: ev.stars }, rare: true }];
    case "levelUp":
      return [{ kind: "level", key: "fol.toast.generalLevel", vars: { level: ev.level } }];
  }
}

export function growthToast(
  m: FollowerGrowthMsg,
  roster: FollowersMsg | null,
  locale = getLocale(),
): ToastSpec {
  const merc = roster?.mercenaries.find((x) => x.id === m.mercenaryId);
  const gains = Object.entries(m.gains)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${t(`fol.stat.${k}`)} +${v}`)
    .join(" ");
  return {
    kind: "gain",
    key: "fol.toast.growth",
    vars: { name: merc ? mercName(merc.seed, locale) : "", level: m.level, gains },
    rare: m.leaps.length > 0,
  };
}

// ───────────── shared state ─────────────

export interface FollowerActions {
  send(type: string, payload: unknown): void;
  /** Open a general's profile (portrait and history); absent in tests. */
  showGeneral?(generalId: string): void;
}

/** How long the summon window waits for the server before unlocking itself. */
export const SUMMON_TIMEOUT_MS = 20_000;

/** Latest follower snapshots, shared by the follower windows. */
export class FollowerUiState {
  roster: FollowersMsg | null = null;
  camp: RecruitCampMsg | null = null;
  lastSummon: SummonResultMsg | null = null;
  /** A summon request is in flight: the summon buttons stay locked until its result or an error arrives. */
  summonPending = false;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  inventory: InventoryMsg | null = null;
  /** Lock the summon window; a reply that never comes unlocks it after `ms`. */
  beginSummon(ms = SUMMON_TIMEOUT_MS) {
    this.summonPending = true;
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => this.endSummon(), ms);
    this.changed();
  }
  endSummon() {
    clearTimeout(this.pendingTimer);
    this.pendingTimer = undefined;
    if (!this.summonPending) return;
    this.summonPending = false;
    this.changed();
  }
  private listeners = new Set<() => void>();
  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  changed() {
    for (const l of [...this.listeners]) l();
  }
  bag(itemId: string): number {
    return (this.inventory?.items ?? [])
      .filter((i) => i.itemDefId === itemId && i.location === "bag")
      .reduce((s, i) => s + i.qty, 0);
  }
  get silver() {
    return this.inventory?.silver ?? 0;
  }
}

abstract class FollowerWindow extends GameWindow {
  private readonly off: () => void;
  constructor(
    id: string,
    titleKey: string,
    protected readonly st: FollowerUiState,
    protected readonly actions: FollowerActions,
  ) {
    super(id, titleKey, `gui-fol gui-${id}`);
    this.off = st.subscribe(() => this.render());
  }
  dispose() {
    this.off();
    this.el.remove();
  }
  protected seg<T extends string>(current: T, tabs: [T, string][], pick: (v: T) => void) {
    return h(
      "div",
      { class: "gui-seg", role: "tablist" },
      ...tabs.map(([id, label]) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: `small${current === id ? " active" : ""}`,
            "aria-selected": current === id ? "true" : "false",
            "data-key": `tab:${id}`,
            onclick: () => pick(id),
          },
          label,
        ),
      ),
    );
  }
  protected btn(key: string, label: string, onclick: () => void, disabled = false, cls = "small") {
    return h("button", { type: "button", class: cls, "data-key": key, disabled, onclick }, label);
  }
  /** A general's portrait thumbnail that opens their profile. */
  protected portraitButton(generalId: string, key: string) {
    return h(
      "button",
      {
        type: "button",
        class: "gui-gen-thumb",
        "data-key": key,
        title: t("gen.profile.open"),
        onclick: () => this.actions.showGeneral?.(generalId),
      },
      generalPortrait(generalId),
    );
  }
  protected injuredTag(until: number | null) {
    if (!until || !this.st.roster) return null;
    const left = until - this.st.roster.asOf;
    if (left <= 0) return null;
    const p = remainingParts(left);
    return h("span", { class: "gui-tag locked" }, t("fol.injured", { time: t(p.key, p.vars) }));
  }
}

// ───────────── barracks ─────────────

type BarracksTab = "mercs" | "generals" | "bonds";

export class BarracksWindow extends FollowerWindow {
  private tab: BarracksTab = "mercs";
  private mergeTarget: string | null = null;
  private selMerc: string | null = null;
  private selGeneral: string | null = null;

  constructor(st: FollowerUiState, actions: FollowerActions) {
    super("barracks", "fol.barracks.title", st, actions);
  }

  protected override onOpen() {
    this.actions.send("followers", {});
  }

  protected renderBody(): Node[] {
    const r = this.st.roster;
    if (!r) return [h("p", { class: "gui-muted" }, t("fol.loading"))];
    const loc = getLocale();
    const deployed =
      r.mercenaries.filter((m) => m.deployed).length + r.generals.filter((g) => g.deployed).length;
    const slots = r.slots.inInstance ? r.slots.dungeon : r.slots.openWorld;
    const head = h(
      "div",
      { class: "gui-fol-head" },
      h(
        "p",
        {},
        t("fol.barracks.capacity", { used: r.barracks.used, cap: r.barracks.capacity, max: r.barracks.max }),
        " · ",
        t("fol.roster.capacity", { used: r.generalRoster.used, cap: r.generalRoster.capacity }),
        " · ",
        t("fol.barracks.slots", { n: deployed, max: slots, generals: r.slots.maxGenerals }),
      ),
      h(
        "div",
        { class: "gui-row" },
        h("span", {}, t("fol.command")),
        ...(["follow", "attack", "defend"] as FollowerMode[]).map((mode) =>
          h(
            "button",
            {
              type: "button",
              class: `small${r.mode === mode ? " active" : ""}`,
              "aria-pressed": r.mode === mode ? "true" : "false",
              "data-key": `mode:${mode}`,
              title: t(`fol.mode.${mode}Hint`),
              onclick: () => this.actions.send("followerCommand", { mode }),
            },
            t(`fol.mode.${mode}`),
          ),
        ),
        r.barracks.nextExpandCost === null
          ? h("span", { class: "gui-tag done" }, t("fol.barracks.maxed"))
          : confirmButton(
              {
                class: "small",
                key: "barracks:expand",
                label: t("fol.barracks.expand", { cost: formatNumber(r.barracks.nextExpandCost, loc) }),
                confirmLabel: t("fol.confirm"),
              },
              () => this.actions.send("expandBarracks", {}),
            ),
      ),
    );
    const tabs = this.seg<BarracksTab>(
      this.tab,
      [
        ["mercs", t("fol.tab.mercs", { n: r.mercenaries.length })],
        ["generals", t("fol.tab.generals", { n: r.generals.length })],
        ["bonds", t("fol.tab.bonds")],
      ],
      (v) => {
        this.tab = v;
        this.render();
      },
    );
    const body =
      this.tab === "mercs"
        ? this.mercList(r)
        : this.tab === "generals"
          ? this.generalList(r)
          : this.bondList(r);
    return [head, tabs, body];
  }

  /** Pick the follower shown on the sheet: the one clicked last, else the first in the roster. */
  private pick<T extends { id: string }>(list: readonly T[], id: string | null): T | undefined {
    return list.find((x) => x.id === id) ?? list[0];
  }

  /** Roster column: one compact row per follower; a click shows them on the sheet. */
  private rosterColumn<T extends { id: string; deployed: boolean }>(
    list: readonly T[],
    selected: string,
    row: (x: T) => Node[],
    choose: (id: string) => void,
  ): Node {
    return h(
      "ul",
      { class: "gui-fol-roster", role: "listbox" },
      ...list.map((x) =>
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              role: "option",
              class: `gui-fol-row${x.id === selected ? " selected" : ""}${x.deployed ? " deployed" : ""}`,
              "aria-selected": x.id === selected ? "true" : "false",
              "data-key": `pick:${x.id}`,
              onclick: () => {
                choose(x.id);
                this.render();
              },
            },
            ...row(x),
          ),
        ),
      ),
    );
  }

  /** An information box laid out around the figure, styled like the character window's equipment slots. */
  private infoSlot(area: string, label: string, value: Node | string, tone = "") {
    return h(
      "div",
      { class: `gui-doll-slot gui-fol-slot${tone ? ` ${tone}` : ""}`, style: `grid-area: ${area}` },
      h("span", { class: "gui-slot-label" }, label),
      h("span", { class: "gui-item-name" }, value),
    );
  }

  /** Label / value rows of the stats column. */
  private statRows(rows: [string, Node | string][]) {
    return h(
      "table",
      { class: "gui-fol-stats" },
      ...rows.map(([k, v]) => h("tr", {}, h("th", {}, k), h("td", {}, v))),
    );
  }

  private expBar(exp: number, next: number) {
    const pct = next > 0 ? Math.min(100, Math.round((exp / next) * 100)) : 100;
    return h(
      "span",
      { class: "gui-fol-bar", title: `${exp} / ${next || "—"}` },
      h("span", { style: `width: ${pct}%` }),
      h("em", {}, next > 0 ? `${exp} / ${next}` : "MAX"),
    );
  }

  private mercList(r: FollowersMsg): Node {
    if (!r.mercenaries.length) return h("p", { class: "gui-muted" }, t("fol.noMercs"));
    const loc = getLocale();
    const m = this.pick(r.mercenaries, this.selMerc)!;
    const cls = fd().classById.get(m.classId);
    const traits = m.traits.map((id) => fd().traits.find((x) => x.id === id)).filter((x) => x !== undefined);
    const origin = fd().recruit.origins.find((o) => o.regionId === m.originRegionId);
    const list = this.rosterColumn(
      r.mercenaries,
      m.id,
      (x) => [
        h(
          "span",
          { class: "gui-fol-avatar", style: `--tint: ${fd().classById.get(x.classId)?.tint ?? "#5b1410"}` },
          h("span", { class: "gui-doll-body" }),
        ),
        h(
          "span",
          { class: "gui-fol-row-text" },
          h("strong", {}, mercName(x.seed, loc)),
          h("small", {}, `${className(x.classId, loc)} · Lv ${x.level}`),
        ),
        h("span", { class: `gui-tag q${x.quality}` }, stars(x.quality)),
      ],
      (id) => (this.selMerc = id),
    );
    const sheet = h(
      "section",
      { class: `gui-fol-sheet${m.deployed ? " deployed" : ""}` },
      h(
        "div",
        { class: "gui-fol-title" },
        h("h3", {}, mercName(m.seed, loc)),
        h("span", { class: `gui-tag q${m.quality}` }, stars(m.quality)),
        m.deployed ? h("span", { class: "gui-tag done" }, t("fol.deployed")) : null,
        m.tonic ? h("span", { class: "gui-tag enlightened" }, t("fol.tonicActive")) : null,
        this.injuredTag(m.injuredUntil),
      ),
      h(
        "div",
        { class: "gui-doll-grid gui-fol-doll" },
        h(
          "div",
          {
            class: "gui-doll-figure gui-fol-figure",
            style: `grid-area: fig; --tint: ${cls?.tint ?? "#5b1410"}`,
            "aria-hidden": "true",
          },
          h("span", { class: "gui-doll-body" }),
          h("span", { class: "gui-doll-level" }, t("hud.level", { level: m.level })),
        ),
        this.infoSlot(
          "rhand",
          t("fol.sheet.class"),
          `${className(m.classId, loc)} · ${t("fol.tier", { n: m.tier })}`,
        ),
        this.infoSlot("head", t("fol.sheet.role"), cls ? t(`gen.role.${cls.role}`) : "—"),
        this.infoSlot("lhand", t("fol.sheet.origin"), origin?.name[loc] ?? regionName(m.originRegionId, loc)),
        this.infoSlot("body", t("fol.sheet.trait"), traits[0]?.name[loc] ?? "—"),
        this.infoSlot("acc1", t("fol.sheet.trait"), traits[1]?.name[loc] ?? "—", traits[1] ? "" : "empty"),
        this.infoSlot("feet", t("fol.sheet.morale"), `${m.morale}`, m.morale < 30 ? "warn" : ""),
        this.infoSlot(
          "acc2",
          t("fol.sheet.wage"),
          t("fol.wage", { n: formatNumber(m.dailyWage, loc) }),
          m.unpaidDays > 0 ? "warn" : "",
        ),
      ),
      h(
        "div",
        { class: "gui-char-cols gui-fol-cols" },
        h(
          "div",
          {},
          h("h4", {}, t("char.stats")),
          this.statRows([
            [t("fol.sheet.level"), `Lv ${m.level}`],
            ["EXP", this.expBar(m.exp, m.expToNext)],
            [t("stat.hp"), formatNumber(m.combat.maxHp, loc)],
            [t("stat.atk"), formatNumber(m.combat.atk, loc)],
            [t("stat.def"), formatNumber(m.combat.def, loc)],
            ...(["str", "agi", "int", "vit", "spi"] as const).map(
              (k) => [`${t(`base.${k}`)} ${t(`stat.${k}`)}`, `${m.primary[k]}`] as [string, string],
            ),
          ]),
        ),
        h(
          "div",
          {},
          h("h4", {}, t("fol.sheet.about")),
          cls ? h("p", { class: "gui-gen-bio" }, cls.desc[loc]) : null,
          ...traits.map((tr) =>
            h("p", { class: "gui-fol-line" }, h("strong", {}, tr.name[loc]), ` — ${tr.desc[loc]}`),
          ),
          origin?.note ? h("p", { class: "gui-fol-line gui-muted" }, origin.note[loc]) : null,
          m.unpaidDays > 0 ? h("p", { class: "gui-warn" }, t("fol.unpaid", { n: m.unpaidDays })) : null,
        ),
      ),
      h(
        "div",
        { class: "gui-row gui-fol-actions" },
        m.deployed
          ? this.btn(`recall:${m.id}`, t("fol.recall"), () =>
              this.actions.send("recallFollower", { kind: "mercenary", id: m.id }),
            )
          : this.btn(
              `deploy:${m.id}`,
              t("fol.deploy"),
              () => this.actions.send("deployFollower", { kind: "mercenary", id: m.id }),
              m.injuredUntil !== null,
            ),
        m.injuredUntil
          ? this.btn(`heal:${m.id}`, t("fol.heal"), () =>
              this.actions.send("healFollower", { kind: "mercenary", id: m.id }),
            )
          : null,
        m.tonic
          ? null
          : this.btn(`tonic:${m.id}`, t("fol.useTonic"), () =>
              this.actions.send("useGrowthTonic", { mercenaryId: m.id }),
            ),
        m.deployed
          ? null
          : confirmButton(
              {
                class: "small danger",
                key: `dismiss:${m.id}`,
                label: t("fol.dismiss"),
                confirmLabel: t("fol.confirm"),
              },
              () => this.actions.send("dismissMercenary", { mercenaryId: m.id }),
            ),
      ),
    );
    return h("div", { class: "gui-fol-split" }, list, sheet);
  }

  private generalList(r: FollowersMsg): Node {
    if (!r.generals.length) return h("p", { class: "gui-muted" }, t("fol.noGenerals"));
    const loc = getLocale();
    const f = fd();
    const g = this.pick(r.generals, this.selGeneral)!;
    const def = f.generalById.get(g.generalDefId);
    const lore = f.loreById.get(g.generalDefId);
    const souls = soulsForNextStar(g);
    const copies = mergeCandidates(r.generals, g);
    const merging = this.mergeTarget === g.id;
    const skill = (i: number) => (def ? (f.skillById.get(def.skills[i]!)?.name[loc] ?? def.skills[i]!) : "—");
    const buff = def
      ? Object.entries(def.commandBuff)
          .map(([k, v]) => `${t(`fol.buff.${k}`)} +${Math.round((v as number) * 100)}%`)
          .join(" · ")
      : "—";
    const list = this.rosterColumn(
      r.generals,
      g.id,
      (x) => {
        const d = f.generalById.get(x.generalDefId);
        return [
          generalPortrait(x.generalDefId),
          h(
            "span",
            { class: "gui-fol-row-text" },
            h("strong", {}, generalName(x.generalDefId, loc)),
            h("small", {}, `${stars(x.stars)} · Lv ${x.level}`),
          ),
          h("span", { class: `gui-tag rarity-${d?.rarity ?? "R"}` }, d?.rarity ?? ""),
        ];
      },
      (id) => {
        this.selGeneral = id;
        if (this.mergeTarget !== id) this.mergeTarget = null;
      },
    );
    const sheet = h(
      "section",
      { class: `gui-fol-sheet rarity-${def?.rarity ?? "R"}${g.deployed ? " deployed" : ""}` },
      h(
        "div",
        { class: "gui-fol-title" },
        h("h3", {}, generalName(g.generalDefId, loc)),
        h("span", { class: `gui-tag rarity-${def?.rarity ?? "R"}` }, def?.rarity ?? ""),
        h("span", { class: "gui-tag" }, stars(g.stars)),
        g.deployed ? h("span", { class: "gui-tag done" }, t("fol.deployed")) : null,
        this.injuredTag(g.injuredUntil),
      ),
      h(
        "div",
        { class: "gui-doll-grid gui-fol-doll" },
        h(
          "button",
          {
            type: "button",
            class: "gui-doll-figure gui-fol-figure portrait gui-gen-thumb",
            style: "grid-area: fig",
            "data-key": `portrait:${g.id}`,
            title: t("gen.profile.open"),
            onclick: () => this.actions.showGeneral?.(g.generalDefId),
          },
          generalPortrait(g.generalDefId, "full"),
          h("span", { class: "gui-doll-level" }, t("hud.level", { level: g.level })),
        ),
        this.infoSlot("rhand", t("fol.sheet.skill1"), skill(0)),
        this.infoSlot("head", t("fol.sheet.era"), def ? t(`fol.era.${def.era}`) : "—"),
        this.infoSlot("lhand", t("fol.sheet.skill2"), skill(1)),
        this.infoSlot("body", t("fol.sheet.role"), def ? t(`gen.role.${def.role}`) : "—"),
        this.infoSlot("acc1", t("fol.sheet.command"), buff),
        this.infoSlot(
          "feet",
          t("fol.sheet.rank"),
          def ? t("fol.sheet.rankValue", { rank: def.requiredRank }) : "—",
          g.rankMet ? "" : "warn",
        ),
        this.infoSlot(
          "acc2",
          t("fol.sheet.loyalty"),
          `${g.loyalty}`,
          g.loyalty < f.stars.loyalty.disobeyBelow ? "warn" : "",
        ),
      ),
      h(
        "div",
        { class: "gui-char-cols gui-fol-cols" },
        h(
          "div",
          {},
          h("h4", {}, t("char.stats")),
          this.statRows([
            [t("fol.sheet.level"), `Lv ${g.level}`],
            ["EXP", this.expBar(g.exp, g.expToNext)],
            [t("stat.hp"), formatNumber(g.combat.maxHp, loc)],
            [t("stat.atk"), formatNumber(g.combat.atk, loc)],
            [t("stat.def"), formatNumber(g.combat.def, loc)],
            [t("fol.sheet.stars"), stars(g.stars)],
            [t("fol.sheet.loyalty"), `${g.loyalty}`],
          ]),
        ),
        h(
          "div",
          {},
          h("h4", {}, t("fol.sheet.about")),
          lore ? h("p", { class: "gui-gen-lived" }, lore.lived[loc]) : null,
          def ? h("p", { class: "gui-gen-bio" }, def.bio[loc]) : null,
          lore ? h("p", { class: "gui-fol-line gui-fol-excerpt" }, lore.history[loc][0]) : null,
          h(
            "button",
            {
              type: "button",
              class: "link",
              "data-key": `history:${g.id}`,
              onclick: () => this.actions.showGeneral?.(g.generalDefId),
            },
            t("fol.sheet.readHistory"),
          ),
        ),
      ),
      g.rankMet || !def ? null : h("p", { class: "gui-warn" }, t("fol.rankLow", { rank: def.requiredRank })),
      g.loyalty < f.stars.loyalty.disobeyBelow ? h("p", { class: "gui-warn" }, t("fol.disloyal")) : null,
      h(
        "div",
        { class: "gui-row gui-fol-actions" },
        g.deployed
          ? this.btn(`recall:${g.id}`, t("fol.recall"), () =>
              this.actions.send("recallFollower", { kind: "general", id: g.id }),
            )
          : this.btn(
              `deploy:${g.id}`,
              t("fol.deploy"),
              () => this.actions.send("deployFollower", { kind: "general", id: g.id }),
              g.injuredUntil !== null,
            ),
        g.injuredUntil
          ? this.btn(`heal:${g.id}`, t("fol.heal"), () =>
              this.actions.send("healFollower", { kind: "general", id: g.id }),
            )
          : null,
        this.btn(`manual:${g.id}`, t("fol.useManual", { n: this.st.bag(f.stars.expManualItemId) }), () =>
          this.actions.send("useGeneralExpManual", { generalId: g.id, qty: 1 }),
        ),
        souls || copies.length
          ? this.btn(`merge:${g.id}`, merging ? t("fol.mergeCancel") : t("fol.merge"), () => {
              this.mergeTarget = merging ? null : g.id;
              this.render();
            })
          : null,
        g.deployed
          ? null
          : confirmButton(
              {
                class: "small danger",
                key: `release:${g.id}`,
                label: t("fol.release"),
                confirmLabel: releaseIsValuable(g, def?.rarity)
                  ? t("fol.releaseConfirmValuable")
                  : t("fol.confirm"),
              },
              () => this.actions.send("releaseGeneral", { generalId: g.id, confirm: true }),
            ),
      ),
      merging ? this.mergePanel(g, copies, souls) : null,
    );
    return h("div", { class: "gui-fol-split" }, list, sheet);
  }

  /** Two-step merge: pick a copy (or souls), then confirm — the copy is consumed (GAME_SPEC 5.3.0). */
  private mergePanel(
    g: GeneralView,
    copies: GeneralView[],
    souls: { itemId: string; qty: number } | null,
  ): Node {
    const loc = getLocale();
    const have = souls ? this.st.bag(souls.itemId) : 0;
    return h(
      "div",
      { class: "gui-fol-merge" },
      h("p", { class: "gui-hint" }, t("fol.mergeHint", { from: stars(g.stars), to: stars(g.stars + 1) })),
      ...copies.map((c) =>
        h(
          "div",
          { class: "gui-row" },
          h("span", {}, t("fol.mergeCopy", { level: c.level })),
          confirmButton(
            {
              class: "small danger",
              key: `mergeWith:${c.id}`,
              label: t("fol.mergeUse"),
              confirmLabel: c.level > 1 || c.exp > 0 ? t("fol.mergeConfirmLevelled") : t("fol.confirm"),
            },
            () => this.actions.send("mergeGenerals", { targetId: g.id, materialId: c.id, confirm: true }),
          ),
        ),
      ),
      souls
        ? h(
            "div",
            { class: "gui-row" },
            h(
              "span",
              {},
              t("fol.mergeSouls", {
                name: itemName(gameData().itemById.get(souls.itemId), souls.itemId, loc),
                have,
                need: souls.qty,
              }),
            ),
            confirmButton(
              {
                class: "small",
                key: `mergeSouls:${g.id}`,
                label: t("fol.mergeUse"),
                confirmLabel: t("fol.confirm"),
                disabled: have < souls.qty,
              },
              () => this.actions.send("mergeGenerals", { targetId: g.id, confirm: true }),
            ),
          )
        : null,
    );
  }

  private bondList(r: FollowersMsg): Node {
    const loc = getLocale();
    return h(
      "ul",
      { class: "gui-fol-list" },
      ...fd().bonds.map((b) =>
        h(
          "li",
          { class: `gui-fol-card${r.bonds.includes(b.id) ? " deployed" : ""}` },
          h(
            "div",
            { class: "gui-fol-title" },
            h("strong", {}, b.name[loc]),
            r.bonds.includes(b.id) ? h("span", { class: "gui-tag done" }, t("fol.bondActive")) : null,
          ),
          h("p", { class: "gui-fol-line" }, b.desc[loc]),
          h(
            "p",
            { class: "gui-fol-line gui-muted" },
            t("fol.bondMembers", { n: b.min, names: b.members.map((id) => generalName(id, loc)).join(", ") }),
          ),
        ),
      ),
    );
  }
}

// ───────────── recruit camp ─────────────

export class RecruitWindow extends FollowerWindow {
  npcId: string | null = null;

  constructor(st: FollowerUiState, actions: FollowerActions) {
    super("recruit", "fol.recruit.title", st, actions);
  }

  show(npcId: string) {
    this.npcId = npcId;
    this.actions.send("recruitOpen", { npcId });
    this.open();
    this.render();
  }

  protected renderBody(): Node[] {
    const camp = this.st.camp;
    const npcId = this.npcId;
    if (!camp || !npcId || camp.npcId !== npcId) return [h("p", { class: "gui-muted" }, t("fol.loading"))];
    const loc = getLocale();
    const r = this.st.roster;
    const left = r ? camp.refreshesAt - r.asOf : 0;
    const p = remainingParts(Math.max(0, left));
    return compact([
      h("p", { class: "gui-hint" }, t("fol.recruit.hint")),
      r
        ? h(
            "p",
            {},
            t("fol.barracks.capacity", {
              used: r.barracks.used,
              cap: r.barracks.capacity,
              max: r.barracks.max,
            }),
          )
        : null,
      h(
        "ul",
        { class: "gui-fol-list" },
        ...camp.applicants.map((a, slot) =>
          a
            ? this.applicant(npcId, a, loc)
            : h("li", { class: "gui-fol-card gui-muted" }, t("fol.recruit.hired", { n: slot + 1 })),
        ),
      ),
      h(
        "div",
        { class: "gui-row" },
        h("span", { class: "gui-muted" }, t("fol.recruit.refreshIn", { time: t(p.key, p.vars) })),
        this.btn(
          "recruit:refresh",
          t("fol.recruit.refresh", { cost: formatNumber(camp.refreshCost, loc) }),
          () => this.actions.send("recruitRefresh", { npcId }),
        ),
        this.btn(
          "recruit:notice",
          t("fol.recruit.refreshNotice", { n: this.st.bag(fd().recruit.refreshItemId) }),
          () => this.actions.send("recruitRefresh", { npcId, useNotice: true }),
          this.st.bag(fd().recruit.refreshItemId) === 0,
        ),
      ),
    ]);
  }

  private applicant(npcId: string, a: ApplicantView, loc: Locale): Node {
    const p = a.primary;
    return h(
      "li",
      { class: `gui-fol-card q${a.quality}` },
      h(
        "div",
        { class: "gui-fol-title" },
        h("strong", {}, mercName(a.seed, loc)),
        h("span", { class: `gui-tag q${a.quality}` }, stars(a.quality)),
        h("span", { class: "gui-tag" }, regionName(a.originRegionId, loc)),
      ),
      h("p", { class: "gui-fol-line" }, a.traits.map((id) => traitName(id, loc)).join(", ")),
      h(
        "p",
        { class: "gui-fol-line gui-muted" },
        (["str", "agi", "int", "vit", "spi", "hp"] as const)
          .map((k) => `${t(`fol.stat.${k}`)} ${p[k]}`)
          .join(" · "),
      ),
      h(
        "div",
        { class: "gui-row" },
        h(
          "span",
          {},
          t("fol.recruit.cost", {
            cost: formatNumber(a.hireCost, loc),
            wage: formatNumber(a.dailyWage, loc),
          }),
        ),
        this.btn(
          `hire:${a.slot}`,
          t("fol.recruit.hire"),
          () => this.actions.send("hireMercenary", { npcId, slot: a.slot }),
          this.st.silver < a.hireCost,
          "small gui-primary",
        ),
      ),
    );
  }
}

// ───────────── drill master ─────────────

export class DrillWindow extends FollowerWindow {
  npcId: string | null = null;
  private selected: string | null = null;

  constructor(st: FollowerUiState, actions: FollowerActions) {
    super("drill", "fol.drill.title", st, actions);
  }

  show(npcId: string) {
    this.npcId = npcId;
    this.open();
    this.render();
  }

  protected renderBody(): Node[] {
    const r = this.st.roster;
    const npcId = this.npcId;
    if (!r || !npcId) return [h("p", { class: "gui-muted" }, t("fol.loading"))];
    if (!r.mercenaries.length) return [h("p", { class: "gui-muted" }, t("fol.noMercs"))];
    const loc = getLocale();
    const sel = r.mercenaries.find((m) => m.id === this.selected) ?? r.mercenaries[0]!;
    const list = h(
      "div",
      { class: "gui-seg gui-fol-pick" },
      ...r.mercenaries.map((m) =>
        h(
          "button",
          {
            type: "button",
            class: `small${m.id === sel.id ? " active" : ""}`,
            "data-key": `pick:${m.id}`,
            onclick: () => {
              this.selected = m.id;
              this.render();
            },
          },
          `${mercName(m.seed, loc)} · ${className(m.classId, loc)} Lv${m.level}`,
        ),
      ),
    );
    const promos = promotionOptions(sel, (id) => this.st.bag(id), this.st.silver);
    const lines = lineChangeOptions(sel);
    const item = (id: string) => itemName(gameData().itemById.get(id), id, loc);
    const manual = fd().merc.lineChangeItemId;
    return compact([
      h("p", { class: "gui-hint" }, t("fol.drill.hint")),
      list,
      h("h4", {}, t("fol.drill.promote")),
      promos.length
        ? h(
            "ul",
            { class: "gui-fol-list" },
            ...promos.map((o) => {
              const cls = fd().classById.get(o.classId)!;
              return h(
                "li",
                { class: "gui-fol-card" },
                h(
                  "div",
                  { class: "gui-fol-title" },
                  h("strong", {}, cls.name[loc]),
                  h("span", { class: "gui-tag" }, t("fol.tier", { n: o.tier })),
                ),
                h("p", { class: "gui-fol-line" }, cls.desc[loc]),
                h(
                  "p",
                  { class: "gui-fol-line gui-muted" },
                  t("fol.drill.cost", {
                    level: o.levelReq,
                    token: `${item(o.tokenItemId)} ×${o.tokenQty}`,
                    fee: formatNumber(o.feeSilver, loc),
                  }),
                  o.materialItemId ? ` · ${item(o.materialItemId)} ×${o.materialQty}` : "",
                ),
                h(
                  "div",
                  { class: "gui-row" },
                  o.blocked ? h("span", { class: "gui-warn" }, t(`fol.drill.blocked.${o.blocked}`)) : null,
                  confirmButton(
                    {
                      class: "small gui-primary",
                      key: `promote:${o.classId}`,
                      label: t("fol.drill.promoteTo", { name: cls.name[loc] }),
                      confirmLabel: t("fol.confirm"),
                      disabled: o.blocked !== null,
                    },
                    () =>
                      this.actions.send("promoteMercenary", {
                        npcId,
                        mercenaryId: sel.id,
                        classId: o.classId,
                      }),
                  ),
                ),
              );
            }),
          )
        : h("p", { class: "gui-muted" }, t("fol.drill.maxTier")),
      lines.length
        ? h("h4", {}, t("fol.drill.lineChange", { item: item(manual), n: this.st.bag(manual) }))
        : null,
      lines.length
        ? h(
            "div",
            { class: "gui-row" },
            ...lines.map((id) =>
              confirmButton(
                {
                  class: "small",
                  key: `line:${id}`,
                  label: className(id, loc),
                  confirmLabel: t("fol.confirm"),
                  disabled: this.st.bag(manual) === 0,
                },
                () => this.actions.send("changeMercenaryLine", { npcId, mercenaryId: sel.id, classId: id }),
              ),
            ),
          )
        : null,
    ]);
  }
}

// ───────────── summon hall ─────────────

export class SummonWindow extends FollowerWindow {
  private bannerId: string;
  private tab: "summon" | "rates" | "shop" | "codex" = "summon";
  private pick = new Map<string, string>();

  constructor(st: FollowerUiState, actions: FollowerActions) {
    super("summon", "fol.summon.title", st, actions);
    this.bannerId = fd().gacha.banners[0]!.id;
  }

  protected override onOpen() {
    this.actions.send("followers", {});
  }

  protected renderBody(): Node[] {
    const loc = getLocale();
    const cfg = fd().gacha;
    const now = this.st.roster?.asOf ?? Date.now();
    const banners = cfg.banners.filter(
      (b) => (!b.startAt || Date.parse(b.startAt) <= now) && (!b.endAt || now < Date.parse(b.endAt)),
    );
    const banner = banners.find((b) => b.id === this.bannerId) ?? banners[0];
    if (!banner) return [h("p", { class: "gui-muted" }, t("fol.summon.none"))];
    const r = this.st.roster;
    const pity = r?.pity[banner.id] ?? NO_PITY;
    const out: Node[] = [
      this.seg(
        banner.id,
        banners.map((b) => [b.id, b.name[loc]] as [string, string]),
        (id) => {
          this.bannerId = id;
          this.render();
        },
      ),
      this.seg<"summon" | "rates" | "shop" | "codex">(
        this.tab,
        [
          ["summon", t("fol.summon.tabSummon")],
          ["rates", t("fol.summon.tabRates")],
          ["shop", t("fol.summon.tabShop")],
          ["codex", t("fol.summon.tabCodex")],
        ],
        (v) => {
          this.tab = v;
          this.render();
        },
      ),
    ];
    if (this.tab === "rates") out.push(this.ratesPanel(banner, loc));
    else if (this.tab === "shop") out.push(this.shopPanel(loc));
    else if (this.tab === "codex") out.push(generalCodex((id) => this.actions.showGeneral?.(id), loc));
    else {
      const tickets = this.st.bag(banner.ticketItemId);
      out.push(
        ...compact([
          h(
            "p",
            {},
            t("fol.summon.balance", {
              jade: formatNumber(r?.jade ?? 0, loc),
              bound: formatNumber(r?.boundJade ?? 0, loc),
              tickets,
              points: r?.summonPoints ?? 0,
            }),
          ),
          r
            ? h(
                "p",
                { class: r.generalRoster.used >= r.generalRoster.capacity ? "gui-warn" : "" },
                t("fol.roster.capacity", { used: r.generalRoster.used, cap: r.generalRoster.capacity }),
                " · ",
                t("fol.roster.buyMore"),
              )
            : null,
          r
            ? h(
                "label",
                { class: "gui-row", title: t("fol.autoMerge.hint") },
                h("input", {
                  type: "checkbox",
                  "data-key": "autoMerge",
                  checked: r.autoMerge,
                  onchange: (e: Event) =>
                    this.actions.send("setAutoMerge", { enabled: (e.target as HTMLInputElement).checked }),
                }),
                h("span", {}, t("fol.autoMerge.label")),
              )
            : null,
          banner.pity.sr !== undefined
            ? h("p", { class: "gui-hint" }, t("fol.summon.pitySr", { sr: banner.pity.sr - pity.sinceSR }))
            : null,
          banner.pity.usr !== undefined
            ? h(
                "p",
                { class: "gui-hint gui-fol-premium" },
                t("fol.summon.pityPremium", {
                  ur: banner.pity.ur - pity.sinceUR,
                  usr: banner.pity.usr - (pity.sinceUSR ?? 0),
                }),
              )
            : h(
                "p",
                { class: "gui-hint" },
                t("fol.summon.pity", {
                  ssr: banner.pity.ssr - pity.sinceSSR,
                  ur: banner.pity.ur - pity.sinceUR,
                }),
              ),
          banner.rateUp
            ? h(
                "p",
                {},
                t("fol.summon.featured", {
                  names: banner.rateUp.generals.map((id) => generalName(id, loc)).join(", "),
                }),
              )
            : null,
          ...(["jade", "bound_jade", "ticket"] as const).map((pay) =>
            h(
              "div",
              { class: "gui-row" },
              h("span", {}, t(`fol.summon.pay.${pay}`)),
              ...([1, 10] as const).map((count) =>
                confirmButton(
                  {
                    class: "small gui-primary",
                    key: `summon:${pay}:${count}`,
                    label: t("fol.summon.pull", {
                      n: count,
                      cost:
                        pay === "ticket"
                          ? `×${count}`
                          : formatNumber(count === 10 ? banner.costJadeTen : banner.costJade, loc),
                    }),
                    confirmLabel: t("fol.confirm"),
                    disabled: this.st.summonPending || (pay === "ticket" && tickets < count),
                  },
                  () => {
                    if (this.st.summonPending) return;
                    this.st.beginSummon();
                    this.actions.send("summonGenerals", { bannerId: banner.id, count, pay });
                  },
                ),
              ),
            ),
          ),
          this.st.summonPending
            ? h("p", { class: "gui-busy", role: "status", "aria-live": "polite" }, t("fol.summon.pending"))
            : null,
          h("p", { class: "gui-hint" }, t("fol.summon.todo")),
        ]),
      );
      const last = this.st.lastSummon;
      if (last && last.bannerId === banner.id)
        out.push(
          h("h4", {}, t("fol.summon.results")),
          h(
            "ul",
            { class: "gui-fol-results" },
            ...last.results.map((x, i) =>
              h(
                "li",
                { class: `rarity-${x.rarity}` },
                this.portraitButton(x.generalId, `result-portrait:${i}`),
                `${x.rarity} ${generalName(x.generalId, loc)}`,
                x.isNew ? h("span", { class: "gui-tag enlightened" }, t("fol.summon.new")) : null,
                x.forced
                  ? h("span", { class: "gui-tag" }, t("fol.summon.pityHit", { tier: x.forced.toUpperCase() }))
                  : null,
              ),
            ),
          ),
          ...(last.autoMerged?.length
            ? [
                h(
                  "p",
                  { class: "gui-hint gui-fol-automerged" },
                  t("fol.autoMerge.result", {
                    list: last.autoMerged
                      .map((m) => `${generalName(m.generalId, loc)} ${stars(m.stars)}`)
                      .join(", "),
                  }),
                ),
              ]
            : []),
        );
    }
    return out;
  }

  /** GAME_SPEC 5.3.2 / 14: the rates are published in game — base, with pity, and per general. */
  private ratesPanel(banner: GachaBanner, loc: Locale): Node {
    const rates = bannerRates(banner);
    return h(
      "div",
      { class: "gui-fol-rates" },
      h(
        "table",
        { class: "gui-fol-table" },
        h(
          "tr",
          {},
          h("th", {}, t("fol.rates.rarity")),
          h("th", {}, t("fol.rates.base")),
          h("th", {}, t("fol.rates.effective")),
        ),
        ...RARITIES.filter((k) => rates.base[k] > 0 || rates.effective[k] > 0).map((k: Rarity) =>
          h(
            "tr",
            {},
            h("td", {}, k),
            h("td", {}, percent(rates.base[k])),
            h("td", {}, percent(rates.effective[k], 3)),
          ),
        ),
      ),
      rates.pity.sr !== undefined
        ? h("p", { class: "gui-hint" }, t("fol.rates.pitySr", { sr: rates.pity.sr }))
        : null,
      rates.pity.usr !== undefined
        ? h(
            "p",
            { class: "gui-hint" },
            t("fol.rates.pityPremium", { ur: rates.pity.ur, usr: rates.pity.usr }),
          )
        : h("p", { class: "gui-hint" }, t("fol.rates.pity", { ssr: rates.pity.ssr, ur: rates.pity.ur })),
      h(
        "ul",
        { class: "gui-fol-rate-list" },
        ...rates.generals.map((g) =>
          h(
            "li",
            {},
            h(
              "button",
              {
                type: "button",
                class: "link",
                "data-key": `rate:${g.generalId}`,
                onclick: () => this.actions.showGeneral?.(g.generalId),
              },
              `${g.rarity} ${generalName(g.generalId, loc)}`,
            ),
            ` — ${percent(g.rate, 3)}`,
            g.featured ? h("span", { class: "gui-tag enlightened" }, t("fol.rates.featured")) : null,
          ),
        ),
      ),
    );
  }

  private shopPanel(loc: Locale): Node {
    const cfg = fd().gacha;
    const points = this.st.roster?.summonPoints ?? 0;
    const standard = cfg.banners.find((b) => b.kind === "standard") ?? cfg.banners[0]!;
    return h(
      "div",
      {},
      h("p", {}, t("fol.shop.points", { n: points })),
      h(
        "ul",
        { class: "gui-fol-list" },
        ...cfg.shop.map((o) => {
          const label =
            o.kind === "item"
              ? `${itemName(gameData().itemById.get(o.itemId!), o.itemId!, loc)} ×${o.qty}`
              : t("fol.shop.pick", { rarity: o.rarity! });
          const choices =
            o.kind === "general"
              ? bannerRates(standard)
                  .generals.filter((g) => g.rarity === o.rarity)
                  .map((g) => g.generalId)
              : [];
          const chosen = this.pick.get(o.id) ?? choices[0];
          return h(
            "li",
            { class: "gui-row" },
            o.kind === "item" ? itemIcon(o.itemId!) : generalIcon(o.rarity!),
            h("span", {}, `${label} — ${t("fol.shop.price", { n: o.price })}`),
            choices.length
              ? h(
                  "select",
                  {
                    "data-key": `pick:${o.id}`,
                    onchange: (e: Event) => this.pick.set(o.id, (e.target as HTMLSelectElement).value),
                  },
                  ...choices.map((id) =>
                    h(
                      "option",
                      { value: id, ...(id === chosen ? { selected: true } : {}) },
                      generalName(id, loc),
                    ),
                  ),
                )
              : null,
            confirmButton(
              {
                class: "small",
                key: `shop:${o.id}`,
                label: t("fol.shop.buy"),
                confirmLabel: t("fol.confirm"),
                disabled: points < o.price,
              },
              () =>
                this.actions.send("summonShopBuy", {
                  offerId: o.id,
                  ...(o.kind === "general" ? { generalId: this.pick.get(o.id) ?? chosen } : {}),
                }),
            ),
          );
        }),
      ),
    );
  }
}
