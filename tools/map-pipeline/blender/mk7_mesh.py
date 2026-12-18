"""
Small procedural modelling kit for the ink-style art (characters, monsters, props, buildings).

Everything is built into a MeshBuilder (vertices, faces, per-face material and smoothing, per-vertex bone
weights) and turned into one Blender object at the end, so a whole character or a whole zone's props is a
single mesh with a handful of materials: few draw calls, and one silhouette for the ink contour pass.

The main primitive is `loft`: a tube through a list of rings (centre, two radii, bone weights). Limbs, bodies,
robes, roofs of tents, tree trunks and rocks are all lofts. Blender coordinates: z up, characters face -Y.
"""
import math

import bpy
from mathutils import Matrix, Vector

TAU = math.tau


def smoothstep(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


class Ring:
    """One cross-section of a loft.

    c: centre; rx/ry: radii along the ring's side / other axis; w: bone weights {bone: w};
    fn(d) -> radial multiplier and dz(d) -> offset along the loft tangent, where d is the unit radial direction
    in world space (so "front" is d.y < 0 whatever the tube's frame): bumps, ridges, sloped hems, hairlines.
    """

    __slots__ = ("c", "rx", "ry", "w", "fn", "dz")

    def __init__(self, c, rx, ry=None, w=None, fn=None, dz=None):
        self.c = Vector(c)
        self.rx = rx
        self.ry = rx if ry is None else ry
        self.w = w or {}
        self.fn = fn
        self.dz = dz


def _frame(t):
    """Side / other axes for a ring whose normal is t. Side is world X when possible (Y for X-ward tubes)."""
    ref = Vector((1, 0, 0)) if abs(t.x) < 0.9 else Vector((0, 1, 0))
    side = (ref - t * ref.dot(t)).normalized()
    other = t.cross(side).normalized()
    return side, other


def blend(*pairs):
    """blend(("a", 0.3), ("b", 0.7)) -> normalised weight dict, dropping zeros."""
    d = {}
    for b, w in pairs:
        if w > 1e-4:
            d[b] = d.get(b, 0.0) + w
    s = sum(d.values()) or 1.0
    return {k: v / s for k, v in d.items()}


def along(bones, t):
    """Weight that slides along a chain: bones = [(t0, bone), (t1, bone2), ...] with t0 < t1."""
    if t <= bones[0][0]:
        return {bones[0][1]: 1.0}
    for (t0, b0), (t1, b1) in zip(bones, bones[1:]):
        if t <= t1:
            k = smoothstep(t0, t1, t)
            return blend((b0, 1 - k), (b1, k))
    return {bones[-1][1]: 1.0}


class MeshBuilder:
    def __init__(self):
        self.verts = []
        self.weights = []
        self.faces = []
        self.fmat = []
        self.fsmooth = []
        self.mats = []

    # ------------------------------------------------------------------------------------ basics

    def _mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def v(self, co, w=None):
        self.verts.append(Vector(co))
        self.weights.append(w or {})
        return len(self.verts) - 1

    def f(self, idx, mat, smooth=False):
        self.faces.append(tuple(idx))
        self.fmat.append(self._mi(mat))
        self.fsmooth.append(smooth)

    # ------------------------------------------------------------------------------------ shapes

    def loft(self, rings, mat, segs=12, cap0=True, cap1=True, smooth=True, weight_fn=None, phase=0.0,
             cap_bulge=0.0, two_sided=False):
        """Tube through rings, faces pointing outward. weight_fn(co, ring_weights) -> per-vertex weights
        (robe skirts that follow the legs). Frames are parallel-transported, so bent tubes never twist.
        two_sided adds an inner skin (open skirts, sleeves, hoods seen from below)."""
        n = len(rings)
        tangents = []
        for i in range(n):
            a = rings[max(0, i - 1)].c
            b = rings[min(n - 1, i + 1)].c
            d = b - a
            tangents.append(d.normalized() if d.length > 1e-6 else (tangents[-1] if tangents else Vector((0, 0, 1))))
        frames = []
        side, _ = _frame(tangents[0])
        for i, t in enumerate(tangents):
            if i:
                side = tangents[i - 1].rotation_difference(t) @ side
                side = (side - t * side.dot(t)).normalized()
            frames.append((side, t.cross(side).normalized()))

        def rows(inset):
            out = []
            for i, r in enumerate(rings):
                t = tangents[i]
                side, other = frames[i]
                row = []
                for k in range(segs):
                    th = phase + TAU * k / segs
                    d = side * math.cos(th) * r.rx + other * math.sin(th) * r.ry
                    dn = d.normalized() if d.length > 1e-9 else side
                    m = r.fn(dn) if r.fn else 1.0
                    p = r.c + d * m - dn * inset
                    if r.dz:
                        p = p + t * r.dz(dn)
                    w = weight_fn(p, r.w) if weight_fn else r.w
                    row.append(self.v(p, w))
                out.append(row)
            return out

        def skin(ids, flip):
            for i in range(n - 1):
                r0, r1 = ids[i], ids[i + 1]
                for k in range(segs):
                    k1 = (k + 1) % segs
                    q = (r0[k], r0[k1], r1[k1], r1[k])
                    self.f(q[::-1] if flip else q, mat, smooth)

        ids = rows(0.0)
        skin(ids, False)
        if two_sided:
            skin(rows(0.004), True)
        if cap0:
            c = self.v(rings[0].c - tangents[0] * cap_bulge, rings[0].w)
            for k in range(segs):
                self.f((c, ids[0][(k + 1) % segs], ids[0][k]), mat, smooth)
        if cap1:
            c = self.v(rings[-1].c + tangents[-1] * cap_bulge, rings[-1].w)
            for k in range(segs):
                self.f((c, ids[-1][k], ids[-1][(k + 1) % segs]), mat, smooth)
        return ids

    def ellipsoid(self, c, r, mat, w=None, segs=12, rings=8, smooth=True, fn=None):
        """Ellipsoid along z with radii r=(rx, ry, rz)."""
        c = Vector(c)
        rr = []
        for i in range(1, rings):
            a = math.pi * i / rings
            z = -math.cos(a) * r[2]
            s = math.sin(a)
            rr.append(Ring(c + Vector((0, 0, z)), r[0] * s, r[1] * s, w, fn))
        self.loft(rr, mat, segs, smooth=smooth, cap_bulge=r[2] * (1 - math.cos(math.pi / rings)))

    def box(self, c, size, mat, rot=None, w=None, smooth=False):
        """Box centred at c with size (x, y, z); rot is a 3x3 Matrix or Euler tuple (radians)."""
        c = Vector(c)
        if rot is not None and not isinstance(rot, Matrix):
            from mathutils import Euler

            rot = Euler(rot).to_matrix()
        hx, hy, hz = (s / 2 for s in size)
        corners = []
        for z in (-hz, hz):
            for x, y in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)):
                p = Vector((x, y, z))
                if rot is not None:
                    p = rot @ p
                corners.append(self.v(c + p, w))
        b, t = corners[:4], corners[4:]
        self.f((b[3], b[2], b[1], b[0]), mat, smooth)
        self.f((t[0], t[1], t[2], t[3]), mat, smooth)
        for k in range(4):
            k1 = (k + 1) % 4
            self.f((b[k], b[k1], t[k1], t[k]), mat, smooth)

    def strip(self, pts, widths, normal_hint, mat, w=None, smooth=True, thickness=0.0):
        """Ribbon through points (banners, hair ribbons, sashes). Two-sided by thickness or by double faces."""
        rows = []
        n = len(pts)
        for i, p in enumerate(pts):
            p = Vector(p)
            a, b = Vector(pts[max(0, i - 1)]), Vector(pts[min(n - 1, i + 1)])
            t = (b - a).normalized()
            side = t.cross(Vector(normal_hint)).normalized()
            hw = widths[i] / 2 if isinstance(widths, (list, tuple)) else widths / 2
            ww = w[i] if isinstance(w, list) else w
            rows.append((self.v(p - side * hw, ww), self.v(p + side * hw, ww)))
        for (a0, a1), (b0, b1) in zip(rows, rows[1:]):
            self.f((a0, a1, b1, b0), mat, smooth)
            self.f((a0, b0, b1, a1), mat, smooth)

    def append(self, other, matrix=None, w=None):
        """Copy another builder in (instancing logs, trees, tiles) with an optional transform."""
        base = len(self.verts)
        for co, ww in zip(other.verts, other.weights):
            self.verts.append(matrix @ co if matrix is not None else co.copy())
            self.weights.append(w if w is not None else dict(ww))
        for face, mi, sm in zip(other.faces, other.fmat, other.fsmooth):
            self.faces.append(tuple(base + i for i in face))
            self.fmat.append(self._mi(other.mats[mi]))
            self.fsmooth.append(sm)

    # ------------------------------------------------------------------------------------ output

    def build(self, name, coll=None):
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(v) for v in self.verts], [], self.faces)
        for m in self.mats:
            me.materials.append(m)
        for p, mi, sm in zip(me.polygons, self.fmat, self.fsmooth):
            p.material_index = mi
            p.use_smooth = sm
        me.validate(clean_customdata=False)
        me.update()
        obj = bpy.data.objects.new(name, me)
        (coll or bpy.context.scene.collection).objects.link(obj)
        bones = sorted({b for w in self.weights for b in w})
        if bones:
            groups = {b: obj.vertex_groups.new(name=b) for b in bones}
            for i, w in enumerate(self.weights):
                s = sum(w.values())
                for b, x in w.items():
                    if x > 1e-4:
                        groups[b].add([i], x / s, "REPLACE")
        return obj


def mat_rot_z(a):
    return Matrix.Rotation(a, 4, "Z")


def place(x, y, z=0.0, rot_z=0.0, s=1.0):
    """4x4 transform: uniform scale, then rotate about z, then translate."""
    return Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Scale(s, 4)
