"""Shared helpers for the procedural Blender scenes and models (run inside Blender or with the `bpy` module)."""
import bpy


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def g(x, z, y=0.0):
    """Game coordinates (x, z on the ground, y up) → Blender coordinates (z up). glTF export maps back."""
    return (x, -z, y)


def material(name, rgb, roughness=0.9):
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    return m


def collection(name):
    c = bpy.data.collections.get(name)
    if c:
        return c
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    return c


def link(obj, coll):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    coll.objects.link(obj)
    return obj


def _props(o, props):
    for k, v in props.items():
        o[k] = v


def plane(name, coll, size_x, size_z, center, mat=None, y=0.0, **props):
    """Axis-aligned plane in game coordinates: size along x and z, centred at (x, z)."""
    bpy.ops.mesh.primitive_plane_add(size=1, location=g(center[0], center[1], y))
    o = bpy.context.active_object
    o.name = name
    o.scale = (size_x, size_z, 1)
    bpy.ops.object.transform_apply(scale=True)
    if mat:
        o.data.materials.append(mat)
    _props(o, props)
    return link(o, coll)


def box(name, coll, size, center, mat, y=None, rot_y=0.0, **props):
    """Box in game coordinates: size = (x, height, z), sitting on the ground unless y is given; rot_y in radians."""
    sx, sy, sz = size
    cy = sy / 2 if y is None else y
    bpy.ops.mesh.primitive_cube_add(size=1, location=g(center[0], center[1], cy), rotation=(0, 0, rot_y))
    o = bpy.context.active_object
    o.name = name
    o.scale = (sx, sz, sy)
    bpy.ops.object.transform_apply(scale=True, rotation=True)
    o.data.materials.append(mat)
    _props(o, props)
    return link(o, coll)


def wall(name, coll, x0, z0, x1, z1, mat, height=2.5, thickness=0.8, **props):
    """Straight wall segment between two ground points."""
    import math

    dx, dz = x1 - x0, z1 - z0
    length = math.hypot(dx, dz)
    angle = math.atan2(-dz, dx)  # Blender rotation around z for game direction (dx, dz)
    bpy.ops.mesh.primitive_cube_add(size=1, location=g((x0 + x1) / 2, (z0 + z1) / 2, height / 2), rotation=(0, 0, angle))
    o = bpy.context.active_object
    o.name = name
    o.scale = (length, thickness, height)
    bpy.ops.object.transform_apply(scale=True, rotation=True)
    o.data.materials.append(mat)
    o["mk7_nav"] = "block"
    _props(o, props)
    return link(o, coll)


def tree(name, coll, x, z, trunk_mat, leaf_mat, scale=1.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=0.3 * scale, depth=1.8 * scale, location=g(x, z, 0.9 * scale))
    trunk = bpy.context.active_object
    trunk.name = f"{name}_trunk"
    trunk.data.materials.append(trunk_mat)
    trunk["mk7_nav"] = "block"
    link(trunk, coll)
    bpy.ops.mesh.primitive_cone_add(vertices=7, radius1=1.5 * scale, depth=3.4 * scale, location=g(x, z, 3.2 * scale))
    crown = bpy.context.active_object
    crown.name = f"{name}_crown"
    crown.data.materials.append(leaf_mat)
    link(crown, coll)


def rock(name, coll, x, z, mat, size=1.2):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=size, location=g(x, z, size * 0.4))
    o = bpy.context.active_object
    o.name = name
    o.scale = (1.0, 0.8, 0.6)
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(mat)
    o["mk7_nav"] = "block"
    return link(o, coll)


def marker(name, coll, x, z, facing=0.0, **props):
    bpy.ops.object.empty_add(type="ARROWS", location=g(x, z, 0), rotation=(0, 0, facing))
    o = bpy.context.active_object
    o.name = name
    _props(o, props)
    return link(o, coll)


def standard_materials():
    return {
        "grass": material("grass", (0.42, 0.55, 0.28)),
        "meadow": material("meadow", (0.52, 0.6, 0.3)),
        "dirt": material("dirt_path", (0.55, 0.45, 0.32)),
        "water": material("water", (0.20, 0.42, 0.55), 0.3),
        "earth": material("rammed_earth", (0.62, 0.50, 0.36)),
        "roof": material("roof_tile", (0.25, 0.22, 0.24)),
        "wood": material("wood", (0.40, 0.26, 0.16)),
        "palisade": material("palisade", (0.45, 0.32, 0.2)),
        "leaves": material("leaves", (0.24, 0.40, 0.22)),
        "stone": material("stone", (0.5, 0.5, 0.48)),
        "canvas": material("tent_canvas", (0.78, 0.72, 0.6)),
        "red": material("lacquer_red", (0.6, 0.16, 0.12)),
    }
