"""Beeld -> veldcoördinaten (meter) via homography. Veld: lengte 18 m (x, net op x=9), breedte 9 m (y).
De gebruiker klikt >=4 herkenbare veldpunten aan en koppelt ze aan een bekend punt van het veld."""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

COURT_L, COURT_W = 18.0, 9.0

LANDMARKS: dict[str, tuple[float, float]] = {
    "hoek links-boven (0,0)": (0.0, 0.0),
    "hoek rechts-boven (18,0)": (18.0, 0.0),
    "hoek rechts-onder (18,9)": (18.0, 9.0),
    "hoek links-onder (0,9)": (0.0, 9.0),
    "net, zijlijn boven (9,0)": (9.0, 0.0),
    "net, zijlijn onder (9,9)": (9.0, 9.0),
    "3m-lijn links, zijlijn boven (6,0)": (6.0, 0.0),
    "3m-lijn links, zijlijn onder (6,9)": (6.0, 9.0),
    "3m-lijn rechts, zijlijn boven (12,0)": (12.0, 0.0),
    "3m-lijn rechts, zijlijn onder (12,9)": (12.0, 9.0),
}


class CalibrationError(ValueError):
    pass


@dataclass
class CourtCalibration:
    points_px: list[list[float]]          # [[x,y],...] in originele video-pixels
    landmarks: list[str]                  # sleutel in LANDMARKS per punt
    H: np.ndarray = field(init=False)     # beeld -> veld
    rms_error_m: float = field(init=False)

    def __post_init__(self) -> None:
        if len(self.points_px) != len(self.landmarks):
            raise CalibrationError("Aantal punten en veldpunten komt niet overeen.")
        if len(self.points_px) < 4:
            raise CalibrationError("Minimaal 4 punten nodig.")
        unknown = [l for l in self.landmarks if l not in LANDMARKS]
        if unknown:
            raise CalibrationError(f"Onbekend veldpunt: {unknown[0]}")
        if len(set(self.landmarks)) != len(self.landmarks):
            raise CalibrationError("Elk veldpunt mag maar één keer gebruikt worden.")
        src = np.array(self.points_px, dtype=np.float64)
        dst = np.array([LANDMARKS[l] for l in self.landmarks], dtype=np.float64)
        if _max_collinear(dst):
            raise CalibrationError("De gekozen veldpunten liggen (bijna) op één lijn; kies punten verspreid over het veld.")
        H, _ = cv2.findHomography(src, dst, 0)
        if H is None or not np.isfinite(H).all() or abs(np.linalg.det(H)) < 1e-12:
            raise CalibrationError("Kon geen geldige homography berekenen uit deze punten.")
        self.H = H
        proj = self.project(src)
        self.rms_error_m = float(np.sqrt(np.mean(np.sum((proj - dst) ** 2, axis=1))))

    def project(self, pts_px: np.ndarray) -> np.ndarray:
        pts = np.asarray(pts_px, dtype=np.float64).reshape(-1, 1, 2)
        return cv2.perspectiveTransform(pts, self.H).reshape(-1, 2)

    def warnings(self) -> list[str]:
        w = []
        if len(self.points_px) == 4:
            w.append("Kalibratie met precies 4 punten: er is geen controle op de nauwkeurigheid. Gebruik 5+ punten voor een foutschatting.")
        elif self.rms_error_m > 0.5:
            w.append(f"Kalibratiefout is groot (RMS {self.rms_error_m:.2f} m). Controleer de aangeklikte punten.")
        return w

    def to_dict(self) -> dict:
        return {"points_px": self.points_px, "landmarks": self.landmarks,
                "rms_error_m": round(self.rms_error_m, 4), "H": self.H.tolist(), "warnings": self.warnings()}

    @classmethod
    def from_dict(cls, d: dict) -> "CourtCalibration":
        return cls(points_px=[[float(a), float(b)] for a, b in d["points_px"]], landmarks=list(d["landmarks"]))


def _max_collinear(pts: np.ndarray) -> bool:
    """True als alle punten (bijna) collineair zijn."""
    c = pts - pts.mean(axis=0)
    s = np.linalg.svd(c, compute_uv=False)
    return bool(s[1] < 1e-6 * max(1.0, s[0]) or s[1] < 0.5)


def foot_point(xyxy: np.ndarray) -> np.ndarray:
    """Contactpunt met de vloer: midden van de onderrand van de box (voeten), niet het boxmidden."""
    return np.array([(xyxy[0] + xyxy[2]) / 2.0, xyxy[3]], dtype=np.float64)


def inside_court(xy: np.ndarray, margin: float) -> bool:
    return bool(-margin <= xy[0] <= COURT_L + margin and -margin <= xy[1] <= COURT_W + margin)
