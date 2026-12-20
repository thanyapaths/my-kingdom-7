/**
 * Turns the CC0 KayKit "Adventurers" character pack (Kay Lousberg, kaylousberg.com) into the game's
 * character and weapon models.
 *
 *   pnpm --filter @mk7/map-pipeline kaykit /abs/path/KayKit-Character-Pack-Adventures-1.0 [assets out dir]
 *
 * (the output defaults to apps/client/public/assets).
 *
 * Characters (characters/<name>.glb, see CHARACTERS):
 * - only the five clips the client plays, renamed idle / walk / run / attack / die;
 * - the weapons, shields and props KayKit puts in both hands are removed (the client attaches its own);
 * - the IK / foot-roll control bones are dropped from the skin (no vertex uses them; the clips are baked);
 * - an `attach_hand_R` node sits under the `handslot.r` bone with an identity transform, so weapon files are
 *   authored in KayKit's hand-slot frame (grip at the origin, blade along +Y, flat side in the XY plane);
 * - everything is scaled by SCALE (≈1.95 m to the top of the head) and faces +Z, like the old models;
 * - the cape gets its own untextured material named "cloth" with a vertex-colour shading ramp, so the
 *   client can recolour it per NPC / follower class / general (the body uses a shared texture atlas).
 * Weapons (weapons/<name>.glb): KayKit's sword and crossbow taken from the hand slots they come in, plus a
 * spear and a folding fan built here in the same chunky low-poly style.
 *
 * The KayKit packs themselves are not committed; download them from https://kaylousberg.itch.io/ or
 * https://github.com/KayKit-Game-Assets.
 */
import { inflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Document, type Accessor, type Material, type Node, type Primitive } from "@gltf-transform/core";
import { EXTMeshoptCompression } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, resample, weld } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import { createIO } from "./build.ts";

/** Uniform scale: KayKit characters are ~2.35 units to the top of the head; the game wants ≈1.95 m. */
export const SCALE = 0.83;

/** Game file name → KayKit character. */
export const CHARACTERS: Record<string, string> = {
  rogue: "Rogue",
  rogue_hooded: "Rogue_Hooded",
  knight: "Knight",
  mage: "Mage",
  barbarian: "Barbarian",
};

/**
 * Accessories left out per character: the mage's pointed witch hat (without it the mage, with its black
 * top-knot and buttoned robe, reads as a Chinese scholar for masters and merchants).
 */
export const STRIP: Record<string, string[]> = {
  Mage: ["Mage_Hat"],
};

/** Game animation name → KayKit clip. */
export const CLIPS: Record<string, string> = {
  idle: "Idle",
  walk: "Walking_A",
  run: "Running_A",
  attack: "1H_Melee_Attack_Chop",
  die: "Death_A",
};

const KEEP_BONES = new Set([
  "root",
  "hips",
  "spine",
  "chest",
  "head",
  ...["upperarm", "lowerarm", "wrist", "hand", "handslot", "upperleg", "lowerleg", "foot", "toes"].flatMap(
    (b) => [`${b}.l`, `${b}.r`],
  ),
]);

// ───────────────────────────────────────────────────────────────────────────────────────── helpers

function findNode(doc: Document, name: string): Node {
  const n = doc
    .getRoot()
    .listNodes()
    .find((x) => x.getName() === name);
  if (!n) throw new Error(`node ${name} not found`);
  return n;
}

function disposeTree(n: Node) {
  for (const c of n.listChildren()) disposeTree(c);
  n.dispose();
}

/** Scale every accessor element's first three components (positions, translations) once. */
function scaleVec3(acc: Accessor, s: number, done: Set<Accessor>) {
  if (done.has(acc)) return;
  done.add(acc);
  const a = acc.getArray()!;
  const n = acc.getElementSize();
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] as number) * (i % n < 3 ? s : 1);
  acc.setArray(out);
}

/** Uniformly scale a whole document: node translations, vertex positions, inverse binds, translation keys. */
function scaleDocument(doc: Document, s: number) {
  const root = doc.getRoot();
  const done = new Set<Accessor>();
  for (const n of root.listNodes()) {
    const t = n.getTranslation();
    n.setTranslation([t[0] * s, t[1] * s, t[2] * s]);
  }
  for (const m of root.listMeshes())
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute("POSITION");
      if (pos) scaleVec3(pos, s, done);
      for (const target of p.listTargets()) {
        const d = target.getAttribute("POSITION");
        if (d) scaleVec3(d, s, done);
      }
    }
  for (const skin of root.listSkins()) {
    const ibm = skin.getInverseBindMatrices();
    if (!ibm || done.has(ibm)) continue;
    done.add(ibm);
    const a = Float32Array.from(ibm.getArray()!);
    for (let i = 0; i < a.length; i += 16) {
      a[i + 12]! *= s;
      a[i + 13]! *= s;
      a[i + 14]! *= s;
    }
    ibm.setArray(a);
  }
  for (const anim of root.listAnimations())
    for (const ch of anim.listChannels())
      if (ch.getTargetPath() === "translation") scaleVec3(ch.getSampler()!.getOutput()!, s, done);
}

/** Drop skin joints that are not in `keep`; remap JOINTS_0 (fails if a dropped joint carries weight). */
function pruneJoints(doc: Document, keep: Set<string>) {
  const root = doc.getRoot();
  for (const skin of root.listSkins()) {
    const joints = skin.listJoints();
    const ibm = skin.getInverseBindMatrices()!;
    const oldIbm = ibm.getArray()!;
    const remap = new Map<number, number>();
    const newJoints: Node[] = [];
    joints.forEach((j, i) => {
      if (keep.has(j.getName())) {
        remap.set(i, newJoints.length);
        newJoints.push(j);
      }
    });
    const newIbm = new Float32Array(newJoints.length * 16);
    for (const [o, n] of remap) newIbm.set(oldIbm.subarray(o * 16, o * 16 + 16) as Float32Array, n * 16);
    const usedBy = root
      .listNodes()
      .filter((n) => n.getSkin() === skin)
      .flatMap((n) => n.getMesh()?.listPrimitives() ?? []);
    const doneAcc = new Set<Accessor>();
    for (const p of usedBy) {
      const ja = p.getAttribute("JOINTS_0");
      const wa = p.getAttribute("WEIGHTS_0");
      if (!ja || !wa || doneAcc.has(ja)) continue;
      doneAcc.add(ja);
      const idx = ja.getArray()!;
      const w = wa.getArray()!;
      const out = new Uint16Array(idx.length);
      for (let i = 0; i < idx.length; i++) {
        const nj = remap.get(idx[i] as number);
        if (nj === undefined && (w[i] as number) > 1e-6)
          throw new Error(`dropped joint ${joints[idx[i] as number]!.getName()} has weight`);
        out[i] = nj ?? 0;
      }
      ja.setArray(out);
    }
    for (const j of joints) skin.removeJoint(j);
    for (const j of newJoints) skin.addJoint(j);
    ibm.setArray(newIbm);
  }
}

/** Keep the clips in `clips` (renamed), and only channels that drive a kept bone. */
function keepClips(doc: Document, clips: Record<string, string>, bones: Set<string>) {
  const byKayKit = new Map(Object.entries(clips).map(([game, kk]) => [kk, game]));
  for (const anim of doc.getRoot().listAnimations()) {
    const game = byKayKit.get(anim.getName());
    if (!game) {
      for (const ch of anim.listChannels()) ch.dispose();
      for (const s of anim.listSamplers()) s.dispose();
      anim.dispose();
      continue;
    }
    anim.setName(game);
    for (const ch of anim.listChannels()) {
      const n = ch.getTargetNode();
      if (!n || !bones.has(n.getName())) {
        const s = ch.getSampler();
        ch.dispose();
        s?.dispose();
      }
    }
  }
  const found = doc
    .getRoot()
    .listAnimations()
    .map((a) => a.getName());
  for (const g of Object.keys(clips)) if (!found.includes(g)) throw new Error(`clip for ${g} missing`);
}

/**
 * Remove channels that hold a bone at its rest value in every clip (mostly scale = 1). A channel is only
 * dropped when it is constant at rest in all clips: Babylon leaves a bone where the last clip put it.
 */
function dropRestChannels(doc: Document) {
  const anims = doc.getRoot().listAnimations();
  const key = (n: Node, p: string) => `${n.getName()}|${p}`;
  const busy = new Set<string>();
  for (const a of anims)
    for (const ch of a.listChannels()) {
      const n = ch.getTargetNode()!;
      const p = ch.getTargetPath()!;
      const rest =
        p === "translation"
          ? n.getTranslation()
          : p === "rotation"
            ? n.getRotation()
            : p === "scale"
              ? n.getScale()
              : null;
      const out = ch.getSampler()!.getOutput()!.getArray()!;
      const size = ch.getSampler()!.getOutput()!.getElementSize();
      const atRest =
        rest !== null &&
        rest.length === size &&
        Array.from(out as ArrayLike<number>).every((v, i) => Math.abs(v - rest[i % size]!) < 1e-4);
      if (!atRest) busy.add(key(n, p));
    }
  for (const a of anims)
    for (const ch of a.listChannels()) {
      if (busy.has(key(ch.getTargetNode()!, ch.getTargetPath()!))) continue;
      const s = ch.getSampler();
      ch.dispose();
      s?.dispose();
    }
}

// ───────────────────────────────────────────────────────────────────────────────────────── PNG / cloth

interface Image {
  w: number;
  h: number;
  /** RGBA, 8 bit. */
  px: Uint8Array;
}

/** Minimal PNG decoder (8-bit, non-interlaced; grey/RGB/palette/RGBA): enough for KayKit's atlases. */
export function decodePng(buf: Uint8Array): Image {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 8;
  let w = 0,
    h = 0,
    depth = 0,
    type = 0,
    interlace = 0;
  let palette: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (off < buf.length) {
    const len = dv.getUint32(off);
    const kind = String.fromCharCode(...buf.subarray(off + 4, off + 8));
    const data = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") {
      w = dv.getUint32(off + 8);
      h = dv.getUint32(off + 12);
      depth = data[8]!;
      type = data[9]!;
      interlace = data[12]!;
    } else if (kind === "PLTE") palette = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  if (depth !== 8 || interlace !== 0)
    throw new Error(`unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const bpp = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!bpp) throw new Error(`unsupported PNG colour type ${type}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const data = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!;
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = (src[i]! + pred) & 255;
    }
  }
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = data.subarray(i * bpp, i * bpp + bpp);
    const rgba =
      type === 0
        ? [s[0]!, s[0]!, s[0]!, 255]
        : type === 2
          ? [s[0]!, s[1]!, s[2]!, 255]
          : type === 3
            ? [palette![s[0]! * 3]!, palette![s[0]! * 3 + 1]!, palette![s[0]! * 3 + 2]!, 255]
            : type === 4
              ? [s[0]!, s[0]!, s[0]!, s[1]!]
              : [s[0]!, s[1]!, s[2]!, s[3]!];
    px.set(rgba, i * 4);
  }
  return { w, h, px };
}

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/**
 * Give the cape its own material named "cloth" (the client recolours materials with that name): no
 * texture, base colour = the cape's average atlas colour, and the atlas swatch's light-to-dark gradient
 * kept as a grey vertex-colour ramp so a recoloured cape still has its shading.
 */
function makeClothCape(doc: Document, cape: Node) {
  const mesh = cape.getMesh();
  if (!mesh) return;
  for (const prim of mesh.listPrimitives()) {
    const src = prim.getMaterial()!;
    const tex = src.getBaseColorTexture();
    const uv = prim.getAttribute("TEXCOORD_0");
    if (!tex || !uv) continue;
    const img = decodePng(tex.getImage()!);
    const n = uv.getCount();
    const cols: number[][] = [];
    const e: number[] = [];
    for (let i = 0; i < n; i++) {
      uv.getElement(i, e);
      const x = Math.min(img.w - 1, Math.max(0, Math.floor((e[0]! % 1) * img.w)));
      const y = Math.min(img.h - 1, Math.max(0, Math.floor((e[1]! % 1) * img.h)));
      const o = (y * img.w + x) * 4;
      cols.push([toLinear(img.px[o]!), toLinear(img.px[o + 1]!), toLinear(img.px[o + 2]!)]);
    }
    const lum = cols.map(([r, g, b]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!);
    const maxLum = Math.max(...lum, 1e-4);
    const ramp = lum.map((l) => Math.max(0.35, l / maxLum));
    const mean = [0, 1, 2].map((k) => cols.reduce((s, c) => s + c[k]!, 0) / n);
    const meanRamp = ramp.reduce((s, v) => s + v, 0) / n;
    const base = mean.map((v) => Math.min(1, v / meanRamp));
    const colors = new Float32Array(n * 3);
    ramp.forEach((v, i) => colors.set([v, v, v], i * 3));
    const color = doc.createAccessor("cape_color").setType("VEC3").setArray(colors).setBuffer(uv.getBuffer());
    const cloth: Material = doc
      .createMaterial("cloth")
      .setBaseColorFactor([base[0]!, base[1]!, base[2]!, 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(src.getRoughnessFactor())
      .setDoubleSided(src.getDoubleSided());
    prim.setMaterial(cloth);
    prim.setAttribute("COLOR_0", color);
    prim.setAttribute("TEXCOORD_0", null);
  }
}

// ───────────────────────────────────────────────────────────────────────────────────────── characters

async function finish(doc: Document): Promise<Uint8Array> {
  const io = await createIO();
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
    method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
  });
  await doc.transform(
    prune({ keepAttributes: false, keepLeaves: true }),
    resample({ tolerance: 1e-4 }),
    weld(),
    dedup(),
    meshopt({ encoder: MeshoptEncoder, level: "medium" }),
  );
  return io.writeBinary(doc);
}

export async function convertCharacter(file: string, strip: string[] = []): Promise<Uint8Array> {
  const io = await createIO();
  const doc = await io.read(file);
  const root = doc.getRoot();
  for (const name of strip) disposeTree(findNode(doc, name));
  // Hand-held props.
  for (const slot of ["handslot.l", "handslot.r"])
    for (const c of findNode(doc, slot).listChildren()) disposeTree(c);
  // IK / foot-roll controls: drop from the skin and the scene.
  for (const n of root.listNodes())
    if (n.getName() === "root")
      for (const c of n.listChildren()) if (!KEEP_BONES.has(c.getName())) disposeTree(c);
  pruneJoints(doc, KEEP_BONES);
  keepClips(doc, CLIPS, KEEP_BONES);
  dropRestChannels(doc);
  const cape = root.listNodes().find((n) => /_Cape$/.test(n.getName()));
  if (cape) makeClothCape(doc, cape);
  scaleDocument(doc, SCALE);
  const attach = doc.createNode("attach_hand_R");
  findNode(doc, "handslot.r").addChild(attach);
  return finish(doc);
}

// ───────────────────────────────────────────────────────────────────────────────────────── weapons

/** A prop the character carries in a hand slot, re-rooted so the slot is the origin. */
export async function extractProp(file: string, propName: string): Promise<Uint8Array> {
  const io = await createIO();
  const doc = await io.read(file);
  const root = doc.getRoot();
  const prop = findNode(doc, propName);
  const scene = root.listScenes()[0]!;
  const parent = prop.getParentNode();
  parent?.removeChild(prop);
  for (const c of scene.listChildren()) disposeTree(c);
  for (const a of root.listAnimations()) {
    for (const ch of a.listChannels()) ch.dispose();
    for (const s of a.listSamplers()) s.dispose();
    a.dispose();
  }
  for (const s of root.listSkins()) s.dispose();
  scene.addChild(prop);
  scaleDocument(doc, SCALE);
  return finish(doc);
}

type V3 = [number, number, number];
type Quat = [number, number, number, number];

function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

const qinv = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];
const qaxis = (axis: V3, angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};

/**
 * Orientation of the right hand slot in character space on the first frame of the idle clip. KayKit's idle
 * holds a sword pointing down and forward; long or showy weapons (spear, fan) are turned by the inverse of
 * this so they stand upright at the character's side in idle and walk, and follow the hand in attacks.
 */
async function idleHandRotation(file: string): Promise<Quat> {
  const io = await createIO();
  const doc = await io.read(file);
  const idle = doc
    .getRoot()
    .listAnimations()
    .find((a) => a.getName() === CLIPS.idle)!;
  const rot = (n: Node): Quat => {
    const ch = idle.listChannels().find((c) => c.getTargetNode() === n && c.getTargetPath() === "rotation");
    if (!ch) return n.getRotation() as Quat;
    return Array.from(ch.getSampler()!.getOutput()!.getArray()!.slice(0, 4)) as Quat;
  };
  let q: Quat = [0, 0, 0, 1];
  for (let n: Node | null = findNode(doc, "handslot.r"); n; n = n.getParentNode()) q = qmul(rot(n), q);
  return q;
}

/**
 * Rotation for a weapon authored upright (+Y up, +Z forward in character space) to sit in the hand slot,
 * leaning its top forward by `forwardDeg` and out to the character's right by `outDeg`.
 */
async function uprightInHand(file: string, forwardDeg: number, outDeg = 0): Promise<Quat> {
  const hand = await idleHandRotation(file);
  const rad = Math.PI / 180;
  const lean = qmul(qaxis([0, 0, 1], outDeg * rad), qaxis([1, 0, 0], forwardDeg * rad));
  return qmul(qinv(hand), lean);
}

/** Flat-shaded low-poly mesh builder (one primitive per material). */
class Builder {
  private parts = new Map<Material, { pos: number[]; nor: number[] }>();
  constructor(private doc: Document) {}

  tri(m: Material, a: V3, b: V3, c: V3) {
    let part = this.parts.get(m);
    if (!part) this.parts.set(m, (part = { pos: [], nor: [] }));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = u[1]! * v[2]! - u[2]! * v[1]!;
    const ny = u[2]! * v[0]! - u[0]! * v[2]!;
    const nz = u[0]! * v[1]! - u[1]! * v[0]!;
    const l = Math.hypot(nx, ny, nz) || 1;
    part.pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) part.nor.push(nx / l, ny / l, nz / l);
  }

  quad(m: Material, a: V3, b: V3, c: V3, d: V3) {
    this.tri(m, a, b, c);
    this.tri(m, a, c, d);
  }

  /**
   * A loft along +Y through rings (y, rx, rz) with `segs` sides, optionally capped. `phase` rotates the ring
   * (0.5 puts a flat face forward).
   */
  loft(m: Material, rings: [number, number, number][], segs: number, phase = 0, caps = true) {
    const ring = ([y, rx, rz]: [number, number, number]) =>
      Array.from({ length: segs }, (_, i) => {
        const a = ((i + phase) / segs) * Math.PI * 2;
        return [Math.cos(a) * rx, y, Math.sin(a) * rz] as V3;
      });
    const rs = rings.map(ring);
    for (let k = 0; k + 1 < rs.length; k++)
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        this.quad(m, rs[k]![i]!, rs[k + 1]![i]!, rs[k + 1]![j]!, rs[k]![j]!);
      }
    if (caps) {
      const first = rs[0]!,
        last = rs[rs.length - 1]!;
      const c0: V3 = [0, rings[0]![0], 0];
      const c1: V3 = [0, rings[rings.length - 1]![0], 0];
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        this.tri(m, c0, first[i]!, first[j]!);
        this.tri(m, c1, last[j]!, last[i]!);
      }
    }
  }

  build(name: string): Node {
    const mesh = this.doc.createMesh(name);
    const buf = this.doc.getRoot().listBuffers()[0] ?? this.doc.createBuffer();
    for (const [m, part] of this.parts) {
      const pos = this.doc
        .createAccessor()
        .setType("VEC3")
        .setArray(new Float32Array(part.pos))
        .setBuffer(buf);
      const nor = this.doc
        .createAccessor()
        .setType("VEC3")
        .setArray(new Float32Array(part.nor))
        .setBuffer(buf);
      const prim: Primitive = this.doc
        .createPrimitive()
        .setAttribute("POSITION", pos)
        .setAttribute("NORMAL", nor);
      prim.setMaterial(m);
      mesh.addPrimitive(prim);
    }
    return this.doc.createNode(name).setMesh(mesh);
  }
}

function solid(doc: Document, name: string, hex: string, roughness = 0.8, metallic = 0): Material {
  const c = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16)));
  return doc
    .createMaterial(name)
    .setBaseColorFactor([c[0]!, c[1]!, c[2]!, 1])
    .setRoughnessFactor(roughness)
    .setMetallicFactor(metallic);
}

/** Qiang: a long wooden pole with bronze fittings, a red horse-hair tassel and a leaf-shaped steel head. */
export async function buildSpear(inHand: Quat): Promise<Uint8Array> {
  const doc = new Document();
  doc.createBuffer();
  const wood = solid(doc, "wood", "#7a4a2a");
  const bronze = solid(doc, "bronze", "#c08a3e", 0.5, 0.3);
  const steel = solid(doc, "steel", "#d4d8dc", 0.4, 0.2);
  const red = solid(doc, "lacquer_red", "#b8262a");
  const b = new Builder(doc);
  // KayKit units (scaled by SCALE below): grip at the origin, the head up along +Y.
  b.loft(
    wood,
    [
      [-1.0, 0.05, 0.05],
      [1.85, 0.045, 0.045],
    ],
    8,
    0.5,
  );
  b.loft(
    bronze,
    [
      [-1.08, 0.065, 0.065],
      [-0.94, 0.065, 0.065],
    ],
    8,
    0.5,
  );
  b.loft(
    bronze,
    [
      [1.8, 0.07, 0.07],
      [1.98, 0.055, 0.055],
    ],
    8,
    0.5,
  );
  b.loft(
    red,
    [
      [1.96, 0.06, 0.06],
      [1.9, 0.17, 0.17],
      [1.72, 0.14, 0.14],
      [1.6, 0.04, 0.04],
    ],
    10,
  );
  // Leaf blade: diamond cross-section, flat in the XY plane like KayKit's sword.
  b.loft(
    steel,
    [
      [1.98, 0.04, 0.025],
      [2.18, 0.12, 0.035],
      [2.5, 0.004, 0.004],
    ],
    4,
  );
  const node = b.build("spear").setRotation(inHand);
  doc.createScene().addChild(node);
  scaleDocument(doc, SCALE);
  return finish(doc);
}

/** Open folding fan: lacquered guards, bamboo ribs and a paper leaf with an ink band. */
export async function buildFan(inHand: Quat): Promise<Uint8Array> {
  const doc = new Document();
  doc.createBuffer();
  const red = solid(doc, "lacquer_red", "#a8262a");
  const bamboo = solid(doc, "wood", "#c9a46a");
  const paper = solid(doc, "fan_paper", "#f1e6cc", 0.9);
  const ink = solid(doc, "ink_band", "#2a2420", 0.9);
  const b = new Builder(doc);
  b.loft(
    red,
    [
      [-0.12, 0.035, 0.035],
      [0.12, 0.03, 0.03],
    ],
    6,
  );
  const ribs = 9;
  const spread = (130 * Math.PI) / 180;
  const at = (i: number) => -spread / 2 + (spread * i) / (ribs - 1);
  const dir = (a: number, r: number, z = 0): V3 => [Math.sin(a) * r, 0.08 + Math.cos(a) * r, z];
  for (let i = 0; i < ribs; i++) {
    const a = at(i);
    const m = i === 0 || i === ribs - 1 ? red : bamboo;
    const w = 0.018;
    const side: V3 = [Math.cos(a) * w, -Math.sin(a) * w, 0];
    const p0 = dir(a, 0.02, 0.012),
      p1 = dir(a, 0.72, 0.012);
    const q = (p: V3, s: number): V3 => [p[0] + side[0] * s, p[1] + side[1] * s, p[2]];
    b.quad(m, q(p0, -1), q(p0, 1), q(p1, 1), q(p1, -1));
    b.quad(m, q(p1, -1), q(p1, 1), q(p0, 1), q(p0, -1));
  }
  for (let i = 0; i + 1 < ribs; i++) {
    const a0 = at(i),
      a1 = at(i + 1);
    const fold = i % 2 ? 0.025 : -0.025;
    for (const [r0, r1, m] of [
      [0.3, 0.62, paper],
      [0.62, 0.7, ink],
    ] as [number, number, Material][]) {
      const v: V3[] = [dir(a0, r0), dir(a1, r0), dir(a1, r1, fold), dir(a0, r1, fold)];
      b.quad(m, v[0]!, v[1]!, v[2]!, v[3]!);
      b.quad(m, v[3]!, v[2]!, v[1]!, v[0]!);
    }
  }
  const node = b.build("fan").setRotation(inHand);
  doc.createScene().addChild(node);
  scaleDocument(doc, SCALE);
  return finish(doc);
}

// ───────────────────────────────────────────────────────────────────────────────────────── main

async function main() {
  const [pack, outArg = fileURLToPath(new URL("../../../apps/client/public/assets", import.meta.url))] =
    process.argv.slice(2);
  if (!pack) {
    console.error("usage: kaykit <KayKit-Character-Pack-Adventures-1.0 dir> [assets out dir]");
    process.exit(1);
  }
  const chars = join(resolve(pack), "addons/kaykit_character_pack_adventures/Characters/gltf");
  const out = resolve(outArg);
  mkdirSync(join(out, "characters"), { recursive: true });
  mkdirSync(join(out, "weapons"), { recursive: true });
  const write = (rel: string, bytes: Uint8Array) => {
    writeFileSync(join(out, rel), bytes);
    console.log(`${rel.padEnd(28)} ${(bytes.byteLength / 1024).toFixed(1)} KB`);
  };
  for (const [name, kk] of Object.entries(CHARACTERS))
    write(`characters/${name}.glb`, await convertCharacter(join(chars, `${kk}.glb`), STRIP[kk]));
  write("weapons/sword.glb", await extractProp(join(chars, "Knight.glb"), "1H_Sword"));
  write("weapons/crossbow.glb", await extractProp(join(chars, "Rogue.glb"), "1H_Crossbow"));
  const rig = join(chars, "Rogue.glb");
  write("weapons/spear.glb", await buildSpear(await uprightInHand(rig, 12)));
  // The fan leans back so its face looks up at the high isometric camera instead of showing its edge, and
  // out to the side so the body and hats do not hide it.
  write("weapons/fan.glb", await buildFan(await uprightInHand(rig, -40, 30)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
