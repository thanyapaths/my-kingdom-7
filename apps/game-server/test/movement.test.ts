import { describe, expect, it } from "vitest";
import { NAV_FLAGS, NavGrid } from "@mk7/shared";
import { normaliseIntent, stepMovement } from "@mk7/shared";
import { TickMetrics } from "../src/sim/tickMetrics.ts";

// 10x10 m grid of 0.5 m cells; a wall along x in [4,5), water at z in [7,8)
function grid() {
  const w = 20,
    h = 20;
  const cells = new Uint8Array(w * h).fill(NAV_FLAGS.walkable);
  for (let z = 0; z < h; z++) for (let x = 8; x < 10; x++) if (z < 12) cells[z * w + x] = 0;
  for (let x = 0; x < w; x++)
    for (let z = 14; z < 16; z++) cells[z * w + x] = NAV_FLAGS.walkable | NAV_FLAGS.water;
  return new NavGrid("t", 0.5, 0, 0, w, h, cells);
}

const mover = (x: number, z: number, dx: number, dz: number) => ({
  x,
  z,
  facing: 0,
  ...normaliseIntent(dx, dz),
});

describe("stepMovement", () => {
  it("moves at server speed regardless of what the client wants", () => {
    const m = mover(1, 1, 1, 0);
    stepMovement(m, 0.05, 4, grid());
    expect(m.x).toBeCloseTo(1.2);
    expect(m.z).toBeCloseTo(1);
  });
  it("normalises oversized and diagonal intents to unit speed", () => {
    expect(Math.hypot(...Object.values(normaliseIntent(1, 1)))).toBeCloseTo(1);
    expect(normaliseIntent(0.0001, 0)).toEqual({ dirX: 0, dirZ: 0 });
  });
  it("cannot walk through a wall", () => {
    const g = grid();
    const m = mover(3.5, 1, 1, 0);
    for (let i = 0; i < 100; i++) stepMovement(m, 0.05, 4, g);
    expect(m.x).toBeLessThan(4);
  });
  it("cannot walk into water", () => {
    const g = grid();
    const m = mover(1, 6, 0, 1);
    for (let i = 0; i < 100; i++) stepMovement(m, 0.05, 4, g);
    expect(m.z).toBeLessThan(7);
  });
  it("slides along a wall when moving diagonally into it", () => {
    const g = grid();
    const m = mover(3.8, 1, 1, 1);
    for (let i = 0; i < 5; i++) stepMovement(m, 0.05, 4, g);
    expect(m.x).toBeLessThan(4);
    expect(m.z).toBeGreaterThan(1.5);
  });
  it("cannot leave the map", () => {
    const g = grid();
    const m = mover(0.3, 0.3, -1, -1);
    for (let i = 0; i < 50; i++) stepMovement(m, 0.05, 4, g);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.z).toBeGreaterThanOrEqual(0);
  });
});

describe("TickMetrics", () => {
  it("reports p50/p99 and flags ticks over budget", () => {
    const t = new TickMetrics(5, 100);
    for (let i = 1; i <= 100; i++) t.record(i === 100 ? 50 : 1);
    const s = t.snapshot();
    expect(s.p50).toBe(1);
    expect(s.p99).toBe(1);
    t.record(50);
    t.record(50);
    expect(t.snapshot().p99).toBe(50);
    expect(t.snapshot().overBudget).toBe(true);
  });
});
