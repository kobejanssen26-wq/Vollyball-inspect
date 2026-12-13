"""Bouwt de afspeelbare resultaten uit raw.json + kalibratie + instellingen:
voetpunt -> veldcoördinaten, filtering van niet-spelers, teams, statistieken en waarschuwingen.
Positie is None (niet verzonnen) als er geen kalibratie is of als het voetpunt niet betrouwbaar is."""
from __future__ import annotations

from collections import defaultdict

import numpy as np

from config.settings import Settings
from court_calibration.homography import CourtCalibration, foot_point, inside_court
from team_detection.team_classifier import assign_teams, lab_to_hex


def build_result(raw: dict, s: Settings, cal: CourtCalibration | None) -> dict:
    W, H = raw["video"]["width"], raw["video"]["height"]
    crop = s.crop if s.crop else None
    warnings: list[str] = []
    if cal is None:
        warnings.append("Geen veldkalibratie: er zijn geen veldposities en geen filtering van publiek/bank mogelijk.")
    else:
        warnings += cal.warnings()

    # 1) per detectie: voetpunt, betrouwbaarheid, veldpositie
    per_track_frames: dict[int, int] = defaultdict(int)
    per_track_colors: dict[int, list] = defaultdict(list)
    per_track_inplay: dict[int, int] = defaultdict(int)
    flat: list[tuple[int, dict]] = []
    for fi, fr in enumerate(raw["frames"]):
        for tid, x1, y1, x2, y2, conf, lab in fr["d"]:
            box = np.array([x1, y1, x2, y2])
            edge_clipped = y2 >= H - 2 or x1 <= 1 or x2 >= W - 1
            if crop:
                cx, cy, cw, ch = crop
                edge_clipped = edge_clipped or y2 >= cy + ch - 2 or x1 <= cx + 1 or x2 >= cx + cw - 1
            foot = foot_point(box)
            court = None
            in_play = True
            if cal is not None:
                c = cal.project(foot[None])[0]
                in_play = inside_court(c, s.court_margin_m)
                court = [round(float(c[0]), 2), round(float(c[1]), 2)]
            reliable = cal is not None and not edge_clipped
            p = {"id": tid, "bbox": [x1, y1, x2, y2], "conf": conf, "foot": [round(float(foot[0]), 1), round(float(foot[1]), 1)],
                 "court": court if reliable else None, "reliable": reliable, "in_play": in_play}
            flat.append((fi, p))
            per_track_frames[tid] += 1
            if in_play:
                per_track_inplay[tid] += 1
            if lab is not None:
                per_track_colors[tid].append(lab)

    # 2) welke tracks zijn spelers?
    keep: set[int] = set()
    for tid, n in per_track_frames.items():
        if n < s.min_track_frames:
            continue
        if cal is not None and s.filter_outside_court and per_track_inplay[tid] < 0.5 * n:
            continue
        keep.add(tid)

    # 3) teams (op basis van tracks die we houden)
    colors = {t: np.median(np.array(per_track_colors[t], dtype=np.float32), axis=0) for t in keep if per_track_colors.get(t)}
    teams, team_conf = assign_teams(colors, s.team_shirt_colors or None)

    frames_out = [{"t": fr["t"], "i": fr["i"], "players": []} for fr in raw["frames"]]
    for fi, p in flat:
        if p["id"] in keep:
            p["team"] = teams.get(p["id"], -1)
            frames_out[fi]["players"].append(p)

    tracks_out = []
    for t in sorted(keep):
        tracks_out.append({"id": t, "team": teams.get(t, -1), "team_confidence": round(team_conf.get(t, 0.0), 2),
                           "frames": per_track_frames[t], "shirt_hex": lab_to_hex(colors[t]) if t in colors else None,
                           "first_t": next(f["t"] for f in frames_out if any(q["id"] == t for q in f["players"])),
                           })

    # 4) statistieken + waarschuwingen
    n_fr = max(1, len(frames_out))
    counts = [len(f["players"]) for f in frames_out]
    per_team = {k: sum(1 for t in tracks_out if t["team"] == k) for k in (0, 1)}
    unreliable = sum(1 for f in frames_out for p in f["players"] if not p["reliable"])
    n_pl = sum(counts)
    max_sim = max(counts) if counts else 0
    stats = {
        "tracks_total_raw": len(per_track_frames), "tracks_players": len(tracks_out),
        "tracks_filtered": len(per_track_frames) - len(tracks_out),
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
    team_conf_low = [t["id"] for t in tracks_out if t["team_confidence"] < 0.15]
    if len(team_conf_low) > 0.3 * max(1, len(tracks_out)):
        warnings.append("Teamindeling is onzeker voor veel spelers (shirtkleuren lijken op elkaar). Stel vaste shirtkleuren in.")

    return {"video": raw["video"], "processing": raw["processing"], "calibration": cal.to_dict() if cal else None,
            "tracks": tracks_out, "frames": frames_out, "stats": stats, "warnings": warnings,
            "team_colors": s.team_colors, "team_names": s.team_names, "crop": s.crop or None}
