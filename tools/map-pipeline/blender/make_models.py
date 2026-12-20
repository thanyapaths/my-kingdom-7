"""
The procedural training dummy, plus the old placeholder models (GAME_SPEC 2.5) with idle / walk / run / attack / die actions.

    python make_models.py -- <out_dir> [--placeholders]        (bpy module)   or
    blender -b --python make_models.py -- <out_dir> [--placeholders]

Writes <out_dir>/monsters/dummy.glb. The boar and wolf come from import_monsters.py, characters and weapons from
the KayKit packs (tools/map-pipeline/src/kaykit.ts); --placeholders still writes the old procedural humanoids
(characters/{humanoid,soldier,scholar,bandit}.glb), boar, wolf and weapons, which the game no longer uses.
Blender convention here: the model faces -Y (which is +Z in glTF / the game).
"""
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mk7_blender import material, reset  # noqa: E402
from mk7_characters import build_outfit  # noqa: E402
from mk7_mesh import MeshBuilder, Ring, along, blend  # noqa: E402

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


def humanoid(style="hero"):
    reset()
    arm = make_armature("rig", HUMANOID_BONES)
    build_outfit(style, arm)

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
        hide, dark = material("boar_hide", (0.36, 0.26, 0.2)), material("boar_dark", (0.16, 0.12, 0.1))
        L, H, W = 1.2, 0.55, 0.5  # body length, leg height, width
    else:
        hide, dark = material("wolf_fur", (0.55, 0.54, 0.52)), material("wolf_dark", (0.22, 0.21, 0.22))
        L, H, W = 1.3, 0.7, 0.38
    ink = material("ink_eye", (0.04, 0.03, 0.03))
    pale = material("tusk", (0.9, 0.87, 0.78))
    hb = H + 0.25
    bones = [
        ("body", (0, L / 2, hb), (0, -L / 2, hb), None),
        ("head", (0, -L / 2, hb), (0, -L / 2 - 0.35, hb), "body"),
    ]
    legs = {}
    for name, x, y in (("leg.FL", W / 2 - 0.08, -L / 2 + 0.15), ("leg.FR", -W / 2 + 0.08, -L / 2 + 0.15), ("leg.BL", W / 2 - 0.08, L / 2 - 0.15), ("leg.BR", -W / 2 + 0.08, L / 2 - 0.15)):
        bones.append((name, (x, y, H), (x, y, 0.02), "body"))
        legs[name] = (x, y)
    arm = make_armature("rig", bones)
    b = MeshBuilder()

    def bw(y):  # body → head along the spine (front is -Y)
        return along([(L / 2 - 0.02, "body"), (L / 2 + 0.14, "head")], -y)

    if kind == "boar":
        # (y, z, half-width, half-height): heavy shoulders, sloping back, long wedge head ending in a snout disc
        # (y, z, half-width, half-height): heavy shoulders, sloping back, a short wedge head ending in a snout disc
        prof = [(0.66, 0.02, 0.12, 0.13), (0.58, 0.03, 0.25, 0.26), (0.38, 0.05, 0.31, 0.32), (0.05, 0.08, 0.33, 0.35),
                (-0.28, 0.12, 0.33, 0.38), (-0.46, 0.08, 0.28, 0.33), (-0.58, -0.01, 0.21, 0.24), (-0.72, -0.08, 0.16, 0.17),
                (-0.84, -0.12, 0.11, 0.11), (-0.88, -0.13, 0.09, 0.085)]
        b.loft([Ring((0, y, hb + z), rx, rz, bw(y)) for y, z, rx, rz in prof], hide, segs=14)
        # bristle mane: a dark, ragged crest from the nape along the spine
        b.loft([Ring((0, y, hb + z + rz * 0.92), 0.05, 0.09 + 0.05 * (k % 2), bw(y)) for k, (y, z, rx, rz) in enumerate(
            [(0.45, 0.05, 0, 0.32), (0.2, 0.07, 0, 0.34), (-0.05, 0.09, 0, 0.36), (-0.28, 0.12, 0, 0.38), (-0.45, 0.08, 0, 0.33),
             (-0.56, 0.0, 0, 0.25)])], dark, segs=6, smooth=False)
        b.loft([Ring((0, -0.87, hb - 0.13), 0.08, 0.075, {"head": 1}), Ring((0, -0.92, hb - 0.13), 0.075, 0.07, {"head": 1})],
               dark, segs=12)  # snout disc
        for sx in (1, -1):
            b.loft([Ring((0.08 * sx, -0.82, hb - 0.17), 0.018, 0.018, {"head": 1}),
                    Ring((0.12 * sx, -0.88, hb - 0.09), 0.014, 0.014, {"head": 1}),
                    Ring((0.12 * sx, -0.84, hb - 0.01), 0.004, 0.004, {"head": 1})], pale, segs=6)  # tusks
            b.loft([Ring((0.12 * sx, -0.54, hb + 0.17), 0.07, 0.025, {"head": 1}),
                    Ring((0.2 * sx, -0.5, hb + 0.32), 0.005, 0.005, {"head": 1})], dark, segs=6, smooth=False)  # ears
            b.ellipsoid((0.13 * sx, -0.7, hb + 0.03), (0.02, 0.014, 0.018), ink, {"head": 1}, segs=8, rings=4)
        b.strip([(0, 0.64, hb + 0.08), (0, 0.72, hb - 0.02), (0, 0.74, hb - 0.2)], [0.03, 0.025, 0.04], (1, 0, 0), dark,
                {"body": 1})
        thick, foot = 0.075, 0.055
    else:
        prof = [(0.7, 0.05, 0.08, 0.09), (0.6, 0.04, 0.14, 0.17), (0.35, 0.0, 0.14, 0.15), (0.05, 0.02, 0.15, 0.19),
                (-0.28, 0.04, 0.17, 0.25), (-0.5, 0.1, 0.15, 0.22), (-0.62, 0.2, 0.13, 0.16), (-0.72, 0.25, 0.13, 0.13),
                (-0.82, 0.23, 0.1, 0.1), (-0.94, 0.19, 0.06, 0.06), (-1.04, 0.17, 0.035, 0.035)]
        ruff = lambda d: 1.0 + 0.1 * max(0.0, d.z) ** 4  # noqa: E731
        b.loft([Ring((0, y, hb + z), rx, rz, bw(y), fn=ruff if -0.7 < y < 0.0 else None) for y, z, rx, rz in prof],
               hide, segs=14)
        for sx in (1, -1):
            b.loft([Ring((0.07 * sx, -0.74, hb + 0.33), 0.04, 0.025, {"head": 1}),
                    Ring((0.09 * sx, -0.72, hb + 0.46), 0.004, 0.004, {"head": 1})], dark, segs=6, smooth=False)  # ears
            b.ellipsoid((0.075 * sx, -0.86, hb + 0.28), (0.016, 0.01, 0.012), ink, {"head": 1}, segs=8, rings=4)
        b.ellipsoid((0, -1.06, hb + 0.18), (0.025, 0.02, 0.02), ink, {"head": 1}, segs=8, rings=4)  # nose
        # bushy tail hanging back and down
        b.loft([Ring((0, 0.68, hb + 0.06), 0.04, 0.04, {"body": 1}), Ring((0, 0.82, hb - 0.02), 0.07, 0.07, {"body": 1}),
                Ring((0, 0.92, hb - 0.2), 0.065, 0.065, {"body": 1}), Ring((0, 0.96, hb - 0.38), 0.02, 0.02, {"body": 1})],
               dark, segs=10)
        thick, foot = 0.06, 0.045
    for name, (x, y) in legs.items():
        front = "F" in name
        top = thick * (1.6 if front else 1.9)
        b.loft([Ring((x * 1.05, y, hb - 0.05), top, top * 1.2, blend(("body", 0.6), (name, 0.4))),
                Ring((x, y, H - 0.05), thick * 1.1, thick * 1.2, {name: 1}),
                Ring((x, y, H * 0.45), thick * 0.75, thick * 0.8, {name: 1}),
                Ring((x, y - 0.01, 0.07), foot, foot * 1.1, {name: 1})], hide, segs=10, cap0=False, cap1=False)
        b.loft([Ring((x, y - 0.01, 0.08), foot, foot * 1.1, {name: 1}), Ring((x, y - 0.025, 0.0), foot * 1.1, foot * 1.25, {name: 1})],
               dark, segs=10)
    body = b.build("body_mesh")
    body.parent = arm
    body.modifiers.new("Armature", "ARMATURE").object = arm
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
    """Straw training dummy on a cross-shaped post, with a painted sack head."""
    reset()
    straw = material("straw", (0.8, 0.68, 0.38))
    wood = material("wood", (0.4, 0.26, 0.16))
    rope = material("rope", (0.55, 0.42, 0.25))
    ink = material("ink_eye", (0.04, 0.03, 0.03))
    sack = material("sack", (0.86, 0.8, 0.66))
    b = MeshBuilder()
    b.loft([Ring((0, 0, 0.0), 0.075, 0.075), Ring((0, 0, 1.95), 0.06, 0.06)], wood, segs=8, smooth=False)
    for a in range(4):  # base struts
        ang = a * math.pi / 2 + math.pi / 4
        b.box((math.cos(ang) * 0.22, math.sin(ang) * 0.22, 0.06), (0.5, 0.07, 0.07), wood, rot=(0, 0.25, ang))
    # straw body: a fat bundle bound with rope
    prof = [(0.75, 0.16), (0.85, 0.24), (1.05, 0.27), (1.3, 0.26), (1.5, 0.24), (1.6, 0.14)]
    shag = lambda d: 1.0 + 0.04 * math.sin(math.atan2(d.y, d.x) * 9)  # noqa: E731 (uneven straw)
    b.loft([Ring((0, 0, z), r, r * 0.85, fn=shag) for z, r in prof], straw, segs=18)
    for z, r in ((0.92, 0.258), (1.4, 0.258)):
        b.loft([Ring((0, 0, z - 0.03), r, r * 0.87), Ring((0, 0, z + 0.03), r, r * 0.87)], rope, segs=18, cap0=False, cap1=False)
    # arms: a crossbar wrapped in straw
    b.loft([Ring((x, 0, 1.45), 0.07, 0.07) for x in (-0.6, -0.5, 0.5, 0.6)], straw, segs=10)
    b.loft([Ring((x, 0, 1.45), 0.025, 0.025) for x in (-0.68, 0.68)], wood, segs=6)
    # sack head with a painted target face
    b.ellipsoid((0, 0, 1.78), (0.15, 0.14, 0.16), sack, segs=12, rings=7)
    b.loft([Ring((0, 0, 1.88), 0.05, 0.05), Ring((0, 0, 1.98), 0.03, 0.06)], sack, segs=8)
    b.loft([Ring((0, 0, 1.9), 0.06, 0.06), Ring((0, 0, 1.92), 0.06, 0.06)], rope, segs=8)
    for sx in (1, -1):
        b.box((0.05 * sx, -0.135, 1.8), (0.06, 0.015, 0.014), ink, rot=(0, 0.6 * sx, 0))
        b.box((0.05 * sx, -0.135, 1.8), (0.06, 0.015, 0.014), ink, rot=(0, -0.6 * sx, 0))
    b.loft([Ring((0, -0.152, 1.72), 0.035, 0.008), Ring((0, -0.152, 1.725), 0.035, 0.008)], ink, segs=8)
    b.build("dummy")


# ------------------------------------------------------------------------------------------ weapons


def weapon(kind):
    """Authored in character space at the grip: blade along -Y (forward) and up (+Z)."""
    reset()
    wood = material("wood", (0.4, 0.26, 0.16))
    bronze = material("bronze", (0.72, 0.52, 0.25), 0.4)
    steel = material("steel", (0.74, 0.74, 0.72), 0.35)
    paper = material("fan_paper", (0.93, 0.89, 0.78))
    red = material("lacquer_red", (0.6, 0.16, 0.12))
    ink = material("ink_eye", (0.04, 0.03, 0.03))
    b = MeshBuilder()

    if kind == "sword":  # jian: double-edged, ridged blade, disc guard, tassel on the pommel
        b.loft([Ring((0, 0, -0.12), 0.022, 0.022), Ring((0, 0, 0.08), 0.02, 0.02)], ink, segs=8)
        b.ellipsoid((0, 0, -0.13), (0.03, 0.03, 0.025), bronze, segs=8, rings=4)
        b.loft([Ring((0, 0, 0.08), 0.085, 0.03), Ring((0, 0, 0.12), 0.07, 0.025)], bronze, segs=8, smooth=False)
        b.loft([Ring((0, 0, 0.12), 0.034, 0.008), Ring((0, 0, 0.9), 0.028, 0.007), Ring((0, 0, 0.98), 0.002, 0.002)],
               steel, segs=4, smooth=False, cap0=False)
        b.strip([(0, 0, -0.15), (0.03, 0.03, -0.28), (0.05, 0.04, -0.38)], [0.03, 0.04, 0.05], (0, 1, 0), red)
    elif kind == "spear":
        b.loft([Ring((0, 0, -0.6), 0.022, 0.022), Ring((0, 0, 1.3), 0.02, 0.02)], wood, segs=8)
        b.loft([Ring((0, 0, -0.64), 0.024, 0.024), Ring((0, 0, -0.58), 0.024, 0.024)], bronze, segs=8)
        b.loft([Ring((0, 0, 1.28), 0.03, 0.03), Ring((0, 0, 1.36), 0.022, 0.022)], bronze, segs=8)
        # red horse-hair tassel below the head
        b.loft([Ring((0, 0, z), r, r, fn=lambda d: 1 + 0.15 * math.sin(math.atan2(d.y, d.x) * 7)) for z, r in
                ((1.33, 0.03), (1.29, 0.08), (1.2, 0.07), (1.12, 0.015))], red, segs=14)
        b.loft([Ring((0, 0, 1.36), 0.018, 0.006), Ring((0, 0, 1.44), 0.055, 0.01), Ring((0, 0, 1.62), 0.002, 0.002)],
               steel, segs=4, smooth=False, cap0=True)
    elif kind == "crossbow":
        b.loft([Ring((0, 0.12, 0.0), 0.03, 0.04), Ring((0, -0.1, 0.05), 0.028, 0.035), Ring((0, -0.5, 0.09), 0.024, 0.026)],
               wood, segs=8, smooth=False)
        # curved prod and its string
        pts = [(x, -0.48 + 0.12 * (x / 0.34) ** 2, 0.1) for x in (-0.34, -0.2, -0.08, 0.0, 0.08, 0.2, 0.34)]
        b.loft([Ring(p, 0.018, 0.018) for p in pts], wood, segs=6)
        b.loft([Ring((-0.34, -0.36, 0.1), 0.004, 0.004), Ring((0, 0.0, 0.11), 0.004, 0.004),
                Ring((0.34, -0.36, 0.1), 0.004, 0.004)], ink, segs=4)
        b.box((0, 0.02, -0.02), (0.04, 0.08, 0.08), bronze)  # trigger box
        b.loft([Ring((0, 0.0, 0.13), 0.006, 0.006), Ring((0, -0.5, 0.13), 0.006, 0.006)], bronze, segs=4)  # bolt
        b.loft([Ring((0, -0.5, 0.13), 0.012, 0.012), Ring((0, -0.56, 0.13), 0.001, 0.001)], steel, segs=4)
    elif kind == "fan":  # open folding fan: ribs, a paper arc with an ink band, lacquered guards
        b.loft([Ring((0, 0, -0.06), 0.014, 0.014), Ring((0, 0, 0.05), 0.012, 0.012)], red, segs=6)
        n = 11
        for i in range(n):
            a = math.radians(-70 + 140 * i / (n - 1))
            d = Vector((math.sin(a), 0, math.cos(a)))
            b.loft([Ring(d * 0.03, 0.006, 0.004), Ring(d * 0.32, 0.005, 0.003)], red if i in (0, n - 1) else wood,
                   segs=4)
        for r0, r1, mat in ((0.12, 0.3, paper), (0.27, 0.29, ink)):
            for i in range(n - 1):
                a0 = math.radians(-70 + 140 * i / (n - 1))
                a1 = math.radians(-70 + 140 * (i + 1) / (n - 1))
                fold = 0.012 if i % 2 else -0.012  # pleats: the ink pass outlines every fold
                pts = [Vector((math.sin(a) * r, y, math.cos(a) * r)) for a, r, y in
                       ((a0, r0, 0.0), (a1, r0, 0.0), (a1, r1, fold), (a0, r1, fold))]
                ids = [b.v(p) for p in pts]
                b.f(ids, mat)
                b.f(ids[::-1], mat)
    o = b.build(kind)
    # Held mostly upright, tipped 25° forward: pointing at the camera would foreshorten it to nothing from the
    # isometric view.
    o.rotation_euler = (math.radians(25), 0, 0)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.transform_apply(rotation=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    placeholders = "--placeholders" in argv
    argv = [a for a in argv if a != "--placeholders"]
    out = os.path.abspath(argv[0] if argv else "apps/client/public/assets")
    if placeholders:
        for style, file in (("hero", "humanoid"), ("soldier", "soldier"), ("scholar", "scholar"), ("bandit", "bandit")):
            humanoid(style)
            export(os.path.join(out, "characters", f"{file}.glb"), export_animations=True, export_animation_mode="NLA_TRACKS", export_skins=True)
    if placeholders:  # the boar and wolf now come from CC0 packs (import_monsters.py)
        for kind in ("boar", "wolf"):
            quadruped(kind)
            export(os.path.join(out, "monsters", f"{kind}.glb"), export_animations=True, export_animation_mode="NLA_TRACKS", export_skins=True)
    dummy()
    export(os.path.join(out, "monsters", "dummy.glb"), export_animations=False)
    if placeholders:
        for kind in ("sword", "spear", "crossbow", "fan"):
            weapon(kind)
            export(os.path.join(out, "weapons", f"{kind}.glb"), export_animations=False)


if __name__ == "__main__":
    main()
