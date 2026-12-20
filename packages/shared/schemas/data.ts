import { z } from "zod";

/** Localised text used by every data file. */
export const LocalizedText = z.object({ th: z.string().min(1), en: z.string().min(1) });
export type LocalizedText = z.infer<typeof LocalizedText>;

export const RATE_KEYS = [
  "exp",
  "qi",
  "drop",
  "silver",
  "mercenaryExp",
  "enhanceSuccess",
  "craftGreatSuccess",
] as const;
export const RateKey = z.enum(RATE_KEYS);
export type RateKey = z.infer<typeof RateKey>;

const Multiplier = z.number().positive().max(1000);

export const RatesFile = z.object({
  base: z.record(RateKey, Multiplier),
  caps: z.partialRecord(RateKey, Multiplier),
});
export type RatesFile = z.infer<typeof RatesFile>;

export const RateEventScope = z.object({
  zones: z.union([z.literal("*"), z.array(z.string())]).default("*"),
  levelMin: z.number().int().min(1).default(1),
  levelMax: z.number().int().min(1).default(9999),
  /** Optional daily window in the server timezone, "HH:MM". */
  dailyWindow: z
    .object({ start: z.string().regex(/^\d\d:\d\d$/), end: z.string().regex(/^\d\d:\d\d$/) })
    .optional(),
});
export type RateEventScope = z.infer<typeof RateEventScope>;

export const RateEvent = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  multipliers: z.partialRecord(RateKey, Multiplier),
  scope: RateEventScope.default({ zones: "*", levelMin: 1, levelMax: 9999 }),
});
export type RateEvent = z.infer<typeof RateEvent>;
export const RateEventsFile = z.array(RateEvent);

export const StatBlock = z.object({
  str: z.number().int().min(0),
  agi: z.number().int().min(0),
  int: z.number().int().min(0),
  vit: z.number().int().min(0),
  spi: z.number().int().min(0),
});
export type StatBlock = z.infer<typeof StatBlock>;

export const GameConfigFile = z.object({
  character: z.object({
    maxPerAccountPerServer: z.number().int().positive(),
    nameMinLength: z.number().int().positive(),
    nameMaxLength: z.number().int().positive(),
    maxLevel: z.number().int().positive(),
    statPointsPerLevel: z.number().int().positive(),
    startingStats: StatBlock,
    startingZoneId: z.string(),
  }),
  exp: z.object({ base: z.number().positive(), exponent: z.number().positive() }),
  auth: z.object({
    maxFailedLogins: z.number().int().positive(),
    failedLoginWindowMinutes: z.number().int().positive(),
    passwordMinLength: z.number().int().positive(),
    passwordMaxLength: z.number().int().positive(),
  }),
  server: z.object({
    tickRateHz: z.number().int().positive(),
    zoneSoftCap: z.number().int().positive(),
    tickBudgetMs: z.object({ zone: z.number().positive(), siege: z.number().positive() }),
    persistIntervalSeconds: z.number().int().positive(),
  }),
  movement: z.object({ walkSpeed: z.number().positive(), speedTolerance: z.number().min(1) }),
  combat: z.object({
    wakeRadius: z.number(),
    aoiRadius: z.number(),
    aoiUpdateMs: z.number().int(),
    spatialCellSize: z.number(),
    lootEligibilityDamageShare: z.number(),
    partyLootRadius: z.number(),
    respawnMs: z.number().int(),
    respawnHpPercent: z.number(),
    inCombatMs: z.number().int(),
    pathMaxExpansions: z.number().int(),
    /** Total A* node expansions allowed per tick across all requests (time-slices pathfinding). */
    pathExpansionsPerTick: z.number().int(),
    pathMaxDistance: z.number(),
    meleeRangeTolerance: z.number(),
    monsterWanderIntervalMs: z.tuple([z.number(), z.number()]),
  }),
  inventory: z.object({
    bagSize: z.number().int(),
    overflowMax: z.number().int(),
    overflowDays: z.number().int(),
  }),
  progress: z.object({
    qiPerMonsterLevel: z.number(),
    enlightenmentBaseChance: z.number(),
    enlightenmentPerSpi: z.number(),
    enlightenmentMaxChance: z.number(),
  }),
  /** Phase 3 skill/NPC tuning (GAME_SPEC 4.3–4.5). */
  skills: z.object({
    /** How long a school's signature skill can be tried on the trial ground (tutorial lesson 9). */
    trialDurationMs: z.number().int().positive(),
    /** aoe_cone skills hit within ± this angle of the caster's facing. */
    coneHalfAngleDeg: z.number().positive().max(180),
    /** Max distance (m) to talk to, buy from or join at an NPC. */
    npcTalkRange: z.number().positive(),
    /** Recent casts remembered per player for combo detection. */
    comboHistory: z.number().int().min(2),
  }),
});
export type GameConfigFile = z.infer<typeof GameConfigFile>;

export const MapDef = z.object({
  id: z.string().min(1),
  name: LocalizedText,
  regionId: z.string().nullable(),
  /** zone = shared open-world room; instance = one room per player/party (e.g. the graduation battle). */
  kind: z.enum(["zone", "instance"]),
  returnZoneId: z.string().optional(),
  /** Monster levels the zone is built for; shown on warp gates that lead there. */
  recommendedLevel: z.object({ min: z.number().int().min(1), max: z.number().int().min(1) }).optional(),
  navgrid: z.string(),
  meta: z.string(),
  scene: z.string(),
});
export const MapsFile = z.array(MapDef);
export type MapDef = z.infer<typeof MapDef>;

/** Area flags stored per navgrid cell (bit mask). See GAME_SPEC 2.5. */
export const NAV_FLAGS = {
  walkable: 1 << 0,
  water: 1 << 1,
  wall_top: 1 << 2,
  pvp: 1 << 3,
  safe_zone: 1 << 4,
  gate: 1 << 5,
} as const;
export type NavFlagName = keyof typeof NAV_FLAGS;

export const NavGridFile = z.object({
  version: z.literal(1),
  zoneId: z.string(),
  cellSize: z.number().positive(),
  /** World-space x/z of the grid's minimum corner. */
  originX: z.number(),
  originZ: z.number(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Run-length encoded flags, row-major (z rows of x cells): [flags, count, flags, count, ...]. */
  rle: z.array(z.number().int().min(0)),
});
export type NavGridFile = z.infer<typeof NavGridFile>;

const Vec2 = z.object({ x: z.number(), z: z.number() });
export const ZoneMetaFile = z.object({
  version: z.literal(1),
  zoneId: z.string(),
  bounds: z.object({ minX: z.number(), minZ: z.number(), maxX: z.number(), maxZ: z.number() }),
  spawnPoints: z.array(Vec2.extend({ id: z.string(), facing: z.number().default(0) })),
  npcs: z.array(Vec2.extend({ id: z.string(), npcId: z.string() })),
  portals: z.array(Vec2.extend({ id: z.string(), targetZoneId: z.string(), radius: z.number().positive() })),
  /** Named circular areas (e.g. the school trial ground). */
  areas: z.array(Vec2.extend({ id: z.string(), radius: z.number().positive() })).default([]),
});
export type ZoneMetaFile = z.infer<typeof ZoneMetaFile>;
