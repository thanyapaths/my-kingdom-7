// Hand-drawn "ink and paper" look for the 3D world (GAME_SPEC 2.5: low-poly, Chinese-painting colours, soft lines).
//
// Three cheap pieces, all in the engine so the .glb assets stay untouched:
//  1. Cel shading — a material plugin on every lit Standard/PBR material steps the summed diffuse light into
//     three tones (lit / mid / shade) and drops specular, then pulls the colour toward warm, slightly
//     desaturated "mineral pigment" tones. Works for skinned meshes, shadows and fog because it only swaps the
//     light accumulation inside Babylon's own shaders.
//  2. Ink contours — a GeometryBufferRenderer pass (view depth + view normals) is edge-detected in screen space:
//     silhouettes from the inverse-depth Laplacian (zero on any plane, so tilted ground never gets lines) and
//     creases from normal differences. Integer-pixel taps on an unfiltered buffer → lines don't shimmer.
//  3. Paper — the same full-screen pass multiplies in a static paper grain and a soft vignette.
//
// Lines + paper are drawn by one full-screen quad in rendering group INK_GROUP, *between* the world (group 0)
// and the overhead labels / HP bars (OVERLAY_GROUP), so names and bars stay crisp and are never inked over.

import type { Scene } from "@babylonjs/core/scene.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { GeometryBufferRenderer } from "@babylonjs/core/Rendering/geometryBufferRenderer.js";
import "@babylonjs/core/Rendering/geometryBufferRendererSceneComponent.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector2 } from "@babylonjs/core/Maths/math.vector.js";

/** 0 = off (plain renderer), 1 = lite (cel + paper, no line pass), 2 = full (cel + ink lines + paper). */
export type InkQuality = 0 | 1 | 2;

/** Rendering group of the full-screen ink/paper quad. */
export const INK_GROUP = 1;
/** Rendering group for overhead labels and HP bars: drawn after the ink so they stay readable. */
export const OVERLAY_GROUP = 2;

const STORAGE_KEY = "mk7.ink";

/** Quality from `?ink=0|1|2`, else the saved setting, else full. */
export function inkQualityFromEnv(
  search = location.search,
  storage: Pick<Storage, "getItem"> = localStorage,
) {
  return parseInkQuality(new URLSearchParams(search).get("ink") ?? storage.getItem(STORAGE_KEY));
}

export function parseInkQuality(v: string | null | undefined): InkQuality {
  if (v === "0" || v === "off" || v === "false") return 0;
  if (v === "1" || v === "lite" || v === "low") return 1;
  return 2;
}

export function saveInkQuality(q: InkQuality) {
  localStorage.setItem(STORAGE_KEY, String(q));
}

// ── paper colour shift (shared by the shader and the clear colour so the sky matches the fogged ground) ──
const PAPER_DESAT = 0.18;
const PAPER_TINT = [1.0, 0.975, 0.92] as const;
const PAPER_LIFT = [0.045, 0.035, 0.025] as const;

/** JS twin of the shader's `inkPaper()`: desaturate a little, warm up, lift the blacks toward sepia ink. */
export function paperShift(c: Color3): Color3 {
  const l = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
  const ch = (v: number, i: 0 | 1 | 2) => (l + (v - l) * (1 - PAPER_DESAT)) * PAPER_TINT[i] + PAPER_LIFT[i];
  return new Color3(ch(c.r, 0), ch(c.g, 1), ch(c.b, 2));
}

const f = (n: number) => n.toFixed(4);

/** Cel ramp on the *summed* diffuse light, applied with a telescoping sum inside Babylon's per-light loop. */
const CEL_GLSL = /* glsl */ `
#ifdef INK_CEL
vec3 inkCelTone(vec3 s) {
  float l = max(max(s.r, s.g), s.b);
  if (l < 1e-4) return s;
  // Three tones (measured with the zone lights: shaded faces ~0.35-0.5, sunlit ~0.95). The soft steps keep
  // shadow edges anti-aliased; a little of the original gradient is kept so forms still read.
  float a = smoothstep(0.36, 0.44, l);
  float b = smoothstep(0.66, 0.76, l);
  float band = mix(0.44, mix(0.6, 1.02, b), a);
  float t = mix(l, band, 0.85);
  // Shade tones lean slightly cool, like a grey ink wash laid over the colour.
  vec3 wash = mix(vec3(0.93, 0.96, 1.04), vec3(1.0), b);
  return s * (t / l) * wash;
}
// Babylon calls this once per light with the running sum; returning tone(sum + light) - tone(sum) makes the
// final sum tone(total light), whatever the light order.
vec3 computeCustomDiffuseLighting(lightingInfo info, vec3 diffuseBase, float shadow) {
  return inkCelTone(diffuseBase + info.diffuse * shadow) - inkCelTone(diffuseBase);
}
#ifdef SPECULARTERM
vec3 computeCustomSpecularLighting(lightingInfo info, vec3 specularBase, float shadow) {
  return vec3(0.0); // matte, painted surfaces
}
#endif
float inkHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float inkNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(inkHash(i), inkHash(i + vec2(1.0, 0.0)), f.x),
             mix(inkHash(i + vec2(0.0, 1.0)), inkHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 inkPaper(vec3 c) {
  // Uneven pigment, anchored to the world so it does not swim when the camera follows the player.
  float n = inkNoise(vPositionW.xz * 0.11) * 0.65 + inkNoise(vPositionW.xz * 0.47 + 7.0) * 0.35;
  c *= 0.93 + 0.12 * n;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, ${f(1 - PAPER_DESAT)});
  return c * vec3(${PAPER_TINT.map(f).join(", ")}) + vec3(${PAPER_LIFT.map(f).join(", ")});
}
#endif
`;

/**
 * Painted ground: the zone's flat grass, dirt and water planes get world-anchored pigment variation (big
 * lush/dry patches, darker clumps, short grass strokes, the odd wildflower; ruts and pebbles on dirt; ripple
 * lines on water). Applied to the albedo before lighting, so shadows and the cel ramp still work on top.
 */
const TERRAIN_GLSL = /* glsl */ `
#if defined(INK_GRASS) || defined(INK_DIRT) || defined(INK_WATER)
float terHash(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float terNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(terHash(i), terHash(i + vec2(1.0, 0.0)), f.x),
             mix(terHash(i + vec2(0.0, 1.0)), terHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float terFbm(vec2 p) {
  return terNoise(p) * 0.5 + terNoise(p * 2.03 + 3.1) * 0.3 + terNoise(p * 4.1 + 7.7) * 0.2;
}
// Short strokes: cells of a stretched, rotated grid, each with a random dash.
float terStrokes(vec2 p, float density) {
  vec2 q = mat2(0.8, -0.6, 0.6, 0.8) * p;
  vec2 cell = floor(q * vec2(5.0, 1.6));
  vec2 f = fract(q * vec2(5.0, 1.6));
  float h = terHash(cell);
  float hx = terHash(cell + 17.3);
  float dash = smoothstep(0.3, 0.12, abs(f.x - 0.25 - hx * 0.5)) * smoothstep(0.32, 0.05, abs(f.y - 0.35 - h * 0.3));
  // clumps: strokes gather where a low-frequency noise is high, leaving bare washes between
  float gather = smoothstep(0.45, 0.7, terNoise(p * 0.9 + 4.2));
  return dash * step(1.0 - density * gather, h);
}
vec3 inkTerrain(vec3 albedo) {
  vec2 p = vPositionW.xz;
  float big = terFbm(p * 0.045);
  float mid = terFbm(p * 0.31 + 11.0);
#if defined(INK_GRASS)
  vec3 lush = albedo * vec3(0.78, 0.92, 0.74);
  vec3 dry = albedo * vec3(1.22, 1.12, 0.78);
  vec3 c = mix(lush, dry, smoothstep(0.35, 0.7, big));
  c *= 0.86 + 0.22 * smoothstep(0.25, 0.75, mid);
  c *= 1.0 - 0.22 * terStrokes(p, 0.6);
  c = mix(c, c * vec3(1.15, 1.2, 1.04), 0.5 * terStrokes(p * 1.3 + 5.0, 0.4));
  // a few wildflowers, more in the dry patches
  vec2 fc = floor(p * 1.4);
  float fh = terHash(fc + 0.37);
  float fd = length(fract(p * 1.4) - 0.5);
  float flower = step(0.993 - 0.006 * big, fh) * smoothstep(0.16, 0.1, fd);
  vec3 petal = mix(vec3(0.95, 0.85, 0.35), vec3(0.92, 0.9, 0.88), step(0.5, terHash(fc + 9.1)));
  return mix(c, petal, flower);
#elif defined(INK_DIRT)
  vec3 c = albedo * (0.84 + 0.26 * big);
  c *= 0.9 + 0.16 * mid;
  c *= 1.0 - 0.1 * smoothstep(0.55, 0.8, terNoise(vec2(p.x * 0.25, p.y * 2.2))); // scuffs
  vec2 pc = floor(p * 3.0);
  float pd = length(fract(p * 3.0) - 0.5 - (vec2(terHash(pc), terHash(pc + 3.3)) - 0.5) * 0.5);
  float pebble = step(0.9, terHash(pc + 1.7)) * smoothstep(0.14, 0.08, pd);
  return mix(c, c * 1.35, pebble);
#else
  float rip = sin(p.x * 1.3 + terNoise(p * 0.4) * 5.0 + p.y * 0.35);
  vec3 c = albedo * (0.9 + 0.18 * big);
  c = mix(c, c * 1.35 + vec3(0.02, 0.03, 0.035), smoothstep(0.86, 0.97, rip) * (0.5 + 0.5 * mid));
  return c;
#endif
}
#endif
`;

function terrainKind(name: string): "INK_GRASS" | "INK_DIRT" | "INK_WATER" | null {
  if (/^(grass|meadow)/i.test(name)) return "INK_GRASS";
  if (/^(dirt|rammed_earth)/i.test(name)) return "INK_DIRT";
  if (/^water/i.test(name)) return "INK_WATER";
  return null;
}

const livePlugins = new Set<InkCelPlugin>();
let celEnabled = true;

function isLit(mat: Material) {
  const m = mat as Material & { disableLighting?: boolean; unlit?: boolean };
  return !m.disableLighting && !m.unlit;
}

/** Material plugin: swaps the light accumulation for a stepped ramp (see CEL_GLSL). */
class InkCelPlugin extends MaterialPluginBase {
  private readonly isPbr: boolean;

  constructor(material: Material) {
    super(material, "InkCel", 210, {
      INK_CEL: false,
      CUSTOMUSERLIGHTING: false,
      INK_GRASS: false,
      INK_DIRT: false,
      INK_WATER: false,
    });
    this.isPbr = material.getClassName() === "PBRMaterial";
    this._enable(true);
    livePlugins.add(this);
  }

  override getClassName() {
    return "InkCelPlugin";
  }

  override prepareDefines(defines: MaterialDefines) {
    const on = celEnabled && isLit(this._material);
    defines["INK_CEL"] = on;
    defines["CUSTOMUSERLIGHTING"] = on;
    const ground = terrainKind(this._material.name);
    for (const k of ["INK_GRASS", "INK_DIRT", "INK_WATER"]) defines[k] = k === ground;
  }

  override getCustomCode(shaderType: string) {
    if (shaderType !== "fragment") return null;
    const color = this.isPbr ? "finalColor" : "color";
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: CEL_GLSL + TERRAIN_GLSL,
      ...(this.isPbr
        ? {
            CUSTOM_FRAGMENT_UPDATE_ALPHA: `
#if defined(INK_GRASS) || defined(INK_DIRT) || defined(INK_WATER)
surfaceAlbedo = inkTerrain(surfaceAlbedo);
#endif
`,
          }
        : {
            CUSTOM_FRAGMENT_UPDATE_DIFFUSE: `
#if defined(INK_GRASS) || defined(INK_DIRT) || defined(INK_WATER)
diffuseColor = inkTerrain(diffuseColor);
#endif
`,
          }),
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `
#ifdef INK_CEL
${color}.rgb = inkPaper(${color}.rgb);
#endif
`,
    };
  }

  override dispose(force?: boolean) {
    livePlugins.delete(this);
    super.dispose(force);
  }
}

let pluginRegistered = false;
/** Attach the cel plugin to every Standard/PBR material created from now on (call before loading assets). */
export function registerInkMaterials() {
  if (pluginRegistered) return;
  pluginRegistered = true;
  RegisterMaterialPlugin("InkCel", (material) => {
    const cls = material.getClassName();
    return cls === "PBRMaterial" || cls === "StandardMaterial" ? new InkCelPlugin(material) : null;
  });
}

function setCelEnabled(on: boolean) {
  if (celEnabled === on) return;
  celEnabled = on;
  for (const p of livePlugins) p.markAllDefinesAsDirty();
}

const OVERLAY_VERTEX = /* glsl */ `
precision highp float;
attribute vec3 position;
varying vec2 vUV;
void main() {
  vUV = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const OVERLAY_FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUV;
uniform vec2 texel;        // 1 / render size
uniform float pxScale;     // render pixels per CSS pixel (line width and grain stay the same on hi-dpi)
uniform vec2 fogRange;     // lines fade like the ink-wash fog
uniform vec3 inkColor;
uniform vec3 paperColor;
#ifdef INK_LINES
uniform sampler2D depthSampler;
uniform sampler2D normalSampler;

float viewDepth(vec2 uv) {
  float d = abs(texture2D(depthSampler, uv).r);
  return d > 0.0 ? d : 1e4; // cleared texels = sky, far away
}
vec3 viewNormal(vec2 uv) {
  return texture2D(normalSampler, uv).xyz;
}
// Inverse depth is affine in screen space for any plane, so its Laplacian is ~0 on flat (even steep) surfaces
// and spikes at silhouettes. Positive when the centre is nearer than its neighbours → lines sit on the object.
float silhouette(vec2 uv, vec2 o, float invC, float dC) {
  float a = 1.0 / viewDepth(uv + o);
  float b = 1.0 / viewDepth(uv - o);
  return max(0.0, (2.0 * invC - a - b) * dC);
}
float crease(vec3 n, vec2 uv) {
  vec3 m = viewNormal(uv);
  return 1.0 - dot(n, m);
}
#endif

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  vec2 css = gl_FragCoord.xy / pxScale;
  float ink = 0.0;
#ifdef INK_LINES
  float dC = viewDepth(vUV);
  float invC = 1.0 / dC;
  vec3 nC = viewNormal(vUV);
  float r = max(1.0, floor(pxScale + 0.5));
  vec2 ox = vec2(texel.x * r, 0.0);
  vec2 oy = vec2(0.0, texel.y * r);
  float sil = max(max(silhouette(vUV, ox, invC, dC), silhouette(vUV, oy, invC, dC)),
                  max(silhouette(vUV, ox + oy, invC, dC), silhouette(vUV, ox - oy, invC, dC)) * 0.7);
  float cr = max(max(crease(nC, vUV + ox), crease(nC, vUV - ox)), max(crease(nC, vUV + oy), crease(nC, vUV - oy)));
  float near = 1.0 - smoothstep(fogRange.x * 0.6, fogRange.y, dC);
  // Silhouettes are the strong brush outline; creases are lighter inner strokes.
  float e = max(smoothstep(0.035, 0.11, sil), smoothstep(0.18, 0.42, cr) * 0.75);
  // Dry-brush break-up: the stroke picks up paper texture, so its opacity wavers a little.
  float dry = 0.78 + 0.22 * vnoise(css * 0.35);
  ink = e * dry * (0.35 + 0.65 * near);
#endif
  // Paper: fine fibres + soft blotches, static on screen like the sheet the scene is painted on.
  float fibre = vnoise(css * vec2(0.9, 0.22)) * 0.6 + vnoise(css * 1.7) * 0.4;
  float blotch = vnoise(css * 0.012);
  float grain = 1.0 - 0.055 * fibre - 0.05 * blotch;
  // Like an unframed painting, the picture fades into bare paper toward the corners.
  vec2 v = (vUV - 0.5) * vec2(1.0, 0.82);
  float margin = smoothstep(0.45, 0.78, length(v) + (blotch - 0.5) * 0.08) * 0.42;
  float keep = (1.0 - ink) * grain * (1.0 - margin);
  // Premultiplied blend: result = src.rgb + dst * (1 - src.a) = ink + scene * keep + paper showing through.
  vec3 paper = paperColor * ((1.0 - grain) * 0.6 + margin * grain) * (1.0 - ink);
  gl_FragColor = vec4(inkColor * ink + paper, 1.0 - keep);
}
`;

/**
 * Owns the ink look of one scene. `setQuality` switches between off / lite / full at runtime; lines turn off
 * on their own when the GPU can't render the geometry buffer (WebGL1 without multiple render targets).
 */
export class InkStyle {
  private quality: InkQuality = 0;
  private gbuffer: GeometryBufferRenderer | null = null;
  private quad: Mesh;
  private mat: ShaderMaterial | null = null;
  private matLines: boolean | null = null;
  private filtered: AbstractMesh[] = [];
  private beforeRender: Observer<Scene> | null = null;
  readonly linesSupported: boolean;

  private readonly texel = new Vector2();
  private readonly fogRange = new Vector2();

  constructor(
    private scene: Scene,
    quality: InkQuality,
  ) {
    registerInkMaterials();
    // Ink (group 1) and labels (group 2) keep depth from the world so labels are still hidden behind walls.
    scene.setRenderingAutoClearDepthStencil(INK_GROUP, false, false, false);
    scene.setRenderingAutoClearDepthStencil(OVERLAY_GROUP, false, false, false);
    const engine = scene.getEngine();
    this.linesSupported = !!engine.getCaps().drawBuffersExtension;

    this.quad = new Mesh("inkOverlay", scene);
    const vd = new VertexData();
    vd.positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
    vd.indices = [0, 1, 2, 0, 2, 3];
    vd.applyToMesh(this.quad);
    this.quad.renderingGroupId = INK_GROUP;
    this.quad.alwaysSelectAsActiveMesh = true;
    this.quad.isPickable = false;
    this.quad.doNotSyncBoundingInfo = true;
    this.quad.setEnabled(false);
    this.setQuality(quality);
  }

  get current(): InkQuality {
    return this.quality;
  }

  setQuality(q: InkQuality) {
    const lines = q === 2 && this.linesSupported;
    this.quality = q;
    setCelEnabled(q > 0);
    if (lines && !this.gbuffer) this.enableGBuffer();
    if (!lines && this.gbuffer) {
      this.scene.disableGeometryBufferRenderer();
      this.gbuffer = null;
    }
    if (q === 0) {
      this.quad.setEnabled(false);
      return;
    }
    if (this.matLines !== lines) {
      this.mat?.dispose();
      this.mat = this.makeMaterial(lines);
      this.matLines = lines;
      this.quad.material = this.mat;
    }
    this.quad.setEnabled(true);
    if (!this.beforeRender) this.beforeRender = this.scene.onBeforeRenderObservable.add(() => this.bind());
  }

  /** Clear colour that matches fogged geometry after the paper colour shift. */
  skyColor(base: Color3): Color4 {
    const c = this.quality > 0 ? paperShift(base) : base;
    return new Color4(c.r, c.g, c.b, 1);
  }

  private enableGBuffer() {
    const gb = this.scene.enableGeometryBufferRenderer(1);
    if (!gb || !gb.isSupported) {
      if (gb) this.scene.disableGeometryBufferRenderer();
      return;
    }
    gb.renderTransparentMeshes = false; // rings, labels, skill discs: no outlines
    // Only the world (group 0) gets inked: skip the overlay quad, labels and HP bars.
    gb.getGBuffer().getCustomRenderList = (_pass, list, length) => {
      const out = this.filtered;
      out.length = 0;
      for (let i = 0; list && i < length; i++) {
        const m = list[i]!;
        if (m.renderingGroupId === 0) out.push(m);
      }
      return out;
    };
    this.gbuffer = gb;
  }

  private makeMaterial(lines: boolean) {
    const mat = new ShaderMaterial(
      lines ? "inkOverlayMat" : "paperOverlayMat",
      this.scene,
      { vertexSource: OVERLAY_VERTEX, fragmentSource: OVERLAY_FRAGMENT },
      {
        attributes: ["position"],
        uniforms: ["texel", "pxScale", "fogRange", "inkColor", "paperColor"],
        samplers: lines ? ["depthSampler", "normalSampler"] : [],
        defines: lines ? ["#define INK_LINES"] : [],
        needAlphaBlending: true,
      },
    );
    mat.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    mat.disableDepthWrite = true;
    mat.depthFunction = Constants.ALWAYS;
    mat.backFaceCulling = false;
    mat.setColor3("inkColor", Color3.FromHexString("#231c16"));
    mat.setColor3("paperColor", Color3.FromHexString("#efe4c9"));
    return mat;
  }

  private bind() {
    const mat = this.mat;
    if (!mat || this.quality === 0) return;
    const engine = this.scene.getEngine();
    const w = engine.getRenderWidth();
    const h = engine.getRenderHeight();
    const canvas = engine.getRenderingCanvas();
    const cssW = canvas?.clientWidth || w;
    mat.setVector2("texel", this.texel.set(1 / w, 1 / h));
    mat.setFloat("pxScale", w / cssW);
    mat.setVector2("fogRange", this.fogRange.set(this.scene.fogStart, this.scene.fogEnd));
    const gb = this.gbuffer;
    if (gb && this.matLines) {
      const tex = gb.getGBuffer().textures;
      mat.setTexture("depthSampler", tex[gb.getTextureIndex(GeometryBufferRenderer.DEPTH_TEXTURE_TYPE)]!);
      mat.setTexture("normalSampler", tex[gb.getTextureIndex(GeometryBufferRenderer.NORMAL_TEXTURE_TYPE)]!);
    }
  }

  dispose() {
    if (this.beforeRender) this.scene.onBeforeRenderObservable.remove(this.beforeRender);
    this.beforeRender = null;
    if (this.gbuffer) this.scene.disableGeometryBufferRenderer();
    this.gbuffer = null;
    this.mat?.dispose();
    this.quad.dispose();
  }
}
