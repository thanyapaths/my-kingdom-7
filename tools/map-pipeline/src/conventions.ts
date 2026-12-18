import type { NavFlagName } from "@mk7/shared";

/**
 * Scene conventions shared by blender/export_zone.py and the Node build step.
 * Custom properties set on Blender objects arrive as glTF node `extras`.
 *
 *  mk7_nav    = "walkable" | "block"     ground the player can stand on / footprint that blocks movement
 *  mk7_area   = water | wall_top | pvp | safe_zone | gate   area flag painted onto the navgrid
 *  mk7_helper = true                      server-only helper geometry, stripped from the client .glb
 *  mk7_marker = "spawn" | "npc" | "portal" | "area"   empties that become zone meta (spawn points, NPCs, warp gates, named areas)
 *    mk7_npc_id, mk7_target_zone, mk7_radius  extra fields for npc / portal markers
 */
export interface NodeExtras {
  mk7_nav?: "walkable" | "block";
  mk7_area?: Exclude<NavFlagName, "walkable">;
  mk7_helper?: boolean;
  mk7_marker?: "spawn" | "npc" | "portal" | "area";
  mk7_npc_id?: string;
  mk7_target_zone?: string;
  mk7_radius?: number;
}

/** Areas that also make a cell walkable (you can stand on a wall top or in a gateway). */
export const AREAS_THAT_ARE_WALKABLE: ReadonlySet<string> = new Set(["wall_top", "gate"]);

export const CELL_SIZE = 0.5; // metres (GAME_SPEC 2.5)
