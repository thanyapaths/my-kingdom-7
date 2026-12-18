import { SCRIPTURE_PREFIX, type DropTablesFile } from "../schemas/game.ts";
import { applyDropChance } from "./rates.ts";
import { randInt, type Rng } from "./rng.ts";

export interface DropRoll {
  silver: number;
  items: { itemId: string; qty: number }[];
}

/**
 * Roll one monster's drop table for one eligible player (GAME_SPEC 3.8, personal loot).
 * dropMultiplier is the resolved `drop` rate (rates.json × events × buffs); chances are capped at 100%.
 */
export function rollDrops(
  tables: DropTablesFile,
  tableId: string,
  dropMultiplier: number,
  silverMultiplier: number,
  rng: Rng,
): DropRoll {
  const t = tables.tables[tableId];
  if (!t) throw new Error(`unknown drop table ${tableId}`);
  const out: DropRoll = { silver: 0, items: [] };
  if (t.silver && rng() < applyDropChance(t.silver.chance, dropMultiplier)) {
    out.silver = Math.round(randInt(rng, t.silver.min, t.silver.max) * silverMultiplier);
  }
  for (const e of t.items) {
    if (rng() >= applyDropChance(e.chance, dropMultiplier)) continue;
    let itemId = e.itemId;
    if (!itemId && e.pool) {
      const pool = tables.scripturePools[e.pool]!;
      itemId = SCRIPTURE_PREFIX + pool[Math.floor(rng() * pool.length)];
    }
    if (itemId) out.items.push({ itemId, qty: randInt(rng, e.min, e.max) });
  }
  return out;
}

/** Players who may receive loot: anyone who dealt at least `share` of the monster's max HP (anti kill-steal). */
export function lootEligible(damageBy: ReadonlyMap<string, number>, maxHp: number, share: number): string[] {
  return [...damageBy.entries()].filter(([, dmg]) => dmg >= maxHp * share).map(([id]) => id);
}
