/** Uniform-grid spatial hash for "who is near (x, z)" queries (GAME_SPEC 2.6 AOI/spatial hash). */
export class SpatialHash<T extends { x: number; z: number }> {
  private readonly cells = new Map<number, Set<T>>();
  private readonly cellOf = new Map<T, number>();

  constructor(readonly cellSize: number) {}

  private key(x: number, z: number): number {
    // Packs two signed 16-bit cell coordinates into one number (zones are far smaller than 32k cells).
    const cx = Math.floor(x / this.cellSize) + 32768;
    const cz = Math.floor(z / this.cellSize) + 32768;
    return cx * 65536 + cz;
  }

  /** Insert or move an entity after its x/z changed. */
  update(e: T): void {
    const k = this.key(e.x, e.z);
    const prev = this.cellOf.get(e);
    if (prev === k) return;
    if (prev !== undefined) this.cells.get(prev)?.delete(e);
    let set = this.cells.get(k);
    if (!set) this.cells.set(k, (set = new Set()));
    set.add(e);
    this.cellOf.set(e, k);
  }

  remove(e: T): void {
    const prev = this.cellOf.get(e);
    if (prev === undefined) return;
    this.cells.get(prev)?.delete(e);
    this.cellOf.delete(e);
  }

  /** Every entity within `radius` of (x, z), filtered by an optional predicate. */
  query(x: number, z: number, radius: number, out: T[] = [], filter?: (e: T) => boolean): T[] {
    const r2 = radius * radius;
    const minX = Math.floor((x - radius) / this.cellSize);
    const maxX = Math.floor((x + radius) / this.cellSize);
    const minZ = Math.floor((z - radius) / this.cellSize);
    const maxZ = Math.floor((z + radius) / this.cellSize);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const set = this.cells.get((cx + 32768) * 65536 + (cz + 32768));
        if (!set) continue;
        for (const e of set) {
          const dx = e.x - x;
          const dz = e.z - z;
          if (dx * dx + dz * dz <= r2 && (!filter || filter(e))) out.push(e);
        }
      }
    }
    return out;
  }

  get size(): number {
    return this.cellOf.size;
  }
}
