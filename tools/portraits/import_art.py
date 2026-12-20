"""Imports painted portraits for the generals.

    python3 tools/portraits/import_art.py <folder>

Put one image per general in <folder>, named by the general's id (guan_yu.png, wu_zetian.jpg ...; see
tools/portraits/PROMPTS.md for the list). Each image is cropped to 3:4 around the centre, resized to 600x800, saved as
apps/client/public/assets/portraits/art/<id>.webp and recorded in packages/shared/data/general_lore.json, so the game
shows it in place of the drawn portrait. Needs Pillow (pip install pillow).
"""

import json
import os
import subprocess
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "apps/client/public/assets/portraits/art")
LORE = os.path.join(ROOT, "packages/shared/data/general_lore.json")
EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def main(folder):
    lore = json.load(open(LORE, encoding="utf-8"))
    by_id = {entry["id"]: entry for entry in lore}
    os.makedirs(OUT, exist_ok=True)
    done, skipped = [], []
    for name in sorted(os.listdir(folder)):
        stem, ext = os.path.splitext(name)
        gid = stem.lower().replace("-", "_").replace(" ", "_")
        if ext.lower() not in EXTS:
            continue
        if gid not in by_id:
            skipped.append(name)
            continue
        im = Image.open(os.path.join(folder, name))
        im = im.convert("RGB")
        w, h = im.size
        if w / h > 0.75:  # too wide: keep the middle
            nw = int(h * 0.75)
            im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
        else:  # too tall: keep the top, where the face is
            im = im.crop((0, 0, w, int(w / 0.75)))
        im = im.resize((600, 800), Image.LANCZOS)
        im.save(os.path.join(OUT, f"{gid}.webp"), "WEBP", quality=82, method=6)
        by_id[gid]["art"] = f"portraits/art/{gid}.webp"
        done.append(gid)
    with open(LORE, "w", encoding="utf-8") as fh:
        json.dump(lore, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    subprocess.run(["pnpm", "exec", "prettier", "--write", LORE], cwd=ROOT, check=False, capture_output=True)
    print(f"imported {len(done)}: {', '.join(done) or '-'}")
    if skipped:
        print(f"skipped (name is not a general id): {', '.join(skipped)}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
