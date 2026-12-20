import { z } from "zod";
import { BotSettings, DropFilter, EquipSlot } from "./game.ts";
import { StatBlock } from "./data.ts";
import { CraftType } from "./equipment.ts"; // phase 5: equipment
import { RankLine } from "./court.ts"; // phase 6: court
import { MallBuyMsg } from "./mall.ts"; // phase 7

/**
 * Options a client passes when joining a game room. Only identifiers — never results.
 * The access token travels separately (Colyseus `client.auth.token` → Authorization header).
 */
export const JoinOptions = z.object({
  characterId: z.uuid(),
});
export type JoinOptions = z.infer<typeof JoinOptions>;

/** Movement intent: a direction on the x/z plane. The server decides speed and the resulting position. */
export const MoveIntent = z.object({
  dx: z.number().finite().min(-1).max(1),
  dz: z.number().finite().min(-1).max(1),
  seq: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31),
});
export type MoveIntent = z.infer<typeof MoveIntent>;

const Empty = z.object({}).strict();
const Id = z.string().min(1).max(64);
const Coord = z.number().finite().min(-10_000).max(10_000);

/**
 * Every client → server message (GAME_SPEC 0: the client sends intents only; the server validates each one).
 * Unknown types and payloads that fail these schemas are dropped and logged.
 */
export const ClientMessages = {
  move: MoveIntent,
  /** Click on the ground: the server pathfinds on its navgrid. */
  moveTo: z.object({ x: Coord, z: Coord }),
  /** Click on a monster: walk into range and auto-attack. */
  attack: z.object({ targetId: Id }),
  stop: Empty,
  respawn: Empty,
  equip: z.object({ itemId: z.uuid() }),
  unequip: z.object({ slot: EquipSlot }),
  /** Consumables are used up; a mount item gets on (or off) that horse instead. */
  useItem: z.object({ itemId: z.uuid() }),
  /** Mount hotkey: get on the fastest horse in the bag, or get off if riding. */
  toggleMount: Empty,
  /** Throw away a whole bag stack (right-click menu → Discard). */
  discardItem: z.object({ itemId: z.uuid() }),
  claimOverflow: Empty,
  setDropFilter: DropFilter,
  inventory: Empty,

  // ── phase 3: skills, schools, paths, quests (GAME_SPEC 4.3–4.5, 9.8) ──
  /** Cast a skill. Target is an entity (enemy skills, aoe_target on an entity) or a ground point (aoe_target). */
  useSkill: z.object({ skillId: Id, targetId: Id.optional(), x: Coord.optional(), z: Coord.optional() }),
  /** Study a scripture item from the bag with qi (learns the skill at level 1; may roll enlightenment). */
  study: z.object({ itemId: z.uuid() }),
  /** Raise a known skill one level with qi (level 10 also consumes a complete scripture set). */
  upgradeSkill: z.object({ skillId: Id }),
  /** Assign up to 10 skills to the hotbar (null = empty slot). */
  setHotbar: z.object({ slots: z.array(Id.nullable()).max(10) }),
  openMeridian: z.object({ meridianId: Id }),
  /** Spend unspent stat points (each value is points to add, not the new total). */
  allocateStats: StatBlock.extend({
    str: z.number().int().min(0).max(1000),
    agi: z.number().int().min(0).max(1000),
    int: z.number().int().min(0).max(1000),
    vit: z.number().int().min(0).max(1000),
    spi: z.number().int().min(0).max(1000),
  }),
  /** Refund all allocated points: uses the free reset from joining a school, else a stat reset scroll. */
  resetStats: Empty,
  setStance: z.object({ stance: z.enum(["balanced", "offense", "defense", "void"]) }),
  /** Talk to an NPC in range: the server answers with an "npc" dialog and advances talk objectives. */
  npcTalk: z.object({ npcId: Id }),
  acceptQuest: z.object({ questId: Id }),
  turnInQuest: z.object({ questId: Id }),
  buy: z.object({ npcId: Id, itemId: Id, qty: z.number().int().min(1).max(99) }),
  sell: z.object({ itemId: z.uuid(), qty: z.number().int().min(1).max(999) }),
  /** Sell several bag stacks in one go (all or nothing); sold items go to the buy-back list. */
  sellMany: z.object({
    items: z
      .array(z.object({ itemId: z.uuid(), qty: z.number().int().min(1).max(999) }))
      .min(1)
      .max(60),
  }),
  /** Buy back an item from the buy-back list (inventory location "buyback") for what it sold for. */
  buyback: z.object({ itemId: z.uuid() }),
  /**
   * At a school master after graduating: become a disciple (tier 1, rank 9, free stat reset, starter kit).
   * Phase 6: `line` picks the rank line (สายบู๊ / สายบุ๋น, GAME_SPEC 4.3.2 / 7.1); older clients get military.
   */
  joinSchool: z.object({ schoolId: Id, line: RankLine.default("military") }),
  /** Advance to the next school tier (level, trial quest and silver fee checked by the server). */
  advanceTier: Empty,
  /** Leave the current school using a resignation letter; old school skills are kept but locked. */
  resignSchool: Empty,
  /** Pick the main path at Lv 20 or the sub path at Lv 60 (GAME_SPEC 4.5). Permanent. */
  choosePath: z.object({ slot: z.enum(["main", "sub"]), pathId: Id }),
  /** Trial ground (tutorial lesson 9): borrow a school's signature skill while standing in the area. */
  trySchoolSkill: z.object({ schoolId: Id }),
  /** Start the solo graduation battle (tutorial lesson 10); the server answers with "zoneChange". */
  startGraduation: Empty,
  /** Leave an instance and return to its return zone; the server answers with "zoneChange". */
  leaveInstance: Empty,
  /** Step through a warp gate of the current zone (meta.portals); the server checks the distance and answers "zoneChange". */
  usePortal: z.object({ portalId: Id }),

  // ── phase 4: loyal-guard bot and offline camp (GAME_SPEC 3.3–3.4) ──
  /** Save bot settings (validated by BotSettings; ids checked against data). Completes tut_05's bot_setup. */
  setBotSettings: z.object({ settings: BotSettings }),
  /** Start auto mode: needs saved settings and edict-token time. The server drains tokens by its own clock. */
  botStart: Empty,
  botStop: Empty,
  /** Buy one block of bot time with silver (bot.json purchase; limited per server day, capped at max stored). */
  buyBotTime: Empty,
  /** Claim the pending offline-camp reward computed by the server at login. */
  claimCamp: Empty,
  /** Upgrade the training camp one tier with silver (camp.json tierUpgradeCost). */
  upgradeCamp: Empty,

  // ── phase 5: equipment (GAME_SPEC 6) — all at a blacksmith NPC in range ──
  /**
   * ตีบวก one level: stones + silver; `protect` uses a ยันต์คุ้มกัน (only consumed on steps that can lose a level),
   * `fortune` a ยันต์มงคล. Bag or equipped items. The server rolls; the client only asks.
   */
  enhance: z.object({
    itemId: z.uuid(),
    protect: z.boolean().default(false),
    fortune: z.boolean().default(false),
  }),
  /** Craft a known recipe; `catalystItemId` (item definition id) fixes the first option line. */
  craft: z.object({ recipeId: Id, catalystItemId: Id.optional() }),
  /** ขัดเกลา: re-roll the value of one random unlocked line; each locked line costs one option seal. */
  refine: z.object({ itemId: z.uuid(), locks: z.array(z.number().int().min(0).max(5)).max(5) }),
  /** ย่อย a bag item into materials and option fragments. */
  dismantle: z.object({ itemId: z.uuid() }),
  /** Take up a crafting profession (at most crafting.json maxProfessions). */
  learnProfession: z.object({ craftType: CraftType }),
  /** Learn a recipe: NPC recipes for silver, boss/quest recipes by reading the scroll from the bag. */
  learnRecipe: z.object({ recipeId: Id }),
  /** Ask for the "crafting" state again. */
  crafting: Empty,
  // ── end phase 5: equipment ──
  // ── phase 5: followers (GAME_SPEC 5) ──
  /** Ask for the barracks ("followers" message). */
  followers: Empty,
  /** Open a recruit camp at a recruiter NPC in range ("recruitCamp" message). */
  recruitOpen: z.object({ npcId: Id }),
  /** Re-roll the camp now, for silver or an urgent recruitment notice. */
  recruitRefresh: z.object({ npcId: Id, useNotice: z.boolean().optional() }),
  hireMercenary: z.object({ npcId: Id, slot: z.number().int().min(0).max(31) }),
  dismissMercenary: z.object({ mercenaryId: z.uuid() }),
  /** At a drill master: promote to the chosen next-tier class (token, line material and fee checked server side). */
  promoteMercenary: z.object({ npcId: Id, mercenaryId: z.uuid(), classId: Id }),
  /** At a drill master: switch to another line of the same tier with a line-change manual. */
  changeMercenaryLine: z.object({ npcId: Id, mercenaryId: z.uuid(), classId: Id }),
  useGrowthTonic: z.object({ mercenaryId: z.uuid() }),
  /** Use a wound salve on an injured follower. */
  healFollower: z.object({ kind: z.enum(["mercenary", "general"]), id: z.uuid() }),
  deployFollower: z.object({ kind: z.enum(["mercenary", "general"]), id: z.uuid() }),
  recallFollower: z.object({ kind: z.enum(["mercenary", "general"]), id: z.uuid() }),
  /** Command for every deployed follower: follow (no fighting), attack (engage nearby), defend (protect the owner). */
  followerCommand: z.object({ mode: z.enum(["follow", "attack", "defend"]) }),
  expandBarracks: Empty,
  summonGenerals: z.object({
    bannerId: Id,
    count: z.union([z.literal(1), z.literal(10)]),
    pay: z.enum(["jade", "bound_jade", "ticket"]),
  }),
  /** Merge a copy (or stand-in souls when materialId is omitted) into the target; confirm = second confirmation. */
  /** ปลดขุนพล: release a general for good. `confirm` is needed for SSR/UR or a general with levels or stars. */
  /** รวมดาวอัตโนมัติ on / off; turning it on also merges the duplicates already held. */
  setAutoMerge: z.object({ enabled: z.boolean() }),
  releaseGeneral: z.object({ generalId: z.uuid(), confirm: z.boolean() }),
  mergeGenerals: z.object({ targetId: z.uuid(), materialId: z.uuid().optional(), confirm: z.boolean() }),
  summonShopBuy: z.object({ offerId: Id, generalId: Id.optional() }),
  useGeneralExpManual: z.object({ generalId: z.uuid(), qty: z.number().int().min(1).max(999) }),
  // ── end phase 5: followers ──
  // ── phase 6: court (GAME_SPEC 7). Actions marked "envoy" need a court envoy NPC in range. ──
  /** Ask for the "court" state (and the exam state) again. */
  court: Empty,
  /** Envoy: report today's completed ราชโองการ (favour, merit, silver; the first one unlocks favour). */
  edictComplete: z.object({ npcId: Id }),
  /** Envoy: ถวายบรรณาการ (silver or a rare gift → favour; limited per server day). */
  tribute: z.object({ npcId: Id, tributeId: Id }),
  /** Envoy: promote one rank in the character's line; toRank must be exactly one above the current rank. */
  promoteRank: z.object({ npcId: Id, toRank: z.number().int().min(1).max(9) }),
  /** Envoy: claim a favour reward tier once per season. */
  claimFavorReward: z.object({ npcId: Id, rewardId: Id }),
  /** Envoy: เข้าเฝ้าฮ่องเต้ (rank 3+), once per server day. */
  audience: z.object({ npcId: Id }),
  /** Envoy: sit this week's exam while its window is open (one attempt per period). */
  examStart: z.object({ npcId: Id }),
  /** Answer exam question `index` with choice `choice` (the shuffled order the server sent). Checked on the server. */
  examAnswer: z.object({ index: z.number().int().min(0).max(99), choice: z.number().int().min(0).max(3) }),
  /** ถวายฎีกากล่าวโทษ another player (rank 3+, once per server week, silver cost; evidence attached by the server). */
  fileMemorial: z.object({ targetName: z.string().trim().min(1).max(32), charge: Id }),
  /** Rank 2+ vote on an open memorial. */
  voteMemorial: z.object({ memorialId: z.uuid(), support: z.boolean() }),
  /** Answer this week's eunuch event. */
  eunuchRespond: z.object({ choiceId: Id }),
  /** After exile: take the redemption task or join the rebels. */
  exileChoose: z.object({ path: z.enum(["redeem", "rebel"]) }),
  /** Envoy: report a finished redemption task (ends the exile). */
  redeemComplete: z.object({ npcId: Id }),
  // ── end phase 6: court ──
  // ── phase 7: Item Mall (GAME_SPEC 3.5) ──
  /** Ask for the Item Mall state ("mall" + "wallet" messages). */
  mallOpen: Empty,
  /** Buy a mall product: the price comes from shop.json on the server; repeats of idempotencyKey charge once. */
  mallBuy: MallBuyMsg,
  /** Claim today's เบี้ยหวัดขุนนาง bound jade (once per server day while the monthly package runs). */
  claimMonthly: Empty,
  // ── end phase 7 ──
} as const;
export type ClientMessageType = keyof typeof ClientMessages;

export const ServerMessages = {
  /** Sent when the server rejects or corrects something the client did. */
  correction: z.object({ x: z.number(), z: z.number(), seq: z.number().int() }),
  kicked: z.object({ reason: z.enum(["duplicate_login", "server_shutdown"]) }),
} as const;

/** Validate an incoming client message. Returns null for anything malformed (caller logs and drops it). */
export function parseClientMessage<T extends ClientMessageType>(
  type: T,
  payload: unknown,
): z.infer<(typeof ClientMessages)[T]> | null {
  const result = ClientMessages[type].safeParse(payload);
  return result.success ? (result.data as z.infer<(typeof ClientMessages)[T]>) : null;
}
