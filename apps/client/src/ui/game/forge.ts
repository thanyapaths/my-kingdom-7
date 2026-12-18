import {
  CRAFT_TYPES,
  enhanceCanDrop,
  enhanceChance,
  enhanceSilver,
  enhanceStoneFor,
  gameData,
  isEquipment,
  optionPool,
  type CraftingMsg,
  type CraftResultMsg,
  type CraftType,
  type DismantleResultMsg,
  type EnhanceAnnounceMsg,
  type EnhanceResultMsg,
  type ItemDef,
  type Locale,
  type OptionLine,
  type RecipeDef,
  type RefineResultMsg,
} from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { formatNumber, itemName, toGrade, type InvItem, type InventoryMsg, type ToastSpec } from "./logic.ts";
import { confirmButton, GameWindow, type UiStore } from "./store.ts";

/**
 * Phase 5: equipment (GAME_SPEC 6) — the blacksmith's forge window: enhance (ตีบวก), craft (คราฟต์), refine
 * (ขัดเกลา), dismantle (ย่อย) and crafting professions. The client only sends intents; every number shown here is a
 * preview from the shared data, the server rolls and decides.
 */

const ANNOUNCE_KEY = "mk7.hideEnhanceAnnounce";
const data = () => gameData();
const def = (id: string): ItemDef | undefined => data().itemById.get(id);

/** Total quantity of an item definition in the bag. */
export function bagCount(inv: InventoryMsg | null, itemDefId: string): number {
  return (inv?.items ?? [])
    .filter((i) => i.location === "bag" && i.itemDefId === itemDefId)
    .reduce((s, i) => s + i.qty, 0);
}

/** "+8 Strength", "+3% Critical chance" (points), "+5.2% Attack %" (fractions). */
export function optionLineText(line: OptionLine, locale: Locale): string {
  const opt = data().optionById.get(line.id);
  const name = opt?.name[locale] ?? line.id;
  if (!opt || opt.unit === "flat") return `+${line.value} ${name}`;
  const pct = opt.unit === "points" ? line.value : Math.round(line.value * 1000) / 10;
  return `+${pct}% ${name}`;
}

/** Equipment items the forge can work on (bag and worn), worn first. */
export function forgeItems(inv: InventoryMsg | null): InvItem[] {
  return (inv?.items ?? [])
    .filter(
      (i) =>
        (i.location === "bag" || i.location === "equip") && isEquipment(def(i.itemDefId) ?? ({} as ItemDef)),
    )
    .sort((a, b) => (a.location === b.location ? 0 : a.location === "equip" ? -1 : 1));
}

export interface EnhancePreview {
  from: number;
  maxed: boolean;
  stoneId: string;
  stones: number;
  haveStones: number;
  silver: number;
  chance: number;
  canDrop: boolean;
  failStack: number;
  protectHave: number;
  fortuneHave: number;
}

/** What the next enhancement of `it` costs and its chance (rate events are not known here: shown at ×1). */
export function enhancePreview(
  it: InvItem,
  inv: InventoryMsg | null,
  opts: { fortune: boolean },
): EnhancePreview | null {
  const d = def(it.itemDefId);
  if (!d) return null;
  const cfg = data().enhance;
  const step = cfg.steps[it.enhance];
  const stoneId = enhanceStoneFor(cfg, d);
  const failStack = it.enhanceFailStack ?? 0;
  return {
    from: it.enhance,
    maxed: !step,
    stoneId,
    stones: step?.stones ?? 0,
    haveStones: bagCount(inv, stoneId),
    silver: enhanceSilver(cfg, d, it.enhance),
    chance: enhanceChance(cfg, it.enhance, failStack, 1, opts.fortune),
    canDrop: enhanceCanDrop(cfg, it.enhance),
    failStack,
    protectHave: bagCount(inv, cfg.protectionTalismanId),
    fortuneHave: bagCount(inv, cfg.fortuneTalismanId),
  };
}

export interface RecipeView {
  recipe: RecipeDef;
  known: boolean;
  /** Profession level, or null when the profession is not learned. */
  profLevel: number | null;
  materials: { itemId: string; need: number; have: number }[];
  canCraft: boolean;
  /** Reason key when it cannot be crafted / learned. */
  blocked: string | null;
  /** How the recipe is learned: price (NPC) or a scroll in the bag. */
  learn: { kind: "buy"; price: number } | { kind: "scroll"; have: boolean } | null;
}

/** Recipes of the professions the character has, known ones first. */
export function recipeViews(
  crafting: CraftingMsg | null,
  inv: InventoryMsg | null,
  school: string | null,
): RecipeView[] {
  const profs = new Map((crafting?.professions ?? []).map((p) => [p.craftType, p.level]));
  const known = new Set(crafting?.recipes ?? []);
  const silver = inv?.silver ?? 0;
  const views = data()
    .recipes.filter((r) => profs.has(r.craftType))
    .map((recipe): RecipeView => {
      const profLevel = profs.get(recipe.craftType) ?? null;
      const materials = recipe.materials.map((m) => ({
        itemId: m.itemId,
        need: m.qty,
        have: bagCount(inv, m.itemId),
      }));
      const isKnown = known.has(recipe.id);
      let blocked: string | null = null;
      if (!isKnown) blocked = "forge.blockedUnknown";
      else if ((profLevel ?? 0) < recipe.level) blocked = "forge.blockedLevel";
      else if (recipe.siege && !(school && data().crafting.siegeSchools.includes(school)))
        blocked = "forge.blockedSiege";
      else if (materials.some((m) => m.have < m.need)) blocked = "forge.blockedMaterials";
      else if (silver < recipe.silver) blocked = "forge.blockedSilver";
      const learn: RecipeView["learn"] = isKnown
        ? null
        : recipe.source === "npc"
          ? { kind: "buy", price: recipe.price ?? 0 }
          : { kind: "scroll", have: !!recipe.scrollItemId && bagCount(inv, recipe.scrollItemId) > 0 };
      return { recipe, known: isKnown, profLevel, materials, canCraft: !blocked, blocked, learn };
    });
  return views.sort((a, b) => Number(b.known) - Number(a.known) || a.recipe.level - b.recipe.level);
}

/** Catalysts in the bag that fit the recipe's output slot. */
export function catalystChoices(
  recipe: RecipeDef,
  inv: InventoryMsg | null,
): { itemId: string; have: number }[] {
  const out = def(recipe.output);
  if (!out || !isEquipment(out)) return [];
  const pool = new Set(optionPool(data().itemOptions, out, false).map((o) => o.id));
  return data()
    .crafting.catalysts.filter((c) => pool.has(c.optionId))
    .map((c) => ({ itemId: c.itemId, have: bagCount(inv, c.itemId) }))
    .filter((c) => c.have > 0);
}

/** Tooltip lines for an equipment item: craft grade, option lines, maker, fail stack. */
export function equipmentTipTexts(it: InvItem, locale: Locale): { text: string; cls: string }[] {
  const out: { text: string; cls: string }[] = [];
  const d = def(it.itemDefId);
  if (!d || !isEquipment(d)) return out;
  const cfg = data().enhance;
  if (it.enhance > 0)
    out.push({
      text: t("tip.enhanceBonus", { pct: Math.round((cfg.bonusByLevel[it.enhance] ?? 0) * 100) }),
      cls: it.enhance >= cfg.glowLevel ? "gui-tip-glow" : "gui-tip-enh",
    });
  const o = it.options;
  if (o?.craftGrade) out.push({ text: t(`craftGrade.${o.craftGrade}`), cls: "gui-tip-craft" });
  for (const line of o?.lines ?? [])
    out.push({
      text: optionLineText(line, locale),
      cls: line.special ? "gui-tip-opt special" : "gui-tip-opt",
    });
  if (it.craftedBy) out.push({ text: t("tip.craftedBy", { name: it.craftedBy }), cls: "gui-tip-maker" });
  if ((it.enhanceFailStack ?? 0) > 0)
    out.push({ text: t("tip.failStack", { n: it.enhanceFailStack ?? 0 }), cls: "gui-muted" });
  return out;
}

/** Toasts for forge results. */
export function forgeToasts(
  msg:
    | { t: "enhance"; m: EnhanceResultMsg }
    | { t: "craft"; m: CraftResultMsg }
    | { t: "refine"; m: RefineResultMsg }
    | { t: "dismantle"; m: DismantleResultMsg }
    | { t: "announce"; m: EnhanceAnnounceMsg },
  locale: Locale,
): ToastSpec[] {
  const name = (id: string) => itemName(def(id), id, locale);
  switch (msg.t) {
    case "enhance": {
      const m = msg.m;
      if (m.success)
        return [
          {
            kind: "level",
            key: "forge.enhanceOk",
            vars: { name: name(m.itemDefId), n: m.to },
            rare: m.to >= 7,
          },
        ];
      return [
        {
          kind: "error",
          key: m.saved ? "forge.enhanceSaved" : m.to < m.from ? "forge.enhanceDropped" : "forge.enhanceFail",
          vars: { name: name(m.itemDefId), n: m.to },
        },
      ];
    }
    case "craft":
      return [
        {
          kind: "level",
          key: "forge.crafted",
          vars: { name: name(msg.m.itemDefId), grade: t(`craftGrade.${msg.m.craftGrade}`) },
          grade: toGrade(msg.m.grade),
          rare: msg.m.signed,
        },
        ...(msg.m.levelUp
          ? [
              {
                kind: "level" as const,
                key: "forge.professionUp",
                vars: { name: t(`craft.${msg.m.profession.craftType}`), n: msg.m.profession.level },
              },
            ]
          : []),
      ];
    case "refine":
      return [{ kind: "gain", key: "forge.refined", vars: { line: optionLineText(msg.m.after, locale) } }];
    case "dismantle":
      return [
        {
          kind: "gain",
          key: "forge.dismantled",
          vars: {
            name: name(msg.m.itemDefId),
            items: msg.m.items.map((i) => `${name(i.itemId)} ×${i.qty}`).join(", "),
          },
        },
      ];
    case "announce":
      if (localStorage.getItem(ANNOUNCE_KEY) === "1") return [];
      return [
        {
          kind: "level",
          key: "forge.announce",
          vars: { who: msg.m.name, name: name(msg.m.itemDefId), n: msg.m.level },
          rare: true,
        },
      ];
  }
}

export interface ForgeActions {
  enhance(itemId: string, protect: boolean, fortune: boolean): void;
  craft(recipeId: string, catalystItemId: string | null): void;
  refine(itemId: string, locks: number[]): void;
  dismantle(itemId: string): void;
  learnProfession(craftType: CraftType): void;
  learnRecipe(recipeId: string): void;
  request(): void;
}

type Tab = "enhance" | "craft" | "refine" | "dismantle";

/** The forge window (opened from the blacksmith's dialog). */
export class ForgeWindow extends GameWindow {
  private tab: Tab = "enhance";
  private selected: string | null = null;
  private protect = false;
  private fortune = false;
  private locks = new Set<number>();
  private catalyst = new Map<string, string>();
  private readonly unsubs: (() => void)[];
  /** The blacksmith it was opened at (the world closes it when the player walks away). */
  npcId: string | null = null;

  constructor(
    private readonly store: UiStore,
    private readonly actions: ForgeActions,
  ) {
    super("forge", "forge.title", "gui-forge");
    this.unsubs = [store.subscribe(["inventory", "crafting", "progress"], () => this.render())];
  }

  openAt(npcId: string | null) {
    this.npcId = npcId;
    this.open();
  }

  protected override onOpen() {
    this.actions.request();
  }

  dispose() {
    for (const off of this.unsubs) off();
  }

  private item(): InvItem | null {
    return forgeItems(this.store.inventory).find((i) => i.id === this.selected) ?? null;
  }

  protected renderBody(): Node[] {
    const tabs: [Tab, string][] = [
      ["enhance", t("forge.tabEnhance")],
      ["craft", t("forge.tabCraft")],
      ["refine", t("forge.tabRefine")],
      ["dismantle", t("forge.tabDismantle")],
    ];
    const seg = h(
      "div",
      { class: "gui-seg", role: "tablist" },
      ...tabs.map(([id, label]) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: `small${this.tab === id ? " active" : ""}`,
            "aria-selected": this.tab === id ? "true" : "false",
            "data-key": `forge:tab:${id}`,
            onclick: () => {
              this.tab = id;
              this.locks.clear();
              this.render();
            },
          },
          label,
        ),
      ),
    );
    const body =
      this.tab === "craft"
        ? this.craftPanel()
        : this.tab === "enhance"
          ? this.enhancePanel()
          : this.tab === "refine"
            ? this.refinePanel()
            : this.dismantlePanel();
    const hide = h("input", {
      type: "checkbox",
      checked: localStorage.getItem(ANNOUNCE_KEY) === "1",
      "data-key": "forge:hideAnnounce",
    }) as HTMLInputElement;
    hide.addEventListener("change", () => localStorage.setItem(ANNOUNCE_KEY, hide.checked ? "1" : "0"));
    return [
      seg,
      body,
      h("label", { class: "check gui-forge-foot" }, hide, h("span", {}, t("forge.hideAnnounce"))),
    ];
  }

  /** Item picker shared by enhance / refine / dismantle. */
  private picker(filter: (it: InvItem) => boolean): Node {
    const loc = getLocale();
    const items = forgeItems(this.store.inventory).filter(filter);
    if (items.length === 0) return h("p", { class: "gui-muted" }, t("forge.noItems"));
    return h(
      "ul",
      { class: "gui-forge-items" },
      ...items.map((it) =>
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              class: `small grade-${toGrade(it.grade)}${it.id === this.selected ? " active" : ""}`,
              "aria-pressed": it.id === this.selected ? "true" : "false",
              "data-key": `forge:item:${it.id}`,
              onclick: () => {
                this.selected = it.id;
                this.locks.clear();
                this.render();
              },
            },
            `${itemName(def(it.itemDefId), it.itemDefId, loc)}${it.enhance > 0 ? ` +${it.enhance}` : ""}`,
            it.location === "equip" ? h("span", { class: "gui-muted" }, ` (${t("forge.worn")})`) : null,
          ),
        ),
      ),
    );
  }

  private enhancePanel(): Node {
    const loc = getLocale();
    const it = this.item();
    const panel = h(
      "div",
      { class: "gui-forge-panel" },
      this.picker(() => true),
    );
    const p = it ? enhancePreview(it, this.store.inventory, { fortune: this.fortune }) : null;
    if (!it || !p) return panel;
    if (p.maxed) {
      panel.append(h("p", { class: "gui-tip-glow" }, t("forge.maxed")));
      return panel;
    }
    const check = (
      key: string,
      label: string,
      checked: boolean,
      disabled: boolean,
      set: (v: boolean) => void,
    ) => {
      const input = h("input", { type: "checkbox", checked, disabled, "data-key": key }) as HTMLInputElement;
      input.addEventListener("change", () => {
        set(input.checked);
        this.render();
      });
      return h("label", { class: "check" }, input, h("span", {}, label));
    };
    const silver = this.store.silver ?? 0;
    const blocked =
      p.haveStones < p.stones
        ? "forge.blockedStones"
        : silver < p.silver
          ? "forge.blockedSilver"
          : (this.protect && p.canDrop && p.protectHave < 1) || (this.fortune && p.fortuneHave < 1)
            ? "forge.blockedTalisman"
            : null;
    panel.append(
      h(
        "section",
        { class: "gui-forge-detail" },
        h("h3", {}, t("forge.enhanceStep", { from: p.from, to: p.from + 1 })),
        h("p", {}, t("forge.chance", { pct: Math.round(p.chance * 1000) / 10 })),
        p.failStack > 0 ? h("p", { class: "gui-muted" }, t("tip.failStack", { n: p.failStack })) : null,
        h(
          "p",
          { class: p.haveStones < p.stones ? "gui-req bad" : "gui-req" },
          t("forge.cost", {
            item: itemName(def(p.stoneId), p.stoneId, loc),
            n: p.stones,
            have: p.haveStones,
            silver: formatNumber(p.silver, loc),
          }),
        ),
        h(
          "p",
          { class: p.canDrop ? "gui-req bad" : "gui-muted" },
          t(p.canDrop ? "forge.riskDrop" : "forge.riskNone"),
        ),
        check(
          "forge:protect",
          t("forge.protect", { have: p.protectHave }),
          this.protect && p.canDrop,
          !p.canDrop,
          (v) => (this.protect = v),
        ),
        check(
          "forge:fortune",
          t("forge.fortune", { have: p.fortuneHave }),
          this.fortune,
          false,
          (v) => (this.fortune = v),
        ),
        blocked ? h("p", { class: "gui-req bad" }, t(blocked)) : null,
        h(
          "button",
          {
            type: "button",
            class: "gui-primary",
            "data-key": "forge:enhance",
            disabled: !!blocked,
            onclick: () => this.actions.enhance(it.id, this.protect && p.canDrop, this.fortune),
          },
          t("forge.enhanceBtn"),
        ),
      ),
    );
    return panel;
  }

  private craftPanel(): Node {
    const loc = getLocale();
    const crafting = this.store.crafting;
    const profs = crafting?.professions ?? [];
    const max = crafting?.maxProfessions ?? data().crafting.maxProfessions;
    const profList = h(
      "ul",
      { class: "gui-forge-profs" },
      ...CRAFT_TYPES.map((ct) => {
        const p = profs.find((x) => x.craftType === ct);
        return h(
          "li",
          {},
          h("strong", {}, t(`craft.${ct}`)),
          p
            ? h(
                "span",
                { class: "gui-muted" },
                ` ${t("forge.profLevel", { level: p.level, exp: p.exp, next: p.expToNext })}`,
              )
            : profs.length < max
              ? confirmButton(
                  {
                    class: "small",
                    key: `forge:prof:${ct}`,
                    label: t("forge.learnProf"),
                    confirmLabel: t("forge.learnProfConfirm", { n: profs.length + 1, max }),
                  },
                  () => this.actions.learnProfession(ct),
                )
              : null,
        );
      }),
    );
    const recipes = recipeViews(crafting, this.store.inventory, this.store.progress?.school ?? null);
    const list = recipes.length
      ? h(
          "ul",
          { class: "gui-forge-recipes" },
          ...recipes.map((v) => {
            const r = v.recipe;
            const cats = catalystChoices(r, this.store.inventory);
            const sel = h(
              "select",
              { "data-key": `forge:cat:${r.id}`, "aria-label": t("forge.catalyst") },
              h("option", { value: "" }, t("forge.noCatalyst")),
              ...cats.map((c) =>
                h(
                  "option",
                  { value: c.itemId, selected: this.catalyst.get(r.id) === c.itemId },
                  `${itemName(def(c.itemId), c.itemId, loc)} ×${c.have}`,
                ),
              ),
            );
            sel.addEventListener("change", () => this.catalyst.set(r.id, sel.value));
            const learnBtn =
              v.learn?.kind === "buy"
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "small",
                      "data-key": `forge:learn:${r.id}`,
                      disabled: (this.store.silver ?? 0) < v.learn.price,
                      onclick: () => this.actions.learnRecipe(r.id),
                    },
                    t("forge.learnRecipe", { price: formatNumber(v.learn.price, loc) }),
                  )
                : v.learn?.kind === "scroll"
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "small",
                        "data-key": `forge:learn:${r.id}`,
                        disabled: !v.learn.have,
                        onclick: () => this.actions.learnRecipe(r.id),
                      },
                      t(v.learn.have ? "forge.readScroll" : "forge.needScroll"),
                    )
                  : null;
            return h(
              "li",
              { class: v.known ? "gui-forge-recipe" : "gui-forge-recipe unknown" },
              h(
                "h4",
                {},
                itemName(def(r.output), r.output, loc),
                h(
                  "span",
                  { class: "gui-muted" },
                  ` · ${t(`craft.${r.craftType}`)} ${t("forge.recipeLevel", { level: r.level })}`,
                ),
              ),
              h(
                "p",
                { class: "gui-muted" },
                [
                  ...v.materials.map((m) => `${itemName(def(m.itemId), m.itemId, loc)} ${m.have}/${m.need}`),
                  t("forge.silver", { n: formatNumber(r.silver, loc) }),
                ].join(" · "),
              ),
              v.known && cats.length ? sel : null,
              v.blocked && v.known ? h("p", { class: "gui-req bad" }, t(v.blocked)) : null,
              learnBtn,
              v.known
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "small gui-primary",
                      "data-key": `forge:craft:${r.id}`,
                      disabled: !v.canCraft,
                      onclick: () => this.actions.craft(r.id, this.catalyst.get(r.id) || null),
                    },
                    t("forge.craftBtn"),
                  )
                : null,
            );
          }),
        )
      : h("p", { class: "gui-muted" }, t(profs.length ? "forge.noRecipes" : "forge.noProfession"));
    return h(
      "div",
      { class: "gui-forge-panel" },
      h("h3", {}, t("forge.professions", { n: profs.length, max })),
      profList,
      h("h3", {}, t("forge.recipes")),
      list,
      h("p", { class: "gui-hint" }, t("forge.craftHint")),
    );
  }

  private refinePanel(): Node {
    const loc = getLocale();
    const cfg = data().crafting.refine;
    const panel = h(
      "div",
      { class: "gui-forge-panel" },
      this.picker((it) => (it.options?.lines.length ?? 0) > 0),
    );
    const it = this.item();
    const lines = it?.options?.lines ?? [];
    if (!it || lines.length === 0) return panel;
    const seals = bagCount(this.store.inventory, cfg.lockItemId);
    const stones = bagCount(this.store.inventory, cfg.stoneItemId);
    const rows = lines.map((line, i) => {
      const input = h("input", {
        type: "checkbox",
        checked: this.locks.has(i),
        "data-key": `forge:lock:${i}`,
      }) as HTMLInputElement;
      input.addEventListener("change", () => {
        if (input.checked) this.locks.add(i);
        else this.locks.delete(i);
        this.render();
      });
      return h(
        "li",
        {},
        h(
          "label",
          { class: "check" },
          input,
          h("span", {}, `${t("forge.lock")} · ${optionLineText(line, loc)}`),
        ),
      );
    });
    const blocked =
      this.locks.size >= lines.length
        ? "forge.blockedAllLocked"
        : stones < 1
          ? "forge.blockedRefineStone"
          : seals < this.locks.size
            ? "forge.blockedSeals"
            : (this.store.silver ?? 0) < cfg.silver
              ? "forge.blockedSilver"
              : null;
    panel.append(
      h(
        "section",
        { class: "gui-forge-detail" },
        h("p", { class: "gui-hint" }, t("forge.refineHint")),
        h("ul", { class: "gui-forge-lines" }, ...rows),
        h(
          "p",
          { class: "gui-req" },
          t("forge.refineCost", {
            stone: itemName(def(cfg.stoneItemId), cfg.stoneItemId, loc),
            have: stones,
            seal: itemName(def(cfg.lockItemId), cfg.lockItemId, loc),
            n: this.locks.size,
            seals,
            silver: formatNumber(cfg.silver, loc),
          }),
        ),
        blocked ? h("p", { class: "gui-req bad" }, t(blocked)) : null,
        h(
          "button",
          {
            type: "button",
            class: "gui-primary",
            "data-key": "forge:refine",
            disabled: !!blocked,
            onclick: () => this.actions.refine(it.id, [...this.locks].sort()),
          },
          t("forge.refineBtn"),
        ),
      ),
    );
    return panel;
  }

  private dismantlePanel(): Node {
    const loc = getLocale();
    const panel = h(
      "div",
      { class: "gui-forge-panel" },
      this.picker((it) => it.location === "bag"),
    );
    const it = this.item();
    if (!it || it.location !== "bag") return panel;
    const grade = toGrade(it.grade);
    const mats = data().crafting.dismantle.byGrade[grade] ?? [];
    const frags = (it.options?.lines.length ?? 0) * data().crafting.dismantle.fragmentsPerLine;
    const fragId = data().crafting.dismantle.fragmentItemId;
    panel.append(
      h(
        "section",
        { class: "gui-forge-detail" },
        h(
          "p",
          {},
          t("forge.dismantleYields", {
            items: [
              ...mats.map((m) => `${itemName(def(m.itemId), m.itemId, loc)} ${m.min}–${m.max}`),
              ...(frags ? [`${itemName(def(fragId), fragId, loc)} ×${frags}`] : []),
            ].join(", "),
          }),
        ),
        confirmButton(
          {
            class: "danger",
            key: "forge:dismantle",
            label: t("forge.dismantleBtn"),
            confirmLabel: t("forge.dismantleConfirm"),
          },
          () => this.actions.dismantle(it.id),
        ),
      ),
    );
    return panel;
  }
}
