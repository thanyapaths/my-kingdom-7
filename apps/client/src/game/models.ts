import type { Scene } from "@babylonjs/core/scene.js";
import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup.js";
import type { Node } from "@babylonjs/core/node.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";

/** One placed copy of a .glb: its own nodes, skeleton and animation groups. */
export interface ModelInstance {
  root: TransformNode;
  meshes: AbstractMesh[];
  anims: Map<string, AnimationGroup>;
  /** Weapon attach point (`attach_hand_R` under bone `handslot.r`) if the model has one. */
  handR: TransformNode | null;
  dispose(): void;
}

export interface InstanceOptions {
  /** Recolour the material whose name contains "cloth" (the cape: NPCs, bandits and followers share models). */
  clothTint?: string;
}

/**
 * Loads each .glb once into an AssetContainer and instantiates copies per entity (cloned skeletons and
 * animation groups), so 100 boars cost one download and one parse.
 */
export class ModelLibrary {
  private containers = new Map<string, Promise<AssetContainer | null>>();
  private serial = 0;

  constructor(private scene: Scene) {}

  /** `path` is relative to /assets/, e.g. "characters/knight.glb" or an item's "weapons/sword.glb". */
  load(path: string): Promise<AssetContainer | null> {
    let p = this.containers.get(path);
    if (!p) {
      p = LoadAssetContainerAsync(`assets/${path}`, this.scene).then(
        (c) => {
          // The loader may start the first animation of the template; templates never render or animate.
          for (const g of c.animationGroups) g.stop();
          return c;
        },
        (err: unknown) => {
          console.warn(`model ${path} failed to load`, err);
          return null;
        },
      );
      this.containers.set(path, p);
    }
    return p;
  }

  async instantiate(path: string, opts: InstanceOptions = {}): Promise<ModelInstance | null> {
    const container = await this.load(path);
    if (!container || this.scene.isDisposed) return null;
    const tinted = opts.clothTint !== undefined;
    // Unique node names per copy: Babylon resolves some clone links (skeleton ↔ transform nodes, animation
    // targets) by name, and identical names across copies make one copy's bones drive another's.
    const suffix = `#${++this.serial}`;
    const entries = container.instantiateModelsToScene((name) => name + suffix, tinted, {
      doNotInstantiate: true,
    });
    const base = (name: string) => (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name);
    const root = new TransformNode(`model_${path}`, this.scene);
    for (const n of entries.rootNodes) n.parent = root;
    const meshes = root.getChildMeshes(false);
    const anims = new Map<string, AnimationGroup>();
    for (const g of entries.animationGroups) {
      g.stop();
      g.enableBlending = true;
      g.blendingSpeed = 0.12;
      anims.set(base(g.name), g);
    }
    const handR =
      (root.getDescendants(false, (n: Node) => base(n.name) === "attach_hand_R")[0] as
        TransformNode | undefined) ?? null;
    const cloned = new Set<Material>();
    if (tinted) {
      // Tints are authored as sRGB hex; glTF base colours (and so albedoColor) are linear.
      const tint = Color3.FromHexString(opts.clothTint!).toLinearSpace();
      for (const m of meshes) {
        const mat = m.material;
        if (!mat) continue;
        cloned.add(mat);
        if (/cloth/i.test(base(mat.name))) (mat as PBRMaterial).albedoColor = tint;
      }
    }
    for (const m of meshes) m.isPickable = false;
    return {
      root,
      meshes,
      anims,
      handR,
      dispose() {
        entries.dispose();
        root.dispose(false, false);
        for (const mat of cloned) mat.dispose();
      },
    };
  }

  dispose() {
    for (const p of this.containers.values()) void p.then((c) => c?.dispose());
    this.containers.clear();
  }
}
