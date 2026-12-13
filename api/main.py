"""FastAPI-backend voor de lokale testomgeving. Alles wordt opgeslagen in ./data (of $VBA_DATA)."""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
import traceback
import uuid
from pathlib import Path

import cv2
from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from animation.builder import build_result
from config.settings import Settings, load_settings, save_settings
from court_calibration.homography import LANDMARKS, CalibrationError, CourtCalibration
from video_processing.pipeline import run_analysis
from video_processing.reader import VideoError, probe, read_frame_at

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("VBA_DATA", ROOT / "data"))
JOBS = DATA / "jobs"
DEFAULTS = DATA / "settings.json"
JOBS.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Volleyball Analyzer (testversie)")

_lock = threading.Lock()
_active: dict = {"job": None, "run": None, "thread": None, "stop": None}


# ---------- helpers ----------
def job_dir(job_id: str) -> Path:
    if not job_id.isalnum():
        raise HTTPException(400, "Ongeldig id")
    d = JOBS / job_id
    if not d.is_dir():
        raise HTTPException(404, "Video niet gevonden")
    return d


def run_dir(job_id: str, run_id: str) -> Path:
    if not run_id.isalnum():
        raise HTTPException(400, "Ongeldig run-id")
    d = job_dir(job_id) / "runs" / run_id
    if not d.is_dir():
        raise HTTPException(404, "Analyse niet gevonden")
    return d


def read_json(p: Path, default=None):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def write_json(p: Path, data) -> None:
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(p)


def video_path(job_id: str) -> Path:
    return job_dir(job_id) / "video.mp4"


def load_cal(job_id: str) -> tuple[CourtCalibration | None, float | None]:
    d = read_json(job_dir(job_id) / "calibration.json")
    return (CourtCalibration.from_dict(d), d.get("t")) if d else (None, None)


# ---------- instellingen ----------
@app.get("/api/settings/schema")
def settings_schema():
    return {"schema": Settings.schema(), "defaults": load_settings(DEFAULTS).to_dict(), "landmarks": list(LANDMARKS)}


@app.put("/api/settings/defaults")
def put_defaults(body: dict = Body(...)):
    s = Settings.from_dict(body)
    save_settings(DEFAULTS, s)
    return s.to_dict()


# ---------- video's ----------
@app.post("/api/jobs")
async def upload(file: UploadFile = File(...)):
    if not (file.filename or "").lower().endswith((".mp4", ".m4v", ".mov")):
        raise HTTPException(400, "Alleen MP4-bestanden (.mp4) worden ondersteund.")
    job_id = uuid.uuid4().hex[:10]
    d = JOBS / job_id
    d.mkdir(parents=True)
    dest = d / "video.mp4"
    with dest.open("wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)
    try:
        info = probe(dest)
    except VideoError as e:
        shutil.rmtree(d, ignore_errors=True)
        raise HTTPException(400, str(e))
    write_json(d / "meta.json", {"id": job_id, "name": file.filename, "uploaded": time.time(), "video": info.to_dict()})
    return read_json(d / "meta.json")


@app.get("/api/jobs")
def list_jobs():
    out = []
    for d in sorted(JOBS.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        m = read_json(d / "meta.json")
        if m:
            m["runs"] = len(list((d / "runs").glob("*"))) if (d / "runs").exists() else 0
            m["calibrated"] = (d / "calibration.json").exists()
            out.append(m)
    return out


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    if _active["job"] == job_id:
        raise HTTPException(409, "Stop eerst de lopende analyse.")
    shutil.rmtree(job_dir(job_id))
    return {"ok": True}


@app.get("/api/jobs/{job_id}/video")
def get_video(job_id: str):
    return FileResponse(video_path(job_id), media_type="video/mp4")  # ondersteunt Range-requests


@app.get("/api/jobs/{job_id}/frame")
def get_frame(job_id: str, t: float = 0.0):
    try:
        frame = read_frame_at(video_path(job_id), t)
    except VideoError as e:
        raise HTTPException(400, str(e))
    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 90])
    return Response(buf.tobytes(), media_type="image/jpeg")


# ---------- kalibratie ----------
@app.get("/api/jobs/{job_id}/calibration")
def get_calibration(job_id: str):
    return read_json(job_dir(job_id) / "calibration.json")


@app.put("/api/jobs/{job_id}/calibration")
def put_calibration(job_id: str, body: dict = Body(...)):
    try:
        cal = CourtCalibration.from_dict(body)
    except (CalibrationError, KeyError, TypeError, ValueError) as e:
        raise HTTPException(400, f"Kalibratie ongeldig: {e}")
    write_json(job_dir(job_id) / "calibration.json", {"points_px": cal.points_px, "landmarks": cal.landmarks, "t": body.get("t")})
    return cal.to_dict()


@app.delete("/api/jobs/{job_id}/calibration")
def delete_calibration(job_id: str):
    (job_dir(job_id) / "calibration.json").unlink(missing_ok=True)
    return {"ok": True}


# ---------- analyse ----------
def _worker(job_id: str, run_id: str, s: Settings, stop: threading.Event) -> None:
    rd = job_dir(job_id) / "runs" / run_id

    def progress(p: dict) -> None:
        write_json(rd / "status.json", {**p, "updated": time.time()})

    try:
        run_analysis(video_path(job_id), rd, s, progress, stop)
    except Exception as e:  # noqa: BLE001 — toon elke fout duidelijk aan de gebruiker
        traceback.print_exc()
        progress({"state": "error", "message": f"Fout tijdens analyse: {type(e).__name__}: {e}"})
    finally:
        with _lock:
            _active.update(job=None, run=None, thread=None, stop=None)


@app.post("/api/jobs/{job_id}/analyze")
def analyze(job_id: str, body: dict = Body(default={})):
    job_dir(job_id)
    with _lock:
        if _active["thread"] is not None and _active["thread"].is_alive():
            raise HTTPException(409, "Er loopt al een analyse. Stop die eerst (CPU wordt niet gedeeld).")
        s = Settings.from_dict(body["settings"]) if body.get("settings") else load_settings(DEFAULTS)
        run_id = time.strftime("%m%d%H%M%S") + uuid.uuid4().hex[:3]
        rd = job_dir(job_id) / "runs" / run_id
        rd.mkdir(parents=True)
        write_json(rd / "settings.json", s.to_dict())
        write_json(rd / "status.json", {"state": "starting", "message": "Starten…", "updated": time.time()})
        write_json(rd / "info.json", {"id": run_id, "label": body.get("label") or "", "created": time.time()})
        stop = threading.Event()
        th = threading.Thread(target=_worker, args=(job_id, run_id, s, stop), daemon=True)
        _active.update(job=job_id, run=run_id, thread=th, stop=stop)
        th.start()
    return {"run": run_id}


@app.post("/api/jobs/{job_id}/stop")
def stop(job_id: str):
    with _lock:
        if _active["job"] != job_id or _active["stop"] is None:
            raise HTTPException(409, "Er loopt geen analyse voor deze video.")
        _active["stop"].set()
    return {"ok": True}


@app.get("/api/jobs/{job_id}/runs")
def list_runs(job_id: str):
    base = job_dir(job_id) / "runs"
    out = []
    if base.exists():
        for d in sorted(base.iterdir(), reverse=True):
            info = read_json(d / "info.json", {"id": d.name})
            st = read_json(d / "status.json", {})
            raw_ok = (d / "raw.json").exists()
            out.append({**info, "status": st, "has_result": raw_ok, "settings": read_json(d / "settings.json", {})})
    return out


@app.get("/api/jobs/{job_id}/runs/{run_id}/status")
def run_status(job_id: str, run_id: str):
    return read_json(run_dir(job_id, run_id) / "status.json", {})


@app.delete("/api/jobs/{job_id}/runs/{run_id}")
def delete_run(job_id: str, run_id: str):
    if _active["run"] == run_id:
        raise HTTPException(409, "Deze analyse loopt nog.")
    shutil.rmtree(run_dir(job_id, run_id))
    return {"ok": True}


@app.get("/api/jobs/{job_id}/runs/{run_id}/result")
def run_result(job_id: str, run_id: str):
    """Berekent (opnieuw) de weergave uit raw.json + de HUIDIGE kalibratie. Daardoor kun je kalibratie en
    teaminstellingen aanpassen zonder de video opnieuw te analyseren."""
    rd = run_dir(job_id, run_id)
    raw = read_json(rd / "raw.json")
    if raw is None:
        raise HTTPException(404, "Deze analyse heeft (nog) geen resultaat.")
    s = Settings.from_dict(read_json(rd / "settings.json", {}))
    cal, cal_t = load_cal(job_id)
    return JSONResponse(build_result(raw, s, cal, cal_t))


@app.put("/api/jobs/{job_id}/runs/{run_id}/settings")
def update_run_view_settings(job_id: str, run_id: str, body: dict = Body(...)):
    """Pas alleen 'achteraf'-instellingen aan (teams, filtering, weergave); detectie blijft zoals geanalyseerd."""
    rd = run_dir(job_id, run_id)
    cur = Settings.from_dict(read_json(rd / "settings.json", {}))
    new = Settings.from_dict({**cur.to_dict(), **{k: v for k, v in body.items() if k in
                             {"court_margin_m", "filter_outside_court", "max_players_per_team", "team_colors", "team_names",
                              "team_shirt_colors", "min_track_frames", "animation_speed", "max_interp_gap_s",
                              "auto_calibrate", "person_height_m", "fov_deg"}}})
    write_json(rd / "settings.json", new.to_dict())
    return new.to_dict()


app.mount("/", StaticFiles(directory=ROOT / "frontend", html=True), name="frontend")
