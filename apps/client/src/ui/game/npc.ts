import { gameData, type NpcMsg, type NpcOption, type RankLine } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { itemIcon } from "./itemIcons.ts";
import { h } from "../dom.ts";
import { formatNumber, toGrade } from "./logic.ts";
import {
  buybackItems,
  buyTotal,
  clampQty,
  isValuableSale,
  junkSelection,
  npcOptionViews,
  questDef,
  schoolDef,
  sellableItems,
  sellSelectionTotal,
  skillDef,
  skillName,
  type NpcOptionView,
} from "./progression.ts";
import { skillFacts } from "./skills.ts";
import { rewardList } from "./quests.ts";
import { confirmButton, GameWindow, type UiStore } from "./store.ts";

export interface NpcActions {
  accept(questId: string): void;
  turnIn(questId: string): void;
  buy(npcId: string, itemId: string, qty: number): void;
  sell(itemId: string, qty: number): void;
  /** Sell whole stacks of several bag items in one go. */
  sellMany(items: { itemId: string; qty: number }[]): void;
  /** Buy back an item sold earlier (inventory location "buyback"). */
  buyback(itemId: string): void;
  joinSchool(schoolId: string): void;
  advanceTier(): void;
  trySchoolSkill(schoolId: string): void;
  startGraduation(): void;
  requestInventory(): void;
  /** Phase 5: equipment — open the blacksmith's forge window. */
  openForge?(): void;
}

type Tab = "talk" | "buy" | "sell" | "buyback";

/** How many sold items the merchant keeps for buy-back (BUYBACK_KEEP on the game server). */
const BUYBACK_KEEP = 10;

/** Name of the quest that opens a still-locked NPC shop, or null when it is open or has no lock. */
function shopLockQuest(shopId: string | undefined): string | null {
  const questId = shopId ? gameData().shops[shopId]?.unlockQuestId : undefined;
  if (!questId) return null;
  return questDef(questId)?.name[getLocale()] ?? questId;
}

/** NPC dialog opened by an "npc" reply: quests, school actions, trial ground and the shop. */
export class NpcDialog extends GameWindow {
  private msg: NpcMsg | null = null;
  private tab: Tab = "talk";
  private qty = new Map<string, number>();
  /** Bag items ticked on the sell tab. */
  private selected = new Set<string>();
  private readonly unsubs: (() => void)[];

  constructor(
    private readonly store: UiStore,
    private readonly actions: NpcActions,
    private readonly openSchools: (offered: string) => void,
  ) {
    super("npc", "npc.title", "gui-npc");
    this.unsubs = [
      store.subscribe(["quests", "inventory", "progress"], () => this.render()),
      store.onMeChange(
        (me) => String(me?.level),
        () => this.render(),
      ),
    ];
  }

  get npcId() {
    return this.msg?.npcId ?? null;
  }

  /** True while talking to an NPC that buys from you (the bag's right-click menu then offers "Sell"). */
  get shopOpen(): boolean {
    return this.isOpen && !!this.msg?.options.some((o) => o.kind === "shop");
  }

  show(msg: NpcMsg) {
    const same = this.msg?.npcId === msg.npcId;
    this.msg = msg;
    if (!same) {
      this.tab = "talk";
      this.qty.clear();
      this.selected.clear();
    }
    if (this.isOpen) this.render();
    else this.open();
  }

  protected override onOpen() {
    this.actions.requestInventory();
  }

  protected override titleText() {
    const id = this.msg?.npcId;
    const def = id ? gameData().npcs.find((n) => n.id === id) : undefined;
    return def ? def.name[getLocale()] : t("npc.title");
  }

  protected renderBody(): Node[] {
    const msg = this.msg;
    if (!msg) return [];
    const loc = getLocale();
    const def = gameData().npcs.find((n) => n.id === msg.npcId);
    const views = npcOptionViews(
      msg,
      {
        quests: this.store.quests,
        level: this.store.level,
        silver: this.store.silver,
        school: this.store.progress?.school ?? null,
      },
      loc,
    );
    const shop = views.find((v) => v.option.kind === "shop");
    const out: Node[] = [h("p", { class: "gui-npc-greet" }, t(`npc.greet.${def?.role ?? "instructor"}`))];
    if (shop) {
      const tabs: [Tab, string][] = [
        ["talk", t("npc.tabTalk")],
        ["buy", t("npc.tabBuy")],
        ["sell", t("npc.tabSell")],
        ["buyback", t("npc.tabBuyback")],
      ];
      out.push(
        h(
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
                "data-key": `tab:${id}`,
                onclick: () => {
                  this.tab = id;
                  this.render();
                },
              },
              label,
            ),
          ),
        ),
      );
    }
    if (shop && this.tab === "buy" && shop.option.kind === "shop")
      out.push(this.buyPanel(msg.npcId, shop.option.items));
    else if (shop && this.tab === "sell") out.push(this.sellPanel());
    else if (shop && this.tab === "buyback") out.push(this.buybackPanel());
    else {
      const talk = views.filter((v) => v.option.kind !== "shop");
      const locked = !shop && def?.role === "shop" ? shopLockQuest(def.shopId) : null;
      if (locked)
        out.push(
          h("p", { class: "gui-req", "data-key": "shopLocked" }, t("npc.shopLocked", { quest: locked })),
        );
      else if (talk.length === 0) out.push(h("p", { class: "gui-muted" }, t("npc.nothing")));
      for (const v of talk) out.push(this.optionBlock(v));
    }
    return out;
  }

  private optionBlock(v: NpcOptionView): Node {
    const loc = getLocale();
    const o = v.option;
    const blocked = v.blocked ? h("p", { class: "gui-req bad" }, t(v.blocked)) : null;
    switch (o.kind) {
      case "accept":
      case "turnIn": {
        const q = questDef(o.questId);
        return h(
          "section",
          { class: `gui-npc-opt opt-${o.kind}` },
          h("h3", {}, q?.name[loc] ?? o.questId),
          q ? h("p", {}, q.desc[loc]) : null,
          q ? h("h4", {}, t("quest.rewards")) : null,
          q ? rewardList(q) : null,
          blocked,
          h(
            "button",
            {
              type: "button",
              class: o.kind === "turnIn" ? "gui-primary" : "",
              "data-key": v.id,
              disabled: !!v.blocked,
              onclick: () => {
                if (o.kind === "turnIn") return this.actions.turnIn(o.questId);
                // Accepting a quest is the end of the talk: close the dialog.
                this.actions.accept(o.questId);
                this.close();
              },
            },
            t(o.kind === "accept" ? "npc.acceptBtn" : "npc.turnInBtn"),
          ),
        );
      }
      case "joinSchool": {
        const s = schoolDef(o.schoolId);
        return h(
          "section",
          { class: "gui-npc-opt opt-school" },
          h("h3", {}, t(v.key, v.vars)),
          s ? h("p", {}, s.role[loc]) : null,
          blocked,
          h(
            "button",
            {
              type: "button",
              "data-key": v.id,
              disabled: !!v.blocked,
              onclick: () => this.openSchools(o.schoolId),
            },
            t("npc.compareSchools"),
          ),
        );
      }
      case "advanceTier":
        return h(
          "section",
          { class: "gui-npc-opt opt-tier" },
          h("h3", {}, t(v.key, v.vars)),
          h(
            "p",
            { class: "gui-muted" },
            t("npc.tierReq", { level: o.levelReq, fee: formatNumber(o.fee, loc) }),
          ),
          blocked,
          confirmButton(
            {
              key: v.id,
              label: t("npc.advanceBtn"),
              confirmLabel: t("npc.advanceConfirm", { fee: formatNumber(o.fee, loc) }),
              disabled: !!v.blocked,
            },
            () => this.actions.advanceTier(),
          ),
        );
      case "trySchoolSkill": {
        const sk = skillDef(o.skillId);
        return h(
          "section",
          { class: "gui-npc-opt opt-trial" },
          h("h3", {}, t(v.key, v.vars)),
          sk ? h("p", { class: "gui-muted" }, skillFacts(sk, 1)) : null,
          h("p", { class: "gui-hint" }, t("npc.tryHint")),
          h(
            "button",
            { type: "button", "data-key": v.id, onclick: () => this.actions.trySchoolSkill(o.schoolId) },
            t("npc.tryBtn"),
          ),
        );
      }
      case "startGraduation":
        return h(
          "section",
          { class: "gui-npc-opt opt-grad" },
          h("h3", {}, t(v.key)),
          h("p", {}, t("npc.graduationDesc")),
          confirmButton(
            { key: v.id, label: t("npc.graduationBtn"), confirmLabel: t("npc.graduationConfirm") },
            () => this.actions.startGraduation(),
          ),
        );
      // phase 5: equipment
      case "forge":
        return h(
          "section",
          { class: "gui-npc-opt opt-forge" },
          h("h3", {}, t(v.key)),
          h("p", {}, t("npc.forgeDesc")),
          h(
            "button",
            {
              type: "button",
              class: "gui-primary",
              "data-key": v.id,
              onclick: () => this.actions.openForge?.(),
            },
            t("npc.forgeBtn"),
          ),
        );
      default:
        return h("span");
    }
  }

  private qtyInput(key: string, max: number, onChange: () => void) {
    const input = h("input", {
      type: "number",
      min: 1,
      max,
      step: 1,
      value: this.qty.get(key) ?? 1,
      class: "gui-qty-input",
      "data-key": `qty:${key}`,
      "aria-label": t("npc.qty"),
    }) as HTMLInputElement;
    input.addEventListener("input", () => {
      this.qty.set(key, clampQty(input.value, max));
      onChange();
    });
    input.addEventListener("change", () => {
      input.value = String(clampQty(input.value, max));
    });
    return input;
  }

  private buyPanel(npcId: string, items: { itemId: string; price: number }[]) {
    const loc = getLocale();
    const silver = this.store.silver;
    const level = this.store.level;
    const rows = items.map(({ itemId, price }) => {
      const d = gameData().itemById.get(itemId);
      const key = `buy:${itemId}`;
      const total = h("span", { class: "gui-total" });
      const btn = h(
        "button",
        { type: "button", class: "small", "data-key": key },
        t("npc.buyBtn"),
      ) as HTMLButtonElement;
      const update = () => {
        const qty = this.qty.get(key) ?? 1;
        const r = buyTotal(price, qty, silver);
        total.textContent = t("npc.total", { n: formatNumber(r.total, loc) });
        total.classList.toggle("bad", !r.affordable);
        btn.disabled = !r.affordable;
      };
      btn.addEventListener("click", () => this.actions.buy(npcId, itemId, this.qty.get(key) ?? 1));
      const input = this.qtyInput(key, d?.stackable ? Math.min(99, d.maxStack ?? 99) : 1, update);
      update();
      return h(
        "li",
        { class: `grade-${toGrade(d?.grade)}` },
        itemIcon(itemId),
        h("span", { class: "gui-item-name" }, d?.name[loc] ?? itemId),
        d && level < d.levelReq
          ? h("span", { class: "gui-req bad" }, t("tip.levelReq", { level: d.levelReq }))
          : null,
        h("span", { class: "gui-price" }, t("npc.price", { n: formatNumber(price, loc) })),
        input,
        total,
        btn,
      );
    });
    return h(
      "section",
      { class: "gui-shop" },
      h(
        "div",
        { class: "gui-bag-head" },
        h("h3", {}, t("npc.tabBuy")),
        h(
          "span",
          { class: "gui-silver" },
          t("hud.silver", { n: silver === null ? "–" : formatNumber(silver, loc) }),
        ),
      ),
      h("ul", { class: "gui-shop-list" }, ...rows),
    );
  }

  private sellPanel() {
    const loc = getLocale();
    const inv = this.store.inventory;
    if (!inv) return h("p", { class: "gui-muted" }, t("inv.loading"));
    const list = sellableItems(inv.items);
    // Forget ticks on items that are gone (sold, used, moved).
    for (const id of [...this.selected])
      if (!list.some(({ item }) => item.id === id)) this.selected.delete(id);
    const rows = list.map(({ item, def }) => {
      const key = `sell:${item.id}`;
      const total = h("span", { class: "gui-total" });
      const update = () =>
        (total.textContent = t("npc.total", {
          n: formatNumber(def.sellPrice * (this.qty.get(key) ?? 1), loc),
        }));
      const input = this.qtyInput(key, item.qty, update);
      update();
      const valuable = isValuableSale(item, def);
      const tick = h("input", {
        type: "checkbox",
        class: "gui-sell-pick",
        "data-key": `pick:${item.id}`,
        "aria-label": t("npc.pick", { item: def.name[loc] }),
      }) as HTMLInputElement;
      tick.checked = this.selected.has(item.id);
      tick.addEventListener("change", () => {
        if (tick.checked) this.selected.add(item.id);
        else this.selected.delete(item.id);
        this.render();
      });
      const sell = () => this.actions.sell(item.id, Math.min(item.qty, this.qty.get(key) ?? 1));
      return h(
        "li",
        { class: `grade-${toGrade(item.grade || def.grade)}` },
        tick,
        itemIcon(item.itemDefId),
        h("span", { class: "gui-item-name" }, def.name[loc] + (item.enhance > 0 ? ` +${item.enhance}` : "")),
        h("span", { class: "gui-muted" }, `×${item.qty}`),
        h("span", { class: "gui-price" }, t("npc.price", { n: formatNumber(def.sellPrice, loc) })),
        item.qty > 1 ? input : null,
        total,
        valuable
          ? confirmButton(
              { class: "small", key, label: t("npc.sellBtn"), confirmLabel: t("npc.sellConfirm") },
              sell,
            )
          : h("button", { type: "button", class: "small", "data-key": key, onclick: sell }, t("npc.sellBtn")),
      );
    });
    const sum = sellSelectionTotal(inv.items, this.selected);
    const picked = list.filter(({ item }) => this.selected.has(item.id));
    const anyValuable = picked.some(({ item, def }) => isValuableSale(item, def));
    const sellPicked = () =>
      this.actions.sellMany(picked.map(({ item }) => ({ itemId: item.id, qty: item.qty })));
    const bulkLabel = t("npc.sellSelected", { count: sum.count, n: formatNumber(sum.total, loc) });
    const bulk = anyValuable
      ? confirmButton(
          {
            class: "gui-primary",
            key: "sellSelected",
            label: bulkLabel,
            confirmLabel: t("npc.sellSelectedConfirm"),
            disabled: sum.count === 0,
          },
          sellPicked,
        )
      : h(
          "button",
          {
            type: "button",
            class: "gui-primary",
            "data-key": "sellSelected",
            disabled: sum.count === 0,
            onclick: sellPicked,
          },
          bulkLabel,
        );
    const junk = junkSelection(inv.items);
    const tools = h(
      "div",
      { class: "gui-sell-tools" },
      h(
        "button",
        {
          type: "button",
          class: "small",
          "data-key": "pickJunk",
          disabled: junk.length === 0,
          title: t("npc.pickJunkHint"),
          onclick: () => {
            for (const id of junk) this.selected.add(id);
            this.render();
          },
        },
        t("npc.pickJunk"),
      ),
      h(
        "button",
        {
          type: "button",
          class: "small",
          "data-key": "pickNone",
          disabled: this.selected.size === 0,
          onclick: () => {
            this.selected.clear();
            this.render();
          },
        },
        t("npc.pickNone"),
      ),
      bulk,
    );
    return h(
      "section",
      { class: "gui-shop" },
      h(
        "div",
        { class: "gui-bag-head" },
        h("h3", {}, t("npc.tabSell")),
        h("span", { class: "gui-silver" }, t("hud.silver", { n: formatNumber(inv.silver, loc) })),
      ),
      rows.length ? tools : null,
      rows.length
        ? h("ul", { class: "gui-shop-list" }, ...rows)
        : h("p", { class: "gui-muted" }, t("npc.nothingToSell")),
      h("p", { class: "gui-hint" }, t("npc.buybackHint", { n: BUYBACK_KEEP })),
    );
  }

  private buybackPanel() {
    const loc = getLocale();
    const inv = this.store.inventory;
    if (!inv) return h("p", { class: "gui-muted" }, t("inv.loading"));
    const rows = buybackItems(inv.items).map(({ item, def, price }) =>
      h(
        "li",
        { class: `grade-${toGrade(item.grade || def.grade)}` },
        itemIcon(item.itemDefId),
        h("span", { class: "gui-item-name" }, def.name[loc] + (item.enhance > 0 ? ` +${item.enhance}` : "")),
        h("span", { class: "gui-muted" }, `×${item.qty}`),
        h(
          "span",
          { class: `gui-price${inv.silver < price ? " bad" : ""}` },
          t("npc.price", { n: formatNumber(price, loc) }),
        ),
        h(
          "button",
          {
            type: "button",
            class: "small",
            "data-key": `buyback:${item.id}`,
            disabled: inv.silver < price,
            onclick: () => this.actions.buyback(item.id),
          },
          t("npc.buybackBtn"),
        ),
      ),
    );
    return h(
      "section",
      { class: "gui-shop" },
      h(
        "div",
        { class: "gui-bag-head" },
        h("h3", {}, t("npc.tabBuyback")),
        h("span", { class: "gui-silver" }, t("hud.silver", { n: formatNumber(inv.silver, loc) })),
      ),
      rows.length
        ? h("ul", { class: "gui-shop-list" }, ...rows)
        : h("p", { class: "gui-muted" }, t("npc.buybackEmpty")),
      h("p", { class: "gui-hint" }, t("npc.buybackHint", { n: BUYBACK_KEEP })),
    );
  }

  dispose() {
    for (const off of this.unsubs) off();
    this.el.remove();
  }
}

/**
 * Join-school screen: the six schools side by side (role, suggested stats, starter weapon and the three basic
 * skills). Only the school whose master you are talking to can be joined here; joining is two-click.
 */
export class SchoolChooser extends GameWindow {
  private offered: string | null = null;
  private focusSchool: string | null = null;

  /** Phase 6: the rank line taken with the first school (GAME_SPEC 7.1 ยศสองสาย). */
  private line: RankLine = "military";

  constructor(
    private readonly store: UiStore,
    private readonly join: (schoolId: string, line: RankLine) => void,
  ) {
    super("schools", "school.title", "gui-schools");
  }

  show(offered: string) {
    this.offered = offered;
    this.focusSchool = offered;
    if (this.isOpen) this.render();
    else this.open();
  }

  protected renderBody(): Node[] {
    const loc = getLocale();
    const tiers = gameData().schoolTiers;
    const mine = this.store.progress?.school ?? null;
    const former = new Set(this.store.progress?.formerSchools ?? []);
    const cards = gameData().schools.map((s) => {
      const weapon = gameData().itemById.get(s.starterWeapon);
      const offered = s.id === this.offered;
      return h(
        "article",
        {
          class: `gui-school-card${offered ? " offered" : ""}${this.focusSchool === s.id ? " active" : ""}`,
        },
        h("h3", {}, s.name[loc]),
        h("p", { class: "gui-school-role" }, s.role[loc]),
        h(
          "p",
          { class: "gui-muted" },
          t("school.stats", { list: s.statHint.map((k) => t(`base.${k}`)).join(" / ") }),
        ),
        h("h4", {}, t("school.starterKit")),
        h(
          "ul",
          { class: "gui-kit" },
          h("li", { class: `grade-${toGrade(weapon?.grade)}` }, weapon?.name[loc] ?? s.starterWeapon),
          ...s.basicSkills.map((id) => {
            const d = skillDef(id);
            return h("li", { title: d ? skillFacts(d, 1) : "" }, skillName(id, loc));
          }),
        ),
        former.has(s.id) ? h("p", { class: "gui-hint" }, t("school.former")) : null,
        offered && !mine
          ? confirmButton(
              {
                class: "gui-primary",
                key: `join:${s.id}`,
                label: t("school.join", { name: s.name[loc] }),
                confirmLabel: t("school.joinConfirm"),
              },
              () => {
                this.join(s.id, this.line);
                this.close();
              },
            )
          : h("p", { class: "gui-hint" }, offered ? t("npc.blockedHasSchool") : t("school.talkToMaster")),
      );
    });
    // ── phase 6: rank line, chosen once (a character already in the ranks keeps them) ──
    const p = this.store.progress;
    const ranked = !!p && (p.rankMilitary > 0 || p.rankCivil > 0);
    const linePicker = ranked
      ? null
      : h(
          "div",
          { class: "gui-seg", role: "radiogroup", "aria-label": t("school.lineLabel") },
          h("span", { class: "gui-muted" }, t("school.lineLabel")),
          ...(["military", "civil"] as const).map((l) =>
            h(
              "button",
              {
                type: "button",
                role: "radio",
                class: `small${this.line === l ? " active" : ""}`,
                "aria-checked": String(this.line === l),
                "data-key": `line:${l}`,
                title: t(`school.lineHint.${l}`),
                onclick: () => {
                  this.line = l;
                  this.render();
                },
              },
              t(`court.line.${l}`),
            ),
          ),
        );
    // ── end phase 6 ──
    return [
      h(
        "p",
        { class: "gui-hint" },
        t("school.intro", { rank: tiers.rankOnJoin, resets: tiers.freeStatResetsOnJoin }),
      ),
      linePicker ?? h("span", {}),
      h("div", { class: "gui-school-grid" }, ...cards),
    ];
  }
}

/** Option kinds the dialog can show (exported for tests). */
export type { NpcOption };
