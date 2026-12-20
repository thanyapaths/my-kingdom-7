import {
  gameData,
  type ComboDef,
  type ItemDef,
  type KnownSkill,
  type Locale,
  type NpcMsg,
  type NpcOption,
  type ProgressMsg,
  type QuestDef,
  type QuestObjective,
  type QuestState,
  type QuestsMsg,
  type SkillDef,
  type ShopDoneMsg,
  type SkillsMsg,
  type StatBlock,
} from "@mk7/shared";
import { formatNumber, type ToastSpec } from "./logic.ts";

// Pure helpers for the phase 3 windows (skills, hotbar, character, meridians, quests, NPC dialogs).
// Payload types live in packages/shared/schemas/serverMessages.ts; nothing here touches the DOM.

// ───────────── server clock ─────────────

/**
 * Estimates `serverNow − clientNow` so server epoch timestamps (skill cooldowns, stance switch) can be
 * shown with the local clock. The server never sends its time directly, so each cast we made gives a
 * sample: the cooldown started at ≈ `readyAt − cooldownMs` (server clock) and reached us at `recvAt`
 * (client clock). That sample is the true offset minus the downstream latency, so the largest recent
 * sample is the best estimate. Until a sample exists the clocks are assumed to agree.
 */
export class ServerClock {
  private samples: number[] = [];
  constructor(private readonly keep = 8) {}

  get offset(): number {
    return this.samples.length ? Math.max(...this.samples) : 0;
  }

  get synced(): boolean {
    return this.samples.length > 0;
  }

  /** Add a raw offset sample (ms). Non-finite values are ignored. */
  add(sample: number) {
    if (!Number.isFinite(sample)) return;
    this.samples.push(sample);
    if (this.samples.length > this.keep) this.samples.shift();
  }

  /** A cooldown that started because of our own action, received at `recvAt` (client ms). */
  fromCooldown(readyAt: number, durationMs: number, recvAt: number) {
    if (!(durationMs > 0)) return;
    this.add(readyAt - durationMs - recvAt);
  }

  /** Server time now, from the client clock. */
  now(clientNow: number): number {
    return clientNow + this.offset;
  }
}

/** Remaining cooldown and the sweep fraction (1 = just started, 0 = ready). */
export function cooldownState(
  readyAt: number | undefined,
  totalMs: number,
  serverNow: number,
): { remainingMs: number; fraction: number } {
  const remainingMs = readyAt ? Math.max(0, readyAt - serverNow) : 0;
  if (remainingMs <= 0) return { remainingMs: 0, fraction: 0 };
  // A remaining time above the nominal cooldown (clock skew, server-side modifiers) reads as a full sweep.
  const fraction = totalMs > 0 ? Math.min(1, remainingMs / totalMs) : 1;
  return { remainingMs, fraction };
}

/** Compact cooldown label: "0.8", "4", "2m". */
export function formatCooldown(ms: number): string {
  if (ms <= 0) return "";
  if (ms < 1000) return (Math.ceil(ms / 100) / 10).toFixed(1);
  const s = Math.ceil(ms / 1000);
  return s < 60 ? String(s) : `${Math.ceil(s / 60)}m`;
}

// ───────────── skills & hotbar ─────────────

export const HOTBAR_SIZE = 10;
const HOTBAR_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];

export const skillDef = (id: string): SkillDef | undefined => gameData().skillById.get(id);

export function skillName(id: string, locale: Locale): string {
  return skillDef(id)?.name[locale] ?? id;
}

/** Keyboard key → hotbar slot index (1–9 → 0–8, 0 → 9), or null. */
export function hotbarKeyIndex(key: string): number | null {
  const i = HOTBAR_KEYS.indexOf(key);
  return i === -1 ? null : i;
}

export function hotbarKeyLabel(index: number): string {
  return HOTBAR_KEYS[index] ?? "";
}

/** Always exactly HOTBAR_SIZE entries; unknown shapes become empty slots. */
export function normalizeHotbar(
  slots: readonly (string | null | undefined)[] | undefined,
): (string | null)[] {
  return Array.from({ length: HOTBAR_SIZE }, (_, i) => {
    const v = slots?.[i];
    return typeof v === "string" && v ? v : null;
  });
}

/**
 * Put `skillId` into slot `index` (null clears it). A skill already elsewhere on the bar moves, and the
 * skill that was in the target slot takes its old place (swap), so a skill is never on the bar twice.
 */
export function assignHotbar(
  slots: readonly (string | null)[],
  index: number,
  skillId: string | null,
): (string | null)[] {
  const next = normalizeHotbar(slots);
  if (index < 0 || index >= HOTBAR_SIZE) return next;
  if (skillId === null) {
    next[index] = null;
    return next;
  }
  const from = next.indexOf(skillId);
  const displaced = next[index] ?? null;
  next[index] = skillId;
  if (from !== -1 && from !== index) next[from] = displaced;
  return next;
}

/** Only known, active skills go on the bar (passives work on their own). */
export function canAssign(skillId: string, known: readonly KnownSkill[]): boolean {
  const def = skillDef(skillId);
  return !!def && def.type === "active" && known.some((k) => k.skillId === skillId);
}

export type SlotBlock = "unknown" | "locked" | "cooldown" | "mp" | "dead" | null;

/** Why a hotbar skill can't be used right now (null = ready). */
export function slotBlock(
  skillId: string,
  known: readonly KnownSkill[],
  ctx: { mp: number; dead: boolean; remainingMs: number; trialSkill?: string | null },
): SlotBlock {
  const def = skillDef(skillId);
  const k = known.find((x) => x.skillId === skillId);
  if (!def || (!k && ctx.trialSkill !== skillId)) return "unknown";
  if (k && !k.usable) return "locked";
  if (ctx.dead) return "dead";
  if (ctx.remainingMs > 0) return "cooldown";
  if (ctx.mp < def.mpCost) return "mp";
  return null;
}

/** Qi needed to raise a skill from `level` to `level + 1`; null at the cap. Level 10 also needs a set. */
export function upgradeCost(def: SkillDef, level: number): { qi: number; needsSet: boolean } | null {
  if (level >= 10 || level < 1) return null;
  return { qi: def.qiCostByLevel[level] ?? 0, needsSet: level + 1 === 10 };
}

/** Qi needed to study a scripture (learn the skill at level 1). */
export function studyCost(def: SkillDef): number {
  return def.qiCostByLevel[0] ?? 0;
}

/** Multiplier of a damaging skill at a level (1-based), for tooltips. */
export function skillMultiplier(def: SkillDef, level: number): number | null {
  const arr = def.damage?.multiplierByLevel;
  if (!arr) return null;
  return arr[Math.min(arr.length, Math.max(1, level)) - 1] ?? null;
}

export function healPercent(def: SkillDef, level: number): number | null {
  const arr = def.heal?.hpPercentByLevel;
  if (!arr) return null;
  return arr[Math.min(arr.length, Math.max(1, level)) - 1] ?? null;
}

/** Known skills in a stable order: usable first, then by origin (recruit, school, path, secret), then name. */
export function sortKnown(known: readonly KnownSkill[], locale: Locale): KnownSkill[] {
  const rank = (k: KnownSkill) => {
    const d = skillDef(k.skillId);
    const origin = !d
      ? 9
      : d.learn === "recruit"
        ? 0
        : d.school
          ? 1
          : d.path
            ? 3
            : d.learn === "secret"
              ? 4
              : 2;
    return (k.usable ? 0 : 10) + origin;
  };
  return [...known].sort(
    (a, b) => rank(a) - rank(b) || skillName(a.skillId, locale).localeCompare(skillName(b.skillId, locale)),
  );
}

/** Scriptures in the bag that teach something not yet known. */
export function studyableScriptures<T extends { itemDefId: string; location: string }>(
  items: readonly T[],
  known: readonly KnownSkill[],
): { item: T; def: ItemDef; skill: SkillDef; alreadyKnown: boolean }[] {
  const out: { item: T; def: ItemDef; skill: SkillDef; alreadyKnown: boolean }[] = [];
  for (const it of items) {
    if (it.location !== "bag") continue;
    const def = gameData().itemById.get(it.itemDefId);
    const skill = def?.teachesSkill ? skillDef(def.teachesSkill) : undefined;
    if (!def || def.type !== "scripture" || !skill) continue;
    out.push({ item: it, def, skill, alreadyKnown: known.some((k) => k.skillId === skill.id) });
  }
  return out;
}

/** Combos with how many of their skills the character knows. */
export function comboViews(known: readonly KnownSkill[]): { combo: ComboDef; ready: boolean }[] {
  const ids = new Set(known.filter((k) => k.usable).map((k) => k.skillId));
  return gameData().combos.map((combo) => ({ combo, ready: combo.sequence.every((s) => ids.has(s)) }));
}

// ───────────── stats ─────────────

export const STAT_KEYS = ["str", "agi", "int", "vit", "spi"] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export const emptyAllocation = (): StatBlock => ({ str: 0, agi: 0, int: 0, vit: 0, spi: 0 });

export function allocationTotal(a: StatBlock): number {
  return STAT_KEYS.reduce((n, k) => n + a[k], 0);
}

export type AllocationProblem = "empty" | "negative" | "not_integer" | "too_many";

/** Can `a` (points to add) be sent with `unspent` points available? */
export function validateAllocation(a: StatBlock, unspent: number): AllocationProblem | null {
  for (const k of STAT_KEYS) {
    if (!Number.isInteger(a[k])) return "not_integer";
    if (a[k] < 0) return "negative";
  }
  const total = allocationTotal(a);
  if (total === 0) return "empty";
  if (total > unspent) return "too_many";
  return null;
}

/** +/− buttons: change one stat, never below zero and never past the unspent points. */
export function adjustAllocation(a: StatBlock, stat: StatKey, delta: number, unspent: number): StatBlock {
  const next = { ...a };
  const others = allocationTotal(a) - a[stat];
  next[stat] = Math.max(0, Math.min(Math.max(0, unspent - others), a[stat] + Math.trunc(delta)));
  return next;
}

/** What one point of a base stat adds to the derived stats (stats.json), for tooltips. */
export function statContribution(stat: StatKey): [string, number][] {
  const derived = gameData().stats.derived as Record<string, Record<string, number>>;
  const out: [string, number][] = [];
  for (const [d, coef] of Object.entries(derived)) if (coef[stat]) out.push([d, coef[stat]]);
  return out;
}

/** Derived stats from "me" in display order (unknown extra keys follow, so new server stats still show). */
export function derivedStatLines(stats: Record<string, number> | undefined): [string, number][] {
  const order = ["atk", "matk", "def", "mdef", "hit", "eva", "crit"];
  const s = stats ?? {};
  const keys = [
    ...order.filter((k) => k in s),
    ...Object.keys(s)
      .filter((k) => !order.includes(k))
      .sort(),
  ];
  return keys.flatMap((k) => (typeof s[k] === "number" ? [[k, s[k]] as [string, number]] : []));
}

// ───────────── stance ─────────────

export function stanceIds() {
  return gameData().stances.stances.map((s) => s.id);
}

// ───────────── school / tier ─────────────

export function tierInfo(tier: number) {
  return gameData().schoolTiers.tiers.find((x) => x.tier === tier);
}

/** The tier after `tier`, or null at the top. */
export function nextTier(tier: number) {
  return gameData().schoolTiers.tiers.find((x) => x.tier === tier + 1) ?? null;
}

export function schoolDef(id: string | null | undefined) {
  return id ? gameData().schools.find((s) => s.id === id) : undefined;
}

// ───────────── paths ─────────────

export type PathRelation =
  | { kind: "strong"; other: string; multiplier: number }
  | { kind: "weak"; other: string; multiplier: number }
  | { kind: "lowerHp"; other: string; bonus: number }
  | { kind: "synergy"; other: string; skillId: string }
  | { kind: "deviation"; other: string };

/** Everything special about a path: rivalries both ways, the lower-HP pair, synergies and deviations. */
export function pathRelations(pathId: string): PathRelation[] {
  const p = gameData().paths;
  const out: PathRelation[] = [];
  for (const r of p.rivalries) {
    if (r.attacker === pathId && r.multiplier >= 1)
      out.push({ kind: "strong", other: r.defender, multiplier: r.multiplier });
    if (r.attacker === pathId && r.multiplier < 1)
      out.push({ kind: "weak", other: r.defender, multiplier: r.multiplier });
  }
  for (const r of p.lowerHpBonusPairs) {
    if (r.a === pathId) out.push({ kind: "lowerHp", other: r.b, bonus: r.bonus });
    else if (r.b === pathId) out.push({ kind: "lowerHp", other: r.a, bonus: r.bonus });
  }
  for (const s of p.synergies) {
    if (s.main === pathId) out.push({ kind: "synergy", other: s.sub, skillId: s.unlocksSkill });
    else if (s.sub === pathId && s.eitherOrder)
      out.push({ kind: "synergy", other: s.main, skillId: s.unlocksSkill });
  }
  for (const d of p.deviations) {
    if (d.a === pathId) out.push({ kind: "deviation", other: d.b });
    else if (d.b === pathId) out.push({ kind: "deviation", other: d.a });
  }
  return out;
}

/** What picking `candidate` as the sub path does with `main`: synergy, deviation or nothing special. */
export function pairOutcome(main: string, candidate: string): "synergy" | "deviation" | null {
  const p = gameData().paths;
  if (
    p.synergies.some(
      (s) =>
        (s.main === main && s.sub === candidate) || (s.eitherOrder && s.main === candidate && s.sub === main),
    )
  )
    return "synergy";
  if (p.deviations.some((d) => (d.a === main && d.b === candidate) || (d.a === candidate && d.b === main)))
    return "deviation";
  return null;
}

export type PathSlotState = "chosen" | "open" | "locked_level" | "locked_main";

/** Whether the main / sub path slot can be picked now. */
export function pathSlotState(slot: "main" | "sub", progress: ProgressMsg, level: number): PathSlotState {
  const p = gameData().paths;
  if (slot === "main") {
    if (progress.mainPath) return "chosen";
    return level >= p.mainPathLevel ? "open" : "locked_level";
  }
  if (progress.subPath) return "chosen";
  if (!progress.mainPath) return "locked_main";
  return level >= p.subPathLevel ? "open" : "locked_level";
}

// ───────────── meridians ─────────────

export function meridianCost(index: number, point: number): number | null {
  const m = gameData().meridians;
  const base = m.baseCostByPoint[point];
  const mult = m.costMultiplierByMeridian[index];
  if (base === undefined || mult === undefined) return null;
  return Math.round(base * mult);
}

export interface MeridianView {
  id: string;
  index: number;
  opened: number;
  points: number;
  levelReq: number;
  /** Qi for the next point; null once the line is complete. */
  nextCost: number | null;
  state: "complete" | "open" | "locked_level" | "no_qi";
}

export function meridianViews(opened: Record<string, number>, level: number, qi: number): MeridianView[] {
  const m = gameData().meridians;
  return m.meridians.map((def, index) => {
    const n = Math.max(0, Math.min(m.points, Math.floor(opened[def.id] ?? 0)));
    const levelReq = m.levelReqByMeridian[index] ?? 1;
    const nextCost = n >= m.points ? null : meridianCost(index, n);
    const state =
      nextCost === null ? "complete" : level < levelReq ? "locked_level" : qi < nextCost ? "no_qi" : "open";
    return { id: def.id, index, opened: n, points: m.points, levelReq, nextCost, state };
  });
}

/** Bonus keys stored as fractions (0.05 = 5%) even without a "Percent" suffix. */
const FRACTION_STATS = new Set(["qiGain", "damageTaken", "critDamage"]);

/** Signed parts for a meridian bonus record: { hp: 40 } → "+40", { hpPercent: 0.05 } → "+5%". */
export function bonusParts(bonus: Record<string, number>): { stat: string; value: string }[] {
  return Object.entries(bonus).map(([k, v]) => {
    const suffix = k.endsWith("Percent");
    const stat = suffix ? k.slice(0, -"Percent".length) : k;
    const pct = suffix || FRACTION_STATS.has(k);
    const n = pct ? Math.round(v * 1000) / 10 : v;
    return { stat, value: `${n >= 0 ? "+" : "−"}${Math.abs(n)}${pct ? "%" : ""}` };
  });
}

// ───────────── quests ─────────────

export const questDef = (id: string): QuestDef | undefined => gameData().quests.find((q) => q.id === id);

export interface ObjectiveLine {
  key: string;
  vars: Record<string, string | number>;
  cur: number;
  max: number;
  done: boolean;
}

function objectiveTarget(o: QuestObjective, locale: Locale): string {
  const d = gameData();
  if (o.npcId) return d.npcs.find((n) => n.id === o.npcId)?.name[locale] ?? o.npcId;
  if (o.monsterId) return d.monsterById.get(o.monsterId)?.name[locale] ?? o.monsterId;
  if (o.itemId) return d.itemById.get(o.itemId)?.name[locale] ?? o.itemId;
  return "";
}

/** One line per objective, e.g. "Defeat Wild Boar 2/3" (key `qobj.<type>` with name/cur/max). */
export function objectiveLines(
  def: QuestDef,
  state: QuestState | undefined,
  locale: Locale,
): ObjectiveLine[] {
  return def.objectives.map((o, i) => {
    const raw = state?.progress?.[i] ?? 0;
    const cur = Math.max(0, Math.min(o.count, Math.floor(Number.isFinite(raw) ? raw : 0)));
    const done = cur >= o.count || (state?.complete ?? false);
    return {
      key: `qobj.${o.type}`,
      vars: {
        name: objectiveTarget(o, locale),
        slot: o.slot ?? "",
        cur: done ? o.count : cur,
        max: o.count,
      },
      cur: done ? o.count : cur,
      max: o.count,
      done,
    };
  });
}

/** Active quests that have a definition, in quests.json order (story order). */
export function trackedQuests(msg: QuestsMsg | null): { def: QuestDef; state: QuestState }[] {
  if (!msg) return [];
  const order = new Map(gameData().quests.map((q, i) => [q.id, i]));
  return msg.active
    .flatMap((state) => {
      const def = questDef(state.questId);
      return def ? [{ def, state }] : [];
    })
    .sort((a, b) => (order.get(a.def.id) ?? 0) - (order.get(b.def.id) ?? 0));
}

export interface RewardPart {
  key: string;
  vars: Record<string, string | number>;
  grade?: string;
  itemId?: string;
}

/** Reward preview lines ("+300 EXP", "+30 silver", "Wooden Sword ×1", "2 h of guard time"). */
export function rewardParts(def: QuestDef, locale: Locale): RewardPart[] {
  const r = def.rewards;
  const out: RewardPart[] = [];
  if (r.exp) out.push({ key: "reward.exp", vars: { n: formatNumber(r.exp, locale) } });
  if (r.silver) out.push({ key: "reward.silver", vars: { n: formatNumber(r.silver, locale) } });
  if (r.botSeconds) out.push({ key: "reward.bot", vars: { h: Math.round((r.botSeconds / 3600) * 10) / 10 } });
  for (const it of r.items ?? []) {
    const d = gameData().itemById.get(it.itemId);
    out.push({
      key: "reward.item",
      vars: { name: d?.name[locale] ?? it.itemId, qty: it.qty },
      grade: d?.grade,
      itemId: it.itemId,
    });
  }
  return out;
}

// ───────────── NPC dialog ─────────────

export interface NpcOptionView {
  /** Stable key for focus restore and tests. */
  id: string;
  section: "quest" | "shop" | "school" | "trial" | "forge";
  /** Translation key + vars for the button / heading. */
  key: string;
  vars: Record<string, string | number>;
  option: NpcOption;
  /** Disabled with a reason key (e.g. quest objectives not done, level too low). */
  blocked: string | null;
}

/** Turn an "npc" reply into ordered, labelled options (quests first, then school, trial, shop). */
export function npcOptionViews(
  msg: NpcMsg,
  ctx: { quests: QuestsMsg | null; level: number; silver: number | null; school: string | null },
  locale: Locale,
): NpcOptionView[] {
  const order = { quest: 0, school: 1, trial: 2, forge: 3, shop: 4 } as const;
  const views: NpcOptionView[] = [];
  for (const o of msg.options ?? []) {
    switch (o.kind) {
      case "accept": {
        const q = questDef(o.questId);
        views.push({
          id: `accept:${o.questId}`,
          section: "quest",
          key: "npc.accept",
          vars: { name: q?.name[locale] ?? o.questId },
          option: o,
          blocked: q && ctx.level < q.levelReq ? "npc.blockedLevel" : null,
        });
        break;
      }
      case "turnIn": {
        const q = questDef(o.questId);
        const st = ctx.quests?.active.find((a) => a.questId === o.questId);
        views.push({
          id: `turnIn:${o.questId}`,
          section: "quest",
          key: "npc.turnIn",
          vars: { name: q?.name[locale] ?? o.questId },
          option: o,
          // The server only offers it when it can be turned in; a stale local copy must not block it.
          blocked: st && !st.complete ? "npc.blockedIncomplete" : null,
        });
        break;
      }
      case "shop":
        views.push({ id: "shop", section: "shop", key: "npc.shop", vars: {}, option: o, blocked: null });
        break;
      case "joinSchool": {
        const s = schoolDef(o.schoolId);
        views.push({
          id: `join:${o.schoolId}`,
          section: "school",
          key: "npc.joinSchool",
          vars: { name: s?.name[locale] ?? o.schoolId },
          option: o,
          blocked: ctx.school ? "npc.blockedHasSchool" : null,
        });
        break;
      }
      case "advanceTier": {
        const t = tierInfo(o.tier);
        views.push({
          id: `tier:${o.tier}`,
          section: "school",
          key: "npc.advanceTier",
          vars: {
            name: t?.name[locale] ?? String(o.tier),
            fee: formatNumber(o.fee, locale),
            level: o.levelReq,
          },
          option: o,
          blocked:
            ctx.level < o.levelReq
              ? "npc.blockedLevel"
              : ctx.silver !== null && ctx.silver < o.fee
                ? "npc.blockedSilver"
                : null,
        });
        break;
      }
      case "trySchoolSkill":
        views.push({
          id: `try:${o.schoolId}`,
          section: "trial",
          key: "npc.trySkill",
          vars: { name: skillName(o.skillId, locale) },
          option: o,
          blocked: null,
        });
        break;
      // phase 5: equipment
      case "forge":
        views.push({ id: "forge", section: "forge", key: "npc.forge", vars: {}, option: o, blocked: null });
        break;
      case "startGraduation":
        views.push({
          id: "graduation",
          section: "trial",
          key: "npc.graduation",
          vars: {},
          option: o,
          blocked: null,
        });
        break;
    }
  }
  return views.sort((a, b) => order[a.section] - order[b.section]);
}

/** Clamp a typed quantity for buy/sell inputs. */
export function clampQty(v: unknown, max: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.max(1, max), n);
}

/** Silver needed for `qty` of an item and whether it is affordable. */
export function buyTotal(price: number, qty: number, silver: number | null) {
  const total = price * qty;
  return { total, affordable: silver === null || silver >= total };
}

/** Bag items an NPC shop would buy (anything with a sell price). */
export function sellableItems<T extends { itemDefId: string; location: string }>(items: readonly T[]) {
  return items.flatMap((it) => {
    if (it.location !== "bag") return [];
    const def = gameData().itemById.get(it.itemDefId);
    return def && def.sellPrice > 0 ? [{ item: it, def }] : [];
  });
}

/** Items sold to an NPC that can still be bought back, with what each costs (what it sold for). */
export function buybackItems<T extends { itemDefId: string; location: string; qty: number }>(
  items: readonly T[],
) {
  return items.flatMap((it) => {
    if (it.location !== "buyback") return [];
    const def = gameData().itemById.get(it.itemDefId);
    return def ? [{ item: it, def, price: def.sellPrice * it.qty }] : [];
  });
}

/** Worth a second click before selling: blue grade or better, enhanced, or carrying rolled options. */
export function isValuableSale(
  item: { grade: string; enhance: number; options?: { lines: unknown[] } | null },
  def: { grade?: string },
): boolean {
  const order = ["white", "green", "blue", "purple", "gold"];
  const grade = order.indexOf(item.grade || def.grade || "white");
  return grade >= 2 || item.enhance > 0 || (item.options?.lines.length ?? 0) > 0;
}

/** White/green gear in the bag that was never enhanced: what the shop's "select junk" picks. */
export function junkSelection<
  T extends {
    id: string;
    itemDefId: string;
    location: string;
    grade: string;
    enhance: number;
    options?: { lines: unknown[] } | null;
  },
>(items: readonly T[]): string[] {
  return sellableItems(items)
    .filter(({ def }) => def.type === "weapon" || def.type === "armor")
    .filter(({ item, def }) => !isValuableSale(item, def))
    .map(({ item }) => item.id);
}

/** Silver for selling whole stacks of the selected bag items. */
export function sellSelectionTotal<
  T extends { id: string; itemDefId: string; location: string; qty: number },
>(items: readonly T[], selected: ReadonlySet<string>): { total: number; count: number } {
  let total = 0;
  let count = 0;
  for (const { item, def } of sellableItems(items)) {
    if (!selected.has(item.id)) continue;
    total += def.sellPrice * item.qty;
    count++;
  }
  return { total, count };
}

// ───────────── toasts from state changes ─────────────

/** New skills and skill level-ups between two "skills" messages. */
export function skillToasts(prev: SkillsMsg, next: SkillsMsg, locale: Locale): ToastSpec[] {
  const out: ToastSpec[] = [];
  const before = new Map(prev.known.map((k) => [k.skillId, k]));
  for (const k of next.known) {
    const old = before.get(k.skillId);
    const name = skillName(k.skillId, locale);
    if (!old) out.push({ kind: "info", key: "toast.learned", vars: { name }, rare: true });
    else if (k.level > old.level)
      out.push({ kind: "gain", key: "toast.skillLevel", vars: { name, level: k.level } });
    else if (!k.usable && old.usable) out.push({ kind: "info", key: "toast.skillLocked", vars: { name } });
  }
  if (next.trialSkill && next.trialSkill !== prev.trialSkill)
    out.push({ kind: "info", key: "toast.trial", vars: { name: skillName(next.trialSkill, locale) } });
  return out;
}

/** School, tier, path, reset and meridian changes between two "progress" messages. */
export function progressToasts(prev: ProgressMsg, next: ProgressMsg, locale: Locale): ToastSpec[] {
  const out: ToastSpec[] = [];
  const paths = gameData().paths.paths;
  if (next.school && next.school !== prev.school)
    out.push({
      kind: "level",
      key: "toast.joinedSchool",
      vars: { name: schoolDef(next.school)?.name[locale] ?? next.school },
      rare: true,
    });
  else if (!next.school && prev.school)
    out.push({
      kind: "info",
      key: "toast.resigned",
      vars: { name: schoolDef(prev.school)?.name[locale] ?? prev.school },
    });
  else if (next.schoolTier > prev.schoolTier)
    out.push({
      kind: "level",
      key: "toast.tierUp",
      vars: { name: tierInfo(next.schoolTier)?.name[locale] ?? String(next.schoolTier) },
      rare: true,
    });
  for (const slot of ["mainPath", "subPath"] as const)
    if (next[slot] && next[slot] !== prev[slot])
      out.push({
        kind: "level",
        key: slot === "mainPath" ? "toast.mainPath" : "toast.subPath",
        vars: { name: paths.find((p) => p.id === next[slot])?.name[locale] ?? String(next[slot]) },
        rare: true,
      });
  if (next.synergySkill && next.synergySkill !== prev.synergySkill)
    out.push({
      kind: "level",
      key: "toast.synergy",
      vars: { name: skillName(next.synergySkill, locale) },
      rare: true,
    });
  if (next.deviation && !prev.deviation) out.push({ kind: "error", key: "toast.deviation", vars: {} });
  if (
    next.unspentStatPoints > prev.unspentStatPoints &&
    allocationTotal(next.baseStats) < allocationTotal(prev.baseStats)
  )
    out.push({ kind: "info", key: "toast.statsReset", vars: { n: next.unspentStatPoints } });
  for (const [id, n] of Object.entries(next.meridians ?? {}))
    if (n > (prev.meridians?.[id] ?? 0)) {
      const def = gameData().meridians.meridians.find((m) => m.id === id);
      out.push({ kind: "gain", key: "toast.meridian", vars: { name: def?.name[locale] ?? id, n } });
    }
  return out;
}

/** Accepted, ready-to-turn-in and finished quests between two "quests" messages. */
export function questToasts(prev: QuestsMsg, next: QuestsMsg, locale: Locale): ToastSpec[] {
  const out: ToastSpec[] = [];
  const name = (id: string) => questDef(id)?.name[locale] ?? id;
  const before = new Map(prev.active.map((q) => [q.questId, q]));
  for (const q of next.active) {
    const old = before.get(q.questId);
    if (!old) out.push({ kind: "info", key: "toast.questAccepted", vars: { name: name(q.questId) } });
    else if (q.complete && !old.complete)
      out.push({ kind: "gain", key: "toast.questReady", vars: { name: name(q.questId) }, rare: true });
  }
  for (const id of next.completed)
    if (!prev.completed.includes(id))
      out.push({ kind: "level", key: "toast.questDone", vars: { name: name(id) }, rare: true });
  return out;
}

/**
 * Hotbar slots to fill on the client's behalf: an all-empty bar (new character) gets every usable active
 * skill, and a freshly learned active skill goes into the first free slot. Returns null when nothing changes.
 */
export function autoFillHotbar(prev: SkillsMsg | null, next: SkillsMsg): (string | null)[] | null {
  const bar = normalizeHotbar(next.hotbar);
  const usable = next.known.filter((k) => k.usable && skillDef(k.skillId)?.type === "active");
  const candidates = bar.every((s) => s === null)
    ? usable
    : prev
      ? usable.filter((k) => !prev.known.some((p) => p.skillId === k.skillId))
      : [];
  let changed = false;
  for (const k of candidates) {
    if (bar.includes(k.skillId)) continue;
    const free = bar.indexOf(null);
    if (free === -1) break;
    bar[free] = k.skillId;
    changed = true;
  }
  return changed ? bar : null;
}

// ───────────── NPC shop ─────────────

/** Toast for a finished NPC shop trade: what changed hands and the silver it cost or earned. */
export function shopDoneToasts(m: ShopDoneMsg, locale: Locale): ToastSpec[] {
  const n = formatNumber(Math.abs(m.silver), locale);
  if (m.kind === "sell") return [{ kind: "silver", key: "npc.toast.sold", vars: { count: m.count, n } }];
  if (m.kind === "buyback") return [{ kind: "item", key: "npc.toast.boughtBack", vars: { n } }];
  const item = m.itemDefId ? gameData().itemById.get(m.itemDefId) : undefined;
  return [
    {
      kind: "item",
      key: "npc.toast.bought",
      vars: { item: item?.name[locale] ?? m.itemDefId ?? "", count: m.count, n },
    },
  ];
}
