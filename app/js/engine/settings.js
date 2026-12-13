// Alle instellingen van de browser-engine. Eén plat object; `SCHEMA` beschrijft de velden voor het instellingenpaneel.
// Zelfde betekenis en defaults als config/settings.py (Python-engine); analyse-tempo en detectieresolutie zijn browser-specifiek.

export const SCHEMA = [
  // --- Analyse ---
  { name: 'analysisFps', type: 'float', def: 8, group: 'Analyse', label: 'Analyse-tempo (beelden per seconde)', help: 'Hoger = nauwkeuriger volgen, maar de analyse duurt langer. 6–10 is een goede balans.', min: 2, max: 30, step: 1, post: false },
  { name: 'startSeconds', type: 'float', def: 0, group: 'Analyse', label: 'Beginpunt (seconden)', help: 'Vanaf welk moment in de video de analyse begint.', min: 0, step: 1, post: false },
  { name: 'maxSeconds', type: 'float', def: 0, group: 'Analyse', label: 'Maximaal aantal seconden (0 = alles)', help: 'Handig om snel te testen.', min: 0, step: 5, post: false },
  { name: 'crop', type: 'list', def: [], group: 'Analyse', label: 'Uitsnede [x, y, breedte, hoogte]', help: 'Voor montages: alleen dit deel van het beeld wordt geanalyseerd.', post: false },
  { name: 'detSize', type: 'int', def: 960, group: 'Analyse', label: 'Detectie-resolutie (lange zijde, px)', help: 'Hoger = betere detectie van kleine/verre spelers, maar trager (640 snel, 960 normaal, 1280 nauwkeurig).', min: 320, max: 1920, step: 32, post: false },
  { name: 'conf', type: 'float', def: 0.15, group: 'Analyse', label: 'Detectie-confidence (minimum)', help: 'Laagste score die de detector doorgeeft aan de tracker.', min: 0.01, max: 0.99, step: 0.01, post: false },
  { name: 'iou', type: 'float', def: 0.5, group: 'Analyse', label: 'NMS IoU', help: '', min: 0.1, max: 0.95, step: 0.05, post: false },
  { name: 'minBoxHeightPx', type: 'int', def: 25, group: 'Analyse', label: 'Minimale hoogte spelerbox (px)', help: 'Kleinere boxen worden genegeerd.', min: 1, post: false },
  { name: 'stabilizeCamera', type: 'bool', def: true, group: 'Analyse', label: 'Camerabeweging volgen', help: 'Volgt de achtergrond zodat het bovenaanzicht stabiel blijft als de camera beweegt of pant.', post: false },

  // --- Tracking (ByteTrack) ---
  { name: 'trackHighThresh', type: 'float', def: 0.3, group: 'Tracking', label: 'Tracker: hoge drempel', help: 'Detecties boven deze score starten/updaten tracks.', min: 0.01, max: 0.99, step: 0.01, post: false },
  { name: 'trackLowThresh', type: 'float', def: 0.15, group: 'Tracking', label: 'Tracker: lage drempel', help: 'Tweede associatieronde voor zwakke detecties (occlusie).', min: 0.01, max: 0.99, step: 0.01, post: false },
  { name: 'newTrackThresh', type: 'float', def: 0.4, group: 'Tracking', label: 'Tracker: nieuwe-track drempel', help: 'Hoger = minder spook-tracks.', min: 0.01, max: 0.99, step: 0.01, post: false },
  { name: 'trackBufferSeconds', type: 'float', def: 1.5, group: 'Tracking', label: 'Tracker: geheugen (seconden)', help: 'Hoe lang een verdwenen speler wordt onthouden (occlusie).', min: 0.1, max: 10, step: 0.1, post: false },
  { name: 'matchThresh', type: 'float', def: 0.8, group: 'Tracking', label: 'Tracker: match-drempel', help: '', min: 0.1, max: 0.99, step: 0.05, post: false },
  { name: 'minTrackSeconds', type: 'float', def: 0.5, group: 'Tracking', label: 'Minimale tracklengte (seconden)', help: 'Kortere tracks worden als ruis verwijderd.', min: 0.1, max: 5, step: 0.1, post: true },

  // --- Kalibratie ---
  { name: 'autoCalibrate', type: 'bool', def: true, group: 'Veld', label: 'Veld automatisch schatten', help: 'Schat camerahoek en veld uit de spelers zelf; er hoeven geen punten aangeklikt te worden.', post: true },
  { name: 'autoOrient', type: 'bool', def: true, group: 'Veld', label: 'Veld draaien op basis van de teams', help: 'Staan de twee teams duidelijk aan weerszijden in de diepte, dan wordt het veld 90° gedraaid zodat het net tussen de teams ligt.', post: true },
  { name: 'personHeightM', type: 'float', def: 1.78, group: 'Veld', label: 'Aangenomen spelerlengte (m)', help: 'Bepaalt de schaal van de automatische schatting.', min: 1.4, max: 2.2, step: 0.01, post: true },
  { name: 'fovDeg', type: 'float', def: 70, group: 'Veld', label: 'Gezichtsveld camera, lange zijde (graden)', help: 'Telefoon-hoofdcamera ≈ 65–75°. Een fout hierin vertekent de afstanden in de diepte.', min: 30, max: 120, step: 1, post: true },

  // --- Spelerfiltering ---
  { name: 'courtMarginM', type: 'float', def: 1.5, group: 'Filter', label: 'Marge buiten het veld (m)', help: 'Personen verder dan dit buiten het veld (publiek, bank, scheids) worden weggefilterd.', min: 0, max: 10, step: 0.5, post: true },
  { name: 'filterOutsideCourt', type: 'bool', def: true, group: 'Filter', label: 'Filter personen buiten het veld', help: '', post: true },
  { name: 'maxPlayersPerTeam', type: 'int', def: 6, group: 'Filter', label: 'Maximaal aantal spelers per team (info)', help: 'Alleen gebruikt voor waarschuwingen.', min: 1, max: 12, post: true },

  // --- Teams ---
  { name: 'teamColors', type: 'list', def: ['#338ced', '#e76624'], group: 'Teams', label: 'Weergavekleuren team A / B', help: 'Alleen voor de weergave.', post: true },
  { name: 'teamNames', type: 'list', def: ['Team A', 'Team B'], group: 'Teams', label: 'Teamnamen', help: '', post: true },
  { name: 'teamShirtColors', type: 'list', def: [], group: 'Teams', label: 'Vaste shirtkleuren team A / B (optioneel)', help: "Leeg = automatisch twee kleurgroepen zoeken (k-means). Bijvoorbeeld ['#203060', '#ffffff'].", post: true },

  // --- Weergave ---
  { name: 'maxInterpGapS', type: 'float', def: 0.6, group: 'Weergave', label: 'Max. gat voor interpolatie (s)', help: "Grotere gaten worden niet 'verzonnen' maar verborgen.", min: 0, max: 5, step: 0.1, post: true },
];

/** Handmatige correctie van de geschatte veldpositie (in veldcoördinaten, om het midden van het veld). */
export const ADJUST_DEFAULT = { rotDeg: 0, flipX: false, flipY: false, scale: 1, dx: 0, dy: 0 };

export function defaultSettings() {
  const s = { courtAdjust: { ...ADJUST_DEFAULT } };
  for (const f of SCHEMA) s[f.name] = Array.isArray(f.def) ? f.def.slice() : f.def;
  return s;
}

/** Bouwt een geldig instellingenobject uit willekeurige invoer: onbekende sleutels weg, ongeldige typen → default. */
export function normalizeSettings(data) {
  const s = defaultSettings();
  if (!data || typeof data !== 'object') return s;
  for (const f of SCHEMA) {
    if (!(f.name in data)) continue;
    const v = data[f.name];
    if (f.type === 'bool') s[f.name] = !!v;
    else if (f.type === 'int' || f.type === 'float') {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      let x = f.type === 'int' ? Math.round(n) : n;
      if (f.min !== undefined) x = Math.max(f.min, x);
      if (f.max !== undefined) x = Math.min(f.max, x);
      s[f.name] = x;
    } else if (f.type === 'list' && Array.isArray(v)) s[f.name] = v.slice();
  }
  if (s.crop.length !== 4 || s.crop.some((x) => !Number.isFinite(+x))) s.crop = [];
  else s.crop = s.crop.map(Number);
  if (data.courtAdjust && typeof data.courtAdjust === 'object') {
    const a = data.courtAdjust, d = ADJUST_DEFAULT;
    s.courtAdjust = {
      rotDeg: Number.isFinite(+a.rotDeg) ? +a.rotDeg : d.rotDeg, flipX: !!a.flipX, flipY: !!a.flipY,
      scale: Number.isFinite(+a.scale) && +a.scale > 0.2 ? +a.scale : d.scale,
      dx: Number.isFinite(+a.dx) ? +a.dx : 0, dy: Number.isFinite(+a.dy) ? +a.dy : 0,
    };
  }
  return s;
}
