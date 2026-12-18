// Deep imports keep the bundle small (the "@babylonjs/core" barrel pulls in the whole engine).
import { Engine } from "@babylonjs/core/Engines/engine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { MeshoptCompression } from "@babylonjs/core/Meshes/Compression/meshoptCompression.js";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import "@babylonjs/loaders/glTF/2.0/index.js";
import { MeshoptDecoder } from "meshoptimizer";
import { IsoCamera } from "./camera.ts";

// Babylon looks for a global MeshoptDecoder after "loading" its script; we bundle the decoder instead of
// fetching it from a CDN.
(globalThis as unknown as { MeshoptDecoder: typeof MeshoptDecoder }).MeshoptDecoder = MeshoptDecoder;
MeshoptCompression.Configuration = { decoder: { url: "data:text/javascript," } };

const PALETTE = [
  Color3.FromHexString("#b23a2e"), // cinnabar
  Color3.FromHexString("#2e5c8a"), // indigo
  Color3.FromHexString("#c9a227"), // imperial yellow
  Color3.FromHexString("#3f7a4a"), // jade
  Color3.FromHexString("#6b4a8a"), // purple
];

/** Placeholder avatar: a box body + small head + name label. Real rigged models arrive in phase 2. */
export class Avatar {
  readonly root: Mesh;
  private label: Mesh;
  readonly target = new Vector3();
  facing = 0;

  constructor(scene: Scene, name: string, colorIndex: number, isSelf: boolean, shadows: ShadowGenerator) {
    const color = PALETTE[colorIndex % PALETTE.length]!;
    this.root = CreateBox(`avatar_${name}`, { width: 0.7, depth: 0.45, height: 1.3 }, scene);
    this.root.position.y = 0.65;
    const mat = new StandardMaterial(`avatar_mat_${name}`, scene);
    mat.diffuseColor = color;
    mat.specularColor = Color3.Black();
    this.root.material = mat;
    const head = CreateBox(`head_${name}`, { size: 0.42 }, scene);
    head.parent = this.root;
    head.position.y = 0.9;
    head.material = mat;
    const nose = CreateBox(`nose_${name}`, { width: 0.15, height: 0.15, depth: 0.2 }, scene);
    nose.parent = head;
    nose.position.z = 0.25;
    shadows.addShadowCaster(this.root, true);

    // Name label (text via canvas, never HTML).
    const tex = new DynamicTexture(`label_${name}`, { width: 512, height: 96 }, scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 512, 96);
    ctx.font = "bold 52px 'Sarabun', 'Noto Sans Thai', sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 8;
    ctx.strokeStyle = "rgba(20,14,10,0.85)";
    ctx.strokeText(name, 256, 64);
    ctx.fillStyle = isSelf ? "#ffe08a" : "#ffffff";
    ctx.fillText(name, 256, 64);
    tex.update();
    this.label = CreatePlane(`labelPlane_${name}`, { width: 2.4, height: 0.45 }, scene);
    this.label.billboardMode = 7;
    this.label.parent = this.root;
    this.label.position.y = 1.6;
    const lmat = new StandardMaterial(`labelMat_${name}`, scene);
    lmat.diffuseTexture = tex;
    lmat.emissiveColor = Color3.White();
    lmat.disableLighting = true;
    lmat.useAlphaFromDiffuseTexture = true;
    this.label.material = lmat;
    this.label.isPickable = false;
  }

  /** Smoothly approach the last server position (interpolation; prediction comes in phase 2). */
  update(dtSeconds: number) {
    const k = 1 - Math.exp(-15 * dtSeconds);
    this.root.position.x += (this.target.x - this.root.position.x) * k;
    this.root.position.z += (this.target.z - this.root.position.z) * k;
    this.root.rotation.y = this.facing;
  }

  dispose() {
    this.root.dispose(false, true);
  }
}

export class GameScene {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly cam: IsoCamera;
  readonly shadows: ShadowGenerator;
  private zoneMeshes: AbstractMesh[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false }, true);
    this.scene = new Scene(this.engine);
    // glTF is right-handed; using the same convention keeps game x/z == glTF x/z == Babylon x/z.
    this.scene.useRightHandedSystem = true;
    this.scene.clearColor = Color4.FromHexString("#d9cfb8ff"); // rice-paper sky
    this.scene.fogMode = Scene.FOGMODE_LINEAR;
    this.scene.fogColor = Color3.FromHexString("#d9cfb8");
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

    window.addEventListener("resize", this.onResize);
  }

  private onResize = () => this.engine.resize();

  /** Loads a zone .glb produced by the map pipeline. Falls back to a flat ground if it is missing. */
  async loadZone(url: string) {
    try {
      const container = await LoadAssetContainerAsync(url, this.scene);
      container.addAllToScene();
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
    this.scene.dispose();
    this.engine.dispose();
  }
}
