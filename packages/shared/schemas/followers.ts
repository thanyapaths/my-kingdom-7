import { z } from "zod";
import { LocalizedText } from "./data.ts";
import { ItemDef } from "./game.ts";

/**
 * Phase 5: followers (GAME_SPEC 5). Mercenaries (5.2) and historical generals (5.3) share the follower AI; every
 * number lives in a data file validated here (GAME_SPEC 0.4 / 11).
 */

/** USR (ultra) sits above UR: only the premium Heavenly Court banner gives it (gacha_banners.json). */
export const RARITIES = ["R", "SR", "SSR", "UR", "USR"] as const;
export const Rarity = z.enum(RARITIES);
export type Rarity = z.infer<typeof Rarity>;

/** The six mercenary lines (สายหลัก) of the promotion tree (GAME_SPEC 5.2.2). */
export const MERC_LINES = ["sword", "bow", "axe", "spear", "cavalry", "support"] as const;
export const MercLine = z.enum(MERC_LINES);
export type MercLine = z.infer<typeof MercLine>;

/** Mercenary primary stats (GAME_SPEC 5.2.4 growth roll: STR/AGI/INT/VIT/SPI/HP). */
export const MERC_STATS = ["str", "agi", "int", "vit", "spi", "hp"] as const;
export type MercStat = (typeof MERC_STATS)[number];
export const MercStatSet = z.object({
  str: z.number().min(0),
  agi: z.number().min(0),
  int: z.number().min(0),
  vit: z.number().min(0),
  spi: z.number().min(0),
  hp: z.number().min(0),
});
export type MercStatSet = z.infer<typeof MercStatSet>;
const Chance = z.number().min(0).max(1);
export const GrowthRates = z.object({
  str: Chance,
  agi: Chance,
  int: Chance,
  vit: Chance,
  spi: Chance,
  hp: Chance,
});
export type GrowthRates = z.infer<typeof GrowthRates>;

export const FollowerRole = z.enum(["melee", "ranged", "healer", "buffer"]);
export type FollowerRole = z.infer<typeof FollowerRole>;

/**
 * A follower skill, used by the server-side follower AI. enemy = single target; aoe_enemy = circle around the
 * target; heal_ally = heal the most hurt ally (owner or follower); buff_allies = timed buff on the owner and every
 * follower in radius.
 */
export const FollowerSkillDef = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  target: z.enum(["enemy", "aoe_enemy", "heal_ally", "buff_allies"]),
  range: z.number().positive(),
  radius: z.number().positive().optional(),
  cooldownMs: z.number().int().positive(),
  /** Damage multiplier on the follower's ATK (enemy / aoe_enemy). */
  multiplier: z.number().positive().optional(),
  /** Fraction of DEF ignored. */
  ignoreDef: z.number().min(0).max(1).optional(),
  /** Heal as a fraction of the healer's max HP (heal_ally). */
  healPercent: z.number().positive().optional(),
  buff: z
    .object({
      stat: z.enum(["atk", "def"]),
      value: z.number(),
      durationMs: z.number().int().positive(),
    })
    .optional(),
  /** Multiplier on the effect at the second skill tier (generals ★3, GAME_SPEC 5.3.0). */
  tier2Multiplier: z.number().positive().default(1.5),
});
export type FollowerSkillDef = z.infer<typeof FollowerSkillDef>;
export const FollowerSkillsFile = z.array(FollowerSkillDef);

// ───────────────────────────── mercenaries (GAME_SPEC 5.2) ─────────────────────────────

export const MercClassDef = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  tier: z.number().int().min(1).max(5),
  /** null only for the tier-1 recruit (ทหารเกณฑ์), which belongs to no line yet. */
  line: MercLine.nullable(),
  /** The class this one is promoted from (null for the tier-1 recruit). */
  parent: z.string().nullable(),
  role: FollowerRole,
  /** Short role text shown in the promotion tree. */
  desc: LocalizedText,
  baseStats: MercStatSet,
  growthRates: GrowthRates,
  /** Fixed stats added when promoted into this class (GAME_SPEC 5.2.4). */
  promotionBonus: MercStatSet,
  /** Skill gained at this tier (one per tier, GAME_SPEC 5.2.4). */
  skill: z.string(),
  attackRange: z.number().positive(),
  attackIntervalMs: z.number().int().positive(),
  moveSpeed: z.number().positive(),
  /** Shield lines: their hits always pull the monster onto themselves (GAME_SPEC 5.2.2 "แท็งก์"). */
  taunts: z.boolean().default(false),
  /** Weapon model rendered in the right hand ("" = none). */
  weaponModel: z.string(),
  /** Placeholder cloth tint for the humanoid model. */
  tint: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type MercClassDef = z.infer<typeof MercClassDef>;

export const MercTierDef = z.object({
  tier: z.number().int().min(1).max(5),
  name: LocalizedText,
  /** Level range of this tier; the mercenary cannot pass maxLevel until promoted. */
  minLevel: z.number().int().min(1),
  maxLevel: z.number().int().min(1),
  /** What promoting out of this tier costs (null at tier 5). */
  promotion: z
    .object({
      tokenItemId: z.string(),
      tokenQty: z.number().int().min(1),
      /** Line material (per line, from lineMaterials) × qty; 0 = none. */
      materialQty: z.number().int().min(0),
      feeSilver: z.number().int().min(0),
      /** The player picks the line/branch at this promotion (1→2 and 2→3). */
      choose: z.boolean(),
    })
    .nullable(),
});

export const MercClassesFile = z.object({
  tiers: z.array(MercTierDef).length(5),
  classes: z.array(MercClassDef).min(1),
  /** Line material item per line (GAME_SPEC 5.2.3 วัสดุสาย). */
  lineMaterials: z.record(MercLine, z.string()),
  /** ข่มกัน: attacker line → lines it counters (×counterMultiplier); being countered deals ×counteredMultiplier. */
  counters: z.object({
    beats: z.partialRecord(MercLine, z.array(MercLine)),
    counterMultiplier: z.number().positive(),
    counteredMultiplier: z.number().positive(),
  }),
  /** Item that changes the line within the same tier (ตำราเปลี่ยนสาย). */
  lineChangeItemId: z.string(),
  lineChangeFeeSilver: z.number().int().min(0),
  /** Mercenary EXP to the next level: round(base × level^exponent). */
  expCurve: z.object({ base: z.number().positive(), exponent: z.number().positive() }),
  maxLevel: z.number().int().positive(),
  /** Growth roll (GAME_SPEC 5.2.4). */
  growth: z.object({
    qualityBonus: z.array(z.number()).length(3),
    leapChance: Chance,
    leapAmount: z.number().int().positive(),
    /** Extra chance on every stat for the next level after a growth tonic (ยาบำรุงกำลัง). */
    tonicBonus: z.number(),
    tonicItemId: z.string(),
  }),
  /** Max HP per point of the HP growth stat (on top of the stats.json VIT formula). */
  hpPerPoint: z.number().positive(),
});
export type MercClassesFile = z.infer<typeof MercClassesFile>;

export const MercTraitDef = z.object({
  id: z.string(),
  name: LocalizedText,
  desc: LocalizedText,
  /** Relative weight when rolling applicants. */
  weight: z.number().positive(),
  effects: z.object({
    expBonus: z.number().optional(),
    /** ATK bonus while HP is below lowHpThreshold. */
    lowHpAtkBonus: z.number().optional(),
    lowHpThreshold: z.number().optional(),
    hitFlat: z.number().optional(),
    hpPercent: z.number().optional(),
    atkPercent: z.number().optional(),
    evaFlat: z.number().optional(),
    wageMultiplier: z.number().optional(),
    growthBonus: z.partialRecord(z.enum(MERC_STATS), z.number()).optional(),
  }),
  /** Traits that cannot appear together with this one. */
  excludes: z.array(z.string()).default([]),
});
export type MercTraitDef = z.infer<typeof MercTraitDef>;
export const MercTraitsFile = z.array(MercTraitDef);

export const RecruitConfigFile = z.object({
  applicantsPerCamp: z.number().int().min(1).max(12),
  refreshHours: z.number().positive(),
  refreshCostSilver: z.number().int().min(0),
  /** Item Mall "ประกาศรับสมัครด่วน": refreshes the camp for free. */
  refreshItemId: z.string(),
  /** Index 0..2 = quality ★1..★3. */
  qualityWeights: z.array(z.number().min(0)).length(3),
  hireCostSilver: z.array(z.number().int().min(0)).length(3),
  dailyWageSilver: z.array(z.number().int().min(0)).length(3),
  /** ± random spread on each starting stat, by quality (GAME_SPEC 5.2.4 "± สุ่มเล็กน้อยตามคุณภาพ"). */
  statSpread: z.array(z.object({ min: z.number(), max: z.number() })).length(3),
  /** Percent of extra base stats by quality (★1 +0%). */
  qualityStatBonus: z.array(z.number()).length(3),
  traitCount: z.object({ min: z.number().int().min(0), max: z.number().int().min(0) }),
  morale: z.object({
    start: z.number().int().min(0).max(100),
    max: z.number().int().min(1),
    /** Morale gained on a day the wage was paid / lost on a day it was not. */
    paidGain: z.number().int().min(0),
    unpaidLoss: z.number().int().min(0),
    /** Unpaid days in a row before the mercenary deserts (หนีทัพ). */
    desertAfterDays: z.number().int().min(1),
    /** Stat multiplier at 0 morale (linear up to 1 at max morale). */
    statFloor: z.number().min(0).max(1),
  }),
  /** Server timezone for the wage day (same clock as the bot's daily grant). */
  timezone: z.string(),
  /** Days of wages settled at most when a character logs in after a long absence. */
  maxWageDaysPerSettle: z.number().int().min(1),
  /** Region of origin → stat bonus for the given lines while the mercenary is in that line. */
  origins: z.array(
    z.object({
      regionId: z.string(),
      name: LocalizedText,
      lineBonus: z.partialRecord(MercLine, z.number()),
      /** Free-text perks not simulated yet (river crossing etc.). */
      note: LocalizedText.optional(),
    }),
  ),
  defaultRegionId: z.string(),
  /** Name pools: one surname + one given name, picked from the appearance seed. */
  names: z.object({
    surnames: z.array(LocalizedText).min(1),
    given: z.array(LocalizedText).min(1),
  }),
});
export type RecruitConfigFile = z.infer<typeof RecruitConfigFile>;

// ───────────────────────────── generals (GAME_SPEC 5.3) ─────────────────────────────

export const ERAS = [
  "shang",
  "spring_autumn",
  "qin",
  "han",
  "three_kingdoms",
  "sui",
  "tang",
  "song",
  "yuan",
  "ming",
  "qing",
  /** Characters of the novel Journey to the West (ไซอิ๋ว). */
  "journey_west",
  /** Gods and immortals of Chinese myth and folk religion (เทพจีน). */
  "celestial",
] as const;
export const GeneralDef = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  era: z.enum(ERAS),
  rarity: Rarity,
  /** Minimum military rank (9 = lowest, 1 = highest) to command at full strength (GAME_SPEC 5.3.4). */
  requiredRank: z.number().int().min(1).max(9),
  baseStats: z.object({ atk: z.number().positive(), def: z.number().min(0), hp: z.number().positive() }),
  growthPerLevel: z.object({ atk: z.number().min(0), def: z.number().min(0), hp: z.number().min(0) }),
  role: FollowerRole,
  attackRange: z.number().positive(),
  attackIntervalMs: z.number().int().positive(),
  moveSpeed: z.number().positive(),
  skills: z.array(z.string()).length(2),
  /** Army-wide buff in sieges (phase 8 uses it; shown in the UI now). */
  commandBuff: z.partialRecord(
    z.enum(["troopCapacity", "atk", "def", "speed", "morale", "siegeDamage"]),
    z.number(),
  ),
  weaponModel: z.string(),
  tint: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  /** One line of real history shown in the summon window. */
  bio: LocalizedText,
});
export type GeneralDef = z.infer<typeof GeneralDef>;
export const GeneralsFile = z.array(GeneralDef);

/**
 * How far a general's story is recorded history. Generals are real people (data review); the Four Beauties are the
 * one exception the players asked for, so the profile says which parts come from legend or from the novel.
 */
export const HISTORICITY = ["historical", "semi_legendary", "literary", "mythological"] as const;

/** A general's profile page: a period portrait (public domain or open licence, see CREDITS.md) and history. */
export const GeneralLoreDef = z.object({
  id: z.string().min(1),
  historicity: z.enum(HISTORICITY),
  /** Life span or active years, as text ("229–257 BC", "fl. 1200 BC"). */
  lived: LocalizedText,
  portrait: z
    .object({
      /** Path under the client's public/assets, e.g. portraits/guan_yu.jpg. */
      file: z.string().regex(/^portraits\/[a-z0-9_]+\.jpg$/),
      caption: LocalizedText,
      artist: z.string().min(1),
      license: z.string().min(1),
      sourceUrl: z.url(),
    })
    .nullable(),
  /**
   * Painted game art for the general (portraits/art/<id>.webp), added by tools/portraits/import_art.py. Without it
   * the game shows the drawn portrait portraits/game/<id>.svg.
   */
  art: z
    .string()
    .regex(/^portraits\/art\/[a-z0-9_]+\.webp$/)
    .optional(),
  /** A few short paragraphs, written from the Wikipedia articles below. */
  history: z.object({ th: z.array(z.string().min(1)).min(1), en: z.array(z.string().min(1)).min(1) }),
  wiki: z.object({ th: z.url().optional(), en: z.url() }),
});
export type GeneralLoreDef = z.infer<typeof GeneralLoreDef>;
export const GeneralLoreFile = z.array(GeneralLoreDef);

export const GeneralStarsFile = z.object({
  /** Total copies needed to reach ★1..★6 (GAME_SPEC 5.3.0). */
  copiesPerStar: z.array(z.number().int().positive()).length(6),
  statBonusPerStar: z.number().min(0),
  skillTier2Star: z.number().int().min(1).max(6),
  legendSkinStar: z.number().int().min(1).max(6),
  /** Share of the consumed general's EXP returned as EXP manuals. */
  mergeExpRefund: z.number().min(0).max(1),
  expManualItemId: z.string(),
  expPerManual: z.number().int().positive(),
  /** Soul fragment item per rarity (วิญญาณแทนตัว): one soul stands in for one copy. */
  soulItemByRarity: z.record(Rarity, z.string()),
  expCurve: z.object({ base: z.number().positive(), exponent: z.number().positive() }),
  maxLevel: z.number().int().positive(),
  loyalty: z.object({
    start: z.number().int().min(0).max(100),
    max: z.number().int().min(1),
    /** Below this a general may ignore commands (GAME_SPEC 5.3.4). */
    disobeyBelow: z.number().int().min(0),
    disobeyChance: Chance,
    /** Effectiveness when the owner's rank is below the requirement. */
    underRankEffectiveness: z.number().min(0).max(1),
    /** Loyalty change per minute deployed: rank met / rank not met. */
    gainPerMinute: z.number().min(0),
    lossPerMinuteUnderRank: z.number().min(0),
  }),
});
export type GeneralStarsFile = z.infer<typeof GeneralStarsFile>;

export const BondDef = z.object({
  id: z.string(),
  name: LocalizedText,
  desc: LocalizedText,
  members: z.array(z.string()).min(2),
  /** How many of `members` must be deployed together. */
  min: z.number().int().min(2),
  effects: z.object({
    /** Percent bonus for every deployed follower (and recorded for the owner, see TODO in followers.ts). */
    atkPercent: z.number().optional(),
    hpPercent: z.number().optional(),
    /** DEF bonus for deployed mercenaries only (ทหาร). */
    mercDefPercent: z.number().optional(),
    /** Loyalty lost per minute in combat by the member generals. */
    loyaltyLossPerMinuteInCombat: z.number().optional(),
  }),
});
export type BondDef = z.infer<typeof BondDef>;
export const BondsFile = z.array(BondDef);

export const GachaBanner = z.object({
  id: z.string(),
  name: LocalizedText,
  /** premium: the costly Heavenly Court banner (SSR or better on every pull, the only source of USR). */
  kind: z.enum(["standard", "rate_up", "premium"]),
  /** Base rates per pull; must sum to 1 (GAME_SPEC 5.3.2, published in game). */
  rates: z.record(Rarity, Chance),
  pity: z.object({
    /** Lowest tier (optional): a pull of SR or better is guaranteed at least every `sr` pulls (e.g. every 10). */
    sr: z.number().int().positive().optional(),
    /** A pull of SSR or better is guaranteed at least every `ssr` pulls. */
    ssr: z.number().int().positive(),
    /** UR or better guaranteed at the `ur`-th pull without one. */
    ur: z.number().int().positive(),
    /** Top tier (optional): USR guaranteed at the `usr`-th pull without one. */
    usr: z.number().int().positive().optional(),
  }),
  /** Generals that can come out; empty = every general of the standard pool. */
  pool: z.array(z.string()).default([]),
  rateUp: z
    .object({
      generals: z.array(z.string()).min(1),
      /** Share of pulls of the featured generals' rarity that land on a featured general. */
      share: Chance,
    })
    .nullable()
    .default(null),
  costJade: z.number().int().positive(),
  /** Price of a ten-pull (the discount is data). */
  costJadeTen: z.number().int().positive(),
  /** Summon ticket item usable on this banner (one per pull). */
  ticketItemId: z.string(),
  startAt: z.iso.datetime({ offset: true }).optional(),
  endAt: z.iso.datetime({ offset: true }).optional(),
});
export type GachaBanner = z.infer<typeof GachaBanner>;

export const SummonShopOffer = z.object({
  id: z.string(),
  price: z.number().int().positive(),
  /** item = a fixed item; general = one general of `rarity` chosen by the player. */
  kind: z.enum(["item", "general"]),
  itemId: z.string().optional(),
  qty: z.number().int().positive().default(1),
  rarity: Rarity.optional(),
});
export type SummonShopOffer = z.infer<typeof SummonShopOffer>;

export const GachaBannersFile = z.object({
  banners: z.array(GachaBanner).min(1),
  pointsPerPull: z.number().int().min(0),
  /** A pull forced by pity also grants a soul of its rarity (GAME_SPEC 5.3.0 "ได้จาก pity"). */
  soulOnPity: z.boolean(),
  /** Duplicates of a general already owned also give this many souls of its rarity. */
  soulsPerDuplicate: z.number().int().min(0),
  shop: z.array(SummonShopOffer),
  /** Optional free ticket when the recruit graduates (GAME_SPEC 5.3.2). */
  graduationTicket: z.object({ enabled: z.boolean(), qty: z.number().int().min(0) }),
});
export type GachaBannersFile = z.infer<typeof GachaBannersFile>;

// ───────────────────────────── shared follower config ─────────────────────────────

/** Slots by military rank (GAME_SPEC 5.1): rankMilitary 0 = พลทหาร, 9 lowest … 1 highest. */
export const FollowerSlotRow = z.object({
  /** Inclusive rank range; 0 means "no rank yet". */
  ranks: z.array(z.number().int().min(0).max(9)).min(1),
  openWorld: z.number().int().min(0),
  dungeon: z.number().int().min(0),
  maxGenerals: z.number().int().min(0),
});

export const FollowerNpcDef = z.object({
  id: z.string(),
  name: LocalizedText,
  role: z.enum(["recruiter", "drill_master"]),
  model: z.string(),
});
export type FollowerNpcDef = z.infer<typeof FollowerNpcDef>;

export const FollowersFile = z.object({
  slots: z.array(FollowerSlotRow).min(1),
  barracks: z.object({
    start: z.number().int().min(1),
    max: z.number().int().min(1),
    step: z.number().int().min(1),
    /** Silver per expansion, by expansion index. */
    expandCostSilver: z.array(z.number().int().min(0)).min(1),
  }),
  /**
   * ช่องขุนพล: historical generals live in their own roster, apart from the mercenary barracks. More slots come
   * from the Item Mall (effect general_slots); unwanted generals can be released.
   */
  generalRoster: z.object({
    start: z.number().int().min(1),
    max: z.number().int().min(1),
  }),
  injury: z.object({
    restMinutes: z.number().positive(),
    healItemId: z.string(),
  }),
  /** Share of the owner's kill EXP (after rates) each deployed follower receives. */
  expShare: z.number().min(0),
  /** Server-side follower AI (GAME_SPEC 5.1). */
  ai: z.object({
    thinkMs: z.number().int().positive(),
    followDistance: z.number().positive(),
    /** Followers further than this from the owner drop their target and come back. */
    leashDistance: z.number().positive(),
    /** Beyond this (or stuck), the follower is placed back next to its owner. */
    teleportDistance: z.number().positive(),
    /** "attack" mode engages monsters within this radius of the owner. */
    engageRadius: z.number().positive(),
    retreatHpPercent: z.number().min(0).max(1),
    resumeHpPercent: z.number().min(0).max(1),
    healBelowPercent: z.number().min(0).max(1),
    regenPercentPerSecond: z.number().min(0),
    stuckMs: z.number().int().positive(),
  }),
  npcs: z.array(FollowerNpcDef),
  /** Where the follower NPCs stand. Kept here (not in the generated zone meta) until the Blender scenes add them. */
  placements: z.array(
    z.object({
      zoneId: z.string(),
      npcId: z.string(),
      x: z.number(),
      z: z.number(),
      /** Recruiting camps: region of origin of their applicants (defaults to the zone's region). */
      regionId: z.string().optional(),
    }),
  ),
});
export type FollowersFile = z.infer<typeof FollowersFile>;

/** Extra drops for follower items (tokens, line materials), merged into the monster drop roll. Server only. */
export const FollowerDropsFile = z.array(
  z.object({
    /** Drop table id from drop_tables.json, or "*" for every table of monsters at least `minMonsterLevel`. */
    table: z.string(),
    minMonsterLevel: z.number().int().min(0).default(0),
    itemId: z.string(),
    chance: Chance,
    min: z.number().int().min(1).default(1),
    max: z.number().int().min(1).default(1),
  }),
);
export type FollowerDropsFile = z.infer<typeof FollowerDropsFile>;

/** Follower items (souls, tokens, manuals, materials) appended to items.json at load. */
export const FollowerItemsFile = z.array(ItemDef);
