import type { Room } from "@colyseus/sdk";
import { gameData, type RateEvent } from "@mk7/shared";
import { getLocale } from "../../i18n.ts";
import { h } from "../dom.ts";
import { DeathOverlay } from "./death.ts";
import { Hud } from "./hud.ts";
import { InventoryWindow } from "./inventory.ts";
import {
  gainToasts,
  gameErrorKey,
  lootToasts,
  type ErrorMsg,
  type GainMsg,
  type InventoryMsg,
  type LootMsg,
  type MeMsg,
} from "./logic.ts";
import { Toasts } from "./toasts.ts";

/** The part of a Colyseus room the UI needs (lets tests and harnesses pass a fake). */
export interface UiRoom {
  onMessage(type: string, cb: (payload: never) => void): () => void;
  send(type: string, payload?: unknown): void;
}

/**
 * In-game HTML UI: HUD (bars, level, qi, silver, rate events), inventory window, toasts and the death
 * overlay. Mounts into the HUD container; only its own panels take pointer events so the canvas behind
 * stays clickable. The world renderer owns "fx" and "kicked".
 */
export function mountGameUi(root: HTMLElement, room: Room): { dispose(): void } {
  return mountGameUiOn(root, room as unknown as UiRoom);
}

export function mountGameUiOn(root: HTMLElement, room: UiRoom): { dispose(): void } {
  const toasts = new Toasts();
  const inventory = new InventoryWindow({
    request: () => room.send("inventory", {}),
    equip: (itemId) => room.send("equip", { itemId }),
    unequip: (slot) => room.send("unequip", { slot }),
    use: (itemId) => room.send("useItem", { itemId }),
    claimOverflow: () => room.send("claimOverflow", {}),
    setDropFilter: (convertGrades) => room.send("setDropFilter", { convertGrades }),
    error: (code) => toasts.error(gameErrorKey(code)),
  });
  const hud = new Hud(() => inventory.toggle());
  const death = new DeathOverlay(() => room.send("respawn", {}));
  const gui = h(
    "div",
    { class: "gui" },
    hud.events,
    hud.frame,
    toasts.el,
    inventory.el,
    inventory.tooltip,
    death.el,
  );
  root.append(gui);

  const unsubs = [
    room.onMessage("me", (m: MeMsg) => {
      hud.setMe(m);
      inventory.setLevel(m.level);
      death.set(m.dead, m.respawnAt);
    }),
    room.onMessage("inventory", (m: InventoryMsg) => {
      hud.setSilver(m.silver);
      inventory.setInventory(m);
    }),
    room.onMessage("loot", (m: LootMsg) => {
      for (const spec of lootToasts(m, (id) => gameData().itemById.get(id), getLocale())) toasts.push(spec);
    }),
    room.onMessage("gain", (m: GainMsg) => {
      for (const spec of gainToasts(m, getLocale())) toasts.push(spec);
    }),
    room.onMessage("error", (m: ErrorMsg) => toasts.error(gameErrorKey(String(m?.code ?? "")))),
    room.onMessage("rateEvents", (m: RateEvent[]) => hud.setEvents(Array.isArray(m) ? m : [])),
  ];

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      // Still let Escape close the window from its own checkboxes.
      if (!(e.key === "Escape" && inventory.isOpen && inventory.el.contains(target))) return;
    }
    if (e.key === "i" || e.key === "I") {
      inventory.toggle();
      e.preventDefault();
    } else if (e.key === "Escape" && inventory.isOpen) {
      // Close the window instead of leaving the game (session.ts maps Esc to "leave").
      inventory.close();
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  window.addEventListener("keydown", onKey, true);
  const ticker = setInterval(() => hud.tick(Date.now()), 30_000);

  return {
    dispose() {
      window.removeEventListener("keydown", onKey, true);
      clearInterval(ticker);
      for (const off of unsubs) off();
      toasts.dispose();
      death.dispose();
      gui.remove();
    },
  };
}
