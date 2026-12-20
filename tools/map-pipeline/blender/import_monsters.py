"""Convert CC0 animated animals into the game's monster models.

Run with Blender (or the bpy module):

    blender -b -P tools/map-pipeline/blender/import_monsters.py -- <quaternius_gltf_dir> [out_dir]

<quaternius_gltf_dir> is the glTF folder of Quaternius' "Ultimate Animated Animals" pack (CC0). The source files
are read as data only. Writes <out_dir>/monsters/wolf.glb (default out_dir: apps/client/public/assets) with the
clips renamed to the game's idle/walk/run/attack/die and scaled to the size the client's look expects. The
boar has no counterpart in the pack, so make_models.py still builds that one.
"""

import os
import sys

import bpy

# source file, uniform scale, {source clip: game clip}
MONSTERS = {
    "wolf": (
        "Wolf.gltf",
        0.48,
        {"Idle": "idle", "Walk": "walk", "Gallop": "run", "Attack": "attack", "Death": "die"},
    ),
}


def convert(src, scale, clips, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    # The pack ships a stray bone-shape sphere next to the animal.
    for o in list(bpy.data.objects):
        if o.type == "MESH" and not o.data.materials:
            bpy.data.objects.remove(o, do_unlink=True)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    arm.scale = (scale, scale, scale)
    bpy.context.view_layer.objects.active = arm
    for o in bpy.data.objects:
        o.select_set(o == arm or o.parent == arm)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    # Scaling the rest pose does not scale the clips' bone translations: scale those keys to match.
    for act in list(bpy.data.actions):
        if act.name not in clips:
            bpy.data.actions.remove(act)
            continue
        act.name = clips[act.name]
        for fc in _fcurves(act):
            if fc.data_path.endswith("location"):
                for kp in fc.keyframe_points:
                    kp.co.y *= scale
                    kp.handle_left.y *= scale
                    kp.handle_right.y *= scale
    if arm.animation_data:
        arm.animation_data.action = None
    os.makedirs(os.path.dirname(out), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_cameras=False,
        export_lights=False,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_skins=True,
    )
    print("wrote", out)


def _fcurves(act):
    """F-curves of an action, for both the slotted (4.4+) and the legacy action layout."""
    if hasattr(act, "layers") and act.layers:
        for layer in act.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    yield from bag.fcurves
    else:
        yield from act.fcurves


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not argv:
        sys.exit("usage: import_monsters.py -- <quaternius_gltf_dir> [out_dir]")
    src_dir = os.path.abspath(argv[0])
    out = os.path.abspath(argv[1] if len(argv) > 1 else "apps/client/public/assets")
    for kind, (file, scale, clips) in MONSTERS.items():
        convert(os.path.join(src_dir, file), scale, clips, os.path.join(out, "monsters", f"{kind}.glb"))


if __name__ == "__main__":
    main()
