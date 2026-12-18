import { type mat4, vec3 } from "./math.ts";

export interface Triangle2D {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  cx: number;
  cz: number;
}

/** Calls `visit(cellX, cellZ)` for every grid cell whose centre lies inside the triangle's x/z projection. */
export function rasterizeTriangle(
  t: Triangle2D,
  grid: { originX: number; originZ: number; cellSize: number; width: number; height: number },
  visit: (cx: number, cz: number) => void,
): void {
  const { originX, originZ, cellSize, width, height } = grid;
  const minX = Math.min(t.ax, t.bx, t.cx);
  const maxX = Math.max(t.ax, t.bx, t.cx);
  const minZ = Math.min(t.az, t.bz, t.cz);
  const maxZ = Math.max(t.az, t.bz, t.cz);
  const x0 = Math.max(0, Math.floor((minX - originX) / cellSize));
  const x1 = Math.min(width - 1, Math.floor((maxX - originX) / cellSize));
  const z0 = Math.max(0, Math.floor((minZ - originZ) / cellSize));
  const z1 = Math.min(height - 1, Math.floor((maxZ - originZ) / cellSize));
  const area = (t.bx - t.ax) * (t.cz - t.az) - (t.cx - t.ax) * (t.bz - t.az);
  if (Math.abs(area) < 1e-12) return; // degenerate / vertical face
  const eps = 1e-9;
  for (let cz = z0; cz <= z1; cz++) {
    const pz = originZ + (cz + 0.5) * cellSize;
    for (let cx = x0; cx <= x1; cx++) {
      const px = originX + (cx + 0.5) * cellSize;
      const w0 = ((t.bx - px) * (t.cz - pz) - (t.cx - px) * (t.bz - pz)) / area;
      const w1 = ((t.cx - px) * (t.az - pz) - (t.ax - px) * (t.cz - pz)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= -eps && w1 >= -eps && w2 >= -eps) visit(cx, cz);
    }
  }
}

/** World-space triangles of a mesh (positions + optional indices) projected onto the x/z plane. */
export function* worldTriangles(
  positions: Float32Array | number[],
  indices: ArrayLike<number> | null,
  world: mat4,
): Generator<Triangle2D> {
  const count = indices ? indices.length : positions.length / 3;
  const p = (i: number) =>
    vec3.transform([positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!], world);
  for (let k = 0; k + 2 < count; k += 3) {
    const ia = indices ? indices[k]! : k;
    const ib = indices ? indices[k + 1]! : k + 1;
    const ic = indices ? indices[k + 2]! : k + 2;
    const a = p(ia);
    const b = p(ib);
    const c = p(ic);
    yield { ax: a[0], az: a[2], bx: b[0], bz: b[2], cx: c[0], cz: c[2] };
  }
}
