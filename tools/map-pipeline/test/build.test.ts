import { readFile } from "node:fs/promises";
import { Document } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";
import { NavGrid } from "@mk7/shared";
import { buildZone, createIO } from "../src/build.ts";

/** Quad on the ground plane (y = 0) from (x0,z0) to (x1,z1). */
function quad(
  doc: Document,
  name: string,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  extras: Record<string, unknown>,
) {
  const buf = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const pos = doc
    .createAccessor()
    .setType("VEC3")
    .setArray(new Float32Array([x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1]))
    .setBuffer(buf);
  const idx = doc
    .createAccessor()
    .setType("SCALAR")
    .setArray(new Uint32Array([0, 2, 1, 0, 3, 2]))
    .setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx);
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setExtras(extras);
  doc.getRoot().getDefaultScene()!.addChild(node);
  return node;
}

function sampleDoc() {
  const doc = new Document();
  doc.createScene("scene");
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]!);
  quad(doc, "ground", -5, -5, 5, 5, { mk7_nav: "walkable" });
  quad(doc, "house", 1, 1, 3, 3, { mk7_nav: "block" });
  quad(doc, "pond", -4, 1, -2, 3, { mk7_area: "water" });
  quad(doc, "safe", -1, -1, 1, 1, { mk7_area: "safe_zone", mk7_helper: true });
  const spawn = doc.createNode("spawn_a").setTranslation([0, 0, -3]).setExtras({ mk7_marker: "spawn" });
  const portal = doc
    .createNode("portal_x")
    .setTranslation([4, 0, -4])
    .setExtras({ mk7_marker: "portal", mk7_target_zone: "elsewhere", mk7_radius: 3 });
  doc.getRoot().getDefaultScene()!.addChild(spawn).addChild(portal);
  return doc;
}

describe("buildZone", () => {
  it("rasterises walkable ground, blockers, water and area flags at 0.5 m", async () => {
    const io = await createIO();
    const r = await buildZone("t", sampleDoc(), io);
    const g = NavGrid.decode(r.navgrid);
    expect(g.width).toBe(20);
    expect(g.height).toBe(20);
    expect(g.isWalkable(-4.9, -4.9)).toBe(true);
    expect(g.isWalkable(2, 2)).toBe(false); // house
    expect(g.isWalkable(-3, 2)).toBe(false); // pond
    expect(g.has(-3, 2, "water")).toBe(true);
    expect(g.has(0, 0, "safe_zone")).toBe(true);
    expect(g.isWalkable(0, 0)).toBe(true);
    expect(g.isWalkable(6, 0)).toBe(false); // outside
  });

  it("writes markers to meta and strips helpers and markers from the client glb", async () => {
    const io = await createIO();
    const r = await buildZone("t", sampleDoc(), io);
    expect(r.meta.spawnPoints).toEqual([{ id: "spawn_a", x: 0, z: -3, facing: 0 }]);
    expect(r.meta.portals).toEqual([{ id: "portal_x", x: 4, z: -4, targetZoneId: "elsewhere", radius: 3 }]);
    expect(r.meta.areas).toEqual([]);
    const client = await io.readBinary(r.clientGlb);
    const names = client
      .getRoot()
      .listNodes()
      .map((n) => n.getName());
    expect(names).toEqual(expect.arrayContaining(["ground", "house", "pond"]));
    expect(names).not.toContain("safe");
    expect(names).not.toContain("spawn_a");
    expect(
      client
        .getRoot()
        .listExtensionsUsed()
        .map((e) => e.extensionName),
    ).toContain("EXT_meshopt_compression");
  });

  it("refuses a spawn point on blocked ground", async () => {
    const io = await createIO();
    const doc = sampleDoc();
    doc
      .getRoot()
      .listNodes()
      .find((n) => n.getName() === "spawn_a")!
      .setTranslation([2, 0, 2]);
    await expect(buildZone("t", doc, io)).rejects.toThrow(/spawn/);
  });
});

describe("committed sample zone", () => {
  it("navgrid and meta match a fresh build of the sample source (never edited by hand)", async () => {
    const io = await createIO();
    const source = await io.readBinary(
      new Uint8Array(await readFile(new URL("../samples/test_plain.source.glb", import.meta.url))),
    );
    const r = await buildZone("test_plain", source, io);
    const dataDir = new URL("../../../packages/shared/data/zones/", import.meta.url);
    const navgrid = JSON.parse(await readFile(new URL("test_plain.navgrid.json", dataDir), "utf8"));
    const meta = JSON.parse(await readFile(new URL("test_plain.meta.json", dataDir), "utf8"));
    expect(navgrid).toEqual(r.navgrid);
    expect(meta).toEqual(r.meta);
  });
});
