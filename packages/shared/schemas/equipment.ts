import { z } from "zod";
import { LocalizedText } from "./data.ts";
import { Grade } from "./game.ts";

/**
 * Phase 5: equipment (GAME_SPEC 6). Schemas for enhance.json, item_options.json, crafting.json and recipes.json,
 * plus the shape of the per-item random options stored in ItemInstance.options.
 */

const Chance = z.number().min(0).max(1);
const Fraction = z.number().min(0).max(1);
const Range = z.tuple([Fraction, Fraction]).refine(([a, b]) => a <= b, "range min must be ≤ max");

// ───────────────────────────── 6.1 enhancement ─────────────────────────────

export const EnhanceStep = z.object({
  /** Base success chance of this step (before the enhanceSuccess rate, fail stacks and talismans). */
  chance: Chance,
  /** Levels lost on failure (0 = unchanged, 1 = drop one level). Items never break. */
  failDrop: z.number().int().min(0).max(1),
  /** Enhancement stones used per attempt. */
  stones: z.number().int().min(1),
  /** Silver per attempt before the item-level surcharge. */
  silver: z.number().int().min(0),
});
export type EnhanceStep = z.infer<typeof EnhanceStep>;

export const EnhanceFile = z.object({
  /** steps[n] = attempt from +n to +n+1. */
  steps: z.array(EnhanceStep).length(10),
  /** Cumulative main-stat bonus at +0 … +10 (index = level). */
  bonusByLevel: z.array(z.number().min(0)).length(11),
  /** Each failed attempt adds this to the next attempt's chance; reset on success (stored per item). */
  failStackBonus: z.number().min(0).max(1),
  /** Extra silver per point of the item's level requirement, per attempt. */
  silverPerItemLevel: z.number().min(0),
  /** Stone tiers by item level: the first entry whose maxItemLevel ≥ the item's levelReq is used. */
  stones: z.array(z.object({ itemId: z.string(), maxItemLevel: z.number().int().positive() })).min(1),
  /** ยันต์คุ้มกัน: a failure does not lose a level. */
  protectionTalismanId: z.string(),
  /** ยันต์มงคล: adds `fortuneBonus` to the chance. */
  fortuneTalismanId: z.string(),
  fortuneBonus: z.number().min(0).max(1),
  /** A success that reaches this level or higher is announced (GAME_SPEC 6.1). */
  announceFromLevel: z.number().int().min(1).max(10),
  /** Level at which the weapon glows. */
  glowLevel: z.number().int().min(1).max(10),
});
export type EnhanceFile = z.infer<typeof EnhanceFile>;

// ───────────────────────────── 6.2 item options ─────────────────────────────

/**
 * Stats an option line can raise. Flat primary/secondary stats, percent bonuses and qiGain feed the combat stats
 * today; lifesteal, cooldownReduction, vsCavalry and pathDamage are stored and shown but their combat effect is a
 * TODO (no lifesteal / cooldown-reduction / troop-type / path-damage hooks exist in the simulation yet).
 */
export const OPTION_STATS = [
  "str",
  "agi",
  "int",
  "vit",
  "spi",
  "hp",
  "mp",
  "atk",
  "matk",
  "def",
  "mdef",
  "crit",
  "atkPercent",
  "defPercent",
  "hpPercent",
  "qiGain",
  "lifesteal",
  "cooldownReduction",
  "vsCavalry",
  "pathDamage",
] as const;
export const OptionStat = z.enum(OPTION_STATS);
export type OptionStat = z.infer<typeof OptionStat>;

/** Which equipment an option may appear on (item slot, accessories share "accessory"). */
export const OptionSlot = z.enum(["weapon", "helmet", "armor", "boots", "accessory", "seal"]);
export type OptionSlot = z.infer<typeof OptionSlot>;

export const OptionDef = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  stat: OptionStat,
  /** Value at a 100% roll on a level-1 item. */
  max: z.number().positive(),
  /** flat = plain number; points = percentage points (crit 3 = +3%); fraction = 0.05 shown as +5%. */
  unit: z.enum(["flat", "points", "fraction"]),
  weight: z.number().positive(),
  /** Special options (ออปชั่นพิเศษ): masterwork crafts and rare boss drops only. */
  special: z.boolean().default(false),
  /** Eight-paths affinity of a special option (GAME_SPEC 4.5), shown on the tooltip. */
  path: z.string().optional(),
  slots: z.array(OptionSlot).min(1),
});
export type OptionDef = z.infer<typeof OptionDef>;

export const DropOptionSource = z.object({
  /** Number of option lines, chosen by weight (ordered by count when rolled). */
  lines: z.array(z.object({ count: z.number().int().min(0).max(6), weight: z.number().positive() })).min(1),
  /** Fraction of the option's max that a line rolls in. */
  valueRange: Range,
  /** Chance that the last line is a special option (boss drops: low). */
  specialChance: Chance,
});
export type DropOptionSource = z.infer<typeof DropOptionSource>;

export const ItemOptionsFile = z.object({
  /** Option max grows with the item's level requirement: max × (1 + perItemLevel × (levelReq − 1)). */
  scalePerItemLevel: z.number().min(0),
  /** Monsters whose equipment drops roll with the boss source (the rest use the monster source). */
  bossMonsterIds: z.array(z.string()),
  sources: z.object({ monster: DropOptionSource, boss: DropOptionSource }),
  options: z.array(OptionDef).min(1),
});
export type ItemOptionsFile = z.infer<typeof ItemOptionsFile>;

export const OPTION_SOURCES = ["monster", "boss", "craft"] as const;
export const OptionSource = z.enum(OPTION_SOURCES);
export type OptionSource = z.infer<typeof OptionSource>;

export const CRAFT_GRADES = ["common", "fine", "superior", "masterwork"] as const;
export const CraftGrade = z.enum(CRAFT_GRADES);
export type CraftGrade = z.infer<typeof CraftGrade>;

/** One rolled option line stored on an item. `roll` is the fraction of the item's max (kept for refining). */
export const OptionLine = z.object({
  id: z.string(),
  value: z.number(),
  roll: Fraction,
  special: z.boolean().optional(),
});
export type OptionLine = z.infer<typeof OptionLine>;

/** ItemInstance.options for equipment. Items bought from shops or given by quests have none (null). */
export const ItemOptionsData = z.object({
  source: OptionSource,
  craftGrade: CraftGrade.optional(),
  lines: z.array(OptionLine).max(6),
});
export type ItemOptionsData = z.infer<typeof ItemOptionsData>;

// ───────────────────────────── 6.3 crafting ─────────────────────────────

export const CRAFT_TYPES = ["weaponsmith", "armorsmith", "bowyer", "jeweler", "tailor"] as const;
export const CraftType = z.enum(CRAFT_TYPES);
export type CraftType = z.infer<typeof CraftType>;

export const CraftGradeDef = z.object({
  id: CraftGrade,
  /** Option lines in total (special lines included). */
  lines: z.number().int().min(1).max(6),
  /** How many of those lines are special options. */
  special: z.number().int().min(0),
  /** Base chance (before craftGreatSuccess and the craft bonus); the four must sum to 1. */
  chance: Chance,
  valueRange: Range,
  /** Item colour of the result (never lower than the item's own grade). */
  color: Grade,
  /** ลายเซ็นช่าง: the crafter's name is engraved. */
  signature: z.boolean(),
});
export type CraftGradeDef = z.infer<typeof CraftGradeDef>;

export const CraftingFile = z.object({
  professions: z.array(z.object({ id: CraftType, name: LocalizedText })).length(CRAFT_TYPES.length),
  /** สายช่าง: each character may learn this many professions. */
  maxProfessions: z.number().int().min(1),
  maxLevel: z.number().int().min(1),
  /** EXP to go from level L to L+1 = round(base × L^exponent). */
  expCurve: z.object({ base: z.number().positive(), exponent: z.number().positive() }),
  /** Ordered from the lowest grade to the highest. */
  grades: z.array(CraftGradeDef).length(CRAFT_GRADES.length),
  /**
   * Higher-grade bonus: the chances of every grade above the first are multiplied by
   * craftGreatSuccess × (1 + levelBonus + materialBonus + schoolBonus).
   */
  bonus: z.object({
    perLevelAboveRecipe: z.number().min(0),
    maxLevelBonus: z.number().min(0),
    /** By ingredient grade, averaged over the ingredients (weighted by quantity). */
    materialGrade: z.record(Grade, z.number().min(0)),
    /** Per school (สำนักม่อจื๊อ: +5% high-grade chance). */
    school: z.record(z.string(), z.number().min(0)),
  }),
  /** สำนักม่อจื๊อ: craft EXP +10%. */
  schoolExpBonus: z.record(z.string(), z.number().min(0)),
  /** Schools allowed to craft siege weapons. */
  siegeSchools: z.array(z.string()).min(1),
  /** ตัวเร่ง: catalyst item → the option it fixes on the first line. */
  catalysts: z.array(z.object({ itemId: z.string(), optionId: z.string() })),
  refine: z.object({
    stoneItemId: z.string(),
    lockItemId: z.string(),
    silver: z.number().int().min(0),
  }),
  dismantle: z.object({
    /** Materials by item grade: each entry rolls a quantity in [min, max] (0 allowed). */
    byGrade: z.record(
      Grade,
      z.array(z.object({ itemId: z.string(), min: z.number().int().min(0), max: z.number().int().min(0) })),
    ),
    fragmentItemId: z.string(),
    fragmentsPerLine: z.number().int().min(0),
  }),
});
export type CraftingFile = z.infer<typeof CraftingFile>;

export const RecipeDef = z.object({
  id: z.string().min(1),
  craftType: CraftType,
  /** Recipe level: the profession level needed. */
  level: z.number().int().min(1),
  output: z.string(),
  materials: z.array(z.object({ itemId: z.string(), qty: z.number().int().positive() })).min(1),
  silver: z.number().int().min(0),
  exp: z.number().int().min(0),
  /** npc = taught by the master smith for `price`; boss = recipe scroll dropped by bosses; quest = legendary. */
  source: z.enum(["npc", "boss", "quest"]),
  price: z.number().int().min(0).optional(),
  /** Recipe scroll item that teaches it (boss / quest recipes). */
  scrollItemId: z.string().optional(),
  /** Siege weapon: only siegeSchools may craft it. */
  siege: z.boolean().optional(),
});
export type RecipeDef = z.infer<typeof RecipeDef>;
export const RecipesFile = z.array(RecipeDef);
