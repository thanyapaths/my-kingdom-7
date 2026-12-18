import { stepMovement, type MoverState, type NavGrid } from "@mk7/shared";

/** Predicted vs server position error above which we snap instead of easing (GAME_SPEC 12, phase 2). */
export const SNAP_DIST = 1.5;
/** How quickly a small error is eased out (1/s). */
const CORRECTION_RATE = 8;
const HISTORY_MS = 1500;

interface Sample {
  t: number;
  x: number;
  z: number;
}

/**
 * Client-side prediction for the own player's WASD movement. Runs the same `stepMovement` + navgrid as the
 * server, remembers where it predicted we were, and compares each server position with the prediction from
 * one round trip ago. Small differences are eased out; large ones (wall, water, cheating, lag spike) snap.
 *
 * Only WASD is predicted. Click-to-move and auto-attack are pathfound by the server, so in "follow" mode the
 * caller drives the position from the server snapshots instead.
 */
export class Predictor implements MoverState {
  x = 0;
  z = 0;
  facing = 0;
  dirX = 0;
  dirZ = 0;
  mode: "follow" | "predict" = "follow";
  /** Estimated round trip (send intent → see it acknowledged in a state patch), ms. */
  rttMs = 150;
  /** Snaps so far (debug / tests). */
  snaps = 0;
  private history: Sample[] = [];
  private corrX = 0;
  private corrZ = 0;
  private settleUntil = 0;
  private sentAt = new Map<number, number>();
  private lastAck = -1;
  private speedWindow: Sample | null = null;

  constructor(
    private grid: NavGrid,
    /** Movement speed (m/s); refined from observed server movement. */
    public speed: number,
    private readonly speedBounds: [number, number] = [speed * 0.5, speed * 2],
  ) {}

  /** Jump to a position (spawn, respawn, follow mode) and forget the prediction history. */
  reset(x: number, z: number, facing = this.facing) {
    this.x = x;
    this.z = z;
    this.facing = facing;
    this.history.length = 0;
    this.corrX = this.corrZ = 0;
    this.speedWindow = null;
  }

  onSent(seq: number, now: number) {
    this.sentAt.set(seq, now);
    if (this.sentAt.size > 64) {
      const oldest = this.sentAt.keys().next().value;
      if (oldest !== undefined) this.sentAt.delete(oldest);
    }
  }

  /** Advance one frame with the current (normalised) WASD direction. */
  step(dt: number, now: number, dirX: number, dirZ: number) {
    const active = dirX !== 0 || dirZ !== 0;
    if (active) {
      if (this.mode === "follow") this.history.length = 0;
      this.mode = "predict";
      this.settleUntil = now + this.rttMs + 250;
    } else if (this.mode === "predict" && now > this.settleUntil) {
      this.mode = "follow";
    }
    if (this.mode !== "predict") return;
    this.dirX = dirX;
    this.dirZ = dirZ;
    stepMovement(this, dt, this.speed, this.grid);
    if (this.corrX !== 0 || this.corrZ !== 0) {
      const k = 1 - Math.exp(-CORRECTION_RATE * dt);
      const dx = this.corrX * k;
      const dz = this.corrZ * k;
      this.x += dx;
      this.z += dz;
      this.corrX -= dx;
      this.corrZ -= dz;
      // The correction moves the whole predicted trajectory, so later comparisons stay consistent.
      for (const h of this.history) {
        h.x += dx;
        h.z += dz;
      }
    }
    this.history.push({ t: now, x: this.x, z: this.z });
    while (this.history.length > 2 && this.history[0]!.t < now - HISTORY_MS) this.history.shift();
  }

  /** Feed the authoritative position of the own entity (once per state patch). */
  onServer(now: number, x: number, z: number, ackSeq: number) {
    if (ackSeq !== this.lastAck) {
      this.lastAck = ackSeq;
      const sent = this.sentAt.get(ackSeq);
      if (sent !== undefined) {
        const sample = Math.min(1000, Math.max(20, now - sent));
        this.rttMs += (sample - this.rttMs) * 0.2;
      }
    }
    if (this.mode !== "predict") return;
    const then = this.at(now - this.rttMs);
    if (!then) return;
    const ex = x - then.x;
    const ez = z - then.z;
    if (Math.hypot(ex, ez) > SNAP_DIST) {
      this.snaps++;
      this.reset(x, z);
      return;
    }
    this.corrX = ex;
    this.corrZ = ez;
    this.trackSpeed(now, x, z);
  }

  /** Learn the real speed (AGI / gear bonuses are not sent to the client) from unobstructed straight runs. */
  private trackSpeed(now: number, x: number, z: number) {
    const w = this.speedWindow;
    if (!w) {
      this.speedWindow = { t: now, x, z };
      return;
    }
    const span = (now - w.t) / 1000;
    if (span < 0.5) return;
    this.speedWindow = { t: now, x, z };
    const a = this.at(w.t - this.rttMs);
    const b = this.at(now - this.rttMs);
    if (!a || !b) return;
    const predicted = Math.hypot(b.x - a.x, b.z - a.z) / span;
    const observed = Math.hypot(x - w.x, z - w.z) / span;
    // Only straight, unobstructed runs say anything about speed.
    if (predicted < this.speed * 0.9 || observed < this.speed * 0.6) return;
    const next = this.speed + (observed - this.speed) * 0.3;
    this.speed = Math.min(this.speedBounds[1], Math.max(this.speedBounds[0], next));
  }

  /** Predicted position at a past time, interpolated from the history. */
  private at(t: number): Sample | null {
    const h = this.history;
    if (h.length === 0) return null;
    if (t <= h[0]!.t) return h[0]!;
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1]!;
      const b = h[i]!;
      if (t >= a.t) {
        const k = b.t > a.t ? Math.min(1, (t - a.t) / (b.t - a.t)) : 1;
        return { t, x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
      }
    }
    return h[h.length - 1]!;
  }
}
