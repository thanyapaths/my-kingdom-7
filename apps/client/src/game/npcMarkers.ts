import type { Scene } from "@babylonjs/core/scene.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { gameData } from "@mk7/shared";
import { t } from "../i18n.ts";
import type { NpcMarker } from "../ui/game/questNav.ts";
import { uiGlyph } from "../ui/game/uiIcons.ts";
import type { EntityView } from "./entities.ts";

/** Role icon shown over NPCs that have no quest business with you (shop, smith, teacher …). */
const ROLE_ICON: Record<string, string> = {
  shop: "shop",
  blacksmith: "anvil",
  instructor: "teacher",
  school_master: "graduate-cap",
};

const QUEST_GLYPH: Record<NpcMarker, string> = { available: "!", turnIn: "?", talk: "?" };

const tmp = new Vector3();
const head = new Vector3();

/**
 * Seals over NPC heads, drawn in the HUD (crisp text at any zoom): a gold "!" for a new quest, a gold "?" for a
 * quest to hand in or someone to talk to, otherwise a small role icon (shop, anvil …) with its name.
 */
export class NpcMarkers {
  private readonly layer: HTMLElement;
  private readonly els = new Map<string, HTMLElement>();

  constructor(
    parent: HTMLElement,
    private readonly scene: Scene,
    private readonly canvas: HTMLCanvasElement,
  ) {
    this.layer = document.createElement("div");
    this.layer.className = "npc-markers";
    // First child: HUD panels (player box, minimap) stay on top of the seals.
    parent.prepend(this.layer);
  }

  update(camera: Camera, npcs: EntityView[], markers: ReadonlyMap<string, NpcMarker>) {
    const seen = new Set<string>();
    const engine = this.scene.getEngine();
    const rw = engine.getRenderWidth();
    const rh = engine.getRenderHeight();
    const vp = camera.viewport.toGlobal(rw, rh);
    const transform = this.scene.getTransformMatrix();
    const sx = this.canvas.clientWidth / rw;
    const sy = this.canvas.clientHeight / rh;
    for (const v of npcs) {
      const defId = v.state.defId;
      const quest = markers.get(defId);
      const role = gameData().npcs.find((n) => n.id === defId)?.role;
      const glyph = quest ? QUEST_GLYPH[quest] : undefined;
      const icon = !quest && role ? ROLE_ICON[role] : undefined;
      if (!glyph && !icon) continue;
      seen.add(v.id);
      let el = this.els.get(v.id);
      if (!el) {
        el = document.createElement("span");
        this.layer.append(el);
        this.els.set(v.id, el);
      }
      const cls = quest ? `npc-mark quest ${quest}` : "npc-mark role";
      if (el.className !== cls) el.className = cls;
      if (glyph) {
        if (el.textContent !== glyph) el.textContent = glyph;
      } else if (el.firstElementChild?.getAttribute("data-icon") !== icon) el.replaceChildren(uiGlyph(icon!));
      const title = quest ? t(`npcMark.${quest}`) : t(`npcRole.${role}`);
      if (el.title !== title) el.title = title;
      v.headPoint(head);
      head.y += quest ? 1.25 : 1.05;
      const p = Vector3.ProjectToRef(head, Matrix.IdentityReadOnly, transform, vp, tmp);
      if (p.z < 0 || p.z > 1) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "";
      el.style.transform = `translate(${(p.x * sx).toFixed(1)}px, ${(p.y * sy).toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (const [id, el] of this.els)
      if (!seen.has(id)) {
        el.remove();
        this.els.delete(id);
      }
  }

  dispose() {
    this.layer.remove();
    this.els.clear();
  }
}
