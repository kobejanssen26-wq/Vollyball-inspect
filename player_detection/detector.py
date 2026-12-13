"""Persoonsdetectie. Vervangbaar: implementeer `detect(frame) -> (N,6)` [x1,y1,x2,y2,conf,cls]
en registreer in DETECTORS."""
from __future__ import annotations

from typing import Callable, Protocol

import numpy as np

from config.settings import Settings


class PersonDetector(Protocol):
    def detect(self, frame: np.ndarray) -> np.ndarray: ...


def resolve_device(pref: str) -> str:
    if pref != "auto":
        return pref
    try:
        import torch
        return "cuda:0" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


class YoloPersonDetector:
    """Ultralytics YOLO, alleen klasse 'person' (0). Werkt op een optionele uitsnede en geeft
    coördinaten terug in het volledige frame."""

    def __init__(self, s: Settings):
        from ultralytics import YOLO
        self.s = s
        self.device = resolve_device(s.device)
        self.model = YOLO(s.model)
        self.crop = tuple(int(v) for v in s.crop) if s.crop else None

    def detect(self, frame: np.ndarray) -> np.ndarray:
        ox = oy = 0
        img = frame
        if self.crop:
            x, y, w, h = self.crop
            x, y = max(0, x), max(0, y)
            img = frame[y:y + h, x:x + w]
            ox, oy = x, y
        res = self.model.predict(img, classes=[0], conf=self.s.conf, iou=self.s.iou,
                                 imgsz=self.s.imgsz, device=self.device, verbose=False)[0]
        b = res.boxes
        if b is None or len(b) == 0:
            return np.zeros((0, 6), dtype=np.float32)
        out = np.concatenate([b.xyxy.cpu().numpy(), b.conf.cpu().numpy()[:, None], b.cls.cpu().numpy()[:, None]], axis=1).astype(np.float32)
        out[:, [0, 2]] += ox
        out[:, [1, 3]] += oy
        keep = (out[:, 3] - out[:, 1]) >= self.s.min_box_height_px
        return out[keep]


DETECTORS: dict[str, Callable[[Settings], PersonDetector]] = {"yolo": YoloPersonDetector}


def build_detector(s: Settings) -> PersonDetector:
    return DETECTORS["yolo"](s)
