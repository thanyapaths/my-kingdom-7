"""
Placeholder characters, monsters and weapons (GAME_SPEC 2.5): one shared humanoid rig for every character,
with idle / walk / run / attack / die actions, plus weapons that attach to the right hand.

    python make_models.py -- <out_dir>        (bpy module)   or
    blender -b --python make_models.py -- <out_dir>

Writes <out_dir>/characters/humanoid.glb, monsters/{boar,wolf,dummy}.glb and weapons/{sword,spear,crossbow,fan}.glb.
Blender convention here: the model faces -Y (which is +Z in glTF / the game).
"""
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mk7_blender import material, reset  # noqa: E402

FPS = 24


def export(path, **kw):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_cameras=False,
        export_lights=False,
        **kw,
    )
    print("wrote", path)


# ---------------------------------------------------------------------------------------------- rigs


def make_armature(name, bones):
    """bones: list of (name, head, tail, parent)."""
    arm_data = bpy.data.armatures.new(name)
    arm = bpy.data.objects.new(name, arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    for bname, head, tail, parent in bones:
        b = arm_data.edit_bones.new(bname)
        b.head = Vector(head)
        b.tail = Vector(tail)
        b.roll = 0
        if parent:
            b.parent = arm_data.edit_bones[parent]
            b.use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    return arm


def add_part(parts, bone, size, center, mat):
    """Rigidly skinned box: every vertex belongs to one bone."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    o = bpy.context.active_object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(mat)
    vg = o.vertex_groups.new(name=bone)
    vg.add(list(range(len(o.data.vertices))), 1.0, "REPLACE")
    parts.append(o)


def join_and_skin(parts, arm, name):
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    body = bpy.context.active_object
    body.name = name
    body.parent = arm
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    return body


def key_action(arm, name, frames, keys, loop=True):
    """keys: {frame: {bone: (rx, ry, rz) degrees | ("loc", (x, y, z))}}."""
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    arm.animation_data_create()
    arm.animation_data.action = act
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    pbones = arm.pose.bones
    touched = set()
    for frame, pose in keys.items():
        for bone in pbones:
            bone.rotation_mode = "XYZ"
        for bname, val in pose.items():
            pb = pbones[bname]
            if isinstance(val, tuple) and len(val) == 2 and val[0] == "loc":
                pb.location = Vector(val[1])
                pb.keyframe_insert("location", frame=frame)
            else:
                pb.rotation_euler = tuple(math.radians(v) for v in val)
                pb.keyframe_insert("rotation_euler", frame=frame)
            touched.add(bname)
    bpy.ops.object.mode_set(mode="OBJECT")
    # Stash in an NLA track so the exporter writes one glTF animation per action.
    track = arm.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new(name, 1, act)
    arm.animation_data.action = None
    return act


def reset_pose(arm):
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    for pb in arm.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0, 0, 0)
        pb.location = (0, 0, 0)
    bpy.ops.object.mode_set(mode="OBJECT")


# ------------------------------------------------------------------------------------------ humanoid

HUMANOID_BONES = [
    ("hips", (0, 0, 0.95), (0, 0, 1.1), None),
    ("spine", (0, 0, 1.1), (0, 0, 1.32), "hips"),
    ("chest", (0, 0, 1.32), (0, 0, 1.55), "spine"),
    ("neck", (0, 0, 1.55), (0, 0, 1.62), "chest"),
    ("head", (0, 0, 1.62), (0, 0, 1.92), "neck"),
    ("upper_arm.L", (0.24, 0, 1.5), (0.26, 0, 1.22), "chest"),
    ("forearm.L", (0.26, 0, 1.22), (0.27, 0, 0.98), "upper_arm.L"),
    ("hand.L", (0.27, 0, 0.98), (0.27, 0, 0.88), "forearm.L"),
    ("upper_arm.R", (-0.24, 0, 1.5), (-0.26, 0, 1.22), "chest"),
    ("forearm.R", (-0.26, 0, 1.22), (-0.27, 0, 0.98), "upper_arm.R"),
    ("hand.R", (-0.27, 0, 0.98), (-0.27, 0, 0.88), "forearm.R"),
    ("thigh.L", (0.1, 0, 0.95), (0.1, 0, 0.52), "hips"),
    ("shin.L", (0.1, 0, 0.52), (0.1, 0, 0.1), "thigh.L"),
    ("foot.L", (0.1, 0, 0.1), (0.1, -0.16, 0.03), "shin.L"),
    ("thigh.R", (-0.1, 0, 0.95), (-0.1, 0, 0.52), "hips"),
    ("shin.R", (-0.1, 0, 0.52), (-0.1, 0, 0.1), "thigh.R"),
    ("foot.R", (-0.1, 0, 0.1), (-0.1, -0.16, 0.03), "shin.R"),
]


def humanoid():
    reset()
    skin = material("skin", (0.85, 0.68, 0.52))
    cloth = material("cloth", (0.55, 0.15, 0.12))  # tinted per character in the client
    trousers = material("trousers", (0.22, 0.2, 0.2))
    hair = material("hair", (0.08, 0.07, 0.07))
    arm = make_armature("rig", HUMANOID_BONES)
    parts = []
    add_part(parts, "hips", (0.34, 0.22, 0.2), (0, 0, 1.0), cloth)
    add_part(parts, "spine", (0.36, 0.22, 0.24), (0, 0, 1.2), cloth)
    add_part(parts, "chest", (0.44, 0.26, 0.26), (0, 0, 1.43), cloth)
    add_part(parts, "neck", (0.1, 0.1, 0.08), (0, 0, 1.58), skin)
    add_part(parts, "head", (0.26, 0.26, 0.28), (0, 0, 1.76), skin)
    add_part(parts, "head", (0.28, 0.28, 0.08), (0, 0.01, 1.92), hair)  # topknot cap
    add_part(parts, "head", (0.1, 0.1, 0.1), (0, 0.04, 1.99), hair)
    add_part(parts, "head", (0.06, 0.04, 0.05), (0, -0.14, 1.74), skin)  # nose: marks the front
    for side, sx in (("L", 1), ("R", -1)):
        add_part(parts, f"upper_arm.{side}", (0.12, 0.12, 0.3), (0.25 * sx, 0, 1.36), cloth)
        add_part(parts, f"forearm.{side}", (0.1, 0.1, 0.26), (0.265 * sx, 0, 1.1), skin)
        add_part(parts, f"hand.{side}", (0.1, 0.1, 0.1), (0.27 * sx, 0, 0.93), skin)
        add_part(parts, f"thigh.{side}", (0.15, 0.16, 0.44), (0.1 * sx, 0, 0.74), trousers)
        add_part(parts, f"shin.{side}", (0.13, 0.14, 0.42), (0.1 * sx, 0, 0.31), trousers)
        add_part(parts, f"foot.{side}", (0.13, 0.26, 0.08), (0.1 * sx, -0.06, 0.04), hair)
    join_and_skin(parts, arm, "body")

    # Attach point for weapons: an empty parented to the right hand bone, aligned with the character
    # (so weapon models are authored in character space: grip at origin, blade pointing forward/up).
    bpy.ops.object.empty_add(type="PLAIN_AXES", location=(-0.27, 0, 0.92))
    attach = bpy.context.active_object
    attach.name = "attach_hand_R"
    attach.parent = arm
    attach.parent_type = "BONE"
    attach.parent_bone = "hand.R"
    attach.matrix_world = attach.matrix_world.copy()
    attach.location = (0, 0, 0)
    bpy.context.view_layer.update()
    # Re-align to world after bone parenting.
    from mathutils import Matrix

    attach.matrix_world = Matrix.Translation((-0.27, 0, 0.92))

    # Actions (positive X rotation on a downward bone swings it backwards, i.e. toward +Y)
    L = 1
    key_action(arm, "idle", 48, {
        1: {"chest": (0, 0, 0), "upper_arm.L": (0, 0, 4), "upper_arm.R": (0, 0, -4)},
        25: {"chest": (3, 0, 0), "upper_arm.L": (0, 0, 6), "upper_arm.R": (0, 0, -6)},
        49: {"chest": (0, 0, 0), "upper_arm.L": (0, 0, 4), "upper_arm.R": (0, 0, -4)},
    })
    reset_pose(arm)
    w = 28
    key_action(arm, "walk", 24, {
        1: {"thigh.L": (-w, 0, 0), "thigh.R": (w, 0, 0), "shin.L": (0, 0, 0), "shin.R": (25, 0, 0), "upper_arm.L": (w * 0.8, 0, 4), "upper_arm.R": (-w * 0.8, 0, -4)},
        13: {"thigh.L": (w, 0, 0), "thigh.R": (-w, 0, 0), "shin.L": (25, 0, 0), "shin.R": (0, 0, 0), "upper_arm.L": (-w * 0.8, 0, 4), "upper_arm.R": (w * 0.8, 0, -4)},
        25: {"thigh.L": (-w, 0, 0), "thigh.R": (w, 0, 0), "shin.L": (0, 0, 0), "shin.R": (25, 0, 0), "upper_arm.L": (w * 0.8, 0, 4), "upper_arm.R": (-w * 0.8, 0, -4)},
    })
    reset_pose(arm)
    r = 50
    key_action(arm, "run", 14, {
        1: {"spine": (-12, 0, 0), "thigh.L": (-r, 0, 0), "thigh.R": (r, 0, 0), "shin.L": (10, 0, 0), "shin.R": (60, 0, 0), "upper_arm.L": (r, 0, 6), "upper_arm.R": (-r, 0, -6), "forearm.L": (-40, 0, 0), "forearm.R": (-40, 0, 0)},
        8: {"spine": (-12, 0, 0), "thigh.L": (r, 0, 0), "thigh.R": (-r, 0, 0), "shin.L": (60, 0, 0), "shin.R": (10, 0, 0), "upper_arm.L": (-r, 0, 6), "upper_arm.R": (r, 0, -6), "forearm.L": (-40, 0, 0), "forearm.R": (-40, 0, 0)},
        15: {"spine": (-12, 0, 0), "thigh.L": (-r, 0, 0), "thigh.R": (r, 0, 0), "shin.L": (10, 0, 0), "shin.R": (60, 0, 0), "upper_arm.L": (r, 0, 6), "upper_arm.R": (-r, 0, -6), "forearm.L": (-40, 0, 0), "forearm.R": (-40, 0, 0)},
    })
    reset_pose(arm)
    key_action(arm, "attack", 14, {
        1: {"chest": (0, 0, 0), "upper_arm.R": (0, 0, 0), "forearm.R": (0, 0, 0)},
        5: {"chest": (0, 0, 25), "upper_arm.R": (-150, 0, -20), "forearm.R": (-30, 0, 0)},
        9: {"chest": (0, 0, -20), "upper_arm.R": (-60, 0, 10), "forearm.R": (-10, 0, 0)},
        15: {"chest": (0, 0, 0), "upper_arm.R": (0, 0, 0), "forearm.R": (0, 0, 0)},
    })
    reset_pose(arm)
    key_action(arm, "die", 24, {
        1: {"hips": (0, 0, 0), "thigh.L": (0, 0, 0), "thigh.R": (0, 0, 0)},
        10: {"hips": (25, 0, 0), "thigh.L": (-30, 0, 0), "thigh.R": (-20, 0, 0)},
        20: {"hips": (85, 0, 0), "thigh.L": (-10, 0, 0), "thigh.R": (-5, 0, 0)},
        25: {"hips": (90, 0, 0), "thigh.L": (0, 0, 0), "thigh.R": (0, 0, 0)},
    }, loop=False)
    reset_pose(arm)
    # Hips location keys for die (drop to the ground) are added on the same action.
    act = bpy.data.actions["die"]
    arm.animation_data.action = act
    bpy.ops.object.mode_set(mode="POSE")
    pb = arm.pose.bones["hips"]
    for f, y in ((1, 0.0), (20, -0.6), (25, -0.78)):
        pb.location = (0, y, 0)  # bone-local Y = along the bone (up), so -Y lowers the body
        pb.keyframe_insert("location", frame=f)
    bpy.ops.object.mode_set(mode="OBJECT")
    arm.animation_data.action = None
    reset_pose(arm)


# ------------------------------------------------------------------------------------------ quadruped


def quadruped(kind):
    reset()
    if kind == "boar":
        body_c, dark = material("boar_hide", (0.36, 0.26, 0.2)), material("boar_dark", (0.16, 0.12, 0.1))
        L, H, W = 1.2, 0.55, 0.5  # body length, leg height, width
    else:
        body_c, dark = material("wolf_fur", (0.5, 0.5, 0.52)), material("wolf_dark", (0.2, 0.2, 0.22))
        L, H, W = 1.3, 0.7, 0.38
    hb = H + 0.25
    bones = [
        ("body", (0, L / 2, hb), (0, -L / 2, hb), None),
        ("head", (0, -L / 2, hb), (0, -L / 2 - 0.35, hb), "body"),
    ]
    for name, x, y in (("leg.FL", W / 2 - 0.08, -L / 2 + 0.15), ("leg.FR", -W / 2 + 0.08, -L / 2 + 0.15), ("leg.BL", W / 2 - 0.08, L / 2 - 0.15), ("leg.BR", -W / 2 + 0.08, L / 2 - 0.15)):
        bones.append((name, (x, y, H), (x, y, 0.02), "body"))
    arm = make_armature("rig", bones)
    parts = []
    add_part(parts, "body", (W, L, 0.5 if kind == "boar" else 0.36), (0, 0, hb), body_c)
    add_part(parts, "head", (W * 0.8, 0.4, 0.34), (0, -L / 2 - 0.18, hb + 0.02), body_c)
    add_part(parts, "head", (W * 0.4, 0.14, 0.16), (0, -L / 2 - 0.42, hb - 0.06), dark)
    if kind == "wolf":
        for sx in (1, -1):
            add_part(parts, "head", (0.07, 0.05, 0.14), (0.1 * sx, -L / 2 - 0.12, hb + 0.24), dark)
        add_part(parts, "body", (0.08, 0.5, 0.08), (0, L / 2 + 0.22, hb + 0.05), body_c)
    else:
        for sx in (1, -1):
            add_part(parts, "head", (0.04, 0.12, 0.04), (0.12 * sx, -L / 2 - 0.42, hb - 0.02), material("tusk", (0.9, 0.88, 0.8)))
    for name in ("leg.FL", "leg.FR", "leg.BL", "leg.BR"):
        b = [x for x in bones if x[0] == name][0]
        add_part(parts, name, (0.13, 0.13, H), (b[1][0], b[1][1], H / 2), dark)
    join_and_skin(parts, arm, "body_mesh")
    s = 30 if kind == "boar" else 40
    key_action(arm, "idle", 48, {1: {"head": (0, 0, 0)}, 25: {"head": (8, 0, 0)}, 49: {"head": (0, 0, 0)}})
    reset_pose(arm)
    for name, n, amp in (("walk", 20, s), ("run", 12, s * 1.4)):
        key_action(arm, name, n, {
            1: {"leg.FL": (amp, 0, 0), "leg.BR": (amp, 0, 0), "leg.FR": (-amp, 0, 0), "leg.BL": (-amp, 0, 0)},
            n // 2 + 1: {"leg.FL": (-amp, 0, 0), "leg.BR": (-amp, 0, 0), "leg.FR": (amp, 0, 0), "leg.BL": (amp, 0, 0)},
            n + 1: {"leg.FL": (amp, 0, 0), "leg.BR": (amp, 0, 0), "leg.FR": (-amp, 0, 0), "leg.BL": (-amp, 0, 0)},
        })
        reset_pose(arm)
    key_action(arm, "attack", 14, {1: {"head": (0, 0, 0), "body": (0, 0, 0)}, 6: {"head": (-25, 0, 0), "body": (-8, 0, 0)}, 10: {"head": (20, 0, 0), "body": (6, 0, 0)}, 15: {"head": (0, 0, 0), "body": (0, 0, 0)}})
    reset_pose(arm)
    key_action(arm, "die", 24, {1: {"body": (0, 0, 0)}, 15: {"body": (0, 80, 0)}, 25: {"body": (0, 90, 0)}}, loop=False)
    reset_pose(arm)


def dummy():
    reset()
    straw = material("straw", (0.78, 0.66, 0.35))
    wood = material("wood", (0.4, 0.26, 0.16))
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.08, depth=1.9, location=(0, 0, 0.95))
    bpy.context.active_object.data.materials.append(wood)
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.25, depth=0.8, location=(0, 0, 1.25))
    bpy.context.active_object.data.materials.append(straw)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=6, radius=0.18, location=(0, 0, 1.82))
    bpy.context.active_object.data.materials.append(straw)
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1.5))
    o = bpy.context.active_object
    o.scale = (1.1, 0.08, 0.08)
    o.data.materials.append(wood)


# ------------------------------------------------------------------------------------------ weapons


def weapon(kind):
    """Authored in character space at the grip: blade along -Y (forward) and up (+Z)."""
    reset()
    wood = material("wood", (0.4, 0.26, 0.16))
    bronze = material("bronze", (0.72, 0.52, 0.25), 0.4)
    paper = material("fan_paper", (0.92, 0.88, 0.76))
    red = material("lacquer_red", (0.6, 0.16, 0.12))

    def part(size, loc, mat, rot=(0, 0, 0)):
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
        o = bpy.context.active_object
        o.scale = size
        o.data.materials.append(mat)

    if kind == "sword":
        part((0.04, 0.04, 0.18), (0, 0, 0), red)  # grip
        part((0.16, 0.05, 0.03), (0, 0, 0.1), bronze)  # guard
        part((0.09, 0.03, 0.95), (0, 0, 0.58), bronze)  # blade
    elif kind == "spear":
        part((0.05, 0.05, 1.9), (0, 0, 0.35), wood)
        part((0.06, 0.02, 0.24), (0, 0, 1.4), bronze)
        part((0.08, 0.03, 0.04), (0, 0, 1.27), red)
    elif kind == "crossbow":
        part((0.05, 0.6, 0.06), (0, -0.22, 0.05), wood)  # stock
        part((0.62, 0.04, 0.04), (0, -0.46, 0.08), wood)  # bow arms
        part((0.03, 0.04, 0.12), (0, 0.02, -0.04), bronze)  # trigger
    elif kind == "fan":
        part((0.03, 0.02, 0.2), (0, 0, 0), wood)
        for i in range(-3, 4):
            a = math.radians(i * 12)
            part((0.13, 0.006, 0.3), (math.sin(a) * 0.18, 0, 0.12 + math.cos(a) * 0.18), paper, (0, a, 0))

    # Held mostly upright, tipped 25° forward: pointing at the camera would foreshorten it to nothing from the
    # isometric view.
    bpy.ops.object.select_all(action="SELECT")
    bpy.context.view_layer.objects.active = bpy.context.selected_objects[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.rotation_euler = (math.radians(25), 0, 0)
    bpy.ops.object.transform_apply(rotation=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out = os.path.abspath(argv[0] if argv else "apps/client/public/assets")
    humanoid()
    export(os.path.join(out, "characters", "humanoid.glb"), export_animations=True, export_animation_mode="NLA_TRACKS", export_skins=True)
    for kind in ("boar", "wolf"):
        quadruped(kind)
        export(os.path.join(out, "monsters", f"{kind}.glb"), export_animations=True, export_animation_mode="NLA_TRACKS", export_skins=True)
    dummy()
    export(os.path.join(out, "monsters", "dummy.glb"), export_animations=False)
    for kind in ("sword", "spear", "crossbow", "fan"):
        weapon(kind)
        export(os.path.join(out, "weapons", f"{kind}.glb"), export_animations=False)


if __name__ == "__main__":
    main()
