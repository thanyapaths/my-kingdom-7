import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Lerp } from "@babylonjs/core/Maths/math.scalar.functions.js";
import type { Scene } from "@babylonjs/core/scene.js";

/** GAME_SPEC 2.5: fixed ~50° tilt, 3 zoom levels, optional 90° rotation steps. */
export const CAMERA = {
  elevationDeg: 50,
  zoomLevels: [14, 22, 34] as number[],
  defaultZoom: 1,
  rotateStepDeg: 90,
  followSharpness: 10,
};

export class IsoCamera {
  readonly camera: ArcRotateCamera;
  private zoomIndex = CAMERA.defaultZoom;
  private targetAlpha: number;
  private targetRadius: number;
  private alpha: number;
  private beta: number;
  private radius: number;
  rotationEnabled = localStorage.getItem("mk7.rotateCamera") !== "false";

  constructor(scene: Scene) {
    const beta = ((90 - CAMERA.elevationDeg) * Math.PI) / 180; // ArcRotate beta is measured from straight down the Y axis
    // Right-handed scene (matches glTF): alpha = π/2 puts the camera south of the target looking north (-z),
    // so screen-right is +x and screen-up is -z.
    this.targetAlpha = Math.PI / 2;
    this.targetRadius = CAMERA.zoomLevels[this.zoomIndex] ?? 22;
    this.alpha = this.targetAlpha;
    this.beta = beta;
    this.radius = this.targetRadius;
    this.camera = new ArcRotateCamera(
      "iso",
      this.targetAlpha,
      beta,
      this.targetRadius,
      Vector3.Zero(),
      scene,
    );
    this.camera.minZ = 0.5;
    this.camera.maxZ = 400;
    this.camera.fov = 0.7;
    // No attachControl(): the player cannot free-look; we drive alpha/radius ourselves.
  }

  zoom(delta: 1 | -1) {
    this.zoomIndex = Math.min(CAMERA.zoomLevels.length - 1, Math.max(0, this.zoomIndex + delta));
    this.targetRadius = CAMERA.zoomLevels[this.zoomIndex]!;
  }

  rotate(dir: 1 | -1) {
    if (!this.rotationEnabled) return;
    this.targetAlpha += (dir * CAMERA.rotateStepDeg * Math.PI) / 180;
  }

  /** Converts a WASD vector (screen-relative) to a world x/z direction for the current camera rotation. */
  screenToWorld(right: number, up: number): { dx: number; dz: number } {
    // Camera looks from alpha toward the target; "up" on screen points away from the camera (right-handed scene).
    const a = this.targetAlpha;
    const fx = -Math.cos(a);
    const fz = -Math.sin(a);
    const rx = Math.sin(a);
    const rz = -Math.cos(a);
    return { dx: fx * up + rx * right, dz: fz * up + rz * right };
  }

  update(dtSeconds: number, follow: Vector3) {
    const k = 1 - Math.exp(-CAMERA.followSharpness * dtSeconds);
    // Assigning `camera.target` makes ArcRotateCamera re-derive alpha/beta/radius from its stale position,
    // which tilts the view a little more every frame the target moves north/south. Move the target vector in
    // place and keep our own angles authoritative.
    const target = this.camera.target;
    target.copyFrom(Vector3.Lerp(target, follow, k));
    this.alpha = Lerp(this.alpha, this.targetAlpha, k);
    this.radius = Lerp(this.radius, this.targetRadius, k);
    this.camera.alpha = this.alpha;
    this.camera.beta = this.beta;
    this.camera.radius = this.radius;
  }
}
