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
from mk7_kaykit import Kit
from mk7_mesh import MeshBuilder, place


def _colls():
    return {n: collection(n) for n in ("terrain", "buildings", "props", "nav", "markers")}


# Heights in metres for the small props (characters are ~2 m tall).
CLUTTER_H = {
    "barrel": 1.0,
    "crate_A_big": 0.9,
    "crate_B_big": 0.9,
    "crate_A_small": 0.6,
    "crate_B_small": 0.6,
    "crate_long_A": 0.65,
    "crate_long_B": 0.65,
    "crate_long_C": 0.85,
    "crate_open": 0.85,
    "sack": 0.45,
    "bucket_water": 0.45,
    "bucket_arrows": 0.95,
    "pallet": 0.3,
    "resource_lumber": 0.8,
    "resource_stone": 0.9,
    "wheelbarrow": 0.85,
}
CLUTTER = ("barrel", "barrel", "crate_A_big", "crate_B_small", "sack", "sack", "crate_long_A", "bucket_water")
TREES = ("tree_single_A", "tree_single_B")
ROCKS = ("rock_single_C", "rock_single_E", "rock_single_B", "rock_single_D")


class Dresser:
    """Collects the visible props of one zone (in game coordinates) and builds them as a single mesh.

    Buildings, fences, trees, rocks and clutter are KayKit pieces (mk7_kaykit); the grass tufts stay procedural.
    """

    def __init__(self, seed):
        self.b = MeshBuilder()
        self.m = P.mats()
        self.rng = random.Random(seed)
        self.kit = Kit()

    def put(self, piece, x, z, rot_y=0.0, s=1.0):
        self.b.append(piece, place(x, -z, 0.0, rot_y, s))

    def k(self, name, x, z, rot=0.0, **kw):
        return self.kit.put(name, x, z, rot, **kw)

    def clutter(self, x, z, n, radius, names=CLUTTER):
        """A few small props scattered around a spot (barrels, crates, sacks...)."""
        for _ in range(n):
            a, r = self.rng.uniform(0, math.tau), self.rng.uniform(0, radius)
            name = self.rng.choice(names)
            self.k(name, x + math.cos(a) * r, z + math.sin(a) * r, self.rng.uniform(0, math.tau), h=CLUTTER_H[name])

    def build(self, coll):
        return self.kit.build("zone_props", coll, extra=self.b.build("zone_props_procedural", coll))


def flag(dz, name, x, z, rot, h, y=0.0):
    """KayKit flag scaled to a tall banner pole (thin pole, cloth about half the height)."""
    dz.k(name, x, z, rot, w=0.06 * h / 0.28 * 0.25, d=0.26 * h / 0.28 * 0.45, sy=h / 0.28, y=y, origin=True)


def border(dz, coll, half, depth=16, step=10.0):
    """Frame a square zone: a grass skirt below the walkable ground and a band of forest, hills and mountains
    just outside it. None of it is walkable or a blocker, so the navgrid and the zone bounds stay the same."""
    plane("ground_skirt", coll, 2 * (half + depth), 2 * (half + depth), (0, 0), standard_materials()["grass"], y=-0.06)
    rng = dz.rng
    n = int(2 * (half + depth) / step)
    for i in range(n):
        for j in range(n):
            x = -half - depth + (i + 0.5) * step + rng.uniform(-2, 2)
            z = -half - depth + (j + 0.5) * step + rng.uniform(-2, 2)
            out = max(abs(x), abs(z)) - half  # distance outside the walkable square
            if out < 2.5:
                continue
            r = rng.random()
            if out > 9 and r < 0.2:
                name = rng.choice(("mountain_A_grass_trees", "mountain_B_grass_trees", "mountain_C_grass_trees"))
                dz.k(name, x, z, rng.choice((0, 1, 2)) * math.tau / 3, w=12, d=12, sy=8, y=-0.3)
            elif r < 0.85:
                name = rng.choice(("trees_A_large", "trees_A_medium", "trees_A_small"))
                dz.k(name, x, z, rng.uniform(0, math.tau), w=10, d=10, sy=6.5 * rng.uniform(0.85, 1.15), y=-0.06)
            else:
                name = rng.choice(("hills_A_trees", "hills_B_trees", "hills_C_trees"))
                dz.k(name, x, z, rng.choice((0, 1, 2)) * math.tau / 3, w=10, d=10, sy=5, y=-0.2)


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
    piece = "tree_single_A" if kind == "pine" else "tree_single_B"
    dz.k(piece, x, z, rng.uniform(0, math.tau), h=5.0 * scale * rng.uniform(0.9, 1.1), sink=0.08)


def nav_rock(name, coll, x, z, dz, rng, size=1.2):
    m = standard_materials()
    hide(rock(name, coll, x, z, m["stone"], size))
    dz.k(rng.choice(ROCKS[:2]), x, z, rng.uniform(0, math.tau), w=2.3 * size, d=1.9 * size, sy=None)


def nav_palisade(name, coll, x0, z0, x1, z1, dz, height=2.5):
    m = standard_materials()
    hide(wall(name, coll, x0, z0, x1, z1, m["palisade"], height=height))
    dz.kit.row("fence_wood_straight", x0, z0, x1, z1, height * 1.15)


def house_piece(dz, name, x, z, rot, w, d):
    """A KayKit house on a navgrid footprint (w along x, d along z before rotation)."""
    if name.startswith("building_home_A"):
        dz.k(name, x, z, rot, w=w * 0.95, d=d * 0.98, sy=6.2)
    else:
        dz.k(name, x, z, rot, w=w * 0.92, d=d * 0.98, sy=5.0)


def warp_gate(dz, x, z, rot, colour="flag_yellow"):
    """Visual-only warp gate around a portal marker: two stone posts with banners (not blockers, so the navgrid
    is unchanged). rot turns the pair about the portal centre (0 = posts east and west of it)."""
    for side in (-1, 1):
        px, pz = x + side * 3.4 * math.cos(rot), z - side * 3.4 * math.sin(rot)
        dz.k("resource_stone", px, pz, rot + 0.4 * side, w=1.1, d=1.0, sy=2.4)
        flag(dz, colour, px, pz, math.pi / 2 + rot, 4.6, y=0.5)


def test_plain():
    reset()
    c = _colls()
    m = standard_materials()
    dz = Dresser(3)
    plane("ground", c["terrain"], 60, 60, (0, 0), m["grass"], mk7_nav="walkable")
    plane("river_west", c["terrain"], 27, 5, (-16.5, -14), m["water"], y=0.02, mk7_area="water")
    plane("river_east", c["terrain"], 27, 5, (16.5, -14), m["water"], y=0.02, mk7_area="water")
    houses = ("building_home_A_yellow", "building_home_B_yellow", "building_home_A_red")
    for i, (x, z, rot) in enumerate([(-12, 8, 0.0), (10, 10, math.pi / 2), (14, -4, 0.3)]):
        hide(box(f"house_{i}", c["buildings"], (6, 3, 4), (x, z), m["earth"], rot_y=rot, mk7_nav="block"))
        house_piece(dz, houses[i], x, z, rot, 6, 4)
    hide(box("wall_south", c["buildings"], (20, 3, 1), (0, 22), m["earth"], mk7_nav="block"))
    dz.kit.row("wall_straight", -10, 22, 10, 22, 3.0, along_y=False, d=1.4)
    for i, (x, z) in enumerate([(-22, 20), (-20, -2), (-5, -22), (8, -20), (22, 2), (24, 18), (-25, -22)]):
        nav_tree(f"tree_{i}", c["props"], x, z, dz, dz.rng)
    # village clutter next to the houses and the wall, a well and a flag by the spawn
    dz.k("building_well_red", -6, 4, 0.3, h=2.6)
    flag(dz, "flag_red", -3, -3, math.pi / 2, 4.0)
    for x, z, n in ((-15.5, 11, 4), (6.5, 13, 3), (17, -1, 3), (-8, 20.6, 3), (8, 20.6, 3)):
        dz.clutter(x, z, n, 1.3)
    river(dz, [(-30, -3), (3, 30)], -14, 5, 0.02)
    border(dz, c["terrain"], 30)
    dz.put(P.grass_tufts((-29, -29, 29, 29), 160, dz.rng, avoid=lambda x, y: abs(y - 14) < 3.5, m=dz.m), 0, 0)
    dz.build(c["props"])
    plane("safe_zone_spawn", c["nav"], 10, 10, (0, 0), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    marker("spawn_main", c["markers"], 0, 0, mk7_marker="spawn")
    marker("npc_drill_instructor", c["markers"], 3, 3, mk7_marker="npc", mk7_npc_id="drill_instructor")
    marker("portal_changan", c["markers"], 0, -27, mk7_marker="portal", mk7_target_zone="changan_outskirts", mk7_radius=2.5)


def river(dz, spans, zc, width, y):
    """Bank stones, reeds and water lilies along an east-west river (visual only)."""
    for x0, x1 in spans:
        n = int((x1 - x0) / 2.5)
        for _ in range(n):
            x = dz.rng.uniform(x0 + 0.5, x1 - 0.5)
            side = dz.rng.choice((-1, 1))
            zb = zc + side * (width / 2 + dz.rng.uniform(0.0, 0.5))
            r = dz.rng.random()
            if r < 0.45:
                size = dz.rng.uniform(0.3, 0.6)
                dz.k(dz.rng.choice(ROCKS), x, zb, dz.rng.uniform(0, math.tau), w=2 * size, d=1.8 * size)
            elif r < 0.8:
                dz.k(dz.rng.choice(("waterplant_A", "waterplant_B", "waterplant_C")), x, zb - side * 0.5,
                     dz.rng.uniform(0, math.tau), h=dz.rng.uniform(0.5, 0.9))
            else:
                dz.k(dz.rng.choice(("waterlily_A", "waterlily_B")), x, zc + dz.rng.uniform(-1.4, 1.4),
                     dz.rng.uniform(0, math.tau), w=dz.rng.uniform(0.6, 1.0), sy=1.0, y=y + 0.005)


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
    river(dz, [(-65, -38), (-32, 14), (20, 65)], -3.5, 5, 0.03)
    border(dz, c["terrain"], 65)

    # Training camp palisade: x -16..16, z 30..54, gate in the north wall.
    nav_palisade("palisade_n_w", c["buildings"], -16, 30, -4, 30, dz)
    nav_palisade("palisade_n_e", c["buildings"], 4, 30, 16, 30, dz)
    nav_palisade("palisade_s", c["buildings"], -16, 54, 16, 54, dz)
    nav_palisade("palisade_w", c["buildings"], -16, 30, -16, 54, dz)
    nav_palisade("palisade_e", c["buildings"], 16, 30, 16, 54, dz)
    for i, x in enumerate([-4.6, 4.6]):
        hide(box(f"gate_tower_{i}", c["buildings"], (1.6, 5, 1.6), (x, 30), m["wood"], mk7_nav="block"))
        dz.k("building_tower_A_red", x, 30, 0.0, h=6.0, w=2.0, d=2.2)
    for x in (-16, 16):  # corner watchtowers on the far side
        dz.k("building_tower_base_red", x, 54, 0.0, h=3.6, w=1.6, d=1.6)
    for x in (-3.4, 3.4):  # gate banners
        flag(dz, "flag_red", x, 29.4, math.pi / 2, 4.4)
    for i, (x, z) in enumerate([(-11, 50), (-5, 50), (5, 50), (11, 50)]):
        hide(box(f"tent_{i}", c["buildings"], (4, 2.2, 3), (x, z), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, z, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
        dz.clutter(x, z, 4, 1.3)  # supplies under the canopy
    hide(box("command_tent", c["buildings"], (6, 3, 4), (-11, 36), m["red"], mk7_nav="block"))
    dz.k("building_barracks_red", -11, 36, 0.0, fit=(6.0, 4.6))
    hide(box("weapon_rack", c["props"], (3, 1.4, 0.6), (9, 36), m["wood"], mk7_nav="block"))
    for x in (8.25, 9.75):
        dz.k("weaponrack", x, 36, 0.0, w=1.5, d=0.6, sy=1.7 / 0.24)
    dz.k("bucket_arrows", 11.0, 36.2, 0.4, h=1.0)
    flag(dz, "flag_red", 0, 42.5, math.pi / 2, 6.5)
    # lived-in camp: a well, supplies along the walls, training targets
    dz.k("building_well_red", 11.5, 41.5, -0.4, h=2.6)
    for x, z, n in ((-14.3, 31.8, 5), (14.3, 31.8, 4), (-14.3, 41, 4), (14.4, 47, 4), (-6.5, 36.2, 3), (-14.3, 46, 4),
                    (0, 52.6, 4)):
        dz.clutter(x, z, n, 1.2)
    dz.k("crate_long_C", -12.6, 44, 1.6, h=0.9)
    dz.k("resource_lumber", -13.8, 51.6, 0.1, h=0.9)
    for i, x in enumerate((6.5, 9.0, 11.5)):
        dz.k("target", x, 31.6, 0.0, h=1.9)
    plane("safe_zone_camp", c["nav"], 32, 24, (0, 42), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)

    # Trial ground of the six schools (east)
    plane("trial_floor", c["terrain"], 22, 16, (41, 24), m["stone"], y=0.02)
    colours = ("flag_blue", "flag_green", "flag_yellow", "flag_red", "flag_blue", "flag_red")
    for i, x in enumerate([33, 36, 39, 42, 45, 48]):
        hide(box(f"school_pillar_{i}", c["buildings"], (0.8, 3.2, 0.8), (x + 1.2, 16), m["red"], mk7_nav="block"))
        dz.k("resource_stone", x + 1.2, 16, 0.3 * i, w=1.0, d=0.9, sy=2.0)
        flag(dz, colours[i], x + 1.2, 16, math.pi / 2, 4.2, y=0.4)
    for z in (22, 26, 30):
        dz.k("target", 51, z, -math.pi / 2, h=1.9)
    dz.k("weaponrack", 31, 26, math.pi / 2, w=1.5, d=0.6, sy=1.7 / 0.24)
    dz.k("weaponrack", 31, 28, math.pi / 2, w=1.5, d=0.6, sy=1.7 / 0.24)
    for x, z, n in ((31.2, 31, 3), (51, 16.5, 3)):
        dz.clutter(x, z, n, 0.9)
    plane("safe_zone_trial", c["nav"], 22, 6, (41, 18), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    marker("area_trial_ground", c["markers"], 41, 24, mk7_marker="area", mk7_radius=12)

    # Farmhouses along the road
    farms = ("building_home_A_yellow", "building_home_B_yellow", "building_home_A_yellow")
    for i, (x, z, rot) in enumerate([(9, 8, 0.0), (-9, 12, 0.0), (12, 16, math.pi / 2)]):
        hide(box(f"farmhouse_{i}", c["buildings"], (6, 3, 4.5), (x, z), m["earth"], rot_y=rot, mk7_nav="block"))
        house_piece(dz, farms[i], x, z, rot, 6, 4.5)
    dz.k("building_well_yellow", 4.6, 14.5, 0.5, h=2.6)
    dz.k("wheelbarrow", -5.2, 13.8, 0.8, h=0.9)
    for x, z, n in ((5.2, 6.8, 3), (-12.8, 9.6, 3), (15.5, 13, 3)):
        dz.clutter(x, z, n, 1.0)
    # a fenced field behind the farms
    for x0, z0, x1, z1 in ((-17, 3, -4, 3), (-17, 3, -17, 8), (6, 1, 15, 1), (15, 1, 15, 5)):
        dz.kit.row("fence_wood_straight", x0, z0, x1, z1, 1.2)

    # Bandit woods (north-west) and wolf hollow (north-east)
    for i in range(26):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(6, 22)
        x, z = -26 + math.cos(ang) * r, -32 + math.sin(ang) * r
        nav_tree(f"woods_tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.9, 1.3), kind="pine" if i % 3 else "broad")
    huts = ("building_destroyed", "building_home_A_yellow", "building_destroyed")
    for i in range(3):
        hide(box(f"bandit_hut_{i}", c["buildings"], (4, 2.4, 3), (-30 + i * 6, -44), m["wood"], mk7_nav="block"))
        if huts[i] == "building_destroyed":
            dz.k(huts[i], -30 + i * 6, -44, math.pi * i / 2, w=4.4, d=3.4, sy=3.4)
        else:
            dz.k(huts[i], -30 + i * 6, -44, 0.0, w=3.8, d=3.0, sy=4.4)
    for x, z, n in ((-27, -40.5, 4), (-21, -40.5, 3), (-33, -41, 3)):
        dz.clutter(x, z, n, 1.2)
    dz.k("resource_lumber", -24, -39.8, 0.2, h=0.9)
    for x, z in ((-15, -38), (-13, -41), (-16.5, -42), (-12, -36.5)):  # felled trees
        dz.k(dz.rng.choice(("tree_single_A_cut", "tree_single_B_cut")), x, z, dz.rng.uniform(0, math.tau), h=0.9)
    flag(dz, "flag_green", -24, -47.4, math.pi / 2, 3.6)
    for i in range(16):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(13, 20)
        nav_rock(f"hollow_rock_{i}", c["props"], 30 + math.cos(ang) * r, -34 + math.sin(ang) * r, dz, dz.rng, rnd.uniform(0.9, 1.8))
    for _ in range(14):  # pebbles and stumps in the hollow
        ang, r = dz.rng.uniform(0, math.tau), dz.rng.uniform(4, 21)
        x, z = 30 + math.cos(ang) * r, -34 + math.sin(ang) * r
        size = dz.rng.uniform(0.25, 0.55)
        dz.k(dz.rng.choice(ROCKS), x, z, dz.rng.uniform(0, math.tau), w=2 * size, d=1.8 * size)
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
    warp_gate(dz, 58, 10, math.pi / 2)  # posts north and south of the gate, facing west into the zone
    warp_gate(dz, 0, -59, 0.0, "flag_red")  # north, to Luoyang
    dz.build(c["props"])

    marker("spawn_camp", c["markers"], 0, 46, mk7_marker="spawn")
    marker("npc_drill_instructor", c["markers"], 3, 40, mk7_marker="npc", mk7_npc_id="drill_instructor")
    marker("npc_camp_merchant", c["markers"], -6, 41, mk7_marker="npc", mk7_npc_id="camp_merchant")
    # phase 5: equipment — the camp blacksmith (enhance / craft / refine / dismantle).
    marker("npc_camp_blacksmith", c["markers"], -10, 44, mk7_marker="npc", mk7_npc_id="camp_blacksmith")
    for i, school in enumerate(["strategist", "mohist", "taoist", "confucian", "legalist", "assassin"]):
        marker(f"npc_master_{school}", c["markers"], 33 + i * 3, 18, mk7_marker="npc", mk7_npc_id=f"master_{school}")
    # Warp gate east to the Qinling foothills (Lv 10–20).
    marker("portal_qinling", c["markers"], 58, 10, mk7_marker="portal", mk7_target_zone="qinling_foothills", mk7_radius=2.5)
    # Warp gate north to the town of Luoyang (hub of the Luoyang and Chengdu routes).
    marker("portal_luoyang", c["markers"], 0, -59, mk7_marker="portal", mk7_target_zone="luoyang_city", mk7_radius=2.5)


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
    for x, z in ((-21, -21), (21, -21), (-21, 21), (21, 21)):
        dz.k("building_tower_base_green", x, z, 0.0, h=4.2, w=2.0, d=2.0)
    for i, (x, z) in enumerate([(-12, -14), (12, -14), (-14, 2), (14, 2)]):
        hide(box(f"bandit_tent_{i}", c["buildings"], (4, 2.4, 3.5), (x, z), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, z, 0.0, w=4.0, d=3.5, sy=2.9 / 0.516)
        dz.clutter(x, z, 4, 1.4)
    hide(box("chief_banner", c["buildings"], (0.4, 5, 0.4), (0, -15), m["red"], mk7_nav="block"))
    flag(dz, "flag_green", 0, -15, math.pi / 2, 5.5)
    for i in range(10):
        x, z = dz.rng.uniform(-18, 18), dz.rng.uniform(-18, 18)
        if abs(x) < 4 or abs(z - 2) < 4:
            continue
        size = dz.rng.uniform(0.3, 0.6)
        dz.k(dz.rng.choice(ROCKS), x, z, dz.rng.uniform(0, math.tau), w=2 * size, d=1.8 * size)
    for x, z, n in ((-18.5, -18.5, 5), (18.5, -18.5, 4), (-18.5, 12, 4), (18.5, 12, 4), (-5, -18.6, 3), (6, -18.6, 3)):
        dz.clutter(x, z, n, 1.4)
    dz.k("weaponrack", -3.5, -18.8, 0.0, w=1.5, d=0.6, sy=1.7 / 0.24)
    dz.k("resource_lumber", 9, -18.6, 0.0, h=0.9)
    border(dz, c["terrain"], 22, depth=14)
    dz.build(c["props"])
    marker("spawn_entry", c["markers"], 0, 16, mk7_marker="spawn")


def qinling_foothills():
    """Lv 10–20 field zone south-east of Chang'an: the foothills of the Qinling range (GAME_SPEC 8.2, Yongzhou).

    A waystation with the warp gate back to Chang'an in the south, a mountain stream with two fords, and five
    hunting grounds: tusked boars (SW meadow), mountain bandits (NW hideout), deserters (E camp), black wolves
    (NE ridge) and the bandit captains' stockade at the end of the road (N).
    """
    reset()
    rnd = random.Random(19)
    c = _colls()
    m = standard_materials()
    dz = Dresser(23)
    half = 60
    plane("ground", c["terrain"], 2 * half, 2 * half, (0, 0), m["grass"], mk7_nav="walkable")
    plane("meadow_sw", c["terrain"], 30, 24, (-32, 30), m["meadow"], y=0.01)
    plane("road", c["terrain"], 5, 80, (0, 6), m["dirt"], y=0.015)
    plane("camp_yard_e", c["terrain"], 22, 18, (34, 30), m["dirt"], y=0.012)
    # Mountain stream west→east with fords at the road (x -4..4) and by the deserters (x 36..42).
    spans = [(-half, -4), (4, 36), (42, half)]
    for i, (x0, x1) in enumerate(spans):
        plane(f"stream_{i}", c["terrain"], x1 - x0, 5, ((x0 + x1) / 2, 8), m["water"], y=0.03, mk7_area="water")
    river(dz, spans, 8, 5, 0.03)
    border(dz, c["terrain"], half)

    # Waystation (south): arrival point, warp gate back to Chang'an, two tents and a watchtower.
    plane("safe_zone_waystation", c["nav"], 24, 16, (0, 50), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    for i, x in enumerate((-8, 8)):
        hide(box(f"way_tent_{i}", c["buildings"], (4, 2.2, 3), (x, 51), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, 51, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
        dz.clutter(x, 48.5, 3, 1.0)
    hide(box("way_tower", c["buildings"], (2, 5, 2), (11, 44), m["wood"], mk7_nav="block"))
    dz.k("building_tower_A_yellow", 11, 44, 0.0, h=6.0, w=2.2, d=2.4)
    dz.k("building_well_yellow", -10, 44.5, 0.3, h=2.6)
    flag(dz, "flag_yellow", -3, 44, math.pi / 2, 4.6)
    flag(dz, "flag_yellow", 3, 44, math.pi / 2, 4.6)
    warp_gate(dz, 0, 56, 0.0, "flag_red")

    # Tusked boar meadow (south-west): open grass with a few bushes and stones.
    for _ in range(10):
        x, z = -32 + dz.rng.uniform(-13, 13), 30 + dz.rng.uniform(-10, 10)
        size = dz.rng.uniform(0.25, 0.5)
        dz.k(dz.rng.choice(ROCKS), x, z, dz.rng.uniform(0, math.tau), w=2 * size, d=1.8 * size)

    # Mountain bandit hideout (north-west): huts in a pine wood.
    for i in range(24):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(9, 22)
        x, z = -30 + math.cos(ang) * r, -22 + math.sin(ang) * r
        if z > 3:
            continue  # not in the stream
        nav_tree(f"hideout_tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(1.0, 1.35), kind="pine")
    for i, (x, z, rot) in enumerate([(-36, -26, 0.0), (-28, -30, 0.3), (-22, -22, math.pi / 2)]):
        hide(box(f"hideout_hut_{i}", c["buildings"], (4, 2.4, 3), (x, z), m["wood"], rot_y=rot, mk7_nav="block"))
        name = "building_destroyed" if i == 1 else "building_home_B_green"
        if name == "building_destroyed":
            dz.k(name, x, z, rot, w=4.4, d=3.4, sy=3.4)
        else:
            dz.k(name, x, z, rot, w=3.8, d=3.0, sy=4.4)
        dz.clutter(x + 2.8, z + 2.2, 3, 1.0)
    flag(dz, "flag_green", -30, -17, math.pi / 2, 4.0)
    dz.k("resource_lumber", -33, -19, 0.4, h=0.9)

    # Deserters' camp (east, across the stream): tents behind a broken palisade.
    nav_palisade("deserter_wall_e", c["buildings"], 45, 22, 45, 38, dz)
    nav_palisade("deserter_wall_s", c["buildings"], 26, 40, 40, 40, dz)
    for i, (x, z) in enumerate([(30, 26), (38, 26), (30, 34), (39, 34)]):
        hide(box(f"deserter_tent_{i}", c["buildings"], (4, 2.2, 3), (x, z), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, z, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
    dz.k("weaponrack", 34, 30, 0.0, w=1.5, d=0.6, sy=1.7 / 0.24)
    flag(dz, "flag_blue", 34, 22.5, math.pi / 2, 4.4)
    for x, z, n in ((43, 24, 4), (27.5, 38, 3), (35, 37.5, 3)):
        dz.clutter(x, z, n, 1.2)

    # Black wolf ridge (north-east): a ring of boulders around a stony hollow.
    plane("ridge_floor", c["terrain"], 30, 26, (32, -28), m["dirt"], y=0.012)
    for i in range(18):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(12, 19)
        nav_rock(f"ridge_rock_{i}", c["props"], 32 + math.cos(ang) * r, -28 + math.sin(ang) * r, dz, dz.rng,
                 rnd.uniform(1.1, 2.0))
    for _ in range(16):
        ang, r = dz.rng.uniform(0, math.tau), dz.rng.uniform(3, 18)
        size = dz.rng.uniform(0.25, 0.6)
        dz.k(dz.rng.choice(ROCKS), 32 + math.cos(ang) * r, -28 + math.sin(ang) * r, dz.rng.uniform(0, math.tau),
             w=2 * size, d=1.8 * size)
    for x, z in ((24, -20), (40, -36), (26, -38)):
        dz.k(dz.rng.choice(("tree_single_A_cut", "tree_single_B_cut")), x, z, dz.rng.uniform(0, math.tau), h=0.9)

    # Bandit captains' stockade (north, end of the road): palisade with a gate in the south wall.
    plane("stockade_floor", c["terrain"], 24, 18, (0, -45), m["dirt"], y=0.012)
    nav_palisade("stockade_s_w", c["buildings"], -12, -36, -3.5, -36, dz, height=3.0)
    nav_palisade("stockade_s_e", c["buildings"], 3.5, -36, 12, -36, dz, height=3.0)
    nav_palisade("stockade_n", c["buildings"], -12, -54, 12, -54, dz, height=3.0)
    nav_palisade("stockade_w", c["buildings"], -12, -54, -12, -36, dz, height=3.0)
    nav_palisade("stockade_e", c["buildings"], 12, -54, 12, -36, dz, height=3.0)
    for i, x in enumerate((-4.2, 4.2)):
        hide(box(f"stockade_gate_{i}", c["buildings"], (1.6, 5, 1.6), (x, -36), m["wood"], mk7_nav="block"))
        dz.k("building_tower_A_green", x, -36, 0.0, h=6.0, w=2.0, d=2.2)
    hide(box("captain_hall", c["buildings"], (7, 3, 4.5), (0, -50), m["wood"], mk7_nav="block"))
    dz.k("building_barracks_green", 0, -50, 0.0, fit=(7.0, 5.0))
    for x in (-8, 8):
        hide(box(f"stockade_tent_{x}", c["buildings"], (4, 2.2, 3), (x, -48), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, -48, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
    flag(dz, "flag_green", 0, -44, math.pi / 2, 6.0)
    for x, z, n in ((-10, -38.5, 4), (10, -38.5, 4), (-5, -52, 3), (5, -52, 3)):
        dz.clutter(x, z, n, 1.1)

    # Scattered pines and boulders across the rest of the foothills.
    def clear(x, z, pad=0.0):
        return ((abs(x) < 15 + pad and 40 - pad < z < 60) or (abs(x) < 4.5 + pad and z > -36)  # waystation, road
                or (-47 - pad < x < -17 + pad and 18 - pad < z < 42 + pad)  # boar meadow
                or (23 - pad < x < 47 + pad and 19 - pad < z < 42 + pad)  # deserters
                or (abs(x) < 14 + pad and -56 - pad < z < -34 + pad)  # stockade
                or (11 - pad < x < 53 + pad and -49 - pad < z < -7 + pad)  # wolf ridge
                or (-54 - pad < x < -6 + pad and -46 - pad < z < 2 + pad)  # hideout
                or 4.5 - pad < z < 11.5 + pad)  # stream
    for i in range(40):
        x, z = rnd.uniform(-57, 57), rnd.uniform(-57, 57)
        if clear(x, z, 1.5):
            continue
        if rnd.random() < 0.7:
            nav_tree(f"tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.9, 1.3), kind="pine")
        else:
            nav_rock(f"rock_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.9, 1.6))

    dz.put(P.grass_tufts((-58, -58, 58, 58), 650, dz.rng, avoid=lambda x, y: clear(x, -y) and not (-47 < x < -17 and 18 < -y < 42), m=dz.m), 0, 0)
    warp_gate(dz, 50, -54, 0.0, "flag_blue")
    dz.build(c["props"])

    marker("spawn_waystation", c["markers"], 0, 49, mk7_marker="spawn")
    marker("portal_changan", c["markers"], 0, 56, mk7_marker="portal", mk7_target_zone="changan_outskirts", mk7_radius=2.5)
    marker("area_captain_stockade", c["markers"], 0, -45, mk7_marker="area", mk7_radius=12)
    # Warp gate on to the Han River basin (Lv 20–26), past the black wolves' ridge in the north-east corner.
    marker("portal_hanzhong", c["markers"], 50, -54, mk7_marker="portal", mk7_target_zone="hanzhong_basin",
           mk7_radius=2.5)


SCENES = {"test_plain": test_plain, "changan_outskirts": changan_outskirts, "graduation_camp": graduation_camp,
          "qinling_foothills": qinling_foothills}

from scenes_liangzhou import SCENES as _LIANGZHOU  # noqa: E402  (imports this module's helpers)

SCENES.update(_LIANGZHOU)

from scenes_towns import SCENES as _TOWNS  # noqa: E402

SCENES.update(_TOWNS)
