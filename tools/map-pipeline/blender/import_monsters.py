"""Convert CC0 animated animals into the game's monster models.

Run with Blender (or the bpy module):

    blender -b -P tools/map-pipeline/blender/import_monsters.py -- <quaternius_gltf_dir> [out_dir]

<quaternius_gltf_dir> holds Wolf.gltf from Quaternius' "Ultimate Animated Animals" pack and Pig.gltf (+ Pig.bin)
from his "Lowpoly Animated Farm Animal Pack" (both CC0). The source files are read as data only. Writes
<out_dir>/monsters/{wolf,boar}.glb (default out_dir: apps/client/public/assets) with the clips renamed to the
game's idle/walk/run/attack/die and scaled to the size the client's look expects. The pig becomes a wild boar:
dark bristly hide, black hooves and snout, and a pair of tusks skinned to the head bone.
"""

import itertools
import math
import os
import sys

import bpy
from mathutils import Vector


def _boar(arm):
    import bmesh  # after bpy: the bpy module only provides it once bpy is loaded

    pig = next(o for o in bpy.data.objects if o.type == "MESH" and o.parent == arm)
    me = pig.data
    hide = _flat_material("boar_hide", (0.075, 0.05, 0.035))
    dark = _flat_material("boar_dark", (0.03, 0.025, 0.02))
    ivory = _flat_material("boar_tusk", (0.78, 0.72, 0.58))
    old = list(me.materials)
    me.materials.clear()
    for m in (hide, dark, ivory):
        me.materials.append(m)
    hooves = {i for i, m in enumerate(old) if m.name == "Material"}
    for p in me.polygons:
        front = min(me.vertices[v].co.y for v in p.vertices) < -5.05  # the snout disc
        p.material_index = 1 if p.material_index in hooves or front else 0
    # Tusks: curved cones from the sides of the snout, weighted fully to the head bone.
    bm = bmesh.new()
    bm.from_mesh(me)
    head = pig.vertex_groups["Head"].index
    deform = bm.verts.layers.deform.verify()
    for sx in (1, -1):
        path = [Vector((0.62 * sx, -4.95, 2.05)), Vector((0.95 * sx, -5.15, 2.55)), Vector((0.92 * sx, -4.95, 3.3))]
        radii = [0.2, 0.15, 0.0]
        rings = []
        for c, r in zip(path, radii):
            ring = []
            for k in range(6):
                a = 2 * math.pi * k / 6
                v = bm.verts.new(c + Vector((math.cos(a) * r, math.sin(a) * r, 0)))
                v[deform][head] = 1.0
                ring.append(v)
            rings.append(ring)
        for r0, r1 in itertools.pairwise(rings):
            for k in range(6):
                f = bm.faces.new((r0[k], r0[(k + 1) % 6], r1[(k + 1) % 6], r1[k]))
                f.material_index = 2
        f = bm.faces.new(rings[0][::-1])
        f.material_index = 2
    bm.to_mesh(me)
    bm.free()


def _flat_material(name, rgb):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.9
    return m


# source file, uniform scale, {source clip: game clip}, extra dressing
MONSTERS = {
    "wolf": (
        "Wolf.gltf",
        0.48,
        {"Idle": "idle", "Walk": "walk", "Gallop": "run", "Attack": "attack", "Death": "die"},
        None,
    ),
    # The farm pig has no attack clip: its hop reads as a charge.
    "boar": (
        "Pig.gltf",
        0.21,
        {"Idle": "idle", "WalkSlow": "walk", "Walk": "run", "Jump": "attack", "Death": "die"},
        _boar,
    ),
}


def convert(src, scale, clips, dress, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)
    # The packs ship a stray bone-shape sphere next to the animal.
    for o in list(bpy.data.objects):
        if o.type == "MESH" and not o.data.materials:
            bpy.data.objects.remove(o, do_unlink=True)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    if dress:
        dress(arm)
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
    for kind, (file, scale, clips, dress) in MONSTERS.items():
        convert(os.path.join(src_dir, file), scale, clips, dress, os.path.join(out, "monsters", f"{kind}.glb"))


if __name__ == "__main__":
    main()
