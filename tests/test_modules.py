import numpy as np
import pytest

from config.settings import Settings
from court_calibration.homography import CalibrationError, CourtCalibration, foot_point, inside_court
from player_tracking.tracker import PlayerTracker
from team_detection.team_classifier import assign_teams, hex_to_lab, torso_color_lab
from animation.builder import build_result

CORNERS = ["hoek links-boven (0,0)", "hoek rechts-boven (18,0)", "hoek rechts-onder (18,9)", "hoek links-onder (0,9)"]


def synthetic_H():
    """Een bekend perspectief: veld -> beeld, om terug te rekenen."""
    import cv2
    court = np.float32([[0, 0], [18, 0], [18, 9], [0, 9]])
    img = np.float32([[300, 300], [1500, 330], [1850, 900], [100, 870]])
    return img, cv2.getPerspectiveTransform(court, img)


def test_calibration_roundtrip():
    img, M = synthetic_H()
    cal = CourtCalibration(img.tolist(), CORNERS)
    assert cal.rms_error_m < 1e-6
    import cv2
    # Willekeurig veldpunt -> beeld -> terug
    pt = np.float32([[[4.2, 6.1]]])
    px = cv2.perspectiveTransform(pt, M)[0]
    back = cal.project(px)[0]
    assert np.allclose(back, [4.2, 6.1], atol=1e-3)


def test_calibration_errors():
    img, _ = synthetic_H()
    with pytest.raises(CalibrationError):
        CourtCalibration(img[:3].tolist(), CORNERS[:3])
    with pytest.raises(CalibrationError):
        CourtCalibration(img.tolist(), [CORNERS[0]] * 4)
    with pytest.raises(CalibrationError):  # collineair
        CourtCalibration([[0, 0], [1, 1], [2, 2], [3, 3]], CORNERS)


def test_foot_point_and_inside():
    assert foot_point(np.array([10, 20, 30, 100])).tolist() == [20.0, 100.0]
    assert inside_court(np.array([-1.0, 4.0]), 1.5) and not inside_court(np.array([-3.0, 4.0]), 1.5)


def test_team_clustering_two_colors():
    rng = np.random.default_rng(0)
    blue, white = hex_to_lab("#1030a0"), hex_to_lab("#f0f0f0")
    cols = {i: blue + rng.normal(0, 3, 3) for i in range(6)} | {i + 10: white + rng.normal(0, 3, 3) for i in range(6)}
    teams, conf = assign_teams({k: v.astype(np.float32) for k, v in cols.items()})
    assert len({teams[i] for i in range(6)}) == 1 and len({teams[i + 10] for i in range(6)}) == 1
    assert teams[0] != teams[10] and min(conf.values()) > 0.5
    teams2, _ = assign_teams({k: v.astype(np.float32) for k, v in cols.items()}, ["#f0f0f0", "#1030a0"])
    assert teams2[10] == 0 and teams2[0] == 1  # vaste shirtkleuren winnen van k-means


def test_torso_color():
    frame = np.zeros((200, 100, 3), np.uint8); frame[:] = (0, 0, 200)  # BGR rood
    lab = torso_color_lab(frame, np.array([10, 10, 90, 190]))
    assert lab is not None and lab[1] > 150  # sterk rood in a-kanaal
    assert torso_color_lab(frame, np.array([10, 10, 12, 14])) is None


def test_tracker_keeps_ids_through_motion_and_short_gap():
    s = Settings(); s.frame_stride = 1
    tr = PlayerTracker(s, 30.0)
    ids = []
    for f in range(40):
        dets = []
        for k, (x0, vx) in enumerate([(100, 3), (400, -2)]):
            if k == 1 and 15 <= f < 20:  # 5 frames occlusie
                continue
            x = x0 + vx * f
            dets.append([x, 200, x + 50, 350, 0.9, 0])
        out = tr.update(np.array(dets, np.float32))
        ids.append({int(round(r[0] / 50)): int(r[4]) for r in out})
    first = ids[5]; last = ids[39]
    assert len(set(first.values())) == 2
    assert set(last.values()) == set(first.values())  # dezelfde ID's na de occlusie


def test_builder_no_calibration_gives_no_positions():
    raw = {"video": {"width": 1000, "height": 800, "fps": 30, "frame_count": 10, "duration_s": 1},
           "processing": {}, "frames": [{"i": i, "t": i / 10, "d": [[1, 100, 100, 160, 300, .9, [50, 128, 128]]]} for i in range(10)]}
    res = build_result(raw, Settings(), None)
    assert res["frames"][0]["players"][0]["court"] is None
    assert any("kalibratie" in w.lower() for w in res["warnings"])


def test_builder_filters_spectators_and_clipped_feet():
    img, M = synthetic_H()
    cal = CourtCalibration(img.tolist(), CORNERS)
    import cv2
    def box(cx, cy, h=200):  # veldpunt -> voetpunt in beeld
        fx, fy = cv2.perspectiveTransform(np.float32([[[cx, cy]]]), M)[0, 0]
        return [fx - 30, fy - h, fx + 30, fy]
    frames = []
    for i in range(12):
        d = [[1, *box(4, 4), .9, [40, 128, 128]], [2, *box(14, 5), .9, [200, 128, 128]], [3, *box(9, 20), .9, [200, 128, 128]]]  # 3: 11 m buiten het veld
        frames.append({"i": i, "t": i / 10, "d": d})
    raw = {"video": {"width": 2000, "height": 1000, "fps": 30, "frame_count": 12, "duration_s": 1.2}, "processing": {}, "frames": frames}
    res = build_result(raw, Settings(), cal)
    ids = {t["id"] for t in res["tracks"]}
    assert ids == {1, 2}
    p1 = res["frames"][0]["players"][0]
    assert np.allclose(p1["court"], [4, 4], atol=0.05) and p1["reliable"]
    assert {t["team"] for t in res["tracks"]} == {0, 1}
