"""
Scene props for the ink-style zones: timber-frame houses with curved tiled roofs, tents, palisades, watchtowers,
a gate arch, school pillars, huts, pines and broadleaf trees, scholar rocks and grass tufts.

Each function returns a MeshBuilder in local Blender coordinates (z up, origin on the ground at the footprint
centre, front = -Y = game south, which faces the default camera). scenes.py places them with `place()` and
merges a whole zone's props into one mesh. Navigation never comes from these meshes: scenes.py keeps the old
simple footprint boxes as hidden helpers (mk7_helper), so the navgrid stays exactly the same.
"""
import math
import random

from mathutils import Vector

from mk7_blender import material
from mk7_mesh import MeshBuilder, Ring, place


def mats():
    return {
        "plaster": material("plaster", (0.86, 0.8, 0.68)),
        "earth": material("rammed_earth", (0.62, 0.5, 0.36)),
        "stone": material("stone", (0.55, 0.54, 0.5)),
        "stone_dark": material("stone_dark", (0.36, 0.36, 0.35)),
        "tile": material("roof_tile", (0.24, 0.24, 0.27)),
        "ridge": material("roof_ridge", (0.16, 0.16, 0.18)),
        "wood": material("wood", (0.4, 0.26, 0.16)),
        "wood_dark": material("wood_dark", (0.2, 0.13, 0.09)),
        "red": material("lacquer_red", (0.6, 0.16, 0.12)),
        "gold": material("gilt", (0.78, 0.6, 0.3), 0.5),
        "canvas": material("tent_canvas", (0.82, 0.76, 0.62)),
        "canvas_red": material("tent_red", (0.62, 0.2, 0.15)),
        "thatch": material("thatch", (0.66, 0.56, 0.36)),
        "palisade": material("palisade", (0.45, 0.32, 0.2)),
        "bark": material("bark", (0.3, 0.22, 0.16)),
        "pine": material("pine_needles", (0.2, 0.33, 0.24)),
        "leaves": material("leaves", (0.36, 0.48, 0.26)),
        "leaves_dark": material("leaves_dark", (0.24, 0.38, 0.22)),
        "grass_tuft": material("grass_tuft", (0.32, 0.45, 0.22)),
        "rock": material("rock", (0.52, 0.5, 0.46)),
        "rope": material("rope", (0.55, 0.42, 0.25)),
        "ink": material("ink", (0.08, 0.07, 0.07)),
        "paper": material("paper_banner", (0.9, 0.85, 0.72)),
    }


def surface(b, rings, mat, smooth=False, cap0=False, cap1=True):
    """Quads between consecutive closed point rings (each CCW seen from above for upward-facing surfaces)."""
    ids = [[b.v(p) for p in r] for r in rings]
    n = len(rings[0])
    for r0, r1 in zip(ids, ids[1:]):
        for k in range(n):
            k1 = (k + 1) % n
            b.f((r0[k], r0[k1], r1[k1], r1[k]), mat, smooth)
    for cap, row, flip in ((cap0, ids[0], True), (cap1, ids[-1], False)):
        if cap:
            c = b.v(sum((b.verts[i] for i in row), Vector()) / len(row))
            for k in range(n):
                tri = (c, row[k], row[(k + 1) % n])
                b.f(tri[::-1] if flip else tri, mat, smooth)
    return ids


def rect_ring(ax, ay, z, nx, ny, lift=None):
    """Rectangle perimeter, CCW from above, nx points per x side and ny per y side; lift(u_corner, side) -> dz."""
    pts = []
    sides = (((-ax, -ay), (ax, -ay), nx), ((ax, -ay), (ax, ay), ny), ((ax, ay), (-ax, ay), nx), ((-ax, ay), (-ax, -ay), ny))
    for si, ((x0, y0), (x1, y1), n) in enumerate(sides):
        for i in range(n):
            u = i / n
            dz = lift(u, i, si) if lift else 0.0
            pts.append(Vector((x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, z + dz)))
    return pts


def roof(b, m, hw, hd, height, overhang=0.7, upturn=0.35, z0=0.0, tiles=True):
    """Hip roof with concave slopes, upturned corners and tile ridges. hw/hd: half size of the walls."""
    ex, ey = hw + overhang, hd + overhang
    rl = max(ex - ey, ex * 0.25)
    nx, ny, K = 14, 10, 7

    def ring(s, z_off=0.0, scale=1.0, corrugate=True):
        ax = (ex + (rl - ex) * s) * scale
        ay = (ey + (0.08 - ey) * s) * scale
        z = z0 + height * s ** 1.6 + z_off

        def lift(u, i, side):
            d = min(u, 1 - u) * 2
            c = max(0.0, 1 - d / 0.45) ** 2 * upturn * (1 - s) ** 2
            rib = 0.04 * (1 - s * 0.5) if (tiles and corrugate and i % 2 and 0 < s < 1) else 0.0
            return c + rib

        return rect_ring(ax, ay, z, nx, ny, lift)

    under = rect_ring(hw - 0.05, hd - 0.05, z0 - 0.14, nx, ny)
    fascia = ring(0.0, -0.14, corrugate=False)
    rings = [under, fascia] + [ring(k / K) for k in range(K + 1)]
    surface(b, rings, m["tile"], smooth=False, cap0=True, cap1=True)
    top = z0 + height
    # ridge beam with upturned ends, and hip ridges running down to the corners
    b.loft([Ring((x, 0, top + 0.08 + 0.18 * max(0.0, abs(x) / (rl + 0.25) - 0.7) * 3), 0.11, 0.1)
            for x in (-(rl + 0.25), -rl * 0.75, 0.0, rl * 0.75, rl + 0.25)], m["ridge"], segs=6, smooth=False)
    for sx in (1, -1):
        for sy in (1, -1):
            pts = []
            for k in range(K + 1):
                s = k / K
                ax = ex + (rl - ex) * s
                ay = ey + (0.08 - ey) * s
                z = z0 + height * s ** 1.6 + upturn * (1 - s) ** 2 + 0.06
                pts.append(Ring((sx * ax, sy * ay, z), 0.07, 0.07))
            b.loft(pts, m["ridge"], segs=5, smooth=False)


def pillar(b, mat, x, y, z0, z1, r=0.13, segs=8):
    b.loft([Ring((x, y, z0), r, r), Ring((x, y, z1), r, r)], mat, segs=segs, smooth=True)


def lattice(b, m, c, w, h, normal):
    """Window: dark frame with a lattice of bars, on a wall facing `normal` ('x' or 'y' axis sign)."""
    nx, ny = normal
    t = 0.06
    if ny:
        b.box((c[0], c[1] + ny * 0.02, c[2]), (w + 0.1, t, h + 0.1), m["wood_dark"])
        for k in range(1, 4):
            b.box((c[0] - w / 2 + w * k / 4, c[1] + ny * 0.05, c[2]), (0.035, t, h), m["red"])
        b.box((c[0], c[1] + ny * 0.05, c[2]), (w, t, 0.035), m["red"])
    else:
        b.box((c[0] + nx * 0.02, c[1], c[2]), (t, w + 0.1, h + 0.1), m["wood_dark"])
        for k in range(1, 4):
            b.box((c[0] + nx * 0.05, c[1] - w / 2 + w * k / 4, c[2]), (t, 0.035, h), m["red"])
        b.box((c[0] + nx * 0.05, c[1], c[2]), (t, w, 0.035), m["red"])


def house(w, d, wall_h=2.5, roof_h=1.7, m=None):
    """Timber-frame house on a stone platform: plaster walls, red pillars, a door and lattice windows."""
    m = m or mats()
    b = MeshBuilder()
    hw, hd = w / 2, d / 2
    base = 0.3
    b.box((0, 0, base / 2), (w + 0.5, d + 0.5, base), m["stone"])
    b.box((0, -hd - 0.45, 0.1), (1.6, 0.5, 0.2), m["stone"])  # step
    b.box((0, 0, base + wall_h / 2), (w - 0.1, d - 0.1, wall_h), m["plaster"])
    b.box((0, 0, base + 0.15), (w, d, 0.3), m["earth"])  # skirting
    for x in (-hw, -hw / 3, hw / 3, hw):
        for y in (-hd, hd):
            pillar(b, m["red"], x, y, base, base + wall_h)
    for y in (-hd / 3, hd / 3):
        for x in (-hw, hw):
            pillar(b, m["red"], x, y, base, base + wall_h)
    top = base + wall_h
    b.box((0, -hd, top - 0.12), (w + 0.1, 0.22, 0.24), m["wood_dark"])
    b.box((0, hd, top - 0.12), (w + 0.1, 0.22, 0.24), m["wood_dark"])
    b.box((-hw, 0, top - 0.12), (0.22, d + 0.1, 0.24), m["wood_dark"])
    b.box((hw, 0, top - 0.12), (0.22, d + 0.1, 0.24), m["wood_dark"])
    # door with a frame and two leaves
    b.box((0, -hd - 0.02, base + 1.0), (1.3, 0.1, 2.0), m["wood_dark"])
    for sx in (1, -1):
        b.box((0.31 * sx, -hd - 0.07, base + 0.95), (0.56, 0.06, 1.82), m["wood"])
        b.box((0.08 * sx, -hd - 0.11, base + 1.0), (0.05, 0.04, 0.05), m["gold"])
    for x in (-hw * 0.62, hw * 0.62):
        lattice(b, m, (x, -hd, base + 1.4), 0.9, 0.8, (0, -1))
    for y in (-hd * 0.3,):
        lattice(b, m, (hw, y, base + 1.4), 0.8, 0.7, (1, 0))
        lattice(b, m, (-hw, y, base + 1.4), 0.8, 0.7, (-1, 0))
    roof(b, m, hw, hd, roof_h, z0=top)
    return b


def tent(w, d, h, m=None, mat_key="canvas"):
    """Ridge tent along x with sagging canvas, end poles with pennants and a dark door flap at the front end."""
    m = m or mats()
    b = MeshBuilder()
    hw, hd = w / 2, d / 2
    n = 6
    rows = []
    for i in range(n + 1):
        x = -hw + w * i / n
        sag = 0.12 * math.sin(math.pi * i / n * 2) ** 2  # sags between the poles
        # profile from the front-bottom edge over the ridge to the back-bottom edge
        prof = [(-hd, 0.0), (-hd * 0.98, 0.45 * h), (-hd * 0.45, 0.82 * h - sag), (0, h - sag * 0.5),
                (hd * 0.45, 0.82 * h - sag), (hd * 0.98, 0.45 * h), (hd, 0.0)]
        rows.append([Vector((x, y, z)) for y, z in prof])
    ids = [[b.v(p) for p in r] for r in rows]
    for r0, r1 in zip(ids, ids[1:]):
        for k in range(len(r0) - 1):
            b.f((r0[k], r1[k], r1[k + 1], r0[k + 1]), m[mat_key], True)
    for row, flip in ((ids[0], True), (ids[-1], False)):  # end walls
        c = b.v(sum((b.verts[i] for i in row), Vector()) / len(row))
        for k in range(len(row) - 1):
            tri = (c, row[k + 1], row[k])
            b.f(tri[::-1] if flip else tri, m[mat_key], True)
    # door: a dark triangle on the front end (-x end faces the camera less, so put it on the -y side)
    b.box((0, -hd - 0.01, 0.55 * h * 0.5), (0.8, 0.04, 0.55 * h), m["wood_dark"])
    for x in (-hw - 0.05, hw + 0.05):
        pillar(b, m["wood"], x, 0, 0, h + 0.4, r=0.05, segs=6)
        b.strip([(x, 0, h + 0.38), (x + 0.25 * (1 if x > 0 else -1), 0.0, h + 0.3), (x + 0.5 * (1 if x > 0 else -1), 0.0, h + 0.33)],
                [0.18, 0.12, 0.03], (0, 1, 0), m["red"])
    for x in (-hw, hw):  # guy ropes
        for sy in (1, -1):
            b.loft([Ring((x, sy * 0.1, h - 0.1), 0.012, 0.012), Ring((x * 1.15, sy * (hd + 0.6), 0.0), 0.012, 0.012)],
                   m["rope"], segs=4)
    return b


def pavilion_tent(w, d, h, m=None):
    """Command tent: red walls with a white valance and a pointed roof, a banner on top."""
    m = m or mats()
    b = MeshBuilder()
    hw, hd = w / 2, d / 2
    wall = h * 0.42
    b.loft([Ring((0, 0, 0), hw, hd, fn=_squircle), Ring((0, 0, wall), hw, hd, fn=_squircle)], m["canvas_red"], segs=24,
           cap0=False, cap1=False)
    scallop = lambda d: 1.0 + 0.03 * math.cos(math.atan2(d.y, d.x) * 16)  # noqa: E731
    b.loft([Ring((0, 0, wall - 0.1), hw * 1.05, hd * 1.05, fn=_squircle),
            Ring((0, 0, wall + 0.25), hw * 1.08, hd * 1.08, fn=lambda d: _squircle(d) * scallop(d))],
           m["canvas"], segs=32, cap0=False, cap1=False)
    seams = lambda d: _squircle(d) * (1.0 + 0.025 * math.cos(math.atan2(d.y, d.x) * 12))  # noqa: E731 (roof panels)
    b.loft([Ring((0, 0, wall + 0.2), hw * 1.12, hd * 1.12, fn=seams), Ring((0, 0, wall + (h - wall) * 0.3), hw * 0.8, hd * 0.8, fn=seams),
            Ring((0, 0, wall + (h - wall) * 0.7), hw * 0.35, hd * 0.35, fn=seams), Ring((0, 0, h), 0.06, 0.06)], m["canvas_red"],
           segs=24, cap0=True, smooth=False)
    pillar(b, m["wood"], 0, 0, h - 0.1, h + 1.2, r=0.05, segs=6)
    b.strip([(0, 0, h + 1.15), (0.4, 0.0, h + 1.05), (0.8, 0.0, h + 1.1)], [0.4, 0.34, 0.3], (0, 1, 0), m["paper"])
    b.box((0, -hd - 0.02, 0.8), (1.2, 0.08, 1.6), m["wood_dark"])  # door opening
    for sx in (1, -1):  # tied-back door flaps
        b.strip([(0.62 * sx, -hd - 0.06, 1.6), (0.72 * sx, -hd - 0.1, 0.9), (0.66 * sx, -hd - 0.08, 0.1)], 0.35,
                (0, -1, 0), m["canvas"])
    return b


def _squircle(d):
    a = math.atan2(d.y, d.x)
    c, s = abs(math.cos(a)), abs(math.sin(a))
    return 1.0 / max(1e-3, (c ** 4 + s ** 4) ** 0.25)


def palisade(length, height, rng, m=None, thickness=0.8):
    """Row of sharpened logs along x with two binding beams on the outside (-y)."""
    m = m or mats()
    b = MeshBuilder()
    r = 0.17
    n = max(2, int(length / (r * 2.05)))
    for i in range(n):
        x = -length / 2 + (i + 0.5) * length / n
        hh = height * rng.uniform(0.92, 1.06)
        rr = r * rng.uniform(0.85, 1.05)
        b.loft([Ring((x, 0, 0), rr, rr), Ring((x, 0, hh - 0.3), rr, rr), Ring((x, 0, hh), 0.02, 0.02)],
               m["palisade"], segs=6, smooth=False, cap1=False, phase=rng.uniform(0, 1))
    for z in (height * 0.3, height * 0.72):
        b.box((0, -r - 0.05, z), (length, 0.1, 0.16), m["wood_dark"])
    return b


def watchtower(size, height, m=None):
    m = m or mats()
    b = MeshBuilder()
    s = size / 2
    deck = height * 0.72
    for x in (-s, s):
        for y in (-s, s):
            b.loft([Ring((x * 1.1, y * 1.1, 0), 0.11, 0.11), Ring((x * 0.9, y * 0.9, deck), 0.09, 0.09)], m["wood"], segs=6)
    for z in (deck * 0.35, deck * 0.7):  # cross braces
        for y in (-s, s):
            b.box((0, y, z), (size, 0.08, 0.1), m["wood_dark"])
        for x in (-s, s):
            b.box((x, 0, z), (0.08, size, 0.1), m["wood_dark"])
    b.box((0, 0, deck), (size + 0.5, size + 0.5, 0.15), m["wood"])
    for y in (-(s + 0.2), s + 0.2):
        b.box((0, y, deck + 0.45), (size + 0.5, 0.08, 0.7), m["wood"])
    for x in (-(s + 0.2), s + 0.2):
        b.box((x, 0, deck + 0.45), (0.08, size + 0.5, 0.7), m["wood"])
    for x in (-s, s):
        for y in (-s, s):
            pillar(b, m["wood"], x * 0.95, y * 0.95, deck, height - 0.1, r=0.06, segs=6)
    roof(b, m, s, s, 0.9, overhang=0.45, upturn=0.25, z0=height - 0.1)
    return b


def gate_arch(span, height, m=None):
    """Lintel over the camp gate: a red signboard with gilt frame and its own small tiled roof."""
    m = m or mats()
    b = MeshBuilder()
    b.box((0, 0, height), (span, 0.3, 0.35), m["wood_dark"])
    b.box((0, -0.18, height - 0.6), (2.6, 0.08, 1.1), m["gold"])
    b.box((0, -0.23, height - 0.6), (2.4, 0.06, 0.95), m["red"])
    for k, x in enumerate((-0.6, 0.0, 0.6)):  # three brushed characters, abstract strokes
        b.box((x, -0.27, height - 0.45), (0.3, 0.03, 0.06), m["ink"])
        b.box((x, -0.27, height - 0.7), (0.06, 0.03, 0.42), m["ink"], rot=(0, 0.15 * (k - 1), 0))
        b.box((x, -0.27, height - 0.82), (0.26, 0.03, 0.05), m["ink"], rot=(0, -0.2, 0))
    roof(b, m, span / 2 - 0.3, 0.25, 0.7, overhang=0.45, upturn=0.25, z0=height + 0.2)
    return b


def school_pillar(m=None, banner=None):
    m = m or mats()
    b = MeshBuilder()
    b.loft([Ring((0, 0, 0), 0.5, 0.5), Ring((0, 0, 0.25), 0.5, 0.5), Ring((0, 0, 0.35), 0.38, 0.38)], m["stone"], segs=8,
           smooth=False, cap0=False)
    b.loft([Ring((0, 0, 0.35), 0.3, 0.3), Ring((0, 0, 3.0), 0.27, 0.27)], m["red"], segs=12)
    b.loft([Ring((0, 0, 3.0), 0.34, 0.34), Ring((0, 0, 3.15), 0.42, 0.42), Ring((0, 0, 3.22), 0.2, 0.2)], m["gold"], segs=10,
           smooth=False)
    # coiled ornament band and a hanging banner on the front
    b.loft([Ring((0, 0, 2.6), 0.31, 0.31), Ring((0, 0, 2.72), 0.31, 0.31)], m["gold"], segs=12, cap0=False, cap1=False)
    col = m[banner] if banner else m["paper"]
    b.strip([(0, -0.32, 2.5), (0, -0.34, 1.7), (0.03, -0.33, 1.0)], 0.4, (1, 0, 0), col)
    b.box((0, -0.36, 2.05), (0.18, 0.02, 0.6), m["ink"])
    return b


def weapon_rack(w, m=None):
    m = m or mats()
    b = MeshBuilder()
    for x in (-w / 2 + 0.1, w / 2 - 0.1):
        b.box((x, 0, 0.7), (0.1, 0.5, 1.4), m["wood"])
    b.box((0, 0, 1.25), (w, 0.08, 0.1), m["wood_dark"])
    b.box((0, 0, 0.35), (w, 0.3, 0.08), m["wood_dark"])
    n = int(w / 0.3)
    for i in range(n):
        x = -w / 2 + 0.25 + i * (w - 0.5) / max(1, n - 1)
        tilt = 0.12
        b.loft([Ring((x, 0.08, 0.3), 0.025, 0.025), Ring((x, -0.04, 1.25), 0.025, 0.025),
                Ring((x, -0.06 - tilt * 0.6, 2.0), 0.02, 0.02)], m["wood"], segs=5)
        b.loft([Ring((x, -0.07 - tilt * 0.6, 2.0), 0.035, 0.012), Ring((x, -0.08 - tilt * 0.7, 2.2), 0.003, 0.003)], m["stone_dark"],
               segs=4, smooth=False)
        b.loft([Ring((x, -0.06 - tilt * 0.6, 1.98), 0.04, 0.04), Ring((x, -0.05 - tilt * 0.6, 1.88), 0.015, 0.015)], m["red"],
               segs=6)
    return b


def hut(w, d, h, rng, m=None):
    """Bandit hut: plank walls and a ragged thatch roof."""
    m = m or mats()
    b = MeshBuilder()
    hw, hd = w / 2, d / 2
    wall = h * 0.6
    n = int(w / 0.32)
    for side in (-1, 1):
        for i in range(n):
            x = -hw + (i + 0.5) * w / n
            b.box((x, side * hd, wall / 2), (w / n - 0.02, 0.12, wall * rng.uniform(0.96, 1.04)), m["wood"])
    nd = int(d / 0.32)
    for side in (-1, 1):
        for i in range(nd):
            y = -hd + (i + 0.5) * d / nd
            b.box((side * hw, y, wall / 2), (0.12, d / nd - 0.02, wall * rng.uniform(0.96, 1.04)), m["wood"])
    b.box((0, -hd - 0.05, wall * 0.42), (0.8, 0.06, wall * 0.84), m["wood_dark"])
    shag = lambda d: 1.0 + 0.04 * math.sin(math.atan2(d.y, d.x) * 23)  # noqa: E731
    b.loft([Ring((0, 0, wall - 0.25), hw + 0.45, hd + 0.45, fn=lambda dd: _squircle(dd) * shag(dd)),
            Ring((0, 0, wall + 0.1), hw + 0.35, hd + 0.35, fn=_squircle),
            Ring((0, 0, h * 0.95), hw * 0.4, 0.2), Ring((0, 0, h * 1.05), hw * 0.3, 0.05)], m["thatch"], segs=28)
    return b


def pine(rng, s=1.0, m=None):
    """Painted pine: a leaning trunk and flat, layered needle pads (the 'cloud' pines of ink paintings)."""
    m = m or mats()
    b = MeshBuilder()
    lean = Vector((rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.4), 0))
    pts = []
    for k in range(6):
        t = k / 5
        bend = lean * (t ** 2) + Vector((0.15 * math.sin(t * 5 + rng.uniform(0, 3)), 0, 0)) * t
        pts.append(Ring(Vector((0, 0, 4.2 * s * t)) + bend * s, (0.3 - 0.22 * t) * s, (0.3 - 0.22 * t) * s))
    b.loft(pts, m["bark"], segs=8, smooth=False)
    for k in range(4):
        t = 0.45 + 0.17 * k
        c = pts[min(5, int(t * 5))].c + Vector((rng.uniform(-0.5, 0.5), rng.uniform(-0.5, 0.5), 0)) * s
        c.z = 4.2 * s * t + 0.3 * s
        r = (1.7 - 0.32 * k) * s * rng.uniform(0.85, 1.1)
        jag = rng.uniform(0, 6)
        rim = lambda d, jag=jag: 1.0 + 0.12 * math.sin(math.atan2(d.y, d.x) * 7 + jag)  # noqa: E731
        b.loft([Ring(c + Vector((0, 0, -0.25 * s)), r * 0.55, r * 0.5, fn=rim), Ring(c, r, r * 0.9, fn=rim),
                Ring(c + Vector((0, 0, 0.32 * s)), r * 0.7, r * 0.62, fn=rim), Ring(c + Vector((0, 0, 0.45 * s)), r * 0.2, r * 0.2)],
               m["pine"], segs=14, smooth=False)
    return b


def broadleaf(rng, s=1.0, m=None):
    """Broadleaf tree: forked trunk and a crown of overlapping blobs."""
    m = m or mats()
    b = MeshBuilder()
    b.loft([Ring((0, 0, 0), 0.32 * s, 0.32 * s), Ring((0.05 * s, 0, 1.6 * s), 0.22 * s, 0.22 * s),
            Ring((0.0, 0.05 * s, 2.6 * s), 0.14 * s, 0.14 * s)], m["bark"], segs=8, smooth=False)
    for k in range(3):
        a = k * math.tau / 3 + rng.uniform(0, 1)
        b.loft([Ring((0.05 * s, 0, 1.7 * s), 0.12 * s, 0.12 * s),
                Ring((math.cos(a) * 0.9 * s, math.sin(a) * 0.9 * s, 2.8 * s), 0.06 * s, 0.06 * s)], m["bark"], segs=6,
               smooth=False)
    for k in range(7):
        a = rng.uniform(0, math.tau)
        r = rng.uniform(0.3, 1.1) * s
        c = (math.cos(a) * r, math.sin(a) * r, (3.0 + rng.uniform(-0.3, 0.8)) * s)
        rr = rng.uniform(0.9, 1.3) * s
        mat = m["leaves"] if k % 3 else m["leaves_dark"]
        b.ellipsoid(c, (rr, rr * 0.95, rr * 0.75), mat, segs=10, rings=6, smooth=False)
    return b


def scholar_rock(rng, size, m=None):
    """Weathered rock: a lumpy ellipsoid with flat facets (flat shading → the ink pass draws the cracks)."""
    m = m or mats()
    b = MeshBuilder()
    ph = [rng.uniform(0, 6) for _ in range(4)]

    def lump(d, ph=ph):
        a = math.atan2(d.y, d.x)
        return 1.0 + 0.16 * math.sin(a * 3 + ph[0]) + 0.1 * math.sin(a * 5 + ph[1]) + 0.12 * d.z * math.sin(a * 2 + ph[2])

    rings = []
    for k, (z, r) in enumerate(((0.0, 1.0), (0.3, 1.02), (0.6, 0.88), (0.85, 0.6), (1.0, 0.18))):
        off = Vector((0.1 * math.sin(ph[3] + k), 0.1 * math.cos(ph[3] + k), 0)) * size
        rings.append(Ring(Vector((0, 0, z * size * 0.75)) + off, r * size, r * size * 0.8, fn=lump))
    b.loft(rings, m["rock"], segs=9, smooth=False, cap0=False)
    return b


def grass_tufts(area, count, rng, avoid=None, m=None):
    """Scattered tufts of brush-stroke grass blades; area = (x0, y0, x1, y1) in Blender coordinates."""
    m = m or mats()
    b = MeshBuilder()
    x0, y0, x1, y1 = area
    placed = 0
    tries = 0
    while placed < count and tries < count * 20:
        tries += 1
        x, y = rng.uniform(x0, x1), rng.uniform(y0, y1)
        if avoid and avoid(x, y):
            continue
        placed += 1
        for k in range(5):
            a = rng.uniform(0, math.tau)
            h = rng.uniform(0.25, 0.5)
            dx, dy = math.cos(a), math.sin(a)
            lean = rng.uniform(0.08, 0.2)
            base = Vector((x + dx * 0.05, y + dy * 0.05, 0))
            tip = Vector((x + dx * lean, y + dy * lean, h))
            side = Vector((-dy, dx, 0)) * 0.035
            i0, i1, i2 = b.v(base - side), b.v(base + side), b.v(tip)
            b.f((i0, i1, i2), m["grass_tuft"])
            b.f((i2, i1, i0), m["grass_tuft"])
    return b


def earth_wall(length, height, thickness=1.0, m=None):
    """Rammed-earth wall with a stone footing and a small tiled coping."""
    m = m or mats()
    b = MeshBuilder()
    b.box((0, 0, 0.2), (length + 0.1, thickness + 0.15, 0.4), m["stone"])
    b.box((0, 0, height / 2), (length, thickness, height - 0.3), m["earth"])
    for k in range(1, 4):  # tamping layers
        b.box((0, 0, height * k / 4), (length + 0.03, thickness + 0.03, 0.05), m["plaster"])
    roof(b, m, length / 2, thickness / 2, 0.35, overhang=0.22, upturn=0.12, z0=height - 0.15)
    return b


def banner_pole(h, m=None):
    m = m or mats()
    b = MeshBuilder()
    b.box((0, 0, 0.2), (0.6, 0.6, 0.4), m["stone"])
    pillar(b, m["wood_dark"], 0, 0, 0.0, h, r=0.07, segs=8)
    b.ellipsoid((0, 0, h + 0.05), (0.1, 0.1, 0.12), m["gold"], segs=8, rings=4, smooth=False)
    pts = [(0.05, 0, h - 0.2), (0.6, 0.08, h - 0.3), (1.2, -0.05, h - 0.25), (1.7, 0.06, h - 0.35)]
    for z_off, w in ((0.0, 1.4),):
        b.strip([(x, y, z - 0.7 + z_off) for x, y, z in pts], w, (0, 1, 0), m["red"])
    b.box((0.85, 0.0, h - 0.95), (0.25, 0.06, 0.8), m["ink"])
    return b


__all__ = ["place", "random"]
