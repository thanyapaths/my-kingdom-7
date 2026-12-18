import type { Document } from "@gltf-transform/core";
import { NodeIO, type Node } from "@gltf-transform/core";
import { EXTMeshoptCompression, ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { cloneDocument, dedup, meshopt, prune, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import {
  NAV_FLAGS,
  NavGrid,
  NavGridFile,
  ZoneMetaFile,
  type NavGridFile as NavGridJson,
  type ZoneMetaFile as ZoneMeta,
} from "@mk7/shared";
import { AREAS_THAT_ARE_WALKABLE, CELL_SIZE, type NodeExtras } from "./conventions.ts";
import { rasterizeTriangle, worldTriangles } from "./rasterize.ts";

export interface BuildResult {
  clientGlb: Uint8Array;
  navgrid: NavGridJson;
  meta: ZoneMeta;
  stats: { cells: number; walkable: number; water: number; blocked: number };
}

const extrasOf = (n: Node) => (n.getExtras() ?? {}) as NodeExtras;

export async function createIO(): Promise<NodeIO> {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });
}

function allNodes(doc: Document): Node[] {
  return doc.getRoot().listNodes();
}

function meshTriangles(node: Node) {
  const mesh = node.getMesh();
  if (!mesh) return [];
  const world = node.getWorldMatrix();
  const tris = [];
  for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== 4) continue; // TRIANGLES only
    const pos = prim.getAttribute("POSITION");
    if (!pos) continue;
    const idx = prim.getIndices();
    tris.push(
      ...worldTriangles(pos.getArray() as Float32Array, idx ? (idx.getArray() as Uint32Array) : null, world),
    );
  }
  return tris;
}

/**
 * Source scene (.glb exported from Blender with extras) → client .glb + server navgrid + zone meta.
 * Client and server data come from the same file, so they always agree (GAME_SPEC 2.5 map pipeline).
 */
export async function buildZone(zoneId: string, source: Document, io: NodeIO): Promise<BuildResult> {
  const nodes = allNodes(source);

  // Bounds = x/z extent of walkable geometry, snapped outward to whole cells.
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  const walkTris = nodes.filter((n) => extrasOf(n).mk7_nav === "walkable").flatMap(meshTriangles);
  if (walkTris.length === 0) throw new Error(`zone ${zoneId}: no mesh marked mk7_nav=walkable`);
  for (const t of walkTris) {
    minX = Math.min(minX, t.ax, t.bx, t.cx);
    maxX = Math.max(maxX, t.ax, t.bx, t.cx);
    minZ = Math.min(minZ, t.az, t.bz, t.cz);
    maxZ = Math.max(maxZ, t.az, t.bz, t.cz);
  }
  const originX = Math.floor(minX / CELL_SIZE) * CELL_SIZE;
  const originZ = Math.floor(minZ / CELL_SIZE) * CELL_SIZE;
  const width = Math.ceil((maxX - originX) / CELL_SIZE);
  const height = Math.ceil((maxZ - originZ) / CELL_SIZE);
  const cells = new Uint8Array(width * height);
  const g = { originX, originZ, cellSize: CELL_SIZE, width, height };
  const paint = (tris: ReturnType<typeof meshTriangles>, fn: (i: number) => void) => {
    for (const t of tris) rasterizeTriangle(t, g, (cx, cz) => fn(cz * width + cx));
  };

  // 1. walkable ground  2. blockers clear it  3. area flags OR on top (in that order, so areas win).
  paint(walkTris, (i) => (cells[i]! |= NAV_FLAGS.walkable));
  for (const n of nodes.filter((n) => extrasOf(n).mk7_nav === "block")) {
    paint(meshTriangles(n), (i) => (cells[i]! &= ~NAV_FLAGS.walkable));
  }
  for (const n of nodes) {
    const area = extrasOf(n).mk7_area;
    if (!area) continue;
    const flag = NAV_FLAGS[area];
    if (flag === undefined) throw new Error(`zone ${zoneId}: unknown mk7_area "${area}" on ${n.getName()}`);
    const extra = AREAS_THAT_ARE_WALKABLE.has(area) ? NAV_FLAGS.walkable : 0;
    paint(meshTriangles(n), (i) => (cells[i]! |= flag | extra));
  }

  const grid = new NavGrid(zoneId, CELL_SIZE, originX, originZ, width, height, cells);
  const navgrid = NavGridFile.parse(grid.encode());

  // Markers → meta.json
  const meta: ZoneMeta = {
    version: 1,
    zoneId,
    bounds: {
      minX: originX,
      minZ: originZ,
      maxX: originX + width * CELL_SIZE,
      maxZ: originZ + height * CELL_SIZE,
    },
    spawnPoints: [],
    npcs: [],
    portals: [],
    areas: [],
  };
  for (const n of nodes) {
    const e = extrasOf(n);
    if (!e.mk7_marker) continue;
    const [x, , z] = n.getWorldTranslation();
    const id = n.getName();
    const r = (v: number) => Math.round(v * 1000) / 1000;
    if (e.mk7_marker === "spawn") {
      if (!grid.isWalkable(x, z)) throw new Error(`zone ${zoneId}: spawn ${id} is not on walkable ground`);
      const q = n.getWorldRotation();
      const facing = Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[0] * q[0]));
      meta.spawnPoints.push({ id, x: r(x), z: r(z), facing: r(facing) });
    } else if (e.mk7_marker === "npc") {
      meta.npcs.push({ id, x: r(x), z: r(z), npcId: e.mk7_npc_id ?? id });
    } else if (e.mk7_marker === "portal") {
      if (!e.mk7_target_zone) throw new Error(`zone ${zoneId}: portal ${id} has no mk7_target_zone`);
      meta.portals.push({ id, x: r(x), z: r(z), targetZoneId: e.mk7_target_zone, radius: e.mk7_radius ?? 2 });
    } else if (e.mk7_marker === "area") {
      meta.areas.push({ id: id.replace(/^area_/, ""), x: r(x), z: r(z), radius: e.mk7_radius ?? 5 });
    }
  }
  if (meta.spawnPoints.length === 0) throw new Error(`zone ${zoneId}: needs at least one spawn marker`);
  ZoneMetaFile.parse(meta);

  // Client scene: strip helpers and markers, then optimise.
  const clientDoc = cloneDocument(source);
  for (const n of clientDoc.getRoot().listNodes()) {
    const e = extrasOf(n);
    if (e.mk7_helper || e.mk7_marker) {
      for (const child of n.listChildren()) n.removeChild(child);
      n.dispose();
    } else {
      n.setExtras({}); // pipeline metadata is server data; don't ship it
    }
  }
  clientDoc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
    method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
  });
  await clientDoc.transform(prune(), weld(), dedup(), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  // TODO(GAME_SPEC 2.1): compress textures to KTX2 (needs the KTX-Software `toktx` binary in the pipeline image).
  const clientGlb = await io.writeBinary(clientDoc);

  let walkable = 0,
    water = 0,
    blocked = 0;
  for (const c of cells) {
    if (c & NAV_FLAGS.water) water++;
    else if (c & NAV_FLAGS.walkable) walkable++;
    else blocked++;
  }
  return { clientGlb, navgrid, meta, stats: { cells: cells.length, walkable, water, blocked } };
}
