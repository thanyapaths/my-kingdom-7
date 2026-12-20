import type { Scene } from "@babylonjs/core/scene.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder.js";
import { CreateDisc } from "@babylonjs/core/Meshes/Builders/discBuilder.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { CreateTorus } from "@babylonjs/core/Meshes/Builders/torusBuilder.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { gameData } from "@mk7/shared";
import { getLocale, t } from "../i18n.ts";
import { OVERLAY_GROUP } from "./inkStyle.ts";
import type { ZonePortal } from "./zones.ts";

const LABEL_W = 640;
const LABEL_H = 96;
const LABEL_PLANE_W = 4.2;
const GOLD = "#e8b84a";

/** "Qinling Foothills · Lv 10–20": where a warp gate leads, for its overhead label. */
export function portalLabel(targetZoneId: string, locale = getLocale()): string {
  const def = gameData().maps.find((m) => m.id === targetZoneId);
  const name = def?.name[locale] ?? targetZoneId;
  const lv = def?.recommendedLevel;
  return lv ? t("world.portalTo", { name, min: lv.min, max: lv.max }) : t("world.portalToPlain", { name });
}

/**
 * The portal the character is standing in, if any. `inside` is the gate the character was already in on the
 * previous check: it only counts again once the character has stepped out of it (so arriving next to a gate, or
 * a refused warp, does not resend every frame).
 */
export function portalEntered(
  portals: readonly ZonePortal[],
  pos: { x: number; z: number },
  inside: string | null,
): { entered: ZonePortal | null; inside: string | null } {
  const hit = portals.find((p) => Math.hypot(pos.x - p.x, pos.z - p.z) <= p.radius);
  if (!hit) return { entered: null, inside: null };
  return { entered: hit.id === inside ? null : hit, inside: hit.id };
}

/** Warp gates of the current zone: a glowing ring and light column on the ground with a label above. */
export class PortalMarkers {
  private root: TransformNode;
  private rings: Mesh[] = [];
  private columns: Mesh[] = [];
  private disposables: { dispose(): void }[] = [];
  private time = 0;

  constructor(
    scene: Scene,
    readonly portals: readonly ZonePortal[],
  ) {
    this.root = new TransformNode("portals", scene);
    const mat = (name: string, hex: string, alpha: number) => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = Color3.FromHexString(hex);
      m.alpha = alpha;
      m.backFaceCulling = false;
      this.disposables.push(m);
      return m;
    };
    const ringMat = mat("portalRingMat", "#ffd36b", 0.95);
    const discMat = mat("portalDiscMat", "#ffe9a8", 0.28);
    const columnMat = mat("portalColumnMat", "#fff1c4", 0.16);
    for (const p of portals) {
      const node = new TransformNode(`portal_${p.id}`, scene);
      node.parent = this.root;
      node.position.set(p.x, 0, p.z);
      const ring = CreateTorus(
        `portalRing_${p.id}`,
        { diameter: p.radius * 2, thickness: 0.14, tessellation: 56 },
        scene,
      );
      ring.position.y = 0.08;
      const inner = CreateTorus(
        `portalInner_${p.id}`,
        { diameter: p.radius * 1.3, thickness: 0.06, tessellation: 48 },
        scene,
      );
      inner.position.y = 0.09;
      const disc = CreateDisc(`portalDisc_${p.id}`, { radius: p.radius, tessellation: 48 }, scene);
      disc.rotation.x = Math.PI / 2;
      disc.position.y = 0.06;
      const column = CreateCylinder(
        `portalColumn_${p.id}`,
        {
          height: 4.5,
          diameterTop: p.radius * 1.2,
          diameterBottom: p.radius * 1.8,
          tessellation: 32,
          cap: 0,
        },
        scene,
      );
      column.position.y = 2.25;
      ring.material = ringMat;
      inner.material = ringMat;
      disc.material = discMat;
      column.material = columnMat;
      for (const m of [ring, inner, disc, column]) {
        m.parent = node;
        m.isPickable = false;
        m.renderingGroupId = OVERLAY_GROUP; // glow, not scenery: no ink outline
      }
      this.rings.push(ring, inner);
      this.columns.push(column);

      const tex = new DynamicTexture(`portalLabel_${p.id}`, { width: LABEL_W, height: LABEL_H }, scene, true);
      tex.hasAlpha = true;
      const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
      drawGateLabel(ctx, portalLabel(p.targetZoneId));
      tex.update();
      const label = CreatePlane(
        `portalLabelPlane_${p.id}`,
        { width: LABEL_PLANE_W, height: LABEL_PLANE_W * (LABEL_H / LABEL_W) },
        scene,
      );
      label.billboardMode = TransformNode.BILLBOARDMODE_ALL;
      label.parent = node;
      label.position.y = 5.2;
      label.isPickable = false;
      label.renderingGroupId = OVERLAY_GROUP;
      const lmat = new StandardMaterial(`portalLabelMat_${p.id}`, scene);
      lmat.diffuseTexture = tex;
      lmat.emissiveColor = Color3.White();
      lmat.disableLighting = true;
      lmat.useAlphaFromDiffuseTexture = true;
      lmat.backFaceCulling = false;
      label.material = lmat;
      this.disposables.push(tex, lmat);
    }
  }

  /** Slow spin and pulse; call every frame. */
  update(dt: number) {
    this.time += dt;
    this.rings.forEach((r, i) => (r.rotation.y = this.time * (i % 2 ? -0.9 : 0.6)));
    const pulse = 1 + Math.sin(this.time * 2.4) * 0.04;
    for (const c of this.columns) c.scaling.set(pulse, 1, pulse);
  }

  dispose() {
    this.root.dispose(false, false);
    for (const d of this.disposables) d.dispose();
  }
}

/** Ink pill like the name plates, with a gold border and a small gate mark. */
function drawGateLabel(ctx: CanvasRenderingContext2D, text: string) {
  ctx.clearRect(0, 0, LABEL_W, LABEL_H);
  ctx.font = "600 40px 'Sarabun', 'Noto Sans Thai', sans-serif";
  ctx.textBaseline = "middle";
  const h = 64;
  const cy = LABEL_H / 2;
  const mark = 44;
  const textW = Math.min(ctx.measureText(text).width, LABEL_W - 48 - mark);
  const w = textW + 40 + mark;
  const x0 = (LABEL_W - w) / 2;
  ctx.beginPath();
  ctx.roundRect(x0, cy - h / 2, w, h, h / 2);
  ctx.fillStyle = "rgba(24,18,13,0.8)";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = GOLD;
  ctx.stroke();
  // gate mark: two posts and a lintel
  const gx = x0 + 22;
  ctx.fillStyle = GOLD;
  ctx.fillRect(gx, cy - 16, 6, 32);
  ctx.fillRect(gx + 22, cy - 16, 6, 32);
  ctx.fillRect(gx - 5, cy - 20, 38, 6);
  ctx.fillStyle = "#f6efe0";
  ctx.textAlign = "left";
  ctx.fillText(text, x0 + 20 + mark, cy + 2, textW);
}
