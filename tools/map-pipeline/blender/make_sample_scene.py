"""
Builds the sample zone `test_plain` procedurally so the pipeline can be tried without art assets.

    blender -b --python tools/map-pipeline/blender/make_sample_scene.py -- <out.blend> <out.source.glb>
(or with the `bpy` Python module: python make_sample_scene.py -- out.blend out.glb)

Layout (Blender x/y, z up; in game coordinates x stays x and z = -y):
  60 x 60 m meadow, a river crossing west–east with a ford in the middle, a few houses and a wall
  (blocking), trees, a safe zone around the spawn, a drill instructor NPC and a portal.
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from export_zone import export_source_glb  # noqa: E402


def material(name, rgb):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.9
    return m


def collection(name):
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    return c


def link(obj, coll):
    for c in obj.users_collection:
        c.objects.unlink(obj)
    coll.objects.link(obj)
    return obj


def plane(name, coll, size_x, size_y, loc, mat=None, **props):
    bpy.ops.mesh.primitive_plane_add(size=1, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = (size_x, size_y, 1)
    bpy.ops.object.transform_apply(scale=True)
    if mat:
        o.data.materials.append(mat)
    for k, v in props.items():
        o[k] = v
    return link(o, coll)


def box(name, coll, size, loc, mat, rot_z=0.0, **props):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=(0, 0, rot_z))
    o = bpy.context.active_object
    o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(scale=True, rotation=True)
    o.data.materials.append(mat)
    for k, v in props.items():
        o[k] = v
    return link(o, coll)


def tree(name, coll, loc, trunk_mat, leaf_mat):
    x, y = loc
    bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=0.25, depth=1.6, location=(x, y, 0.8))
    trunk = bpy.context.active_object
    trunk.name = f"{name}_trunk"
    trunk.data.materials.append(trunk_mat)
    trunk["mk7_nav"] = "block"
    link(trunk, coll)
    bpy.ops.mesh.primitive_cone_add(vertices=7, radius1=1.4, depth=3.2, location=(x, y, 3.0))
    crown = bpy.context.active_object
    crown.name = f"{name}_crown"
    crown.data.materials.append(leaf_mat)
    link(crown, coll)


def marker(name, coll, loc, rot_z=0.0, **props):
    bpy.ops.object.empty_add(type="ARROWS", location=loc, rotation=(0, 0, rot_z))
    o = bpy.context.active_object
    o.name = name
    for k, v in props.items():
        o[k] = v
    return link(o, coll)


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    terrain, buildings, props, nav, markers = (collection(n) for n in ("terrain", "buildings", "props", "nav", "markers"))

    grass = material("grass", (0.42, 0.55, 0.28))
    water = material("water", (0.20, 0.42, 0.55))
    earth = material("rammed_earth", (0.62, 0.50, 0.36))
    roof = material("roof_tile", (0.25, 0.22, 0.24))
    wood = material("wood", (0.40, 0.26, 0.16))
    leaves = material("leaves", (0.24, 0.40, 0.22))

    plane("ground", terrain, 60, 60, (0, 0, 0), grass, mk7_nav="walkable")
    # River at game z = -14 (Blender y = 14), 5 m wide, with a 6 m ford in the middle.
    plane("river_west", terrain, 27, 5, (-16.5, 14, 0.02), water, mk7_area="water")
    plane("river_east", terrain, 27, 5, (16.5, 14, 0.02), water, mk7_area="water")

    # Houses: body (blocks movement) + roof
    for i, (x, y, rot) in enumerate([(-12, -8, 0.0), (10, -10, math.pi / 2), (14, 4, 0.3)]):
        box(f"house_{i}", buildings, (6, 4, 3), (x, y, 1.5), earth, rot, mk7_nav="block")
        box(f"house_{i}_roof", buildings, (7, 5, 0.6), (x, y, 3.3), roof, rot)
    # A short rammed-earth wall in the south
    box("wall_south", buildings, (20, 1, 3), (0, -22, 1.5), earth, 0.0, mk7_nav="block")

    for i, (x, y) in enumerate([(-22, -20), (-20, 2), (-5, 22), (8, 20), (22, -2), (24, -18), (-25, 22)]):
        tree(f"tree_{i}", props, (x, y), wood, leaves)

    # Server-only helper: safe zone around the spawn (not rendered)
    plane("safe_zone_spawn", nav, 10, 10, (0, 0, 0.01), None, mk7_area="safe_zone", mk7_helper=True)

    marker("spawn_main", markers, (0, 0, 0), 0.0, mk7_marker="spawn")
    marker("npc_drill_instructor", markers, (3, -3, 0), 0.0, mk7_marker="npc", mk7_npc_id="drill_instructor")
    marker("portal_changan", markers, (0, 27, 0), 0.0, mk7_marker="portal", mk7_target_zone="changan_outskirts", mk7_radius=2.5)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(argv) < 2:
        raise SystemExit("usage: ... make_sample_scene.py -- <out.blend> <out.source.glb>")
    blend_path, glb_path = (os.path.abspath(p) for p in argv[:2])
    build()
    os.makedirs(os.path.dirname(blend_path), exist_ok=True)
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    export_source_glb(glb_path)
    print(f"saved {blend_path} and {glb_path}")


if __name__ == "__main__":
    main()
