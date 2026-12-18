import { describe, expect, it } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { IsoCamera, CAMERA } from "../src/game/camera.ts";

function cam() {
  const scene = new Scene(new NullEngine());
  scene.useRightHandedSystem = true;
  return new IsoCamera(scene);
}

describe("IsoCamera", () => {
  it("is tilted ~50° from the ground", () => {
    const c = cam();
    expect(90 - (c.camera.beta * 180) / Math.PI).toBeCloseTo(CAMERA.elevationDeg);
  });
  it("maps W to north (-z) and D to east (+x) by default", () => {
    const c = cam();
    const up = c.screenToWorld(0, 1);
    expect(up.dx).toBeCloseTo(0);
    expect(up.dz).toBeCloseTo(-1);
    const right = c.screenToWorld(1, 0);
    expect(right.dx).toBeCloseTo(1);
    expect(right.dz).toBeCloseTo(0);
  });
  it("rotates in 90° steps only when enabled, and clamps zoom to 3 levels", () => {
    const c = cam();
    c.rotationEnabled = true;
    c.rotate(1);
    const up = c.screenToWorld(0, 1);
    expect(Math.abs(up.dx)).toBeCloseTo(1);
    c.rotationEnabled = false;
    c.rotate(1);
    expect(c.screenToWorld(0, 1)).toEqual(up);
    for (let i = 0; i < 10; i++) c.zoom(1);
    c.update(10, c.camera.target);
    expect(c.camera.radius).toBeCloseTo(CAMERA.zoomLevels.at(-1)!);
  });
  it("keeps the ~50° tilt while following a target that moves north/south", () => {
    const c = cam();
    const target = new Vector3(0, 0, 0);
    for (let i = 0; i < 300; i++) {
      target.z += 0.07;
      c.update(1 / 60, target);
      c.camera.getViewMatrix(true);
    }
    expect(90 - (c.camera.beta * 180) / Math.PI).toBeCloseTo(CAMERA.elevationDeg);
    expect(c.camera.target.z).toBeGreaterThan(19);
  });
});
