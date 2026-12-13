"""Video lezen met frame sampling. Geeft frames terug in originele pixelcoördinaten."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import cv2
import numpy as np


class VideoError(RuntimeError):
    pass


@dataclass
class VideoInfo:
    width: int
    height: int
    fps: float
    frame_count: int
    duration_s: float

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def probe(path: Path) -> VideoInfo:
    cap = cv2.VideoCapture(str(path))
    try:
        if not cap.isOpened():
            raise VideoError(f"Kan video niet openen: {path.name}. Is het een geldig MP4-bestand (H.264)?")
        fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if w <= 0 or h <= 0 or fps <= 0:
            raise VideoError("Video heeft geen geldige afmetingen of framerate.")
        return VideoInfo(w, h, fps, n, n / fps if fps else 0.0)
    finally:
        cap.release()


def iter_frames(path: Path, stride: int = 1, max_seconds: float = 0.0) -> Iterator[tuple[int, float, np.ndarray]]:
    """Yield (frame_index, tijd_in_seconden, bgr_frame) voor elke `stride`-de frame.
    Tussenliggende frames worden met grab() overgeslagen (goedkoop, geen decode naar BGR)."""
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise VideoError(f"Kan video niet openen: {path.name}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    i = 0
    try:
        while True:
            if max_seconds and i / fps > max_seconds:
                return
            if i % stride == 0:
                ok, frame = cap.read()
                if not ok:
                    return
                yield i, i / fps, frame
            else:
                if not cap.grab():
                    return
            i += 1
    finally:
        cap.release()


def read_frame_at(path: Path, t: float) -> np.ndarray:
    cap = cv2.VideoCapture(str(path))
    try:
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
        ok, frame = cap.read()
        if not ok:
            raise VideoError(f"Kan frame op t={t:.2f}s niet lezen.")
        return frame
    finally:
        cap.release()
