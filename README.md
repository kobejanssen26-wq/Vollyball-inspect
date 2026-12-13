---
title: Volleyball Analyzer
emoji: 🏐
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# Volleyball Analyzer — testversie (Fase 1)

Lokale testomgeving om volleybalvideo's (MP4) te analyseren: spelers detecteren en volgen, teams herkennen en
omzetten naar een **bovenaanzicht van het veld (18 × 9 m)**, synchroon met de originele video.
Alle analyse is echt (YOLO + ByteTrack); er worden geen detecties verzonnen. Onzekere posities worden niet getoond.

## Starten

**Windows:** dubbelklik `start_windows.bat` (eerste keer installeert alles; Python 3.10+ nodig). Daarna opent de browser op http://127.0.0.1:8000.

**Handmatig (Windows/macOS/Linux):**
```bash
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python run.py                   # http://127.0.0.1:8000
```
Geen GPU nodig: de CPU wordt gebruikt tenzij CUDA beschikbaar is (instelling *Apparaat*). Modelgewichten (`yolo11n.pt`) worden bij de eerste run automatisch gedownload.

## Werkwijze in de interface
1. **Video** – upload een MP4.
2. **Veldkalibratie** – klik ≥ 4 herkenbare veldpunten aan (hoeken, netpalen aan de zijlijn, 3m-lijn op de zijlijn) en koppel ze aan het juiste veldpunt. Met 5+ punten krijg je een foutschatting in meters. Zonder kalibratie zijn er **geen** veldposities en geen filtering van publiek.
3. **Analyse** – pas instellingen aan (sampling, model, resolutie, tracker, uitsnede…), start, volg de voortgang, stop indien nodig. Elke run wordt bewaard zodat je versies kunt vergelijken.
4. **Resultaat** – video links, bovenaanzicht rechts; de video is de klok, dus pauzeren/spoelen/snelheid (0.25×–2×) houdt beide exact synchroon. Debugmodus toont boxen, ID's, confidence, voetpunten en projecteert de veldlijnen terug op de video (zo zie je direct of de kalibratie klopt).

Kalibratie, teams, filtering en weergave kun je **achteraf** aanpassen zonder de video opnieuw te analyseren (alleen detectie/tracking-instellingen vereisen een nieuwe run).

## Architectuur
```
config/               Settings (dataclass, JSON, schema voor het instellingenpaneel)
video_processing/     reader (frame sampling) + pipeline (detectie → tracking → raw.json)
player_detection/     YOLO persoonsdetectie (vervangbaar via DETECTORS)
player_tracking/      ByteTrack (Ultralytics) als losse module
team_detection/       torsokleur (Lab) per detectie → mediaan per track → k-means / vaste shirtkleuren
court_calibration/    homography beeld→veld, voetpunt (onderrand box), validatie
animation/            builder: raw + kalibratie + instellingen → afspeelbaar resultaat, statistieken, waarschuwingen
ball_detection/       (Fase 3) nog leeg
action_recognition/   (Fase 3) nog leeg
api/                  FastAPI (upload, kalibratie, analyse/stop/voortgang, resultaten)
frontend/             statische HTML/JS/Canvas (geen build-stap nodig)
tests/                pytest
data/                 lokale opslag (video's, runs, instellingen) — niet in git
```
Positiebepaling gebruikt het **voetpunt** (midden onderrand van de box), niet het boxmidden. Voetpunten die tegen de beeld-/uitsnederand liggen worden als onbetrouwbaar gemarkeerd en niet geplot.

## Tests
```bash
python -m pytest -q tests
```

## Status per fase
- **Fase 1 (nu):** upload, detectie, tracking, teams, kalibratie, bovenaanzicht, synchrone weergave, dashboard, instellingen, runvergelijking. ✔
- **Fase 2:** betere detectie/ID-stabiliteit (ReID, groter model, pose voor voetpunt), automatische veldlijnherkenning, handmatige ID-correctie.
- **Fase 3:** bal- en actieherkenning. **Fase 4:** tactische analyse.

## Bekende beperkingen (eerlijk)
- Tracking op CPU met `yolo11n` is snel (~8 fps) maar kleine/verre spelers worden gemist en ID's kunnen wisselen na lange occlusie; het dashboard toont een *fragmentatie*-score.
- Kalibratie is handmatig en gaat uit van een **vaste camera**. Beweegt/zoomt de camera, dan klopt de projectie niet.
- Een montage-video (zoals een social-media demo met beeld-in-beeld) vereist een uitsnede-instelling.
