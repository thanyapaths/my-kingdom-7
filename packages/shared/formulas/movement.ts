import type { NavGrid } from "./navgrid.ts";

export interface MoverState {
  x: number;
  z: number;
  facing: number;
  /** Normalised direction the player asked to move in; (0,0) = standing still. */
  dirX: number;
  dirZ: number;
}

/**
 * Movement step (pure function, no Colyseus dependency — GAME_SPEC 2.6). The server runs it authoritatively;
 * the client may run the same code to predict.
 * The client only sends a direction; the server applies speed × dt and refuses to enter blocked cells.
 * If the diagonal is blocked it tries each axis alone, so players slide along walls.
 */
export function stepMovement(m: MoverState, dtSeconds: number, speed: number, grid: NavGrid): void {
  const len = Math.hypot(m.dirX, m.dirZ);
  if (len === 0) return;
  const nx = m.dirX / len;
  const nz = m.dirZ / len;
  const dist = speed * dtSeconds;
  m.facing = Math.atan2(nx, nz);

  const tx = m.x + nx * dist;
  const tz = m.z + nz * dist;
  if (grid.isSegmentWalkable(m.x, m.z, tx, tz)) {
    m.x = tx;
    m.z = tz;
  } else if (nx !== 0 && grid.isSegmentWalkable(m.x, m.z, tx, m.z)) {
    m.x = tx;
  } else if (nz !== 0 && grid.isSegmentWalkable(m.x, m.z, m.x, tz)) {
    m.z = tz;
  }
}

/** Normalise an intent to at most unit length. */
export function normaliseIntent(dx: number, dz: number): { dirX: number; dirZ: number } {
  const len = Math.hypot(dx, dz);
  if (len < 1e-3) return { dirX: 0, dirZ: 0 };
  return len > 1 ? { dirX: dx / len, dirZ: dz / len } : { dirX: dx, dirZ: dz };
}
