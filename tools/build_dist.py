#!/usr/bin/env python3
"""Stelt de map `dist/` samen: precies de bestanden die de app nodig heeft om online te draaien (zonder tests).

    python tools/build_dist.py            # maakt dist/ en controleert de limieten van de artifact-server
    python tools/build_dist.py --out pad  # andere doelmap

De grote bestanden (AI-model, ONNX Runtime) staan niet in git; maak ze eerst met tools/prepare_assets.py.
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "app"
ALLOWED = {".html", ".css", ".js", ".mjs", ".wasm", ".txt", ".json", ".mp4", ".svg", ".png", ".jpg", ".webp", ".ico"}
MAX_FILE = 32 * 1024 * 1024
MAX_TOTAL = 64 * 1024 * 1024
REQUIRED = [
    "index.html", "css/app.css", "js/app.js", "vendor/ort.wasm.min.mjs", "vendor/ort-wasm-simd-threaded.mjs",
    "vendor/ort-wasm-simd-threaded.wasm", "model/yolo11n.b64.txt", "sample/demo.mp4", "sample/demo_raw.json", "sample/hero.json",
]
COPY = ["index.html", "css", "js", "vendor", "model", "sample"]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(ROOT / "dist"))
    out = Path(ap.parse_args().out).resolve()

    missing = [r for r in REQUIRED if not (APP / r).is_file()]
    if missing:
        print("Ontbrekende bestanden (maak ze met tools/prepare_assets.py en tools/make_sample.mjs):\n  " + "\n  ".join(missing))
        return 1

    if not (APP / "model" / "rtmpose_t.b64.txt").is_file():
        print("Let op: model/rtmpose_t.b64.txt ontbreekt. De app werkt dan zonder houdingen (stilstaande 3D-figuren, geen herkende bewegingen);"
              " zie tools/prepare_assets.py (--pose-onnx).")

    if out.exists():
        shutil.rmtree(out)
    for name in COPY:
        src = APP / name
        if src.is_dir():
            shutil.copytree(src, out / name, ignore=shutil.ignore_patterns(".*", "__pycache__"))
        else:
            out.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, out / name)

    total, bad = 0, []
    for f in sorted(p for p in out.rglob("*") if p.is_file()):
        f.chmod(0o644)
        size = f.stat().st_size
        total += size
        if f.suffix.lower() not in ALLOWED:
            bad.append(f"{f.relative_to(out)}: bestandstype {f.suffix} wordt niet geserveerd")
        if size > MAX_FILE:
            bad.append(f"{f.relative_to(out)}: {size / 2**20:.1f} MiB is groter dan {MAX_FILE // 2**20} MiB")
    if total > MAX_TOTAL:
        bad.append(f"totaal {total / 2**20:.1f} MiB is groter dan {MAX_TOTAL // 2**20} MiB")
    for f in sorted(p for p in out.rglob("*") if p.is_file()):
        if f.stat().st_size > 200_000:
            print(f"  {f.relative_to(out)!s:48} {f.stat().st_size / 2**20:7.2f} MiB")
    print(f"dist: {sum(1 for p in out.rglob('*') if p.is_file())} bestanden, {total / 2**20:.1f} MiB -> {out}")
    if bad:
        print("PROBLEMEN:\n  " + "\n  ".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
