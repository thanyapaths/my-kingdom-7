import type { Scene } from "@babylonjs/core/scene.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreateDisc } from "@babylonjs/core/Meshes/Builders/discBuilder.js";
import { CreateTorus } from "@babylonjs/core/Meshes/Builders/torusBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { SkillDef, SkillFx } from "@mk7/shared";
import { t } from "../i18n.ts";

/** Server "fx" message entries (apps/game-server/src/rooms/WorldRoom.ts; phase 3 adds SkillFx). */
export type FxEvent =
  | { t: "hit"; src: string; dst: string; dmg: number; crit: boolean; miss: boolean; x: number; z: number }
  | { t: "death"; id: string; x: number; z: number }
  | SkillFx;

/** Colour of a skill's ground effect by what it targets (heals and buffs read as friendly). */
export function skillColor(def: Pick<SkillDef, "target" | "heal" | "damage"> | undefined): string {
  if (!def) return "#f3e6c8";
  if (def.heal) return "#5fd07a";
  switch (def.target) {
    case "enemy":
      return "#ff6a3d";
    case "self":
      return def.damage ? "#ffb347" : "#ffe08a";
    case "aoe_self":
      return "#6cc3ff";
    case "aoe_target":
      return "#b67ee0";
    case "aoe_cone":
      return "#4fd1c5";
  }
}

/** Debuffs (negative for the holder) are shown in red, buffs in blue. */
export function isDebuff(stat: string, value: number): boolean {
  if (stat === "slow" || stat === "stun" || stat === "bleed") return true;
  if (stat === "damageTaken") return value > 0;
  return value < 0;
}

interface Floater {
  el: HTMLElement;
  pos: Vector3;
  born: number;
  life: number;
}

const MAX_FLOATERS = 48;
const tmp = new Vector3();

/**
 * Damage numbers as DOM text over the canvas (crisp at any zoom, Thai-friendly fonts), positioned each frame by
 * projecting their world point. Text is set with textContent only.
 */
export class FloatingText {
  readonly layer: HTMLElement;
  private items: Floater[] = [];

  constructor(
    parent: HTMLElement,
    private scene: Scene,
    private canvas: HTMLCanvasElement,
  ) {
    this.layer = document.createElement("div");
    this.layer.className = "world-fx";
    parent.append(this.layer);
  }

  /** Settings → damage numbers: off hides hit / heal numbers (skill names and combos still show). */
  numbers = true;

  /** kind: "dmg" (we hit something), "hurt" (something hit us), "miss". */
  spawn(world: Vector3, text: string, cls: string, now: number) {
    if (!this.numbers && /\b(dmg|hurt|miss|heal)\b/.test(cls)) return;
    if (this.items.length >= MAX_FLOATERS) this.items.shift()?.el.remove();
    const el = document.createElement("span");
    el.className = `floater ${cls}`;
    el.textContent = text;
    this.layer.append(el);
    // Small horizontal jitter so consecutive hits don't stack exactly.
    const pos = world.clone();
    pos.x += (Math.random() - 0.5) * 0.5;
    this.items.push({ el, pos, born: now, life: cls.includes("crit") ? 1300 : 1000 });
  }

  update(now: number, camera: Camera) {
    if (this.items.length === 0) return;
    const engine = this.scene.getEngine();
    const rw = engine.getRenderWidth();
    const rh = engine.getRenderHeight();
    const vp = camera.viewport.toGlobal(rw, rh);
    const transform = this.scene.getTransformMatrix();
    const sx = this.canvas.clientWidth / rw;
    const sy = this.canvas.clientHeight / rh;
    this.items = this.items.filter((f) => {
      const age = (now - f.born) / f.life;
      if (age >= 1) {
        f.el.remove();
        return false;
      }
      const p = Vector3.ProjectToRef(f.pos, Matrix.IdentityReadOnly, transform, vp, tmp);
      if (p.z < 0 || p.z > 1) {
        f.el.style.display = "none";
        return true;
      }
      f.el.style.display = "";
      const rise = age * 46;
      const fade = age < 0.6 ? 1 : 1 - (age - 0.6) / 0.4;
      f.el.style.transform = `translate(${(p.x * sx).toFixed(1)}px, ${(p.y * sy - rise).toFixed(1)}px) translate(-50%, -100%)`;
      f.el.style.opacity = fade.toFixed(2);
      return true;
    });
  }

  dispose() {
    this.layer.remove();
    this.items = [];
  }
}

/** Format a hit for display. */
export function hitText(ev: { dmg: number; crit: boolean; miss: boolean }): string {
  if (ev.miss) return t("world.miss");
  return ev.crit ? t("world.crit", { dmg: ev.dmg }) : String(ev.dmg);
}

interface Burst {
  mesh: Mesh;
  born: number;
  life: number;
  grow: number;
}

/**
 * Ground markers: the current target ring, the hover ring, the click-to-move marker and death bursts.
 * All flat, unlit and cheap.
 */
export class WorldMarkers {
  private targetRing: Mesh;
  private hoverRing: Mesh;
  private bursts: Burst[] = [];
  private burstMat: StandardMaterial;
  private clickMat: StandardMaterial;
  private mats: StandardMaterial[] = [];
  private colorMats = new Map<string, StandardMaterial>();
  private placeRing: Mesh;

  constructor(private scene: Scene) {
    const mk = (name: string, hex: string, alpha: number) => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = Color3.FromHexString(hex);
      m.alpha = alpha;
      m.backFaceCulling = false;
      this.mats.push(m);
      return m;
    };
    this.targetRing = CreateTorus("targetRing", { diameter: 1.6, thickness: 0.08, tessellation: 40 }, scene);
    this.targetRing.material = mk("targetRingMat", "#e0402a", 0.9);
    this.hoverRing = CreateTorus("hoverRing", { diameter: 1.6, thickness: 0.05, tessellation: 40 }, scene);
    this.hoverRing.material = mk("hoverRingMat", "#ffe08a", 0.75);
    for (const r of [this.targetRing, this.hoverRing]) {
      r.isPickable = false;
      r.setEnabled(false);
    }
    this.burstMat = mk("burstMat", "#f3e6c8", 0.7);
    this.clickMat = mk("clickMat", "#ffe08a", 0.8);
    // Ground-targeted skill placement preview (diameter 2 → scaled to the skill radius).
    this.placeRing = CreateTorus("placeRing", { diameter: 2, thickness: 0.06, tessellation: 48 }, scene);
    this.placeRing.material = mk("placeRingMat", "#b67ee0", 0.85);
    this.placeRing.isPickable = false;
    this.placeRing.setEnabled(false);
    this.mk = mk;
  }
  private mk: (name: string, hex: string, alpha: number) => StandardMaterial;

  /** Preview ring for an area skill waiting for a ground click (null hides it). */
  setPlacement(pos: { x: number; z: number } | null, radius = 1) {
    if (!pos) return this.placeRing.setEnabled(false);
    this.placeRing.setEnabled(true);
    this.placeRing.position.set(pos.x, 0.07, pos.z);
    this.placeRing.scaling.setAll(Math.max(0.3, radius));
  }

  /**
   * A skill went off: a coloured disc that grows to `radius` (area skills) or a quick flash ring (single
   * target / self).
   */
  skill(x: number, z: number, now: number, color: string, radius: number | undefined) {
    let mat = this.colorMats.get(color);
    if (!mat) {
      mat = this.mk(`skillMat_${color}`, color, 0.9);
      this.colorMats.set(color, mat);
    }
    // A soft disc plus a crisp expanding edge so the area reads on bright ground.
    if (radius && radius > 0) {
      this.burst(x, z, now, mat, 700, radius * 0.3, 2.3);
      this.burst(x, z, now, mat, 700, radius * 0.3, 2.3, true);
    } else {
      this.burst(x, z, now, mat, 500, 0.5, 2.2);
      this.burst(x, z, now, mat, 500, 0.4, 2.2, true);
    }
  }

  setTarget(pos: Vector3 | null, radius = 0.8) {
    this.place(this.targetRing, pos, radius);
  }

  setHover(pos: Vector3 | null, radius = 0.8) {
    this.place(this.hoverRing, pos, radius);
  }

  private place(ring: Mesh, pos: Vector3 | null, radius: number) {
    if (!pos) return ring.setEnabled(false);
    ring.setEnabled(true);
    ring.position.set(pos.x, 0.05, pos.z);
    ring.scaling.setAll(Math.max(0.6, radius / 0.8));
  }

  /** Where the player clicked to walk. */
  click(x: number, z: number, now: number) {
    this.burst(x, z, now, this.clickMat, 450, 0.35, 1.6);
  }

  /** Something died here. */
  death(x: number, z: number, now: number) {
    this.burst(x, z, now, this.burstMat, 900, 0.6, 4);
  }

  private burst(
    x: number,
    z: number,
    now: number,
    mat: StandardMaterial,
    life: number,
    r: number,
    grow: number,
    ring = false,
  ) {
    const mesh = ring
      ? CreateTorus(
          "burstRing",
          { diameter: 2 * r, thickness: 0.1 / (1 + grow), tessellation: 40 },
          this.scene,
        )
      : CreateDisc("burst", { radius: r, tessellation: 24 }, this.scene);
    if (!ring) mesh.rotation.x = Math.PI / 2;
    mesh.position.set(x, 0.06, z);
    mesh.isPickable = false;
    // Each burst fades on its own, so it gets its own material clone.
    const m = mat.clone(`${mat.name}_i`);
    mesh.material = m;
    this.bursts.push({ mesh, born: now, life, grow });
  }

  update(now: number, dt: number) {
    const spin = dt * 1.5;
    this.targetRing.rotation.y += spin;
    this.bursts = this.bursts.filter((b) => {
      const age = (now - b.born) / b.life;
      if (age >= 1) {
        b.mesh.material?.dispose();
        b.mesh.dispose();
        return false;
      }
      b.mesh.scaling.setAll(1 + age * b.grow);
      (b.mesh.material as StandardMaterial).alpha = 0.8 * (1 - age);
      return true;
    });
  }

  dispose() {
    for (const b of this.bursts) {
      b.mesh.material?.dispose();
      b.mesh.dispose();
    }
    this.bursts = [];
    this.targetRing.dispose();
    this.hoverRing.dispose();
    this.placeRing.dispose();
    for (const m of this.mats) m.dispose();
  }
}
