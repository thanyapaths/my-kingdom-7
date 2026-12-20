import type { Locale } from "../types/index.ts";
import type { StatsFile } from "../schemas/game.ts";
import {
  MERC_STATS,
  type BondDef,
  type FollowersFile,
  type GeneralDef,
  type GeneralStarsFile,
  type MercClassDef,
  type MercClassesFile,
  type MercLine,
  type MercStat,
  type MercStatSet,
  type MercTraitDef,
  type RecruitConfigFile,
} from "../schemas/followers.ts";
import { applyExp, expToNext } from "./exp.ts";
import { randInt, randRange, type Rng } from "./rng.ts";
import { deriveStats } from "./stats.ts";

/**
 * GAME_SPEC 5 — follower formulas shared by the server (authoritative) and the client (display only).
 * Quality is 1..3 (★1–★3) everywhere; arrays in the data files are indexed by quality − 1.
 */

export const zeroStats = (): MercStatSet => ({ str: 0, agi: 0, int: 0, vit: 0, spi: 0, hp: 0 });

export function addStats(a: MercStatSet, b: Partial<MercStatSet>): MercStatSet {
  const out = { ...a };
  for (const k of MERC_STATS) out[k] += b[k] ?? 0;
  return out;
}

// ───────────────────────────── slots, ranks ─────────────────────────────

/** Follower slots for a military rank (GAME_SPEC 5.1). rankMilitary 0 = พลทหาร (no rank yet). */
export function followerSlots(cfg: FollowersFile, rankMilitary: number) {
  const row = cfg.slots.find((r) => r.ranks.includes(rankMilitary)) ?? cfg.slots[0]!;
  return { openWorld: row.openWorld, dungeon: row.dungeon, maxGenerals: row.maxGenerals };
}

/** Rank 9 is the lowest and 1 the highest; 0 means no rank, which meets no requirement. */
export function rankMeets(rankMilitary: number, requiredRank: number): boolean {
  return rankMilitary >= 1 && rankMilitary <= requiredRank;
}

// ───────────────────────────── mercenaries ─────────────────────────────

export interface Applicant {
  /** Picks the name and the look; also the mercenary's appearanceSeed once hired. */
  seed: number;
  quality: 1 | 2 | 3;
  traits: string[];
  originRegionId: string;
  /** Random spread on the starting stats (GAME_SPEC 5.2.4). */
  spread: MercStatSet;
  hireCost: number;
  dailyWage: number;
}

function weightedIndex(weights: readonly number[], rng: Rng): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r < 0) return i;
  }
  return weights.length - 1;
}

export function dailyWage(cfg: RecruitConfigFile, quality: number, traits: readonly MercTraitDef[]): number {
  const base = cfg.dailyWageSilver[quality - 1] ?? 0;
  const mul = traits.reduce((m, t) => m * (t.effects.wageMultiplier ?? 1), 1);
  return Math.round(base * mul);
}

/** One random applicant for a recruiting camp (GAME_SPEC 5.2.1). Server side only. */
export function rollApplicant(
  cfg: RecruitConfigFile,
  traitDefs: readonly MercTraitDef[],
  regionId: string,
  rng: Rng,
): Applicant {
  const quality = (weightedIndex(cfg.qualityWeights, rng) + 1) as 1 | 2 | 3;
  const want = randInt(rng, cfg.traitCount.min, cfg.traitCount.max);
  const traits: MercTraitDef[] = [];
  for (let tries = 0; traits.length < want && tries < 20; tries++) {
    const t =
      traitDefs[
        weightedIndex(
          traitDefs.map((x) => x.weight),
          rng,
        )
      ]!;
    if (traits.some((x) => x.id === t.id || x.excludes.includes(t.id) || t.excludes.includes(x.id))) continue;
    traits.push(t);
  }
  const s = cfg.statSpread[quality - 1]!;
  const spread = zeroStats();
  for (const k of MERC_STATS) spread[k] = Math.max(0, Math.round(randRange(rng, s.min, s.max)));
  return {
    seed: Math.floor(rng() * 2 ** 31),
    quality,
    traits: traits.map((t) => t.id),
    originRegionId: regionId,
    spread,
    hireCost: cfg.hireCostSilver[quality - 1]!,
    dailyWage: dailyWage(cfg, quality, traits),
  };
}

/** Name from the seed: surname + given name from recruit_config.json (stored seed, localised on display). */
export function mercenaryName(seed: number, names: RecruitConfigFile["names"], locale: Locale): string {
  const s = names.surnames[seed % names.surnames.length]!;
  const g = names.given[Math.floor(seed / names.surnames.length) % names.given.length]!;
  return locale === "th" ? `${s.th}${g.th}` : `${s.en} ${g.en}`;
}

/** Root → class chain, e.g. recruit → swordsman → shield_swordsman. */
export function classLineage(classById: ReadonlyMap<string, MercClassDef>, classId: string): MercClassDef[] {
  const out: MercClassDef[] = [];
  let c = classById.get(classId);
  while (c) {
    out.unshift(c);
    c = c.parent ? classById.get(c.parent) : undefined;
  }
  return out;
}

export function moraleMultiplier(morale: number, cfg: RecruitConfigFile["morale"]): number {
  const f = Math.max(0, Math.min(1, morale / cfg.max));
  return cfg.statFloor + (1 - cfg.statFloor) * f;
}

/** Stored per mercenary: the starting spread and every growth roll so far (base and bonuses come from data). */
export interface MercStatRecord {
  spread: MercStatSet;
  growth: MercStatSet;
}

/** Primary stats = class base + spread + growth + promotion bonuses along the lineage (line changes stay valid). */
export function mercPrimaryStats(
  classById: ReadonlyMap<string, MercClassDef>,
  classId: string,
  rec: MercStatRecord,
): MercStatSet {
  const lineage = classLineage(classById, classId);
  const cls = lineage.at(-1);
  if (!cls) throw new Error(`unknown mercenary class ${classId}`);
  let s = addStats(addStats({ ...cls.baseStats }, rec.spread), rec.growth);
  for (const c of lineage) s = addStats(s, c.promotionBonus);
  return s;
}

/** Combat numbers the follower AI uses. */
export interface FollowerCombatStats {
  maxHp: number;
  atk: number;
  def: number;
  hit: number;
  eva: number;
  crit: number;
  /** ATK bonus while HP is below lowHpThreshold (trait ใจสู้). */
  lowHpAtkBonus: number;
  lowHpThreshold: number;
}

export interface MercStatInput {
  classId: string;
  level: number;
  quality: number;
  traits: readonly string[];
  originRegionId: string;
  morale: number;
  stats: MercStatRecord;
}

/** GAME_SPEC 5.2.4: base of the line ± spread + traits + origin bonus; morale scales everything. */
export function mercCombatStats(
  input: MercStatInput,
  d: {
    merc: MercClassesFile;
    classById: ReadonlyMap<string, MercClassDef>;
    traits: readonly MercTraitDef[];
    recruit: RecruitConfigFile;
  },
  statsCfg: StatsFile,
): FollowerCombatStats {
  const cls = d.classById.get(input.classId);
  if (!cls) throw new Error(`unknown mercenary class ${input.classId}`);
  const prim = mercPrimaryStats(d.classById, input.classId, input.stats);
  const origin = d.recruit.origins.find((o) => o.regionId === input.originRegionId);
  const originBonus = cls.line ? (origin?.lineBonus[cls.line] ?? 0) : 0;
  const mul =
    (1 + (d.recruit.qualityStatBonus[input.quality - 1] ?? 0) + originBonus) *
    moraleMultiplier(input.morale, d.recruit.morale);
  const scaled = { str: 0, agi: 0, int: 0, vit: 0, spi: 0 };
  for (const k of ["str", "agi", "int", "vit", "spi"] as const) scaled[k] = Math.round(prim[k] * mul);
  const derived = deriveStats(scaled, input.level, statsCfg, [], {
    flat: { hp: Math.round(prim.hp * mul) * d.merc.hpPerPoint },
    percent: {},
  });
  const traits = input.traits.flatMap((id) => d.traits.find((t) => t.id === id) ?? []);
  const sum = (k: keyof MercTraitDef["effects"]) =>
    traits.reduce((s, t) => s + ((t.effects[k] as number | undefined) ?? 0), 0);
  // Healers and buffers fight with INT (their skills still scale off ATK below).
  const attack = cls.role === "healer" || cls.role === "buffer" ? derived.matk : derived.atk;
  return {
    maxHp: Math.round(derived.maxHp * (1 + sum("hpPercent"))),
    atk: Math.round(attack * (1 + sum("atkPercent"))),
    def: derived.def,
    hit: derived.hit + sum("hitFlat"),
    eva: derived.eva + sum("evaFlat"),
    crit: derived.crit,
    lowHpAtkBonus: sum("lowHpAtkBonus"),
    lowHpThreshold: traits.find((t) => t.effects.lowHpThreshold)?.effects.lowHpThreshold ?? 0,
  };
}

export interface GrowthRoll {
  gains: MercStatSet;
  /** Stats that rolled a "growth leap" (+2, shown in gold). */
  leaps: MercStat[];
  /** True when nothing passed and the guaranteed +1 was given. */
  guaranteed: boolean;
}

/**
 * GAME_SPEC 5.2.4 growth roll, once per level gained:
 *   chance = growthRate[line][stat] + quality bonus (★1 +0, ★2 +5%, ★3 +10%) + trait bonus (+ tonic)
 *   pass → +1 (10% of passes are a leap: +2); nothing at all → +1 to the line's highest growth stat.
 */
export function rollGrowth(
  rates: MercClassDef["growthRates"],
  quality: number,
  traits: readonly MercTraitDef[],
  cfg: MercClassesFile["growth"],
  rng: Rng,
  tonic = false,
): GrowthRoll {
  const gains = zeroStats();
  const leaps: MercStat[] = [];
  const q = cfg.qualityBonus[quality - 1] ?? 0;
  for (const k of MERC_STATS) {
    const traitBonus = traits.reduce((s, t) => s + (t.effects.growthBonus?.[k] ?? 0), 0);
    const chance = rates[k] + q + traitBonus + (tonic ? cfg.tonicBonus : 0);
    if (rng() < chance) {
      if (rng() < cfg.leapChance) {
        gains[k] += cfg.leapAmount;
        leaps.push(k);
      } else gains[k] += 1;
    }
  }
  const guaranteed = MERC_STATS.every((k) => gains[k] === 0);
  if (guaranteed) {
    let best: MercStat = "str";
    for (const k of MERC_STATS) if (rates[k] > rates[best]) best = k;
    gains[best] = 1;
  }
  return { gains, leaps, guaranteed };
}

/** Mercenary EXP with the tier cap: EXP past the tier's max level is discarded until promotion. */
export function applyMercExp(
  state: { level: number; exp: number },
  gained: number,
  merc: MercClassesFile,
  tier: number,
): { level: number; exp: number; levelsGained: number } {
  const cap = Math.min(merc.maxLevel, merc.tiers.find((t) => t.tier === tier)?.maxLevel ?? merc.maxLevel);
  if (state.level >= cap) return { level: state.level, exp: 0, levelsGained: 0 };
  return applyExp(state, gained, merc.expCurve, cap);
}

export interface PromotionCost {
  tokenItemId: string;
  tokenQty: number;
  materialItemId: string | null;
  materialQty: number;
  feeSilver: number;
}

/**
 * GAME_SPEC 5.2.3: can this mercenary be promoted into `targetClassId`? Returns the cost, or an error code.
 * `have(itemId)` is the bag count read inside the same transaction that spends it.
 */
export function promotionCheck(
  merc: { classId: string; tier: number; level: number },
  targetClassId: string,
  d: { merc: MercClassesFile; classById: ReadonlyMap<string, MercClassDef> },
  have: (itemId: string) => number,
  silver: number,
): { ok: true; cost: PromotionCost; target: MercClassDef } | { ok: false; code: string } {
  const tier = d.merc.tiers.find((t) => t.tier === merc.tier);
  if (!tier?.promotion) return { ok: false, code: "max_tier" };
  const target = d.classById.get(targetClassId);
  if (!target || target.parent !== merc.classId || target.tier !== merc.tier + 1)
    return { ok: false, code: "bad_promotion_class" };
  if (merc.level < tier.maxLevel) return { ok: false, code: "promotion_level_too_low" };
  const p = tier.promotion;
  const materialItemId = p.materialQty > 0 && target.line ? d.merc.lineMaterials[target.line] : null;
  if (have(p.tokenItemId) < p.tokenQty) return { ok: false, code: "no_promotion_token" };
  if (materialItemId && have(materialItemId) < p.materialQty) return { ok: false, code: "no_line_material" };
  if (silver < p.feeSilver) return { ok: false, code: "not_enough_silver" };
  return {
    ok: true,
    target,
    cost: {
      tokenItemId: p.tokenItemId,
      tokenQty: p.tokenQty,
      materialItemId,
      materialQty: materialItemId ? p.materialQty : 0,
      feeSilver: p.feeSilver,
    },
  };
}

/** ตำราเปลี่ยนสาย: another class of the same tier on another line (or branch), never the same class. */
export function lineChangeCheck(
  merc: { classId: string; tier: number },
  targetClassId: string,
  classById: ReadonlyMap<string, MercClassDef>,
): string | null {
  const cur = classById.get(merc.classId);
  const target = classById.get(targetClassId);
  if (!cur || !target || target.id === cur.id || target.tier !== merc.tier || merc.tier < 2)
    return "bad_line_change";
  return null;
}

/** ข่มกัน (GAME_SPEC 5.2.2): ×1.2 when the attacker's line counters the defender's, ×0.85 the other way. */
export function counterMultiplier(
  counters: MercClassesFile["counters"],
  attacker: MercLine | null,
  defender: MercLine | null,
): number {
  if (!attacker || !defender) return 1;
  if (counters.beats[attacker]?.includes(defender)) return counters.counterMultiplier;
  if (counters.beats[defender]?.includes(attacker)) return counters.counteredMultiplier;
  return 1;
}

export interface WageDay {
  paid: boolean;
  morale: number;
  unpaidDays: number;
  deserted: boolean;
}

/** One server day of wages for one mercenary (GAME_SPEC 5.2.1): paid → morale up, unpaid → down, 3 days → deserts. */
export function wageDay(
  m: { morale: number; unpaidDays: number },
  paid: boolean,
  cfg: RecruitConfigFile["morale"],
): WageDay {
  if (paid)
    return { paid, morale: Math.min(cfg.max, m.morale + cfg.paidGain), unpaidDays: 0, deserted: false };
  const unpaidDays = m.unpaidDays + 1;
  return {
    paid,
    morale: Math.max(0, m.morale - cfg.unpaidLoss),
    unpaidDays,
    deserted: unpaidDays >= cfg.desertAfterDays,
  };
}

// ───────────────────────────── generals ─────────────────────────────

/** GAME_SPEC 5.3.0: +15% stats per star above ★1; under-rank generals fight at 50% (5.3.4). */
export function generalCombatStats(
  def: GeneralDef,
  level: number,
  stars: number,
  starsCfg: GeneralStarsFile,
  effectiveness = 1,
): FollowerCombatStats {
  const mul = (1 + starsCfg.statBonusPerStar * (stars - 1)) * effectiveness;
  const lv = level - 1;
  return {
    maxHp: Math.round((def.baseStats.hp + def.growthPerLevel.hp * lv) * mul),
    atk: Math.round((def.baseStats.atk + def.growthPerLevel.atk * lv) * mul),
    def: Math.round((def.baseStats.def + def.growthPerLevel.def * lv) * mul),
    hit: 95 + level * 0.5,
    eva: level * 0.3,
    crit: 5 + (def.rarity === "USR" ? 8 : def.rarity === "UR" ? 5 : def.rarity === "SSR" ? 3 : 0),
    lowHpAtkBonus: 0,
    lowHpThreshold: 0,
  };
}

/** Total EXP a level/exp pair represents (for the 80% refund when merging). */
export function totalExp(level: number, exp: number, curve: { base: number; exponent: number }): number {
  let sum = exp;
  for (let l = 1; l < level; l++) sum += expToNext(l, curve);
  return sum;
}

export interface MergeSide {
  id: string;
  generalDefId: string;
  stars: number;
  level: number;
  exp: number;
  active?: boolean;
}

/**
 * GAME_SPEC 5.3.0: two generals of the same id and the same stars make one with stars + 1 (max ★6). A material
 * of another general or another star count is refused. With souls instead of a material, one soul stands in for
 * one copy, so a ★n general needs copiesPerStar[n − 1] souls of its rarity.
 */
export function mergeCheck(
  target: MergeSide,
  material: MergeSide | null,
  starsCfg: GeneralStarsFile,
  souls: { have: number } | null,
): { ok: true; soulsNeeded: number } | { ok: false; code: string } {
  if (target.stars >= starsCfg.copiesPerStar.length) return { ok: false, code: "merge_max_stars" };
  if (material) {
    if (material.id === target.id) return { ok: false, code: "merge_same_unit" };
    if (material.generalDefId !== target.generalDefId) return { ok: false, code: "merge_different_general" };
    if (material.stars !== target.stars) return { ok: false, code: "merge_different_stars" };
    if (material.active) return { ok: false, code: "merge_material_deployed" };
    return { ok: true, soulsNeeded: 0 };
  }
  const need = starsCfg.copiesPerStar[target.stars - 1]!;
  if (!souls || souls.have < need) return { ok: false, code: "not_enough_souls" };
  return { ok: true, soulsNeeded: need };
}

/** Result of a merge: the higher level is kept; 80% of the other side's EXP comes back as EXP manuals. */
export function mergeOutcome(
  target: MergeSide,
  material: MergeSide | null,
  starsCfg: GeneralStarsFile,
): { stars: number; level: number; exp: number; refundManuals: number } {
  if (!material) return { stars: target.stars + 1, level: target.level, exp: target.exp, refundManuals: 0 };
  const curve = starsCfg.expCurve;
  const keepTarget =
    target.level > material.level || (target.level === material.level && target.exp >= material.exp);
  const kept = keepTarget ? target : material;
  const other = keepTarget ? material : target;
  const refund = Math.floor(
    (totalExp(other.level, other.exp, curve) * starsCfg.mergeExpRefund) / starsCfg.expPerManual,
  );
  return { stars: target.stars + 1, level: kept.level, exp: kept.exp, refundManuals: refund };
}

export interface AutoMergeStep {
  targetId: string;
  materialId: string;
  /** Stars of the target after this step. */
  stars: number;
}

/**
 * รวมดาวอัตโนมัติ: which duplicate copies to merge, in order. Only copies of `generalDefIds` are considered. Each
 * step eats one fresh copy (level 1, no EXP, not deployed) into another copy with the same stars, so nothing
 * levelled is ever lost without the player's confirmation; the result can cascade (two ★2 make a ★3, …) up to the
 * star cap. The target is the copy worth keeping: deployed first, then higher level/EXP, then the older one.
 */
export function planAutoMerge(
  generals: readonly MergeSide[],
  generalDefIds: Iterable<string>,
  starsCfg: Pick<GeneralStarsFile, "copiesPerStar">,
): AutoMergeStep[] {
  const want = new Set(generalDefIds);
  const pool = generals.filter((g) => want.has(g.generalDefId)).map((g, order) => ({ ...g, order }));
  const fresh = (g: MergeSide) => g.level <= 1 && g.exp === 0 && !g.active;
  const better = (a: (typeof pool)[number], b: (typeof pool)[number]) =>
    Number(!!b.active) - Number(!!a.active) || b.level - a.level || b.exp - a.exp || a.order - b.order;
  const steps: AutoMergeStep[] = [];
  for (;;) {
    let step: { target: (typeof pool)[number]; material: (typeof pool)[number] } | null = null;
    for (const defId of want) {
      const copies = pool.filter((g) => g.generalDefId === defId);
      const starsLevels = [...new Set(copies.map((g) => g.stars))].sort((x, y) => x - y);
      for (const stars of starsLevels) {
        if (stars >= starsCfg.copiesPerStar.length) continue;
        const same = copies.filter((g) => g.stars === stars).sort(better);
        if (same.length < 2) continue;
        // The material is the least valuable fresh copy; the target the best of the others.
        const material = [...same].reverse().find(fresh);
        if (!material) continue;
        const target = same.find((g) => g !== material)!;
        step = { target, material };
        break;
      }
      if (step) break;
    }
    if (!step) return steps;
    step.target.stars += 1;
    pool.splice(pool.indexOf(step.material), 1);
    steps.push({ targetId: step.target.id, materialId: step.material.id, stars: step.target.stars });
  }
}

/** Bonds whose members are deployed together (GAME_SPEC 5.3.3). */
export function activeBonds(bonds: readonly BondDef[], generalIds: readonly string[]): BondDef[] {
  const have = new Set(generalIds);
  return bonds.filter((b) => b.members.filter((m) => have.has(m)).length >= b.min);
}

export function bondTotals(active: readonly BondDef[]) {
  const t = { atkPercent: 0, hpPercent: 0, mercDefPercent: 0, loyaltyLossPerMinuteInCombat: 0 };
  for (const b of active) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += b.effects[k] ?? 0;
  return t;
}
