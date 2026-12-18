import { describe, expect, it } from "vitest";
import { applyExp, expToNext } from "../formulas/exp.ts";
import { gameData } from "../gameData.ts";

const curve = { base: 100, exponent: 1.8 };

describe("expToNext", () => {
  it("matches round(100 * lv^1.8)", () => {
    expect(expToNext(1, curve)).toBe(100);
    expect(expToNext(2, curve)).toBe(Math.round(100 * 2 ** 1.8)); // 348
    expect(expToNext(10, curve)).toBe(6310);
  });
  it("rejects invalid levels", () => {
    expect(() => expToNext(0, curve)).toThrow(RangeError);
    expect(() => expToNext(1.5, curve)).toThrow(RangeError);
  });
  it("uses the curve from game_config.json", () => {
    expect(gameData().config.exp).toEqual(curve);
  });
});

describe("applyExp", () => {
  it("levels up across multiple levels and carries the remainder", () => {
    const r = applyExp({ level: 1, exp: 0 }, 100 + 348 + 5, curve, 120);
    expect(r).toEqual({ level: 3, exp: 5, levelsGained: 2 });
  });
  it("stops at max level", () => {
    const r = applyExp({ level: 119, exp: 0 }, 1e12, curve, 120);
    expect(r.level).toBe(120);
    expect(r.exp).toBe(0);
  });
  it("rejects negative gains", () => {
    expect(() => applyExp({ level: 1, exp: 0 }, -1, curve, 120)).toThrow();
  });
});
