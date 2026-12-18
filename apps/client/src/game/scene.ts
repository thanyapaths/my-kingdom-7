// Deep imports keep the bundle small (the "@babylonjs/core" barrel pulls in the whole engine).
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { AssetContainer } from "@babylonjs/core/assetContainer.js";
import { MeshoptCompression } from "@babylonjs/core/Meshes/Compression/meshoptCompression.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import "@babylonjs/loaders/glTF/2.0/index.js";
import { MeshoptDecoder } from "meshoptimizer";
import { IsoCamera } from "./camera.ts";
import { ModelLibrary } from "./models.ts";
import {
  InkStyle,
  inkQualityFromEnv,
  registerInkMaterials,
  saveInkQuality,
  type InkQuality,
} from "./inkStyle.ts";

// Babylon looks for a global MeshoptDecoder after "loading" its script; we bundle the decoder instead of
// fetching it from a CDN.
(globalThis as unknown as { MeshoptDecoder: typeof MeshoptDecoder }).MeshoptDecoder = MeshoptDecoder;
MeshoptCompression.Configuration = { decoder: { url: "data:text/javascript," } };

const PAPER_SKY = Color3.FromHexString("#d9cfb8");

export class GameScene {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly cam: IsoCamera;
  readonly shadows: ShadowGenerator;
  /** Character / monster / weapon .glb files, each loaded once and instantiated per entity. */
  readonly models: ModelLibrary;
  /** Hand-drawn ink/paper look (inkStyle.ts); `?ink=0|1|2` or the HUD toggle. */
  readonly ink: InkStyle;
  private zoneMeshes: AbstractMesh[] = [];
  private zoneContainer: AssetContainer | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false }, true);
    registerInkMaterials(); // before any material exists, so every model gets the cel plugin
    this.scene = new Scene(this.engine);
    // glTF is right-handed; using the same convention keeps game x/z == glTF x/z == Babylon x/z.
    this.scene.useRightHandedSystem = true;
    this.scene.fogMode = Scene.FOGMODE_LINEAR;
    this.scene.fogColor = PAPER_SKY.clone();
    this.scene.fogStart = 45;
    this.scene.fogEnd = 90;
    this.cam = new IsoCamera(this.scene);

    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), this.scene);
    hemi.intensity = 0.65;
    hemi.groundColor = Color3.FromHexString("#5a4a3a");
    const sun = new DirectionalLight("sun", new Vector3(-0.5, -1, 0.35), this.scene);
    sun.position = new Vector3(30, 60, -20);
    sun.intensity = 1.1;
    this.shadows = new ShadowGenerator(1024, sun);
    this.shadows.usePercentageCloserFiltering = true;

    this.ink = new InkStyle(this.scene, inkQualityFromEnv());
    this.scene.clearColor = this.ink.skyColor(PAPER_SKY); // rice-paper sky

    this.models = new ModelLibrary(this.scene);
    window.addEventListener("resize", this.onResize);
  }

  /** Switch the ink look at runtime (0 off, 1 lite, 2 full) and remember it. */
  setInkQuality(q: InkQuality) {
    this.ink.setQuality(q);
    this.scene.clearColor = this.ink.skyColor(PAPER_SKY);
    saveInkQuality(q);
  }

  /** CSS pixel position of a pointer event → render-buffer pixels (the engine adapts to devicePixelRatio). */
  toRenderPixels(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const canvas = this.engine.getRenderingCanvas()!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * this.engine.getRenderWidth(),
      y: ((e.clientY - rect.top) / rect.height) * this.engine.getRenderHeight(),
    };
  }

  private onResize = () => this.engine.resize();

  /** Removes the current zone's meshes (zone change); entity models stay cached in `models`. */
  unloadZone() {
    for (const m of this.zoneMeshes) this.shadows.removeShadowCaster(m, false);
    if (this.zoneContainer) this.zoneContainer.dispose();
    else for (const m of this.zoneMeshes) m.dispose(false, true);
    this.zoneContainer = null;
    this.zoneMeshes = [];
  }

  /** Loads a zone .glb produced by the map pipeline. Falls back to a flat ground if it is missing. */
  async loadZone(url: string) {
    this.unloadZone();
    try {
      const container = await LoadAssetContainerAsync(url, this.scene);
      container.addAllToScene();
      this.zoneContainer = container;
      this.zoneMeshes = container.meshes;
      for (const m of container.meshes) {
        m.receiveShadows = true;
        if (m.getTotalVertices() > 0 && !/ground|river/i.test(m.name)) this.shadows.addShadowCaster(m, false);
      }
    } catch (err) {
      console.warn("zone glb failed to load, using a flat test ground", err);
      const ground = CreateGround("ground", { width: 60, height: 60 }, this.scene);
      const mat = new StandardMaterial("groundMat", this.scene);
      mat.diffuseColor = Color3.FromHexString("#6b8c47");
      ground.material = mat;
      ground.receiveShadows = true;
      this.zoneMeshes = [ground];
    }
  }

  run(onFrame: (dtSeconds: number) => void) {
    this.engine.runRenderLoop(() => {
      const dt = Math.min(this.engine.getDeltaTime(), 100) / 1000;
      onFrame(dt);
      this.scene.render();
    });
  }

  fps() {
    return this.engine.getFps();
  }

  dispose() {
    window.removeEventListener("resize", this.onResize);
    this.engine.stopRenderLoop();
    this.models.dispose();
    this.ink.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }
}
