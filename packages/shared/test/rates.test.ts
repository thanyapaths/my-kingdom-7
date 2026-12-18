import { describe, expect, it } from "vitest";
import { applyDropChance, resolveMultiplier } from "../formulas/rates.ts";
import { RateEvent, RatesFile } from "../schemas/data.ts";

const rates = RatesFile.parse({
  base: { exp: 1, qi: 1, drop: 1, silver: 1, mercenaryExp: 1, enhanceSuccess: 1, craftGreatSuccess: 1 },
  caps: { exp: 20, drop: 10 },
});

const songkran = RateEvent.parse({
  id: "songkran_2027",
  name: { th: "สงกรานต์ EXP x5", en: "Songkran EXP x5" },
  start: "2027-04-12T00:00:00+07:00",
  end: "2027-04-16T23:59:59+07:00",
  multipliers: { exp: 5, drop: 2 },
  scope: { zones: "*", levelMin: 1, levelMax: 120 },
});

const ctx = (iso: string, extra: Partial<{ zoneId: string; level: number; minutes: number }> = {}) => ({
  now: new Date(iso),
  zoneId: extra.zoneId ?? "test_plain",
  level: extra.level ?? 10,
  localMinutesOfDay: extra.minutes ?? 600,
});

describe("resolveMultiplier", () => {
  it("is the base rate when no event is active", () => {
    expect(resolveMultiplier("exp", rates, [songkran], ctx("2027-04-01T00:00:00+07:00"))).toBe(1);
  });
  it("multiplies active events and personal buffs", () => {
    const c = ctx("2027-04-13T12:00:00+07:00");
    expect(resolveMultiplier("exp", rates, [songkran], c)).toBe(5);
    expect(resolveMultiplier("exp", rates, [songkran], c, 1.5)).toBe(7.5);
    expect(resolveMultiplier("qi", rates, [songkran], c)).toBe(1);
  });
  it("clamps to the configured cap", () => {
    const c = ctx("2027-04-13T12:00:00+07:00");
    expect(resolveMultiplier("exp", rates, [songkran, songkran], c, 2)).toBe(20);
  });
  it("respects level, zone and daily window scope", () => {
    const golden = RateEvent.parse({
      ...songkran,
      id: "golden",
      scope: {
        zones: ["changan_outskirts"],
        levelMin: 20,
        levelMax: 50,
        dailyWindow: { start: "20:00", end: "22:00" },
      },
    });
    const t = "2027-04-13T12:00:00+07:00";
    expect(
      resolveMultiplier(
        "exp",
        rates,
        [golden],
        ctx(t, { zoneId: "changan_outskirts", level: 30, minutes: 20 * 60 + 30 }),
      ),
    ).toBe(5);
    expect(
      resolveMultiplier("exp", rates, [golden], ctx(t, { zoneId: "test_plain", level: 30, minutes: 1230 })),
    ).toBe(1);
    expect(
      resolveMultiplier(
        "exp",
        rates,
        [golden],
        ctx(t, { zoneId: "changan_outskirts", level: 10, minutes: 1230 }),
      ),
    ).toBe(1);
    expect(
      resolveMultiplier(
        "exp",
        rates,
        [golden],
        ctx(t, { zoneId: "changan_outskirts", level: 30, minutes: 23 * 60 }),
      ),
    ).toBe(1);
  });
});

describe("applyDropChance", () => {
  it("never exceeds 100%", () => {
    expect(applyDropChance(0.3, 10)).toBe(1);
    expect(applyDropChance(0.05, 2)).toBeCloseTo(0.1);
  });
});
