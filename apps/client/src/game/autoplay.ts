import { gameData, type BotSettings, type ItemDef, type SkillDef } from "@mk7/shared";

/**
 * Loyal-guard auto play (GAME_SPEC 3.3): pure decision logic. The automation runs on the client but only
 * produces the same intents a player can send (attack / moveTo / useSkill / useItem, plus botStop); the
 * server validates every one of them exactly as it does for manual play. Nothing here computes rewards,
 * damage or bot time: the wiring in session.ts only calls `decideAuto` while the server says the bot is active.
 */

export interface Point {
  x: number;
  z: number;
}

export interface AutoSelf extends Point {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  level: number;
  dead: boolean;
  /** What the server says we are attacking ("" = nothing). */
  targetId: string;
}

export interface AutoMonster extends Point {
  id: string;
  defId: string;
  dead: boolean;
}

export interface AutoBagItem {
  id: string;
  itemDefId: string;
  qty: number;
  location: string;
}

export interface AutoView {
  /** Client clock (ms): only for local send throttles and potion re-use spacing. */
  now: number;
  /** Server clock estimate (ms): skill cooldowns from the "skills" message are server timestamps. */
  serverNow: number;
  self: AutoSelf;
  monsters: readonly AutoMonster[];
  known: readonly { skillId: string; usable: boolean }[];
  cooldowns: Readonly<Record<string, number>>;
  /** Bag contents and free cells; null while the inventory has not arrived yet. */
  bag: { items: readonly AutoBagItem[]; free: number } | null;
  /** Reach of the equipped weapon (skills with range 0 use it). */
  attackRange: number;
  /** Where "return to camp" walks to (the zone's spawn point). */
  spawn: Point;
}

export type AutoAction =
  | { type: "attack"; targetId: string }
  | { type: "useSkill"; skillId: string; targetId?: string }
  | { type: "useItem"; itemId: string }
  | { type: "moveTo"; x: number; z: number }
  | { type: "botStop"; reason: "bag_full" };

/** Mutable bookkeeping between decisions (plain data so tests can inspect it). */
export interface AutoState {
  /** The character's position when auto mode started: targets are picked within huntRadius of it. */
  anchor: Point;
  targetId: string | null;
  lastAttackId: string | null;
  lastAttackAt: number;
  lastMoveAt: number;
  lastCastAt: number;
  /** skillId → client ms when we last sent it (wait for the server's cooldown before trying again). */
  castSentAt: Record<string, number>;
  /** itemDefId → client ms when we last drank it. */
  potionUsedAt: Record<string, number>;
  /** Set once the bot decided to stop (bag full): nothing more is sent until a new start. */
  done: boolean;
}

export interface AutoLookup {
  skill(id: string): SkillDef | undefined;
  item(id: string): ItemDef | undefined;
}

export const defaultLookup: AutoLookup = {
  skill: (id) => gameData().skillById.get(id),
  item: (id) => gameData().itemById.get(id),
};

/** How often the session asks for a decision. */
export const AUTO_TICK_MS = 200;
/** Re-send "attack" for the same target at most this often (the server keeps auto-attacking on its own). */
export const ATTACK_RESEND_MS = 1500;
export const MOVE_RESEND_MS = 2000;
/** Minimum gap between two skill casts (lets the "skills" message with the new cooldown arrive). */
export const CAST_GAP_MS = 400;
/** After sending a skill, do not try the same one again for this long even if no cooldown arrived yet. */
export const CAST_PENDING_MS = 1500;
/** Walk back to the anchor when idle and further than this from it. */
export const ANCHOR_SLACK = 3;
/** Extra reach allowed on top of a skill's range (positions differ slightly from the server's). */
const RANGE_SLACK = 0.5;

export function newAutoState(anchor: Point): AutoState {
  return {
    anchor: { x: anchor.x, z: anchor.z },
    targetId: null,
    lastAttackId: null,
    lastAttackAt: -Infinity,
    lastMoveAt: -Infinity,
    lastCastAt: -Infinity,
    castSentAt: {},
    potionUsedAt: {},
    done: false,
  };
}

export const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * The monster to fight: keep the current one while it is still valid (no flip-flopping between two boars),
 * otherwise the living target monster nearest to the character whose position is within huntRadius of the
 * anchor. An empty targetMonsterIds list means "any monster".
 */
export function pickTarget(
  settings: Pick<BotSettings, "huntRadius" | "targetMonsterIds">,
  anchor: Point,
  self: Point,
  monsters: readonly AutoMonster[],
  currentId: string | null,
): AutoMonster | null {
  const allowed = settings.targetMonsterIds.length ? new Set(settings.targetMonsterIds) : null;
  const valid = (m: AutoMonster) =>
    !m.dead && (!allowed || allowed.has(m.defId)) && dist(anchor, m) <= settings.huntRadius;
  if (currentId) {
    const cur = monsters.find((m) => m.id === currentId);
    if (cur && valid(cur)) return cur;
  }
  let best: AutoMonster | null = null;
  let bestD = Infinity;
  for (const m of monsters) {
    if (!valid(m)) continue;
    const d = dist(self, m);
    if (d < bestD || (d === bestD && best && m.id < best.id)) {
      best = m;
      bestD = d;
    }
  }
  return best;
}

/** First skill in skillOrder that is known, usable, active, off cooldown, affordable and in reach. */
export function pickSkill(
  settings: Pick<BotSettings, "skillOrder">,
  state: Pick<AutoState, "castSentAt">,
  view: Pick<AutoView, "now" | "serverNow" | "self" | "known" | "cooldowns" | "attackRange">,
  target: AutoMonster,
  lookup: AutoLookup = defaultLookup,
): { skillId: string; targetId?: string } | null {
  const d = dist(view.self, target);
  for (const id of settings.skillOrder) {
    if (!view.known.some((k) => k.skillId === id && k.usable)) continue;
    const def = lookup.skill(id);
    if (!def || def.type !== "active") continue;
    if ((view.cooldowns[id] ?? 0) > view.serverNow) continue;
    if (view.now - (state.castSentAt[id] ?? -Infinity) < CAST_PENDING_MS) continue;
    if (view.self.mp < def.mpCost) continue;
    switch (def.target) {
      case "enemy":
      case "aoe_target":
      case "aoe_cone": {
        const reach = (def.range > 0 ? def.range : view.attackRange) + RANGE_SLACK;
        if (d > reach) continue;
        return { skillId: id, targetId: target.id };
      }
      case "aoe_self":
        if (d > (def.radius ?? view.attackRange) + RANGE_SLACK) continue;
        return { skillId: id };
      case "self": {
        // Buffs and heals only once the fight is on; a heal is not wasted at (nearly) full HP.
        if (d > view.attackRange + ANCHOR_SLACK) continue;
        if (def.heal && view.self.maxHp > 0 && view.self.hp / view.self.maxHp > 0.8) continue;
        return { skillId: id };
      }
    }
  }
  return null;
}

/**
 * A potion to drink when `ratio` (HP or MP fraction) is below `threshold`: the strongest one in the bag that
 * the character's level allows and that was not drunk within its cooldown. A threshold of 0 disables it.
 */
export function pickPotion(
  kind: "hp" | "mp",
  threshold: number,
  ratio: number,
  view: Pick<AutoView, "now" | "bag" | "self">,
  potionUsedAt: Readonly<Record<string, number>>,
  lookup: AutoLookup = defaultLookup,
): AutoBagItem | null {
  if (!(threshold > 0) || !(ratio < threshold) || !view.bag) return null;
  let best: AutoBagItem | null = null;
  let bestHeal = 0;
  for (const it of view.bag.items) {
    if (it.location !== "bag" || it.qty <= 0) continue;
    const def = lookup.item(it.itemDefId);
    const use = def?.use;
    if (!def || !use || def.levelReq > view.self.level) continue;
    const heal = (kind === "hp" ? use.healHpPercent : use.healMpPercent) ?? 0;
    if (heal <= 0) continue;
    if (view.now - (potionUsedAt[it.itemDefId] ?? -Infinity) < use.cooldownMs) continue;
    if (heal > bestHeal) {
      best = it;
      bestHeal = heal;
    }
  }
  return best;
}

const ratioOf = (cur: number, max: number) => (max > 0 ? cur / max : 1);

/**
 * One decision step. Returns the intents to send now (possibly none) and updates `state`. Order: stop and walk
 * back when the bag is full, drink potions, pick a target, cast the next ready skill, (re)issue the attack.
 */
export function decideAuto(
  settings: BotSettings,
  state: AutoState,
  view: AutoView,
  lookup: AutoLookup = defaultLookup,
): AutoAction[] {
  if (state.done || view.self.dead) return [];
  const out: AutoAction[] = [];

  if (settings.returnWhenBagFull && view.bag && view.bag.free <= 0) {
    state.done = true;
    // The walk is an ordinary server-pathfound moveTo; the bot stops so edict time is not spent walking.
    return [
      { type: "moveTo", x: round2(view.spawn.x), z: round2(view.spawn.z) },
      { type: "botStop", reason: "bag_full" },
    ];
  }

  const self = view.self;
  for (const [kind, threshold, ratio] of [
    ["hp", settings.useHpPotionBelow, ratioOf(self.hp, self.maxHp)],
    ["mp", settings.useMpPotionBelow, ratioOf(self.mp, self.maxMp)],
  ] as const) {
    const potion = pickPotion(kind, threshold, ratio, view, state.potionUsedAt, lookup);
    if (potion) {
      state.potionUsedAt[potion.itemDefId] = view.now;
      out.push({ type: "useItem", itemId: potion.id });
    }
  }

  const target = pickTarget(settings, state.anchor, self, view.monsters, state.targetId);
  state.targetId = target?.id ?? null;
  if (!target) {
    if (dist(self, state.anchor) > ANCHOR_SLACK && view.now - state.lastMoveAt >= MOVE_RESEND_MS) {
      state.lastMoveAt = view.now;
      out.push({ type: "moveTo", x: round2(state.anchor.x), z: round2(state.anchor.z) });
    }
    return out;
  }

  if (view.now - state.lastCastAt >= CAST_GAP_MS) {
    const skill = pickSkill(settings, state, view, target, lookup);
    if (skill) {
      state.lastCastAt = view.now;
      state.castSentAt[skill.skillId] = view.now;
      out.push({ type: "useSkill", ...skill });
    }
  }

  if (
    self.targetId !== target.id &&
    (state.lastAttackId !== target.id || view.now - state.lastAttackAt >= ATTACK_RESEND_MS)
  ) {
    state.lastAttackId = target.id;
    state.lastAttackAt = view.now;
    out.push({ type: "attack", targetId: target.id });
  }
  return out;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
