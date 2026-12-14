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
   om die te volgen. In **3D** bewegen de figuren zoals de AI de spelers zag (armen, benen, sprongen); herkende bewegingen
   (smash, blok, service, set) staan als knop onder de tijdlijn: tik erop om erheen te springen. De camera zoomt dan in op die speler.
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
python tools/prepare_assets.py     # exporteert yolo11n naar ONNX, zet het houdingsmodel om (zie hieronder) en haalt onnxruntime-web (npm) binnen
python tools/build_dist.py         # zet alles wat de app nodig heeft in dist/ en controleert de limieten
python -m http.server -d dist 8080 # open http://localhost:8080
```

Het houdingsmodel (RTMPose-t, een ONNX-bestand van OpenMMLab) wordt niet automatisch gedownload: de download-URL en de uitleg staan
bovenaan `tools/prepare_assets.py` (optie `--pose-onnx`). Zonder dit model werkt de app nog steeds; dan staan de 3D-figuren stil
en worden er geen bewegingen herkend.

`dist/` is een gewone statische site (geen server-code): die kun je op elke statische hosting zetten. De app is ook zo gebouwd dat
hij als *artifact* gepubliceerd kan worden (bestandstypen en groottes blijven binnen de limieten: 32 MiB per bestand, 64 MiB totaal).
Voor een aangepaste voorbeeldanalyse: `node tools/make_sample.mjs pad/naar/raw.json`.

## Hoe het werkt

```
video → beelden op 5–10 per seconde (zoomt in op het speelveld als de spelers klein zijn) → YOLO11n (ONNX Runtime Web, WASM)
      → volgen (ByteTrack + kleur + plek) → camerastabilisatie → wie is speler? (publiek, scheids, voorwerp eruit)
      → veldschatting + net → kant van het net (+ shirtkleur als die echt twee groepen vormt) → teams → bovenaanzicht + statistiek
      → houding per speler (RTMPose-t) → 3D-figuren + herkende bewegingen (smash, blok, service, set)
```

* **Detectie:** YOLO11n, alleen de klasse *persoon*. Er worden geen detecties verzonnen; ontbrekende metingen blijven ontbrekend.
  Kleine spelers: de app zoomt automatisch in op het gebied waar gespeeld wordt en kijkt daar op hogere resolutie.
* **Alleen echte spelers:** wie nauwelijks beweegt (publiek, bank, scheidsrechter), een vorm heeft die niet bij een persoon past
  (handdoek, tas) of buiten het veld staat, wordt grijs getoond en telt niet mee in kalibratie, teams en statistiek.
* **Veldschatting (zonder aanklikken):** de lengte van een speler in beeld verraadt de camerahoogte en -kanteling (pinhole-model met
  aangenomen lichaamslengte 1,78 m en een gezichtsveld van 70°). Daarmee komen de voetpunten op de vloer; het net wordt geschat uit
  de plek waar de twee teams elkaar scheiden, en spelers worden aan de kant van het net gezet waar hun voeten staan (dus nooit een
  speler van de overkant op jouw helft). De app zegt eerlijk hoe zeker de schatting is (hoog / middel / laag) en waarom.
* **Teams:** een team is een helft van het veld, en teams wisselen niet van helft. Daarom is de **kant van het (geschatte) net** de
  hoofdaanwijzing; blauw is altijd de helft met x < 9 m (links in een beeld van opzij, de dichtstbijzijnde helft in een beeld van achter
  het veld) en oranje de andere helft, dus blauw en oranje staan op de kaart nooit door elkaar. De **shirtkleur** telt alleen mee als
  die echt twee groepen vormt (duidelijk verschil, bij elk team minstens twee spelers, een kloof ertussen) én bij de kanten van het net
  past; zwart-op-zwart of een andere tint van dezelfde kleur is dus geen teamindeling. Kleur kan alleen vlak bij de netlijn de
  doorslag geven, waar de netschatting zelf onzeker is. Een nummer dat uit stukken aan weerszijden van het net bestaat (twee mensen die aan
  elkaar geplakt zijn) wordt gesplitst. Is het net onzeker, dan staat dat in de meldingen op het tabblad *Betrouwbaarheid*.
* **Afstand en snelheid:** posities worden afgevlakt en in stappen van minstens een halve seconde opgeteld; onmogelijke sprongen
  knippen een spoor door. Dat voorkomt dat meetruis de afstand opblaast.
* **Camera beweegt?** Een kleine pan of trilling wordt gevolgd en uit de posities gehaald. Zoomen of een grote beweging niet.
* **Houding en bewegingen:** na de analyse bekijkt RTMPose-t van elke speler 17 lichaamspunten (kost ongeveer de helft extra tijd;
  uit te zetten bij de instellingen). Daarmee tekent de 3D-weergave figuren met bewegende armen en benen, en zoekt de app
  met eenvoudige regels naar *smash* (hand ver boven het hoofd, in de lucht, bij het net), *blok* (beide handen omhoog bij het net),
  *service* (hand boven het hoofd, ver van het net) en *set* (beide handen boven het voorhoofd). Dat zijn **aanwijzingen** met een
  percentage: zonder bal kan de app niet bevestigen dat de bal werd geraakt.

## Tests

```bash
node --test app/tests/*.test.mjs          # browser-engine: tracker, stabilizer, kalibratie, bouwer, pijplijn, …
python -m pytest -q tests                 # Python-engine
E2E_OUT=/tmp/ui node app/tests/e2e_ui.mjs [--analyze] [--wide] [--quality=fast] [--len=30] [--start=8]   # hele interface in headless Chromium (Playwright), met schermafbeeldingen
node app/tests/e2e_engine.mjs [video.mp4] # alleen de engine in een echte browser
E2E_OUT=/tmp/replay node app/tests/e2e_replay.mjs [--wide]   # 3D-replay: figuren, lijst met bewegingen, springen, inzoomen (met een nagemaakte smash)
node app/tests/e2e_pose.mjs clip.mp4 raw.json [maxBeelden] [referentie.json]   # houdingsstap in een echte browser (optioneel vergeleken met een Python-referentie)
python tools/make_fixtures.py             # 'golden' testdata van Python voor de JS-tests opnieuw maken
```

De JavaScript-engine rekent hetzelfde als de Python-engine: de JS-tests vergelijken hun uitvoer met testdata die uit Python komt.
De twee e2e-scripts hebben Playwright met Chromium nodig (`npm i playwright`) en de bestanden uit `tools/prepare_assets.py`.

## Indeling

```
app/                    de web-app (alles wat in de browser draait)
  index.html, css/
  js/app.js             opstart en koppeling van de schermen
  js/engine/            detector, tracker (ByteTrack), stabilizer, kalibratie (veldschatting), stitching, teams, bouwer, pijplijn, video,
                        houding (pose.js), bewegingen (actions.js), figuren (avatar.js)
  js/ui/                startscherm, voorbereiden, analyseren, resultaat, instellingen, veld (2D/3D), 3D-replay (replay3d.js), grafieken, bewaarde analyses (IndexedDB)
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
  hoe beter. Een zeer plat beeld (alle spelers even ver weg) of een lage camera geeft een lage zekerheid.
* Kleine, verre of snel bewegende spelers (vaag door beweging) worden vaker gemist, en spelers die dicht op elkaar staan of elkaar
  afdekken kunnen een nummer wisselen. Het aantal uitgedeelde nummers is dus groter dan het aantal spelers.
* Wie lang vrijwel stilstaat (bijvoorbeeld een speler die wacht bij het net) kan ten onrechte als publiek of bank worden aangemerkt;
  andersom kan iemand langs de lijn soms als speler meetellen. Stilstaanden die tussen de bewegende spelers op dezelfde vloer staan
  (en rechtop, op spelershoogte) haalt de app terug als speler, maar alleen als er niet meer dan ongeveer acht spelers tegelijk zijn
  (bij een volle groep is een scheidsrechter bij het net een groter risico). Wat de AI wegliet staat in grijs in de video.
* **Teams zijn zo zeker als het net.** Staan alle spelers in één rij (bijvoorbeeld allemaal bij het net, of is het net niet in beeld)
  en dragen ze dezelfde kleur, dan kan de app het net alleen *schatten*. De teamindeling volgt dan die schatting en de melding zegt
  dat het onzeker is. Klopt het niet, gebruik dan op *Betrouwbaarheid* draai/spiegel of *Teams omwisselen*.
* De houding van een speler is maar zo goed als het beeld: bij kleine spelers (minder dan zo'n 60 pixels hoog) of veel beweging
  klopt de stand van armen en benen minder, en dan is de herkenning van smash, blok, service en set ook minder zeker.
  Dit zijn aanwijzingen met een percentage, geen uitspraak. Opvangen (dig), pass, aanval *zonder* sprong en een lange bal
  worden niet herkend; dat vraagt om de bal.
* **De bal wordt nog niet gevolgd.** Een bal is klein, snel en vaak vaag; met 5–10 beelden per seconde is hij niet betrouwbaar te volgen.
  Liever geen bal dan een verzonnen bal. Dat staat nog open.
* Een vaste camera werkt het best. Zoomen of snel pannen verstoort de posities.
* De AI draait op de processor van je toestel. Op een gewone computer haalt de app ruim anderhalf beeld per seconde (kwaliteit
  Normaal, zonder de houdingsstap); telefoons zijn doorgaans trager en ik heb het nog niet op een echte telefoon gemeten. Daarom is er een keuze
  voor kwaliteit (Snel / Normaal / Nauwkeurig), voor het stuk van de video en voor de houdingsstap, en schat de app vooraf hoe lang het gaat duren.

## Licenties

ONNX Runtime Web is MIT-gelicenseerd. Het YOLO11-model van Ultralytics valt onder AGPL-3.0: prima voor eigen gebruik en onderzoek;
voor commercieel gebruik of verspreiding is een licentie van Ultralytics nodig. RTMPose-t (OpenMMLab, MMPose) valt onder Apache-2.0;
de gewichten zijn getraind op de Body7-verzameling, waarvan de afzonderlijke datasets elk eigen voorwaarden hebben: controleer die
voordat je de app commercieel inzet. Alleen de lettertypen komen van Google Fonts; de video gaat nergens heen.
