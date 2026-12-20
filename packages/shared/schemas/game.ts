import { z } from "zod";
import { LocalizedText, StatBlock } from "./data.ts";

/** Scripture items are synthesised from skills: `scripture:<skillId>`. */
export const SCRIPTURE_PREFIX = "scripture:";

const coef = z.record(z.string(), z.number());
export const StatsFile = z.object({
  derived: z.object({
    hp: coef,
    mp: coef,
    atk: coef,
    matk: coef,
    def: coef,
    mdef: coef,
    hit: coef,
    eva: coef,
    crit: coef,
  }),
  speed: z.object({ agiBonusPerPoint: z.number(), maxBonus: z.number() }),
  hitChance: z.object({ min: z.number(), max: z.number() }),
  critDamage: z.number(),
  regen: z.object({
    outOfCombatAfterMs: z.number(),
    hpPercentPerSecond: z.number(),
    mpPercentPerSecond: z.number(),
  }),
  damageVariance: z.tuple([z.number(), z.number()]),
  defMitigation: z.number(),
});
export type StatsFile = z.infer<typeof StatsFile>;

export const GRADES = ["white", "green", "blue", "purple", "gold"] as const;
export const Grade = z.enum(GRADES);
export type Grade = z.infer<typeof Grade>;
export const EQUIP_SLOTS = [
  "weapon",
  "helmet",
  "armor",
  "boots",
  "accessory1",
  "accessory2",
  "seal",
] as const;
export const EquipSlot = z.enum(EQUIP_SLOTS);
export type EquipSlot = z.infer<typeof EquipSlot>;

export const ItemStats = z.object({
  atk: z.number().optional(),
  matk: z.number().optional(),
  def: z.number().optional(),
  mdef: z.number().optional(),
});
export type ItemStats = z.infer<typeof ItemStats>;

export const ItemDef = z.object({
  id: z.string(),
  name: LocalizedText,
  type: z.enum(["weapon", "armor", "consumable", "material", "scripture", "special"]),
  slot: z.enum(["weapon", "helmet", "armor", "boots", "accessory", "seal"]).optional(),
  weaponType: z.enum(["sword", "spear", "crossbow", "fan"]).optional(),
  grade: Grade,
  levelReq: z.number().int().min(1),
  baseStats: ItemStats.optional(),
  range: z.number().positive().optional(),
  attackIntervalMs: z.number().int().positive().optional(),
  model: z.string().optional(),
  stackable: z.boolean().optional(),
  maxStack: z.number().int().positive().optional(),
  use: z
    .object({
      healHpPercent: z.number().optional(),
      healMpPercent: z.number().optional(),
      cooldownMs: z.number().int(),
      /**
       * Phase 7: EXP elixir / Insight Pills — kill EXP × multiplier for `minutes` (server clock, kept across logins).
       * One boost runs at a time: the same multiplier extends it, a stronger one replaces it, a weaker one is refused.
       */
      expBoost: z
        .object({ multiplier: z.number().min(1).max(10), minutes: z.number().int().positive() })
        .optional(),
    })
    .optional(),
  /** For scriptures: the skill they teach. */
  teachesSkill: z.string().optional(),
  /**
   * Mounts (GAME_SPEC 9.4): kept in the bag, "used" to get on or off. `model` is assets/mounts/<model>.glb and
   * `speedPercent` is added to movement speed while riding (0.4 = +40%).
   */
  mount: z
    .object({ model: z.string().regex(/^[a-z0-9_]+$/), speedPercent: z.number().positive().max(2) })
    .optional(),
  sellPrice: z.number().int().min(0),
});
export type ItemDef = z.infer<typeof ItemDef>;
export const ItemsFile = z.array(ItemDef);

export const BuffStat = z.enum([
  "damageTaken",
  "speed",
  "atk",
  "def",
  "slow",
  "stun",
  "bleed",
  "reflect",
  "evasion",
  "regen",
  "crit",
]);
export type BuffStat = z.infer<typeof BuffStat>;
export const BuffSpec = z.object({
  stat: BuffStat,
  value: z.number(),
  durationMs: z.number().int().positive(),
  target: z.enum(["self", "enemy"]),
});
export type BuffSpec = z.infer<typeof BuffSpec>;

const TenLevels = z.array(z.number()).length(10);
export const SkillDef = z.object({
  id: z.string(),
  name: LocalizedText,
  type: z.enum(["active", "passive"]),
  school: z.string().nullable(),
  path: z.string().nullable(),
  era: z.string().nullable(),
  learn: z.enum(["recruit", "school", "scripture", "secret"]),
  levelReq: z.number().int().optional(),
  /** enemy = single target; aoe_self = circle around caster; aoe_target = circle at target; aoe_cone = cone in front. */
  target: z.enum(["enemy", "self", "aoe_self", "aoe_target", "aoe_cone"]),
  /** 0 = use the equipped weapon's range. */
  range: z.number().min(0),
  radius: z.number().positive().optional(),
  cooldownMs: z.number().int().min(0),
  mpCost: z.number().int().min(0),
  damage: z.object({ kind: z.enum(["weapon", "magic"]), multiplierByLevel: TenLevels }).optional(),
  heal: z.object({ hpPercentByLevel: TenLevels }).optional(),
  buffs: z.array(BuffSpec),
  requires: z.object({ outOfCombat: z.boolean().optional() }).optional(),
  critBonus: z.number().optional(),
  ignoreDefPercent: z.number().optional(),
  qiCostByLevel: TenLevels,
  enlightenedEffect: BuffSpec.optional(),
  trialSignature: z.boolean().optional(),
});
export type SkillDef = z.infer<typeof SkillDef>;
export const SkillsFile = z.array(SkillDef);

export const SchoolDef = z.object({
  id: z.string(),
  name: LocalizedText,
  role: LocalizedText,
  masterNpcId: z.string(),
  starterWeapon: z.string(),
  basicSkills: z.array(z.string()).length(3),
  statHint: z.array(z.string()),
});
export type SchoolDef = z.infer<typeof SchoolDef>;
export const SchoolsFile = z.array(SchoolDef);

export const SchoolTiersFile = z.object({
  tiers: z.array(
    z.object({
      tier: z.number().int(),
      name: LocalizedText,
      levelReq: z.number().int(),
      fee: z.number().int(),
      trialQuestId: z.string().optional(),
    }),
  ),
  rankOnJoin: z.number().int(),
  freeStatResetsOnJoin: z.number().int(),
});

export const PathsFile = z.object({
  paths: z.array(z.object({ id: z.string(), name: LocalizedText, style: LocalizedText })),
  mainPathLevel: z.number().int(),
  subPathLevel: z.number().int(),
  rivalries: z.array(z.object({ attacker: z.string(), defender: z.string(), multiplier: z.number() })),
  lowerHpBonusPairs: z.array(z.object({ a: z.string(), b: z.string(), bonus: z.number() })),
  synergies: z.array(
    z.object({ main: z.string(), sub: z.string(), unlocksSkill: z.string(), eitherOrder: z.boolean() }),
  ),
  deviations: z.array(z.object({ a: z.string(), b: z.string() })),
  deviation: z.object({ damageBonus: z.number(), hpLossPercent: z.number(), intervalMs: z.number() }),
  asuraLowHp: z.object({ maxBonus: z.number() }),
  yakshaNight: z.object({ bonus: z.number(), nightStartHour: z.number(), nightEndHour: z.number() }),
  eraBonusPerGeneral: z.number(),
});
export type PathsFile = z.infer<typeof PathsFile>;

export const MeridiansFile = z.object({
  points: z.number().int(),
  costMultiplierByMeridian: z.array(z.number()),
  baseCostByPoint: z.array(z.number()),
  levelReqByMeridian: z.array(z.number().int()),
  meridians: z.array(
    z.object({
      id: z.string(),
      name: LocalizedText,
      perPoint: z.record(z.string(), z.number()),
      lineBonus: z.record(z.string(), z.number()),
    }),
  ),
});
export type MeridiansFile = z.infer<typeof MeridiansFile>;

export const CombosFile = z.array(
  z.object({
    id: z.string(),
    name: LocalizedText,
    sequence: z.array(z.string()).min(2),
    windowMs: z.number().int(),
    finisherMultiplier: z.number(),
  }),
);
export type ComboDef = z.infer<typeof CombosFile>[number];

export const StancesFile = z.object({
  switchCooldownMs: z.number().int(),
  stances: z.array(
    z.object({
      id: z.enum(["balanced", "offense", "defense", "void"]),
      name: LocalizedText,
      modifiers: z.object({
        atkPercent: z.number().optional(),
        defPercent: z.number().optional(),
        speedPercent: z.number().optional(),
        reflect: z.number().optional(),
      }),
    }),
  ),
});
export type StanceId = "balanced" | "offense" | "defense" | "void";

export const MonsterDef = z.object({
  id: z.string(),
  name: LocalizedText,
  level: z.number().int(),
  hp: z.number().positive(),
  atk: z.number().min(0),
  def: z.number().min(0),
  exp: z.number().min(0),
  qiRate: z.number().min(0),
  behavior: z.enum(["dummy", "passive", "aggressive", "pack"]),
  aggroRadius: z.number().min(0),
  assistRadius: z.number().optional(),
  attackRange: z.number().min(0),
  attackIntervalMs: z.number().int().min(0),
  moveSpeed: z.number().min(0),
  leashRadius: z.number().min(0),
  respawnMs: z.number().int().min(0),
  dropTable: z.string().nullable(),
  model: z.string(),
  scale: z.number().positive(),
  /** Cape colour for humanoid models (bandit, deserter); animals ignore it. */
  tint: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  special: z
    .object({
      type: z.literal("cleave"),
      radius: z.number(),
      multiplier: z.number(),
      everyMs: z.number().int(),
    })
    .optional(),
});
export type MonsterDef = z.infer<typeof MonsterDef>;
export const MonstersFile = z.array(MonsterDef);

const DropEntry = z.object({
  itemId: z.string().optional(),
  pool: z.string().optional(),
  chance: z.number().min(0).max(1),
  min: z.number().int().min(1),
  max: z.number().int().min(1),
});
export const DropTablesFile = z.object({
  scripturePools: z.record(z.string(), z.array(z.string())),
  tables: z.record(
    z.string(),
    z.object({
      silver: z.object({ chance: z.number(), min: z.number().int(), max: z.number().int() }).optional(),
      items: z.array(DropEntry),
    }),
  ),
});
export type DropTablesFile = z.infer<typeof DropTablesFile>;

export const SpawnsFile = z.record(
  z.string(),
  z.array(
    z.object({
      id: z.string(),
      monsterId: z.string(),
      x: z.number(),
      z: z.number(),
      radius: z.number().positive(),
      count: z.number().int().positive(),
      fixed: z.boolean().optional(),
    }),
  ),
);
export type SpawnsFile = z.infer<typeof SpawnsFile>;

export const NpcsFile = z.array(
  z.object({
    id: z.string(),
    name: LocalizedText,
    // phase 5: equipment adds "blacksmith" (enhance, craft, refine, dismantle, professions and recipes).
    role: z.enum(["instructor", "shop", "school_master", "blacksmith"]),
    shopId: z.string().optional(),
    schoolId: z.string().optional(),
    model: z.string(),
  }),
);
export type NpcDef = z.infer<typeof NpcsFile>[number];

export const ShopNpcFile = z.record(
  z.string(),
  z.object({
    unlockQuestId: z.string().optional(),
    items: z.array(z.object({ itemId: z.string(), price: z.number().int().positive() })),
  }),
);

export const QuestObjective = z.object({
  // phase 6: "edict" = complete a daily imperial edict (tutorial lesson 8)
  type: z.enum(["talk", "kill", "equip", "use_item", "study", "bot_setup", "talk_school_masters", "edict"]),
  npcId: z.string().optional(),
  monsterId: z.string().optional(),
  itemId: z.string().optional(),
  slot: z.string().optional(),
  count: z.number().int().positive(),
});
export type QuestObjective = z.infer<typeof QuestObjective>;
const QuestReward = z.object({
  exp: z.number().int().optional(),
  silver: z.number().int().optional(),
  botSeconds: z.number().int().optional(),
  items: z.array(z.object({ itemId: z.string(), qty: z.number().int().positive() })).optional(),
});
export const QuestDef = z.object({
  id: z.string(),
  chain: z.string(),
  levelReq: z.number().int(),
  requires: z.string().optional(),
  /** NPC that offers and receives the quest; "school_master" = the master of the character's own school. */
  giver: z.string().optional(),
  name: LocalizedText,
  desc: LocalizedText,
  note: z.string().optional(),
  onAccept: z.object({ items: QuestReward.shape.items }).optional(),
  objectives: z.array(QuestObjective).min(1),
  rewards: QuestReward,
  unlocks: z.string().optional(),
  /** Solo instance the quest takes place in (startGraduation moves the character there). */
  instanceZoneId: z.string().optional(),
});
export type QuestDef = z.infer<typeof QuestDef>;
export const QuestsFile = z.array(QuestDef);

export const CampFile = z.object({
  efficiency: z.number(),
  capHours: z.number(),
  capHoursWithManual: z.number(),
  expPerHourFactor: z.number(),
  qiPerHourPerLevel: z.number(),
  silverPerHourPerLevel: z.number(),
  tierMultipliers: z.array(z.number()),
  tierUpgradeCost: z.array(z.number().int()),
  dropsPerHour: z.array(z.object({ itemId: z.string(), chance: z.number() })),
  minElapsedSeconds: z.number(),
});
export type CampFile = z.infer<typeof CampFile>;

export const BotFile = z.object({
  dailyFreeSeconds: z.number().int(),
  maxStoredSeconds: z.number().int(),
  timezone: z.string(),
  purchase: z.object({
    seconds: z.number().int(),
    priceSilver: z.number().int(),
    maxPerDay: z.number().int(),
  }),
  expQiMultiplier: z.number(),
  huntRadius: z.object({ min: z.number(), max: z.number() }),
  maxSkills: z.number().int(),
});
export type BotFile = z.infer<typeof BotFile>;

/** Player-set bot configuration (GAME_SPEC 3.3). Sent by the client, validated by the server. */
export const BotSettings = z.object({
  huntRadius: z.number().min(5).max(40),
  targetMonsterIds: z.array(z.string().max(64)).max(10),
  skillOrder: z.array(z.string().max(64)).max(8),
  useHpPotionBelow: z.number().min(0).max(0.9),
  useMpPotionBelow: z.number().min(0).max(0.9),
  keepGrades: z.array(Grade).max(5),
  returnWhenBagFull: z.boolean(),
});
export type BotSettings = z.infer<typeof BotSettings>;

export const DropFilter = z.object({
  /** Items of these grades are converted to silver immediately instead of entering the bag (GAME_SPEC 3.8). */
  convertGrades: z.array(z.enum(["white", "green"])).max(2),
});
export type DropFilter = z.infer<typeof DropFilter>;

export { StatBlock };
