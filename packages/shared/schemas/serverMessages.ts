/**
 * Server → client message payloads (TypeScript types only: the server is trusted, the client renders them).
 * Phase 2 messages (me, inventory, loot, gain, error, rateEvents, fx, kicked) are documented in
 * apps/game-server/src/rooms/WorldRoom.ts; phase 3 adds the ones below.
 */
import type { StatBlock } from "./data.ts";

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
  | { kind: "startGraduation" };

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
