"""Orkestratie: video -> detectie -> tracking -> ruwe sporen (raw.json). Geen teams/veldprojectie hier:
die worden achteraf berekend (animation.builder), zodat kalibratie en teaminstellingen aanpasbaar zijn
zonder de video opnieuw te hoeven analyseren."""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np

from config.settings import Settings
from player_detection.detector import build_detector, resolve_device
from player_tracking.tracker import PlayerTracker
from team_detection.team_classifier import torso_color_lab
from video_processing.reader import iter_frames, probe
from video_processing.stabilizer import CameraStabilizer

ProgressCB = Callable[[dict], None]


def run_analysis(video: Path, out_dir: Path, s: Settings, progress: ProgressCB, stop: threading.Event) -> dict:
    info = probe(video)
    out_dir.mkdir(parents=True, exist_ok=True)
    total = info.frame_count if not s.max_seconds else int(min(info.frame_count, s.max_seconds * info.fps))
    n_sampled = max(1, total // s.frame_stride)
    t0 = time.time()
    progress({"state": "loading_model", "message": f"Model laden ({s.model}) op {resolve_device(s.device)}…"})
    detector = build_detector(s)
    tracker = PlayerTracker(s, info.fps)
    stab = CameraStabilizer(s.crop) if s.stabilize_camera else None

    frames: list[dict] = []
    n_det = 0
    done = 0
    for idx, t, frame in iter_frames(video, s.frame_stride, s.max_seconds):
        if stop.is_set():
            progress({"state": "stopped", "message": "Analyse gestopt door gebruiker.", "processed": done, "total": n_sampled})
            return {"stopped": True}
        dets = detector.detect(frame)
        n_det += len(dets)
        tracks = tracker.update(dets, frame)
        rows = []
        for x1, y1, x2, y2, tid, conf in tracks:
            lab = torso_color_lab(frame, np.array([x1, y1, x2, y2]))
            rows.append([int(tid), round(float(x1), 1), round(float(y1), 1), round(float(x2), 1), round(float(y2), 1),
                         round(float(conf), 3), [round(c, 1) for c in lab] if lab else None])
        fr = {"i": idx, "t": round(t, 4), "d": rows}
        if stab is not None:
            fr["cam"] = [round(float(v), 7) for v in stab.update(frame, dets).ravel()]   # frame -> referentieframe
        frames.append(fr)
        done += 1
        el = time.time() - t0
        progress({"state": "running", "processed": done, "total": n_sampled, "fps": round(done / el, 2) if el else 0,
                  "elapsed_s": round(el, 1), "eta_s": round(el / done * (n_sampled - done), 1),
                  "message": f"Frame {done}/{n_sampled}"})

    elapsed = time.time() - t0
    raw = {"video": info.to_dict(), "stride": s.frame_stride, "frames": frames,
           "processing": {"elapsed_s": round(elapsed, 2), "frames_processed": done,
                          "fps": round(done / elapsed, 2) if elapsed else 0,
                          "raw_detections": n_det, "camera_tracking_failures": stab.failed if stab else None, "device": resolve_device(s.device), "model": s.model}}
    (out_dir / "raw.json").write_text(json.dumps(raw, separators=(",", ":")), encoding="utf-8")
    progress({"state": "done", "message": "Klaar.", "processed": done, "total": n_sampled, "elapsed_s": round(elapsed, 1)})
    return {"stopped": False}
