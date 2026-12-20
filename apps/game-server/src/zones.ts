import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { NavGrid, NavGridFile, ZoneMetaFile, type MapDef, type ZoneMetaFile as ZoneMeta } from "@mk7/shared";

const dataDir = new URL("../../../packages/shared/data/", import.meta.url);

export interface Zone {
  def: MapDef;
  grid: NavGrid;
  meta: ZoneMeta;
}

const cache = new Map<string, Promise<Zone>>();

/** Loads a zone's generated navgrid + meta (async: never block a room's tick with sync file IO). */
export function loadZone(def: MapDef): Promise<Zone> {
  let p = cache.get(def.id);
  if (!p) {
    p = (async () => {
      const [gridRaw, metaRaw] = await Promise.all([
        readFile(fileURLToPath(new URL(def.navgrid, dataDir)), "utf8"),
        readFile(fileURLToPath(new URL(def.meta, dataDir)), "utf8"),
      ]);
      const grid = NavGrid.decode(NavGridFile.parse(JSON.parse(gridRaw)));
      const meta = ZoneMetaFile.parse(JSON.parse(metaRaw));
      return { def, grid, meta };
    })();
    cache.set(def.id, p);
  }
  return p;
}

/** How far past a warp gate's edge a character arrives, so it does not step straight back through it. */
const ARRIVAL_CLEARANCE = 2.5;

/**
 * Where a character coming through a warp gate from `fromZoneId` appears in `zone`: just inside that zone's gate
 * leading back (toward the zone centre, facing away from the gate). Null when the zone has no such gate or the
 * spot is not walkable, so the caller falls back to the zone's spawn point.
 */
export function portalArrival(
  zone: Pick<Zone, "grid" | "meta">,
  fromZoneId: string,
): { x: number; z: number; facing: number } | null {
  const gate = zone.meta.portals.find((p) => p.targetZoneId === fromZoneId);
  if (!gate) return null;
  const b = zone.meta.bounds;
  const cx = (b.minX + b.maxX) / 2 - gate.x;
  const cz = (b.minZ + b.maxZ) / 2 - gate.z;
  const len = Math.hypot(cx, cz) || 1;
  const d = gate.radius + ARRIVAL_CLEARANCE;
  const x = Math.round((gate.x + (cx / len) * d) * 100) / 100;
  const z = Math.round((gate.z + (cz / len) * d) * 100) / 100;
  if (!zone.grid.isWalkable(x, z)) return null;
  return { x, z, facing: Math.atan2(cx, cz) };
}
