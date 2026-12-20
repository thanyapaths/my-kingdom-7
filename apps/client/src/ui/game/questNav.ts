import { gameData, type QuestDef, type QuestsMsg } from "@mk7/shared";
import { questDef } from "./progression.ts";

/** Marker over an NPC's head: a quest to hand in, someone to talk to for a quest, or a new quest. */
export type NpcMarker = "turnIn" | "talk" | "available";

const PRIORITY: Record<NpcMarker, number> = { turnIn: 3, talk: 2, available: 1 };

/** NPC that gives (and takes back) a quest; "school_master" means the master of the character's school. */
export function questGiver(def: QuestDef, school: string | null): string | null {
  if (!def.giver) return null;
  if (def.giver === "school_master")
    return school ? (gameData().schools.find((s) => s.id === school)?.masterNpcId ?? null) : null;
  return def.giver;
}

/** npcId → the marker to show over that NPC (highest priority wins). */
export function npcQuestMarkers(quests: QuestsMsg | null, school: string | null): Map<string, NpcMarker> {
  const out = new Map<string, NpcMarker>();
  if (!quests) return out;
  const put = (npcId: string | null | undefined, m: NpcMarker) => {
    if (!npcId) return;
    const cur = out.get(npcId);
    if (!cur || PRIORITY[m] > PRIORITY[cur]) out.set(npcId, m);
  };
  for (const id of quests.available) {
    const def = questDef(id);
    if (def) put(questGiver(def, school), "available");
  }
  for (const st of quests.active) {
    const def = questDef(st.questId);
    if (!def) continue;
    if (st.complete) {
      put(questGiver(def, school), "turnIn");
      continue;
    }
    def.objectives.forEach((o, i) => {
      if (o.type === "talk" && (st.progress[i] ?? 0) < o.count) put(o.npcId, "talk");
    });
  }
  return out;
}

/** Where the "go" button of a tracked quest leads. */
export type QuestGoal =
  | { kind: "npc"; npcId: string }
  /** Any school master not talked to yet (the server counts each once). */
  | { kind: "npcRole"; role: string }
  | { kind: "monster"; monsterId: string }
  | { kind: "window"; window: "inventory" | "skills" | "bot" | "court" };

/** The next thing to do for a quest: hand it in, else its first unfinished objective. */
export function questGoal(
  questId: string,
  quests: QuestsMsg | null,
  school: string | null,
): QuestGoal | null {
  const def = questDef(questId);
  const st = quests?.active.find((a) => a.questId === questId);
  if (!def) return null;
  if (!st) {
    // Not taken yet: go to whoever hands it out.
    const npcId = quests?.available.includes(questId) ? questGiver(def, school) : null;
    return npcId ? { kind: "npc", npcId } : null;
  }
  if (st.complete) {
    const npcId = questGiver(def, school);
    return npcId ? { kind: "npc", npcId } : null;
  }
  for (let i = 0; i < def.objectives.length; i++) {
    const o = def.objectives[i]!;
    if ((st.progress[i] ?? 0) >= o.count) continue;
    switch (o.type) {
      case "talk":
        return o.npcId ? { kind: "npc", npcId: o.npcId } : null;
      case "kill":
        return o.monsterId ? { kind: "monster", monsterId: o.monsterId } : null;
      case "talk_school_masters":
        return { kind: "npcRole", role: "school_master" };
      case "equip":
      case "use_item":
        return { kind: "window", window: "inventory" };
      case "study":
        return { kind: "window", window: "skills" };
      case "bot_setup":
        return { kind: "window", window: "bot" };
      case "edict":
        return { kind: "window", window: "court" };
    }
  }
  return null;
}

/** Spot to walk to for a goal in this zone (NPC positions from the zone file, monsters from spawns.json). */
export function goalPoint(
  goal: QuestGoal,
  zoneId: string,
  zoneNpcs: readonly { npcId: string; x: number; z: number }[],
  from: { x: number; z: number },
  skipNpcs: ReadonlySet<string> = new Set(),
): { x: number; z: number; npcId?: string } | null {
  const near = <T extends { x: number; z: number }>(list: T[]) =>
    list.sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))[0] ??
    null;
  if (goal.kind === "npc") {
    const n = near(zoneNpcs.filter((x) => x.npcId === goal.npcId));
    return n ? { x: n.x, z: n.z, npcId: n.npcId } : null;
  }
  if (goal.kind === "npcRole") {
    const ids = new Set(
      gameData()
        .npcs.filter((n) => n.role === goal.role)
        .map((n) => n.id),
    );
    const n = near(zoneNpcs.filter((x) => ids.has(x.npcId) && !skipNpcs.has(x.npcId)));
    return n ? { x: n.x, z: n.z, npcId: n.npcId } : null;
  }
  if (goal.kind === "monster") {
    const spots = (gameData().spawns[zoneId] ?? []).filter((s) => s.monsterId === goal.monsterId);
    const s = near(spots.map((p) => ({ x: p.x, z: p.z })));
    return s;
  }
  return null;
}
