import { describe, expect, it } from "vitest";
import { NavGrid } from "../formulas/navgrid.ts";
import { NAV_FLAGS, NavGridFile } from "../schemas/data.ts";

function makeGrid() {
  // 4x2 cells of 0.5m starting at (0,0). Row 0: walk walk water walk ; Row 1: walk walk walk 0
  const W = NAV_FLAGS.walkable;
  const cells = Uint8Array.from([W, W, W | NAV_FLAGS.water, W, W, W, W, 0]);
  return new NavGrid("t", 0.5, 0, 0, 4, 2, cells);
}

describe("NavGrid", () => {
  it("round-trips through RLE encoding", () => {
    const g = makeGrid();
    const file = NavGridFile.parse(g.encode());
    const back = NavGrid.decode(file);
    expect(Array.from(back.cells)).toEqual(Array.from(g.cells));
  });
  it("treats water, empty cells and out-of-bounds as not walkable", () => {
    const g = makeGrid();
    expect(g.isWalkable(0.1, 0.1)).toBe(true);
    expect(g.isWalkable(1.2, 0.1)).toBe(false); // water
    expect(g.isWalkable(1.8, 0.8)).toBe(false); // empty
    expect(g.isWalkable(-0.1, 0.1)).toBe(false);
    expect(g.isWalkable(5, 5)).toBe(false);
  });
  it("detects segments that cross blocked cells", () => {
    const g = makeGrid();
    expect(g.isSegmentWalkable(0.1, 0.1, 0.9, 0.9)).toBe(true);
    expect(g.isSegmentWalkable(0.1, 0.1, 1.9, 0.1)).toBe(false); // passes through water
  });
  it("rejects malformed RLE", () => {
    expect(() =>
      NavGrid.decode({
        version: 1,
        zoneId: "x",
        cellSize: 1,
        originX: 0,
        originZ: 0,
        width: 2,
        height: 2,
        rle: [1, 3],
      }),
    ).toThrow();
  });
});
