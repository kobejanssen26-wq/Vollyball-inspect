# Volleyball Analyzer

Upload een video van een volleybalwedstrijd en krijg een **bovenaanzicht van het veld (18 × 9 m)** met alle spelers erop,
synchroon met de originele video. Bedoeld om achteraf te bekijken waar spelers stonden en liepen, bijvoorbeeld:
*stond ik op de juiste plek?*

Alles draait **in de browser** (ook op een telefoon): de AI-detectie, het volgen van spelers, het schatten van het veld
en de weergave. Je video wordt nergens naartoe gestuurd. Je hoeft geen punten aan te klikken: het veld wordt automatisch
geschat uit de spelers zelf.

## Gebruiken

1. Open de app, kies **Kies een video** (of eerst **Bekijk de voorbeeldanalyse**).
2. Kies het stuk dat je wilt analyseren (begin en lengte), eventueel een uitsnede en de kwaliteit. De app schat hoe lang het duurt.
3. Wacht tot de analyse klaar is (houd het scherm open). Daarna zie je video en bovenaanzicht naast elkaar, met 2D/3D, sporen,
   teamvorm, een warmtekaart en per speler tijd, afstand en snelheid. Tik op een speler (in de video, op het veld of in de strook)
   om die te volgen.
4. De analyse wordt bewaard op je toestel (alleen de uitkomst en een klein voorbeeldbeeld, niet de video). Op het startscherm staat
   ze dan onder *Eerdere analyses*; openen kan zonder opnieuw te rekenen, en met *Video erbij kiezen* komt het beeld erbij.
5. Klopt het veld niet met wat je ziet? Op het tabblad *Betrouwbaarheid* kun je het veld draaien, spiegelen, verschuiven en schalen;
   de spelers blijven staan waar ze staan.

Tips voor een goede analyse: een vaste camera, het hele veld in beeld, spelers zo groot mogelijk in beeld, en een stuk waarin
veel spelers tegelijk zichtbaar zijn. Hoe korter het stuk, hoe sneller klaar (op een telefoon duurt het al snel minuten).

## Zelf bouwen en draaien

Nodig: Python 3.10 of nieuwer en Node.js (voor `npm`, en voor de tests). De grote bestanden (AI-model en ONNX Runtime) staan niet
in git; ze worden gemaakt door een script:

```bash
python -m venv .venv && source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python tools/prepare_assets.py     # exporteert yolo11n naar ONNX en haalt onnxruntime-web (npm) binnen
python tools/build_dist.py         # zet alles wat de app nodig heeft in dist/ en controleert de limieten
python -m http.server -d dist 8080 # open http://localhost:8080
```

`dist/` is een gewone statische site (geen server-code): die kun je op elke statische hosting zetten. De app is ook zo gebouwd dat
hij als *artifact* gepubliceerd kan worden (bestandstypen en groottes blijven binnen de limieten: 32 MiB per bestand, 64 MiB totaal).
Voor een aangepaste voorbeeldanalyse: `node tools/make_sample.mjs pad/naar/raw.json`.

## Hoe het werkt

```
video → beelden op 5–10 per seconde → YOLO11n (ONNX Runtime Web, WASM) → ByteTrack → camerastabilisatie
      → tracks aan elkaar plakken → teams (shirtkleur, k-means) → veldschatting → bovenaanzicht + statistiek
```

* **Detectie:** YOLO11n, alleen de klasse *persoon*. Er worden geen detecties verzonnen; ontbrekende metingen blijven ontbrekend.
* **Veldschatting (zonder aanklikken):** de lengte van een speler in beeld verraadt de camerahoogte en -kanteling (pinhole-model met
  aangenomen lichaamslengte 1,78 m en een gezichtsveld van 70°). Daarmee komen de voetpunten op de vloer; het veld wordt zo
  neergelegd dat de spelers erin passen, met het net tussen de twee teams. Staan de teams duidelijk aan weerszijden in de diepte,
  dan wordt het veld 90° gedraaid. De app zegt eerlijk hoe zeker die schatting is (hoog / middel / laag) en waarom.
* **Afstand en snelheid:** posities worden afgevlakt en in stappen van minstens een halve seconde opgeteld; onmogelijke sprongen
  knippen een spoor door. Dat voorkomt dat meetruis de afstand opblaast.
* **Camera beweegt?** Een kleine pan of trilling wordt gevolgd en uit de posities gehaald. Zoomen of een grote beweging niet.

## Tests

```bash
node --test app/tests/*.test.mjs          # browser-engine: tracker, stabilizer, kalibratie, bouwer, pijplijn, …
python -m pytest -q tests                 # Python-engine
E2E_OUT=/tmp/ui node app/tests/e2e_ui.mjs [--analyze] [--wide] [--quality=fast] [--len=30] [--start=8]   # hele interface in headless Chromium (Playwright), met schermafbeeldingen
node app/tests/e2e_engine.mjs [video.mp4] # alleen de engine in een echte browser
python tools/make_fixtures.py             # 'golden' testdata van Python voor de JS-tests opnieuw maken
```

De JavaScript-engine rekent hetzelfde als de Python-engine: de JS-tests vergelijken hun uitvoer met testdata die uit Python komt.
De twee e2e-scripts hebben Playwright met Chromium nodig (`npm i playwright`) en de bestanden uit `tools/prepare_assets.py`.

## Indeling

```
app/                    de web-app (alles wat in de browser draait)
  index.html, css/
  js/app.js             opstart en koppeling van de schermen
  js/engine/            detector, tracker (ByteTrack), stabilizer, kalibratie (veldschatting), stitching, teams, bouwer, pijplijn, video
  js/ui/                startscherm, voorbereiden, analyseren, resultaat, instellingen, veld (2D/3D), grafieken, bewaarde analyses (IndexedDB)
  js/data.js            weergavegegevens: interpolatie, warmtekaart, omhulling
  sample/               voorbeeldvideo en -analyse
  tests/                node-tests, fixtures, end-to-end
  model/, vendor/       AI-model en ONNX Runtime (gegenereerd, niet in git)
tools/                  prepare_assets, build_dist, make_sample, make_fixtures
dist/                   gegenereerde statische site (niet in git)

config/ video_processing/ player_detection/ player_tracking/ team_detection/ court_calibration/ animation/ api/ frontend/ tests/
                        de Python-engine (optioneel, zie hieronder)
```

## Python-engine (optioneel)

Dezelfde pijplijn in Python (Ultralytics YOLO + ByteTrack, OpenCV), met een FastAPI-server en een oudere, technischere interface
(runs vergelijken, debugweergave, handmatige veldkalibratie met aangeklikte punten). Handig als referentie, voor snellere analyse
op een computer met een flinke CPU/GPU, en als bron van de testdata voor de JS-engine.

```bash
pip install -r requirements.txt
python run.py                      # http://127.0.0.1:8000   (Windows: dubbelklik start_windows.bat)
```

Het gewicht `yolo11n.pt` wordt bij de eerste run automatisch gedownload. De `Dockerfile` draait deze server in een container (poort 7860).
Verschil met de browser-versie: de teamrichting-aanwijzing om het veld te draaien (*Veld draaien op basis van de teams*) zit alleen in de JS-engine.

## Beperkingen (eerlijk)

* De veldschatting is een **schatting**: reken op een afwijking van grofweg 1 tot 2 meter, vooral in de diepte, en soms een kwartslag
  gedraaid. Dat is te corrigeren op het tabblad *Betrouwbaarheid*. Hoe meer spelers tegelijk in beeld en hoe meer diepte in het beeld,
  hoe beter. Een zeer plat beeld (alle spelers even ver weg) geeft een lage zekerheid.
* Kleine of verre spelers worden vaker gemist; nummers kunnen wisselen na een lange onderbreking (iemand die achter anderen staat).
  Het aantal uitgedeelde nummers is dus groter dan het aantal spelers.
* Toeschouwers, wissels en scheidsrechter worden gefilterd op hun plek ten opzichte van het geschatte veld; dat gaat niet altijd goed.
* Een vaste camera werkt het best. Zoomen of snel pannen verstoort de posities.
* De AI draait op de processor van je toestel. Op een gewone computer haalt de app ruim anderhalf beeld per seconde (kwaliteit
  Normaal); telefoons zijn doorgaans trager en ik heb het nog niet op een echte telefoon gemeten. Daarom is er een keuze voor
  kwaliteit (Snel / Normaal / Nauwkeurig) en voor het stuk van de video, en schat de app vooraf hoe lang het gaat duren.
* De bal en acties (serve, aanval, blok) worden nog niet herkend; dat staat voor een volgende fase gepland.

## Licenties

ONNX Runtime Web is MIT-gelicenseerd. Het YOLO11-model van Ultralytics valt onder AGPL-3.0: prima voor eigen gebruik en onderzoek;
voor commercieel gebruik of verspreiding is een licentie van Ultralytics nodig. Alleen de lettertypen komen van Google Fonts; de video
gaat nergens heen.
