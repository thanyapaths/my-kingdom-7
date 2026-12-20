/**
 * Server → client message payloads (TypeScript types only: the server is trusted, the client renders them).
 * Phase 2 messages (me, inventory, loot, gain, error, rateEvents, fx, kicked) are documented in
 * apps/game-server/src/rooms/WorldRoom.ts; phase 3 adds the ones below.
 */
import type { StatBlock } from "./data.ts";
import type { BotSettings } from "./game.ts";
import type { CraftGrade, CraftType, ItemOptionsData, OptionLine } from "./equipment.ts"; // phase 5: equipment
import type { ExamGrade, ExamTitle, RankLine } from "./court.ts"; // phase 6: court
import type { LocalizedText } from "./data.ts"; // phase 6: court

export interface KnownSkill {
  skillId: string;
  level: number;
  enlightened: boolean;
  /** False when the skill belongs to a school the character resigned from (kept but unusable). */
  usable: boolean;
}

/** "skills": sent on join and after any change. */
export interface SkillsMsg {
  known: KnownSkill[];
  hotbar: (string | null)[];
  /** skillId → epoch ms when it is ready again (server clock). */
  cooldowns: Record<string, number>;
  /** Temporary trial-ground skill, if any. */
  trialSkill: string | null;
}

/** "progress": character build; sent on join and after any change. */
export interface ProgressMsg {
  baseStats: StatBlock;
  unspentStatPoints: number;
  freeStatResets: number;
  school: string | null;
  schoolTier: number;
  /** Schools left with a resignation letter (their skills stay locked). */
  formerSchools: string[];
  mainPath: string | null;
  subPath: string | null;
  stance: "balanced" | "offense" | "defense" | "void";
  stanceReadyAt: number;
  /** meridianId → points opened (0–5). */
  meridians: Record<string, number>;
  rankMilitary: number;
  /** Phase 6: civil rank (สายบุ๋น) and the character's rank line (null = still a recruit). */
  rankCivil: number;
  rankLine: RankLine | null;
  /** Secret skill unlocked by a path synergy, if any. */
  synergySkill: string | null;
  deviation: boolean;
}

export interface QuestState {
  questId: string;
  /** Progress per objective, same order as quests.json. */
  progress: number[];
  complete: boolean;
}

/** "quests": sent on join and after any change. */
export interface QuestsMsg {
  active: QuestState[];
  completed: string[];
  /** Quests the character could accept now (level and prerequisite met). */
  available: string[];
}

export type NpcOption =
  | { kind: "accept"; questId: string }
  | { kind: "turnIn"; questId: string }
  | { kind: "shop"; items: { itemId: string; price: number }[] }
  | { kind: "joinSchool"; schoolId: string }
  | { kind: "advanceTier"; tier: number; fee: number; levelReq: number }
  | { kind: "trySchoolSkill"; schoolId: string; skillId: string }
  | { kind: "startGraduation" }
  // phase 5: equipment — the blacksmith's forge window (enhance, craft, refine, dismantle).
  | { kind: "forge" };

/** "npc": reply to npcTalk. */
export interface NpcMsg {
  npcId: string;
  options: NpcOption[];
}

/** "zoneChange": the character was moved to another zone/instance; the client leaves and joins `zone:<zoneId>`. */
export interface ZoneChangeMsg {
  zoneId: string;
}

/** Extra "fx" events added in phase 3 (alongside hit/death). */
export type SkillFx =
  | { t: "skill"; src: string; skillId: string; targetId?: string; x: number; z: number; combo?: string }
  | { t: "buff"; id: string; stat: string; durationMs: number; x: number; z: number }
  | { t: "heal"; id: string; amount: number; x: number; z: number }
  | { t: "enlightened"; skillId: string };

// ── phase 4: loyal-guard bot and offline camp (GAME_SPEC 3.3–3.4) ──

/** "bot": sent on join and after any bot change (settings, start/stop, purchase, daily grant, tokens ran out). */
export interface BotMsg {
  settings: BotSettings | null;
  active: boolean;
  /** Edict-token time left, in seconds, as of `asOf` (server clock). While active it drains 1 s per second. */
  storedSeconds: number;
  asOf: number;
  maxStoredSeconds: number;
  purchasesToday: number;
  maxPurchasesPerDay: number;
  purchaseSeconds: number;
  purchasePriceSilver: number;
  /** EXP/qi multiplier while the bot is active (0.8). */
  gainMultiplier: number;
  /** Why the bot last stopped on the server side, if it did ("tokens" = ran out, "zone" = left the zone). */
  stoppedReason?: "tokens" | "zone" | "dead";
}

export interface CampPending {
  /** Server timestamps; the elapsed time is never taken from the client. */
  logoutAt: number;
  computedAt: number;
  elapsedSeconds: number;
  /** True when the 12 h cap cut the elapsed time. */
  capped: boolean;
  capHours: number;
  exp: number;
  qi: number;
  silver: number;
  items: { itemId: string; qty: number }[];
}

/** "camp": sent on join and after claimCamp / upgradeCamp. */
export interface CampMsg {
  pending: CampPending | null;
  campTier: number;
  /** Silver for the next tier, or null at max tier. */
  nextUpgradeCost: number | null;
}

// ── phase 5: equipment (GAME_SPEC 6) ──

/** Extra fields of an equipment entry in "inventory" (alongside id, itemDefId, grade, enhance …). */
export interface InventoryEquipmentFields {
  enhanceFailStack: number;
  /** Rolled option lines; null for items bought from shops or given by quests. */
  options: ItemOptionsData | null;
  /** ลายเซ็นช่าง: the crafter's character name (superior and masterwork crafts). */
  craftedBy: string | null;
}

export interface ProfessionState {
  craftType: CraftType;
  level: number;
  exp: number;
  /** EXP needed for the next level; 0 at the max level. */
  expToNext: number;
}

/** "crafting": professions and known recipes; sent on join and after any change. */
export interface CraftingMsg {
  professions: ProfessionState[];
  maxProfessions: number;
  recipes: string[];
}

/** "enhanceResult": answer to "enhance". */
export interface EnhanceResultMsg {
  itemId: string;
  itemDefId: string;
  success: boolean;
  from: number;
  to: number;
  /** The chance that was rolled against (after rate, fail stack and talisman). */
  chance: number;
  failStack: number;
  /** The protection talisman kept the level. */
  saved: boolean;
}

/** "craftResult": answer to "craft". */
export interface CraftResultMsg {
  itemId: string;
  itemDefId: string;
  craftGrade: CraftGrade;
  grade: string;
  options: OptionLine[];
  signed: boolean;
  profession: ProfessionState;
  levelUp: boolean;
}

/** "refineResult": answer to "refine". */
export interface RefineResultMsg {
  itemId: string;
  line: number;
  before: OptionLine;
  after: OptionLine;
}

/** "dismantleResult": answer to "dismantle". */
export interface DismantleResultMsg {
  itemDefId: string;
  items: { itemId: string; qty: number }[];
}

/** "enhanceAnnounce": broadcast to the zone when someone reaches +6 or higher (players can hide these). */
export interface EnhanceAnnounceMsg {
  name: string;
  itemDefId: string;
  level: number;
}
// ── end phase 5: equipment ──
// ── phase 5: followers (GAME_SPEC 5) ──

export type FollowerMode = "follow" | "attack" | "defend";

export interface MercenaryView {
  id: string;
  /** The localised name is built from the seed (mercenaryName). */
  seed: number;
  classId: string;
  tier: number;
  level: number;
  exp: number;
  expToNext: number;
  quality: number;
  traits: string[];
  originRegionId: string;
  morale: number;
  unpaidDays: number;
  dailyWage: number;
  /** Primary stats (class base + spread + growth + promotion bonuses). */
  primary: { str: number; agi: number; int: number; vit: number; spi: number; hp: number };
  combat: { maxHp: number; atk: number; def: number };
  tonic: boolean;
  /** Epoch ms (server clock) until the injury heals, or null. */
  injuredUntil: number | null;
  deployed: boolean;
}

export interface GeneralView {
  id: string;
  generalDefId: string;
  level: number;
  exp: number;
  expToNext: number;
  stars: number;
  loyalty: number;
  /** False when the owner's rank is below the general's requirement (50% strength, loyalty drops). */
  rankMet: boolean;
  combat: { maxHp: number; atk: number; def: number };
  injuredUntil: number | null;
  deployed: boolean;
}

/** "followers": the barracks, sent on join and after every follower change. */
export interface FollowersMsg {
  mercenaries: MercenaryView[];
  generals: GeneralView[];
  /** Mercenaries only (generals have their own roster below). */
  barracks: { used: number; capacity: number; max: number; nextExpandCost: number | null };
  /** ช่องขุนพล: generals held / slots; more slots are sold in the Item Mall. */
  generalRoster: { used: number; capacity: number; max: number };
  /** รวมดาวอัตโนมัติ: duplicates merge as soon as they are obtained. */
  autoMerge: boolean;
  slots: { openWorld: number; dungeon: number; maxGenerals: number; inInstance: boolean };
  summonPoints: number;
  /** Jade balances for the summon window (phase 7: also pushed on their own as "wallet", see schemas/mall.ts). */
  jade: number;
  boundJade: number;
  /** bannerId → pity counters. */
  pity: Record<string, { sinceSR: number; sinceSSR: number; sinceUR: number; sinceUSR?: number }>;
  mode: FollowerMode;
  /** Active bond ids. */
  bonds: string[];
  /** Server clock when the message was built (injury countdowns). */
  asOf: number;
}

export interface ApplicantView {
  slot: number;
  seed: number;
  quality: number;
  traits: string[];
  originRegionId: string;
  hireCost: number;
  dailyWage: number;
  primary: { str: number; agi: number; int: number; vit: number; spi: number; hp: number };
}

/** "recruitCamp": reply to recruitOpen / recruitRefresh / hireMercenary. Hired slots are null. */
export interface RecruitCampMsg {
  npcId: string;
  applicants: (ApplicantView | null)[];
  refreshesAt: number;
  refreshCost: number;
}

/** "summonResult": reply to summonGenerals. */
export interface SummonResultMsg {
  bannerId: string;
  results: {
    generalId: string;
    rarity: string;
    forced: "sr" | "ssr" | "ur" | "usr" | null;
    isNew: boolean;
    soulItemId?: string;
  }[];
  pointsGained: number;
  paidWith: "jade" | "bound_jade" | "ticket";
  /** Generals that auto-merged after this summon, with their new stars (one entry per general kept). */
  autoMerged: { generalId: string; stars: number }[];
}

/** "followerGrowth": a mercenary levelled up and rolled its stats (green numbers, gold for a leap). */
export interface FollowerGrowthMsg {
  mercenaryId: string;
  level: number;
  gains: { str: number; agi: number; int: number; vit: number; spi: number; hp: number };
  leaps: string[];
}

/** "followerEvent": toasts for things that happen to followers. */
export type FollowerEventMsg =
  | { kind: "injured"; followerKind: "mercenary" | "general"; id: string }
  | { kind: "deserted"; names: number[] }
  | { kind: "wages"; paid: number; unpaid: number }
  | { kind: "disobeyed"; generalDefId: string }
  | { kind: "promoted"; mercenaryId: string; classId: string }
  | { kind: "merged"; generalId: string; stars: number; manuals: number }
  | { kind: "levelUp"; followerKind: "general"; id: string; level: number };

/** "followerNpc": the player talked to a recruiter or a drill master in range. */
export interface FollowerNpcMsg {
  npcId: string;
  role: "recruiter" | "drill_master";
}
// ── end phase 5: followers ──

// ───────────────────────────── phase 6: court (GAME_SPEC 7) ─────────────────────────────

export type CourtStatus = "loyal" | "exiled" | "rebel";

/** A memorial (ฎีกากล่าวโทษ) as one player sees it. */
export interface MemorialView {
  id: string;
  accuserName: string;
  targetName: string;
  charge: string;
  evidence: number;
  status: "open" | "resolved";
  /** Server time the votes close and the court decides. */
  resolveAt: number;
  support: number;
  oppose: number;
  /** This player's vote, if any. */
  myVote: boolean | null;
  /** Set once resolved. */
  success: boolean | null;
}

/** One exam question as sent to the client: never the answer. Choices are in this attempt's shuffled order. */
export interface ExamQuestionView {
  index: number;
  total: number;
  text: LocalizedText;
  choices: LocalizedText[];
  /** Server time after which the question counts as wrong. */
  deadline: number;
}

/** "exam": the weekly exam (สอบจอหงวน) state; sent with "court", after start and after every answer. */
export interface ExamMsg {
  asOf: number;
  periodId: string;
  opensAt: number;
  closesAt: number;
  open: boolean;
  levelReq: number;
  status: "none" | "active" | "finished";
  total: number;
  score: number;
  /** Results of the questions answered so far (correct / late), in order. Only true/false: no answer key. */
  answered: { correct: boolean; late: boolean }[];
  question: ExamQuestionView | null;
  grade: ExamGrade | null;
  title: ExamTitle | null;
  bestGrade: ExamGrade | null;
}

/** "court": the character's standing at court; sent on join and after every court change. */
export interface CourtMsg {
  asOf: number;
  day: string;
  week: string;
  season: { id: string; number: number; emperorId: string; start: string; end: string };
  line: RankLine | null;
  rankMilitary: number;
  rankCivil: number;
  rank: number;
  meritMilitary: number;
  meritCivil: number;
  favor: number;
  favorUnlocked: boolean;
  status: CourtStatus;
  /** "redeem" once the exiled character took the redemption task. */
  exilePath: "redeem" | null;
  redemptionKills: number;
  bestExamGrade: ExamGrade | null;
  titles: string[];
  /** Favour reward ids claimed this season. */
  rewardsClaimed: string[];
  /** Today's edict (null below the edict level or while exiled). */
  edict: { id: string; count: number; done: boolean } | null;
  tributesToday: number;
  audienceToday: boolean;
  killMeritToday: number;
  /** This week's eunuch event. outcome is set once answered. */
  eunuch: {
    eventId: string;
    choiceId: string | null;
    outcome: LocalizedText | null;
    favor: number | null;
  } | null;
  memorials: {
    filedThisWeek: boolean;
    mine: MemorialView[];
    againstMe: MemorialView[];
    /** Open memorials this character may vote on (rank 2 and better). */
    votable: MemorialView[];
  };
  /** Unused battle trophies (evidence) by defeated player. */
  trophies: { targetName: string; count: number }[];
  /** Season buff from rewards (marriage), percent by stat. */
  buff: Partial<Record<"hp" | "atk" | "matk" | "def", number>>;
}

/** "courtNpc": the court envoy was talked to (the client opens the court window there). */
export interface CourtNpcMsg {
  npcId: string;
}

/** "courtEvent": something happened at court, for toasts. */
export type CourtEventMsg =
  | { kind: "favor"; delta: number; favor: number; reason: string }
  | { kind: "rank"; line: RankLine; from: number; to: number; reason: string }
  | { kind: "unlocked"; favor: number }
  | { kind: "exiled"; favor: number }
  | { kind: "redeemed"; favor: number }
  | { kind: "rebel" }
  | { kind: "reward"; rewardId: string }
  | { kind: "eunuch"; text: LocalizedText; favor: number }
  | { kind: "examGraded"; score: number; grade: ExamGrade | null }
  | { kind: "examTitle"; title: ExamTitle }
  | { kind: "memorialFiled"; targetName: string }
  | { kind: "memorialResolved"; id: string; success: boolean; role: "accuser" | "target" }
  | { kind: "audience"; line: LocalizedText; favor: number };

/** "shopDone": an NPC shop trade went through (for a toast). `silver` is the change: + sold, − bought. */
export interface ShopDoneMsg {
  kind: "buy" | "sell" | "buyback";
  silver: number;
  /** Items bought (buy), stacks sold (sell) or 1 (buyback). */
  count: number;
  itemDefId?: string;
}
