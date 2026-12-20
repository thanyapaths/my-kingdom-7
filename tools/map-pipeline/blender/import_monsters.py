"""Convert CC0 animated animals into the game's monster models.

Run with Blender (or the bpy module):

    blender -b -P tools/map-pipeline/blender/import_monsters.py -- <quaternius_gltf_dir> [out_dir]

<quaternius_gltf_dir> holds Wolf.gltf from Quaternius' "Ultimate Animated Animals" pack and Pig.gltf (+ Pig.bin)
from his "Lowpoly Animated Farm Animal Pack" (both CC0). The source files are read as data only. Writes
<out_dir>/monsters/{wolf,boar}.glb (default out_dir: apps/client/public/assets) with the clips renamed to the
game's idle/walk/run/attack/die and scaled to the size the client's look expects. The pig becomes a wild boar:
dark bristly hide, black hooves and snout, and a pair of tusks skinned to the head bone.

Mounts come from Horse.glb (or .gltf) of the same "Ultimate Animated Animals" pack and are written to
<out_dir>/mounts/{horse,ferghana}.glb with idle/walk/run clips and a saddle skinned to the back. The ferghana
("blood-sweating horse") is the same horse recoloured chestnut red with a gilded saddle. A model whose source
file is not in the folder is skipped, so the mounts can be converted without the wolf and pig sources.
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


def _recolor(mesh, colors):
    """Replace the base colour of the named materials of the horse mesh: {material name: rgb}."""
    for i, m in enumerate(mesh.data.materials):
        if m.name in colors:
            mesh.data.materials[i] = _flat_material(f"{m.name}_{len(bpy.data.materials)}", colors[m.name])


def _saddle(arm, seat, cloth, trim):
    """A saddle and a hanging saddle cloth on the horse's back, weighted fully to the Torso2 bone.

    Coordinates are in Blender world space of the imported horse (faces -Y, back top at z ≈ 3.42 around y = 0);
    convert() scales everything afterwards.
    """
    import bmesh  # after bpy: the bpy module only provides it once bpy is loaded

    horse = next(o for o in bpy.data.objects if o.type == "MESH" and o.parent == arm)
    me = horse.data
    to_local = horse.matrix_world.inverted()
    base = len(me.materials)
    for m in (seat, cloth, trim):
        me.materials.append(m)
    bm = bmesh.new()
    bm.from_mesh(me)
    group = horse.vertex_groups["Torso2"].index
    deform = bm.verts.layers.deform.verify()

    def box(x0, x1, y0, y1, z0, z1, mat):
        corners = [Vector((x, y, z)) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
        vs = []
        for c in corners:
            v = bm.verts.new(to_local @ c)
            v[deform][group] = 1.0
            vs.append(v)
        for quad in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
            f = bm.faces.new([vs[i] for i in quad])
            f.material_index = base + mat

    # Saddle cloth draped over both flanks, then the seat with a raised pommel (front, -Y) and cantle (back).
    box(-0.78, 0.78, -0.55, 0.75, 2.75, 3.38, 1)
    box(-0.8, 0.8, -0.58, 0.78, 2.7, 2.78, 2)
    box(-0.55, 0.55, -0.45, 0.65, 3.34, 3.52, 0)
    box(-0.32, 0.32, -0.52, -0.3, 3.45, 3.8, 0)
    box(-0.42, 0.42, 0.48, 0.68, 3.45, 3.72, 0)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()


def _horse(arm):
    _saddle(arm, _flat_material("saddle_leather", (0.12, 0.05, 0.025)), _flat_material("saddle_cloth", (0.32, 0.03, 0.02)), _flat_material("saddle_trim", (0.55, 0.4, 0.1)))


def _ferghana(arm):
    horse = next(o for o in bpy.data.objects if o.type == "MESH" and o.parent == arm)
    _recolor(horse, {"Main": (0.3, 0.045, 0.015), "Main_Dark": (0.17, 0.025, 0.01), "Main_Light": (0.45, 0.09, 0.03), "Hair": (0.02, 0.008, 0.005)})
    _saddle(arm, _flat_material("saddle_lacquer", (0.25, 0.02, 0.015)), _flat_material("saddle_brocade", (0.6, 0.42, 0.08)), _flat_material("saddle_gold", (0.85, 0.62, 0.15)))


HORSE_CLIPS = {"Idle": "idle", "Walk": "walk", "Gallop": "run"}

# Mounts: written to <out>/mounts/<kind>.glb. Same columns as MONSTERS; the source may be .gltf or .glb.
MOUNTS = {
    "horse": ("Horse", 0.48, HORSE_CLIPS, _horse),
    "ferghana": ("Horse", 0.5, HORSE_CLIPS, _ferghana),
}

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
    # Some exports carry the pack's ×100 armature scale; the target size is relative to the imported model.
    scale *= arm.scale.x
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
    jobs = [("monsters", k, v) for k, v in MONSTERS.items()] + [("mounts", k, v) for k, v in MOUNTS.items()]
    for folder, kind, (file, scale, clips, dress) in jobs:
        stem = os.path.splitext(file)[0]
        src = next((os.path.join(src_dir, stem + ext) for ext in (".gltf", ".glb") if os.path.exists(os.path.join(src_dir, stem + ext))), None)
        if src is None:
            print("skipped", kind, "(no", stem + ".gltf/.glb in", src_dir + ")")
            continue
        convert(src, scale, clips, dress, os.path.join(out, folder, f"{kind}.glb"))


if __name__ == "__main__":
    main()
