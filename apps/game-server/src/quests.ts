import type { GameData, QuestDef, QuestState as QuestStateMsg } from "@mk7/shared";

/** One quest's progress for one character (mirrors the QuestProgress row). */
export interface QuestState {
  questId: string;
  status: "active" | "completed";
  /** Progress per objective, same order as quests.json. */
  counts: number[];
  /** talk_school_masters: school master NPC ids already talked to (each counts once). */
  seen: string[];
}

/** Something the player did that may advance an objective (GAME_SPEC 9.8 / 4.3.1 tutorial). */
export type QuestEvent =
  | { type: "talk"; npcId: string }
  | { type: "kill"; monsterId: string }
  | { type: "equip"; slot: string }
  | { type: "use_item"; itemId: string }
  | { type: "study" }
  | { type: "bot_setup" }
  // phase 6: a daily imperial edict was reported to the court envoy (tutorial lesson 8)
  | { type: "edict" };

export interface QuestContext {
  level: number;
  school: string | null;
  schoolTier: number;
  quests: ReadonlyMap<string, QuestState>;
}

export function newQuestState(def: QuestDef): QuestState {
  return { questId: def.id, status: "active", counts: def.objectives.map(() => 0), seen: [] };
}

/** Parse the stored progress JSON defensively (rows written by older code may lack fields). */
export function parseProgress(def: QuestDef, raw: unknown): { counts: number[]; seen: string[] } {
  const r = (raw ?? {}) as { counts?: unknown; seen?: unknown };
  const counts = def.objectives.map((_, i) => {
    const v = Array.isArray(r.counts) ? Number(r.counts[i]) : 0;
    return Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
  });
  const seen = Array.isArray(r.seen) ? r.seen.filter((x): x is string => typeof x === "string") : [];
  return { counts, seen };
}

export function isComplete(def: QuestDef, counts: readonly number[]): boolean {
  return def.objectives.every((o, i) => (counts[i] ?? 0) >= o.count);
}

/** The tier whose trial this quest is, if any (school_tiers.json trialQuestId). */
function trialTier(data: GameData, questId: string): number | null {
  return data.schoolTiers.tiers.find((t) => t.trialQuestId === questId)?.tier ?? null;
}

/** Could the character accept this quest now? (level, prerequisite, not taken; trials: right school tier). */
export function canAccept(data: GameData, def: QuestDef, ctx: QuestContext): boolean {
  if (ctx.quests.has(def.id)) return false;
  if (ctx.level < def.levelReq) return false;
  if (def.requires && ctx.quests.get(def.requires)?.status !== "completed") return false;
  const tier = trialTier(data, def.id);
  if (tier !== null && (!ctx.school || ctx.schoolTier !== tier - 1)) return false;
  if (def.giver === "school_master" && !ctx.school) return false;
  return true;
}

/** Does this NPC hand out / take back this quest? */
export function isGiver(data: GameData, def: QuestDef, npcId: string, school: string | null): boolean {
  if (!def.giver) return false;
  if (def.giver === "school_master")
    return !!school && data.schools.find((s) => s.id === school)?.masterNpcId === npcId;
  return def.giver === npcId;
}

/**
 * Advance every active quest that this event matches. Returns the quests that changed.
 * Progress is capped at each objective's count, so repeating an action never over-counts.
 */
export function applyQuestEvent(
  data: GameData,
  quests: Map<string, QuestState>,
  ev: QuestEvent,
): QuestState[] {
  const changed: QuestState[] = [];
  for (const q of quests.values()) {
    if (q.status !== "active") continue;
    const def = data.quests.find((d) => d.id === q.questId);
    if (!def) continue;
    let touched = false;
    def.objectives.forEach((o, i) => {
      const cur = q.counts[i] ?? 0;
      if (cur >= o.count) return;
      let add = 0;
      switch (o.type) {
        case "talk":
          if (ev.type === "talk" && ev.npcId === o.npcId) add = o.count - cur;
          break;
        case "talk_school_masters": {
          if (ev.type !== "talk") break;
          const npc = data.npcs.find((n) => n.id === ev.npcId);
          if (npc?.role === "school_master" && !q.seen.includes(npc.id)) {
            q.seen.push(npc.id);
            add = 1;
          }
          break;
        }
        case "kill":
          if (ev.type === "kill" && ev.monsterId === o.monsterId) add = 1;
          break;
        case "equip":
          if (ev.type === "equip" && (!o.slot || ev.slot === o.slot)) add = o.count - cur;
          break;
        case "use_item":
          if (ev.type === "use_item" && (!o.itemId || ev.itemId === o.itemId)) add = 1;
          break;
        case "study":
          if (ev.type === "study") add = 1;
          break;
        case "bot_setup":
          // Saving bot settings (setBotSettings) sends this.
          if (ev.type === "bot_setup") add = o.count - cur;
          break;
        case "edict": // phase 6
          if (ev.type === "edict") add = 1;
          break;
      }
      if (add > 0) {
        q.counts[i] = Math.min(o.count, cur + add);
        touched = true;
      }
    });
    if (touched) changed.push(q);
  }
  return changed;
}

export function questsMessage(data: GameData, ctx: QuestContext) {
  const active: QuestStateMsg[] = [];
  const completed: string[] = [];
  for (const q of ctx.quests.values()) {
    if (q.status === "completed") completed.push(q.questId);
    else {
      const def = data.quests.find((d) => d.id === q.questId);
      active.push({
        questId: q.questId,
        progress: [...q.counts],
        complete: !!def && isComplete(def, q.counts),
      });
    }
  }
  const available = data.quests.filter((d) => canAccept(data, d, ctx)).map((d) => d.id);
  return { active, completed, available };
}
