import { NAV_FLAGS, type NavFlagName, type NavGridFile } from "../schemas/data.ts";

/** Decoded navgrid: one byte of flags per cell. Shared by the map pipeline (writer) and game-server (reader). */
export class NavGrid {
  constructor(
    readonly zoneId: string,
    readonly cellSize: number,
    readonly originX: number,
    readonly originZ: number,
    readonly width: number,
    readonly height: number,
    readonly cells: Uint8Array,
  ) {
    if (cells.length !== width * height) throw new Error("navgrid cell count mismatch");
  }

  static decode(file: NavGridFile): NavGrid {
    const cells = new Uint8Array(file.width * file.height);
    let i = 0;
    for (let k = 0; k < file.rle.length; k += 2) {
      const value = file.rle[k]!;
      const count = file.rle[k + 1]!;
      if (i + count > cells.length) throw new Error("navgrid RLE overflows grid");
      cells.fill(value, i, i + count);
      i += count;
    }
    if (i !== cells.length) throw new Error("navgrid RLE does not cover grid");
    return new NavGrid(
      file.zoneId,
      file.cellSize,
      file.originX,
      file.originZ,
      file.width,
      file.height,
      cells,
    );
  }

  encode(): NavGridFile {
    const rle: number[] = [];
    let prev = this.cells[0]!;
    let count = 0;
    for (const v of this.cells) {
      if (v === prev) count++;
      else {
        rle.push(prev, count);
        prev = v;
        count = 1;
      }
    }
    rle.push(prev, count);
    return {
      version: 1,
      zoneId: this.zoneId,
      cellSize: this.cellSize,
      originX: this.originX,
      originZ: this.originZ,
      width: this.width,
      height: this.height,
      rle,
    };
  }

  cellIndex(x: number, z: number): number {
    const cx = Math.floor((x - this.originX) / this.cellSize);
    const cz = Math.floor((z - this.originZ) / this.cellSize);
    if (cx < 0 || cz < 0 || cx >= this.width || cz >= this.height) return -1;
    return cz * this.width + cx;
  }

  flagsAt(x: number, z: number): number {
    const i = this.cellIndex(x, z);
    return i < 0 ? 0 : this.cells[i]!;
  }

  has(x: number, z: number, flag: NavFlagName): boolean {
    return (this.flagsAt(x, z) & NAV_FLAGS[flag]) !== 0;
  }

  /** Walkable means the walkable bit is set and the cell is not water. Outside the grid is never walkable. */
  isWalkable(x: number, z: number): boolean {
    const f = this.flagsAt(x, z);
    return (f & NAV_FLAGS.walkable) !== 0 && (f & NAV_FLAGS.water) === 0;
  }

  /** True when the straight segment between two points only crosses walkable cells (sampled at half-cell steps). */
  isSegmentWalkable(x0: number, z0: number, x1: number, z1: number): boolean {
    const dist = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(dist / (this.cellSize / 2)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (!this.isWalkable(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)) return false;
    }
    return true;
  }
}
