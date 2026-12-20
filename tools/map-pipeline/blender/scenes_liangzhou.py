"""Lv 20–50 field zones on the road from the Qinling range south-west into Liangzhou (GAME_SPEC 8.2: Hanzhong
and Shu), built the same way as the Qinling foothills (scenes.py): hidden boxes, trunks and walls drive the
navgrid, KayKit pieces dress them, and markers give the spawn point, the warp gates and the named areas.

Every zone is 120 × 120 m with the same frame, so players always know where the gates are:
  * a waystation in the south with the warp gate back to the previous zone at (0, 56) and the spawn at (0, 49);
  * the warp gate onward to the next zone at (0, -56), at the end of the road north (none in the last zone);
  * four hunting grounds in the four quarters and a boss area, each listed in packages/shared/data/spawns.json.

The chain: qinling_foothills (10–20) → hanzhong_basin (20–26) → jianmen_pass (26–32) → bashu_bamboo_forest
(32–38) → min_river_fort (38–44) → songpan_highlands (44–50).
"""
import math
import random

import mk7_props as P
from mk7_blender import box, material, marker, plane, reset, standard_materials, wall
from scenes import (
    ROCKS,
    Dresser,
    _colls,
    border,
    flag,
    hide,
    nav_palisade,
    nav_rock,
    nav_tree,
    river,
    warp_gate,
)

HALF = 60
SOUTH_GATE = (0, 56)
NORTH_GATE = (0, -56)


def ground_mats():
    """Extra ground colours. Names keep the grass / meadow / dirt prefixes the client's painted-ground shader
    keys on (apps/client/src/game/inkStyle.ts)."""
    return {
        "paddy": material("meadow_paddy", (0.46, 0.62, 0.3)),
        "forest": material("grass_forest_floor", (0.3, 0.42, 0.22)),
        "highland": material("grass_highland", (0.58, 0.6, 0.38)),
        "rock": material("dirt_rock", (0.5, 0.46, 0.4)),
        "ash": material("dirt_ash", (0.46, 0.4, 0.34)),
    }


def frame(c, dz, back_zone, onward_zone, flag_colour="flag_yellow", road=True):
    """The parts every zone shares: ground, forest border, the south waystation and gate back, the north gate on."""
    m = standard_materials()
    plane("ground", c["terrain"], 2 * HALF, 2 * HALF, (0, 0), m["grass"], mk7_nav="walkable")
    if road:
        plane("road", c["terrain"], 5, 2 * HALF - 4, (0, 0), m["dirt"], y=0.015)
    border(dz, c["terrain"], HALF)

    # Waystation (south): safe zone, two tents, a well, banners and the gate back.
    plane("safe_zone_waystation", c["nav"], 24, 16, (0, 50), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)
    for i, x in enumerate((-8, 8)):
        hide(box(f"way_tent_{i}", c["buildings"], (4, 2.2, 3), (x, 51), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, 51, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
        dz.clutter(x, 48.5, 3, 1.0)
    dz.k("building_well_yellow", -11, 44.5, 0.3, h=2.6)
    flag(dz, flag_colour, -3, 44, math.pi / 2, 4.6)
    flag(dz, flag_colour, 3, 44, math.pi / 2, 4.6)
    warp_gate(dz, *SOUTH_GATE, 0.0, "flag_red")
    marker("spawn_waystation", c["markers"], 0, 49, mk7_marker="spawn")
    marker(f"portal_{back_zone}", c["markers"], *SOUTH_GATE, mk7_marker="portal", mk7_target_zone=back_zone,
           mk7_radius=2.5)
    if onward_zone:
        warp_gate(dz, *NORTH_GATE, 0.0, "flag_blue")
        marker(f"portal_{onward_zone}", c["markers"], *NORTH_GATE, mk7_marker="portal",
               mk7_target_zone=onward_zone, mk7_radius=2.5)


def near_frame(x, z, pad=0.0):
    """Waystation, road and the north gate: kept free of scattered trees and rocks."""
    return ((abs(x) < 15 + pad and 40 - pad < z < 60) or (abs(x) < 4.5 + pad)
            or (abs(x) < 8 + pad and z < -48 + pad))


def scatter(c, dz, rnd, n, busy, pine=0.7, prefix="", kinds=("pine", "broad"), scale=(0.9, 1.3)):
    """Trees and boulders over the parts of the zone that `busy(x, z, pad)` leaves free."""
    for i in range(n):
        x, z = rnd.uniform(-57, 57), rnd.uniform(-57, 57)
        if busy(x, z, 1.5):
            continue
        if rnd.random() < pine:
            kind = kinds[0] if rnd.random() < 0.6 else kinds[-1]
            nav_tree(f"{prefix}tree_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(*scale), kind=kind)
        else:
            nav_rock(f"{prefix}rock_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(0.9, 1.6))


def pebbles(dz, cx, cz, r0, r1, n, smin=0.25, smax=0.55):
    for _ in range(n):
        a, r = dz.rng.uniform(0, math.tau), dz.rng.uniform(r0, r1)
        size = dz.rng.uniform(smin, smax)
        dz.k(dz.rng.choice(ROCKS), cx + math.cos(a) * r, cz + math.sin(a) * r, dz.rng.uniform(0, math.tau),
             w=2 * size, d=1.8 * size)


def tents(c, dz, spots, prefix, clutter=3):
    m = standard_materials()
    for i, (x, z) in enumerate(spots):
        hide(box(f"{prefix}_tent_{i}", c["buildings"], (4, 2.2, 3), (x, z), m["canvas"], mk7_nav="block"))
        dz.k("tent", x, z, 0.0, w=4.0, d=3.0, sy=2.7 / 0.516)
        if clutter:
            dz.clutter(x + 2.6, z + 1.8, clutter, 1.0)


def hut(c, dz, name, x, z, rot, piece, w=4, d=3):
    m = standard_materials()
    hide(box(name, c["buildings"], (w, 2.4, d), (x, z), m["wood"], rot_y=rot, mk7_nav="block"))
    if piece == "building_destroyed":
        dz.k(piece, x, z, rot, w=w * 1.1, d=d * 1.13, sy=3.4)
    else:
        dz.k(piece, x, z, rot, w=w * 0.95, d=d, sy=4.4)


def stone_wall(c, dz, name, x0, z0, x1, z1, height=3.2):
    """Rammed-earth / stone wall segment: navgrid blocker plus KayKit wall pieces on top."""
    m = standard_materials()
    hide(wall(name, c["buildings"], x0, z0, x1, z1, m["stone"], height=height, thickness=1.4))
    dz.kit.row("wall_straight", x0, z0, x1, z1, height, along_y=False, d=1.4)


def cliff(c, dz, name, x0, z0, x1, z1, rnd, peaks=True):
    """Impassable rock face over a rectangle: one hidden block for the navgrid, mountains and boulders on top."""
    m = standard_materials()
    w, d = x1 - x0, z1 - z0
    hide(box(name, c["buildings"], (w, 6, d), ((x0 + x1) / 2, (z0 + z1) / 2), m["stone"], mk7_nav="block"))
    step = 7.0
    nx, nz = max(1, round(w / step)), max(1, round(d / step))
    for i in range(nx):
        for j in range(nz):
            x = x0 + (i + 0.5) * w / nx + rnd.uniform(-1, 1)
            z = z0 + (j + 0.5) * d / nz + rnd.uniform(-1, 1)
            name_ = rnd.choice(("mountain_A", "mountain_B", "mountain_C") if peaks else
                               ("mountain_A_grass", "mountain_B_grass", "mountain_C_grass"))
            dz.k(name_, x, z, rnd.choice((0, 1, 2)) * math.tau / 3, w=w / nx * 1.35, d=d / nz * 1.35,
                 sy=rnd.uniform(7, 11), y=-0.3)


def grass(dz, n, busy):
    dz.put(P.grass_tufts((-58, -58, 58, 58), n, dz.rng, avoid=lambda x, y: busy(x, -y, 0.0), m=dz.m), 0, 0)


# ── Lv 20–26 ─────────────────────────────────────────────────────────────────────────────────────────────────
def hanzhong_basin():
    """Lv 20–26: the Han River basin south of the Qinling. Rice paddies and a watermill (SE, marsh boars), a
    river pirates' landing (SW), a reed marsh with wolves (NW) and the Yellow Turban camp with its chieftain at
    the altar (NE). The Han River runs west→east across the middle with two fords."""
    reset()
    rnd = random.Random(31)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(37)
    frame(c, dz, "qinling_foothills", "jianmen_pass")

    # Han River (z -5.5..1.5) with fords at the road and in the west.
    spans = [(-HALF, -44), (-38, -3), (3, HALF)]
    for i, (x0, x1) in enumerate(spans):
        plane(f"river_{i}", c["terrain"], x1 - x0, 7, ((x0 + x1) / 2, -2), m["water"], y=0.03, mk7_area="water")
    river(dz, spans, -2, 7, 0.03)
    plane("ford_west", c["terrain"], 6, 7, (-41, -2), m["dirt"], y=0.012)

    # Rice paddies and farmhouses (SE).
    for i in range(3):
        for j in range(3):
            plane(f"paddy_{i}_{j}", c["terrain"], 7, 6, (20 + i * 9, 18 + j * 8), gm["paddy"], y=0.011)
    for x0, z0, x1, z1 in ((15.5, 14, 15.5, 38), (15.5, 14, 42, 14), (42, 14, 42, 26)):
        dz.kit.row("fence_wood_straight", x0, z0, x1, z1, 1.1)
    for i, (x, z, rot) in enumerate([(48, 30, math.pi / 2), (24, 44, 0.0), (36, 44, 0.0)]):
        hut(c, dz, f"farmhouse_{i}", x, z, rot, "building_home_A_yellow" if i != 1 else "building_home_B_yellow",
            w=6, d=4.5)
        dz.clutter(x - 3.5, z - 3, 3, 1.0)
    hide(box("watermill", c["buildings"], (5, 4, 5), (50, 6), m["wood"], mk7_nav="block"))
    dz.k("building_watermill_yellow", 50, 6, 0.0, fit=(5.5, 5.5))
    dz.k("wheelbarrow", 44, 9, 0.6, h=0.9)
    for x, z in ((30, 40), (21, 10), (45, 20)):
        dz.k("sack", x, z, dz.rng.uniform(0, math.tau), h=0.45)

    # River pirates' landing (SW): tents, crates and blue banners on the south bank.
    tents(c, dz, [(-42, 30), (-32, 34), (-22, 30)], "pirate")
    for x, z, n in ((-40, 6, 5), (-30, 5.5, 4), (-20, 6, 4), (-34, 20, 3)):
        dz.clutter(x, z, n, 1.4)
    dz.k("crate_long_C", -26, 8, 0.2, h=0.85)
    flag(dz, "flag_blue", -36, 24, math.pi / 2, 4.2)
    flag(dz, "flag_blue", -26, 24, math.pi / 2, 4.2)

    # Reed marsh (NW): ponds, reeds and broad trees where the marsh wolves hunt.
    for i, (x, z, w, d) in enumerate([(-40, -34, 8, 5), (-24, -22, 6, 4), (-30, -46, 7, 4)]):
        plane(f"marsh_pond_{i}", c["terrain"], w, d, (x, z), m["water"], y=0.03, mk7_area="water")
        river(dz, [(x - w / 2, x + w / 2)], z, d, 0.03)
    plane("marsh_floor", c["terrain"], 34, 30, (-32, -32), m["meadow"], y=0.011)
    for i in range(14):
        a, r = rnd.uniform(0, math.tau), rnd.uniform(15, 21)
        nav_tree(f"marsh_tree_{i}", c["props"], -32 + math.cos(a) * r, -32 + math.sin(a) * r, dz, dz.rng,
                 rnd.uniform(0.9, 1.2), kind="broad")
    for _ in range(26):
        x, z = -32 + dz.rng.uniform(-15, 15), -32 + dz.rng.uniform(-13, 13)
        dz.k(dz.rng.choice(("waterplant_A", "waterplant_B", "waterplant_C")), x, z, dz.rng.uniform(0, math.tau),
             h=dz.rng.uniform(0.6, 1.0))

    # Yellow Turban camp (NE): palisade with two openings, tents, yellow banners and the chieftain's altar.
    plane("rebel_yard", c["terrain"], 26, 30, (33, -31), m["dirt"], y=0.012)
    nav_palisade("rebel_wall_n", c["buildings"], 20, -46, 46, -46, dz)
    nav_palisade("rebel_wall_e", c["buildings"], 46, -46, 46, -16, dz)
    nav_palisade("rebel_wall_s", c["buildings"], 27, -16, 46, -16, dz)
    nav_palisade("rebel_wall_w", c["buildings"], 20, -46, 20, -31, dz)
    tents(c, dz, [(26, -22), (40, -22), (26, -34)], "rebel")
    hide(box("rebel_altar", c["buildings"], (4, 1.2, 2.4), (36, -42), m["stone"], mk7_nav="block"))
    dz.k("building_stage_A", 36, -42, 0.0, w=4.4, d=2.8, sy=1.4)
    for x in (31, 41):
        flag(dz, "flag_yellow", x, -42.5, math.pi / 2, 5.5)
    flag(dz, "flag_yellow", 33, -30, math.pi / 2, 6.5)
    for x, z, n in ((44, -19, 3), (22.5, -44, 3), (44, -44, 3)):
        dz.clutter(x, z, n, 1.0)
    marker("area_yellow_turban_altar", c["markers"], 36, -38, mk7_marker="area", mk7_radius=10)

    def busy(x, z, pad=0.0):
        return (near_frame(x, z, pad) or (-6 - pad < z < 2 + pad)  # river
                or (14 - pad < x < 54 + pad and 2 - pad < z < 48 + pad)  # paddies and farms
                or (-48 - pad < x < -16 + pad and 2 - pad < z < 40 + pad)  # pirates
                or (-54 - pad < x < -10 + pad and -54 - pad < z < -10 + pad)  # marsh
                or (16 - pad < x < 50 + pad and -50 - pad < z < -12 + pad))  # rebels

    scatter(c, dz, rnd, 46, busy, pine=0.55, kinds=("broad", "pine"))
    grass(dz, 620, busy)
    dz.build(c["props"])


# ── Lv 26–32 ─────────────────────────────────────────────────────────────────────────────────────────────────
def jianmen_pass():
    """Lv 26–32: Jianmen, the sword gate through the cliffs into Shu. Open ground south of the pass (cliff
    wolves SW, plank-road raiders SE), the narrow valley with the fortress wall and gate across it (stone-tusk
    boars on the south side), and open ground north (turncoat garrison NW, the traitor general's fort NE)."""
    reset()
    rnd = random.Random(41)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(43)
    frame(c, dz, "hanzhong_basin", "bashu_bamboo_forest", flag_colour="flag_red")
    plane("valley_floor", c["terrain"], 52, 44, (0, -2), gm["rock"], y=0.011)

    # The cliffs that make the pass: x beyond ±26 between z -24 and 20.
    cliff(c, dz, "cliff_west", -HALF, -24, -26, 20, rnd)
    cliff(c, dz, "cliff_east", 26, -24, HALF, 20, rnd)

    # The fortress wall across the valley at z = -4 with a gate (x -4.5..4.5) and towers.
    stone_wall(c, dz, "pass_wall_w", -26, -4, -4.5, -4)
    stone_wall(c, dz, "pass_wall_e", 4.5, -4, 26, -4)
    for i, x in enumerate((-5.6, 5.6)):
        hide(box(f"pass_tower_{i}", c["buildings"], (2.2, 6, 2.2), (x, -4), m["stone"], mk7_nav="block"))
        dz.k("building_tower_B_red", x, -4, 0.0, h=7.5, w=2.6, d=2.6)
    for x in (-16, 16):
        dz.k("building_tower_catapult_red", x, -6.5, 0.0, h=4.2, w=2.4, d=2.4)
    for x in (-3.4, 3.4):
        flag(dz, "flag_red", x, -2.2, math.pi / 2, 4.8)

    # Stone-tusk boar slope (south half of the valley): scree and boulders.
    for i in range(8):
        a, r = rnd.uniform(0, math.tau), rnd.uniform(4, 9)
        nav_rock(f"slope_rock_{i}", c["props"], -14 + math.cos(a) * r, 9 + math.sin(a) * r * 0.7, dz, dz.rng,
                 rnd.uniform(0.8, 1.3))
    pebbles(dz, 14, 8, 2, 9, 12)

    # Cliff wolves (SW): broken rocks at the foot of the cliff.
    for i in range(14):
        a, r = rnd.uniform(0, math.tau), rnd.uniform(13, 19)
        x, z = -36 + math.cos(a) * r, 34 + math.sin(a) * r
        if z < 22 or near_frame(x, z, 2):
            continue
        nav_rock(f"wolf_rock_{i}", c["props"], x, z, dz, dz.rng, rnd.uniform(1.1, 2.0))
    pebbles(dz, -36, 34, 3, 14, 14)

    # Plank-road raiders (SE): a lumber camp of huts and scaffolding.
    for i, (x, z, rot, piece) in enumerate([(30, 28, 0.0, "building_home_B_red"), (42, 32, 0.4, "building_destroyed"),
                                            (36, 42, 0.0, "building_home_A_red")]):
        hut(c, dz, f"raider_hut_{i}", x, z, rot, piece)
        dz.clutter(x - 2.6, z + 2.4, 3, 1.0)
    dz.k("building_scaffolding", 46, 24, 0.0, h=3.6)
    dz.k("resource_lumber", 26, 36, 0.3, h=0.9)
    dz.k("resource_lumber", 44, 40, 1.2, h=0.9)
    flag(dz, "flag_red", 36, 24, math.pi / 2, 4.0)

    # Turncoat garrison (NW): a barracks yard with weapon racks.
    plane("garrison_yard", c["terrain"], 26, 20, (-32, -38), m["dirt"], y=0.012)
    hide(box("garrison_barracks", c["buildings"], (7, 3, 5), (-38, -46), m["wood"], mk7_nav="block"))
    dz.k("building_barracks_red", -38, -46, 0.0, fit=(7.0, 5.4))
    tents(c, dz, [(-24, -44), (-26, -32)], "garrison")
    for x in (-34, -32.5):
        dz.k("weaponrack", x, -36, 0.0, w=1.5, d=0.6, sy=1.7 / 0.24)
    for z in (-34, -30):
        dz.k("target", -44, z, math.pi / 2, h=1.9)

    # Traitor general's fort (NE): palisade, hall and banners.
    plane("fort_floor", c["terrain"], 28, 22, (32, -40), m["dirt"], y=0.012)
    nav_palisade("fort_s_w", c["buildings"], 18, -29, 28, -29, dz, height=3.0)
    nav_palisade("fort_s_e", c["buildings"], 36, -29, 46, -29, dz, height=3.0)
    nav_palisade("fort_n", c["buildings"], 18, -52, 46, -52, dz, height=3.0)
    nav_palisade("fort_w", c["buildings"], 18, -52, 18, -29, dz, height=3.0)
    nav_palisade("fort_e", c["buildings"], 46, -52, 46, -29, dz, height=3.0)
    hide(box("fort_hall", c["buildings"], (8, 3, 5), (32, -47), m["wood"], mk7_nav="block"))
    dz.k("building_barracks_blue", 32, -47, 0.0, fit=(8.0, 5.4))
    for x in (22, 42):
        flag(dz, "flag_blue", x, -45, math.pi / 2, 5.5)
    for x, z, n in ((21, -32, 3), (43, -32, 3), (25, -49.5, 3), (40, -49.5, 3)):
        dz.clutter(x, z, n, 1.0)
    marker("area_traitor_fort", c["markers"], 32, -40, mk7_marker="area", mk7_radius=12)

    def busy(x, z, pad=0.0):
        return (near_frame(x, z, pad) or (abs(x) > 24 - pad and -26 - pad < z < 22 + pad)  # cliffs
                or (-27 - pad < z < 21 + pad)  # valley
                or (-58 - pad < x < -14 + pad and 18 - pad < z < 52 + pad)  # wolves
                or (22 - pad < x < 50 + pad and 20 - pad < z < 46 + pad)  # raiders
                or (-48 - pad < x < -16 + pad and -52 - pad < z < -26 + pad)  # garrison
                or (14 - pad < x < 50 + pad and -56 - pad < z < -26 + pad))  # fort

    scatter(c, dz, rnd, 50, busy, pine=0.75, kinds=("pine",))
    grass(dz, 450, busy)
    dz.build(c["props"])


# ── Lv 32–38 ─────────────────────────────────────────────────────────────────────────────────────────────────
def bashu_bamboo_forest():
    """Lv 32–38: the deep forest of Ba-Shu. A creek runs west→east with two fords; clearings hold bamboo
    wolves (SW), giant boars (SE), the assassins' huts (NW) and the rebel crossbowmen's camp (NE); the master of
    the assassins waits in the ruined shrine on the road north."""
    reset()
    rnd = random.Random(53)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(59)
    frame(c, dz, "jianmen_pass", "min_river_fort", flag_colour="flag_green")
    plane("forest_floor", c["terrain"], 2 * HALF, 2 * HALF, (0, 0), gm["forest"], y=0.005)
    plane("road_over_floor", c["terrain"], 5, 2 * HALF - 4, (0, 0), m["dirt"], y=0.016)

    # Creek (z 8..12) with fords at the road and at x 30..36.
    spans = [(-HALF, -3), (3, 30), (36, HALF)]
    for i, (x0, x1) in enumerate(spans):
        plane(f"creek_{i}", c["terrain"], x1 - x0, 4, ((x0 + x1) / 2, 10), m["water"], y=0.03, mk7_area="water")
    river(dz, spans, 10, 4, 0.03)

    clearings = {"wolves": (-34, 32, 12), "boars": (34, 32, 12), "assassins": (-32, -26, 12),
                 "crossbows": (32, -24, 11), "shrine": (0, -36, 10)}
    for name, (x, z, r) in clearings.items():
        plane(f"clearing_{name}", c["terrain"], 2 * r, 2 * r, (x, z), m["meadow"], y=0.012)

    # Assassins' huts (NW).
    for i, (x, z, rot) in enumerate([(-40, -32, 0.0), (-26, -34, 0.3), (-36, -18, math.pi / 2)]):
        hut(c, dz, f"assassin_hut_{i}", x, z, rot, "building_home_B_green" if i != 2 else "building_destroyed")
    flag(dz, "flag_green", -30, -24, math.pi / 2, 4.0)
    dz.clutter(-32, -30, 4, 1.2)

    # Rebel crossbowmen (NE): tents, targets and crates.
    tents(c, dz, [(26, -30), (38, -30), (38, -18)], "crossbow")
    for z in (-22, -18):
        dz.k("target", 24, z, -math.pi / 2, h=1.9)
    dz.k("bucket_arrows", 30, -18, 0.0, h=1.0)
    flag(dz, "flag_blue", 32, -24, math.pi / 2, 4.6)

    # Ruined shrine (N, on the road): a stage, two broken walls and old banners.
    plane("shrine_floor", c["terrain"], 14, 10, (0, -40), m["stone"], y=0.02)
    hide(box("shrine_stage", c["buildings"], (6, 1.4, 3.5), (0, -44), m["stone"], mk7_nav="block"))
    dz.k("building_stage_B", 0, -44, 0.0, w=6.4, d=3.8, sy=1.6)
    for x in (-7, 7):
        hide(box(f"shrine_ruin_{x}", c["buildings"], (2.5, 2.4, 3), (x, -40), m["stone"], mk7_nav="block"))
        dz.k("building_destroyed", x, -40, math.pi / 2 * (x > 0), w=2.8, d=3.3, sy=2.8)
    for x in (-4, 4):
        flag(dz, "flag_green", x, -47, math.pi / 2, 5.0)
    marker("area_ruined_shrine", c["markers"], 0, -38, mk7_marker="area", mk7_radius=10)

    # Giant boars (SE): fallen logs; bamboo wolves (SW): stumps and rocks.
    for x, z in ((28, 28), (38, 36), (34, 24), (42, 30)):
        dz.k(dz.rng.choice(("trees_A_cut", "trees_B_cut")), x, z, dz.rng.uniform(0, math.tau), w=3.2, d=3.2, sy=1.2)
    pebbles(dz, -34, 32, 2, 11, 12)

    def busy(x, z, pad=0.0):
        if near_frame(x, z, pad) or (7 - pad < z < 13 + pad):
            return True
        return any(math.hypot(x - cx, z - cz) < r + pad for cx, cz, r in clearings.values())

    # A dense forest: many more trees than the other zones, mostly broad-leaved, plus undergrowth.
    scatter(c, dz, rnd, 330, busy, pine=0.9, kinds=("broad", "pine"), scale=(1.0, 1.45))
    for _ in range(80):
        x, z = dz.rng.uniform(-57, 57), dz.rng.uniform(-57, 57)
        if busy(x, z, 0.5):
            continue
        dz.k(dz.rng.choice(("trees_B_small", "trees_A_small")), x, z, dz.rng.uniform(0, math.tau), w=2.2, d=2.2,
             sy=1.6)
    grass(dz, 500, lambda x, z, pad: near_frame(x, z, pad) or 7 < z < 13)
    dz.build(c["props"])


# ── Lv 38–44 ─────────────────────────────────────────────────────────────────────────────────────────────────
def min_river_fort():
    """Lv 38–44: a ruined fort by the Min River. Broken walls around the old garrison (black-armoured rebels
    inside, their general in the keep yard), tomb robbers in the graveyard (SW), wolves among the ruins (NW) and
    golden-tusk boars on the far bank of the river (E, two fords)."""
    reset()
    rnd = random.Random(61)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(67)
    frame(c, dz, "bashu_bamboo_forest", "songpan_highlands", flag_colour="flag_blue", road=False)
    plane("road_south", c["terrain"], 5, 40, (0, 38), m["dirt"], y=0.015)
    plane("road_north", c["terrain"], 5, 30, (0, -43), m["dirt"], y=0.015)

    # Min River north→south at x 30..37, fords at z -32..-26 and 24..30.
    spans = [(-HALF, -32), (-26, 24), (30, HALF)]
    for i, (z0, z1) in enumerate(spans):
        plane(f"min_river_{i}", c["terrain"], 7, z1 - z0, (33.5, (z0 + z1) / 2), m["water"], y=0.03,
              mk7_area="water")
    for z0, z1 in spans:  # bank stones and reeds
        for _ in range(int((z1 - z0) / 2.5)):
            z = dz.rng.uniform(z0 + 0.5, z1 - 0.5)
            side = dz.rng.choice((-1, 1))
            size = dz.rng.uniform(0.3, 0.6)
            if dz.rng.random() < 0.55:
                dz.k(dz.rng.choice(ROCKS), 33.5 + side * (3.6 + dz.rng.uniform(0, 0.5)), z,
                     dz.rng.uniform(0, math.tau), w=2 * size, d=1.8 * size)
            else:
                dz.k(dz.rng.choice(("waterplant_A", "waterplant_B")), 33.5 + side * 3.2, z,
                     dz.rng.uniform(0, math.tau), h=dz.rng.uniform(0.5, 0.9))
    for z in (-29, 27):
        plane(f"ford_{z}", c["terrain"], 7, 6, (33.5, z), m["dirt"], y=0.012)

    # The ruined fort: x -22..22, z -26..18, with a gate south and breaches north, west and east.
    plane("fort_ground", c["terrain"], 44, 44, (0, -4), gm["ash"], y=0.011)
    for name, seg in {"s_w": (-22, 18, -5, 18), "s_e": (5, 18, 22, 18), "n_w": (-22, -26, -12, -26),
                      "n_e": (-4, -26, 22, -26), "w_n": (-22, -26, -22, -10), "w_s": (-22, 0, -22, 18),
                      "e_n": (22, -26, 22, -2), "e_s": (22, 6, 22, 18)}.items():
        stone_wall(c, dz, f"fort_wall_{name}", *seg, height=3.6)
    for x, z in ((-22, 18), (22, 18), (-22, -26), (22, -26)):
        dz.k("building_tower_base_blue", x, z, 0.0, h=4.4, w=2.4, d=2.4)
    for i, x in enumerate((-6, 6)):
        hide(box(f"fort_gate_tower_{i}", c["buildings"], (2.2, 6, 2.2), (x, 18), m["stone"], mk7_nav="block"))
        dz.k("building_tower_A_blue", x, 18, 0.0, h=6.5, w=2.4, d=2.4)
    # Inside: burned houses, scaffolding, the keep (N) and a yard in front of it.
    for i, (x, z, rot) in enumerate([(-14, 8, 0.0), (14, 8, 0.4), (-14, -6, math.pi / 2), (15, -8, 0.0)]):
        hut(c, dz, f"fort_ruin_{i}", x, z, rot, "building_destroyed", w=5, d=4)
    hide(box("fort_keep", c["buildings"], (9, 4, 5), (2, -20), m["stone"], mk7_nav="block"))
    dz.k("building_castle_blue", 2, -20, 0.0, fit=(9.0, 5.5))
    dz.k("building_scaffolding", -9, -18, 0.0, h=3.6)
    flag(dz, "flag_blue", -2, -14, math.pi / 2, 6.0)
    flag(dz, "flag_blue", 7, -14, math.pi / 2, 6.0)
    for x, z, n in ((-18, 14, 3), (18, -21, 3), (-18, -21, 3), (10, 14, 3)):
        dz.clutter(x, z, n, 1.2)
    marker("area_fort_keep", c["markers"], 2, -12, mk7_marker="area", mk7_radius=10)

    # Graveyard of the tomb robbers (SW): rows of grave stones and dug-up mounds.
    plane("graveyard", c["terrain"], 26, 20, (-38, 36), m["dirt"], y=0.012)
    for row in range(3):
        for col in range(5):
            x, z = -48 + col * 5, 30 + row * 6
            dz.k("resource_stone", x, z, dz.rng.uniform(-0.2, 0.2), w=0.9, d=0.5, sy=1.1)
    for x, z in ((-30, 44), (-44, 44), (-28, 30)):
        dz.k("building_dirt", x, z, dz.rng.uniform(0, math.tau), w=2.4, d=2.4, sy=0.6)
    tents(c, dz, [(-26, 44)], "robber")
    dz.k("wheelbarrow", -34, 26, 0.6, h=0.9)

    # Ruins with wolves (NW): old foundations and broken walls.
    for i, (x, z, rot) in enumerate([(-42, -38, 0.2), (-34, -46, 0.0), (-46, -26, math.pi / 2)]):
        hut(c, dz, f"nw_ruin_{i}", x, z, rot, "building_destroyed", w=4.5, d=3.5)
    pebbles(dz, -38, -36, 3, 14, 18)

    # Far bank (E): a meadow where the golden-tusk boars graze.
    plane("east_meadow", c["terrain"], 20, 40, (48, 0), m["meadow"], y=0.011)

    def busy(x, z, pad=0.0):
        return (near_frame(x, z, pad) or (29 - pad < x < 38 + pad)  # river
                or (-24 - pad < x < 24 + pad and -28 - pad < z < 20 + pad)  # fort
                or (-52 - pad < x < -24 + pad and 24 - pad < z < 48 + pad)  # graveyard
                or (-54 - pad < x < -24 + pad and -52 - pad < z < -20 + pad)  # NW ruins
                or (38 - pad < x < 58 + pad and -22 - pad < z < 22 + pad))  # boars

    scatter(c, dz, rnd, 56, busy, pine=0.6)
    grass(dz, 520, busy)
    dz.build(c["props"])


# ── Lv 44–50 ─────────────────────────────────────────────────────────────────────────────────────────────────
def songpan_highlands():
    """Lv 44–50: the Songpan highlands at the edge of the Tibetan plateau, the end of the road for now. A lake
    in the middle; snow wolves (NW), Qiang warriors' camp (SW), highland boars (SE), Tubo raiders (NE) and the
    Tubo warlord's walled camp (N)."""
    reset()
    rnd = random.Random(71)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(73)
    frame(c, dz, "min_river_fort", None, flag_colour="flag_red", road=False)
    plane("highland_grass", c["terrain"], 2 * HALF, 2 * HALF, (0, 0), gm["highland"], y=0.005)
    plane("road_south", c["terrain"], 5, 32, (0, 42), m["dirt"], y=0.015)

    # Lake (centre) with the road going round it.
    plane("lake", c["terrain"], 22, 14, (0, -2), m["water"], y=0.03, mk7_area="water")
    river(dz, [(-11, 11)], -2, 14, 0.03)
    plane("lake_path_w", c["terrain"], 4, 40, (-15, 8), m["dirt"], y=0.015)
    plane("lake_path_n", c["terrain"], 34, 4, (0, -16), m["dirt"], y=0.015)
    plane("road_north", c["terrain"], 5, 18, (0, -27), m["dirt"], y=0.015)
    plane("lake_path_s", c["terrain"], 15, 4, (-7.5, 28), m["dirt"], y=0.015)

    # Rocky outcrops scattered over the plateau (impassable).
    for i, (x0, z0, x1, z1) in enumerate([(-58, -2, -46, 10), (46, -6, 58, 6), (-10, 14, 6, 22)]):
        cliff(c, dz, f"outcrop_{i}", x0, z0, x1, z1, rnd, peaks=False)

    # Snow wolves (NW): boulders and pale scree.
    plane("scree_nw", c["terrain"], 28, 26, (-34, -32), gm["rock"], y=0.011)
    for i in range(12):
        a, r = rnd.uniform(0, math.tau), rnd.uniform(13, 18)
        nav_rock(f"nw_rock_{i}", c["props"], -34 + math.cos(a) * r, -32 + math.sin(a) * r, dz, dz.rng,
                 rnd.uniform(1.2, 2.1))
    pebbles(dz, -34, -32, 2, 12, 16)

    # Qiang warriors' camp (SW): tents in a ring of stone fences.
    tents(c, dz, [(-42, 30), (-30, 36), (-40, 40)], "qiang")
    for x0, z0, x1, z1 in ((-50, 22, -26, 22), (-50, 22, -50, 46), (-50, 46, -30, 46)):
        dz.kit.row("fence_stone_straight", x0, z0, x1, z1, 1.1)
    flag(dz, "flag_red", -36, 28, math.pi / 2, 5.0)
    dz.k("building_well_red", -32, 26, 0.0, h=2.6)

    # Highland boars (SE): open pasture.
    plane("pasture_se", c["terrain"], 28, 24, (36, 30), m["meadow"], y=0.011)
    pebbles(dz, 36, 30, 3, 12, 10)

    # Tubo raiders (NE): their tents and horse lines (crates and sacks) by the outcrop.
    tents(c, dz, [(28, -22), (40, -26), (30, -34)], "tubo")
    for x, z in ((44, -16), (26, -14)):
        dz.clutter(x, z, 4, 1.4)
    flag(dz, "flag_yellow", 36, -18, math.pi / 2, 5.0)

    # The warlord's walled camp (N): stone walls with a gate south, a hall and tall banners.
    plane("warlord_yard", c["terrain"], 26, 18, (0, -45), m["dirt"], y=0.012)
    stone_wall(c, dz, "warlord_s_w", -13, -36, -4, -36, height=3.2)
    stone_wall(c, dz, "warlord_s_e", 4, -36, 13, -36, height=3.2)
    stone_wall(c, dz, "warlord_w", -13, -52, -13, -36, height=3.2)
    stone_wall(c, dz, "warlord_e", 13, -52, 13, -36, height=3.2)
    stone_wall(c, dz, "warlord_n_w", -13, -52, -8, -52, height=3.2)
    stone_wall(c, dz, "warlord_n_e", 8, -52, 13, -52, height=3.2)
    hide(box("warlord_hall", c["buildings"], (8, 3, 4.5), (-2, -47), m["wood"], mk7_nav="block"))
    dz.k("building_barracks_yellow", -2, -47, 0.0, fit=(8.0, 5.0))
    for x in (-9, 9):
        flag(dz, "flag_yellow", x, -40, math.pi / 2, 6.5)
    for x, z, n in ((-10, -38.5, 3), (10, -38.5, 3)):
        dz.clutter(x, z, n, 1.0)
    marker("area_warlord_camp", c["markers"], 0, -43, mk7_marker="area", mk7_radius=12)
    # The onward road is not built yet: a closed stone gate at the north edge.
    dz.kit.row("fence_stone_straight_gate", -4, -57, 4, -57, 1.6)

    def busy(x, z, pad=0.0):
        return (near_frame(x, z, pad) or (-12 - pad < x < 12 + pad and -10 - pad < z < 6 + pad)  # lake
                or (-60 < x < -44 + pad and -4 - pad < z < 12 + pad) or (44 - pad < x < 60 and -8 - pad < z < 8 + pad)
                or (-12 - pad < x < 8 + pad and 12 - pad < z < 24 + pad)  # outcrops
                or (-18 - pad < x < -12 + pad and -14 < z < 30)  # path west of the lake
                or (-54 - pad < x < -16 + pad and -52 - pad < z < -12 + pad)  # wolves
                or (-52 - pad < x < -24 + pad and 20 - pad < z < 48 + pad)  # Qiang
                or (20 - pad < x < 52 + pad and 16 - pad < z < 44 + pad)  # boars
                or (20 - pad < x < 50 + pad and -40 - pad < z < -10 + pad)  # Tubo
                or (-15 - pad < x < 15 + pad and -56 - pad < z < -14 + pad))  # warlord, road north

    scatter(c, dz, rnd, 40, busy, pine=0.35, kinds=("pine",), scale=(0.8, 1.1))
    grass(dz, 700, busy)
    dz.build(c["props"])


SCENES = {
    "hanzhong_basin": hanzhong_basin,
    "jianmen_pass": jianmen_pass,
    "bashu_bamboo_forest": bashu_bamboo_forest,
    "min_river_fort": min_river_fort,
    "songpan_highlands": songpan_highlands,
}
