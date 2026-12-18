"""
Builds a procedural zone scene so the pipeline can run without hand-made art.

    blender -b --python tools/map-pipeline/blender/make_sample_scene.py -- <zone> <out.blend> <out.source.glb>
(or with the `bpy` Python module: python make_sample_scene.py -- <zone> <out.blend> <out.source.glb>)

Zones: see scenes.SCENES (test_plain, changan_outskirts, graduation_camp).
"""
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from export_zone import export_source_glb  # noqa: E402
from scenes import SCENES  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(argv) < 3 or argv[0] not in SCENES:
        raise SystemExit(f"usage: ... make_sample_scene.py -- <{'|'.join(SCENES)}> <out.blend> <out.source.glb>")
    zone, blend_path, glb_path = argv[0], *(os.path.abspath(p) for p in argv[1:3])
    SCENES[zone]()
    os.makedirs(os.path.dirname(blend_path), exist_ok=True)
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    export_source_glb(glb_path)
    print(f"saved {blend_path} and {glb_path}")


if __name__ == "__main__":
    main()
