import { describe, expect, it } from "vitest";
import { NavGrid, stepMovement } from "@mk7/shared";
import { Predictor, SNAP_DIST } from "../src/game/prediction.ts";

/** 40 × 40 m open field (0.5 m cells, origin -20) with a wall at x ≥ 5. */
function grid() {
  const w = 80;
  const cells = new Uint8Array(w * w).fill(1);
  for (let z = 0; z < w; z++) for (let x = 50; x < w; x++) cells[z * w + x] = 0;
  return new NavGrid("t", 0.5, -20, -20, w, w, cells);
}

/** Server that applies intents with a fixed one-way delay and reports positions at 20 Hz. */
function simulate(opts: { latencyMs: number; serverSpeed: number; seconds: number; dir: [number, number] }) {
  const g = grid();
  const p = new Predictor(g, 4);
  const server = { x: 0, z: 0, facing: 0, dirX: 0, dirZ: 0 };
  const inbox: Array<{ at: number; dirX: number; dirZ: number; seq: number }> = [];
  const outbox: Array<{ at: number; x: number; z: number; ack: number }> = [];
  let ack = 0;
  let seq = 0;
  let maxErr = 0;
  const dt = 1 / 60;
  for (let now = 0; now < opts.seconds * 1000; now += dt * 1000) {
    const active = now < (opts.seconds - 1) * 1000;
    const [dx, dz] = active ? opts.dir : [0, 0];
    if (dx !== p.dirX || dz !== p.dirZ || seq === 0) {
      seq++;
      p.onSent(seq, now);
      inbox.push({ at: now + opts.latencyMs, dirX: dx, dirZ: dz, seq });
    }
    p.step(dt, now, dx, dz);
    // Server ticks every 50 ms.
    if (Math.floor(now / 50) !== Math.floor((now - dt * 1000) / 50)) {
      while (inbox.length && inbox[0]!.at <= now) {
        const m = inbox.shift()!;
        server.dirX = m.dirX;
        server.dirZ = m.dirZ;
        ack = m.seq;
      }
      stepMovement(server, 0.05, opts.serverSpeed, g);
      outbox.push({ at: now + opts.latencyMs, x: server.x, z: server.z, ack });
    }
    while (outbox.length && outbox[0]!.at <= now) {
      const s = outbox.shift()!;
      p.onServer(now, s.x, s.z, s.ack);
    }
    if (now > 1000) maxErr = Math.max(maxErr, Math.hypot(p.x - server.x, p.z - server.z));
  }
  return { p, server, maxErr };
}

describe("Predictor", () => {
  it("tracks the server closely while walking, without snapping", () => {
    const { p, server } = simulate({ latencyMs: 60, serverSpeed: 4, seconds: 3, dir: [0, 1] });
    expect(p.snaps).toBe(0);
    expect(Math.hypot(p.x - server.x, p.z - server.z)).toBeLessThan(0.3);
    expect(p.rttMs).toBeGreaterThan(80);
    expect(p.rttMs).toBeLessThan(250);
  });

  it("stops at walls exactly like the server (shared stepMovement + navgrid)", () => {
    const { p, server } = simulate({ latencyMs: 40, serverSpeed: 4, seconds: 4, dir: [1, 0] });
    expect(server.x).toBeLessThan(5);
    expect(Math.abs(p.x - server.x)).toBeLessThan(0.2);
  });

  it("learns a faster server speed (AGI bonus) and converges", () => {
    const { p, server } = simulate({ latencyMs: 50, serverSpeed: 4.8, seconds: 4, dir: [0, -1] });
    expect(p.speed).toBeGreaterThan(4.4);
    expect(Math.hypot(p.x - server.x, p.z - server.z)).toBeLessThan(0.3);
  });

  it("snaps when the server disagrees by more than SNAP_DIST", () => {
    const p = new Predictor(grid(), 4);
    p.reset(0, 0);
    for (let i = 0; i < 30; i++) p.step(1 / 60, i * 16, 0, 1);
    p.onServer(500, 0, -SNAP_DIST * 3, 0);
    expect(p.snaps).toBe(1);
    expect(p.z).toBeCloseTo(-SNAP_DIST * 3);
  });
});
