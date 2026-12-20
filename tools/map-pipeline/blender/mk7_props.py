"""
Procedural scene detail that the KayKit pieces (mk7_kaykit.py) don't cover: brush-stroke grass tufts.

Functions return a MeshBuilder in local Blender coordinates (z up); scenes.py merges them into the zone's single
`zone_props` mesh. Navigation never comes from these meshes.
"""
import math

from mathutils import Vector

from mk7_blender import material
from mk7_mesh import MeshBuilder


def mats():
    return {"grass_tuft": material("grass_tuft", (0.32, 0.45, 0.22))}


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
