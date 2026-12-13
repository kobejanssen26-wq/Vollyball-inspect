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


def _synthetic_scene(theta_deg=14.0, cam_h=4.5, W=1920, Hh=1080, cam_xz=(9.0, -7.0), yaw_deg=0.0, noise=1.0, seed=1,
                     height_sd=0.07, n_players=12, per=12):
    """Echte pinhole-camera (brandpunt voor 70° gezichtsveld) die naar een veld kijkt; 12 spelers met realistische lengteverschillen.
    Geeft feet/heads (px), echte veldpositie (m) per waarneming, W, H."""
    rng = np.random.default_rng(seed)
    f = max(W, Hh) / 2 / np.tan(np.radians(35))
    th, yw = np.radians(theta_deg), np.radians(yaw_deg)

    def to_px(P):  # P: wereld (x, y_up, z) -> pixel; camera op (cam_x, cam_h, cam_z), yaw om de verticaal, kanteling th neerwaarts
        d = P - np.array([cam_xz[0], cam_h, cam_xz[1]])
        xr = np.cos(yw) * d[0] - np.sin(yw) * d[2]
        zr = np.sin(yw) * d[0] + np.cos(yw) * d[2]
        yr = -d[1]
        yc = yr * np.cos(th) - zr * np.sin(th)
        zc = yr * np.sin(th) + zr * np.cos(th)
        return np.array([f * xr / zc + W / 2, f * yc / zc + Hh / 2])

    pos = [[(4.5 if i < n_players // 2 else 13.5) + rng.uniform(-3.8, 3.8), rng.uniform(0.7, 8.3)] for i in range(n_players)]
    feet, heads, truth = [], [], []
    for (x, z) in pos:
        hh = float(np.clip(rng.normal(1.78, height_sd), 1.55, 2.05))
        for _ in range(per):
            dx, dz = rng.normal(0, 0.3, 2)
            feet.append(to_px(np.array([x + dx, 0, z + dz])) + rng.normal(0, noise, 2))
            heads.append(to_px(np.array([x + dx, hh, z + dz])) + rng.normal(0, noise, 2))
            truth.append([x + dx, z + dz])
    return np.array(feet), np.array(heads), np.array(truth), W, Hh


def _pair_err(est, truth, per=12):
    def pd(a): return np.linalg.norm(a[:, None] - a[None], axis=2)
    e = np.abs(pd(est[::per]) - pd(truth[::per]))
    return float(np.median(e[e > 0]))


@pytest.mark.parametrize("theta,cam_h,cam_xz,yaw", [(14, 4.5, (9, -7), 0), (20, 6.0, (9, -9), 0), (10, 3.0, (4, -6), 8), (6, 2.0, (9, -5), 0)])
def test_auto_calibration_recovers_court_geometry(theta, cam_h, cam_xz, yaw):
    """Over 5 willekeurige scènes: tilt ±3°, hoogte ±20%, en de onderlinge afstanden tussen spelers kloppen binnen ~0,6 m (mediaan)."""
    from court_calibration.auto import estimate_auto
    errs, dts, dhs = [], [], []
    for seed in range(5):
        feet, heads, truth, W, Hh = _synthetic_scene(theta, cam_h, cam_xz=cam_xz, yaw_deg=yaw, seed=seed)
        Hc, diag = estimate_auto(feet, heads, np.full(len(feet), 55.0), W, Hh, 70.0, 1.78, groups=np.repeat(np.arange(12), 12), bootstrap=4)
        est = CourtCalibration(H=Hc, source="auto").project(feet)
        errs.append(_pair_err(est, truth)); dts.append(diag["tilt_deg"] - theta); dhs.append(diag["camera_height_m"] / cam_h)
    assert np.median(errs) < 0.6, errs
    assert abs(np.mean(dts)) < 3.0, dts
    assert 0.8 < np.mean(dhs) < 1.2, dhs


def test_auto_calibration_court_orientation_and_extent():
    """Lengteas horizontaal (≈18 m), breedte ≈9 m, net in het midden, geen spiegeling."""
    from court_calibration.auto import estimate_auto
    feet, heads, truth, W, Hh = _synthetic_scene(14, 4.5, seed=3)
    Hc, _ = estimate_auto(feet, heads, np.full(len(feet), 55.0), W, Hh, 70.0, 1.78, bootstrap=0)
    est = CourtCalibration(H=Hc, source="auto").project(feet)
    assert 12 < np.ptp(est[:, 0]) < 22 and 6 < np.ptp(est[:, 1]) < 11
    assert 6 < np.median(est[:, 0]) < 12 and 2 < np.median(est[:, 1]) < 7      # gecentreerd rond (9, 4.5)
    # Geen spiegeling. De scène gebruikt (x rechts, z van de camera af); op de kaart staat de camera onderaan, dus kaart-y = -z.
    # Bij een zuivere draaiing (0° of 180°) correleren beide assen met dezelfde teken: corr(x_est, x) * corr(y_est, -z) > 0.
    c = np.corrcoef(est[:, 0], truth[:, 0])[0, 1] * np.corrcoef(est[:, 1], -truth[:, 1])[0, 1]
    assert c > 0.5, c


def test_auto_calibration_refuses_bad_data():
    from court_calibration.auto import AutoCalError, estimate_auto
    rng = np.random.default_rng(0)
    feet = np.c_[rng.uniform(100, 800, 100), np.full(100, 600.0) + rng.normal(0, 3, 100)]
    heads = feet - [0, 120]
    with pytest.raises(AutoCalError):
        estimate_auto(feet, heads, np.full(100, 50.0), 1920, 1080, 70, 1.78)  # alles op dezelfde diepte
    with pytest.raises(AutoCalError):
        estimate_auto(feet[:10], heads[:10], np.full(10, 50.0), 1920, 1080, 70, 1.78)  # te weinig data


def test_stabilizer_recovers_translation():
    import cv2
    from video_processing.stabilizer import CameraStabilizer
    rng = np.random.default_rng(3)
    base = cv2.GaussianBlur(rng.integers(0, 255, (1200, 1800), dtype=np.uint8), (0, 0), 2)
    base = cv2.cvtColor(base, cv2.COLOR_GRAY2BGR)
    stab = CameraStabilizer()
    G = None
    for dx in (0, 10, 20, 30):
        frame = base[100:100 + 720, 100 + dx:100 + dx + 1280].copy()
        G = stab.update(frame, np.zeros((0, 4)))
    # frame 4 is 30 px naar rechts gekeken -> punt (0,0) in dit frame ligt op (30,0) in het referentieframe
    assert abs(G[0, 2] - 30) < 2 and abs(G[1, 2]) < 2


def _track(tid, t0, t1, p0, vel, color, dt=0.2, noise=0.0, seed=0):
    from player_tracking.stitching import summarize
    rng = np.random.default_rng(seed)
    ts = np.arange(t0, t1 + 1e-9, dt)
    ps = np.array(p0)[None] + np.outer(ts - t0, vel) + rng.normal(0, noise, (len(ts), 2))
    return summarize(tid, ts, ps, np.array(color, np.float32))


def test_stitching_links_same_player_not_others():
    from player_tracking.stitching import stitch
    navy, white = [40, 128, 110], [210, 128, 128]
    a = _track(1, 0, 5, [2, 2], [1.0, 0.0], navy)            # loopt naar rechts, eindigt (7, 2)
    b = _track(2, 6.0, 10, [8.0, 2.0], [1.0, 0.0], navy)      # begint vlak bij de verwachte plek, zelfde shirt -> zelfde speler
    c = _track(3, 6.0, 10, [7.5, 2.4], [0.0, 0.0], white)     # ander shirt op ongeveer dezelfde plek -> NIET koppelen
    d = _track(4, 2.0, 9, [12, 8], [0.0, -0.2], navy)         # gelijktijdig met a (overlap) -> nooit koppelen
    m = stitch([a, b, c, d])
    assert m[2] == 1 and m[1] == 1                            # b wordt a
    assert m[3] == 3 and m[4] == 4                            # c en d blijven zichzelf


def test_stitching_respects_gap_and_distance():
    from player_tracking.stitching import stitch
    col = [60, 130, 120]
    a = _track(1, 0, 3, [1, 1], [0, 0], col)
    far = _track(2, 3.5, 6, [15, 8], [0, 0], col)             # 14 m verderop binnen 0,5 s: onmogelijk
    late = _track(3, 20, 25, [1, 1.2], [0, 0], col)           # te lang weg
    ok = _track(4, 4.0, 8, [1.4, 1.1], [0, 0], col)
    m = stitch([a, far, late, ok])
    assert m[2] == 2 and m[3] == 3 and m[4] == 1


def test_stitching_chain_of_three():
    from player_tracking.stitching import stitch
    col = [200, 130, 125]
    a = _track(5, 0, 2, [0, 0], [1, 0], col); b = _track(9, 2.6, 4, [2.6, 0], [1, 0], col); c = _track(12, 4.7, 7, [4.7, 0], [1, 0], col)
    m = stitch([c, a, b])                                     # volgorde van aanleveren maakt niet uit
    assert m[5] == m[9] == m[12] == 5


def test_smoothing_and_hampel_reduce_noise_without_lag():
    from player_tracking.stitching import hampel, smooth_positions
    rng = np.random.default_rng(1)
    ts = np.arange(0, 10, 0.1)
    truth = np.stack([2 * ts, 0.5 * np.sin(ts)], axis=1)       # 2 m/s rechtdoor + zachte slinger
    noisy = truth + rng.normal(0, 0.3, truth.shape)
    noisy[40] += [4, -3]                                      # uitschieter
    sm = smooth_positions(ts, hampel(ts, noisy), 0.3)
    assert np.sqrt(np.mean((sm - truth) ** 2)) < 0.5 * np.sqrt(np.mean((noisy - truth) ** 2))
    assert np.linalg.norm(sm[40] - truth[40]) < 0.4           # uitschieter weg
    assert abs(sm[50, 0] - truth[50, 0]) < 0.15                # geen vertraging (symmetrisch filter)
