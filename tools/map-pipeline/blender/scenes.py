"""Procedural zone scenes. Coordinates are game coordinates (x east, z south, y up).

Gameplay geometry and looks are kept apart:
  * the simple boxes, wall segments, trunks and rocks that drive the navgrid stay exactly where they were, but
    are marked mk7_helper so the client never sees them (navgrids and spawns do not change with the art);
  * the visible models (mk7_props) are placed on top of them and merged into one `zone_props` mesh per zone.
"""
import math
import random

import mk7_props as P
from mk7_blender import (
    box,
    collection,
    marker,
    plane,
    reset,
    rock,
    standard_materials,
    tree,
    wall,
)
from mk7_mesh import MeshBuilder, place


def _colls():
    return {n: collection(n) for n in ("terrain", "buildings", "props", "nav", "markers")}


class Dresser:
    """Collects the visible props of one zone (in game coordinates) and builds them as a single mesh."""

    def __init__(self, seed):
        self.b = MeshBuilder()
        self.m = P.mats()
        self.rng = random.Random(seed)

    def put(self, piece, x, z, rot_y=0.0, s=1.0):
        self.b.append(piece, place(x, -z, 0.0, rot_y, s))

    def build(self, coll):
        return self.b.build("zone_props", coll)


def hide(obj):
    """Footprint that only feeds the navgrid: stripped from the client .glb by the map pipeline."""
    obj["mk7_helper"] = True
    return obj


def nav_tree(name, coll, x, z, dz, rng, scale=1.0, kind=None):
    m = standard_materials()
    tree(name, coll, x, z, m["wood"], m["leaves"], scale)
    import bpy

    hide(bpy.data.objects[f"{name}_trunk"])
    bpy.data.objects.remove(bpy.data.objects[f"{name}_crown"])
    kind = kind or ("pine" if rng.random() < 0.55 else "broad")
    piece = P.pine(rng, scale, dz.m) if kind == "pine" else P.broadleaf(rng, scale, dz.m)
    dz.put(piece, x, z, rng.uniform(0, math.tau))


def nav_rock(name, coll, x, z, dz, rng, size=1.2):
    m = standard_materials()
    hide(rock(name, coll, x, z, m["stone"], size))
    dz.put(P.scholar_rock(rng, size, dz.m), x, z, rng.uniform(0, math.tau))


def nav_palisade(name, coll, x0, z0, x1, z1, dz, height=2.5):
    m = standard_materials()
    hide(wall(name, coll, x0, z0, x1, z1, m["palisade"], height=height))
    length = math.hypot(x1 - x0, z1 - z0)
    dz.put(P.palisade(length, height, dz.rng, dz.m), (x0 + x1) / 2, (z0 + z1) / 2, math.atan2(-(z1 - z0), x1 - x0))


def test_plain():
    reset()
    c = _colls()
    m = standard_materials()
    dz = Dresser(3)
    plane("ground", c["terrain"], 60, 60, (0, 0), m["grass"], mk7_nav="walkable")
    plane("river_west", c["terrain"], 27, 5, (-16.5, -14), m["water"], y=0.02, mk7_area="water")
    plane("river_east", c["terrain"], 27, 5, (16.5, -14), m["water"], y=0.02, mk7_area="water")
    for i, (x, z, rot) in enumerate([(-12, 8, 0.0), (10, 10, math.pi / 2), (14, -4, 0.3)]):
        hide(box(f"house_{i}", c["buildings"], (6, 3, 4), (x, z), m["earth"], rot_y=rot, mk7_nav="block"))
        dz.put(P.house(6, 4, m=dz.m), x, z, rot)
    hide(box("wall_south", c["buildings"], (20, 3, 1), (0, 22), m["earth"], mk7_nav="block"))
    dz.put(P.earth_wall(20, 3, 1, dz.m), 0, 22)
    for i, (x, z) in enumerate([(-22, 20), (-20, -2), (-5, -22), (8, -20), (22, 2), (24, 18), (-25, -22)]):
        nav_tree(f"tree_{i}", c["props"], x, z, dz, dz.rng)
    dz.put(P.grass_tufts((-29, -29, 29, 29), 160, dz.rng, avoid=lambda x, y: abs(y - 14) < 3.5, m=dz.m), 0, 0)
    dz.build(c["props"])
    plane("safe_zone_spawn", c["nav"], 10, 10, (0, 0), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    marker("spawn_main", c["markers"], 0, 0, mk7_marker="spawn")
    marker("npc_drill_instructor", c["markers"], 3, 3, mk7_marker="npc", mk7_npc_id="drill_instructor")
    marker("portal_changan", c["markers"], 0, -27, mk7_marker="portal", mk7_target_zone="changan_outskirts", mk7_radius=2.5)


def changan_outskirts():
    """Season 1 starting zone: the recruit training camp outside Chang'an (GAME_SPEC 4.3.1)."""
    reset()
    rnd = random.Random(7)
    c = _colls()
    m = standard_materials()
    dz = Dresser(11)
    plane("ground", c["terrain"], 130, 130, (0, 0), m["grass"], mk7_nav="walkable")
    plane("meadow_west", c["terrain"], 30, 26, (-32, 18), m["meadow"], y=0.01)
    plane("road_north", c["terrain"], 5, 32, (0, 14), m["dirt"], y=0.015)
    plane("road_east", c["terrain"], 30, 4, (20, 22), m["dirt"], y=0.015)
    # River west→east with two fords (x -38..-32 and 14..20).
    for i, (x0, x1) in enumerate([(-65, -38), (-32, 14), (20, 65)]):
        plane(f"river_{i}", c["terrain"], x1 - x0, 5, ((x0 + x1) / 2, -3.5), m["water"], y=0.03, mk7_area="water")
    # bank stones along the river
    for i in range(40):
        x = dz.rng.uniform(-64, 64)
        if -38 < x < -32 or 14 < x < 20:
            continue
        zb = -3.5 + dz.rng.choice((-2.7, 2.7)) + dz.rng.uniform(-0.3, 0.3)
        dz.put(P.scholar_rock(dz.rng, dz.rng.uniform(0.25, 0.5), dz.m), x, zb, dz.rng.uniform(0, math.tau))

    # Training camp palisade: x -16..16, z 30..54, gate in the north wall.
    nav_palisade("palisade_n_w", c["buildings"], -16, 30, -4, 30, dz)
    nav_palisade("palisade_n_e", c["buildings"], 4, 30, 16, 30, dz)
    nav_palisade("palisade_s", c["buildings"], -16, 54, 16, 54, dz)
    nav_palisade("palisade_w", c["buildings"], -16, 30, -16, 54, dz)
    nav_palisade("palisade_e", c["buildings"], 16, 30, 16, 54, dz)
    for i, x in enumerate([-4.6, 4.6]):
        hide(box(f"gate_tower_{i}", c["buildings"], (1.6, 5, 1.6), (x, 30), m["wood"], mk7_nav="block"))
        dz.put(P.watchtower(1.6, 5.6, dz.m), x, 30)
    dz.put(P.gate_arch(9.2, 4.6, dz.m), 0, 30)
    for i, (x, z) in enumerate([(-11, 50), (-5, 50), (5, 50), (11, 50)]):
        hide(box(f"tent_{i}", c["buildings"], (4, 2.2, 3), (x, z), m["canvas"], mk7_nav="block"))
        dz.put(P.tent(4, 3, 2.2, dz.m), x, z)
    hide(box("command_tent", c["buildings"], (6, 3, 4), (-11, 36), m["red"], mk7_nav="block"))
    dz.put(P.pavilion_tent(6, 4, 4.4, dz.m), -11, 36)
    hide(box("weapon_rack", c["props"], (3, 1.4, 0.6), (9, 36), m["wood"], mk7_nav="block"))
    dz.put(P.weapon_rack(3, dz.m), 9, 36)
    dz.put(P.banner_pole(5.5, dz.m), 0, 42.5)
    plane("safe_zone_camp", c["nav"], 32, 24, (0, 42), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)

    # Trial ground of the six schools (east)
    plane("trial_floor", c["terrain"], 22, 16, (41, 24), m["stone"], y=0.02)
    for i, x in enumerate([33, 36, 39, 42, 45, 48]):
        hide(box(f"school_pillar_{i}", c["buildings"], (0.8, 3.2, 0.8), (x + 1.2, 16), m["red"], mk7_nav="block"))
        dz.put(P.school_pillar(dz.m, "red" if i % 2 else None), x + 1.2, 16)
    plane("safe_zone_trial", c["nav"], 22, 6, (41, 18), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    marker("area_trial_ground", c["markers"], 41, 24, mk7_marker="area", mk7_radius=12)

    # Farmhouses along the road
    for i, (x, z, rot) in enumerate([(9, 8, 0.0), (-9, 12, 0.0), (12, 16, math.pi / 2)]):
        hide(box(f"farmhouse_{i}", c["buildings"], (6, 3, 4.5), (x, z), m["earth"], rot_y=rot, mk7_nav="block"))
        dz.put(P.house(6, 4.5, m=dz.m), x, z, rot)

    # Bandit woods (north-west) and wolf hollow (north-east)
    for i in range(26):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(6, 22)
        x, z = -26 + math.cos(ang) * r, -32 + math.sin(ang) * r
        nav_tree(f"woods_tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.9, 1.3), kind="pine" if i % 3 else "broad")
    for i in range(3):
        hide(box(f"bandit_hut_{i}", c["buildings"], (4, 2.4, 3), (-30 + i * 6, -44), m["wood"], mk7_nav="block"))
        dz.put(P.hut(4, 3, 2.6, dz.rng, dz.m), -30 + i * 6, -44)
    for i in range(16):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(13, 20)
        nav_rock(f"hollow_rock_{i}", c["props"], 30 + math.cos(ang) * r, -34 + math.sin(ang) * r, dz, dz.rng, rnd.uniform(0.9, 1.8))
    for i in range(18):
        x, z = rnd.uniform(-60, 60), rnd.uniform(-60, 60)
        if abs(x) < 22 and 24 < z < 60:
            continue  # keep the camp clear
        if 28 < x < 54 and 12 < z < 36:
            continue  # keep the trial ground clear
        if -5 < z < 0:
            continue  # not in the river
        nav_tree(f"tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.8, 1.2))

    def busy(x, y):  # Blender (x, y) = game (x, -z)
        z = -y
        return (abs(x) < 17 and 29 < z < 55) or (29 < x < 53 and 15 < z < 33) or -6.5 < z < -0.5 or (abs(x) < 3 and -2 < z < 31) \
            or (4 < x < 36 and 19.5 < z < 24.5)

    dz.put(P.grass_tufts((-63, -63, 63, 63), 700, dz.rng, avoid=busy, m=dz.m), 0, 0)
    dz.build(c["props"])

    marker("spawn_camp", c["markers"], 0, 46, mk7_marker="spawn")
    marker("npc_drill_instructor", c["markers"], 3, 40, mk7_marker="npc", mk7_npc_id="drill_instructor")
    marker("npc_camp_merchant", c["markers"], -6, 41, mk7_marker="npc", mk7_npc_id="camp_merchant")
    # phase 5: equipment — the camp blacksmith (enhance / craft / refine / dismantle).
    marker("npc_camp_blacksmith", c["markers"], -10, 44, mk7_marker="npc", mk7_npc_id="camp_blacksmith")
    for i, school in enumerate(["strategist", "mohist", "taoist", "confucian", "legalist", "assassin"]):
        marker(f"npc_master_{school}", c["markers"], 33 + i * 3, 18, mk7_marker="npc", mk7_npc_id=f"master_{school}")


def graduation_camp():
    """Short solo dungeon for the graduation battle (GAME_SPEC 4.3.1 Lv 10)."""
    reset()
    c = _colls()
    m = standard_materials()
    dz = Dresser(5)
    plane("ground", c["terrain"], 44, 44, (0, 0), m["dirt"], mk7_nav="walkable")
    nav_palisade("stockade_n", c["buildings"], -21, -21, 21, -21, dz, height=3.2)
    nav_palisade("stockade_s", c["buildings"], -21, 21, 21, 21, dz, height=3.2)
    nav_palisade("stockade_w", c["buildings"], -21, -21, -21, 21, dz, height=3.2)
    nav_palisade("stockade_e", c["buildings"], 21, -21, 21, 21, dz, height=3.2)
    for i, (x, z) in enumerate([(-12, -14), (12, -14), (-14, 2), (14, 2)]):
        hide(box(f"bandit_tent_{i}", c["buildings"], (4, 2.4, 3.5), (x, z), m["canvas"], mk7_nav="block"))
        dz.put(P.tent(4, 3.5, 2.4, dz.m), x, z)
    hide(box("chief_banner", c["buildings"], (0.4, 5, 0.4), (0, -15), m["red"], mk7_nav="block"))
    dz.put(P.banner_pole(5, dz.m), 0, -15)
    for i in range(10):
        x, z = dz.rng.uniform(-18, 18), dz.rng.uniform(-18, 18)
        if abs(x) < 4 or abs(z - 2) < 4:
            continue
        dz.put(P.scholar_rock(dz.rng, dz.rng.uniform(0.3, 0.6), dz.m), x, z, dz.rng.uniform(0, math.tau))
    dz.build(c["props"])
    marker("spawn_entry", c["markers"], 0, 16, mk7_marker="spawn")


SCENES = {"test_plain": test_plain, "changan_outskirts": changan_outskirts, "graduation_camp": graduation_camp}
