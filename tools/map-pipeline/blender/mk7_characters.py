"""
Character bodies for the shared humanoid rig (make_models.HUMANOID_BONES), in four outfits:

    hero     wandering swordsman: knee-length robe, sash, bracers, topknot with a ribbon   (players)
    soldier  lamellar armour, pauldrons, helmet with a red plume over a robe              (officers, generals, mercenaries, bandit chief)
    scholar  floor-length robe with wide sleeves, scholar's cap and beard                 (masters, merchants)
    bandit   short tunic, bare forearms with wraps, head scarf and face cloth             (bandits)

All outfits keep the material named "cloth" for the main garment, which the client re-tints per NPC, class or
general, so one model covers many characters. Nothing else may have "cloth" in its name.
Blender coordinates: z up, the character faces -Y.
"""
from mathutils import Vector

from mk7_blender import material
from mk7_mesh import MeshBuilder, Ring, along, blend, smoothstep


def mats():
    return {
        "skin": material("skin", (0.88, 0.71, 0.56)),
        "cloth": material("cloth", (0.55, 0.15, 0.12)),
        "trim": material("trim", (0.13, 0.11, 0.1)),
        "sash": material("sash", (0.78, 0.63, 0.36)),
        "under": material("underrobe", (0.86, 0.83, 0.74)),
        "boots": material("boots", (0.12, 0.1, 0.09)),
        "hair": material("hair", (0.06, 0.05, 0.05)),
        "armor": material("armor_plate", (0.4, 0.38, 0.36), 0.6),
        "bronze": material("bronze", (0.72, 0.52, 0.25), 0.4),
        "red": material("plume_red", (0.66, 0.14, 0.1)),
        "scarf": material("scarf", (0.17, 0.17, 0.2)),
        "wrap": material("wraps", (0.72, 0.66, 0.54)),
    }


def skirt_weights(waist_z, depth, follow):
    """Robe skirts: the hem follows the thighs (left side → thigh.L), the waist stays with the hips."""

    def fn(co, base):
        t = smoothstep(waist_z, waist_z - depth, co.z) * follow
        s = smoothstep(-0.14, 0.14, co.x)
        return blend(("hips", 1 - t), ("thigh.L", t * s), ("thigh.R", t * (1 - s)))

    return fn


def leg_w(z):
    return along([(0.03, "hips"), (0.1, "thigh"), (0.43, "thigh"), (0.53, "shin")], 1 - z)


def legs(b, m, trouser, wide=False):
    for side, sx in (("L", 1), ("R", -1)):
        x = 0.1 * sx

        def w(z, side=side):
            return {k if k == "hips" else f"{k}.{side}": v for k, v in leg_w(z).items()}

        r = 1.25 if wide else 1.0
        zs = [(0.97, 0.095), (0.85, 0.088), (0.7, 0.078), (0.53, 0.066), (0.42, 0.062), (0.3, 0.058)]
        b.loft([Ring((x, 0, z), rr * r, rr * r * 1.04, w(z)) for z, rr in zs], trouser, segs=10, cap0=False)
        # boot shaft + foot
        b.loft(
            [Ring((x, 0, z), rr, rr * 1.05, {f"shin.{side}": 1}) for z, rr in ((0.36, 0.064), (0.2, 0.06), (0.1, 0.058))],
            m["boots"], segs=10,
        )
        b.loft(
            [
                Ring((x, 0.055, 0.065), 0.052, 0.05, {f"foot.{side}": 1}),
                Ring((x, -0.02, 0.06), 0.058, 0.055, {f"foot.{side}": 1}),
                Ring((x, -0.12, 0.045), 0.052, 0.04, {f"foot.{side}": 1}),
                Ring((x, -0.18, 0.04), 0.03, 0.025, {f"foot.{side}": 1}),
            ],
            m["boots"], segs=10,
        )


def torso_w(z):
    return along([(1.0, "hips"), (1.14, "spine"), (1.3, "spine"), (1.42, "chest")], z)


def torso(b, mat, scale=1.0, fn=None):
    zs = [(0.92, 0.15, 0.11), (1.0, 0.155, 0.112), (1.12, 0.142, 0.102), (1.27, 0.165, 0.11),
          (1.4, 0.188, 0.12), (1.49, 0.198, 0.115), (1.54, 0.16, 0.095), (1.585, 0.07, 0.06)]
    b.loft([Ring((0, 0, z), rx * scale, ry * scale, torso_w(z), fn) for z, rx, ry in zs], mat, segs=14, cap0=False)


def arms(b, m, upper, lower, wide_sleeves=False, bare_forearm=False):
    for side, sx in (("L", 1), ("R", -1)):
        ua, fa, hd = f"upper_arm.{side}", f"forearm.{side}", f"hand.{side}"

        def w(z, ua=ua, fa=fa, hd=hd):
            return along([(-1.3, ua), (-1.19, fa), (-0.99, fa), (-0.95, hd)], -z)

        b.ellipsoid((0.212 * sx, 0, 1.49), (0.078, 0.078, 0.07), upper, blend(("chest", 0.5), (ua, 0.5)), segs=10, rings=6)
        pts = [(0.225, 1.52, 0.064), (0.248, 1.38, 0.06), (0.258, 1.25, 0.054)]
        b.loft([Ring((x * sx, 0, z), r, r, w(z)) for x, z, r in pts], upper, segs=10, cap0=False, cap1=False)
        fpts = [(0.258, 1.25, 0.052), (0.265, 1.12, 0.048), (0.27, 0.99, 0.042)]
        b.loft([Ring((x * sx, 0, z), r, r, w(z)) for x, z, r in fpts], m["skin"] if bare_forearm else lower,
               segs=10, cap0=False)
        if bare_forearm:  # cloth wraps around the wrist
            b.loft([Ring((0.268 * sx, 0, z), 0.05, 0.05, w(z)) for z in (1.08, 1.0)], m["wrap"], segs=10)
        if wide_sleeves:  # a bell of cloth hanging from the forearm
            sl = [((0.258, 0.0, 1.26), 0.07, 0.07), ((0.272, 0.015, 1.1), 0.095, 0.11),
                  ((0.282, 0.03, 0.95), 0.11, 0.15), ((0.286, 0.04, 0.86), 0.112, 0.165)]
            b.loft([Ring((x * sx, y, z), rx, ry, {fa: 1}) for (x, y, z), rx, ry in sl], lower, segs=12,
                   cap0=False, cap1=False, two_sided=True)
        # hand
        b.ellipsoid((0.27 * sx, -0.008, 0.925), (0.036, 0.046, 0.062), m["skin"], {hd: 1}, segs=8, rings=6)


def head(b, m, beard=False):
    hw = {"head": 1}
    b.loft([Ring((0, 0, 1.54), 0.05, 0.05, {"neck": 1}), Ring((0, 0.004, 1.67), 0.047, 0.047, {"head": 1})],
           m["skin"], segs=10, cap0=False, cap1=False)
    rings = [(1.635, 0.06, 0.06, -0.012), (1.66, 0.095, 0.1, -0.012), (1.7, 0.118, 0.125, -0.008),
             (1.76, 0.128, 0.135, 0), (1.82, 0.126, 0.132, 0), (1.88, 0.11, 0.115, 0),
             (1.93, 0.075, 0.08, 0), (1.955, 0.03, 0.03, 0)]
    b.loft([Ring((0, y, z), rx, ry, hw) for z, rx, ry, y in rings], m["skin"], segs=14)
    # face: ink-dot eyes, brush-stroke brows, a small nose (front is -Y)
    for sx in (1, -1):
        b.ellipsoid((0.046 * sx, -0.124, 1.772), (0.017, 0.008, 0.012), m["hair"], hw, segs=8, rings=4)
        b.box((0.048 * sx, -0.122, 1.808), (0.045, 0.012, 0.01), m["hair"], rot=(0, -0.22 * sx, 0), w=hw)
    b.ellipsoid((0, -0.13, 1.748), (0.01, 0.012, 0.018), m["skin"], hw, segs=8, rings=4)
    if beard:
        b.loft([Ring((0, -0.11, 1.69), 0.06, 0.03, hw), Ring((0, -0.13, 1.62), 0.04, 0.025, hw),
                Ring((0, -0.13, 1.54), 0.012, 0.01, hw)], m["hair"], segs=8, cap0=False)
        for sx in (1, -1):
            b.strip([(0.03 * sx, -0.135, 1.715), (0.06 * sx, -0.135, 1.69), (0.07 * sx, -0.13, 1.63)], 0.012,
                    (0, 1, 0), m["hair"], hw)


def hair_cap(b, m, back_len=0.0):
    hw = {"head": 1}
    front = lambda d: 0.055 * max(0.0, -d.y) - 0.04 * max(0.0, d.y)  # noqa: E731 (hairline up at the brow)
    zs = [(1.77, 0.138, 0.146, front), (1.83, 0.136, 0.143, None), (1.89, 0.12, 0.126, None),
          (1.94, 0.084, 0.09, None), (1.972, 0.036, 0.04, None)]
    b.loft([Ring((0, 0.004, z), rx, ry, hw, dz=dz) for z, rx, ry, dz in zs], m["hair"], segs=14, cap0=False,
           two_sided=True)
    if back_len:  # hair falling down the back of the head
        b.loft([Ring((0, 0.06, 1.8), 0.1, 0.07, hw), Ring((0, 0.1, 1.68), 0.09, 0.05, hw),
                Ring((0, 0.12, 1.68 - back_len), 0.06, 0.03, {"chest": 1})], m["hair"], segs=10, cap0=False)


def topknot(b, m):
    hw = {"head": 1}
    b.ellipsoid((0, 0.015, 2.0), (0.05, 0.05, 0.046), m["hair"], hw, segs=10, rings=6)
    b.loft([Ring((0, 0.015, 1.958), 0.046, 0.046, hw), Ring((0, 0.015, 1.982), 0.046, 0.046, hw)], m["trim"], segs=10)
    b.box((0, 0.015, 2.005), (0.17, 0.012, 0.012), m["bronze"], w=hw)
    for sx in (1, -1):  # ribbon tails
        b.strip([(0.02 * sx, 0.05, 1.975), (0.05 * sx, 0.14, 1.86), (0.06 * sx, 0.18, 1.7)], [0.04, 0.035, 0.028],
                (0, 1, 0), m["sash"], hw)


def collar(b, mat, z=1.5, depth=0.16):
    """Cross collar, left lapel over right: one band from the right of the neck to the breastbone, and the top
    band from the left of the neck across to under the right arm (a "y" seen from the front)."""
    cw = {"chest": 1}
    b.strip([(-0.07, 0.0, z + 0.075), (-0.065, -0.118, z + 0.02), (-0.01, -0.13, z - depth * 0.5)], 0.04,
            (0, -1, 0), mat, cw)
    b.strip([(0.07, 0.0, z + 0.075), (0.065, -0.122, z + 0.02), (0.0, -0.136, z - depth * 0.55),
             (-0.08, -0.13, z - depth), (-0.15, -0.09, z - depth * 1.2)], 0.045, (0, -1, 0), mat, cw)


def sash(b, mat, z=1.04, h=0.08):
    b.loft([Ring((0, 0, z - h / 2), 0.168, 0.124, {"hips": 1}), Ring((0, 0, z + h / 2), 0.158, 0.116, {"spine": 0.5, "hips": 0.5})],
           mat, segs=14, cap0=False, cap1=False)
    b.strip([(0.08, -0.13, z), (0.09, -0.158, z - 0.14), (0.1, -0.178, z - 0.28)], 0.05, (0, -1, 0), mat,
            [{"hips": 1}] * 3)


def skirt(b, mat, z0, z1, r0, r1, follow, segs=16):
    n = 5
    rings = []
    for i in range(n):
        t = i / (n - 1)
        z = z0 + (z1 - z0) * t
        rx = r0[0] + (r1[0] - r0[0]) * t ** 0.8
        ry = r0[1] + (r1[1] - r0[1]) * t ** 0.8
        rings.append(Ring((0, 0.01 * t, z), rx, ry, {"hips": 1}))
    b.loft(rings, mat, segs=segs, cap0=False, cap1=False, two_sided=True,
           weight_fn=skirt_weights(z0, (z0 - z1) * 0.9, follow))


# ------------------------------------------------------------------------------------------ outfits


def hero(m):
    b = MeshBuilder()
    legs(b, m, m["under"])
    torso(b, m["cloth"])
    collar(b, m["under"])
    skirt(b, m["cloth"], 1.06, 0.5, (0.17, 0.125), (0.245, 0.19), 0.85)
    sash(b, m["sash"])
    arms(b, m, m["cloth"], m["cloth"])
    for sx in (1, -1):  # bracers
        b.loft([Ring((0.268 * sx, 0, z), 0.053, 0.053, {f"forearm.{'L' if sx > 0 else 'R'}": 1}) for z in (1.14, 0.99)],
               m["trim"], segs=10)
    head(b, m)
    hair_cap(b, m, back_len=0.22)
    topknot(b, m)
    return b


def soldier(m):
    b = MeshBuilder()
    legs(b, m, m["under"], wide=True)
    torso(b, m["cloth"])
    skirt(b, m["cloth"], 1.06, 0.42, (0.17, 0.125), (0.25, 0.2), 0.85)
    # lamellar cuirass: alternating radii make horizontal ridges, which the ink pass draws as plate rows
    def lam(k):  # ring k's radial multiplier
        return lambda d: 1.0 + (0.03 if k % 2 else 0.0)

    zs = [0.98, 1.04, 1.1, 1.17, 1.24, 1.31, 1.38, 1.44, 1.5, 1.55]
    prof = {0.98: (0.172, 0.128), 1.04: (0.17, 0.126), 1.1: (0.162, 0.118), 1.17: (0.168, 0.12),
            1.24: (0.18, 0.124), 1.31: (0.192, 0.13), 1.38: (0.2, 0.134), 1.44: (0.206, 0.132),
            1.5: (0.205, 0.126), 1.55: (0.17, 0.105)}
    b.loft([Ring((0, 0, z), prof[z][0], prof[z][1], torso_w(z), fn=lam(i)) for i, z in enumerate(zs)],
           m["armor"], segs=16, cap0=False, cap1=False, smooth=False)
    # armoured tassets front and back
    rings = [Ring((0, 0.0, z), 0.2 + 0.03 * k, 0.15 + 0.02 * k, {"hips": 1}, fn=lam(k))
             for k, z in enumerate((1.0, 0.86, 0.74, 0.64))]
    b.loft(rings, m["armor"], segs=16, cap0=False, cap1=False, smooth=False, two_sided=True,
           weight_fn=skirt_weights(1.0, 0.4, 0.6))
    sash(b, m["red"], z=1.02, h=0.06)
    arms(b, m, m["cloth"], m["cloth"])
    for side, sx in (("L", 1), ("R", -1)):  # pauldrons: stacked plates
        for k, (z, r) in enumerate(((1.56, 0.1), (1.5, 0.115), (1.44, 0.12))):
            b.loft([Ring((0.225 * sx, 0, z + 0.03), r * 0.6, r * 0.6, {f"upper_arm.{side}": 1}),
                    Ring((0.235 * sx, 0, z - 0.03), r, r * 0.95, {f"upper_arm.{side}": 1})],
                   m["armor"], segs=12, cap0=k == 0, cap1=False, smooth=False, two_sided=True)
        b.loft([Ring((0.268 * sx, 0, z), 0.056, 0.056, {f"forearm.{side}": 1}) for z in (1.15, 0.99)], m["armor"], segs=10)
    head(b, m)
    # helmet: dome, brim, neck guard and a red plume
    hw = {"head": 1}
    b.loft([Ring((0, 0.004, z), rx, ry, hw) for z, rx, ry in
            ((1.79, 0.145, 0.152), (1.86, 0.142, 0.148), (1.93, 0.115, 0.12), (1.98, 0.07, 0.074), (2.0, 0.02, 0.02))],
           m["armor"], segs=14, cap0=False, two_sided=True)
    b.loft([Ring((0, 0.004, 1.79), 0.15, 0.158, hw), Ring((0, 0.004, 1.775), 0.17, 0.178, hw)], m["bronze"], segs=14,
           cap0=False, cap1=False, two_sided=True)
    tuck = lambda d: 0.8 if d.y < -0.3 else 1.0  # noqa: E731 (open at the face: front tucked under the brim)
    b.loft([Ring((0, 0.02, 1.79), 0.15, 0.14, hw, fn=tuck), Ring((0, 0.04, 1.65), 0.165, 0.15, hw, fn=tuck)],
           m["armor"], segs=14, cap0=False, cap1=False, two_sided=True, smooth=False)
    b.loft([Ring((0, 0.004, 1.99), 0.012, 0.012, hw), Ring((0, 0.004, 2.06), 0.012, 0.012, hw)], m["bronze"], segs=6)
    b.loft([Ring((0, 0.01, 2.05), 0.02, 0.02, hw), Ring((0, 0.04, 2.1), 0.06, 0.05, hw),
            Ring((0, 0.12, 2.06), 0.05, 0.04, hw), Ring((0, 0.2, 1.96), 0.015, 0.015, hw)], m["red"], segs=10)
    return b


def scholar(m):
    b = MeshBuilder()
    legs(b, m, m["under"])
    torso(b, m["cloth"])
    collar(b, m["under"], depth=0.22)
    skirt(b, m["cloth"], 1.06, 0.03, (0.17, 0.125), (0.3, 0.27), 0.55, segs=18)
    sash(b, m["sash"], z=1.08)
    arms(b, m, m["cloth"], m["cloth"], wide_sleeves=True)
    head(b, m, beard=True)
    hair_cap(b, m)
    hw = {"head": 1}
    # scholar's cap: a black gauze crown with two short wings behind
    b.loft([Ring((0, 0.02, 1.9), 0.09, 0.09, hw), Ring((0, 0.025, 2.02), 0.085, 0.07, hw),
            Ring((0, 0.03, 2.07), 0.06, 0.05, hw)], m["trim"], segs=12, cap0=False)
    for sx in (1, -1):
        b.box((0.13 * sx, 0.09, 1.93), (0.2, 0.012, 0.05), m["trim"], rot=(0, 0.15 * sx, 0), w=hw)
    return b


def bandit(m):
    b = MeshBuilder()
    legs(b, m, m["scarf"], wide=True)
    for side, sx in (("L", 1), ("R", -1)):  # shin wraps
        b.loft([Ring((0.1 * sx, 0, z), 0.068, 0.07, {f"shin.{side}": 1}) for z in (0.44, 0.34)], m["wrap"], segs=10)
    torso(b, m["cloth"], 1.02)
    collar(b, m["trim"], depth=0.12)
    skirt(b, m["cloth"], 1.06, 0.66, (0.17, 0.125), (0.22, 0.17), 0.85)
    sash(b, m["trim"], z=1.04, h=0.07)
    arms(b, m, m["cloth"], m["cloth"], bare_forearm=True)
    head(b, m)
    hw = {"head": 1}
    # head scarf with a knot and tails, and a face cloth up to the nose
    brow = lambda d: 0.04 * max(0.0, -d.y)  # noqa: E731 (scarf sits above the brow, lower behind)
    b.loft([Ring((0, 0.004, z), rx, ry, hw, dz=brow if z < 1.8 else None) for z, rx, ry in
            ((1.79, 0.142, 0.15), (1.85, 0.14, 0.146), (1.91, 0.122, 0.128), (1.955, 0.082, 0.087), (1.98, 0.03, 0.03))],
           m["scarf"], segs=14, cap0=False, two_sided=True)
    b.ellipsoid((0, 0.14, 1.83), (0.045, 0.04, 0.04), m["scarf"], hw, segs=8, rings=5)
    for sx in (1, -1):
        b.strip([(0.02 * sx, 0.16, 1.83), (0.05 * sx, 0.22, 1.74), (0.07 * sx, 0.24, 1.64)], [0.05, 0.045, 0.035],
                (0, 1, 0), m["scarf"], hw)
    b.loft([Ring((0, 0.0, z), rx, ry, hw, fn=lambda d: 1.0 if d.y < 0.2 else 0.92) for z, rx, ry in
            ((1.64, 0.1, 0.11), (1.7, 0.125, 0.136), (1.745, 0.13, 0.14))], m["trim"], segs=14, cap0=False,
           cap1=False, two_sided=True)
    return b


OUTFITS = {"hero": hero, "soldier": soldier, "scholar": scholar, "bandit": bandit}


def build_outfit(style, arm):
    m = mats()
    b = OUTFITS[style](m)
    body = b.build("body")
    body.parent = arm
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    return body


__all__ = ["OUTFITS", "build_outfit", "Vector"]
