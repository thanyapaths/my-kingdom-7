import { afterEach, beforeEach, describe, expect, it } from "vitest";
import th from "../../../locales/th.json";
import en from "../../../locales/en.json";
import { ClientMessages, type CraftingMsg, type NpcMsg } from "@mk7/shared";
import { setLocale } from "../src/i18n.ts";
import {
  enhancePreview,
  equipmentTipTexts,
  forgeToasts,
  optionLineText,
  recipeViews,
} from "../src/ui/game/forge.ts";
import { mountGameUiOn, type UiRoom } from "../src/ui/game/index.ts";
import {
  gameErrorKey,
  PHASE5_EQUIPMENT_ERRORS,
  type InvItem,
  type InventoryMsg,
} from "../src/ui/game/logic.ts";

const jian = (p: Partial<InvItem> = {}): InvItem => ({
  id: "11111111-1111-4111-8111-111111111111",
  itemDefId: "iron_jian",
  qty: 1,
  grade: "blue",
  enhance: 0,
  location: "bag",
  slot: 0,
  equipSlot: null,
  expiresAt: null,
  enhanceFailStack: 0,
  options: null,
  craftedBy: null,
  ...p,
});
const stack = (itemDefId: string, qty: number, slot: number): InvItem => ({
  id: `00000000-0000-4000-8000-${String(slot).padStart(12, "0")}`,
  itemDefId,
  qty,
  grade: "white",
  enhance: 0,
  location: "bag",
  slot,
  equipSlot: null,
  expiresAt: null,
});
const inv = (items: InvItem[], silver = 5000): InventoryMsg => ({
  silver,
  bagSize: 40,
  items,
  dropFilter: { convertGrades: [] },
});

beforeEach(() => setLocale("en"));
afterEach(() => {
  setLocale("th");
  localStorage.removeItem("mk7.hideEnhanceAnnounce");
});

describe("phase 5 equipment UI helpers", () => {
  it("every equipment error code has text in both languages", () => {
    for (const code of PHASE5_EQUIPMENT_ERRORS) {
      expect(gameErrorKey(code)).toBe(`gerr.${code}`);
      expect(th).toHaveProperty(`gerr.${code}`);
      expect(en).toHaveProperty(`gerr.${code}`);
    }
  });

  it("formats option lines by unit", () => {
    expect(optionLineText({ id: "str", value: 6, roll: 0.7 }, "en")).toBe("+6 Strength");
    expect(optionLineText({ id: "crit", value: 2.5, roll: 0.7 }, "en")).toBe("+2.5% Critical chance");
    expect(optionLineText({ id: "atk_pct", value: 0.052, roll: 0.8 }, "en")).toBe("+5.2% Attack %");
  });

  it("previews enhancement cost, chance and risk from the shared tables", () => {
    const it = jian({ enhance: 6, enhanceFailStack: 2 });
    const p = enhancePreview(
      it,
      inv([it, stack("enhance_stone_low", 2, 1), stack("talisman_fortune", 1, 2)]),
      {
        fortune: true,
      },
    )!;
    expect(p).toMatchObject({
      from: 6,
      stones: 3,
      haveStones: 2,
      canDrop: true,
      failStack: 2,
      fortuneHave: 1,
    });
    expect(p.chance).toBeCloseTo(0.45 + 0.06 + 0.1);
    expect(enhancePreview(jian({ enhance: 10 }), inv([]), { fortune: false })!.maxed).toBe(true);
  });

  it("lists recipes of learned professions with what is missing", () => {
    const crafting: CraftingMsg = {
      professions: [{ craftType: "weaponsmith", level: 3, exp: 0, expToNext: 100 }],
      maxProfessions: 2,
      recipes: ["iron_jian"],
    };
    const views = recipeViews(crafting, inv([stack("iron_ore", 6, 1), stack("hardwood", 1, 2)]), null);
    expect(views[0]!.recipe.id).toBe("iron_jian");
    expect(views[0]!.blocked).toBe("forge.blockedMaterials");
    expect(views.find((v) => v.recipe.id === "iron_spear")!.learn).toEqual({ kind: "buy", price: 300 });
    expect(views.find((v) => v.recipe.id === "crescent_glaive")!.learn).toEqual({
      kind: "scroll",
      have: false,
    });
    expect(views.find((v) => v.recipe.id === "battering_ram_kit")!.known).toBe(false);
    expect(views.every((v) => v.recipe.craftType === "weaponsmith")).toBe(true);
  });

  it("tooltips show enhancement, craft grade, options and the maker; announcements can be hidden", () => {
    const it = jian({
      enhance: 10,
      craftedBy: "Ou",
      options: {
        source: "craft",
        craftGrade: "masterwork",
        lines: [{ id: "path_naga", value: 0.09, roll: 0.9, special: true }],
      },
    });
    const lines = equipmentTipTexts(it, "en");
    expect(lines.map((l) => l.text)).toEqual([
      "Main stats +65% (enhancement)",
      "Masterwork",
      "+9% Naga Resonance",
      "Crafted by Ou",
    ]);
    expect(lines[0]!.cls).toBe("gui-tip-glow");
    const ann = { t: "announce" as const, m: { name: "Ou", itemDefId: "iron_jian", level: 7 } };
    expect(forgeToasts(ann, "en")).toHaveLength(1);
    localStorage.setItem("mk7.hideEnhanceAnnounce", "1");
    expect(forgeToasts(ann, "en")).toHaveLength(0);
  });
});

describe("forge window (jsdom)", () => {
  function fakeRoom() {
    const handlers = new Map<string, (payload: never) => void>();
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
    return { room, sent, emit };
  }

  it("opens from the blacksmith and sends valid enhance / craft / learn intents", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const { room, sent, emit } = fakeRoom();
    const ui = mountGameUiOn(root, room, { zoneId: "changan_outskirts" });
    const item = jian({ enhance: 2 });
    emit(
      "inventory",
      inv([item, stack("enhance_stone_low", 5, 1), stack("iron_ore", 6, 2), stack("hardwood", 2, 3)]),
    );
    emit("crafting", {
      professions: [{ craftType: "weaponsmith", level: 1, exp: 0, expToNext: 40 }],
      maxProfessions: 2,
      recipes: ["iron_jian"],
    } satisfies CraftingMsg);
    emit("npc", { npcId: "camp_blacksmith", options: [{ kind: "forge" }] } satisfies NpcMsg);
    const open = root.querySelector<HTMLButtonElement>('[data-key="forge"]')!;
    expect(open).not.toBeNull();
    open.click();
    const win = root.querySelector<HTMLElement>(".gui-forge")!;
    expect(win.hidden).toBe(false);
    expect(ui.npcOpen).toBe("camp_blacksmith");

    win.querySelector<HTMLButtonElement>(`[data-key="forge:item:${item.id}"]`)!.click();
    expect(win.textContent).toContain("+2 → +3");
    win.querySelector<HTMLButtonElement>('[data-key="forge:enhance"]')!.click();
    const enh = sent.filter(([t]) => t === "enhance");
    expect(enh).toEqual([["enhance", { itemId: item.id, protect: false, fortune: false }]]);
    expect(ClientMessages.enhance.safeParse(enh[0]![1]).success).toBe(true);

    win.querySelector<HTMLButtonElement>('[data-key="forge:tab:craft"]')!.click();
    win.querySelector<HTMLButtonElement>('[data-key="forge:craft:iron_jian"]')!.click();
    expect(sent.filter(([t]) => t === "craft")).toEqual([["craft", { recipeId: "iron_jian" }]]);
    win.querySelector<HTMLButtonElement>('[data-key="forge:learn:iron_spear"]')!.click();
    expect(sent.filter(([t]) => t === "learnRecipe")).toEqual([["learnRecipe", { recipeId: "iron_spear" }]]);
    for (const [type, payload] of sent)
      if (type in ClientMessages)
        expect(ClientMessages[type as keyof typeof ClientMessages].safeParse(payload).success, type).toBe(
          true,
        );
    ui.closeNpc();
    expect(win.hidden).toBe(true);
    ui.dispose();
    root.remove();
  });
});
