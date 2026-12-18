"""Procedural zone scenes. Coordinates are game coordinates (x east, z south, y up)."""
import math
import random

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


def _colls():
    return {n: collection(n) for n in ("terrain", "buildings", "props", "nav", "markers")}


def test_plain():
    reset()
    c = _colls()
    m = standard_materials()
    plane("ground", c["terrain"], 60, 60, (0, 0), m["grass"], mk7_nav="walkable")
    plane("river_west", c["terrain"], 27, 5, (-16.5, -14), m["water"], y=0.02, mk7_area="water")
    plane("river_east", c["terrain"], 27, 5, (16.5, -14), m["water"], y=0.02, mk7_area="water")
    for i, (x, z, rot) in enumerate([(-12, 8, 0.0), (10, 10, math.pi / 2), (14, -4, 0.3)]):
        box(f"house_{i}", c["buildings"], (6, 3, 4), (x, z), m["earth"], rot_y=rot, mk7_nav="block")
        box(f"house_{i}_roof", c["buildings"], (7, 0.6, 5), (x, z), m["roof"], y=3.3, rot_y=rot)
    box("wall_south", c["buildings"], (20, 3, 1), (0, 22), m["earth"], mk7_nav="block")
    for i, (x, z) in enumerate([(-22, 20), (-20, -2), (-5, -22), (8, -20), (22, 2), (24, 18), (-25, -22)]):
        tree(f"tree_{i}", c["props"], x, z, m["wood"], m["leaves"])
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
    plane("ground", c["terrain"], 130, 130, (0, 0), m["grass"], mk7_nav="walkable")
    plane("meadow_west", c["terrain"], 30, 26, (-32, 18), m["meadow"], y=0.01)
    plane("road_north", c["terrain"], 5, 32, (0, 14), m["dirt"], y=0.015)
    plane("road_east", c["terrain"], 30, 4, (20, 22), m["dirt"], y=0.015)
    # River west→east with two fords (x -38..-32 and 14..20).
    for i, (x0, x1) in enumerate([(-65, -38), (-32, 14), (20, 65)]):
        plane(f"river_{i}", c["terrain"], x1 - x0, 5, ((x0 + x1) / 2, -3.5), m["water"], y=0.03, mk7_area="water")

    # Training camp palisade: x -16..16, z 30..54, gate in the north wall.
    wall("palisade_n_w", c["buildings"], -16, 30, -4, 30, m["palisade"])
    wall("palisade_n_e", c["buildings"], 4, 30, 16, 30, m["palisade"])
    wall("palisade_s", c["buildings"], -16, 54, 16, 54, m["palisade"])
    wall("palisade_w", c["buildings"], -16, 30, -16, 54, m["palisade"])
    wall("palisade_e", c["buildings"], 16, 30, 16, 54, m["palisade"])
    for i, x in enumerate([-4.6, 4.6]):
        box(f"gate_tower_{i}", c["buildings"], (1.6, 5, 1.6), (x, 30), m["wood"], mk7_nav="block")
    box("gate_banner", c["buildings"], (9.2, 0.8, 0.3), (0, 30), m["red"], y=4.6)
    for i, (x, z) in enumerate([(-11, 50), (-5, 50), (5, 50), (11, 50)]):
        box(f"tent_{i}", c["buildings"], (4, 2.2, 3), (x, z), m["canvas"], mk7_nav="block")
    box("command_tent", c["buildings"], (6, 3, 4), (-11, 36), m["red"], mk7_nav="block")
    box("weapon_rack", c["props"], (3, 1.4, 0.6), (9, 36), m["wood"], mk7_nav="block")
    plane("safe_zone_camp", c["nav"], 32, 24, (0, 42), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)

    # Trial ground of the six schools (east)
    plane("trial_floor", c["terrain"], 22, 16, (41, 24), m["stone"], y=0.02)
    for i, x in enumerate([33, 36, 39, 42, 45, 48]):
        box(f"school_pillar_{i}", c["buildings"], (0.8, 3.2, 0.8), (x + 1.2, 16), m["red"], mk7_nav="block")
    plane("safe_zone_trial", c["nav"], 22, 6, (41, 18), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    marker("area_trial_ground", c["markers"], 41, 24, mk7_marker="area", mk7_radius=12)

    # Farmhouses along the road
    for i, (x, z, rot) in enumerate([(9, 8, 0.0), (-9, 12, 0.0), (12, 16, math.pi / 2)]):
        box(f"farmhouse_{i}", c["buildings"], (6, 3, 4.5), (x, z), m["earth"], rot_y=rot, mk7_nav="block")
        box(f"farmhouse_{i}_roof", c["buildings"], (7, 0.6, 5.5), (x, z), m["roof"], y=3.3, rot_y=rot)

    # Bandit woods (north-west) and wolf hollow (north-east)
    for i in range(26):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(6, 22)
        x, z = -26 + math.cos(ang) * r, -32 + math.sin(ang) * r
        tree(f"woods_tree_{i}", c["props"], x, z, m["wood"], m["leaves"], rnd.uniform(0.9, 1.3))
    for i in range(3):
        box(f"bandit_hut_{i}", c["buildings"], (4, 2.4, 3), (-30 + i * 6, -44), m["wood"], mk7_nav="block")
    for i in range(16):
        ang, r = rnd.uniform(0, math.tau), rnd.uniform(13, 20)
        rock(f"hollow_rock_{i}", c["props"], 30 + math.cos(ang) * r, -34 + math.sin(ang) * r, m["stone"], rnd.uniform(0.9, 1.8))
    for i in range(18):
        x, z = rnd.uniform(-60, 60), rnd.uniform(-60, 60)
        if abs(x) < 22 and 24 < z < 60:
            continue  # keep the camp clear
        if 28 < x < 54 and 12 < z < 36:
            continue  # keep the trial ground clear
        if -5 < z < 0:
            continue  # not in the river
        tree(f"tree_{i}", c["props"], x, z, m["wood"], m["leaves"], rnd.uniform(0.8, 1.2))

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
    plane("ground", c["terrain"], 44, 44, (0, 0), m["dirt"], mk7_nav="walkable")
    wall("stockade_n", c["buildings"], -21, -21, 21, -21, m["palisade"], height=3.2)
    wall("stockade_s", c["buildings"], -21, 21, 21, 21, m["palisade"], height=3.2)
    wall("stockade_w", c["buildings"], -21, -21, -21, 21, m["palisade"], height=3.2)
    wall("stockade_e", c["buildings"], 21, -21, 21, 21, m["palisade"], height=3.2)
    for i, (x, z) in enumerate([(-12, -14), (12, -14), (-14, 2), (14, 2)]):
        box(f"bandit_tent_{i}", c["buildings"], (4, 2.4, 3.5), (x, z), m["canvas"], mk7_nav="block")
    box("chief_banner", c["buildings"], (0.4, 5, 0.4), (0, -15), m["red"], mk7_nav="block")
    marker("spawn_entry", c["markers"], 0, 16, mk7_marker="spawn")


SCENES = {"test_plain": test_plain, "changan_outskirts": changan_outskirts, "graduation_camp": graduation_camp}
