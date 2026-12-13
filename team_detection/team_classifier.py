"""Teamindeling op shirtkleur. Per detectie meten we de kleur van de romp (Lab); per track nemen we de
mediaan; daarna k-means (2 groepen) of nearest-to-reference als vaste shirtkleuren zijn ingesteld."""
from __future__ import annotations

import cv2
import numpy as np


def torso_color_lab(frame: np.ndarray, xyxy: np.ndarray) -> list[float] | None:
    """Mediaan Lab-kleur van het rompgebied (15-55% van de boxhoogte, middelste 50% van de breedte)."""
    x1, y1, x2, y2 = [float(v) for v in xyxy]
    w, h = x2 - x1, y2 - y1
    if w < 6 or h < 12:
        return None
    H, W = frame.shape[:2]
    cx1, cx2 = int(max(0, x1 + w * 0.25)), int(min(W, x2 - w * 0.25))
    cy1, cy2 = int(max(0, y1 + h * 0.15)), int(min(H, y1 + h * 0.55))
    if cx2 - cx1 < 2 or cy2 - cy1 < 2:
        return None
    patch = frame[cy1:cy2, cx1:cx2]
    lab = cv2.cvtColor(patch, cv2.COLOR_BGR2LAB).reshape(-1, 3)
    return [float(v) for v in np.median(lab, axis=0)]


def hex_to_lab(hexcol: str) -> np.ndarray:
    h = hexcol.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return cv2.cvtColor(np.uint8([[[b, g, r]]]), cv2.COLOR_BGR2LAB)[0, 0].astype(np.float32)


def lab_to_hex(lab: np.ndarray) -> str:
    b, g, r = cv2.cvtColor(np.uint8([[np.clip(lab, 0, 255)]]), cv2.COLOR_LAB2BGR)[0, 0]
    return f"#{int(r):02x}{int(g):02x}{int(b):02x}"


def assign_teams(track_colors: dict[int, np.ndarray], reference_hex: list[str] | None = None) -> tuple[dict[int, int], dict[int, float]]:
    """Return ({track_id: team_index}, {track_id: confidence 0..1}). Tracks zonder kleur ontbreken."""
    if not track_colors:
        return {}, {}
    ids = list(track_colors)
    X = np.array([track_colors[i] for i in ids], dtype=np.float32)
    if reference_hex and len(reference_hex) >= 2:
        refs = np.array([hex_to_lab(c) for c in reference_hex[:2]])
        centers = refs
    elif len(ids) >= 2:
        crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 50, 0.1)
        _, _, centers = cv2.kmeans(X, 2, None, crit, 10, cv2.KMEANS_PP_CENTERS)
        # Stabiele volgorde: team 0 = donkerste groep (L-kanaal), zodat 'Team A' niet willekeurig wisselt.
        centers = centers[np.argsort(centers[:, 0])]
    else:
        return {ids[0]: 0}, {ids[0]: 0.0}
    d = np.linalg.norm(X[:, None, :] - centers[None, :, :], axis=2)
    team = d.argmin(axis=1)
    sep = float(np.linalg.norm(centers[0] - centers[1])) or 1.0
    conf = np.clip(np.abs(d[:, 0] - d[:, 1]) / sep, 0, 1)
    return {i: int(t) for i, t in zip(ids, team)}, {i: float(c) for i, c in zip(ids, conf)}
