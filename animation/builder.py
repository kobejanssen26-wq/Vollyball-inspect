"""Bouwt de afspeelbare resultaten uit raw.json + kalibratie + instellingen:
camera-stabilisatie → voetpunt → veldcoördinaten, ID-herkoppeling, filtering van niet-spelers, teams, statistieken en waarschuwingen.
Positie is None (niet verzonnen) als er geen kalibratie is of als het voetpunt niet betrouwbaar is.

Dezelfde stappen en drempels staan in app/js/engine/builder.js (browser-engine); houd ze gelijk."""
from __future__ import annotations

from collections import defaultdict
from typing import NamedTuple

import numpy as np

from config.settings import Settings
from court_calibration.auto import AutoCalError, estimate_auto
from court_calibration.homography import CourtCalibration, foot_point, inside_court
from player_tracking.stitching import hampel, smooth_positions, stitch, summarize
from team_detection.team_classifier import assign_teams, lab_to_hex
from video_processing.stabilizer import to_ref

SMOOTH_SIGMA_S = 0.3          # tijdsgladstrijking van de banen (seconden)
AUTO_EXTRA_MARGIN_M = 1.5     # extra marge buiten het veld bij een geschat (niet door lijnen verankerd) veld


class Det(NamedTuple):
    fi: int
    tid: int
    box: np.ndarray
    foot_r: np.ndarray
    head_r: np.ndarray
    width: float
    conf: float
    lab: list | None


def _clipped(box, W: int, H: int, crop) -> bool:
    x1, y1, x2, y2 = box
    c = y2 >= H - 2 or x1 <= 1 or x2 >= W - 1
    if crop:
        cx0, cy0, cw, ch = crop
        c = c or y2 >= cy0 + ch - 2 or x1 <= cx0 + 1 or x2 >= cx0 + cw - 1
    return bool(c)


def _resolve_calibration(dets: list[Det], track_len: dict, cal: CourtCalibration | None, cal_t, cams, frames_raw, has_cam,
                         s: Settings, W: int, H: int, crop, warnings: list[str]) -> CourtCalibration | None:
    if cal is not None:
        if cal.source == "manual" and has_cam and cal_t is not None and cal.points_px:
            j = int(np.argmin([abs(fr["t"] - cal_t) for fr in frames_raw]))
            cal = cal.with_points(to_ref(cams[j], np.array(cal.points_px)).tolist())
        return cal
    if not s.auto_calibrate:
        return None
    sel = [d for d in dets if track_len[d.tid] >= max(3, s.min_track_frames // 2) and d.conf >= 0.4 and not _clipped(d.box, W, H, crop)]
    if not sel:
        warnings.append("Automatische veldschatting mislukt: geen bruikbare spelerdetecties.")
        return None
    step = max(1, len(sel) // 4000)
    sel = sel[::step]
    try:
        Hc, diag = estimate_auto(np.array([d.foot_r for d in sel]), np.array([d.head_r for d in sel]), np.array([d.width for d in sel]),
                                 W, H, s.fov_deg, s.person_height_m, groups=np.array([d.tid for d in sel]))
        return CourtCalibration(H=Hc, source="auto", diag=diag)
    except AutoCalError as e:
        warnings.append(f"Automatische veldschatting mislukt: {e}")
        return None


# Afstand en snelheid zijn lastig uit posities die per beeld een halve meter kunnen schommelen (vooral bij verre spelers): opgeteld per beeld
# geeft dat honderden meters nepafstand. Daarom: extra gladstrijken, daarna stappen van ~0,5 s meten. Een sprong van >9 m/s tussen twee beelden
# (ID-wissel) knipt de baan in stukken.
STATS_SIGMA_S, STATS_STEP_S, STATS_GAP_S, STATS_MAX_SPEED, STATS_JUMP_SPEED = 0.5, 0.5, 1.2, 8.5, 9.0


def _track_distance(ts: np.ndarray, ps: np.ndarray) -> tuple[float, float]:
    """Afgelegde afstand (m) en snelheid die 95% van de tijd niet overschreden wordt (m/s); indicatief. ps: (N,2) al gladgestreken posities."""
    if len(ts) < 3:
        return 0.0, 0.0
    dist = 0.0
    sps: list[float] = []

    def segment(a: int, b: int) -> None:
        nonlocal dist
        if b - a < 3:
            return
        t = ts[a:b]
        sm = smooth_positions(t, ps[a:b], STATS_SIGMA_S)
        k = 0
        for j in range(1, len(t)):
            dt = t[j] - t[k]
            if dt < STATS_STEP_S - 1e-6:
                continue
            if dt <= STATS_GAP_S:
                step = float(np.hypot(sm[j][0] - sm[k][0], sm[j][1] - sm[k][1]))
                sp = step / dt
                if sp < STATS_MAX_SPEED:
                    dist += step
                    sps.append(sp)
            k = j
        tail = t[-1] - t[k]                                          # restant aan het einde van het stuk meetellen
        if k < len(t) - 1 and tail >= STATS_STEP_S / 2:
            step = float(np.hypot(sm[-1][0] - sm[k][0], sm[-1][1] - sm[k][1]))
            sp = step / tail
            if sp < STATS_MAX_SPEED:
                dist += step
                sps.append(sp)

    start = 0
    for i in range(1, len(ts)):
        dt = max(ts[i] - ts[i - 1], 1e-3)
        if float(np.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1])) / dt >= STATS_JUMP_SPEED:
            segment(start, i)
            start = i
    segment(start, len(ts))
    return dist, float(np.percentile(sps, 95)) if sps else 0.0


def build_result(raw: dict, s: Settings, cal: CourtCalibration | None, cal_t: float | None = None) -> dict:
    W, H = raw["video"]["width"], raw["video"]["height"]
    crop = s.crop if s.crop else None
    warnings: list[str] = []
    frames_raw = raw["frames"]
    cams = [np.array(fr["cam"]).reshape(3, 3) if "cam" in fr else np.eye(3) for fr in frames_raw]
    has_cam = any("cam" in fr for fr in frames_raw)
    nfail = raw.get("processing", {}).get("camera_tracking_failures")
    if nfail and nfail > 0.1 * max(1, len(frames_raw)):
        warnings.append(f"Camerabeweging kon in {nfail} frames niet gevolgd worden (weinig achtergrondstructuur?). Het bovenaanzicht kan daar afwijken.")

    # 1) voet- en hoofdpunt per detectie in het (stabiele) referentiebeeld
    dets: list[Det] = []
    for fi, fr in enumerate(frames_raw):
        for tid, x1, y1, x2, y2, conf, lab in fr["d"]:
            box = np.array([x1, y1, x2, y2])
            dets.append(Det(fi, tid, box, to_ref(cams[fi], foot_point(box)[None])[0],
                            to_ref(cams[fi], np.array([[(x1 + x2) / 2, y1]]))[0], x2 - x1, conf, lab))
    track_len: dict[int, int] = defaultdict(int)
    for d in dets:
        track_len[d.tid] += 1

    # 2) kalibratie: handmatig (voorrang) of automatisch geschat
    cal = _resolve_calibration(dets, track_len, cal, cal_t, cams, frames_raw, has_cam, s, W, H, crop, warnings)
    if cal is None:
        warnings.append("Geen veldkalibratie: er zijn geen veldposities en geen filtering van publiek/bank mogelijk.")
    else:
        warnings += cal.warnings()
    margin = s.court_margin_m + (AUTO_EXTRA_MARGIN_M if cal is not None and cal.source == "auto" else 0.0)

    # 3) per detectie: veldpositie, betrouwbaarheid
    recs: list[dict] = []
    for d in dets:
        court = in_play = None
        pos = d.foot_r / max(1.0, d.box[3] - d.box[1])            # zonder kalibratie: in lichaamslengtes
        if cal is not None:
            c = cal.project(d.foot_r[None])[0]
            in_play = inside_court(c, margin)
            court = [round(float(c[0]), 2), round(float(c[1]), 2)]
            pos = c
        reliable = cal is not None and not _clipped(d.box, W, H, crop)
        foot = foot_point(d.box)
        recs.append({"fi": d.fi, "id": d.tid, "bbox": [float(v) for v in d.box], "conf": d.conf,
                     "foot": [round(float(foot[0]), 1), round(float(foot[1]), 1)], "court": court if reliable else None,
                     "reliable": reliable, "in_play": True if in_play is None else in_play, "_pos": pos, "_lab": d.lab})

    # 4) ID-herkoppeling (alleen kandidaten die op het veld horen)
    n_tracks_raw = len({r["id"] for r in recs})
    frames_by_track: dict[int, list[dict]] = defaultdict(list)
    for r in recs:
        frames_by_track[r["id"]].append(r)
    cand = [t for t, rs in frames_by_track.items()
            if cal is None or not s.filter_outside_court or sum(r["in_play"] for r in rs) >= 0.5 * len(rs)]
    summaries = []
    for t in cand:
        rs = frames_by_track[t]
        labs = [r["_lab"] for r in rs if r["_lab"] is not None]
        summaries.append(summarize(t, np.array([frames_raw[r["fi"]]["t"] for r in rs]), np.array([r["_pos"] for r in rs]),
                                   np.median(np.array(labs, np.float32), axis=0) if labs else None))
    mapping = stitch(summaries, unit_m=1.0 if cal is not None else 1.78) if len(summaries) > 1 else {}
    n_merged = len(summaries) - len(set(mapping.values())) if mapping else 0
    for r in recs:
        r["id"] = mapping.get(r["id"], r["id"])
    frames_by_track = defaultdict(list)
    for r in recs:
        frames_by_track[r["id"]].append(r)

    # 5) welke tracks zijn spelers?
    keep: set[int] = set()
    for t, rs in frames_by_track.items():
        if len(rs) < s.min_track_frames:
            continue
        if cal is not None and s.filter_outside_court and sum(r["in_play"] for r in rs) < 0.5 * len(rs):
            continue
        keep.add(t)

    # 6) teams
    colors = {}
    for t in keep:
        labs = [r["_lab"] for r in frames_by_track[t] if r["_lab"] is not None]
        if labs:
            colors[t] = np.median(np.array(labs, dtype=np.float32), axis=0)
    teams, team_conf = assign_teams(colors, s.team_shirt_colors or None)

    frames_out = [{"t": fr["t"], "i": fr["i"], "players": [], **({"cam": fr["cam"]} if "cam" in fr else {})} for fr in frames_raw]
    for r in recs:
        if r["id"] in keep:
            fi = r.pop("fi")
            r.pop("_pos"); r.pop("_lab")
            r["team"] = teams.get(r["id"], -1)
            frames_out[fi]["players"].append(r)

    # 7) gladstrijken van de banen (voetjitter) + per speler: afstand/snelheid (indicatief)
    where: dict[int, list[tuple[int, dict]]] = defaultdict(list)
    for fi, fr in enumerate(frames_out):
        for p in fr["players"]:
            where[p["id"]].append((fi, p))
    tracks_out = []
    for t in sorted(keep):
        items = [(fi, p) for fi, p in where[t] if p["court"] is not None]
        dist = vmax = 0.0
        if len(items) >= 3:
            ts = np.array([frames_out[fi]["t"] for fi, _ in items])
            sm = smooth_positions(ts, hampel(ts, np.array([p["court"] for _, p in items])), SMOOTH_SIGMA_S)
            for (_, p), c in zip(items, sm):
                p["court"] = [round(float(c[0]), 2), round(float(c[1]), 2)]
            dist, vmax = _track_distance(ts, sm)
        tracks_out.append({"id": t, "team": teams.get(t, -1), "team_confidence": round(team_conf.get(t, 0.0), 2),
                           "frames": len(frames_by_track[t]), "shirt_hex": lab_to_hex(colors[t]) if t in colors else None,
                           "first_t": frames_out[where[t][0][0]]["t"], "distance_m": round(dist, 1), "max_speed_ms": round(vmax, 1)})

    # 8) statistieken + waarschuwingen
    n_fr = max(1, len(frames_out))
    counts = [len(f["players"]) for f in frames_out]
    per_team = {k: sum(1 for t in tracks_out if t["team"] == k) for k in (0, 1)}
    n_pl = sum(counts)
    unreliable = sum(1 for f in frames_out for p in f["players"] if not p["reliable"])
    max_sim = max(counts) if counts else 0
    stats = {
        "tracks_total_raw": n_tracks_raw, "tracks_merged": n_merged, "tracks_players": len(tracks_out),
        "tracks_filtered": n_tracks_raw - n_merged - len(tracks_out),
        "players_team": {"0": per_team[0], "1": per_team[1]},
        "avg_players_per_frame": round(n_pl / n_fr, 2), "max_players_in_frame": max_sim,
        "id_fragmentation": round(len(tracks_out) / max_sim, 2) if max_sim else None,
        "unreliable_position_pct": round(100 * unreliable / max(1, n_pl), 1),
        "avg_confidence": round(float(np.mean([p["conf"] for f in frames_out for p in f["players"]])) if n_pl else 0.0, 3),
        "ball_detection": None, "actions": None,
    }
    if max_sim and len(tracks_out) > 1.8 * max_sim:
        warnings.append(f"{len(tracks_out)} track-ID's voor maximaal {max_sim} gelijktijdige spelers: de tracking is waarschijnlijk gefragmenteerd (ID-wisselingen).")
    if s.max_players_per_team and max(per_team.values()) > 2 * s.max_players_per_team:
        warnings.append("Veel meer spelers per team dan verwacht: waarschijnlijk publiek/reserves of fragmentatie.")
    if n_pl and unreliable / n_pl > 0.3:
        warnings.append(f"{stats['unreliable_position_pct']}% van de posities is onbetrouwbaar (voeten buiten beeld of geen kalibratie) en wordt niet getoond.")
    if not tracks_out:
        warnings.append("Geen spelers gevonden. Controleer uitsnede, kalibratie en confidence-instellingen.")
    if len([t for t in tracks_out if t["team_confidence"] < 0.15]) > 0.3 * max(1, len(tracks_out)):
        warnings.append("Teamindeling is onzeker voor veel spelers (shirtkleuren lijken op elkaar). Stel vaste shirtkleuren in.")

    return {"video": raw["video"], "processing": raw["processing"], "calibration": cal.to_dict() if cal else None,
            "tracks": tracks_out, "frames": frames_out, "stats": stats, "warnings": warnings,
            "team_colors": s.team_colors, "team_names": s.team_names, "crop": s.crop or None}
