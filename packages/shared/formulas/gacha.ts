import { RARITIES, type GachaBanner, type GeneralDef, type Rarity } from "../schemas/followers.ts";
import type { Rng } from "./rng.ts";

/**
 * GAME_SPEC 5.3.2 — summoning historical generals.
 *   base rates R 80% / SR 15% / SSR 4.4% / UR 0.6% (gacha_banners.json, published in game)
 *   pity: a pull of SSR or better at least every `pity.ssr` pulls; UR at the `pity.ur`-th pull without one,
 *   counted per banner and stored on the server (GachaPity).
 * Shared by the server (authoritative rolls with a crypto RNG) and the client (rate display only).
 */

export interface PityState {
  /** Pulls since the last SSR or UR. */
  sinceSSR: number;
  /** Pulls since the last UR. */
  sinceUR: number;
}

export interface PullResult {
  rarity: Rarity;
  generalId: string;
  /** "ssr" / "ur" when the pity counter forced this pull (it then also grants a soul, see gacha_banners.json). */
  forced: "ssr" | "ur" | null;
  pity: PityState;
}

/** One roll of the base rates (no pity). */
export function rollRarity(rates: Record<Rarity, number>, rng: Rng): Rarity {
  const r = rng();
  let acc = 0;
  for (const k of RARITIES) {
    acc += rates[k];
    if (r < acc) return k;
  }
  return "R"; // only reachable through floating-point rounding when the rates sum to exactly 1
}

/** The rarity of the next pull given the pity counters. */
export function pullRarity(
  banner: Pick<GachaBanner, "rates" | "pity">,
  pity: PityState,
  rng: Rng,
): { rarity: Rarity; forced: "ssr" | "ur" | null } {
  if (pity.sinceUR + 1 >= banner.pity.ur) return { rarity: "UR", forced: "ur" };
  if (pity.sinceSSR + 1 >= banner.pity.ssr) {
    // Guaranteed SSR or better, split by the base SSR:UR ratio.
    const ssr = banner.rates.SSR;
    const ur = banner.rates.UR;
    return { rarity: rng() * (ssr + ur) < ssr ? "SSR" : "UR", forced: "ssr" };
  }
  return { rarity: rollRarity(banner.rates, rng), forced: null };
}

export function nextPity(pity: PityState, rarity: Rarity): PityState {
  return {
    sinceSSR: rarity === "SSR" || rarity === "UR" ? 0 : pity.sinceSSR + 1,
    sinceUR: rarity === "UR" ? 0 : pity.sinceUR + 1,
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
 * the renewal structure: a cycle runs from one UR to the next; dp[s] is the chance of reaching the next pull of
 * the cycle with `s` pulls since the last SSR+. Rate = expected count per cycle / expected cycle length.
 */
export function effectiveRates(banner: Pick<GachaBanner, "rates" | "pity">): Record<Rarity, number> {
  const { rates, pity } = banner;
  const count: Record<Rarity, number> = { R: 0, SR: 0, SSR: 0, UR: 0 };
  let dp = new Float64Array(pity.ssr);
  dp[0] = 1;
  let expectedLength = 0;
  for (let u = 0; u < pity.ur; u++) {
    const next = new Float64Array(pity.ssr);
    for (let s = 0; s < pity.ssr; s++) {
      const p = dp[s]!;
      if (p === 0) continue;
      expectedLength += p;
      if (u + 1 >= pity.ur) {
        count.UR += p;
        continue;
      }
      if (s + 1 >= pity.ssr) {
        const ur = rates.UR / (rates.SSR + rates.UR);
        count.UR += p * ur;
        count.SSR += p * (1 - ur);
        next[0] = next[0]! + p * (1 - ur);
        continue;
      }
      count.R += p * rates.R;
      count.SR += p * rates.SR;
      count.SSR += p * rates.SSR;
      count.UR += p * rates.UR;
      next[s + 1] = next[s + 1]! + p * (rates.R + rates.SR);
      next[0] = next[0]! + p * rates.SSR;
    }
    dp = next;
  }
  return {
    R: count.R / expectedLength,
    SR: count.SR / expectedLength,
    SSR: count.SSR / expectedLength,
    UR: count.UR / expectedLength,
  };
}

export interface PublishedRates {
  base: Record<Rarity, number>;
  /** Including pity, long-run average. */
  effective: Record<Rarity, number>;
  pity: { ssr: number; ur: number };
  /** Chance per pull of each general (base rates, pity excluded). */
  generals: { generalId: string; rarity: Rarity; rate: number; featured: boolean }[];
}

/** Everything the summon window must show (GAME_SPEC 5.3.2 "ต้องแสดงอัตราดรอปในเกม", 14). */
export function publishedRates(banner: GachaBanner, generals: readonly GeneralDef[]): PublishedRates {
  const list: PublishedRates["generals"] = [];
  for (const rarity of RARITIES) {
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
