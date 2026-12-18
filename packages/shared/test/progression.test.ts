import { describe, expect, it } from "vitest";
import {
  campPendingFor,
  campReward,
  mergeCampPending,
  enlightenmentChance,
  grantDailyBotTime,
  meridianBonuses,
  meridianPointCost,
  qiFromKill,
  rollEnlightenment,
  serverDay,
  skillQiCost,
} from "../formulas/progression.ts";
import { seededRng } from "../formulas/rng.ts";
import { gameData } from "../gameData.ts";

const H = 3_600_000;

describe("qi and skills (GAME_SPEC 4.4)", () => {
  it("qi = monsterLevel × qiRate × multiplier", () => {
    expect(qiFromKill(10, 2, 1)).toBe(20);
    expect(qiFromKill(10, 2, 0.8)).toBe(16);
  });
  it("skill qi cost per level, none beyond 10", () => {
    const def = gameData().skillById.get("recruit_basic_slash")!;
    expect(skillQiCost(def, 0)).toBe(def.qiCostByLevel[0]);
    expect(skillQiCost(def, 9)).toBe(def.qiCostByLevel[9]);
    expect(skillQiCost(def, 10)).toBeNull();
  });
  it("rollEnlightenment is deterministic for a seed and matches the chance over many rolls", () => {
    const cfg = gameData().config.progress;
    expect(rollEnlightenment(5, cfg, seededRng(9))).toBe(rollEnlightenment(5, cfg, seededRng(9)));
    expect(rollEnlightenment(5, cfg, () => 0.054)).toBe(true); // 5% + 5 × 0.1% = 5.5%
    expect(rollEnlightenment(5, cfg, () => 0.056)).toBe(false);
    const rng = seededRng(3);
    let n = 0;
    for (let i = 0; i < 20_000; i++) if (rollEnlightenment(100, cfg, rng)) n++;
    expect(n / 20_000).toBeGreaterThan(0.14);
    expect(n / 20_000).toBeLessThan(0.16);
  });
  it("enlightenment 5% + SPI, capped", () => {
    expect(enlightenmentChance(0, 0.05, 0.001, 0.25)).toBeCloseTo(0.05);
    expect(enlightenmentChance(100, 0.05, 0.001, 0.25)).toBeCloseTo(0.15);
    expect(enlightenmentChance(10_000, 0.05, 0.001, 0.25)).toBe(0.25);
  });
});

describe("meridians", () => {
  const cfg = gameData().meridians;
  it("cost rises per point and per meridian; level gated", () => {
    expect(meridianPointCost(cfg, 0, 0, 1)).toBe(100);
    expect(meridianPointCost(cfg, 1, 0, 1)).toBeNull(); // needs Lv 5
    expect(meridianPointCost(cfg, 1, 0, 5)).toBe(110);
    expect(meridianPointCost(cfg, 0, 5, 99)).toBeNull(); // full
  });
  it("complete meridians add their line bonus", () => {
    const first = cfg.meridians[0]!;
    const b = meridianBonuses(cfg, new Map([[first.id, 5]]));
    for (const [k, v] of Object.entries(first.perPoint)) expect(b.perPoint[k]).toBe(v * 5);
    expect(b.line).toEqual(first.lineBonus);
    expect(meridianBonuses(cfg, new Map([[first.id, 4]])).line).toEqual({});
  });
});

describe("offline camp (GAME_SPEC 3.4)", () => {
  const { camp, config } = gameData();
  const t0 = Date.UTC(2026, 0, 1);
  it("is computed from server timestamps only", () => {
    const a = campReward(camp, config.exp, 10, 0, t0, t0 + 2 * H, seededRng(1));
    const b = campReward(camp, config.exp, 10, 0, t0, t0 + 2 * H, seededRng(1));
    expect(a).toEqual(b);
    expect(a.elapsedSeconds).toBe(7200);
    expect(a.exp).toBeGreaterThan(0);
  });
  it("caps at 12 hours", () => {
    const twelve = campReward(camp, config.exp, 10, 0, t0, t0 + 12 * H, seededRng(1));
    const week = campReward(camp, config.exp, 10, 0, t0, t0 + 24 * 7 * H, seededRng(1));
    expect(week.elapsedSeconds).toBe(12 * 3600);
    expect(week.exp).toBe(twelve.exp);
    expect(week.qi).toBe(twelve.qi);
  });
  it("efficiency 0.5 and camp tier multiply the reward", () => {
    const r = campReward(camp, config.exp, 10, 0, t0, t0 + H, seededRng(1));
    expect(r.qi).toBe(Math.floor(10 * camp.qiPerHourPerLevel * 1 * 0.5));
    const r2 = campReward(camp, config.exp, 10, 2, t0, t0 + H, seededRng(1));
    expect(r2.qi).toBe(Math.floor(10 * camp.qiPerHourPerLevel * camp.tierMultipliers[2]! * 0.5));
  });
  it("a logout time in the future gives nothing", () => {
    const r = campReward(camp, config.exp, 10, 0, t0 + H, t0, seededRng(1));
    expect(r).toMatchObject({ elapsedSeconds: 0, exp: 0, qi: 0, silver: 0, items: [] });
  });
  it("pending reward: nothing below minElapsedSeconds, capped flag past 12 h", () => {
    const short = t0 + (camp.minElapsedSeconds - 1) * 1000;
    expect(
      campPendingFor(camp, campReward(camp, config.exp, 10, 0, t0, short, seededRng(1)), t0, short),
    ).toBe(null);
    const three = campPendingFor(
      camp,
      campReward(camp, config.exp, 10, 0, t0, t0 + 3 * H, seededRng(1)),
      t0,
      t0 + 3 * H,
    )!;
    expect(three).toMatchObject({
      elapsedSeconds: 3 * 3600,
      capped: false,
      capHours: 12,
      computedAt: t0 + 3 * H,
    });
    const long = campPendingFor(
      camp,
      campReward(camp, config.exp, 10, 0, t0, t0 + 30 * H, seededRng(1)),
      t0,
      t0 + 30 * H,
    )!;
    expect(long).toMatchObject({ elapsedSeconds: 12 * 3600, capped: true });
  });
  it("unclaimed periods add up, each capped on its own", () => {
    const rng = () => 0; // every drop roll succeeds
    const p = (from: number, to: number) =>
      campPendingFor(camp, campReward(camp, config.exp, 10, 0, from, to, rng), from, to);
    const a = p(t0, t0 + 30 * H)!;
    const b = p(t0 + 40 * H, t0 + 43 * H)!;
    const m = mergeCampPending(a, b)!;
    expect(m.elapsedSeconds).toBe(15 * 3600);
    expect(m.exp).toBe(a.exp + b.exp);
    expect(m.qi).toBe(a.qi + b.qi);
    expect(m.silver).toBe(a.silver + b.silver);
    expect(m).toMatchObject({ logoutAt: t0, computedAt: t0 + 43 * H, capped: true });
    const wood = (x: typeof a) => x.items.find((i) => i.itemId === "promotion_token_wood")?.qty ?? 0;
    expect(wood(m)).toBe(wood(a) + wood(b));
    expect(mergeCampPending(null, b)).toBe(b);
    expect(mergeCampPending(a, null)).toBe(a);
  });
});

describe("imperial tokens (GAME_SPEC 3.3)", () => {
  const bot = gameData().bot;
  it("uses the server timezone for the day boundary", () => {
    // 2026-01-01 18:00 UTC = 2026-01-02 01:00 in Bangkok
    expect(serverDay(Date.UTC(2026, 0, 1, 18), "Asia/Bangkok")).toBe("2026-01-02");
  });
  it("grants 4 h per day and stores at most 12 h", () => {
    const now = Date.UTC(2026, 0, 10, 5);
    const first = grantDailyBotTime(bot, 0, null, now);
    expect(first.storedSeconds).toBe(4 * 3600);
    expect(grantDailyBotTime(bot, first.storedSeconds, first.lastGrantDay, now).grantedSeconds).toBe(0);
    const later = grantDailyBotTime(bot, 4 * 3600, first.lastGrantDay, now + 10 * 24 * H);
    expect(later.storedSeconds).toBe(12 * 3600);
  });
  it("never takes away time bought above the cap", () => {
    expect(grantDailyBotTime(bot, 13 * 3600, "2026-01-01", Date.UTC(2026, 0, 5)).storedSeconds).toBe(
      13 * 3600,
    );
  });
});
