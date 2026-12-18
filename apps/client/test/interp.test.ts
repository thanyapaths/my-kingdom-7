import { describe, expect, it } from "vitest";
import { lerpAngle, SnapshotBuffer, TELEPORT_DIST } from "../src/game/interp.ts";

const snap = (t: number, x: number, z = 0, moving = true) => ({ t, x, z, facing: 0, moving });

describe("SnapshotBuffer", () => {
  it("treats a facing the server never sent (static NPCs) as 0 instead of NaN", () => {
    const b = new SnapshotBuffer();
    b.push({ t: 0, x: 3, z: 40, facing: undefined as unknown as number, moving: false });
    b.push({ t: 50, x: 3, z: 40, facing: undefined as unknown as number, moving: false });
    const out = { x: 0, z: 0, facing: 1 };
    expect(b.sample(25, out)).toBe(true);
    expect(out.facing).toBe(0);
  });

  it("interpolates between the two samples around the render time", () => {
    const b = new SnapshotBuffer();
    b.push(snap(0, 0));
    b.push(snap(50, 1));
    b.push(snap(100, 2));
    const out = { x: 0, z: 0, facing: 0 };
    b.sample(75, out);
    expect(out.x).toBeCloseTo(1.5);
    b.sample(-10, out);
    expect(out.x).toBe(0);
  });

  it("extrapolates briefly while moving, and holds once stopped", () => {
    const b = new SnapshotBuffer();
    b.push(snap(0, 0));
    b.push(snap(50, 1));
    const out = { x: 0, z: 0, facing: 0 };
    b.sample(75, out);
    expect(out.x).toBeCloseTo(1.5);
    b.sample(10_000, out);
    expect(out.x).toBeLessThan(4); // capped extrapolation

    const still = new SnapshotBuffer();
    still.push(snap(0, 0));
    still.push(snap(50, 1, 0, false));
    still.sample(500, out);
    expect(out.x).toBe(1);
  });

  it("does not smear the first step after standing still over the idle gap", () => {
    const b = new SnapshotBuffer();
    b.push(snap(0, 0, 0, false));
    b.push(snap(1000, 0.2));
    const out = { x: 0, z: 0, facing: 0 };
    b.sample(900, out);
    expect(out.x).toBe(0);
    b.sample(975, out);
    expect(out.x).toBeCloseTo(0.1);
  });

  it("snaps on teleports", () => {
    const b = new SnapshotBuffer();
    b.push(snap(0, 0));
    b.push(snap(50, TELEPORT_DIST + 5));
    expect(b.samples).toHaveLength(1);
  });

  it("lerps angles the short way round", () => {
    expect(lerpAngle(3, -3, 0.5)).toBeCloseTo(Math.PI, 1);
  });
});
