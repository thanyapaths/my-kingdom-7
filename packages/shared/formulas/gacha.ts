import { RARITIES, type GachaBanner, type GeneralDef, type Rarity } from "../schemas/followers.ts";
import type { Rng } from "./rng.ts";

/**
 * GAME_SPEC 5.3.2 — summoning historical generals.
 *   base rates R 80% / SR 15% / SSR 4.4% / UR 0.6% (gacha_banners.json, published in game)
 *   pity, in tiers (การันตีเป็นขั้น): SR or better at least every `pity.sr` pulls (optional tier), SSR or better at
 *   least every `pity.ssr` pulls, UR at the `pity.ur`-th pull without one; the highest tier that is due wins. Counted
 *   per banner and stored on the server (GachaPity).
 * Shared by the server (authoritative rolls with a crypto RNG) and the client (rate display only).
 */

export interface PityState {
  /** Pulls since the last SR, SSR or UR. */
  sinceSR: number;
  /** Pulls since the last SSR or UR. */
  sinceSSR: number;
  /** Pulls since the last UR. */
  sinceUR: number;
}

export type PityTier = "sr" | "ur" | "ssr";

/** Fresh counters (a banner never pulled). */
export const NO_PITY: Readonly<PityState> = Object.freeze({ sinceSR: 0, sinceSSR: 0, sinceUR: 0 });

export interface PullResult {
  rarity: Rarity;
  generalId: string;
  /**
   * The pity tier that forced this pull, or null. A forced "ssr" / "ur" pull also grants a soul (gacha_banners.json
   * soulOnPity); the frequent "sr" tier does not.
   */
  forced: PityTier | null;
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

/** Roll among `from` in proportion to their base rates (a forced pull of "X or better"). */
function rollAmong(rates: Record<Rarity, number>, from: readonly Rarity[], rng: Rng): Rarity {
  const total = from.reduce((t, k) => t + rates[k], 0);
  const r = rng() * total;
  let acc = 0;
  for (const k of from) {
    acc += rates[k];
    if (r < acc) return k;
  }
  return from[from.length - 1]!;
}

const SR_PLUS: readonly Rarity[] = ["SR", "SSR", "UR"];
const SSR_PLUS: readonly Rarity[] = ["SSR", "UR"];

/** The rarity of the next pull given the pity counters (the highest tier that is due wins). */
export function pullRarity(
  banner: Pick<GachaBanner, "rates" | "pity">,
  pity: PityState,
  rng: Rng,
): { rarity: Rarity; forced: PityTier | null } {
  if (pity.sinceUR + 1 >= banner.pity.ur) return { rarity: "UR", forced: "ur" };
  if (pity.sinceSSR + 1 >= banner.pity.ssr)
    return { rarity: rollAmong(banner.rates, SSR_PLUS, rng), forced: "ssr" };
  if (banner.pity.sr !== undefined && pity.sinceSR + 1 >= banner.pity.sr)
    return { rarity: rollAmong(banner.rates, SR_PLUS, rng), forced: "sr" };
  return { rarity: rollRarity(banner.rates, rng), forced: null };
}

export function nextPity(pity: PityState, rarity: Rarity): PityState {
  return {
    sinceSR: rarity === "R" ? pity.sinceSR + 1 : 0,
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
 * the renewal structure: a cycle runs from one UR to the next; dp[r][s] is the chance of reaching the next pull of
 * the cycle with `r` pulls since the last SR+ and `s` since the last SSR+. Rate = expected count per cycle / expected
 * cycle length.
 */
export function effectiveRates(banner: Pick<GachaBanner, "rates" | "pity">): Record<Rarity, number> {
  const { rates, pity } = banner;
  const hasSr = pity.sr !== undefined;
  const rows = hasSr ? pity.sr! : 1;
  const cols = pity.ssr;
  const count: Record<Rarity, number> = { R: 0, SR: 0, SSR: 0, UR: 0 };
  const srShare = (k: Rarity) => rates[k] / (rates.SR + rates.SSR + rates.UR);
  const ssrShare = (k: Rarity) => rates[k] / (rates.SSR + rates.UR);
  let dp = new Float64Array(rows * cols);
  dp[0] = 1;
  let expectedLength = 0;
  for (let u = 0; u < pity.ur; u++) {
    const next = new Float64Array(rows * cols);
    const add = (r: number, s: number, p: number) => (next[r * cols + s] = next[r * cols + s]! + p);
    for (let r = 0; r < rows; r++)
      for (let s = 0; s < cols; s++) {
        const p = dp[r * cols + s]!;
        if (p === 0) continue;
        expectedLength += p;
        if (u + 1 >= pity.ur) {
          count.UR += p;
          continue;
        }
        if (s + 1 >= pity.ssr) {
          count.UR += p * ssrShare("UR");
          count.SSR += p * ssrShare("SSR");
          add(0, 0, p * ssrShare("SSR"));
          continue;
        }
        if (hasSr && r + 1 >= pity.sr!) {
          count.SR += p * srShare("SR");
          count.SSR += p * srShare("SSR");
          count.UR += p * srShare("UR");
          add(0, s + 1, p * srShare("SR"));
          add(0, 0, p * srShare("SSR"));
          continue;
        }
        count.R += p * rates.R;
        count.SR += p * rates.SR;
        count.SSR += p * rates.SSR;
        count.UR += p * rates.UR;
        add(hasSr ? r + 1 : 0, s + 1, p * rates.R);
        add(0, s + 1, p * rates.SR);
        add(0, 0, p * rates.SSR);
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
  pity: { sr?: number; ssr: number; ur: number };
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
