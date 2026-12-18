import { describe, expect, it } from "vitest";
import { loadGameData } from "../gameData.ts";
import {
  effectiveRates,
  nextPity,
  pull,
  pullRarity,
  publishedRates,
  rollRarity,
  type PityState,
} from "../formulas/gacha.ts";
import { seededRng } from "../formulas/rng.ts";
import { RARITIES, type GachaBanner, type Rarity } from "../schemas/followers.ts";

const data = loadGameData();
const generals = data.followers.generals;
const standard = data.followers.gacha.banners.find((b) => b.id === "standard")!;
const rateUp = data.followers.gacha.banners.find((b) => b.kind === "rate_up")!;
const N = 1_000_000;
/** GAME_SPEC 12 phase 5: "จำลองสุ่มกาชา 1,000,000 ครั้งได้อัตราตรงตาม config (±0.1%)" — absolute ±0.001. */
const TOL = 0.001;

const counts = () => ({ R: 0, SR: 0, SSR: 0, UR: 0 }) as Record<Rarity, number>;

describe("gacha rates (GAME_SPEC 5.3.2)", () => {
  it("the configured rates are R 80 / SR 15 / SSR 4.4 / UR 0.6 and sum to 1", () => {
    expect(standard.rates).toEqual({ R: 0.8, SR: 0.15, SSR: 0.044, UR: 0.006 });
    for (const b of data.followers.gacha.banners)
      expect(RARITIES.reduce((s, r) => s + b.rates[r], 0)).toBeCloseTo(1, 12);
  });

  it("1,000,000 base rolls match the configured rates within ±0.1%", () => {
    const rng = seededRng(20261218);
    const c = counts();
    for (let i = 0; i < N; i++) c[rollRarity(standard.rates, rng)]++;
    for (const r of RARITIES) expect(Math.abs(c[r] / N - standard.rates[r])).toBeLessThan(TOL);
  });

  it("1,000,000 pulls with pity match the published effective rates within ±0.1%", () => {
    const rng = seededRng(7);
    const c = counts();
    let pity: PityState = { sinceSSR: 0, sinceUR: 0 };
    for (let i = 0; i < N; i++) {
      const r = pullRarity(standard, pity, rng);
      c[r.rarity]++;
      pity = nextPity(pity, r.rarity);
    }
    const eff = effectiveRates(standard);
    expect(RARITIES.reduce((s, r) => s + eff[r], 0)).toBeCloseTo(1, 9);
    for (const r of RARITIES) expect(Math.abs(c[r] / N - eff[r])).toBeLessThan(TOL);
    // Pity only ever moves chance upwards, toward SSR and UR.
    expect(eff.UR).toBeGreaterThan(standard.rates.UR);
    expect(eff.SSR).toBeGreaterThan(standard.rates.SSR);
  });

  it("rate-up: featured generals take their share of their rarity over 1,000,000 pulls", () => {
    const rng = seededRng(99);
    const published = publishedRates(rateUp, generals);
    const byGeneral = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      const r = pull(rateUp, { sinceSSR: 0, sinceUR: 0 }, generals, rng); // pity never fires
      byGeneral.set(r.generalId, (byGeneral.get(r.generalId) ?? 0) + 1);
    }
    for (const g of published.generals)
      expect(Math.abs((byGeneral.get(g.generalId) ?? 0) / N - g.rate)).toBeLessThan(TOL);
    const sum = published.generals.reduce((s, g) => s + g.rate, 0);
    expect(sum).toBeCloseTo(1, 9);
    const hanXin = published.generals.find((g) => g.generalId === "han_xin")!;
    const otherUr = published.generals.find((g) => g.rarity === "UR" && !g.featured)!;
    expect(hanXin.featured).toBe(true);
    expect(hanXin.rate).toBeGreaterThan(otherUr.rate);
  });
});

describe("gacha pity (GAME_SPEC 5.3.2)", () => {
  /** An RNG that always rolls the worst result: every base pull is R (and a forced SSR+ is an SSR). */
  const unlucky = () => 0;

  it("an SSR or better arrives by the 60th pull and a UR by the 180th, even with the worst luck", () => {
    let pity: PityState = { sinceSSR: 0, sinceUR: 0 };
    const got: { i: number; rarity: Rarity; forced: string | null }[] = [];
    for (let i = 1; i <= 180; i++) {
      const r = pull(standard, pity, generals, unlucky);
      pity = r.pity;
      if (r.rarity !== "R") got.push({ i, rarity: r.rarity, forced: r.forced });
    }
    expect(got.map((g) => g.i)).toEqual([60, 120, 180]);
    expect(got.at(-1)).toEqual({ i: 180, rarity: "UR", forced: "ur" });
    expect(got[0]!.forced).toBe("ssr");
    expect(pity).toEqual({ sinceSSR: 0, sinceUR: 0 });
  });

  it("never goes more than 60 pulls without SSR+ or 180 without UR over a long seeded run", () => {
    const rng = seededRng(42);
    let pity: PityState = { sinceSSR: 0, sinceUR: 0 };
    let maxSsrGap = 0;
    let maxUrGap = 0;
    let sinceSsr = 0;
    let sinceUr = 0;
    for (let i = 0; i < 200_000; i++) {
      const r = pull(standard, pity, generals, rng);
      pity = r.pity;
      sinceSsr = r.rarity === "SSR" || r.rarity === "UR" ? 0 : sinceSsr + 1;
      sinceUr = r.rarity === "UR" ? 0 : sinceUr + 1;
      maxSsrGap = Math.max(maxSsrGap, sinceSsr);
      maxUrGap = Math.max(maxUrGap, sinceUr);
    }
    expect(maxSsrGap).toBeLessThan(standard.pity.ssr);
    expect(maxUrGap).toBeLessThan(standard.pity.ur);
  });

  it("an SSR resets only the SSR counter; a UR resets both", () => {
    expect(nextPity({ sinceSSR: 10, sinceUR: 50 }, "SSR")).toEqual({ sinceSSR: 0, sinceUR: 51 });
    expect(nextPity({ sinceSSR: 10, sinceUR: 50 }, "UR")).toEqual({ sinceSSR: 0, sinceUR: 0 });
    expect(nextPity({ sinceSSR: 10, sinceUR: 50 }, "SR")).toEqual({ sinceSSR: 11, sinceUR: 51 });
  });

  it("effective rates follow the pity thresholds", () => {
    const noPity: GachaBanner = { ...standard, pity: { ssr: 3000, ur: 3001 } };
    const e = effectiveRates(noPity);
    for (const r of RARITIES) expect(e[r]).toBeCloseTo(standard.rates[r], 6);
  });

  it("only real historical generals are summonable, every one with two skills", () => {
    const ids = new Set(generals.map((g) => g.id));
    expect(ids.size).toBe(generals.length);
    // The legendary Hua Mulan from the spec's example list is left out: generals must be historical people.
    expect(ids.has("hua_mulan")).toBe(false);
    for (const g of generals) expect(g.skills).toHaveLength(2);
  });
});
