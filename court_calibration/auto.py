"""Automatische veldschatting ZONDER aangeklikte punten (pedestrian self-calibration).

Idee: spelers zijn ongeveer even lang (person_height_m). Voor een pinhole-camera op hoogte h, kanteling θ (neerwaarts,
geen roll) en bekend brandpunt f volgt uit de VOET van een persoon (beeldpunt op de vloer) een positie (X, Z) op het
grondvlak. Het HOOFD (hoogte Hp erboven) moet dan op een bepaalde beeldrij terechtkomen. Het verschil met de gemeten
bovenrand van de box is de residu. We zoeken (θ, h) die die residuen robuust (Cauchy) minimaliseren over alle spelers —
dat negeert zittend publiek, scheidsrechters en foute boxen automatisch.

Daarna wordt het grondvlak (meter) georiënteerd op het veld: lengteas = hoofdas van de spelerswolk (≈ 18 m),
midden = mediaan (≈ net), en uitgedrukt in 18×9 m veldcoördinaten (net op x = 9).

Dit is een SCHATTING (typisch ±1–2 m). Er wordt een onzekerheid bepaald via bootstrap over tracks; bij te weinig of te
slechte data volgt AutoCalError met uitleg — er wordt niets verzonnen."""
from __future__ import annotations

import numpy as np

from court_calibration.homography import COURT_L, COURT_W


class AutoCalError(RuntimeError):
    pass


SIGMA_REL = 0.05          # verwachte relatieve fout op de spelerslengte in beeld (lengteverschillen, boxruis)
PRIOR_H, PRIOR_H_SIGMA = 2.5, 0.9          # zwakke prior (log-ruimte) op camerahoogte, alleen bepalend bij degeneratie
PRIOR_T, PRIOR_T_SIGMA = np.radians(10.0), np.radians(12.0)
PRIOR_WEIGHT = 25.0       # = gewicht van ~25 spelerswaarnemingen


def _head_rows(theta: float, hs: np.ndarray, u: np.ndarray, v: np.ndarray, f: float, cx: float, cy: float, hp: float):
    """Voorspelde beeldrij van het hoofd voor elke (h, waarneming). hs: (K,), u/v: voetpixels (N,). Return (K, N)."""
    c, s = np.cos(theta), np.sin(theta)
    x = (u - cx) / f
    y = (v - cy) / f
    den = y * c + s
    bad = den <= 1e-6                       # voetstraal raakt de grond niet (boven de horizon)
    den = np.where(bad, 1e-6, den)
    b = (c - y * s) / den                   # Z/h
    p = c - b * s
    q = s + b * c
    yc = hs[:, None] * p[None, :] - hp * c
    zc = hs[:, None] * q[None, :] - hp * s
    zc = np.where(np.abs(zc) < 1e-6, 1e-6, zc)
    return cy + f * yc / zc, bad


def _cost_grid(thetas: np.ndarray, hs: np.ndarray, u, v, vt, ph, f, cx, cy, hp) -> np.ndarray:
    out = np.empty((len(thetas), len(hs)))
    for i, th in enumerate(thetas):
        vp, bad = _head_rows(th, hs, u, v, f, cx, cy, hp)
        r = (vp - vt[None, :]) / ph[None, :] / SIGMA_REL
        r = np.where(bad[None, :], 20.0, r)  # ongeldige geometrie straffen
        out[i] = np.log1p(r * r).sum(axis=1)
        out[i] += PRIOR_WEIGHT * 0.5 * (((np.log(hs) - np.log(PRIOR_H)) / PRIOR_H_SIGMA) ** 2 + ((th - PRIOR_T) / PRIOR_T_SIGMA) ** 2)
    return out


def fit_pose(feet: np.ndarray, heads: np.ndarray, f: float, cx: float, cy: float, hp: float,
             th_range=(np.radians(-6), np.radians(60)), h_range=(0.7, 30.0)) -> tuple[float, float, float]:
    """Robuuste schatting van (kanteling θ, camerahoogte h). Return (θ, h, kost)."""
    u, v = feet[:, 0], feet[:, 1]
    vt = heads[:, 1]
    ph = np.maximum(v - vt, 1.0)
    thetas = np.linspace(*th_range, 34)
    hs = np.exp(np.linspace(np.log(h_range[0]), np.log(h_range[1]), 44))
    cost = _cost_grid(thetas, hs, u, v, vt, ph, f, cx, cy, hp)
    i, j = np.unravel_index(np.argmin(cost), cost.shape)
    th, h = thetas[i], hs[j]
    dth, dlh = (thetas[1] - thetas[0]), (np.log(hs[1]) - np.log(hs[0]))
    best = cost[i, j]
    for _ in range(6):                      # zoom-verfijning rond het beste punt
        tg = th + np.linspace(-1, 1, 9) * dth
        hg = np.exp(np.log(h) + np.linspace(-1, 1, 9) * dlh)
        c = _cost_grid(tg, hg, u, v, vt, ph, f, cx, cy, hp)
        a, b = np.unravel_index(np.argmin(c), c.shape)
        th, h, best = tg[a], hg[b], c[a, b]
        dth, dlh = dth / 2.5, dlh / 2.5
    return float(th), float(h), float(best)


def ground_homography(f: float, cx: float, cy: float, theta: float, h: float) -> np.ndarray:
    """Pixel (u,v,1) -> (X, Z, w) op het grondvlak (meter), camera op hoogte h, kantelhoek theta (neerwaarts), geen roll."""
    c, s = np.cos(theta), np.sin(theta)
    return np.array([[h / f, 0.0, -h * cx / f],
                     [0.0, -h * s / f, h * (c + s * cy / f)],
                     [0.0, c / f, -c * cy / f + s]])


def _orient(M: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Robuust veldmidden en lengteas uit de spelerswolk M (N,2) in kaartcoördinaten (x rechts, y omlaag, camera in de oorsprong
    onderaan). Return (mu, u, v, selected mask)."""
    mu = np.median(M, axis=0)
    u = np.array([1.0, 0.0])
    sel = np.ones(len(M), bool)
    for _ in range(5):
        d = np.linalg.norm(M - mu, axis=1)
        sel = d < 10.0
        if sel.sum() < 20:
            raise AutoCalError("Te weinig punten om het veld te oriënteren.")
        C = np.cov((M[sel] - M[sel].mean(0)).T)
        w, V = np.linalg.eigh(C)
        u = V[:, 1]                          # hoofdas = lengte van het veld
        mu = np.median(M[sel], axis=0)
    v = np.array([-u[1], u[0]])              # +90°-draaiing: geen spiegeling
    cam = -mu                                # camera t.o.v. veldmidden
    if abs(cam @ v) >= abs(cam @ u):
        if cam @ v < 0:
            u, v = -u, -v                    # camera aan de onderkant (grote y)
    elif cam @ u > 0:
        u, v = -u, -v                        # camera aan de linkerkant
    return mu, u, v, sel


def estimate_auto(feet: np.ndarray, heads: np.ndarray, widths: np.ndarray, W: int, H: int,
                  fov_deg: float, person_h: float, groups: np.ndarray | None = None,
                  seed: int = 0, bootstrap: int = 12) -> tuple[np.ndarray, dict]:
    """feet/heads: (N,2) beeldcoördinaten (referentieframe), widths: (N,) boxbreedte px, groups: (N,) track-id's.
    Return (3x3 homography beeld->veldcoördinaten, diagnostiek)."""
    warnings: list[str] = []
    ph = feet[:, 1] - heads[:, 1]
    ok = (ph > 25) & (ph / np.maximum(widths, 1) > 1.6)
    feet, heads, widths, ph = feet[ok], heads[ok], widths[ok], ph[ok]
    groups = groups[ok] if groups is not None else np.arange(len(feet))
    if len(feet) < 40:
        raise AutoCalError(f"Te weinig bruikbare spelers ({len(feet)}) voor automatische kalibratie. Gebruik een video waarop spelers duidelijk en geheel zichtbaar zijn.")
    depth_spread = float(np.ptp(feet[:, 1]))
    if depth_spread < 0.02 * H:
        raise AutoCalError("De spelers staan allemaal op ongeveer dezelfde diepte in beeld; de camerahoek is daardoor niet te schatten.")
    narrow = depth_spread < 0.06 * H      # weinig diepte-informatie: hoogte en kanteling zijn dan grotendeels aangenomen
    f = max(W, H) / 2.0 / np.tan(np.radians(fov_deg) / 2.0)
    cx, cy = W / 2.0, H / 2.0
    theta, h_cam, cost = fit_pose(feet, heads, f, cx, cy, person_h)
    if not (-0.2 < theta < 1.1):
        raise AutoCalError(f"Onwaarschijnlijke camerakanteling ({np.degrees(theta):.0f}°); schatting onbetrouwbaar.")
    if not (0.6 < h_cam < 28):
        raise AutoCalError(f"Onwaarschijnlijke camerahoogte ({h_cam:.1f} m); schatting onbetrouwbaar.")

    # onzekerheid: cluster-bootstrap over tracks
    rng = np.random.default_rng(seed)
    ug = np.unique(groups)
    th_b, h_b = [], []
    if len(ug) >= 4 and bootstrap:
        sub = np.arange(len(feet))
        if len(sub) > 1500:
            sub = rng.choice(len(feet), 1500, replace=False)
        for _ in range(bootstrap):
            pick = rng.choice(ug, len(ug), replace=True)
            idx = np.concatenate([np.where(groups == g)[0] for g in pick])
            if len(idx) > 1500:
                idx = rng.choice(idx, 1500, replace=False)
            tb, hb, _ = fit_pose(feet[idx], heads[idx], f, cx, cy, person_h,
                                 th_range=(max(np.radians(-6), theta - np.radians(12)), min(np.radians(60), theta + np.radians(12))),
                                 h_range=(max(0.7, h_cam / 2.2), min(30.0, h_cam * 2.2)))
            th_b.append(tb)
            h_b.append(hb)
    tilt_std = float(np.degrees(np.std(th_b))) if th_b else None
    h_rel_std = float(np.std(np.log(h_b))) if h_b else None
    confidence = "onbekend"
    if tilt_std is not None:
        confidence = "hoog" if tilt_std < 2.0 and h_rel_std < 0.12 else "middel" if tilt_std < 5.0 and h_rel_std < 0.30 else "laag"
        if confidence == "laag":
            warnings.append(f"Onzekere camerahoek (spreiding kanteling ±{tilt_std:.0f}°, hoogte ±{100 * h_rel_std:.0f}%): de afstanden in het bovenaanzicht kunnen sterk afwijken.")

    if narrow:
        confidence = "laag"
        warnings.append("De spelers staan op bijna dezelfde diepte in beeld: de camerahoek is nauwelijks uit het beeld af te leiden. Camerahoogte en kanteling zijn grotendeels aangenomen, dus afstanden in de diepte kunnen sterk afwijken.")

    Hg = ground_homography(f, cx, cy, theta, h_cam)
    P = np.c_[feet, np.ones(len(feet))] @ Hg.T
    X, Z = P[:, 0] / P[:, 2], P[:, 1] / P[:, 2]
    M = np.stack([X, -Z], axis=1)            # kaart: x rechts, y omlaag, camera onderaan in de oorsprong
    mu, u, v, sel = _orient(M)
    a_ = (M[sel] - mu) @ u
    b_ = (M[sel] - mu) @ v
    length = float(np.percentile(a_, 95) - np.percentile(a_, 5))
    width = float(np.percentile(b_, 95) - np.percentile(b_, 5))
    if length < 6 or length > 24:
        warnings.append(f"Spreiding van de spelers ({length:.0f} m lang) past niet goed bij een veld van 18 m: de oriëntatie/schaal kan afwijken.")
    if width < 2.5 or width > 14:
        warnings.append(f"Spreiding van de spelers ({width:.0f} m breed) past niet goed bij een veld van 9 m.")
    A = np.array([[u[0], u[1], COURT_L / 2 - mu @ u],
                  [v[0], v[1], COURT_W / 2 - mu @ v],
                  [0, 0, 1.0]])
    Dflip = np.diag([1.0, -1.0, 1.0])
    Hc = A @ Dflip @ Hg
    diag = {"camera_height_m": round(float(h_cam), 2), "tilt_deg": round(float(np.degrees(theta)), 1),
            "horizon_y_px": round(float(cy - f * np.tan(theta)), 1), "samples": int(len(feet)),
            "tilt_std_deg": None if tilt_std is None else round(tilt_std, 1),
            "height_rel_std": None if h_rel_std is None else round(h_rel_std, 2), "confidence": confidence,
            "assumed_fov_deg": fov_deg, "assumed_person_height_m": person_h,
            "spread_length_m": round(length, 1), "spread_width_m": round(width, 1), "warnings": warnings}
    return Hc, diag
