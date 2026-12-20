"""Draws the game-style portrait of every general as a small SVG (apps/client/public/assets/portraits/game/<id>.svg).

The portraits are original art made from simple layered shapes: no outside images and no text. Each general is a
set of traits below (face, beard, headgear, armour colours, weapon, backdrop); run `python3 tools/portraits/draw_generals.py`
after changing them. The rarity sets the frame colour.
"""

import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "apps/client/public/assets/portraits/game")
INK = "#1a0f0a"
FRAME = {"USR": ("#c0281e", "#f0cd5e"), "UR": ("#e8b33a", "#b8322a"), "SSR": ("#e0b84a", "#7a5a1a"), "SR": ("#c8d0d8", "#5a6470"), "R": ("#c08a5a", "#5a3a22")}
BG = {
    "jade": ("#16241c", "#8fae7a"),
    "dusk": ("#2a0e0e", "#c0583a"),
    "sky": ("#1e2633", "#9fb2c8"),
    "gold": ("#3a1420", "#d8a35a"),
    "lake": ("#1f3b44", "#a9d0d6"),
    "plum": ("#2a1530", "#b986b8"),
    "sand": ("#2e2416", "#d6b77e"),
    "night": ("#0f1424", "#5a6c9a"),
    "ember": ("#2a1608", "#d98a3a"),
    "heaven": ("#1a2a4a", "#f0e0a0"),
    "moon": ("#0f1a2e", "#dfe8f5"),
    "flame": ("#3a0a08", "#f07a2a"),
}


def weapon(kind, c):
    """Behind the body, rising over the right shoulder."""
    if kind == "spear":
        return [f'<path d="M282 480 L300 60" stroke="#6b4a2a" stroke-width="9"/>',
                f'<path d="M300 20 L312 66 L300 76 L288 64Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M292 80 q8 16 16 0" stroke="{c}" stroke-width="7" fill="none"/>']
    if kind == "halberd":
        return [f'<path d="M282 480 L300 60" stroke="#6b4a2a" stroke-width="9"/>',
                f'<path d="M300 14 L312 62 L300 72 L288 60Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M302 74 Q346 60 338 112 Q322 92 300 96Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M298 76 Q256 60 264 112 Q280 92 298 96Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>']
    if kind == "glaive":
        return [f'<path d="M282 480 L298 110" stroke="#6b4a2a" stroke-width="9"/>',
                f'<path d="M296 112 Q284 40 320 10 Q334 60 312 116Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M302 96 Q326 80 320 60" stroke="{INK}" stroke-width="2" fill="none"/>',
                f'<path d="M292 118 q10 14 20 0" stroke="{c}" stroke-width="7" fill="none"/>']
    if kind == "sword":
        return [f'<path d="M296 40 L306 34 L300 300 L290 300Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M276 300 L318 300" stroke="{c}" stroke-width="9" stroke-linecap="round"/>',
                f'<path d="M296 304 L296 350" stroke="#4a2e1a" stroke-width="10"/>']
    if kind == "bow":
        return [f'<path d="M300 40 Q350 220 300 400" stroke="#6b4a2a" stroke-width="9" fill="none"/>',
                f'<path d="M300 40 L300 400" stroke="#e9e2cf" stroke-width="2"/>']
    if kind == "fan":
        return [f'<path d="M286 330 L250 150 Q300 110 350 150 Z" fill="#f2eee2" stroke="{INK}" stroke-width="3"/>',
                *[f'<path d="M286 330 L{262 + i * 14} {150 - (abs(i - 3) * -4)}" stroke="#9a9a9a" stroke-width="1.5"/>' for i in range(7)],
                f'<path d="M286 330 L286 380" stroke="#4a2e1a" stroke-width="8"/>']
    if kind == "banner":
        return [f'<path d="M290 480 L300 40" stroke="#6b4a2a" stroke-width="7"/>',
                f'<path d="M300 44 L350 60 L344 150 L298 140Z" fill="{c}" stroke="{INK}" stroke-width="3"/>',
                f'<circle cx="324" cy="98" r="16" fill="none" stroke="#f2e2a0" stroke-width="4"/>']
    if kind == "axe":
        return [f'<path d="M282 480 L300 70" stroke="#6b4a2a" stroke-width="10"/>',
                f'<path d="M300 70 Q352 60 350 130 Q326 110 298 118Z" fill="#cfd6dc" stroke="{INK}" stroke-width="3"/>']
    if kind == "brush":
        return [f'<path d="M290 360 L320 120" stroke="#6b4a2a" stroke-width="8"/>',
                f'<path d="M320 120 Q330 90 324 70 Q312 92 316 118Z" fill="#2a2a2a"/>']
    if kind == "jade":
        return [f'<circle cx="300" cy="300" r="34" fill="#7fbf9a" stroke="{INK}" stroke-width="3"/>',
                f'<circle cx="300" cy="300" r="12" fill="none" stroke="{INK}" stroke-width="3"/>']
    if kind == "compass":
        return [f'<circle cx="304" cy="300" r="34" fill="#c9a24a" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M304 272 L312 300 L304 328 L296 300Z" fill="#b8322a"/>']
    if kind == "pipa":
        return [f'<ellipse cx="300" cy="330" rx="40" ry="56" fill="#a0602a" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M300 280 L312 150" stroke="#6b3a1a" stroke-width="12"/>',
                *[f'<path d="M{294 + i * 4} 370 L{308 + i * 2} 160" stroke="#f2e2a0" stroke-width="1"/>' for i in range(4)]]
    if kind == "flower":
        return [f'<path d="M300 400 Q290 300 306 210" stroke="#3a6a3a" stroke-width="5" fill="none"/>',
                *[f'<circle cx="{306 + dx}" cy="{206 + dy}" r="14" fill="{c}" stroke="#7a1b22" stroke-width="2"/>'
                  for dx, dy in ((0, -14), (13, -4), (8, 12), (-8, 12), (-13, -4))],
                '<circle cx="306" cy="206" r="7" fill="#ffd36a"/>']
    if kind == "staff":  # gold-banded iron staff (Ruyi Jingu Bang)
        return [f'<path d="M282 480 L304 30" stroke="#2a2a30" stroke-width="13"/>',
                f'<path d="M303 30 L305 62 M284 446 L286 478" stroke="#e8c050" stroke-width="15"/>']
    if kind == "rake":
        return [f'<path d="M282 480 L300 90" stroke="#6b4a2a" stroke-width="9"/>',
                f'<path d="M262 92 L340 96" stroke="#cfd6dc" stroke-width="12" stroke-linecap="round"/>',
                *[f'<path d="M{266 + i * 9} 98 L{264 + i * 9} 128" stroke="#cfd6dc" stroke-width="4"/>' for i in range(9)]]
    if kind == "whisk":
        return [f'<path d="M290 360 L316 200" stroke="#6b4a2a" stroke-width="7"/>',
                *[f'<path d="M316 200 Q{330 + i * 6} 150 {320 + i * 9} 96" stroke="#f4efe6" stroke-width="3" fill="none"/>' for i in range(5)]]
    if kind == "vase":  # Guanyin's vase of pure water with a willow sprig
        return [f'<path d="M286 360 Q262 330 280 300 L280 270 Q292 262 304 270 L304 300 Q322 330 298 360Z" fill="#f4efe6" stroke="{INK}" stroke-width="3"/>',
                f'<path d="M292 268 Q300 200 330 160" stroke="#3a6a3a" stroke-width="3" fill="none"/>',
                *[f'<ellipse cx="{300 + i * 8}" cy="{230 - i * 18}" rx="4" ry="10" fill="#6f9a5a" transform="rotate(40 {300 + i * 8} {230 - i * 18})"/>' for i in range(4)]]
    if kind == "ring":  # Nezha's universe ring and fire-tipped spear
        return [f'<path d="M282 480 L300 60" stroke="#b8322a" stroke-width="9"/>',
                f'<path d="M300 22 Q320 50 300 78 Q282 50 300 22Z" fill="#f07a2a" stroke="{INK}" stroke-width="3"/>',
                f'<circle cx="300" cy="320" r="30" fill="none" stroke="#e8c050" stroke-width="10"/>']
    if kind == "fire":
        return [*[f'<path d="M{270 + i * 22} 400 Q{250 + i * 22} 300 {284 + i * 22} 220 Q{300 + i * 22} 300 {290 + i * 22} 400Z" fill="{c}" opacity=".85" stroke="#7a1b0a" stroke-width="2"/>' for i in range(3)]]
    return []


def svg(uid, p, rarity):
    f = p.get("female", False)
    skin, sk2 = p.get("skin", ("#f1c9a5", "#d9a47f"))
    hair = p.get("hair", "#1d1612")
    arm, arm2 = p.get("armor", ("#7a1f1f", "#c9a24a"))
    bg1, bg2 = BG[p.get("bg", "sand")]
    fr, fr2 = FRAME[rarity]
    w = 50 * p.get("jaw", 1.0)
    o = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 480" width="360" height="480">', "<defs>",
         f'<radialGradient id="bg-{uid}" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="{bg2}"/><stop offset="1" stop-color="{bg1}"/></radialGradient>',
         f'<linearGradient id="sh-{uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
         "</defs>",
         f'<rect width="360" height="480" fill="url(#bg-{uid})"/>',
         f'<circle cx="{p.get("sunx", 84)}" cy="118" r="44" fill="#f4e4b0" opacity=".45"/>',
         '<path d="M0 300 L60 220 L110 270 L170 190 L240 280 L300 230 L360 290 L360 480 L0 480Z" fill="#000" opacity=".18"/>',
         '<path d="M0 340 L80 280 L150 330 L220 270 L300 330 L360 300 L360 480 L0 480Z" fill="#000" opacity=".22"/>']
    if p.get("halo"):
        o.append(f'<circle cx="180" cy="210" r="118" fill="none" stroke="{p["halo"]}" stroke-width="10" opacity=".8"/>')
        o.append(f'<circle cx="180" cy="210" r="104" fill="{p["halo"]}" opacity=".18"/>')
    o += weapon(p.get("weapon"), p.get("accent", arm2))
    if f or p.get("longhair"):
        o.append(f'<path d="M{180 - w - 22} 170 Q{180 - w - 32} 300 {180 - w - 6} 370 L{180 + w + 6} 370 Q{180 + w + 32} 300 {180 + w + 22} 170Z" fill="{hair}"/>')
    # Body: robe or armour.
    if p.get("robe"):
        o.append(f'<path d="M30 480 Q40 370 120 338 L150 330 L180 372 L210 330 L240 338 Q320 370 330 480Z" fill="{arm}" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M150 330 L180 400 L210 330 L196 326 L180 362 L164 326Z" fill="{arm2}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<path d="M60 420 Q120 380 150 335" stroke="{arm2}" stroke-width="10" fill="none" opacity=".85"/><path d="M300 420 Q240 380 210 335" stroke="{arm2}" stroke-width="10" fill="none" opacity=".85"/>')
        if p.get("dragon"):
            o.append(f'<path d="M70 440 q20 -30 46 -14 q22 14 40 -6" stroke="#e8c050" stroke-width="5" fill="none"/><circle cx="74" cy="440" r="6" fill="#e8c050"/>')
    else:
        o.append(f'<path d="M24 480 Q30 372 112 344 L180 360 L248 344 Q330 372 336 480Z" fill="{arm}" stroke="{INK}" stroke-width="4"/>')
        for r in range(4):  # lamellar rows on the chest
            o.append(f'<path d="M118 {392 + r * 20} q15 12 31 0 q15 12 31 0 q15 12 31 0 q15 12 31 0" fill="none" stroke="{arm2}" stroke-width="2.5" opacity=".75"/>')
        for cx in (78, 282):
            o.append(f'<ellipse cx="{cx}" cy="382" rx="62" ry="44" fill="{arm2}" stroke="{INK}" stroke-width="4"/>')
            for r in range(3):
                o.append(f'<path d="M{cx - 54 + r * 4} {370 + r * 14} q13 12 27 0 q13 12 27 0 q13 12 27 0 q13 12 27 0" fill="none" stroke="{INK}" stroke-width="2.5" opacity=".6"/>')
        if p.get("beast"):
            o.append(f'<ellipse cx="{78}" cy="372" rx="26" ry="18" fill="#d9b25a" stroke="{INK}" stroke-width="3"/><circle cx="68" cy="368" r="3" fill="{INK}"/><circle cx="88" cy="368" r="3" fill="{INK}"/>')
        o.append(f'<path d="M136 352 L180 420 L224 352" fill="none" stroke="{arm2}" stroke-width="12"/>')
        o.append(f'<circle cx="180" cy="430" r="18" fill="{arm2}" stroke="{INK}" stroke-width="4"/><circle cx="180" cy="430" r="7" fill="{arm}"/>')
        if p.get("cape"):
            o.append(f'<path d="M40 470 Q60 400 100 360" stroke="{p["cape"]}" stroke-width="16" fill="none"/><path d="M320 470 Q300 400 260 360" stroke="{p["cape"]}" stroke-width="16" fill="none"/>')
    # Neck and face.
    o.append(f'<path d="M154 290 L154 345 Q180 360 206 345 L206 290Z" fill="{sk2}" stroke="{INK}" stroke-width="3"/>')
    chin = 318 if f else 330 + p.get("chin", 0)
    o.append(f'<path d="M{180 - w - 4} 190 Q{180 - w - 8} 270 {180 - w * 0.5} 306 Q180 {chin} {180 + w * 0.5} 306 Q{180 + w + 8} 270 {180 + w + 4} 190 Q180 150 {180 - w - 4} 190Z" fill="{skin}" stroke="{INK}" stroke-width="4"/>')
    o.append(f'<path d="M{180 + w * 0.2} 200 Q{180 + w + 6} 240 {180 + w * 0.45} 304 Q{180 + w + 8} 262 {180 + w + 4} 196Z" fill="{sk2}" opacity=".5"/>')
    for s in (-1, 1):
        o.append(f'<path d="M{180 + s * (w + 3)} 228 q{s * 14} -4 {s * 12} 22 q{-s * 2} 14 {-s * 12} 12Z" fill="{skin}" stroke="{INK}" stroke-width="3"/>')
        if f and p.get("earring", True):
            o.append(f'<circle cx="{180 + s * (w + 10)}" cy="262" r="5" fill="#e9d38a" stroke="{INK}" stroke-width="1.5"/>')
    # Eyes and brows.
    fierce = p.get("fierce", 0.5)
    ey = 238
    if p.get("mask"):
        o.append(f'<path d="M{180 - w - 4} 214 Q180 196 {180 + w + 4} 214 L{180 + w} 262 Q180 276 {180 - w} 262Z" fill="#8a6a3a" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M{180 - w + 6} 222 Q180 210 {180 + w - 6} 222" stroke="#c9a24a" stroke-width="3" fill="none"/>')
    for s in (-1, 1):
        ex = 180 + s * 23
        if p.get("mask"):
            o.append(f'<path d="M{ex - 14} {ey} Q{ex} {ey - 10} {ex + 14} {ey} Q{ex} {ey + 6} {ex - 14} {ey}Z" fill="{INK}"/><circle cx="{ex}" cy="{ey - 1}" r="3" fill="#f2d070"/>')
            continue
        if f:
            o.append(f'<path d="M{ex - 15} {ey} Q{ex} {ey - 11} {ex + 15} {ey}" stroke="{INK}" stroke-width="3.5" fill="none"/>')
            o.append(f'<ellipse cx="{ex}" cy="{ey + 2}" rx="7" ry="8" fill="#2a1a12"/><circle cx="{ex + 2}" cy="{ey - 1}" r="2.4" fill="#fff"/>')
            t = 6 * fierce
            o.append(f'<path d="M{ex - s * 14} {ey - 18 + t * 0.6} Q{ex} {ey - 26} {ex + s * 15} {ey - 21 - t * 0.4}" stroke="{hair}" stroke-width="{3 + 2 * fierce}" fill="none" stroke-linecap="round"/>')
        else:
            if p.get("calm"):
                o.append(f'<path d="M{ex - 15} {ey} Q{ex} {ey - 8} {ex + 15} {ey}" stroke="{INK}" stroke-width="3.5" fill="none"/><circle cx="{ex}" cy="{ey - 1}" r="4" fill="{INK}"/>')
            else:
                o.append(f'<path d="M{ex - 16} {ey + 2} L{ex + 16} {ey + 2} Q{ex} {ey - 9} {ex - 16} {ey + 2}Z" fill="#fff" stroke="{INK}" stroke-width="3"/>')
                o.append(f'<circle cx="{ex}" cy="{ey - 1}" r="5" fill="{INK}"/>')
            t = 8 * fierce
            o.append(f'<path d="M{ex - s * 18} {ey - 14 + t * 0.6} Q{ex} {ey - 22} {ex + s * 20} {ey - 22 - t * 0.5}" stroke="{hair}" stroke-width="{4 + 4 * fierce}" stroke-linecap="round" fill="none"/>')
        if p.get("old"):
            o.append(f'<path d="M{ex + s * 14} {ey + 8} q{s * 6} 4 {s * 10} 0" stroke="{INK}" stroke-width="1.5" fill="none" opacity=".6"/>')
    if p.get("old"):
        o.append(f'<path d="M160 206 Q180 200 200 206 M164 214 Q180 209 196 214" stroke="{INK}" stroke-width="1.5" fill="none" opacity=".5"/>')
    if p.get("scar"):
        o.append(f'<path d="M206 220 L222 262" stroke="#8e2f27" stroke-width="3"/>')
    # Nose and mouth.
    if p.get("muzzle"):  # monkey face: a light muzzle around nose and mouth
        o.append(f'<ellipse cx="180" cy="278" rx="{w * 0.62}" ry="34" fill="{p["muzzle"]}" stroke="{INK}" stroke-width="2"/>')
    if p.get("snout"):  # pig snout
        o.append(f'<ellipse cx="180" cy="270" rx="26" ry="18" fill="#e9a3a8" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<ellipse cx="171" cy="270" rx="4" ry="6" fill="{INK}"/><ellipse cx="189" cy="270" rx="4" ry="6" fill="{INK}"/>')
    elif not p.get("muzzle"):
        o.append(f'<path d="M180 248 L174 272 Q180 276 186 272" stroke="{INK}" stroke-width="3" fill="none"/>')
    else:
        o.append(f'<path d="M174 262 L180 268 L186 262" stroke="{INK}" stroke-width="3" fill="none"/>')
    if p.get("third_eye"):
        o.append(f'<path d="M180 194 Q188 206 180 218 Q172 206 180 194Z" fill="#fff" stroke="{INK}" stroke-width="2.5"/><circle cx="180" cy="206" r="3.5" fill="#b8322a"/>')
    if f:
        o.append('<path d="M170 292 Q180 298 190 292 Q180 289 170 292Z" fill="#b8323a" stroke="#7a1b22" stroke-width="1.5"/>')
        if p.get("dot"):
            o.append('<path d="M180 196 l5 8 l-5 8 l-5 -8Z" fill="#d1243a"/>')
        o.append('<ellipse cx="150" cy="276" rx="12" ry="6" fill="#e0707a" opacity=".35"/><ellipse cx="210" cy="276" rx="12" ry="6" fill="#e0707a" opacity=".35"/>')
    elif p.get("smile"):
        o.append(f'<path d="M166 290 Q180 302 194 290" stroke="{INK}" stroke-width="3" fill="none"/>')
    elif p.get("shout"):
        o.append(f'<path d="M166 288 Q180 284 194 288 Q192 306 180 308 Q168 306 166 288Z" fill="#5a1a1a" stroke="{INK}" stroke-width="3"/>')
    else:
        o.append(f'<path d="M168 292 Q180 296 192 292" stroke="{INK}" stroke-width="3" fill="none"/>')
    b = p.get("beard")
    bc = p.get("beardc", hair)
    stache = f'<path d="M160 284 Q180 276 200 284 Q200 292 180 288 Q160 292 160 284Z" fill="{bc}"/>'
    if b == "long":
        o.append(f'<path d="M150 296 Q156 330 168 384 Q180 414 192 384 Q204 330 210 296 Q196 310 180 306 Q164 310 150 296Z" fill="{bc}" stroke="#000" stroke-width="2"/>')
        o.append(stache)
        for x in (166, 180, 194):
            o.append(f'<path d="M{x} 312 q{(x - 180) / 6} 30 0 60" stroke="#666" stroke-width="1.5" fill="none" opacity=".6"/>')
    elif b == "full":
        o.append(f'<path d="M{180 - w - 4} 232 Q{180 - w - 10} 330 180 352 Q{180 + w + 10} 330 {180 + w + 4} 232 Q{180 + w} 296 180 300 Q{180 - w} 296 {180 - w - 4} 232Z" fill="{bc}" stroke="#000" stroke-width="2"/>')
        for i in range(6):
            x = 140 + i * 16
            o.append(f'<path d="M{x} {300 + abs(i - 2.5) * -4} l{(i - 2.5) * 2} 22" stroke="#444" stroke-width="2"/>')
        o.append(stache)
    elif b == "short":
        o.append(f'<path d="M{180 - w + 14} 266 Q{180 - w + 18} 316 180 328 Q{180 + w - 18} 316 {180 + w - 14} 266 Q{180 + w - 24} 300 180 306 Q{180 - w + 24} 300 {180 - w + 14} 266Z" fill="{bc}"/>')
        o.append(stache)
    elif b == "goatee":
        o.append(f'<path d="M168 300 Q180 340 192 300 Q180 308 168 300Z" fill="{bc}"/><path d="M162 285 Q180 278 198 285" stroke="{bc}" stroke-width="4" fill="none"/>')
    elif b == "stache":
        o.append(f'<path d="M156 288 Q170 276 180 284 Q190 276 204 288 Q190 284 180 290 Q170 284 156 288Z" fill="{bc}"/>')
    # Hair and headgear.
    hg = p.get("head", "helmet")
    if p.get("ears"):  # big floppy pig ears
        for s in (-1, 1):
            o.append(f'<path d="M{180 + s * (w - 6)} 178 Q{180 + s * (w + 50)} 160 {180 + s * (w + 40)} 236 Q{180 + s * (w + 10)} 214 {180 + s * (w - 2)} 196Z" fill="{skin}" stroke="{INK}" stroke-width="3"/>')
    if p.get("horns"):
        for s in (-1, 1):
            o.append(f'<path d="M{180 + s * (w - 4)} 168 Q{180 + s * (w + 70)} 150 {180 + s * (w + 64)} 70 Q{180 + s * (w + 40)} 130 {180 + s * (w - 14)} 150Z" fill="#e9e2cf" stroke="{INK}" stroke-width="3"/>')
    if not p.get("bald"):
        o.append(f'<path d="M{180 - w - 6} 210 Q{180 - w - 10} 150 180 140 Q{180 + w + 10} 150 {180 + w + 6} 210 Q{180 + w - 6} 176 180 172 Q{180 - w + 6} 176 {180 - w - 6} 210Z" fill="{hair}" stroke="{INK}" stroke-width="3"/>')
    hc = p.get("hat", arm2)
    if hg in ("helmet", "helmet_flaps"):
        if hg == "helmet_flaps":
            for s in (-1, 1):
                o.append(f'<path d="M{180 + s * (w + 4)} 176 Q{180 + s * (w + 26)} 230 {180 + s * (w + 16)} 280 L{180 + s * (w + 2)} 262 Q{180 + s * (w + 8)} 220 {180 + s * (w - 4)} 190Z" fill="{hc}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<path d="M112 196 Q110 110 180 100 Q250 110 248 196 L232 186 Q228 150 180 146 Q132 150 128 186Z" fill="{hc}" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M112 196 Q180 168 248 196" stroke="{INK}" stroke-width="4" fill="none"/><path d="M180 100 L180 60" stroke="{INK}" stroke-width="6"/>')
        o.append(f'<path d="M164 128 L180 110 L196 128 L180 150Z" fill="{p.get("gem", "#b8322a")}" stroke="{INK}" stroke-width="2"/>')
        if p.get("pheasant"):
            for s in (-1, 1):
                o.append(f'<path d="M{180 + s * 10} 104 Q{180 + s * 80} 0 {180 + s * 150} 40" stroke="{INK}" stroke-width="5" fill="none"/><path d="M{180 + s * 10} 104 Q{180 + s * 80} 0 {180 + s * 150} 40" stroke="#c9a24a" stroke-width="2" fill="none"/>')
        else:
            o.append(f'<path d="M180 64 Q150 30 176 8 Q190 36 214 20 Q206 52 180 64Z" fill="{p.get("plume", "#c0392b")}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<path d="M140 150 Q180 120 220 150" stroke="url(#sh-{uid})" stroke-width="10" fill="none"/>')
    elif hg == "headscarf":
        o.append(f'<path d="M116 200 Q104 120 180 112 Q256 120 244 200 Q230 160 180 156 Q130 160 116 200Z" fill="{hc}" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M236 170 Q290 200 300 260 Q270 220 240 200Z" fill="{hc}" stroke="{INK}" stroke-width="3"/>')
    elif hg == "headband":
        o.append(f'<path d="M168 150 Q180 96 192 150Z" fill="{hair}" stroke="{INK}" stroke-width="3"/><ellipse cx="180" cy="116" rx="20" ry="16" fill="{hair}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<path d="M{180 - w - 6} 192 Q180 172 {180 + w + 6} 192" stroke="{hc}" stroke-width="12" fill="none"/>')
        o.append(f'<path d="M{180 + w + 4} 190 Q{180 + w + 40} 196 {180 + w + 48} 236 M{180 + w + 4} 194 Q{180 + w + 30} 210 {180 + w + 30} 250" stroke="{hc}" stroke-width="7" fill="none"/>')
    elif hg == "topknot":
        o.append(f'<ellipse cx="180" cy="128" rx="22" ry="18" fill="{hair}" stroke="{INK}" stroke-width="3"/><path d="M158 132 L202 132" stroke="{hc}" stroke-width="7"/>')
        o.append(f'<path d="M178 110 L214 98" stroke="#d9b25a" stroke-width="4"/>')
    elif hg == "qin_cap":  # the bound cap of Qin officers
        o.append(f'<path d="M150 156 Q150 104 186 100 Q220 106 212 156Z" fill="{hc}" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M212 120 Q236 118 236 104 Q222 96 206 104" fill="{hc}" stroke="{INK}" stroke-width="3"/>')
        for s in (-1, 1):
            o.append(f'<path d="M{180 + s * 30} 150 Q{180 + s * (w + 4)} 250 {180 + s * 30} 312" stroke="{hc}" stroke-width="4" fill="none"/>')
    elif hg == "scholar":
        o.append(f'<path d="M150 150 L150 106 Q180 92 210 106 L210 150Z" fill="{hc}" stroke="{INK}" stroke-width="4"/><path d="M150 120 L210 120" stroke="#888" stroke-width="2"/>')
        o.append(f'<path d="M130 160 Q180 142 230 160" stroke="{hc}" stroke-width="8" fill="none"/>')
    elif hg == "crown":
        o.append(f'<path d="M122 170 L122 120 L238 120 L238 170Z" fill="#1d1d22" stroke="{INK}" stroke-width="4"/>')
        o.append('<rect x="96" y="104" width="168" height="16" fill="#1d1d22" stroke="#c9a24a" stroke-width="3"/>')
        for x in range(104, 260, 14):
            o.append(f'<path d="M{x} 120 L{x} 168" stroke="#c9a24a" stroke-width="2"/><circle cx="{x}" cy="170" r="3" fill="#d14"/>')
    elif hg == "futou":  # black gauze hat with long side wings (Tang to Ming officials)
        o.append(f'<path d="M126 176 Q124 112 180 106 Q236 112 234 176Z" fill="#17171c" stroke="{INK}" stroke-width="4"/>')
        o.append('<path d="M150 112 Q180 84 210 112" fill="#17171c" stroke="#000" stroke-width="3"/>')
        w2 = p.get("wings", 110)
        for s in (-1, 1):
            o.append(f'<path d="M{180 + s * 50} 150 L{180 + s * w2 * 1.4} 142 L{180 + s * w2 * 1.4} 154 L{180 + s * 50} 160Z" fill="#17171c"/>')
    elif hg == "bun":
        o.append(f'<ellipse cx="180" cy="110" rx="52" ry="40" fill="{hair}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<ellipse cx="128" cy="140" rx="26" ry="22" fill="{hair}"/><ellipse cx="232" cy="140" rx="26" ry="22" fill="{hair}"/>')
        o.append('<path d="M210 100 L262 74" stroke="#d9b25a" stroke-width="5"/><circle cx="264" cy="73" r="7" fill="#d14"/>')
        for i, (x, y) in enumerate([(262, 80), (270, 92), (258, 96)]):
            o.append(f'<path d="M{x} {y} l0 {20 + i * 6}" stroke="#d9b25a" stroke-width="2"/><circle cx="{x}" cy="{y + 22 + i * 6}" r="3.5" fill="#e9d38a"/>')
        o.append(f'<circle cx="140" cy="118" r="13" fill="{p.get("flower", "#e06a8a")}" stroke="#7a1b22" stroke-width="2"/><circle cx="140" cy="118" r="4" fill="#ffd36a"/>')
        if p.get("phoenix"):
            o.append('<path d="M146 82 Q180 30 214 82 Q198 68 180 74 Q162 68 146 82Z" fill="#d9b25a" stroke="#7a5a1a" stroke-width="2"/><circle cx="180" cy="58" r="7" fill="#d14"/>')
            for s in (-1, 1):
                o.append(f'<path d="M{180 + s * 30} 84 Q{180 + s * 70} 70 {180 + s * 84} 100" stroke="#d9b25a" stroke-width="4" fill="none"/>')
    elif hg == "hood":  # fur-trimmed travelling hood (Wang Zhaojun at the frontier)
        o.append(f'<path d="M100 250 Q90 110 180 96 Q270 110 260 250 Q250 170 180 160 Q110 170 100 250Z" fill="{hc}" stroke="{INK}" stroke-width="4"/>')
        o.append(f'<path d="M104 250 Q96 120 180 104 Q264 120 256 250" stroke="#f4efe6" stroke-width="14" fill="none"/>')
    elif hg == "warrior_bun":  # a bun with a war ribbon and a pheasant feather
        o.append(f'<ellipse cx="180" cy="116" rx="40" ry="30" fill="{hair}" stroke="{INK}" stroke-width="3"/>')
        o.append(f'<path d="M{180 - w - 6} 186 Q180 166 {180 + w + 6} 186" stroke="{hc}" stroke-width="10" fill="none"/>')
        o.append(f'<path d="M{180 - w - 4} 184 Q{180 - w - 40} 200 {180 - w - 46} 250" stroke="{hc}" stroke-width="7" fill="none"/>')
        o.append(f'<path d="M196 100 Q250 20 330 44" stroke="{INK}" stroke-width="5" fill="none"/><path d="M196 100 Q250 20 330 44" stroke="#c9a24a" stroke-width="2" fill="none"/>')
        o.append('<circle cx="160" cy="104" r="8" fill="#d14" stroke="#7a1b22" stroke-width="2"/>')
    elif hg == "circlet":  # golden fillet with two long pheasant feathers (Sun Wukong)
        o.append(f'<path d="M{180 - w - 6} 186 Q180 160 {180 + w + 6} 186" stroke="#e8c050" stroke-width="12" fill="none"/>')
        o.append('<circle cx="180" cy="172" r="8" fill="#b8322a" stroke="#7a1b22" stroke-width="2"/>')
        for s in (-1, 1):
            o.append(f'<path d="M{180 + s * 14} 170 Q{180 + s * 90} 30 {180 + s * 160} 60" stroke="{INK}" stroke-width="5" fill="none"/><path d="M{180 + s * 14} 170 Q{180 + s * 90} 30 {180 + s * 160} 60" stroke="#e8c050" stroke-width="2" fill="none"/>')
    elif hg == "buddha_crown":  # five-buddha crown of a monk
        for i in range(5):
            x = 132 + i * 24
            o.append(f'<path d="M{x} 170 L{x + 4} 122 Q{x + 12} 108 {x + 20} 122 L{x + 24} 170Z" fill="#e8c050" stroke="{INK}" stroke-width="3"/>')
            o.append(f'<circle cx="{x + 12}" cy="140" r="5" fill="#b8322a"/>')
    elif hg == "veil":  # a flowing white hood (Guanyin)
        o.append(f'<path d="M100 330 Q88 120 180 100 Q272 120 260 330 Q250 190 180 168 Q110 190 100 330Z" fill="{hc}" stroke="{INK}" stroke-width="4"/>')
        o.append('<circle cx="180" cy="150" r="10" fill="#e8c050" stroke="#7a5a1a" stroke-width="2"/>')
    elif hg == "twin_buns":  # a child's two topknots
        for s in (-1, 1):
            o.append(f'<circle cx="{180 + s * 36}" cy="132" r="20" fill="{hair}" stroke="{INK}" stroke-width="3"/><path d="M{180 + s * 24} 140 L{180 + s * 48} 140" stroke="{hc}" stroke-width="6"/>')
    elif hg == "bronze":  # Shang bronze-and-jade headdress
        o.append(f'<path d="M120 180 Q118 120 180 112 Q242 120 240 180 Q220 150 180 150 Q140 150 120 180Z" fill="{hair}" stroke="{INK}" stroke-width="3"/>')
        o.append('<path d="M118 168 Q180 140 242 168 L240 150 Q180 122 120 150Z" fill="#6f8a5a" stroke="#1a0f0a" stroke-width="3"/>')
        for i, x in enumerate(range(132, 236, 20)):
            o.append(f'<path d="M{x} {150 - (2 - abs(i - 2.5)) * 6} l8 -26 l8 26Z" fill="#7fbf9a" stroke="{INK}" stroke-width="2"/>')
    # Rarity frame.
    o.append(f'<rect x="6" y="6" width="348" height="468" fill="none" stroke="{fr}" stroke-width="8"/>')
    o.append(f'<rect x="14" y="14" width="332" height="452" fill="none" stroke="{fr2}" stroke-width="2"/>')
    if rarity == "USR":  # the top tier gets a second, jade line
        o.append('<rect x="20" y="20" width="320" height="440" fill="none" stroke="#3aa58a" stroke-width="3"/>')
    for cx, cy in ((6, 6), (354, 6), (6, 474), (354, 474)):
        o.append(f'<path d="M{cx - 12} {cy} L{cx} {cy - 12} L{cx + 12} {cy} L{cx} {cy + 12}Z" fill="{fr}" stroke="{fr2}" stroke-width="2"/>')
    o.append("</svg>")
    return "\n".join(o) + "\n"


RED = ("#7a1f1f", "#c9a24a")
DARK = ("#2a2a30", "#8a8a96")
BLACK = ("#1e1e24", "#b03a2e")
GREEN = ("#1f5a3a", "#6f9a5a")
BLUE = ("#1f3a6a", "#c9a24a")
WHITE = ("#e9e2cf", "#4a5a7a")
BRONZE = ("#5a3a22", "#c08a5a")
PALE = ("#f1c9a5", "#d9a47f")
TAN = ("#d8a47a", "#b07a52")
RUDDY = ("#b8473a", "#8e2f27")
DUSKY = ("#a8714a", "#7a4a2a")

GENERALS = {
    "fu_hao": dict(female=True, armor=BRONZE, head="bronze", weapon="axe", bg="jade", fierce=0.7, earring=True),
    "xi_shi": dict(female=True, robe=True, armor=("#e8eef0", "#7fb3c4"), head="bun", flower="#f2a0b8", bg="lake", weapon="flower", accent="#f2a0b8"),
    "bai_qi": dict(armor=BLACK, head="qin_cap", hat="#2a2a30", beard="short", fierce=1.0, bg="night", weapon="glaive", scar=True),
    "meng_tian": dict(armor=DARK, head="helmet_flaps", hat="#8a8a96", beard="stache", bg="sand", weapon="spear", plume="#2a2a30"),
    "li_si": dict(robe=True, armor=("#2a2a30", "#9a7a3a"), head="qin_cap", hat="#1d1d22", beard="goatee", calm=True, bg="night", weapon="brush"),
    "zhang_han": dict(armor=DARK, head="qin_cap", hat="#3a3a40", beard="short", fierce=0.6, bg="sand", weapon="spear"),
    "xiang_yu": dict(armor=BLACK, head="helmet", hat="#2a2a30", plume="#b03a2e", beard="stache", fierce=1.0, jaw=1.08, bg="ember", weapon="halberd", cape="#b03a2e"),
    "han_xin": dict(armor=RED, head="topknot", beard="stache", fierce=0.5, calm=True, bg="sky", weapon="banner", accent="#b8322a"),
    "zhang_liang": dict(robe=True, armor=WHITE, head="scholar", hat="#2b2b33", beard="goatee", calm=True, bg="lake", weapon="jade"),
    "liu_bang": dict(robe=True, armor=("#7a1f1f", "#e8c050"), head="crown", beard="short", smile=True, bg="gold", dragon=True, weapon="sword", accent="#e8c050"),
    "xiao_he": dict(robe=True, armor=("#3a2a1e", "#c9a24a"), head="scholar", hat="#1d1d22", beard="long", old=True, calm=True, bg="sand", weapon="brush"),
    "huo_qubing": dict(armor=RED, head="helmet", plume="#e8c050", beard=None, fierce=0.8, jaw=0.94, bg="sand", weapon="spear", cape="#7a1f1f"),
    "fan_kuai": dict(armor=BRONZE, head="headband", hat="#7a1f1f", beard="full", fierce=0.9, shout=True, jaw=1.1, bg="ember", weapon="axe", skin=TAN),
    "zhou_bo": dict(armor=DARK, head="helmet", hat="#6a6a74", plume="#2a2a30", beard="short", old=True, fierce=0.4, bg="sky", weapon="spear"),
    "wang_zhaojun": dict(female=True, robe=True, armor=("#b8322a", "#f4efe6"), head="hood", hat="#b8322a", bg="sky", weapon="pipa"),
    "zhuge_liang": dict(robe=True, armor=WHITE, head="scholar", hat="#2b2b33", beard="goatee", calm=True, bg="sky", weapon="fan"),
    "guan_yu": dict(armor=GREEN, head="headscarf", hat="#1f5a3a", skin=RUDDY, beard="long", fierce=0.9, bg="jade", weapon="glaive", accent="#1f5a3a"),
    "zhao_yun": dict(armor=("#e9e2cf", "#7a9ac0"), head="helmet", hat="#c8d0d8", plume="#f4efe6", fierce=0.5, jaw=0.94, bg="sky", weapon="spear", cape="#f4efe6"),
    "lu_bu": dict(armor=("#3a1a1a", "#b03a2e"), head="helmet", hat="#b03a2e", pheasant=True, fierce=1.0, jaw=1.04, bg="dusk", weapon="halberd", beast=True, cape="#b03a2e"),
    "cao_cao": dict(robe=True, armor=("#1f2a44", "#c9a24a"), head="scholar", hat="#1d1d22", beard="goatee", fierce=0.7, bg="night", weapon="sword"),
    "sun_quan": dict(robe=True, armor=("#7a1f1f", "#c9a24a"), head="crown", beard="short", beardc="#6a2a1a", fierce=0.4, bg="lake", dragon=True, weapon="sword"),
    "zhou_yu": dict(armor=("#7a1f1f", "#e9e2cf"), head="helmet", hat="#c9a24a", plume="#e9e2cf", fierce=0.4, calm=True, jaw=0.92, bg="ember", weapon="bow"),
    "liu_bei": dict(robe=True, armor=("#2a5a3a", "#e8c050"), head="crown", beard="short", smile=True, bg="jade", dragon=True, weapon="sword", accent="#e8c050"),
    "zhang_fei": dict(armor=BLACK, head="headband", hat="#1e1e24", skin=DUSKY, beard="full", fierce=1.0, shout=True, jaw=1.12, bg="night", weapon="spear"),
    "xu_huang": dict(armor=("#2a3a5a", "#8a8a96"), head="helmet", hat="#6a6a74", plume="#2a3a5a", beard="short", fierce=0.7, bg="night", weapon="axe"),
    "gan_ning": dict(armor=("#5a3a22", "#c9a24a"), head="headband", hat="#e8c050", beard="stache", fierce=0.9, bg="lake", weapon="glaive", smile=True),
    "wei_yan": dict(armor=("#5a1a1a", "#8a8a96"), head="helmet_flaps", hat="#5a1a1a", plume="#2a2a30", beard="full", skin=TAN, fierce=1.0, bg="dusk", weapon="glaive"),
    "diao_chan": dict(female=True, robe=True, armor=("#b986b8", "#f4efe6"), head="bun", flower="#f2a0b8", bg="plum", weapon="flower", accent="#f4c0d8", dot=True),
    "sun_shangxiang": dict(female=True, armor=("#b8322a", "#e8c050"), head="warrior_bun", hat="#b8322a", fierce=0.8, bg="lake", weapon="bow"),
    "li_jing": dict(armor=("#2a3a5a", "#c9a24a"), head="helmet_flaps", hat="#c9a24a", plume="#2a3a5a", beard="short", calm=True, bg="sky", weapon="banner", accent="#2a3a5a"),
    "qin_qiong": dict(armor=("#c9a24a", "#7a5a1a"), head="helmet", hat="#c9a24a", plume="#b03a2e", beard="short", skin=TAN, fierce=0.7, bg="gold", weapon="sword"),
    "wu_zetian": dict(female=True, robe=True, armor=("#8a1c2a", "#e8c050"), head="bun", phoenix=True, flower="#d14", bg="gold", dragon=True, weapon="jade", fierce=0.6, dot=True),
    "cheng_zhijie": dict(armor=("#3a2a1e", "#c08a5a"), head="headband", hat="#b8322a", beard="full", skin=DUSKY, smile=True, jaw=1.1, bg="ember", weapon="axe"),
    "yang_guifei": dict(female=True, robe=True, armor=("#e8a0b0", "#e8c050"), head="bun", flower="#f05a7a", bg="plum", weapon="flower", accent="#f05a7a", dot=True, jaw=1.06),
    "lady_pingyang": dict(female=True, armor=("#7a1f1f", "#c9a24a"), head="warrior_bun", hat="#7a1f1f", fierce=0.8, bg="dusk", weapon="banner", accent="#7a1f1f", cape="#7a1f1f"),
    "yue_fei": dict(armor=("#7a1f1f", "#c9a24a"), head="helmet", hat="#c9a24a", plume="#b03a2e", beard="stache", fierce=0.8, bg="jade", weapon="spear", cape="#7a1f1f"),
    "yang_ye": dict(armor=("#4a4a52", "#c9a24a"), head="helmet_flaps", hat="#8a8a96", plume="#b03a2e", beard="long", beardc="#d8d8d8", hair="#c8c8c8", old=True, fierce=0.6, bg="night", weapon="glaive"),
    "yang_yanzhao": dict(armor=("#e9e2cf", "#7a9ac0"), head="helmet_flaps", hat="#c8d0d8", plume="#b03a2e", beard="stache", fierce=0.6, bg="sky", weapon="spear"),
    "di_qing": dict(armor=("#3a3a40", "#c9a24a"), head="helmet", hat="#3a3a40", plume="#c9a24a", mask=True, bg="night", weapon="spear", longhair=True),
    "liang_hongyu": dict(female=True, armor=("#1f3a6a", "#e8c050"), head="warrior_bun", hat="#1f3a6a", fierce=0.7, bg="lake", weapon="banner", accent="#b8322a"),
    "qi_jiguang": dict(armor=("#7a1f1f", "#c9a24a"), head="helmet", hat="#2a2a30", plume="#b03a2e", beard="short", fierce=0.7, bg="lake", weapon="sword"),
    "zheng_he": dict(robe=True, armor=("#1f3a6a", "#e8c050"), head="futou", wings=92, calm=True, smile=True, jaw=1.08, bg="lake", weapon="compass"),
    "yu_dayou": dict(armor=("#3a2a1e", "#c9a24a"), head="helmet_flaps", hat="#5a3a22", plume="#2a2a30", beard="full", fierce=0.8, bg="sand", weapon="glaive"),
    "qin_liangyu": dict(female=True, armor=("#2a3a2a", "#c9a24a"), head="warrior_bun", hat="#b8322a", fierce=0.9, bg="jade", weapon="spear", accent="#b8322a", cape="#b8322a"),
    # Journey to the West (ไซอิ๋ว)
    "sun_wukong": dict(armor=("#c9a24a", "#7a1f1f"), head="circlet", hair="#b8862a", skin=("#c8903e", "#9a6a2a"), muzzle="#f1d2a8", fierce=0.9, smile=True, jaw=0.96, bg="heaven", weapon="staff", cape="#b8322a"),
    "tang_sanzang": dict(robe=True, armor=("#b8322a", "#e8c050"), head="buddha_crown", bald=True, calm=True, smile=True, bg="sand", weapon="staff", halo="#f0e0a0"),
    "zhu_bajie": dict(robe=True, armor=("#2a2a30", "#8a8a96"), head="none", skin=("#f0b8bc", "#d9959a"), hair="#2a2a30", snout=True, ears=True, bald=True, smile=True, jaw=1.16, bg="jade", weapon="rake"),
    "sha_wujing": dict(robe=True, armor=("#3f5a7a", "#c9a24a"), head="none", bald=True, skin=DUSKY, beard="full", beardc="#8e2f27", fierce=0.6, bg="lake", weapon="spear"),
    "bai_long_ma": dict(robe=True, armor=WHITE, head="topknot", hat="#e9e2cf", fierce=0.3, calm=True, jaw=0.92, bg="lake", weapon="jade"),
    "niu_mowang": dict(armor=BLACK, head="none", horns=True, skin=DUSKY, beard="full", fierce=1.0, shout=True, jaw=1.18, bg="flame", weapon="halberd", cape="#2a2a30"),
    "tieshan_gongzhu": dict(female=True, robe=True, armor=("#7a1f3d", "#e8c050"), head="bun", flower="#d14", bg="flame", weapon="fan", fierce=0.8),
    "hong_haier": dict(armor=("#c0281e", "#e8c050"), head="twin_buns", hat="#e8c050", fierce=0.9, jaw=0.86, bg="flame", weapon="fire", accent="#f07a2a"),
    "baigujing": dict(female=True, robe=True, armor=("#e9e2cf", "#9a9a9a"), head="bun", hair="#2a2a30", skin=("#f4ece0", "#d8cfc2"), flower="#e9e2cf", bg="night", weapon="flower", accent="#e9e2cf", fierce=0.7),
    # Gods (เทพจีน)
    "jade_emperor": dict(robe=True, armor=("#c9a24a", "#7a1f1f"), head="crown", beard="long", calm=True, bg="heaven", dragon=True, weapon="jade", halo="#f0e0a0"),
    "guanyin": dict(female=True, robe=True, armor=("#f4efe6", "#c9a24a"), head="veil", hat="#f4efe6", calm=True, bg="lake", weapon="vase", halo="#f0e0a0", dot=True),
    "erlang_shen": dict(armor=("#c8d0d8", "#c9a24a"), head="helmet", hat="#c9a24a", plume="#b03a2e", third_eye=True, fierce=0.8, jaw=0.94, bg="heaven", weapon="glaive", cape="#2a3a5a", halo="#f0e0a0"),
    "nezha": dict(armor=("#c0281e", "#e8c050"), head="twin_buns", hat="#b8322a", fierce=0.8, jaw=0.86, bg="heaven", weapon="ring", cape="#d14"),
    "hou_yi": dict(armor=BRONZE, head="headband", hat="#b8322a", beard="short", fierce=0.8, bg="ember", weapon="bow"),
    "taishang_laojun": dict(robe=True, armor=("#4a5a3a", "#e9e2cf"), head="topknot", hair="#e9e2cf", beard="long", beardc="#f4efe6", old=True, calm=True, smile=True, bg="heaven", weapon="whisk", halo="#f0e0a0"),
    "chang_e": dict(female=True, robe=True, armor=("#cfd8e6", "#7a9ac0"), head="bun", flower="#f4efe6", bg="moon", weapon="flower", accent="#f4efe6", dot=True),
    "xiwangmu": dict(female=True, robe=True, armor=("#6a3a7a", "#e8c050"), head="bun", phoenix=True, flower="#f2a0b8", bg="plum", weapon="flower", accent="#f2a0b8", halo="#f0e0a0"),
    "tudigong": dict(robe=True, armor=("#a0402a", "#e8c050"), head="scholar", hat="#2b2b33", beard="long", beardc="#f4efe6", hair="#e9e2cf", old=True, smile=True, bg="sand", weapon="staff"),
    # Emperors of each era (ฮ่องเต้)
    "qin_shi_huang": dict(robe=True, armor=("#1e1e24", "#b03a2e"), head="crown", beard="short", fierce=0.8, bg="night", dragon=True, weapon="sword", accent="#b03a2e"),
    "han_wudi": dict(robe=True, armor=("#3a1a1a", "#c9a24a"), head="crown", beard="goatee", fierce=0.6, bg="sand", dragon=True, weapon="sword"),
    "guangwu": dict(robe=True, armor=("#7a1f1f", "#c9a24a"), head="crown", beard="short", calm=True, bg="dusk", dragon=True, weapon="sword"),
    "sui_wendi": dict(robe=True, armor=("#4a3a6a", "#c9a24a"), head="crown", beard="full", calm=True, bg="sky", dragon=True, weapon="jade"),
    "tang_taizong": dict(robe=True, armor=("#c9a24a", "#7a1f1f"), head="futou", wings=60, beard="full", fierce=0.6, bg="gold", dragon=True, weapon="bow"),
    "song_taizu": dict(robe=True, armor=("#d9b25a", "#7a1f1f"), head="futou", wings=130, beard="short", jaw=1.12, smile=True, bg="sky", dragon=True, weapon="spear"),
    "kublai_khan": dict(robe=True, armor=("#e9e2cf", "#7a5a3a"), head="hood", hat="#7a5a3a", beard="stache", jaw=1.1, calm=True, bg="sand", weapon="bow"),
    "hongwu": dict(robe=True, armor=("#d9b25a", "#b8322a"), head="futou", wings=70, beard="full", jaw=1.14, fierce=0.7, chin=8, bg="dusk", dragon=True, weapon="sword"),
    "yongle": dict(robe=True, armor=("#d9b25a", "#b8322a"), head="futou", wings=70, beard="long", fierce=0.6, bg="lake", dragon=True, weapon="compass"),
    "kangxi": dict(robe=True, armor=("#e8c050", "#2a3a5a"), head="helmet", hat="#2a2a30", plume="#b8322a", beard="stache", calm=True, jaw=0.94, bg="gold", dragon=True, weapon="bow"),
    "qianlong": dict(robe=True, armor=("#e8c050", "#2a3a5a"), head="helmet", hat="#2a2a30", plume="#b8322a", beard="stache", smile=True, bg="jade", dragon=True, weapon="brush"),
}

if __name__ == "__main__":
    generals = json.load(open(os.path.join(ROOT, "packages/shared/data/generals.json"), encoding="utf-8"))
    os.makedirs(OUT, exist_ok=True)
    missing = [g["id"] for g in generals if g["id"] not in GENERALS]
    if missing:
        raise SystemExit(f"no portrait traits for: {', '.join(missing)}")
    for g in generals:
        with open(os.path.join(OUT, f"{g['id']}.svg"), "w", encoding="utf-8") as fh:
            fh.write(svg(g["id"], GENERALS[g["id"]], g["rarity"]))
    print(f"drew {len(generals)} portraits into {os.path.relpath(OUT, ROOT)}")
