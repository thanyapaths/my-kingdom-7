"""
KayKit "Medieval Hexagon Pack" pieces (Kay Lousberg, CC0) as zone scenery.

The packs are not committed: point MK7_KAYKIT_DIR at the folder that holds `KayKit-Medieval-Hexagon-Pack-1.0`
(default /tmp/kk). Each piece is imported once (bpy.ops.import_scene.gltf), flattened into one mesh, and then
placed by game coordinates (x east, z south) and a target size in metres: the pieces are made for 2 m hex tiles,
so a house is ~0.9 units wide and a barrel 0.2. All placements are merged into the zone's single `zone_props`
mesh, which shares one material and the pack's one texture atlas.

Front of the buildings = Blender -Y = game south (+z), the side the default camera looks at.
"""
import glob
import math
import os

import bpy
from mathutils import Matrix, Vector

from mk7_blender import g

KIT_DIR = os.environ.get("MK7_KAYKIT_DIR", "/tmp/kk")
PACK = "KayKit-Medieval-Hexagon-Pack-1.0"
MATERIAL = "kaykit_medieval"


def pack_dir():
    d = os.path.join(KIT_DIR, PACK, "addons", "kaykit_medieval_hexagon_pack", "Assets", "gltf")
    if not os.path.isdir(d):
        raise SystemExit(
            f"KayKit pack not found at {d}\n"
            "Download https://github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0 (CC0) into "
            "$MK7_KAYKIT_DIR (default /tmp/kk)."
        )
    return d


def _bind_uv(mat):
    """Point the atlas at the UV map explicitly; otherwise the glTF exporter writes texCoord -1 for the merged
    mesh and the map pipeline prunes its UVs."""
    nt = mat.node_tree
    for tex in [n for n in nt.nodes if n.type == "TEX_IMAGE"]:
        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])


class Piece:
    __slots__ = ("hi", "lo", "mesh")

    def __init__(self, mesh, lo, hi):
        self.mesh, self.lo, self.hi = mesh, lo, hi

    @property
    def size(self):
        return self.hi - self.lo


class Kit:
    """Imports pieces on demand and collects placed copies for one zone."""

    def __init__(self):
        self.root = pack_dir()
        self.index = {os.path.splitext(os.path.basename(p))[0]: p for p in glob.glob(f"{self.root}/**/*.gltf", recursive=True)}
        self.pieces = {}
        self.placed = []
        self.material = None

    def piece(self, name, skip=()):
        key = (name, tuple(skip))
        if key in self.pieces:
            return self.pieces[key]
        before = set(bpy.data.objects)
        mats_before = set(bpy.data.materials)
        imgs_before = set(bpy.data.images)
        bpy.ops.import_scene.gltf(filepath=self.index[name])
        new = [o for o in bpy.data.objects if o not in before]
        bpy.context.view_layer.update()
        parts = []
        for o in new:
            if o.type != "MESH" or any(s in o.name for s in skip):
                continue
            m = o.data.copy()
            m.transform(o.matrix_world)
            parts.append(m)
        # Merge the parts (multi-node pieces such as gates and towers) into one mesh via a temporary object.
        tmp = [bpy.data.objects.new(f"kit_tmp_{i}", m) for i, m in enumerate(parts)]
        for o in tmp:
            bpy.context.scene.collection.objects.link(o)
        for o in new:
            bpy.data.objects.remove(o)
        bpy.ops.object.select_all(action="DESELECT")
        for o in tmp:
            o.select_set(True)
        bpy.context.view_layer.objects.active = tmp[0]
        if len(tmp) > 1:
            bpy.ops.object.join()
        obj = bpy.context.view_layer.objects.active
        me = obj.data
        me.name = f"kit_{name}"
        bpy.data.objects.remove(obj)
        for m in parts:
            if m is not me and m.users == 0:
                bpy.data.meshes.remove(m)
        # One shared material / image for every piece (they all use the same atlas).
        new_mats = [m for m in bpy.data.materials if m not in mats_before]
        if self.material is None and new_mats:
            self.material = new_mats[0]
            self.material.name = MATERIAL
            _bind_uv(self.material)
        for i, m in enumerate(me.materials):
            me.materials[i] = self.material
        for m in new_mats:
            if m is not self.material:
                bpy.data.materials.remove(m)
        for im in [i for i in bpy.data.images if i not in imgs_before]:
            if im.users == 0:
                bpy.data.images.remove(im)
        xs = [v.co for v in me.vertices]
        lo = Vector((min(p.x for p in xs), min(p.y for p in xs), min(p.z for p in xs)))
        hi = Vector((max(p.x for p in xs), max(p.y for p in xs), max(p.z for p in xs)))
        p = Piece(me, lo, hi)
        self.pieces[key] = p
        return p

    def put(self, name, x, z, rot=0.0, s=None, h=None, w=None, d=None, fit=None, y=0.0, sy=None, skip=(),
            sink=0.0, origin=False):
        """Place a piece centred (in x/z) at game (x, z), standing on the ground (or at height y).

        Size: s = uniform scale, h = height in metres, w/d = width (x) / depth (z) in metres before rotation
        (non-uniform if both are given), fit = (w, d) uniform scale that fits inside the footprint.
        sy overrides the vertical scale; rot turns about the vertical axis (radians, same as scenes.py);
        sink lowers the piece by that fraction of its height (hides hex bases in the ground); origin=True puts the
        piece's own origin (e.g. a flag's pole) at (x, z) instead of its bounding-box centre.
        """
        p = self.piece(name, skip)
        sz = p.size
        if fit is not None:
            s = min(fit[0] / sz.x, fit[1] / sz.y)
        if h is not None:
            s = h / sz.z
        sx = sy_ = s
        if w is not None:
            sx = w / sz.x
        if d is not None:
            sy_ = d / sz.y
        if sx is None and sy_ is not None:
            sx = sy_
        if sy_ is None and sx is not None:
            sy_ = sx
        if s is None:
            s = (sx + sy_) / 2
        sv = sy if sy is not None else s
        c = Vector((0.0, 0.0, 0.0)) if origin else (p.lo + p.hi) / 2
        base = Matrix.Translation((-c.x, -c.y, -p.lo.z - sink * sz.z))
        m = (Matrix.Translation(Vector(g(x, z, y))) @ Matrix.Rotation(rot, 4, "Z")
             @ Matrix.Diagonal((sx, sy_, sv, 1.0)) @ base)
        self.placed.append((p.mesh, m))
        return p

    def row(self, name, x0, z0, x1, z1, height, piece_len=None, along_y=True, inset=0.0, **kw):
        """Repeat a piece along a straight line (fences, walls), stretched so a whole number fits exactly.

        along_y: the piece's long axis is Blender Y (KayKit fences); otherwise X (walls).
        """
        p = self.piece(name, kw.get("skip", ()))
        s = height / p.size.z
        length = math.hypot(x1 - x0, z1 - z0) - 2 * inset
        native = (p.size.y if along_y else p.size.x) * s
        n = max(1, round(length / (piece_len or native)))
        seg = length / n
        ang = math.atan2(-(z1 - z0), x1 - x0)  # Blender rotation of the game direction (as mk7_blender.wall)
        ux, uz = (x1 - x0) / (length + 2 * inset), (z1 - z0) / (length + 2 * inset)
        for i in range(n):
            t = inset + (i + 0.5) * seg
            cx, cz = x0 + ux * t, z0 + uz * t
            if along_y:
                self.put(name, cx, cz, ang + math.pi / 2, s=s, d=seg, **kw)
            else:
                self.put(name, cx, cz, ang, s=s, w=seg, **kw)
        return n

    def build(self, name, coll, extra=None):
        """Merge every placed piece (and optionally an extra object) into one mesh object called `name`."""
        objs = []
        for i, (mesh, m) in enumerate(self.placed):
            o = bpy.data.objects.new(f"kp_{i}", mesh)
            o.matrix_world = m
            coll.objects.link(o)
            objs.append(o)
        target = bpy.data.objects.new(name, bpy.data.meshes.new(name))
        coll.objects.link(target)
        if extra is not None:
            objs.append(extra)
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        target.select_set(True)
        bpy.context.view_layer.objects.active = target
        bpy.ops.object.join()
        bpy.ops.object.material_slot_remove_unused()
        for p in self.pieces.values():
            if p.mesh.users == 0:
                bpy.data.meshes.remove(p.mesh)
        target.name = name
        target.data.name = name
        return target
