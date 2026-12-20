import { EQUIP_SLOTS, gameData, type EquipSlot, type ItemDef } from "@mk7/shared";
import { getLocale, t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { makeDraggable } from "./drag.ts";
import { itemIcon } from "./itemIcons.ts";
import { equipmentTipTexts } from "./forge.ts"; // phase 5: equipment
import { isValuableSale } from "./progression.ts"; // NPC shop
import {
  bagAction,
  bagLayout,
  daysLeftKey,
  equipLayout,
  formatNumber,
  freeBagCells,
  itemName,
  itemStatLines,
  overflowDaysLeft,
  overflowItems,
  toGrade,
  type InvItem,
  type InventoryMsg,
} from "./logic.ts";

export interface InventoryActions {
  request(): void;
  equip(itemId: string): void;
  unequip(slot: EquipSlot): void;
  use(itemId: string): void;
  /** Throw away a whole bag stack (asked from the right-click menu, confirmed with a second click). */
  discard(itemId: string): void;
  /** NPC shop: true while talking to a merchant, when the right-click menu offers "Sell". */
  canSell?(): boolean;
  /** Sell a whole bag stack to the merchant being talked to. */
  sell?(itemId: string, qty: number): void;
  claimOverflow(): void;
  setDropFilter(grades: ("white" | "green")[]): void;
  /** Local feedback without a server round-trip (e.g. claim with a full bag). */
  error(code: string): void;
}

const def = (id: string): ItemDef | undefined => gameData().itemById.get(id);

/** Bag, equipment, overflow box and drop filter (GAME_SPEC 3.8). Toggled with I or the HUD button. */
export class InventoryWindow {
  readonly el: HTMLElement;
  private readonly body = h("div", { class: "gui-inv-body" });
  private readonly title = h("h2", { id: "gui-inv-title" });
  private readonly closeBtn: HTMLButtonElement;
  private readonly tip = h("div", { class: "gui-tip", role: "tooltip", id: "gui-item-tip", hidden: true });
  private inv: InventoryMsg | null = null;
  private level = 1;
  /** Item def id of the horse being ridden (its menu entry reads "get off"). */
  private ridingDefId: string | null = null;
  private restoreFocus: HTMLElement | null = null;
  private readonly drag: { place(): void };
  /** Right-click menu for an item (equip / use / unequip / discard). */
  private readonly menu = h("ul", { class: "gui-ctx", role: "menu", hidden: true });
  private readonly onOutside = (e: Event) => {
    if (!this.menu.hidden && !this.menu.contains(e.target as Node)) this.closeMenu();
  };

  constructor(private readonly actions: InventoryActions) {
    this.closeBtn = h("button", { type: "button", class: "gui-close", onclick: () => this.close() }, "×");
    this.el = h(
      "section",
      { class: "gui-window gui-inv", role: "dialog", "aria-labelledby": "gui-inv-title", hidden: true },
      h("header", { class: "gui-window-head" }, this.title, this.closeBtn),
      this.body,
      this.menu,
    );
    this.drag = makeDraggable(this.el, this.el.querySelector("header")!, "inv");
    this.render();
  }

  get isOpen() {
    return !this.el.hidden;
  }

  open() {
    if (this.isOpen) return;
    this.restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.hidden = false;
    this.drag.place();
    this.actions.request();
    this.render();
    this.closeBtn.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.el.hidden = true;
    this.hideTip();
    this.closeMenu();
    const back = this.restoreFocus;
    this.restoreFocus = null;
    if (back?.isConnected) back.focus();
    else if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  setInventory(inv: InventoryMsg) {
    this.inv = inv;
    this.render();
  }

  setRiding(defId: string | null) {
    this.ridingDefId = defId;
  }

  setLevel(level: number) {
    if (level === this.level) return;
    this.level = level;
    this.render();
  }

  /** The tooltip lives outside the window so it can overflow it; mount it next to the window. */
  get tooltip() {
    return this.tip;
  }

  render() {
    this.title.textContent = t("inv.title");
    this.closeBtn.setAttribute("aria-label", t("inv.close"));
    this.closeBtn.title = t("inv.close");
    if (!this.isOpen) return;
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
    this.hideTip();
    this.closeMenu();
    const inv = this.inv;
    if (!inv) {
      this.body.replaceChildren(h("p", { class: "gui-muted" }, t("inv.loading")));
      return;
    }
    const loc = getLocale();
    this.body.replaceChildren(
      h(
        "div",
        { class: "gui-inv-main" },
        this.renderEquipment(inv),
        h(
          "div",
          { class: "gui-bag" },
          h(
            "div",
            { class: "gui-bag-head" },
            h("h3", {}, t("inv.bag")),
            h(
              "span",
              { class: "gui-muted" },
              t("inv.bagCount", {
                used: inv.bagSize - freeBagCells(inv.items, inv.bagSize),
                max: inv.bagSize,
              }),
            ),
            h("span", { class: "gui-silver" }, t("hud.silver", { n: formatNumber(inv.silver, loc) })),
          ),
          this.renderBag(inv),
          h("p", { class: "gui-hint" }, t("inv.hint")),
        ),
      ),
      h("div", { class: "gui-inv-foot" }, this.renderOverflow(inv), this.renderFilter(inv)),
    );
    if (focusKey) this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
  }

  private renderEquipment(inv: InventoryMsg) {
    const eq = equipLayout(inv.items);
    return h(
      "div",
      { class: "gui-equip" },
      h("h3", {}, t("inv.equipment")),
      h(
        "ul",
        {},
        ...EQUIP_SLOTS.map((slot) => {
          const it = eq[slot];
          const label = t(`slot.${slot}`);
          const btn = it
            ? this.itemButton(it, "equip", `eq:${slot}`, () => this.actions.unequip(slot), label)
            : h(
                "button",
                { type: "button", class: "gui-equip-slot empty", disabled: true, "data-key": `eq:${slot}` },
                h("span", { class: "gui-slot-label" }, label),
                h("span", { class: "gui-item-name" }, t("inv.emptySlot")),
              );
          return h("li", {}, btn);
        }),
      ),
    );
  }

  private renderBag(inv: InventoryMsg) {
    const { cells, extra } = bagLayout(inv.items, inv.bagSize);
    const grid = h("div", { class: "gui-bag-grid", role: "list", "aria-label": t("inv.bag") });
    cells.forEach((it, i) => {
      const cell = it
        ? this.itemButton(it, "bag", `bag:${it.id}`, () => this.bagActivate(it))
        : h("span", { class: "gui-cell empty", "aria-hidden": "true" });
      grid.append(h("div", { role: "listitem", class: "gui-cell-wrap", "data-slot": i }, cell));
    });
    for (const it of extra)
      grid.append(
        h(
          "div",
          { role: "listitem", class: "gui-cell-wrap" },
          this.itemButton(it, "bag", `bag:${it.id}`, () => this.bagActivate(it)),
        ),
      );
    return grid;
  }

  private bagActivate(it: InvItem) {
    const action = bagAction(def(it.itemDefId));
    if (action === "equip") this.actions.equip(it.id);
    else if (action === "use") this.actions.use(it.id);
    else this.actions.error("not_usable");
  }

  private renderOverflow(inv: InventoryMsg) {
    const items = overflowItems(inv.items);
    const now = Date.now();
    const free = freeBagCells(inv.items, inv.bagSize);
    const claim = h(
      "button",
      {
        type: "button",
        class: "small",
        disabled: items.length === 0,
        "data-key": "claim",
        onclick: () => (free === 0 ? this.actions.error("bag_full") : this.actions.claimOverflow()),
      },
      t("inv.claim"),
    );
    const list = items.length
      ? h(
          "ul",
          { class: "gui-overflow-list" },
          ...items.map((it) => {
            const days = overflowDaysLeft(it.expiresAt, now);
            return h(
              "li",
              {},
              this.itemButton(it, "overflow", `of:${it.id}`, null),
              h(
                "span",
                { class: days !== null && days <= 1 ? "gui-days soon" : "gui-days" },
                days === null ? "" : t(daysLeftKey(days), { days }),
              ),
            );
          }),
        )
      : h("p", { class: "gui-muted" }, t("inv.overflowEmpty"));
    return h(
      "section",
      { class: "gui-overflow" },
      h("div", { class: "gui-bag-head" }, h("h3", {}, t("inv.overflow", { n: items.length })), claim),
      h("p", { class: "gui-hint" }, t("inv.overflowHint")),
      list,
    );
  }

  private renderFilter(inv: InventoryMsg) {
    const current = new Set(inv.dropFilter.convertGrades);
    const boxes = (["white", "green"] as const).map((g) => {
      const input = h("input", { type: "checkbox", checked: current.has(g), "data-key": `filter:${g}` });
      input.addEventListener("change", () => {
        const next = (["white", "green"] as const).filter((x) => (x === g ? input.checked : current.has(x)));
        this.actions.setDropFilter(next);
      });
      return h(
        "label",
        { class: `check grade-${g}` },
        input,
        h("span", {}, t("inv.filterGrade", { grade: t(`grade.${g}`) })),
      );
    });
    return h(
      "fieldset",
      { class: "gui-filter" },
      h("legend", {}, t("inv.filter")),
      ...boxes,
      h("p", { class: "gui-hint" }, t("inv.filterHint")),
    );
  }

  private itemButton(
    it: InvItem,
    where: "bag" | "equip" | "overflow",
    key: string,
    activate: (() => void) | null,
    slotLabel?: string,
  ) {
    const d = def(it.itemDefId);
    const loc = getLocale();
    const grade = toGrade(it.grade || d?.grade);
    const name = itemName(d, it.itemDefId, loc);
    const cls =
      where === "equip" ? "gui-equip-slot" : where === "overflow" ? "gui-overflow-item" : "gui-cell";
    const btn = h(
      "button",
      {
        type: "button",
        class: `${cls} grade-${grade}`,
        "data-key": key,
        "aria-describedby": "gui-item-tip",
        "aria-label": `${slotLabel ? `${slotLabel}: ` : ""}${name}${it.qty > 1 ? ` ×${it.qty}` : ""}`,
      },
      slotLabel ? h("span", { class: "gui-slot-label" }, slotLabel) : null,
      itemIcon(it.itemDefId, "gui-cell-icon", grade),
      h("span", { class: "gui-item-name" }, name),
      it.enhance > 0 ? h("span", { class: "gui-enh" }, `+${it.enhance}`) : null,
      it.qty > 1 ? h("span", { class: "gui-qty" }, `×${formatNumber(it.qty, loc)}`) : null,
    );
    const show = () => this.showTip(btn, it, where);
    btn.addEventListener("mouseenter", show);
    btn.addEventListener("focus", show);
    btn.addEventListener("mouseleave", () => this.hideTip());
    btn.addEventListener("blur", () => this.hideTip());
    btn.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      this.openMenu(it, where, ev.clientX, ev.clientY);
    });
    if (activate) {
      // Bag: double-click or Enter (a single stray click must not drink a potion). Equipment: one click.
      if (where === "equip") btn.addEventListener("click", activate);
      else {
        btn.addEventListener("dblclick", activate);
        btn.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            activate();
          }
        });
      }
    }
    return btn;
  }

  /** Entries of the right-click menu for an item where it is. */
  private menuEntries(it: InvItem, where: "bag" | "equip" | "overflow") {
    const d = def(it.itemDefId);
    const out: { key: string; label: string; run: () => void; danger?: boolean; confirm?: string }[] = [];
    if (where === "equip") {
      const slot = it.equipSlot as EquipSlot | null;
      if (slot) out.push({ key: "unequip", label: t("ctx.unequip"), run: () => this.actions.unequip(slot) });
    } else if (where === "bag") {
      const action = bagAction(d);
      if (action === "equip")
        out.push({ key: "equip", label: t("ctx.equip"), run: () => this.actions.equip(it.id) });
      if (action === "use")
        out.push({
          key: "use",
          label: d?.mount ? t(this.ridingDefId === d.id ? "ctx.dismount" : "ctx.ride") : t("ctx.use"),
          run: () => this.actions.use(it.id),
        });
      // NPC shop open: sell the whole stack (valuable gear asks once more).
      if (d && d.sellPrice > 0 && this.actions.canSell?.() && this.actions.sell) {
        const sell = this.actions.sell;
        out.push({
          key: "sell",
          label: t("ctx.sell", { n: formatNumber(d.sellPrice * it.qty, getLocale()) }),
          run: () => sell(it.id, it.qty),
          confirm: isValuableSale(it, d) ? t("npc.sellConfirm") : undefined,
        });
      }
      out.push({
        key: "discard",
        label: t("ctx.discard"),
        run: () => this.actions.discard(it.id),
        danger: true,
        confirm: t("ctx.discardConfirm"),
      });
    }
    return out;
  }

  private openMenu(it: InvItem, where: "bag" | "equip" | "overflow", x: number, y: number) {
    this.hideTip();
    const entries = this.menuEntries(it, where);
    if (!entries.length) return this.closeMenu();
    const d = def(it.itemDefId);
    const name = itemName(d, it.itemDefId, getLocale()) + (it.qty > 1 ? ` ×${it.qty}` : "");
    this.menu.replaceChildren(
      h("li", { class: "gui-ctx-title", role: "presentation" }, name),
      ...entries.map((e) => {
        const btn = h(
          "button",
          { type: "button", role: "menuitem", class: e.danger ? "danger" : "", "data-key": `ctx:${e.key}` },
          e.label,
        ) as HTMLButtonElement;
        btn.addEventListener("click", () => {
          // Discarding (and selling valuable gear) asks once more on the same button.
          if (e.confirm && btn.dataset.confirm !== "1") {
            btn.dataset.confirm = "1";
            btn.textContent = e.confirm;
            return;
          }
          this.closeMenu();
          e.run();
        });
        return h("li", { role: "presentation" }, btn);
      }),
    );
    this.menu.hidden = false;
    // Keep the menu on screen.
    const r = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    this.menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
    document.addEventListener("pointerdown", this.onOutside, true);
    this.menu.querySelector("button")?.focus();
  }

  /** Closes the right-click menu; true when one was open (Esc closes it before any window). */
  closeMenu(): boolean {
    if (this.menu.hidden) return false;
    this.menu.hidden = true;
    this.menu.replaceChildren();
    document.removeEventListener("pointerdown", this.onOutside, true);
    return true;
  }

  private showTip(anchor: HTMLElement, it: InvItem, where: "bag" | "equip" | "overflow") {
    const d = def(it.itemDefId);
    const loc = getLocale();
    const grade = toGrade(it.grade || d?.grade);
    const lines: Node[] = [
      h(
        "strong",
        { class: `gui-tip-name grade-${grade}` },
        itemName(d, it.itemDefId, loc) + (it.enhance > 0 ? ` +${it.enhance}` : ""),
      ),
      h(
        "span",
        { class: "gui-muted" },
        `${t(`grade.${grade}`)} · ${d ? t(`itype.${d.type}`) : "?"}${it.qty > 1 ? ` · ×${it.qty}` : ""}`,
      ),
    ];
    if (d) {
      const tooLow = this.level < d.levelReq;
      lines.push(
        h("span", { class: tooLow ? "gui-req bad" : "gui-req" }, t("tip.levelReq", { level: d.levelReq })),
      );
      for (const [k, v] of itemStatLines(d))
        lines.push(h("span", {}, t("tip.stat", { stat: t(`stat.${k}`), v })));
      if (d.use?.healHpPercent)
        lines.push(h("span", {}, t("tip.healHp", { pct: Math.round(d.use.healHpPercent * 100) })));
      if (d.use?.healMpPercent)
        lines.push(h("span", {}, t("tip.healMp", { pct: Math.round(d.use.healMpPercent * 100) })));
      if (d.use?.expBoost)
        lines.push(
          h("span", {}, t("tip.expBoost", { x: d.use.expBoost.multiplier, m: d.use.expBoost.minutes })),
        );
      if (d.use)
        lines.push(h("span", { class: "gui-muted" }, t("tip.cooldown", { s: d.use.cooldownMs / 1000 })));
      if (d.mount) {
        lines.push(h("span", {}, t("tip.mountSpeed", { pct: Math.round(d.mount.speedPercent * 100) })));
        lines.push(h("span", { class: "gui-muted" }, t("tip.mountRules")));
      }
    }
    // phase 5: equipment — enhancement bonus, craft grade, option lines, maker, fail stack.
    for (const line of equipmentTipTexts(it, loc)) lines.push(h("span", { class: line.cls }, line.text));
    if (where === "overflow") {
      const days = overflowDaysLeft(it.expiresAt, Date.now());
      if (days !== null) lines.push(h("span", { class: "gui-muted" }, t(daysLeftKey(days), { days })));
    }
    const action =
      where === "equip"
        ? "tip.unequip"
        : where === "bag"
          ? d?.mount
            ? "tip.ride"
            : actionHint(bagAction(d))
          : null;
    if (action) lines.push(h("em", { class: "gui-tip-hint" }, t(action)));
    if (where !== "overflow") lines.push(h("em", { class: "gui-tip-hint" }, t("tip.context")));
    this.tip.replaceChildren(...lines);
    this.tip.hidden = false;
    // Place beside the anchor, kept on screen.
    const r = anchor.getBoundingClientRect();
    const tw = this.tip.offsetWidth;
    const th = this.tip.offsetHeight;
    let left = r.left - tw - 8;
    if (left < 4) left = Math.min(window.innerWidth - tw - 4, r.right + 8);
    const top = Math.max(4, Math.min(window.innerHeight - th - 4, r.top));
    this.tip.style.left = `${left}px`;
    this.tip.style.top = `${top}px`;
  }

  private hideTip() {
    this.tip.hidden = true;
  }
}

function actionHint(a: "equip" | "use" | null) {
  return a === "equip" ? "tip.equip" : a === "use" ? "tip.use" : null;
}
