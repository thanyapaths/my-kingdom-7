import { gameData, NavGrid, NavGridFile, type MapDef } from "@mk7/shared";

// Every generated navgrid, loaded lazily (one small chunk per zone). Keys are relative to packages/shared/data/.
const navgridModules = import.meta.glob<unknown>("../../../../packages/shared/data/zones/*.navgrid.json", {
  import: "default",
});
const metaModules = import.meta.glob<unknown>("../../../../packages/shared/data/zones/*.meta.json", {
  import: "default",
});

const DATA_PREFIX = "../../../../packages/shared/data/";

export interface ZonePortal {
  id: string;
  x: number;
  z: number;
  radius: number;
  targetZoneId: string;
}

export interface ZoneClientData {
  def: MapDef;
  grid: NavGrid;
  spawn: { x: number; z: number };
  /** Warp gates (meta.portals): drawn as glowing rings; walking into one asks the server to move you. */
  portals: ZonePortal[];
  /** NPC placements (meta.npcs): where to walk for a quest NPC that is not in view yet. */
  npcs: { npcId: string; x: number; z: number }[];
}

/** Zone definition + decoded navgrid for client-side prediction (same grid the server uses, GAME_SPEC 2.5). */
export async function loadZoneData(zoneId: string): Promise<ZoneClientData> {
  const def = gameData().maps.find((m) => m.id === zoneId);
  if (!def) throw new Error(`unknown zone ${zoneId}`);
  const loadGrid = navgridModules[DATA_PREFIX + def.navgrid];
  if (!loadGrid) throw new Error(`navgrid missing for ${zoneId}`);
  const grid = NavGrid.decode(NavGridFile.parse(await loadGrid()));
  const loadMeta = metaModules[DATA_PREFIX + def.meta];
  const meta = (loadMeta ? await loadMeta() : null) as {
    spawnPoints?: { x: number; z: number }[];
    portals?: ZonePortal[];
    npcs?: { npcId: string; x: number; z: number }[];
  } | null;
  const spawn = meta?.spawnPoints?.[0] ?? { x: 0, z: 0 };
  const portals = (meta?.portals ?? []).map(({ id, x, z, radius, targetZoneId }) => ({
    id,
    x,
    z,
    radius,
    targetZoneId,
  }));
  const npcs = (meta?.npcs ?? []).map(({ npcId, x, z }) => ({ npcId, x, z }));
  return { def, grid, spawn: { x: spawn.x, z: spawn.z }, portals, npcs };
}
