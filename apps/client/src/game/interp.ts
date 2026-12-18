/** A server position sample, stamped with the local time (ms) it arrived. */
export interface Snapshot {
  t: number;
  x: number;
  z: number;
  facing: number;
  /** Server says the entity is moving; only then may we extrapolate past the newest sample. */
  moving: boolean;
}

/** How far in the past remote entities are rendered, so there are (almost) always two samples to blend. */
export const INTERP_DELAY_MS = 100;
/** Past the newest sample, keep moving along the last velocity for at most this long, then hold. */
const MAX_EXTRAPOLATE_MS = 120;
/** Server patch rate is 20 Hz. */
const PATCH_INTERVAL_MS = 50;
const STALE_GAP_MS = 150;
/** Anything older than this is dropped. */
const KEEP_MS = 1000;
/** Moves larger than this between two samples are teleports (respawn, AOI re-entry): snap, don't slide. */
export const TELEPORT_DIST = 8;

export function lerpAngle(a: number, b: number, k: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

/**
 * Snapshot interpolation for remote entities (GAME_SPEC 12, phase 2): buffer server samples and render
 * INTERP_DELAY_MS in the past, blending between the two samples around the render time.
 */
export class SnapshotBuffer {
  readonly samples: Snapshot[] = [];

  push(s: Snapshot) {
    if (!Number.isFinite(s.facing)) s = { ...s, facing: 0 }; // unset schema field (static NPCs)
    const last = this.samples[this.samples.length - 1];
    if (last && s.t <= last.t) {
      // Same frame / clock hiccup: replace instead of storing a zero-length segment.
      last.x = s.x;
      last.z = s.z;
      last.facing = s.facing;
      last.moving = s.moving;
      return;
    }
    if (last && Math.hypot(s.x - last.x, s.z - last.z) > TELEPORT_DIST) this.samples.length = 0;
    else if (last && s.t - last.t > STALE_GAP_MS) {
      // No patch for a while (nothing changed): the entity stood at `last` until one patch interval ago.
      // Without this the first step after standing still would be smeared over the whole gap.
      this.samples.push({ ...last, t: s.t - PATCH_INTERVAL_MS, moving: false });
    }
    this.samples.push({ ...s });
    const cutoff = s.t - KEEP_MS;
    while (this.samples.length > 2 && this.samples[1]!.t < cutoff) this.samples.shift();
  }

  clear() {
    this.samples.length = 0;
  }

  /** Position at local time `renderT` (already shifted into the past by the caller). */
  sample(renderT: number, out: { x: number; z: number; facing: number }): boolean {
    const s = this.samples;
    if (s.length === 0) return false;
    const first = s[0]!;
    if (s.length === 1 || renderT <= first.t) {
      out.x = first.x;
      out.z = first.z;
      out.facing = first.facing;
      return true;
    }
    for (let i = s.length - 1; i > 0; i--) {
      const a = s[i - 1]!;
      const b = s[i]!;
      if (renderT >= a.t && renderT <= b.t) {
        const k = (renderT - a.t) / (b.t - a.t);
        out.x = a.x + (b.x - a.x) * k;
        out.z = a.z + (b.z - a.z) * k;
        out.facing = lerpAngle(a.facing, b.facing, k);
        return true;
      }
    }
    // Newer than every sample: extrapolate a little along the last segment, then hold.
    const b = s[s.length - 1]!;
    const a = s[s.length - 2]!;
    const ahead = Math.min(renderT - b.t, MAX_EXTRAPOLATE_MS);
    const span = b.t - a.t;
    const k = b.moving && span > 0 && span < 250 ? ahead / span : 0;
    out.x = b.x + (b.x - a.x) * k;
    out.z = b.z + (b.z - a.z) * k;
    out.facing = b.facing;
    return true;
  }
}
