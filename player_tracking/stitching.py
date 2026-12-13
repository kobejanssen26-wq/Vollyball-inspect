"""Tracklet-stitching: koppelt track-fragmenten die waarschijnlijk dezelfde speler zijn.

ByteTrack geeft een nieuw ID wanneer een speler lang genoeg uit beeld/achter iemand verdween. Hier worden fragmenten
A (eindigt) → B (begint later, zonder overlap in tijd) gekoppeld als:
  • B begint in de buurt van waar A volgens zijn snelheid verwacht wordt (positie + beweging),
  • de shirtkleur overeenkomt (Lab-afstand),
  • het tijdsgat kort is.
Twee fragmenten die tegelijk bestaan zijn per definitie verschillende spelers en worden nooit samengevoegd.
Greedy op laagste kost, elk fragment hoogstens één opvolger/voorganger."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass
class TrackSummary:
    id: int
    t0: float
    t1: float
    n: int
    p0: np.ndarray                       # eerste positie (meter, of lichaamslengtes zonder kalibratie)
    p1: np.ndarray                       # laatste positie
    v0: np.ndarray = field(default_factory=lambda: np.zeros(2))   # snelheid aan het begin (eenheden/s)
    v1: np.ndarray = field(default_factory=lambda: np.zeros(2))   # snelheid aan het einde
    color: np.ndarray | None = None      # mediane Lab-kleur van de romp


def _vel(ts: np.ndarray, ps: np.ndarray) -> np.ndarray:
    if len(ts) < 2 or np.ptp(ts) < 1e-6:
        return np.zeros(2)
    A = np.stack([ts - ts.mean(), np.ones(len(ts))], axis=1)
    sol, *_ = np.linalg.lstsq(A, ps, rcond=None)
    return sol[0]


def summarize(tid: int, ts: np.ndarray, ps: np.ndarray, color: np.ndarray | None, k: int = 4) -> TrackSummary:
    """ts: (n,) tijden (oplopend), ps: (n,2) posities."""
    return TrackSummary(tid, float(ts[0]), float(ts[-1]), len(ts), ps[0].copy(), ps[-1].copy(),
                        _vel(ts[:k], ps[:k]), _vel(ts[-k:], ps[-k:]), color)


def color_distance(a: np.ndarray | None, b: np.ndarray | None) -> float | None:
    if a is None or b is None:
        return None
    d = np.asarray(a, float) - np.asarray(b, float)
    return float(np.sqrt((0.4 * d[0]) ** 2 + d[1] ** 2 + d[2] ** 2))   # lichtheid weegt minder (schaduw/belichting)


def stitch(tracks: list[TrackSummary], unit_m: float = 1.0, max_gap_s: float = 3.0, color_max: float = 28.0,
           tol_m: float = 1.2, vmax_ms: float = 4.0, max_cost: float = 2.4) -> dict[int, int]:
    """Return {oud track-id: nieuw track-id}. unit_m = meter per positie-eenheid (1 bij meters, ~1.78 bij lichaamslengtes)."""
    tol = tol_m / unit_m
    vmax = vmax_ms / unit_m
    cands: list[tuple[float, int, int]] = []
    for i, a in enumerate(tracks):
        for j, b in enumerate(tracks):
            if i == j:
                continue
            gap = b.t0 - a.t1
            if gap <= 0 or gap > max_gap_s:                # B moet ná A beginnen (geen overlap)
                continue
            v = a.v1.copy()
            sp = float(np.linalg.norm(v))
            if sp > vmax:
                v *= vmax / sp
            pred = a.p1 + v * gap
            d = float(np.linalg.norm(b.p0 - pred))
            allowed = tol + 0.8 * vmax * gap
            if d > allowed:
                continue
            cd = color_distance(a.color, b.color)
            if cd is not None and cd > color_max:
                continue
            cost = d / allowed + (cd / color_max if cd is not None else 0.4) + 0.05 * gap
            if cost <= max_cost:
                cands.append((cost, i, j))
    cands.sort()
    succ: dict[int, int] = {}
    pred: dict[int, int] = {}
    for cost, i, j in cands:
        if i in succ or j in pred:
            continue
        # voorkom een cykel / samenvoegen van ketens die overlappen
        head = i
        while head in pred:
            head = pred[head]
        tail = j
        while tail in succ:
            tail = succ[tail]
        if tail == i:
            continue
        # keten van i eindigt bij i; keten van j begint bij j: tijd klopt per constructie (a.t1 < b.t0)
        succ[i] = j
        pred[j] = i
    mapping: dict[int, int] = {}
    for k, tr in enumerate(tracks):
        head = k
        while head in pred:
            head = pred[head]
        mapping[tr.id] = tracks[head].id
    return mapping


def smooth_positions(ts: np.ndarray, ps: np.ndarray, sigma_s: float = 0.3) -> np.ndarray:
    """Gladstrijken van een baan (offline, symmetrisch): gaussische lokaal-lineaire regressie op tijd. Geen vertraging, weinig
    bias aan de uiteinden. ts: (n,) oplopend, ps: (n,2). Punten verder dan 3σ tellen niet mee, dus gaten worden niet 'opgevuld'."""
    n = len(ts)
    if n < 3:
        return ps.copy()
    out = np.empty_like(ps)
    for i in range(n):
        dt = ts - ts[i]
        m = np.abs(dt) <= 3 * sigma_s
        w = np.exp(-0.5 * (dt[m] / sigma_s) ** 2)
        if m.sum() < 3 or np.ptp(dt[m]) < 1e-6:
            out[i] = ps[i]
            continue
        A = np.stack([np.ones(m.sum()), dt[m]], axis=1) * w[:, None]
        sol, *_ = np.linalg.lstsq(A, ps[m] * w[:, None], rcond=None)
        out[i] = sol[0]
    return out


def hampel(ts: np.ndarray, ps: np.ndarray, window_s: float = 0.6, k: float = 3.5, floor: float = 0.25) -> np.ndarray:
    """Vervangt uitschieters (box-sprongen) door de lokale mediaan. Per coördinaat: |x - mediaan| > k·1.48·MAD (minstens `floor`)."""
    n = len(ts)
    out = ps.copy()
    if n < 5:
        return out
    for i in range(n):
        m = np.abs(ts - ts[i]) <= window_s
        if m.sum() < 5:
            continue
        for c in range(ps.shape[1]):
            med = np.median(ps[m, c])
            mad = 1.4826 * np.median(np.abs(ps[m, c] - med))
            if abs(ps[i, c] - med) > max(k * mad, floor):
                out[i, c] = med
    return out
