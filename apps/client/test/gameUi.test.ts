import { afterEach, describe, expect, it } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { gameData, type RateEvent } from "@mk7/shared";
import { setLocale, t } from "../src/i18n.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import {
  activeRateEvents,
  bagAction,
  bagLayout,
  daysLeftKey,
  barFraction,
  equipLayout,
  eventMultipliers,
  freeBagCells,
  gainToasts,
  gameErrorKey,
  isRare,
  lootToasts,
  overflowDaysLeft,
  overflowItems,
  remainingParts,
  secondsUntil,
  type InvItem,
  type InventoryMsg,
} from "../src/ui/game/logic.ts";

const item = (p: Partial<InvItem>): InvItem => ({
  id: p.id ?? Math.random().toString(36).slice(2),
  itemDefId: "boar_hide",
  qty: 1,
  grade: "white",
  enhance: 0,
  location: "bag",
  slot: null,
  equipSlot: null,
  expiresAt: null,
  ...p,
});
const lookup = (id: string) => gameData().itemById.get(id);

describe("game ui logic", () => {
  it("lays bag items out by slot and never hides items with bad slots", () => {
    const a = item({ id: "a", slot: 2 });
    const b = item({ id: "b", slot: 2 }); // duplicate slot
    const c = item({ id: "c", slot: 99 }); // out of range
    const d = item({ id: "d", location: "equip", equipSlot: "weapon" });
    const { cells, extra } = bagLayout([a, b, c, d], 4);
    expect(cells.map((x) => x?.id ?? null)).toEqual(["b", "c", "a", null]);
    expect(extra).toEqual([]);
    expect(freeBagCells([a, b, c, d], 4)).toBe(1);
    const full = bagLayout([a, b, c], 2);
    expect(full.extra.map((x) => x.id)).toEqual(["c"]);
    expect(freeBagCells([a, b, c], 2)).toBe(0);
  });

  it("maps equipment to the seven slots", () => {
    const eq = equipLayout([
      item({ id: "w", location: "equip", equipSlot: "weapon" }),
      item({ id: "x", location: "equip", equipSlot: "bogus" }),
      item({ id: "b", location: "bag", equipSlot: "helmet" }),
    ]);
    expect(Object.keys(eq)).toEqual([
      "weapon",
      "helmet",
      "armor",
      "boots",
      "accessory1",
      "accessory2",
      "seal",
    ]);
    expect(eq.weapon?.id).toBe("w");
    expect(eq.helmet).toBeNull();
  });

  it("computes overflow days left, rounding partial days up", () => {
    const now = Date.parse("2026-12-18T00:00:00Z");
    expect(overflowDaysLeft("2026-12-25T00:00:00Z", now)).toBe(7);
    expect(overflowDaysLeft("2026-12-18T01:00:00Z", now)).toBe(1);
    expect(overflowDaysLeft("2026-12-17T00:00:00Z", now)).toBe(0);
    expect(overflowDaysLeft(null, now)).toBeNull();
    expect(overflowDaysLeft("garbage", now)).toBeNull();
    expect([0, 1, 5].map(daysLeftKey)).toEqual(["inv.expiresToday", "inv.dayLeft", "inv.daysLeft"]);
    const list = overflowItems([
      item({ id: "late", location: "overflow", expiresAt: "2026-12-24T00:00:00Z" }),
      item({ id: "bag" }),
      item({ id: "soon", location: "overflow", expiresAt: "2026-12-19T00:00:00Z" }),
    ]);
    expect(list.map((i) => i.id)).toEqual(["soon", "late"]);
  });

  it("maps server error codes to translated text, with a fallback", () => {
    for (const code of [
      "not_in_bag",
      "level_too_low",
      "bag_full",
      "cooldown",
      "no_path",
      "bad_target",
      "cannot_respawn",
      "not_usable",
      "server_error",
      "not_equipment",
      "empty_slot",
      "not_enough",
    ]) {
      const key = gameErrorKey(code);
      expect(key).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(key);
      expect(en).toHaveProperty(key);
    }
    expect(gameErrorKey("something_new")).toBe("gerr.unknown");
  });

  it("picks the bag action from the item definition", () => {
    expect(bagAction(lookup("wooden_sword"))).toBe("equip");
    expect(bagAction(lookup("straw_sandals"))).toBe("equip");
    expect(bagAction(lookup("hp_potion_small"))).toBe("use");
    expect(bagAction(lookup("boar_hide"))).toBeNull();
    expect(bagAction(undefined)).toBeNull();
  });

  it("formats bars, countdowns and remaining time", () => {
    expect(barFraction(50, 200)).toBe(0.25);
    expect(barFraction(300, 200)).toBe(1);
    expect(barFraction(5, 0)).toBe(0);
    expect(secondsUntil(10_500, 10_000)).toBe(1);
    expect(secondsUntil(5_000, 10_000)).toBe(0);
    expect(remainingParts(2 * 86_400_000 + 3 * 3_600_000)).toEqual({ key: "time.dh", vars: { d: 2, h: 3 } });
    expect(remainingParts(3_600_000 + 5 * 60_000)).toEqual({ key: "time.hm", vars: { h: 1, m: 5 } });
    expect(remainingParts(10_000)).toEqual({ key: "time.m", vars: { m: 1 } });
  });

  it("filters rate events and lists their multipliers", () => {
    const ev = (
      id: string,
      start: string,
      end: string,
      multipliers: RateEvent["multipliers"],
    ): RateEvent => ({
      id,
      name: { th: id, en: id },
      start,
      end,
      multipliers,
      scope: { zones: "*", levelMin: 1, levelMax: 9999 },
    });
    const now = Date.parse("2026-12-18T12:00:00Z");
    const list = activeRateEvents(
      [
        ev("late", "2026-12-18T00:00:00Z", "2026-12-20T00:00:00Z", {}),
        ev("over", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", {}),
        ev("soon", "2026-12-18T00:00:00Z", "2026-12-19T00:00:00Z", {}),
        ev("future", "2026-12-19T00:00:00Z", "2026-12-21T00:00:00Z", {}),
      ],
      now,
    );
    expect(list.map((e) => e.id)).toEqual(["soon", "late"]);
    expect(eventMultipliers({ multipliers: { drop: 2, exp: 5, qi: 1 } })).toEqual([
      ["exp", 5],
      ["drop", 2],
    ]);
  });

  it("turns loot and gains into toasts, highlighting blue and above", () => {
    const toasts = lootToasts(
      {
        silver: 1234,
        items: [
          { itemDefId: "boar_hide", qty: 2, to: "bag" },
          { itemDefId: "promotion_token_copper", qty: 1, to: "overflow" },
          { itemDefId: "bronze_jian", qty: 1, to: "converted" },
        ],
      },
      lookup,
      "en",
    );
    expect(toasts.map((x) => [x.key, x.rare ?? false])).toEqual([
      ["loot.silver", false],
      ["loot.item", false],
      ["loot.toOverflow", true],
      ["loot.converted", false],
    ]);
    setLocale("en");
    expect(t(toasts[0]!.key, toasts[0]!.vars)).toBe("+1,234 silver");
    expect(t(toasts[1]!.key, toasts[1]!.vars)).toBe("Boar Hide ×2");
    expect(isRare("purple")).toBe(true);
    expect(isRare("green")).toBe(false);
    const g = gainToasts({ exp: 30, qi: 5, levelsGained: 1, level: 4 }, "en");
    expect(g.map((x) => t(x.key, x.vars))).toEqual(["+30 EXP · +5 qi", "Level up! You are now level 4"]);
  });
});

describe("mountGameUi (jsdom)", () => {
  type Handler = (payload: never) => void;
  function fakeRoom() {
    const handlers = new Map<string, Handler>();
    const sent: [string, unknown][] = [];
    const room: UiRoom = {
      onMessage(type, cb) {
        handlers.set(type, cb);
        return () => handlers.delete(type);
      },
      send(type, payload) {
        sent.push([type, payload]);
      },
    };
    const emit = (type: string, payload: unknown) => handlers.get(type)?.(payload as never);
    return { room, handlers, sent, emit };
  }
  const inv = (items: InvItem[]): InventoryMsg => ({
    silver: 500,
    bagSize: 40,
    items,
    dropFilter: { convertGrades: ["white"] },
  });

  afterEach(() => document.body.replaceChildren());

  it("puts the player box (name, money, buffs) in the top slot and the seal dock bottom right", () => {
    setLocale("en");
    const root = document.createElement("div");
    const topBar = document.createElement("div");
    document.body.append(topBar, root);
    const { room, emit } = fakeRoom();
    let system = 0;
    const ui = mountGameUiOn(root, room, { topBar, playerName: "Mulan", openSystemMenu: () => system++ });
    emit("me", {
      id: "p1",
      level: 5,
      exp: 0,
      expToNext: 40,
      qi: 0,
      hp: 1,
      maxHp: 1,
      mp: 1,
      maxMp: 1,
      stats: {},
      dead: false,
      respawnAt: 0,
    });
    expect(topBar.querySelector(".gui-level")?.textContent).toBe("Lv 5");
    expect(topBar.querySelector(".gui-frame-name")?.textContent).toBe("Mulan");
    expect(topBar.querySelector(".gui-frame .gui-bar-hp")).not.toBeNull();
    // All money in the player box; the bag button moved to the dock.
    expect(topBar.querySelector(".gui-frame .gui-wallet")).not.toBeNull();
    expect(topBar.querySelector(".gui-bag-btn")).toBeNull();
    expect(topBar.querySelector(".gui-buffs")).not.toBeNull();
    expect(root.querySelector(".gui-frame")).toBeNull();
    const dock = root.querySelector(".gui-dock")!;
    expect([...dock.querySelectorAll<HTMLElement>("[data-dock]")].map((b) => b.dataset.dock)).toEqual([
      "bag",
      "character",
      "skills",
      "meridians",
      "quests",
      "bot",
      "followers",
      "summon",
      "court",
      "mall",
      "system",
    ]);
    dock.querySelector<HTMLButtonElement>("[data-dock='system']")!.click();
    expect(system).toBe(1);
    dock.querySelector<HTMLButtonElement>("[data-dock='bag']")!.click();
    expect(root.querySelector<HTMLElement>(".gui-inv")!.hidden).toBe(false);
    ui.dispose();
    expect(topBar.childElementCount).toBe(0);
  });

  it("renders messages, sends intents and cleans up", () => {
    setLocale("en");
    const root = document.createElement("div");
    document.body.append(root);
    const { room, handlers, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    // phase 7: Item Mall / top-up messages are checked on their own (keeps this list stable across phases).
    const phase7 = [
      "expBoost",
      "mall",
      "mallFailed",
      "mallResult",
      "monthlyClaimed",
      "topupCredited",
      "wallet",
    ];
    expect(phase7.every((k) => handlers.has(k))).toBe(true);
    expect([...handlers.keys()].filter((k) => !phase7.includes(k)).sort()).toEqual([
      "bot",
      "camp",
      // phase 6: court
      "court",
      "courtEvent",
      "courtNpc",
      // phase 5: equipment
      "craftResult",
      "crafting",
      "dismantleResult",
      "enhanceAnnounce",
      "enhanceResult",
      "error",
      "exam", // phase 6
      "followerEvent",
      "followerGrowth",
      "followerNpc",
      "followers",
      "fx",
      "gain",
      "inventory",
      "loot",
      "me",
      "npc",
      "progress",
      "quests",
      "rateEvents",
      "recruitCamp",
      "refineResult",
      "shopDone", // NPC shop
      "skills",
      "summonResult",
    ]);

    emit("me", {
      id: "p1",
      level: 3,
      exp: 10,
      expToNext: 40,
      qi: 7,
      hp: 50,
      maxHp: 100,
      mp: 5,
      maxMp: 20,
      stats: {},
      dead: false,
      respawnAt: 0,
    });
    expect(root.querySelector(".gui-level")?.textContent).toBe("Lv 3");
    expect(root.querySelector(".gui-bar-hp .gui-bar-value")?.textContent).toBe("50 / 100");

    // Toggle with I: opens and asks the server for a fresh inventory.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "i" }));
    expect(sent).toContainEqual(["inventory", {}]);
    emit(
      "inventory",
      inv([
        item({ id: "11111111-1111-4111-8111-111111111111", itemDefId: "hp_potion_small", qty: 3, slot: 0 }),
        item({
          id: "22222222-2222-4222-8222-222222222222",
          itemDefId: "wooden_sword",
          location: "equip",
          equipSlot: "weapon",
        }),
        item({
          id: "o1",
          itemDefId: "<img src=x onerror=alert(1)>",
          location: "overflow",
          expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        }),
      ]),
    );
    const cells = root.querySelectorAll("button.gui-cell");
    expect(cells).toHaveLength(1);
    cells[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(sent).toContainEqual(["useItem", { itemId: "11111111-1111-4111-8111-111111111111" }]);
    (root.querySelector(".gui-equip-slot.grade-white") as HTMLButtonElement).click();
    expect(sent).toContainEqual(["unequip", { slot: "weapon" }]);

    // Right-click menu: Use / Discard on a bag item (discard asks twice), Unequip on equipment.
    const ctx = (el: Element) =>
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const menu = root.querySelector(".gui-ctx") as HTMLElement;
    ctx(cells[0]!);
    expect(menu.hidden).toBe(false);
    expect([...menu.querySelectorAll("button")].map((b) => b.dataset.key)).toEqual([
      "ctx:use",
      "ctx:discard",
    ]);
    const before = sent.length;
    (menu.querySelector("[data-key='ctx:use']") as HTMLButtonElement).click();
    expect(sent.slice(before)).toEqual([["useItem", { itemId: "11111111-1111-4111-8111-111111111111" }]]);
    expect(menu.hidden).toBe(true);
    ctx(cells[0]!);
    const discard = menu.querySelector("[data-key='ctx:discard']") as HTMLButtonElement;
    discard.click();
    expect(sent.some(([k]) => k === "discardItem")).toBe(false);
    expect(discard.textContent).toBe("Discard for sure?");
    discard.click();
    expect(sent).toContainEqual(["discardItem", { itemId: "11111111-1111-4111-8111-111111111111" }]);
    ctx(root.querySelector(".gui-equip-slot.grade-white")!);
    expect([...menu.querySelectorAll("button")].map((b) => b.dataset.key)).toEqual(["ctx:unequip"]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.hidden).toBe(true);
    expect((root.querySelector(".gui-inv") as HTMLElement).hidden).toBe(false);
    // Unknown item ids are shown as text, never parsed as markup.
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".gui-overflow-item")?.textContent).toContain("<img");
    expect(root.querySelector(".gui-days")?.textContent).toBe("3 days left");
    (root.querySelector("[data-key=claim]") as HTMLButtonElement).click();
    expect(sent).toContainEqual(["claimOverflow", {}]);
    const green = root.querySelector("[data-key='filter:green']") as HTMLInputElement;
    green.checked = true;
    green.dispatchEvent(new Event("change"));
    expect(sent).toContainEqual(["setDropFilter", { convertGrades: ["white", "green"] }]);

    emit("error", { code: "level_too_low" });
    expect(root.querySelector(".gui-toast-error")?.textContent).toBe("Your level is too low");

    // Death overlay with countdown.
    emit("me", {
      id: "p1",
      level: 3,
      exp: 0,
      expToNext: 40,
      qi: 0,
      hp: 0,
      maxHp: 100,
      mp: 0,
      maxMp: 20,
      stats: {},
      dead: true,
      respawnAt: Date.now() + 5000,
    });
    const respawn = root.querySelector(".gui-respawn") as HTMLButtonElement;
    expect((root.querySelector(".gui-death") as HTMLElement).hidden).toBe(false);
    expect(respawn.disabled).toBe(true);
    emit("me", {
      id: "p1",
      level: 3,
      exp: 0,
      expToNext: 40,
      qi: 0,
      hp: 0,
      maxHp: 100,
      mp: 0,
      maxMp: 20,
      stats: {},
      dead: true,
      respawnAt: Date.now() - 1,
    });
    expect(respawn.disabled).toBe(false);
    respawn.click();
    expect(sent).toContainEqual(["respawn", {}]);

    // Escape closes the inventory and does not reach the session's "leave" handler.
    let leaked = false;
    const leave = () => (leaked = true);
    window.addEventListener("keydown", leave);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    window.removeEventListener("keydown", leave);
    expect(leaked).toBe(false);
    expect((root.querySelector(".gui-inv") as HTMLElement).hidden).toBe(true);

    ui.dispose();
    expect(handlers.size).toBe(0);
    expect(root.children).toHaveLength(0);
    setLocale("th");
  });
  it("shows a running EXP boost on the HUD with a toast only when it is used", () => {
    setLocale("en");
    const root = document.createElement("div");
    document.body.append(root);
    const { room, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room);
    const badge = root.querySelector(".gui-boost") as HTMLElement;
    expect(badge.hidden).toBe(true);
    const toasts = () => root.querySelectorAll(".gui-toast").length;
    const before = toasts();

    // Resumed on login: badge, no toast.
    emit("expBoost", { until: Date.now() + 14 * 60_000 + 30_000, multiplier: 10, resumed: true });
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toContain("Kill EXP ×10");
    expect(badge.querySelector(".gui-boost-left")?.textContent).toBe("15m left");
    expect(toasts()).toBe(before);

    // Used from the bag: badge updates and a toast appears.
    emit("expBoost", { until: Date.now() + 60 * 60_000, multiplier: 2 });
    expect(badge.textContent).toContain("Kill EXP ×2");
    expect(toasts()).toBe(before + 1);

    // An expired boost hides the badge.
    emit("expBoost", { until: Date.now() - 1, multiplier: 2, resumed: true });
    expect(badge.hidden).toBe(true);
    ui.dispose();
    setLocale("th");
  });

  it("describes Insight Pills in the item tooltip data", () => {
    for (const [id, x, m] of [
      ["exp_boost_x2", 2, 60],
      ["exp_boost_x5", 5, 30],
      ["exp_boost_x10", 10, 15],
    ] as const)
      expect(lookup(id)?.use?.expBoost).toEqual({ multiplier: x, minutes: m });
    setLocale("en");
    expect(t("tip.expBoost", { x: 10, m: 15 })).toContain("×10 for 15 min");
    setLocale("th");
  });
});
