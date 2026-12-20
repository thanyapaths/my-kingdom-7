import { describe, expect, it } from "vitest";
import { NAV_FLAGS } from "@mk7/shared";
import { cellColor, Minimap, toMinimap } from "../src/game/minimap.ts";

describe("minimap", () => {
  it("turns the map so the camera's forward direction points up", () => {
    // alpha = π/2: camera south of the player looking north (-z), so -z is up and +x is right.
    const a = Math.PI / 2;
    const up = toMinimap(0, -10, a);
    expect(up.x).toBeCloseTo(0);
    expect(up.y).toBeCloseTo(-10);
    const right = toMinimap(10, 0, a);
    expect(right.x).toBeCloseTo(10);
    expect(right.y).toBeCloseTo(0);
    // Rotated a quarter turn: alpha = π (camera at -x) looks toward +x.
    const fwd = toMinimap(10, 0, Math.PI);
    expect(fwd.x).toBeCloseTo(0);
    expect(fwd.y).toBeCloseTo(-10);
  });

  it("colours cells by their navgrid flags", () => {
    expect(cellColor(0)).not.toBe(cellColor(NAV_FLAGS.walkable));
    expect(cellColor(NAV_FLAGS.walkable | NAV_FLAGS.water)).toBe(cellColor(NAV_FLAGS.water));
    expect(cellColor(NAV_FLAGS.walkable | NAV_FLAGS.safe_zone)).not.toBe(cellColor(NAV_FLAGS.walkable));
  });

  it("opens the full map from the minimap and closes it again", () => {
    // jsdom has no 2D canvas: drawing is skipped, the open/close state still works.
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    const m = new Minimap();
    expect(m.fullOpen).toBe(false);
    m.el.querySelector("canvas")!.dispatchEvent(new MouseEvent("click"));
    expect(m.fullOpen).toBe(true);
    expect(m.closeFull()).toBe(true);
    expect(m.closeFull()).toBe(false);
    m.toggleFull();
    (m.full.querySelector(".gui-close") as HTMLButtonElement).click();
    expect(m.fullOpen).toBe(false);
  });
});
