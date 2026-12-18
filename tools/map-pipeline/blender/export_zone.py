"""
Blender → source .glb for the map pipeline (GAME_SPEC 2.5).

Run headless:
    blender -b art-source/zones/<zone>.blend --python tools/map-pipeline/blender/export_zone.py -- <out.source.glb>
then:
    pnpm map:build <zone> <out.source.glb>

Custom properties on objects (Object Properties → Custom Properties) are exported as glTF extras and drive
the navgrid; see tools/map-pipeline/src/conventions.ts for the full list:
    mk7_nav = "walkable" | "block"
    mk7_area = "water" | "wall_top" | "pvp" | "safe_zone" | "gate"
    mk7_helper = True          (stripped from the client .glb)
    mk7_marker = "spawn" | "npc" | "portal"   (use Empties)
"""
import sys

import bpy


def export_source_glb(path: str) -> None:
    bpy.ops.object.mode_set(mode="OBJECT") if bpy.context.object and bpy.context.object.mode != "OBJECT" else None
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_extras=True,  # custom properties → node extras
        export_apply=True,  # apply modifiers
        export_yup=True,  # glTF convention: game x/z plane = glTF x/z
        use_visible=False,  # helpers may be hidden in the viewport; export them anyway
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not argv:
        raise SystemExit("usage: blender -b zone.blend --python export_zone.py -- out.source.glb")
    export_source_glb(argv[0])
    print(f"exported {argv[0]}")


if __name__ == "__main__":
    main()
