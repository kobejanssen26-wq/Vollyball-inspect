"""Maakt de 'golden' testdata voor de JavaScript-engine uit de Python-engine (de referentie).

Gebruik (uit de projectmap):  .venv/bin/python tools/make_fixtures.py [pad/naar/raw.json]
Schrijft naar app/tests/fixtures/. De JS-tests (node --test app/tests/*.test.mjs) vergelijken hun uitvoer hiermee,
zodat de browser-engine hetzelfde rekent als de Python-engine."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from animation.builder import Det, _clipped, build_result  # noqa: E402
from config.settings import Settings  # noqa: E402
from court_calibration.auto import estimate_auto  # noqa: E402
from court_calibration.homography import foot_point  # noqa: E402
from player_tracking.stitching import hampel, smooth_positions, stitch, summarize  # noqa: E402
from test_modules import _synthetic_scene  # noqa: E402

OUT = ROOT / "app" / "tests" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)


def r(a, nd=4):
    return np.round(np.asarray(a, float), nd).tolist()


def calib_cases(raw: dict | None):
    cases = []
    for name, (theta, cam_h, cam_xz, yaw, seed) in {
        "synthetisch-14deg": (14, 4.5, (9, -7), 0, 1), "synthetisch-20deg-hoog": (20, 6.0, (9, -9), 0, 2),
        "synthetisch-10deg-yaw": (10, 3.0, (4, -6), 8, 3), "synthetisch-laag": (6, 2.0, (9, -5), 0, 4)}.items():
        feet, heads, truth, W, Hh = _synthetic_scene(theta, cam_h, cam_xz=cam_xz, yaw_deg=yaw, seed=seed)
        widths = np.full(len(feet), 55.0)
        groups = np.repeat(np.arange(12), 12)
        Hc, diag = estimate_auto(feet, heads, widths, W, Hh, 70.0, 1.78, groups=groups, bootstrap=0)
        cases.append({"name": name, "W": W, "H": Hh, "fov": 70.0, "person_h": 1.78, "feet": r(feet, 3), "heads": r(heads, 3),
                      "widths": widths.tolist(), "groups": groups.tolist(), "H_out": Hc.flatten().tolist(), "diag": diag,
                      "truth": r(truth, 3), "per": 12})
    if raw is not None:
        W, H = raw["video"]["width"], raw["video"]["height"]
        crop = [0, 236, 720, 405]
        dets = []
        for fi, fr in enumerate(raw["frames"]):
            for tid, x1, y1, x2, y2, conf, lab in fr["d"]:
                box = np.array([x1, y1, x2, y2])
                dets.append(Det(fi, tid, box, foot_point(box), np.array([(x1 + x2) / 2, y1]), x2 - x1, conf, lab))
        track_len: dict = {}
        for d in dets:
            track_len[d.tid] = track_len.get(d.tid, 0) + 1
        s = Settings(crop=crop)
        sel = [d for d in dets if track_len[d.tid] >= max(3, s.min_track_frames // 2) and d.conf >= 0.4 and not _clipped(d.box, W, H, crop)]
        step = max(1, len(sel) // 4000)
        sel = sel[::step]
        feet = np.array([d.foot_r for d in sel]); heads = np.array([d.head_r for d in sel]); widths = np.array([d.width for d in sel])
        groups = np.array([d.tid for d in sel])
        Hc, diag = estimate_auto(feet, heads, widths, W, H, s.fov_deg, s.person_height_m, groups=groups, bootstrap=0)
        cases.append({"name": "demo", "W": W, "H": H, "fov": s.fov_deg, "person_h": s.person_height_m, "feet": r(feet, 3), "heads": r(heads, 3),
                      "widths": r(widths, 3), "groups": groups.tolist(), "H_out": Hc.flatten().tolist(), "diag": diag})
    return cases


def stitch_cases():
    rng = np.random.default_rng(5)
    out = {"stitch": [], "smooth": [], "hampel": []}
    for k in range(6):
        tracks, raw_tracks = [], []
        n_pl = 6
        tid = 1
        for p in range(n_pl):
            base = rng.uniform([1, 1], [17, 8])
            vel = rng.normal(0, 1.2, 2)
            col = rng.uniform([50, 110, 110], [200, 150, 150])
            t = 0.0
            while t < 20.0:
                dur = rng.uniform(1.5, 5.0)
                gap = rng.uniform(0.2, 3.5)
                ts = np.arange(t, t + dur, 0.066)
                ps = base + np.outer(ts, vel) * 0.3 + rng.normal(0, 0.05, (len(ts), 2))
                tracks.append(summarize(tid, ts, ps, col + rng.normal(0, 3, 3)))
                raw_tracks.append({"id": tid, "ts": r(ts, 4), "ps": r(ps), "color": r(tracks[-1].color, 3)})
                tid += 1
                t += dur + gap
        m = stitch(tracks, unit_m=1.0)
        out["stitch"].append({"unit_m": 1.0, "tracks": raw_tracks, "mapping": {str(a): int(b) for a, b in m.items()}})
    for k in range(4):
        n = 120
        ts = np.sort(rng.uniform(0, 10, n))
        ps = np.c_[np.cumsum(rng.normal(0, 0.1, n)), np.cumsum(rng.normal(0, 0.1, n))]
        ps[rng.choice(n, 6, replace=False)] += rng.normal(0, 3, (6, 2))
        h = hampel(ts, ps)
        sm = smooth_positions(ts, h, 0.3)
        out["hampel"].append({"ts": r(ts, 5), "ps": r(ps, 5), "out": r(h, 5)})
        out["smooth"].append({"ts": r(ts, 5), "ps": r(h, 5), "sigma": 0.3, "out": r(sm, 5)})
    return out


def demo_result(raw: dict):
    s = Settings(crop=[0, 236, 720, 405])
    res = build_result(raw, s, None)
    keep = {"calibration": {"H": res["calibration"]["H"], "diag": res["calibration"]["diag"]}, "stats": res["stats"],
            "tracks": res["tracks"], "warnings": res["warnings"],
            "n_players_per_frame": [len(f["players"]) for f in res["frames"]]}
    return keep


def main():
    raw_path = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    raw = json.loads(raw_path.read_text()) if raw_path and raw_path.exists() else None
    (OUT / "calib_cases.json").write_text(json.dumps(calib_cases(raw)))
    (OUT / "stitch_cases.json").write_text(json.dumps(stitch_cases()))
    if raw is not None:
        (OUT / "demo_raw.json").write_text(json.dumps(raw, separators=(",", ":")))
        (OUT / "demo_result.json").write_text(json.dumps(demo_result(raw)))
    print("fixtures geschreven naar", OUT)


if __name__ == "__main__":
    main()
