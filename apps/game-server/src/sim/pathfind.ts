import type { NavGrid } from "@mk7/shared";

export interface Waypoint {
  x: number;
  z: number;
}

/** Binary min-heap of cell indices keyed by f-score (kept outside the hot loop to avoid allocations). */
class Heap {
  private idx: Int32Array;
  private f: Float32Array;
  size = 0;
  constructor(capacity: number) {
    this.idx = new Int32Array(capacity);
    this.f = new Float32Array(capacity);
  }
  push(i: number, f: number) {
    if (this.size >= this.idx.length) {
      const ni = new Int32Array(this.idx.length * 2);
      ni.set(this.idx);
      const nf = new Float32Array(this.f.length * 2);
      nf.set(this.f);
      this.idx = ni;
      this.f = nf;
    }
    let n = this.size++;
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (this.f[p]! <= f) break;
      this.idx[n] = this.idx[p]!;
      this.f[n] = this.f[p]!;
      n = p;
    }
    this.idx[n] = i;
    this.f[n] = f;
  }
  pop(): number {
    const top = this.idx[0]!;
    const lastI = this.idx[--this.size]!;
    const lastF = this.f[this.size]!;
    let n = 0;
    for (;;) {
      let c = 2 * n + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.f[c + 1]! < this.f[c]!) c++;
      if (this.f[c]! >= lastF) break;
      this.idx[n] = this.idx[c]!;
      this.f[n] = this.f[c]!;
      n = c;
    }
    this.idx[n] = lastI;
    this.f[n] = lastF;
    return top;
  }
}

const SQRT2 = Math.SQRT2;
const DX = new Int8Array([1, -1, 0, 0, 1, 1, -1, -1]);
const DZ = new Int8Array([0, 0, 1, -1, 1, -1, 1, -1]);
const COST = new Float32Array([1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2]);

/**
 * A* on the navgrid (8-way, no corner cutting) with a hard expansion budget so one long request can never
 * blow a tick's time budget (GAME_SPEC 2.6). Scratch buffers are reused per grid.
 */
export class Pathfinder {
  private readonly g: Float32Array;
  private readonly parent: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  private gen = 0;
  /** Node expansions used by the last `find` call (for the per-tick budget). */
  lastExpansions = 0;
  private readonly heap = new Heap(4096);
  private walk: Uint8Array;

  constructor(readonly grid: NavGrid) {
    const n = grid.width * grid.height;
    this.g = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.walk = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const cx = i % grid.width;
      const cz = (i - cx) / grid.width;
      this.walk[i] = grid.isWalkable(this.cellCenterX(cx), this.cellCenterZ(cz)) ? 1 : 0;
    }
  }

  private cellCenterX(cx: number) {
    return this.grid.originX + (cx + 0.5) * this.grid.cellSize;
  }
  private cellCenterZ(cz: number) {
    return this.grid.originZ + (cz + 0.5) * this.grid.cellSize;
  }

  /**
   * Path from (sx, sz) to (tx, tz). If the target cell is blocked, aims for the nearest reachable cell found
   * within the budget. Returns waypoints after string-pulling (excluding the start), or null if nothing useful.
   */
  find(sx: number, sz: number, tx: number, tz: number, maxExpansions: number): Waypoint[] | null {
    const grid = this.grid;
    const start = grid.cellIndex(sx, sz);
    const goal = grid.cellIndex(tx, tz);
    this.lastExpansions = 0;
    if (start < 0 || goal < 0) return null;
    if (grid.isSegmentWalkable(sx, sz, tx, tz)) return [{ x: tx, z: tz }];

    const W = grid.width;
    const gx = goal % W;
    const gz = (goal - gx) / W;
    const h = (i: number) => {
      const cx = i % W;
      const cz = (i - cx) / W;
      const dx = Math.abs(cx - gx);
      const dz = Math.abs(cz - gz);
      return dx + dz + (SQRT2 - 2) * Math.min(dx, dz);
    };

    this.gen = (this.gen + 1) >>> 0 || 1;
    const gen = this.gen;
    const heap = this.heap;
    heap.size = 0;
    this.stamp[start] = gen;
    this.g[start] = 0;
    this.parent[start] = -1;
    heap.push(start, h(start));
    let best = start;
    let bestH = h(start);
    let expansions = 0;
    let reached = false;

    while (heap.size > 0 && expansions < maxExpansions) {
      const cur = heap.pop();
      if (this.closed[cur] === gen) continue;
      this.closed[cur] = gen;
      expansions++;
      if (cur === goal) {
        reached = true;
        best = cur;
        break;
      }
      const cx = cur % W;
      const cz = (cur - cx) / W;
      const hx = Math.abs(cx - gx);
      const hz = Math.abs(cz - gz);
      const hc = hx + hz + (SQRT2 - 2) * Math.min(hx, hz);
      if (hc < bestH) {
        bestH = hc;
        best = cur;
      }
      const gCur = this.g[cur]!;
      for (let d = 0; d < 8; d++) {
        const dx = DX[d]!;
        const dz = DZ[d]!;
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= W || nz >= grid.height) continue;
        const ni = nz * W + nx;
        if (!this.walk[ni] || this.closed[ni] === gen) continue;
        // No diagonal corner cutting.
        if (dx !== 0 && dz !== 0 && (!this.walk[cz * W + nx] || !this.walk[nz * W + cx])) continue;
        const ng = gCur + COST[d]!;
        if (this.stamp[ni] === gen && ng >= this.g[ni]!) continue;
        this.stamp[ni] = gen;
        this.g[ni] = ng;
        this.parent[ni] = cur;
        heap.push(ni, ng + h(ni));
      }
    }
    this.lastExpansions = expansions;
    if (best === start) return null;

    const cells: Waypoint[] = [];
    for (let c = best; c !== -1 && c !== start; c = this.parent[c]!) {
      const cx = c % W;
      cells.push({ x: this.cellCenterX(cx), z: this.cellCenterZ((c - cx) / W) });
    }
    cells.reverse();
    if (reached && grid.isWalkable(tx, tz)) cells[cells.length - 1] = { x: tx, z: tz };
    return this.smooth(sx, sz, cells);
  }

  /** String-pull (greedy, linear): keep a waypoint only where the straight line from the last kept one breaks. */
  private smooth(sx: number, sz: number, pts: Waypoint[]): Waypoint[] {
    const out: Waypoint[] = [];
    let ax = sx;
    let az = sz;
    for (let i = 1; i < pts.length; i++) {
      const next = pts[i]!;
      if (!this.grid.isSegmentWalkable(ax, az, next.x, next.z)) {
        const keep = pts[i - 1]!;
        out.push(keep);
        ax = keep.x;
        az = keep.z;
      }
    }
    out.push(pts[pts.length - 1]!);
    return out;
  }
}
