"""Maakt de grote bestanden die de browser-versie nodig heeft (niet in git; ze zijn groot en worden gegenereerd):

  app/model/yolo11n.b64.txt            het detectiemodel als base64-tekst (de artifact-server serveert geen .onnx)
  app/vendor/ort.wasm.min.mjs          ONNX Runtime Web (alleen de WASM-backend)
  app/vendor/ort-wasm-simd-threaded.mjs / .wasm

Gebruik (uit de projectmap):
  .venv/bin/python tools/prepare_assets.py                     # exporteert yolo11n.pt (Ultralytics) en haalt onnxruntime-web via npm
  .venv/bin/python tools/prepare_assets.py --onnx pad/yolo11n.onnx --ort-dir pad/naar/onnxruntime-web/dist   # met bestaande bestanden
"""
from __future__ import annotations

import argparse
import base64
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "app"
ORT_VERSION = "1.31.1"
ORT_FILES = ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]


def export_onnx(dst: Path) -> Path:
    from ultralytics import YOLO  # noqa: PLC0415

    pt = ROOT / "yolo11n.pt"
    model = YOLO(str(pt) if pt.exists() else "yolo11n.pt")
    out = Path(model.export(format="onnx", dynamic=True, simplify=True, opset=17))
    shutil.copy(out, dst)
    return dst


def fetch_ort(dst_dir: Path) -> Path:
    tmp = Path(tempfile.mkdtemp(prefix="ort-"))
    subprocess.run(["npm", "pack", f"onnxruntime-web@{ORT_VERSION}", "--silent"], cwd=tmp, check=True)
    tgz = next(tmp.glob("onnxruntime-web-*.tgz"))
    subprocess.run(["tar", "xzf", str(tgz), "-C", str(tmp)], check=True)
    return tmp / "package" / "dist"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", type=Path, help="bestaand yolo11n.onnx (dynamische invoer)")
    ap.add_argument("--ort-dir", type=Path, help="map met de onnxruntime-web dist-bestanden")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()

    model_txt = APP / "model" / "yolo11n.b64.txt"
    if a.force or not model_txt.exists():
        model_txt.parent.mkdir(parents=True, exist_ok=True)
        onnx = a.onnx
        if onnx is None:
            onnx = export_onnx(Path(tempfile.mkdtemp()) / "yolo11n.onnx")
        model_txt.write_text(base64.b64encode(onnx.read_bytes()).decode("ascii"))
        print(f"model: {model_txt} ({model_txt.stat().st_size / 1e6:.1f} MB)")
    else:
        print("model: bestaat al (gebruik --force om opnieuw te maken)")

    vendor = APP / "vendor"
    vendor.mkdir(parents=True, exist_ok=True)
    if a.force or not all((vendor / f).exists() for f in ORT_FILES):
        src = a.ort_dir or fetch_ort(vendor)
        for f in ORT_FILES:
            shutil.copy(src / f, vendor / f)
        print("onnxruntime-web:", ", ".join(f"{f} ({(vendor / f).stat().st_size / 1e6:.1f} MB)" for f in ORT_FILES))
    else:
        print("onnxruntime-web: bestaat al")


if __name__ == "__main__":
    sys.exit(main())
