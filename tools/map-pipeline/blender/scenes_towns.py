"""Two walled towns (Luoyang and Chengdu), each the hub of its own Lv 10–50 leveling route, so players spread
out over three routes instead of all queueing on one chain (the third route is the Liangzhou chain from the
Qinling foothills, scenes_liangzhou.py).

    changan_outskirts ──N── luoyang_city ──W── chengdu_city
                             │N                 │N
                        mangshan_tombs (10–22)  dujiang_weir (10–22)
                             │N                 │N
                        yique_gorge (22–36)     qingcheng_mountain (22–36)
                             │N                 │N
                        hulao_pass (36–50)      emei_foothills (36–50)

A town is a safe zone everywhere: city walls with four gates, a paved square with the spawn point, a merchant
and a blacksmith, and warp gates outside the wall gates. The field zones share the frame of the Liangzhou
zones (south waystation and gate back at (0, 56), gate onward at (0, -56)) and are composed from a few kinds
of hunting ground so each looks different: four quarters, a boss compound on the road north and an optional
river across the middle.
"""
import math
import random

from mk7_blender import box, marker, plane, reset, standard_materials
from scenes import Dresser, _colls, border, flag, hide, nav_palisade, nav_rock, nav_tree, river, warp_gate
from scenes_liangzhou import HALF, ground_mats, hut, near_frame, pebbles, scatter, stone_wall, tents, grass

# ── towns ────────────────────────────────────────────────────────────────────────────────────────────────────
WALL = 40  # city wall half-size
TOWN_GATES = {"south": (0, 56), "north": (0, -56), "west": (-56, 0), "east": (56, 0)}


def town(seed, colour, roofs, links, palace="building_castle_red", spawn_name="spawn_square"):
    """A walled town: `links` maps a side (north/south/west/east) to the zone its warp gate leads to."""
    reset()
    rnd = random.Random(seed)
    c = _colls()
    m = standard_materials()
    gm = ground_mats()
    dz = Dresser(seed + 1)
    plane("ground", c["terrain"], 2 * HALF, 2 * HALF, (0, 0), m["grass"], mk7_nav="walkable")
    border(dz, c["terrain"], HALF)
    # The whole town map is a safe zone (no monsters, no fighting).
    plane("safe_zone_town", c["nav"], 2 * HALF, 2 * HALF, (0, 0), None, y=0.01, mk7_area="safe_zone", mk7_helper=True)

    # Streets: a cross from gate to gate, the square in the middle, roads out to the warp gates.
    plane("street_ns", c["terrain"], 7, 2 * HALF - 4, (0, 0), m["dirt"], y=0.015)
    plane("street_we", c["terrain"], 2 * HALF - 4, 7, (0, 0), m["dirt"], y=0.015)
    plane("square", c["terrain"], 26, 26, (0, 0), m["earth"], y=0.02)
    plane("inner_ground", c["terrain"], 2 * WALL, 2 * WALL, (0, 0), gm["paddy"], y=0.008)

    # City walls with a gate in the middle of each side, towers at the corners and beside the gates.
    for side, (x0, z0, x1, z1) in {"n": (-WALL, -WALL, WALL, -WALL), "s": (-WALL, WALL, WALL, WALL),
                                   "w": (-WALL, -WALL, -WALL, WALL), "e": (WALL, -WALL, WALL, WALL)}.items():
        if z0 == z1:
            stone_wall(c, dz, f"wall_{side}_a", x0, z0, -5, z1, height=4.2)
            stone_wall(c, dz, f"wall_{side}_b", 5, z0, x1, z1, height=4.2)
            towers = [(-6.4, z0), (6.4, z0)]
        else:
            stone_wall(c, dz, f"wall_{side}_a", x0, z0, x1, -5, height=4.2)
            stone_wall(c, dz, f"wall_{side}_b", x0, 5, x1, z1, height=4.2)
            towers = [(x0, -6.4), (x0, 6.4)]
        for i, (x, z) in enumerate(towers):
            hide(box(f"gate_tower_{side}_{i}", c["buildings"], (2.6, 7, 2.6), (x, z), m["stone"], mk7_nav="block"))
            dz.k(f"building_tower_B_{roofs}", x, z, 0.0, h=8.0, w=3.0, d=3.0)
    for x, z in ((-WALL, -WALL), (WALL, -WALL), (-WALL, WALL), (WALL, WALL)):
        hide(box(f"corner_{x}_{z}", c["buildings"], (3, 6, 3), (x, z), m["stone"], mk7_nav="block"))
        dz.k(f"building_tower_A_{roofs}", x, z, 0.0, h=7.0, w=3.2, d=3.2)

    # Blocks of houses in the four quarters inside the walls, leaving the streets and square clear.
    kinds = [f"building_home_A_{roofs}", f"building_home_B_{roofs}", f"building_home_A_{roofs}",
             f"building_tavern_{roofs}", f"building_market_{roofs}", f"building_home_B_{roofs}"]
    n = 0
    for qx in (-1, 1):
        for qz in (-1, 1):
            for row in range(3):
                for col in range(3):
                    x = qx * (12 + col * 9.0)
                    z = qz * (12 + row * 9.0)
                    if qz < 0 and qx < 0 and row == 2 and col == 2:
                        continue  # an open yard in each corner keeps the town from feeling packed
                    if (qz < 0 and abs(x) < 22 and row >= 1) or (qx > 0 and qz > 0 and row == 0 and col == 0):
                        continue  # the palace block (north) and the smithy (south-east)
                    piece = kinds[(n + rnd.randrange(3)) % len(kinds)]
                    rot = 0.0 if qz > 0 else math.pi
                    hide(box(f"house_{n}", c["buildings"], (6, 3, 5), (x, z), m["earth"], rot_y=rot, mk7_nav="block"))
                    dz.k(piece, x, z, rot, w=5.8, d=4.9, sy=5.8)
                    if rnd.random() < 0.5:
                        dz.clutter(x + qx * 3.8, z - qz * 3.4, 2, 0.8)
                    n += 1
    # Governor's palace at the top of the north street, the smithy and the market stalls by the square.
    hide(box("palace", c["buildings"], (14, 6, 9), (0, -28), m["red"], mk7_nav="block"))
    dz.k(palace, 0, -28, math.pi, fit=(14.0, 9.5))
    for x in (-9, 9):
        flag(dz, f"flag_{colour}", x, -22, math.pi / 2, 7.0)
    hide(box("smithy", c["buildings"], (6, 3, 5), (12, 12), m["earth"], mk7_nav="block"))
    dz.k(f"building_blacksmith_{roofs}", 12, 12, 0.0, fit=(6.0, 5.2))
    for x, z in ((-9, 9), (-11, 6), (9, -9), (-9, -9)):
        dz.k("crate_open", x, z, rnd.uniform(0, math.tau), h=0.85)
    dz.k(f"building_well_{roofs}", -6, -6, 0.3, h=2.6)
    flag(dz, f"flag_{colour}", 0, -10, math.pi / 2, 8.0)
    for x, z, nn in ((-10, 10, 3), (10, -10, 3), (-10, -10, 2), (8.5, 8.5, 3)):
        dz.clutter(x, z, nn, 1.0)

    # Outside the walls: fields and trees out to the forest border.
    for i in range(4):
        x = rnd.choice((-1, 1)) * rnd.uniform(44, 54)
        z = rnd.choice((-1, 1)) * rnd.uniform(44, 54)
        plane(f"field_{i}", c["terrain"], 8, 6, (x, z), m["meadow"], y=0.011)

    def busy(x, z, pad=0.0):
        return (max(abs(x), abs(z)) < WALL + 3 + pad or abs(x) < 6 + pad or abs(z) < 6 + pad)

    scatter(c, dz, rnd, 50, busy, pine=0.8, kinds=("broad", "pine"))
    grass(dz, 380, busy)

    for side, zone in links.items():
        x, z = TOWN_GATES[side]
        warp_gate(dz, x, z, 0.0 if side in ("north", "south") else math.pi / 2, f"flag_{colour}")
        marker(f"portal_{zone}", c["markers"], x, z, mk7_marker="portal", mk7_target_zone=zone, mk7_radius=2.5)
    dz.build(c["props"])
    marker(spawn_name, c["markers"], 0, 6, mk7_marker="spawn")
    return c


def town_npcs(c, merchant, smith):
    marker(f"npc_{merchant}", c["markers"], -5, 4, mk7_marker="npc", mk7_npc_id=merchant)
    marker(f"npc_{smith}", c["markers"], 9, 7.5, mk7_marker="npc", mk7_npc_id=smith)


def luoyang_city():
    """Luoyang, the eastern capital: hub of the Luoyang route (Mangshan, Yique, Hulao) and the road to Chengdu."""
    c = town(101, "red", "red", {"south": "changan_outskirts", "west": "chengdu_city", "north": "mangshan_tombs"})
    town_npcs(c, "luoyang_merchant", "luoyang_smith")


def chengdu_city():
    """Chengdu, capital of Shu: hub of the Chengdu route (Dujiang weir, Qingcheng, Emei) and the road to Luoyang."""
    c = town(111, "blue", "blue", {"east": "luoyang_city", "north": "dujiang_weir"}, palace="building_castle_blue")
    town_npcs(c, "chengdu_merchant", "chengdu_smith")


# ── field zones ──────────────────────────────────────────────────────────────────────────────────────────────
QUARTERS = {"sw": (-34, 28), "se": (34, 28), "nw": (-34, -30), "ne": (34, -30)}
BOSS = (0, -36)


def _quarter(c, dz, rnd, key, kind, colour):
    """Dress one hunting ground. The middle (radius ~8) stays open for the monsters spawned there."""
    m = standard_materials()
    cx, cz = QUARTERS[key]
    p = f"{key}_{kind}"
    if kind == "camp":
        plane(f"{p}_yard", c["terrain"], 26, 22, (cx, cz), m["dirt"], y=0.012)
        tents(c, dz, [(cx - 10, cz - 7), (cx + 10, cz - 7), (cx + 9, cz + 8)], p)
        flag(dz, f"flag_{colour}", cx - 9, cz + 7, math.pi / 2, 4.6)
        dz.k("weaponrack", cx, cz - 9.5, 0.0, w=1.5, d=0.6, sy=1.7 / 0.24)
    elif kind == "woods":
        for i in range(16):
            a, r = rnd.uniform(0, math.tau), rnd.uniform(10, 16)
            nav_tree(f"{p}_tree_{i}", c["props"], cx + math.cos(a) * r, cz + math.sin(a) * r * 0.85, dz, dz.rng,
                     rnd.uniform(1.0, 1.35))
        pebbles(dz, cx, cz, 2, 8, 6)
    elif kind == "rocks":
        plane(f"{p}_scree", c["terrain"], 28, 24, (cx, cz), ground_mats()["rock"], y=0.011)
        for i in range(14):
            a, r = rnd.uniform(0, math.tau), rnd.uniform(11, 15)
            nav_rock(f"{p}_rock_{i}", c["props"], cx + math.cos(a) * r, cz + math.sin(a) * r * 0.85, dz, dz.rng,
                     rnd.uniform(1.1, 1.9))
        pebbles(dz, cx, cz, 2, 10, 14)
    elif kind == "ruins":
        plane(f"{p}_floor", c["terrain"], 26, 22, (cx, cz), ground_mats()["ash"], y=0.011)
        for i, (dx, dzz, rot) in enumerate([(-10, -6, 0.2), (9, -8, 0.0), (-8, 8, math.pi / 2), (10, 7, 0.5)]):
            hut(c, dz, f"{p}_ruin_{i}", cx + dx, cz + dzz, rot, "building_destroyed", w=4.5, d=3.5)
        pebbles(dz, cx, cz, 3, 11, 12)
    elif kind == "marsh":
        plane(f"{p}_floor", c["terrain"], 28, 24, (cx, cz), m["meadow"], y=0.011)
        for i, (dx, dzz, w, d) in enumerate([(-10, -7, 7, 4), (10, 7, 6, 4)]):
            plane(f"{p}_pond_{i}", c["terrain"], w, d, (cx + dx, cz + dzz), m["water"], y=0.03, mk7_area="water")
            river(dz, [(cx + dx - w / 2, cx + dx + w / 2)], cz + dzz, d, 0.03)
        for _ in range(20):
            dz.k(dz.rng.choice(("waterplant_A", "waterplant_B", "waterplant_C")), cx + dz.rng.uniform(-13, 13),
                 cz + dz.rng.uniform(-11, 11), dz.rng.uniform(0, math.tau), h=dz.rng.uniform(0.6, 1.0))
    elif kind == "farm":
        for i in range(2):
            for j in range(2):
                plane(f"{p}_field_{i}_{j}", c["terrain"], 9, 7, (cx - 6 + i * 12, cz - 5 + j * 10),
                      ground_mats()["paddy"], y=0.011)
        dz.kit.row("fence_wood_straight", cx - 13, cz - 11, cx + 13, cz - 11, 1.1)
        hut(c, dz, f"{p}_farmhouse", cx + 12, cz + 9, 0.0, "building_home_A_yellow", w=6, d=4.5)
        dz.k("building_windmill_yellow", cx - 13, cz + 10, 0.0, h=7.0, w=3.0, d=3.0)
        hide(box(f"{p}_mill", c["buildings"], (3, 6, 3), (cx - 13, cz + 10), m["wood"], mk7_nav="block"))
    elif kind == "graves":
        plane(f"{p}_ground", c["terrain"], 26, 22, (cx, cz), m["dirt"], y=0.012)
        for row in range(3):
            for col in range(5):
                if row == 1 and 1 <= col <= 3:
                    continue
                dz.k("resource_stone", cx - 10 + col * 5, cz - 8 + row * 8, dz.rng.uniform(-0.2, 0.2),
                     w=0.9, d=0.5, sy=1.1)
        for dx, dzz in ((-12, 9), (12, -9), (11, 9)):
            dz.k("building_dirt", cx + dx, cz + dzz, dz.rng.uniform(0, math.tau), w=2.4, d=2.4, sy=0.6)
    else:
        raise ValueError(kind)


def _boss(c, dz, kind, colour):
    """The boss compound on the road north: x -11..11, z -46..-26, entrance in the south wall."""
    m = standard_materials()
    x0, x1, z0, z1 = -11, 11, -46, -26
    plane("boss_floor", c["terrain"], 22, 20, (0, (z0 + z1) / 2), m["dirt"], y=0.013)
    if kind == "stockade":
        for name, seg in {"s_w": (x0, z1, -4, z1), "s_e": (4, z1, x1, z1), "n": (x0, z0, x1, z0),
                          "w": (x0, z0, x0, z1), "e": (x1, z0, x1, z1)}.items():
            nav_palisade(f"boss_{name}", c["buildings"], *seg, dz, height=3.0)
        hall = f"building_barracks_{'green' if colour == 'green' else 'red'}"
    elif kind == "walled":
        for name, seg in {"s_w": (x0, z1, -4, z1), "s_e": (4, z1, x1, z1), "n": (x0, z0, x1, z0),
                          "w": (x0, z0, x0, z1), "e": (x1, z0, x1, z1)}.items():
            stone_wall(c, dz, f"boss_{name}", *seg, height=3.4)
        hall = f"building_barracks_{'blue' if colour == 'blue' else 'yellow'}"
    elif kind == "shrine":
        plane("shrine_floor", c["terrain"], 14, 10, (0, -38), m["stone"], y=0.02)
        for x in (-8, 8):
            hide(box(f"shrine_ruin_{x}", c["buildings"], (2.5, 2.4, 3), (x, -36), m["stone"], mk7_nav="block"))
            dz.k("building_destroyed", x, -36, math.pi / 2 * (x > 0), w=2.8, d=3.3, sy=2.8)
        hall = None
        hide(box("shrine_stage", c["buildings"], (6, 1.4, 3.5), (0, -43), m["stone"], mk7_nav="block"))
        dz.k("building_stage_B", 0, -43, 0.0, w=6.4, d=3.8, sy=1.6)
    else:
        raise ValueError(kind)
    if hall:
        hide(box("boss_hall", c["buildings"], (8, 3, 4.5), (0, -42), m["wood"], mk7_nav="block"))
        dz.k(hall, 0, -42, 0.0, fit=(8.0, 5.0))
    for x in (-5, 5):
        flag(dz, f"flag_{colour}", x, -30, math.pi / 2, 5.5)
    marker("area_boss", c["markers"], 0, -36, mk7_marker="area", mk7_radius=11)


def field(seed, back, onward, colour, quarters, boss, centre=None, ground=None, trees=("pine", "broad"), n_trees=60):
    """A Lv field zone of a town route: frame, four hunting grounds, a boss compound and an optional centre."""
    from scenes_liangzhou import frame

    reset()
    rnd = random.Random(seed)
    c = _colls()
    m = standard_materials()
    dz = Dresser(seed + 3)
    frame(c, dz, back, onward, flag_colour=f"flag_{colour}", road=False)
    if ground:
        plane("zone_ground", c["terrain"], 2 * HALF, 2 * HALF, (0, 0), ground_mats()[ground], y=0.005)
    plane("road_south", c["terrain"], 5, 34, (0, 41), m["dirt"], y=0.015)
    plane("road_mid", c["terrain"], 5, 22, (0, 13), m["dirt"], y=0.015)
    for x in (-14, 14):  # the road forks round the boss compound
        plane(f"road_fork_{x}", c["terrain"], 4, 36, (x, -36), m["dirt"], y=0.015)
    plane("road_fork_s", c["terrain"], 32, 4, (0, -22), m["dirt"], y=0.015)
    plane("road_fork_n", c["terrain"], 32, 4, (0, -50), m["dirt"], y=0.015)

    if centre == "river":  # west→east at z 2..7, fords at the road and both sides
        spans = [(-HALF, -44), (-38, -3), (3, 38), (44, HALF)]
        for i, (x0, x1) in enumerate(spans):
            plane(f"river_{i}", c["terrain"], x1 - x0, 5, ((x0 + x1) / 2, 4.5), m["water"], y=0.03,
                  mk7_area="water")
        river(dz, spans, 4.5, 5, 0.03)

    for key, kind in quarters.items():
        _quarter(c, dz, rnd, key, kind, colour)
    _boss(c, dz, boss, colour)

    def busy(x, z, pad=0.0):
        if near_frame(x, z, pad) or (abs(x) < 17 + pad and -54 - pad < z < -20 + pad):
            return True
        if centre == "river" and 1 - pad < z < 8 + pad:
            return True
        return any(abs(x - qx) < 17 + pad and abs(z - qz) < 15 + pad for qx, qz in QUARTERS.values())

    scatter(c, dz, rnd, n_trees, busy, pine=0.75, kinds=trees)
    grass(dz, 520, busy)
    dz.build(c["props"])


def mangshan_tombs():
    """Lv 10–22 north of Luoyang: the Mangshan hills of imperial tombs."""
    field(201, "luoyang_city", "yique_gorge", "red",
          {"sw": "farm", "se": "woods", "nw": "graves", "ne": "camp"}, "stockade")


def yique_gorge():
    """Lv 22–36: the Yi River gorge (Longmen), river across the middle, rocky slopes and a cliff shrine."""
    field(211, "mangshan_tombs", "hulao_pass", "yellow",
          {"sw": "marsh", "se": "rocks", "nw": "ruins", "ne": "camp"}, "shrine", centre="river", ground="rock",
          n_trees=40)


def hulao_pass():
    """Lv 36–50: Hulao, the pass east of Luoyang, with a walled fort held by the rebels."""
    field(221, "yique_gorge", None, "blue",
          {"sw": "ruins", "se": "camp", "nw": "rocks", "ne": "woods"}, "walled", ground="ash", trees=("pine",))


def dujiang_weir():
    """Lv 10–22 north-west of Chengdu: the Dujiang weir and its irrigated fields on the Min River."""
    field(231, "chengdu_city", "qingcheng_mountain", "green",
          {"sw": "farm", "se": "marsh", "nw": "woods", "ne": "camp"}, "stockade", centre="river",
          ground="paddy")


def qingcheng_mountain():
    """Lv 22–36: the forested slopes of Mount Qingcheng, with a Taoist shrine overrun by bandits."""
    field(241, "dujiang_weir", "emei_foothills", "green",
          {"sw": "woods", "se": "ruins", "nw": "camp", "ne": "rocks"}, "shrine", ground="forest",
          trees=("broad", "pine"), n_trees=150)


def emei_foothills():
    """Lv 36–50: the foothills of Mount Emei, the end of the Chengdu route for now."""
    field(251, "qingcheng_mountain", None, "yellow",
          {"sw": "rocks", "se": "graves", "nw": "marsh", "ne": "camp"}, "walled", ground="highland",
          trees=("pine",), n_trees=50)


SCENES = {
    "luoyang_city": luoyang_city,
    "chengdu_city": chengdu_city,
    "mangshan_tombs": mangshan_tombs,
    "yique_gorge": yique_gorge,
    "hulao_pass": hulao_pass,
    "dujiang_weir": dujiang_weir,
    "qingcheng_mountain": qingcheng_mountain,
    "emei_foothills": emei_foothills,
}
