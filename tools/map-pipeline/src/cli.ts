import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildZone, createIO } from "./build.ts";

/**
 * Usage: pnpm map:build [zoneId] [path/to/zone.source.glb]
 * Defaults to the sample zone `test_plain` exported from blender/make_sample_scene.py.
 *
 * Writes (never edit these by hand — regenerate them):
 *   apps/client/public/assets/zones/<zone>.glb
 *   packages/shared/data/zones/<zone>.navgrid.json
 *   packages/shared/data/zones/<zone>.meta.json
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const zoneId = process.argv[2] ?? "test_plain";
const sourcePath = resolve(
  process.argv[3] ?? resolve(root, `tools/map-pipeline/samples/${zoneId}.source.glb`),
);

const io = await createIO();
const source = await io.readBinary(new Uint8Array(await readFile(sourcePath)));
const result = await buildZone(zoneId, source, io);

const out = {
  glb: resolve(root, `apps/client/public/assets/zones/${zoneId}.glb`),
  navgrid: resolve(root, `packages/shared/data/zones/${zoneId}.navgrid.json`),
  meta: resolve(root, `packages/shared/data/zones/${zoneId}.meta.json`),
};
for (const p of Object.values(out)) await mkdir(dirname(p), { recursive: true });
await writeFile(out.glb, result.clientGlb);
await writeFile(out.navgrid, JSON.stringify(result.navgrid) + "\n");
await writeFile(out.meta, JSON.stringify(result.meta, null, 2) + "\n");

const { cells, walkable, water, blocked } = result.stats;
console.log(
  `zone ${zoneId}: ${result.navgrid.width}x${result.navgrid.height} cells (${cells}) — walkable ${walkable}, water ${water}, blocked ${blocked}; ` +
    `glb ${(result.clientGlb.byteLength / 1024).toFixed(1)} KiB; ${result.meta.spawnPoints.length} spawn, ${result.meta.npcs.length} npc, ${result.meta.portals.length} portal`,
);
