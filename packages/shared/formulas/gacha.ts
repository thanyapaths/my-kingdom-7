import { RARITIES, type GachaBanner, type GeneralDef, type Rarity } from "../schemas/followers.ts";
import type { Rng } from "./rng.ts";

/**
 * GAME_SPEC 5.3.2 — summoning historical generals.
 *   base rates R 80% / SR 15% / SSR 4.4% / UR 0.6% (gacha_banners.json, published in game); the premium Heavenly
 *   Court banner has no R or SR at all and is the only one with USR.
 *   pity, in tiers (การันตีเป็นขั้น): SR or better at least every `pity.sr` pulls (optional tier), SSR or better at
 *   least every `pity.ssr` pulls, UR or better at the `pity.ur`-th pull without one, USR at the `pity.usr`-th (optional
 *   top tier); the highest tier that is due wins. Counted
 *   per banner and stored on the server (GachaPity).
 * Shared by the server (authoritative rolls with a crypto RNG) and the client (rate display only).
 */

export interface PityState {
  /** Pulls since the last SR or better. */
  sinceSR: number;
  /** Pulls since the last SSR or better. */
  sinceSSR: number;
  /** Pulls since the last UR or better. */
  sinceUR: number;
  /** Pulls since the last USR (only banners with a `pity.usr` tier count it; absent = 0). */
  sinceUSR?: number;
}

export type PityTier = "sr" | "ur" | "ssr" | "usr";

/** Fresh counters (a banner never pulled). */
export const NO_PITY: Readonly<PityState> = Object.freeze({
  sinceSR: 0,
  sinceSSR: 0,
  sinceUR: 0,
  sinceUSR: 0,
});

export interface PullResult {
  rarity: Rarity;
  generalId: string;
  /**
   * The pity tier that forced this pull, or null. A forced "ssr" / "ur" / "usr" pull also grants a soul
   * (gacha_banners.json soulOnPity); the frequent "sr" tier does not.
   */
  forced: PityTier | null;
  pity: PityState;
}

/** One roll of the base rates (no pity). */
export function rollRarity(rates: Record<Rarity, number>, rng: Rng): Rarity {
  const r = rng();
  let acc = 0;
  let last: Rarity = "R";
  for (const k of RARITIES) {
    if (rates[k] <= 0) continue;
    last = k;
    acc += rates[k];
    if (r < acc) return k;
  }
  return last; // only reachable through floating-point rounding when the rates sum to exactly 1
}

/**
 * Roll among `from` in proportion to their base rates (a forced pull of "X or better"). Rarities at rate 0 are left
 * out; a single candidate is returned without drawing.
 */
function rollAmong(rates: Record<Rarity, number>, from: readonly Rarity[], rng: Rng): Rarity {
  const live = from.filter((k) => rates[k] > 0);
  if (live.length === 0) return from[0]!;
  if (live.length === 1) return live[0]!;
  const total = live.reduce((t, k) => t + rates[k], 0);
  const r = rng() * total;
  let acc = 0;
  for (const k of live) {
    acc += rates[k];
    if (r < acc) return k;
  }
  return live[live.length - 1]!;
}

/** Odds of `from` in proportion to their base rates (the exact counterpart of rollAmong). */
function oddsAmong(rates: Record<Rarity, number>, from: readonly Rarity[]): [Rarity, number][] {
  const live = from.filter((k) => rates[k] > 0);
  if (live.length === 0) return [[from[0]!, 1]];
  const total = live.reduce((t, k) => t + rates[k], 0);
  return live.map((k) => [k, rates[k] / total]);
}

const SR_PLUS: readonly Rarity[] = ["SR", "SSR", "UR", "USR"];
const SSR_PLUS: readonly Rarity[] = ["SSR", "UR", "USR"];
const UR_PLUS: readonly Rarity[] = ["UR", "USR"];

/** Which pity tier (if any) forces the next pull: the highest tier that is due wins. */
function dueTier(banner: Pick<GachaBanner, "pity">, pity: PityState): PityTier | null {
  if (banner.pity.usr !== undefined && (pity.sinceUSR ?? 0) + 1 >= banner.pity.usr) return "usr";
  if (pity.sinceUR + 1 >= banner.pity.ur) return "ur";
  if (pity.sinceSSR + 1 >= banner.pity.ssr) return "ssr";
  if (banner.pity.sr !== undefined && pity.sinceSR + 1 >= banner.pity.sr) return "sr";
  return null;
}

const TIER_FLOOR: Record<PityTier, readonly Rarity[]> = {
  usr: ["USR"],
  ur: UR_PLUS,
  ssr: SSR_PLUS,
  sr: SR_PLUS,
};

/** The rarity of the next pull given the pity counters (the highest tier that is due wins). */
export function pullRarity(
  banner: Pick<GachaBanner, "rates" | "pity">,
  pity: PityState,
  rng: Rng,
): { rarity: Rarity; forced: PityTier | null } {
  const tier = dueTier(banner, pity);
  if (tier === "usr") return { rarity: "USR", forced: "usr" };
  if (tier) return { rarity: rollAmong(banner.rates, TIER_FLOOR[tier], rng), forced: tier };
  return { rarity: rollRarity(banner.rates, rng), forced: null };
}

/** Exact odds of each rarity on the next pull given the pity counters (pullRarity without the dice). */
export function rarityOdds(banner: Pick<GachaBanner, "rates" | "pity">, pity: PityState): [Rarity, number][] {
  const tier = dueTier(banner, pity);
  if (tier === "usr") return [["USR", 1]];
  if (tier) return oddsAmong(banner.rates, TIER_FLOOR[tier]);
  return RARITIES.filter((k) => banner.rates[k] > 0).map((k) => [k, banner.rates[k]]);
}

const RANK: Record<Rarity, number> = { R: 0, SR: 1, SSR: 2, UR: 3, USR: 4 };

export function nextPity(pity: PityState, rarity: Rarity): PityState {
  const at = RANK[rarity];
  return {
    sinceSR: at >= RANK.SR ? 0 : pity.sinceSR + 1,
    sinceSSR: at >= RANK.SSR ? 0 : pity.sinceSSR + 1,
    sinceUR: at >= RANK.UR ? 0 : pity.sinceUR + 1,
    sinceUSR: at >= RANK.USR ? 0 : (pity.sinceUSR ?? 0) + 1,
  };
}

/** Generals a banner can give, by rarity (empty pool = every general). */
export function bannerPool(
  banner: Pick<GachaBanner, "pool">,
  generals: readonly GeneralDef[],
  rarity: Rarity,
) {
  return generals.filter(
    (g) => g.rarity === rarity && (banner.pool.length === 0 || banner.pool.includes(g.id)),
  );
}

/** Pick the general for a rarity: featured generals take `rateUp.share` of their rarity, the rest split evenly. */
export function pickGeneral(
  banner: Pick<GachaBanner, "pool" | "rateUp">,
  generals: readonly GeneralDef[],
  rarity: Rarity,
  rng: Rng,
): string {
  const pool = bannerPool(banner, generals, rarity);
  if (pool.length === 0) throw new Error(`banner has no ${rarity} general`);
  const featured = pool.filter((g) => banner.rateUp?.generals.includes(g.id));
  const others = pool.filter((g) => !banner.rateUp?.generals.includes(g.id));
  let from = pool;
  if (featured.length > 0 && banner.rateUp) {
    from = others.length === 0 || rng() < banner.rateUp.share ? featured : others;
  }
  return from[Math.floor(rng() * from.length)]!.id;
}

/** One complete pull: rarity (with pity), general, next pity counters. */
export function pull(
  banner: GachaBanner,
  pity: PityState,
  generals: readonly GeneralDef[],
  rng: Rng,
): PullResult {
  const { rarity, forced } = pullRarity(banner, pity, rng);
  return {
    rarity,
    generalId: pickGeneral(banner, generals, rarity, rng),
    forced,
    pity: nextPity(pity, rarity),
  };
}

/**
 * Long-run share of each rarity including pity (what a player actually gets on average), computed exactly from
 * the renewal structure: a cycle runs from one top-tier pull to the next (USR on a banner with a `pity.usr` tier,
 * otherwise UR or better), and every such pull resets all the counters the cycle tracks. `states` holds the chance
 * of reaching the next pull of the cycle with each set of lower counters. Rate = expected count per cycle /
 * expected cycle length.
 */
export function effectiveRates(banner: Pick<GachaBanner, "rates" | "pity">): Record<Rarity, number> {
  const topUsr = banner.pity.usr !== undefined;
  const cycle = topUsr ? banner.pity.usr! : banner.pity.ur;
  const ends = (k: Rarity) => (topUsr ? k === "USR" : RANK[k] >= RANK.UR);
  const count: Record<Rarity, number> = { R: 0, SR: 0, SSR: 0, UR: 0, USR: 0 };
  // Counters no tier reads are kept at 0 so they do not multiply the states (e.g. sinceSR without an SR tier).
  const hasSr = banner.pity.sr !== undefined;
  const span = Math.max(banner.pity.ssr, banner.pity.ur) + 1;
  let states = new Map<number, { pity: PityState; p: number }>([[0, { pity: NO_PITY, p: 1 }]]);
  let expectedLength = 0;
  for (let u = 0; u < cycle && states.size > 0; u++) {
    const next = new Map<number, { pity: PityState; p: number }>();
    for (const { pity, p } of states.values()) {
      expectedLength += p;
      for (const [k, odds] of rarityOdds(banner, pity)) {
        const q = p * odds;
        if (q === 0) continue;
        count[k] += q;
        if (ends(k)) continue;
        const np = nextPity(pity, k);
        if (!hasSr) np.sinceSR = 0;
        const key = (np.sinceSR * span + np.sinceSSR) * span + np.sinceUR;
        const at = next.get(key);
        if (at) at.p += q;
        else next.set(key, { pity: np, p: q });
      }
    }
    states = next;
  }
  const out = { ...count };
  for (const k of RARITIES) out[k] = count[k] / expectedLength;
  return out;
}

export interface PublishedRates {
  base: Record<Rarity, number>;
  /** Including pity, long-run average. */
  effective: Record<Rarity, number>;
  pity: { sr?: number; ssr: number; ur: number; usr?: number };
  /** Chance per pull of each general (base rates, pity excluded). */
  generals: { generalId: string; rarity: Rarity; rate: number; featured: boolean }[];
}

/** Everything the summon window must show (GAME_SPEC 5.3.2 "ต้องแสดงอัตราดรอปในเกม", 14). */
export function publishedRates(banner: GachaBanner, generals: readonly GeneralDef[]): PublishedRates {
  const list: PublishedRates["generals"] = [];
  for (const rarity of RARITIES) {
    if (banner.rates[rarity] <= 0) continue; // never rolled (e.g. USR outside the premium banner)
    const pool = bannerPool(banner, generals, rarity);
    const featured = pool.filter((g) => banner.rateUp?.generals.includes(g.id));
    const others = pool.filter((g) => !banner.rateUp?.generals.includes(g.id));
    for (const g of pool) {
      const isFeatured = featured.includes(g);
      let share = 1 / pool.length;
      if (banner.rateUp && featured.length > 0)
        share =
          others.length === 0
            ? 1 / featured.length
            : isFeatured
              ? banner.rateUp.share / featured.length
              : (1 - banner.rateUp.share) / others.length;
      list.push({ generalId: g.id, rarity, rate: banner.rates[rarity] * share, featured: isFeatured });
    }
  }
  return {
    base: { ...banner.rates },
    effective: effectiveRates(banner),
    pity: { ...banner.pity },
    generals: list,
  };
}
