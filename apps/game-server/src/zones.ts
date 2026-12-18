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
