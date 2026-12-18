import enhanceJson from "./data/enhance.json" with { type: "json" };
import itemOptionsJson from "./data/item_options.json" with { type: "json" };
import craftingJson from "./data/crafting.json" with { type: "json" };
import recipesJson from "./data/recipes.json" with { type: "json" };
import equipmentItemsJson from "./data/equipment_items.json" with { type: "json" };
import {
  CraftingFile,
  EnhanceFile,
  ItemOptionsFile,
  RecipesFile,
  type OptionDef,
} from "./schemas/equipment.ts";
import { ItemsFile, type ItemDef } from "./schemas/game.ts";
import { craftGradeChances } from "./formulas/craft.ts";
import { isEquipment, optionPool } from "./formulas/itemOptions.ts";

/** Phase 5 equipment data (GAME_SPEC 6, 11): enhance.json, item_options.json, crafting.json, recipes.json. */
export function loadEquipmentData() {
  const itemOptions = ItemOptionsFile.parse(itemOptionsJson);
  const recipes = RecipesFile.parse(recipesJson);
  return {
    enhance: EnhanceFile.parse(enhanceJson),
    itemOptions,
    optionById: new Map<string, OptionDef>(itemOptions.options.map((o) => [o.id, o])),
    crafting: CraftingFile.parse(craftingJson),
    recipes,
    recipeById: new Map(recipes.map((r) => [r.id, r])),
  };
}
export type EquipmentData = ReturnType<typeof loadEquipmentData>;

/** Equipment, materials, stones, talismans and recipe scrolls added in phase 5 (equipment_items.json). */
export function equipmentItems(): ItemDef[] {
  return ItemsFile.parse(equipmentItemsJson);
}

interface CheckInput extends EquipmentData {
  itemById: ReadonlyMap<string, ItemDef>;
  items: readonly ItemDef[];
  monsterById: ReadonlyMap<string, unknown>;
  paths: { paths: { id: string }[] };
  schools: { id: string }[];
}

/** Cross-file checks; returns error messages (empty when consistent). */
export function validateEquipment(d: CheckInput): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, msg: string) => ok || errors.push(msg);
  const item = (id: string, where: string) => need(d.itemById.has(id), `${where}: unknown item ${id}`);

  // enhance.json
  for (const s of d.enhance.stones) item(s.itemId, "enhance stones");
  item(d.enhance.protectionTalismanId, "enhance");
  item(d.enhance.fortuneTalismanId, "enhance");
  need(
    d.enhance.bonusByLevel.every((b, i) => i === 0 || b >= d.enhance.bonusByLevel[i - 1]!),
    "enhance: bonusByLevel must not decrease",
  );
  need(
    d.enhance.stones.every((s, i) => i === 0 || s.maxItemLevel > d.enhance.stones[i - 1]!.maxItemLevel),
    "enhance: stone tiers must be sorted by maxItemLevel",
  );

  // item_options.json
  for (const id of d.itemOptions.bossMonsterIds)
    need(d.monsterById.has(id), `item options: unknown boss ${id}`);
  for (const o of d.itemOptions.options)
    if (o.path)
      need(
        d.paths.paths.some((p) => p.id === o.path),
        `option ${o.id}: unknown path ${o.path}`,
      );
  need(
    new Set(d.itemOptions.options.map((o) => o.id)).size === d.itemOptions.options.length,
    "item options: duplicate ids",
  );

  // crafting.json
  const c = d.crafting;
  const total = c.grades.reduce((s, g) => s + g.chance, 0);
  need(Math.abs(total - 1) < 1e-9, `crafting: grade chances sum to ${total}, not 1`);
  need(
    c.grades.every((g, i) => i === 0 || g.lines >= c.grades[i - 1]!.lines),
    "crafting: grades must be ordered by line count",
  );
  for (const g of c.grades)
    need(g.special <= g.lines, `crafting grade ${g.id}: more special lines than lines`);
  for (const k of c.catalysts) {
    item(k.itemId, "crafting catalysts");
    const o = d.optionById.get(k.optionId);
    need(!!o && !o.special, `catalyst ${k.itemId}: unknown or special option ${k.optionId}`);
  }
  item(c.refine.stoneItemId, "crafting refine");
  item(c.refine.lockItemId, "crafting refine");
  item(c.dismantle.fragmentItemId, "crafting dismantle");
  for (const list of Object.values(c.dismantle.byGrade))
    for (const e of list ?? []) {
      item(e.itemId, "crafting dismantle");
      need(e.min <= e.max, `dismantle ${e.itemId}: min > max`);
    }
  for (const s of [...c.siegeSchools, ...Object.keys(c.bonus.school), ...Object.keys(c.schoolExpBonus)])
    need(
      d.schools.some((x) => x.id === s),
      `crafting: unknown school ${s}`,
    );

  /*
   * GAME_SPEC 6.2 "ของคราฟต์ดีกว่าของดรอปเสมอในแง่ออปชั่น": with the base grade chances, the crafted line count must
   * stochastically dominate every drop source (P(craft ≤ k) ≤ P(drop ≤ k) for every k), and every craft grade's value
   * range must sit strictly above the drop range at the same quantile. Bonuses only move crafts to higher grades.
   */
  const craftChances = craftGradeChances(c, 1);
  for (const [name, src] of Object.entries(d.itemOptions.sources)) {
    const counts = [...new Set([...src.lines.map((l) => l.count), ...c.grades.map((g) => g.lines)])];
    const dropTotal = src.lines.reduce((s, l) => s + l.weight, 0);
    for (const k of counts) {
      const pCraft = c.grades.reduce((s, g, i) => s + (g.lines <= k ? craftChances[i]! : 0), 0);
      const pDrop = src.lines.reduce((s, l) => s + (l.count <= k ? l.weight : 0), 0) / dropTotal;
      need(pCraft <= pDrop + 1e-9, `crafting vs ${name} drops: P(lines ≤ ${k}) ${pCraft} > ${pDrop}`);
    }
    for (const g of c.grades)
      need(
        g.valueRange[0] > src.valueRange[0] && g.valueRange[1] >= src.valueRange[1],
        `crafting grade ${g.id}: value range must be above ${name} drops`,
      );
  }

  // Every equipment item must have enough distinct options for the largest roll, and a special option.
  const maxLines = Math.max(
    ...c.grades.map((g) => g.lines),
    ...Object.values(d.itemOptions.sources).flatMap((s) => s.lines.map((l) => l.count)),
  );
  for (const def of d.items.filter(isEquipment)) {
    need(
      optionPool(d.itemOptions, def, false).length >= maxLines,
      `item ${def.id}: too few options for its slot`,
    );
    need(optionPool(d.itemOptions, def, true).length > 0, `item ${def.id}: no special option for its slot`);
  }

  // recipes.json
  need(new Set(d.recipes.map((r) => r.id)).size === d.recipes.length, "recipes: duplicate ids");
  for (const r of d.recipes) {
    const out = d.itemById.get(r.output);
    need(!!out, `recipe ${r.id}: unknown output ${r.output}`);
    if (out) need(isEquipment(out) || !!r.siege, `recipe ${r.id}: output is not equipment`);
    for (const m of r.materials) item(m.itemId, `recipe ${r.id}`);
    if (r.scrollItemId) item(r.scrollItemId, `recipe ${r.id}`);
    need(r.source !== "npc" || r.price !== undefined, `recipe ${r.id}: npc recipes need a price`);
    need(r.source === "npc" || !!r.scrollItemId, `recipe ${r.id}: boss/quest recipes need a scroll item`);
    need(r.level <= c.maxLevel, `recipe ${r.id}: level above the max craft level`);
  }
  return errors;
}
