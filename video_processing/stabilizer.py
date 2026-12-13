"""Camerabeweging volgen (pan/tilt/zoom/handheld) met achtergrondpunten. Per frame een homography G (frame -> referentieframe).
Een camera die vooral draait/zoomt wordt exact door een homography beschreven, onafhankelijk van de diepte van de scène."""
from __future__ import annotations

import cv2
import numpy as np


class CameraStabilizer:
    def __init__(self, crop: list | None = None, width: int = 640):
        self.orb = cv2.ORB_create(1500)
        self.bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        self.crop, self.width = crop or None, width
        self.G = np.eye(3)
        self.prev = None
        self.failed = 0
        self.frames = 0

    def update(self, frame: np.ndarray, boxes: np.ndarray) -> np.ndarray:
        self.frames += 1
        h, w = frame.shape[:2]
        s = self.width / w
        small = cv2.cvtColor(cv2.resize(frame, None, fx=s, fy=s, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        mask = np.full(small.shape, 255, np.uint8)
        if self.crop:
            x, y, cw, ch = [int(v * s) for v in self.crop]
            mask[:] = 0
            mask[max(0, y):y + ch, max(0, x):x + cw] = 255
        for x1, y1, x2, y2 in boxes[:, :4] * s if len(boxes) else []:
            mask[max(0, int(y1) - 4):int(y2) + 4, max(0, int(x1) - 4):int(x2) + 4] = 0   # bewegende mensen negeren
        kp, des = self.orb.detectAndCompute(small, mask)
        cur = (kp, des)
        if self.prev is not None and des is not None and self.prev[1] is not None and len(kp) > 20:
            m = self.bf.match(des, self.prev[1])
            if len(m) >= 20:
                src = np.float32([kp[x.queryIdx].pt for x in m]); dst = np.float32([self.prev[0][x.trainIdx].pt for x in m])
                Hs, inl = cv2.findHomography(src, dst, cv2.RANSAC, 2.0)
                if Hs is not None and inl is not None and inl.sum() >= 15 and np.isfinite(Hs).all():
                    S = np.diag([s, s, 1.0])
                    Hf = np.linalg.inv(S) @ Hs @ S                          # frame -> vorig frame, volledige resolutie
                    corners = np.float32([[0, 0], [w, 0], [w, h], [0, h]]).reshape(-1, 1, 2)
                    shift = np.abs(cv2.perspectiveTransform(corners, Hf).reshape(-1, 2) - corners.reshape(-1, 2)).max()
                    if shift > 0.7 and shift < 0.5 * w:                     # onder 0.7 px: ruis, camera staat stil
                        self.G = self.G @ Hf
                    elif shift >= 0.5 * w:
                        self.failed += 1
                else:
                    self.failed += 1
            else:
                self.failed += 1
        elif self.prev is not None:
            self.failed += 1
        self.prev = cur
        return self.G.copy()


def to_ref(G: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = np.c_[np.asarray(pts, float).reshape(-1, 2), np.ones(len(pts))] @ G.T
    return p[:, :2] / p[:, 2:3]
