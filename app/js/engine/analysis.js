// Nabewerking van de ruwe detecties (raw, versie 2) tot het afspeelbare resultaat:
//   tracking → wie is een speler? (beweging, grootte, vorm) → camerahoek uit de spelers → ID-herkoppeling →
//   teams (shirtkleur) → net en veldindeling uit de teams → spelers buiten het veld eruit → posities, statistiek, waarschuwingen.
// Niet-spelers (publiek, bank, scheidsrechter, voorwerpen als een handdoek) tellen niet mee voor kalibratie, teams of statistiek,
// maar worden wel bijgehouden (result.others) zodat de weergave kan laten zien wat de AI heeft weggelaten en waarom.
import { trackRaw, breakAtInteractions } from './tracks.js';
import { trackFeatures } from './roles.js';
import { estimateGround, applyH, AutoCalError, COURT_L, COURT_W } from './calib.js';
import { summarize, stitch, smoothPositions, hampel } from './stitching.js';
import { fitNetObs, spreadAlong } from './layout.js';
import { normalizeSettings } from './settings.js';
import { median, percentile, mul3, I3, labToHex } from './util.js';
import { colorTeams, fuseTeams, labelAgreement } from './teamcolor.js';
import { adjustMatrix, isIdentityAdjust, trackDistance, SMOOTH_SIGMA_S, AUTO_EXTRA_MARGIN_M } from './builder_legacy.js';

export { colorTeams };

const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;
const DEG = Math.PI / 180;

// Zo lang moet iemand (vrijwel) stilstaan om als publiek/bank/scheidsrechter te gelden. Spelers staan soms een paar seconden stil
// (voor de opslag); die tellen gewoon mee.
const STILL_MIN_S = 8;
const SHORT_ID_FRAMES = 16;                // nummers met minder beelden (±2 s) worden in lijsten verborgen, hun positie telt wel mee
const GAP_FILL_S = 1.5;                    // zo lang mag een speler tussen twee metingen ontbreken om met een schatting te worden opgevuld
const SPLIT_MARGIN = { hoog: 0.8, middel: 1.0, laag: 1.5, geen: 2.5 };   // m van de netlijn waarbinnen een stuk track nog 'twijfelachtig' heet
const STITCH_MARGIN = 0.25;                // herkoppelen alleen als de koppeling ondubbelzinnig is (zie stitch)

export const ROLE_LABEL = {
  speler: 'Speler', statisch: 'Staat stil (publiek, bank of scheidsrechter)', buiten: 'Buiten het veld', voorwerp: 'Voorwerp of foute detectie',
  ruis: 'Te kort of te onzeker', extra: 'Extra persoon op het veld',
};

const footPoint = (b) => [(b[0] + b[2]) / 2, b[3]];
const insideCourt = (c, margin) => c[0] >= -margin && c[0] <= COURT_L + margin && c[1] >= -margin && c[1] <= COURT_W + margin;
function clipped(box, W, H, crop) {
  const [x1, , x2, y2] = box;
  let c = y2 >= H - 2 || x1 <= 1 || x2 >= W - 1;
  if (crop) { const [cx0, cy0, cw, ch] = crop; c = c || y2 >= cy0 + ch - 2 || x1 <= cx0 + 1 || x2 >= cx0 + cw - 1; }
  return c;
}

/** Rol van een track op grond van beeldkenmerken alleen (voor het veld bekend is). */
export function imageRole(f, fpsS) {
  if (f.n < Math.max(4, Math.ceil(0.5 * fpsS))) return ['ruis', 'te kort'];
  if (f.aspect > 1.0 || f.aspect < 0.1) return ['voorwerp', 'vorm past niet bij een staande of bewegende persoon'];
  if (f.h < 14) return ['ruis', 'te klein'];
  if (f.conf < 0.22) return ['ruis', 'te onzeker'];
  if (f.dur >= STILL_MIN_S && f.stay >= 0.8 && f.moveFrac < 0.2 && f.pathN / f.dur < 0.2) {          // pathN: afgelegde weg in lichaamslengtes
    return [f.conf < 0.45 && f.aspect > 0.6 ? 'voorwerp' : 'statisch', 'beweegt nauwelijks'];
  }
  return ['kandidaat', ''];
}

/**
 * Een stilstaande persoon (scheidsrechter, publiek, bank) die door een kruising met een speler in stukken is geknipt, levert korte
 * stukken op die op zichzelf niet 'stil' lijken. Zo'n stuk dat bijna niet beweegt en vlak voor of na een stilstaand stuk op precies
 * dezelfde plek (en even groot) staat, is dezelfde persoon en krijgt dezelfde rol. Een paar rondes, zodat ook ketens meekomen.
 */
export function inheritStatic(feats, role, trackById, { gapS = 3.0, dxH = 0.25, dyH = 0.15, hRatio = 1.3, maxExtN = 1.0, maxDur = 5.0, minStaticDur = 6.0 } = {}) {
  for (let round = 0; round < 3; round++) {
    const statics = [...feats.values()].filter((f) => role.get(f.id).role === 'statisch' && f.dur >= minStaticDur);
    if (!statics.length) return;
    let changed = false;
    for (const f of feats.values()) {
      if (role.get(f.id).role !== 'kandidaat' || f.extN >= maxExtN || f.dur > maxDur) continue;
      const ob = trackById.get(f.id).obs, fa = ob[0], fb = ob[ob.length - 1];
      for (const st of statics) {
        const so = trackById.get(st.id).obs;
        let a, b;                                              // het uiteinde van F en het bijbehorende uiteinde van S
        if (f.t0 >= st.t1 - 1e-6 && f.t0 - st.t1 <= gapS) { a = fa; b = so[so.length - 1]; }
        else if (st.t0 >= f.t1 - 1e-6 && st.t0 - f.t1 <= gapS) { a = fb; b = so[0]; }
        else continue;
        const h = Math.max(a.box[3] - a.box[1], b.box[3] - b.box[1]), r = (a.box[3] - a.box[1]) / (b.box[3] - b.box[1]);
        if (Math.abs(a.footR[0] - b.footR[0]) <= dxH * h && Math.abs(a.footR[1] - b.footR[1]) <= dyH * h && r <= hRatio && r >= 1 / hRatio) {
          role.set(f.id, { role: 'statisch', why: 'staat op dezelfde plek als een stilstaande persoon (voor of na een kruising)' });
          changed = true; break;
        }
      }
    }
    if (!changed) return;
  }
}

/**
 * Wachtende spelers: wie lang (bijna) stilstaat lijkt op publiek, bank of scheidsrechter, maar een speler die even wacht (de ontvanger
 * voor de opslag, iemand die bij een lange rally niet in de actie zit) beweegt ook nauwelijks. Het verschil is waar iemand staat:
 * een speler staat tussen de bewegende spelers, op dezelfde vloer (zijn lengte in beeld past bij de diepte: h ≈ a·y + b, zoals bij de
 * spelers rondom), rechtop. Publiek op tribunes of banken, een scheidsrechter op een stoeltje of een zittende wisselspeler voldoet
 * daar niet aan. Geeft de id's van 'statisch' gemarkeerde tracks die toch spelers zijn.
 */
export function rescueWaiting(feats, role, { minN = 6, minConf = 0.35, ratio = [0.65, 1.4], padX = 0.9, padFar = 0.5, padNear = 0.6, maxAspect = 0.85, maxConcurrent = 8 } = {}) {
  const out = new Set();
  const mov = [...feats.values()].filter((f) => role.get(f.id)?.role === 'kandidaat' && f.n >= 8 && f.conf >= 0.35 && f.h >= 14);
  if (mov.length < 3) return out;
  // Alleen als we weinig spelers tegelijk zien. Zie je al een volledige groep (≥ 9 tegelijk), dan weegt een gemiste wachtende speler minder
  // dan het risico dat een scheidsrechter bij het net of een coach als speler meetelt.
  const ev = [];
  for (const f of mov) { ev.push([f.t0, 1]); ev.push([f.t1, -1]); }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, peak = 0;
  for (const [, d] of ev) { cur += d; peak = Math.max(peak, cur); }
  if (peak > maxConcurrent) return out;
  const xs = mov.map((f) => f.cx), ys = mov.map((f) => f.cy);
  const lo = (a) => (a.length >= 8 ? percentile(a, 5) : Math.min(...a)), hi = (a) => (a.length >= 8 ? percentile(a, 95) : Math.max(...a));
  const x0 = lo(xs), x1 = hi(xs), y0 = lo(ys), y1 = hi(ys);
  // lengte in beeld als functie van de voeten-y: Theil–Sen door de bewegende spelers (robuust voor een paar vreemde eenden);
  // zonder genoeg spreiding in diepte telt de mediane lengte
  const hMed = median(mov.map((f) => f.h));
  let predict = () => hMed;
  const span = y1 - y0;
  if (span >= 0.35 * hMed && mov.length >= 5) {
    const sl = [];
    for (let i = 0; i < mov.length; i++) for (let j = i + 1; j < mov.length; j++) if (Math.abs(mov[i].cy - mov[j].cy) > 0.15 * hMed) sl.push((mov[i].h - mov[j].h) / (mov[i].cy - mov[j].cy));
    if (sl.length >= 4) {
      const a = median(sl), b = median(mov.map((f) => f.h - a * f.cy));
      if (a > 0) predict = (y) => Math.max(0.3 * hMed, a * y + b);
    }
  }
  for (const f of feats.values()) {
    if (role.get(f.id)?.role !== 'statisch') continue;
    if (f.n < minN || f.conf < minConf || f.aspect > maxAspect) continue;
    const pad = f.h;
    if (f.cx < x0 - padX * pad || f.cx > x1 + padX * pad || f.cy < y0 - padFar * pad || f.cy > y1 + padNear * pad) continue;     // niet ver vóór de voorste speler (scheids bij de paal)
    const rt = f.h / predict(f.cy);
    if (rt < ratio[0] || rt > ratio[1]) continue;
    out.add(f.id);
  }
  return out;
}

/**
 * Niemand loopt tijdens het spel door het net: een identiteit die uit stukken bestaat die duidelijk aan beide kanten van het net staan,
 * is door het aan elkaar koppelen van losse tracks ontstaan en bestaat uit twee verschillende mensen. Splitst zo'n identiteit per kant.
 *   members: Map identiteit → [{tid, a, n}] (a = afstand van de track tot de netlijn in m, negatief = kant 0; n = aantal beelden).
 * Geeft Map tid → nieuwe identiteit voor ALLE tracks van een gesplitste identiteit (de kleinste track-id van elke kant), anders leeg.
 * Stukken binnen `margin` van de lijn tellen niet als 'duidelijk', ze volgen alleen het teken van a.
 */
export function splitAcrossNet(members, { margin = 1.0, minN = 4 } = {}) {
  const out = new Map();
  for (const [, list] of members) {
    const known = list.filter((m) => Number.isFinite(m.a));
    if (known.length < 2) continue;
    const L = known.filter((m) => m.a < -margin), R = known.filter((m) => m.a > margin);
    const w = (arr) => arr.reduce((sum, m) => sum + m.n, 0);
    if (!L.length || !R.length || w(L) < minN || w(R) < minN) continue;
    const sides = [known.filter((m) => m.a < 0), known.filter((m) => m.a >= 0)];
    for (const g of sides) { const id = Math.min(...g.map((m) => m.tid)); for (const m of g) out.set(m.tid, id); }
  }
  return out;
}

/** Camera-regel voor de kaart: kijkt de camera vooral langs de breedte, dan onderaan; vooral langs de lengte, dan links. */
function orientCourt(u, v, mu) {
  const cam = [-mu[0], -mu[1]];
  const cu = cam[0] * u[0] + cam[1] * u[1], cv = cam[0] * v[0] + cam[1] * v[1];
  let flip = false;
  if (Math.abs(cv) >= Math.abs(cu)) flip = cv < 0; else flip = cu > 0;
  return flip ? { u: [-u[0], -u[1]], v: [-v[0], -v[1]] } : { u, v };
}


/**
 * Gladstrijken van een baan in het camera-grondvlak M = (zijwaarts, diepte): uitschieters eruit (hampel), daarna zijwaarts kort
 * en diepte lang. Dieptefouten groeien met het kwadraat van de afstand (een paar pixels op de voeten zijn bij 25 m al meters),
 * zijwaartse fouten slechts lineair, dus de diepte krijgt een langer tijdvenster.
 */
export function smoothAniso(ts, P, sigX = 0.35) {
  if (P.length < 3) return P.map((p) => p.slice());
  const H = hampel(ts, P, 0.8, 3.0, 0.3);
  const depth = Math.abs(median(H.map((p) => p[1])));
  const sigZ = Math.min(1.3, Math.max(0.5, 0.4 + 0.035 * depth));
  const a = smoothPositions(ts, H, sigX), b = smoothPositions(ts, H, sigZ);
  return H.map((_, i) => [a[i][0], b[i][1]]);
}

/**
 * raw: versie-2 ruwe gegevens; settings; preset: optioneel {source, H, diag}.
 * Ronde 1 vindt tracks, rollen, veld en net. Daarmee weten we aan welke kant van het net elke identiteit staat; ronde 2 voegt
 * dan nog onderbroken trajecten aan dezelfde kant samen (ruimer in tijd en afstand: een team heeft hoogstens zes spelers) en
 * rekent alles opnieuw door.
 */
export function analyze(raw, settings, preset = null) {
  const s = normalizeSettings(settings);
  const ctx = {};
  let out = analyzeOnce(raw, s, preset, ctx);
  if ((ctx.extraMerges && ctx.extraMerges.size) || ctx.crossNet) { ctx.pass = 2; out = analyzeOnce(raw, s, preset, ctx); }
  return out;
}

function analyzeOnce(raw, s, preset, ctx) {
  const W = raw.video.width, H = raw.video.height;
  const crop = s.crop && s.crop.length === 4 ? s.crop : (raw.crop && raw.crop.length === 4 ? raw.crop : null);
  const warnings = [];
  const frames = raw.frames, nF = frames.length;
  const hasCamAny = frames.some((fr) => fr.cam);
  const nfail = raw.processing?.camera_tracking_failures;
  if (nfail && nfail > 0.1 * Math.max(1, nF)) warnings.push(`Camerabeweging kon in ${nfail} beelden niet gevolgd worden (weinig achtergrondstructuur?). Het bovenaanzicht kan daar afwijken.`);
  const fpsS = nF > 1 && frames[nF - 1].t > frames[0].t ? (nF - 1) / (frames[nF - 1].t - frames[0].t) : 1;
  const minFrames = s.minTrackFrames > 0 ? s.minTrackFrames : Math.max(3, Math.ceil(s.minTrackSeconds * fpsS - 1e-6));
  const dbg = { rolesImage: {} };

  // 1) tracking + kenmerken + rol op beeldkenmerken
  // Eerst de hele tracks: wie niet beweegt (publiek, scheidsrechter, bank) herkennen we aan zijn héle track. Pas daarna knippen we de
  // bewegende personen door op de plekken waar ze elkaar kruisen (anders knippen kruisende spelers ook de scheidsrechter in stukjes).
  if (!ctx.tracked) {
    const t0 = trackRaw(raw, { cut: false }).tracks;
    const still = new Set();
    for (const t of t0) if (t.obs.length >= 2 && imageRole(trackFeatures(t, W, H), fpsS)[0] === 'statisch') still.add(t.id);
    ctx.tracked = { tracks: breakAtInteractions(t0, { skipIds: still }) };
  }
  const { tracks } = ctx.tracked;
  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const feats = new Map();
  for (const t of tracks) if (t.obs.length >= 2) feats.set(t.id, trackFeatures(t, W, H));
  const role = new Map();                  // track-id → {role, why}
  for (const [id, f] of feats) { const [r, why] = imageRole(f, fpsS); role.set(id, { role: r, why }); }
  for (const t of tracks) if (!role.has(t.id)) role.set(t.id, { role: 'ruis', why: 'te kort' });
  const rescued = rescueWaiting(feats, role);                 // stilstaand maar tussen de spelers op dezelfde vloer: een wachtende speler
  for (const id of rescued) role.set(id, { role: 'kandidaat', why: 'wachtende speler' });
  inheritStatic(feats, role, trackById);
  const cand = [...feats.values()].filter((f) => role.get(f.id).role === 'kandidaat');
  dbg.rolesImage = [...role.values()].reduce((a, r) => { a[r.role] = (a[r.role] || 0) + 1; return a; }, {});

  // 2) kalibratie (kant-en-klaar of uit de kandidaten)
  let cal0 = null;
  if (ctx.pass === 2) { cal0 = ctx.cal0; warnings.push(...(ctx.calWarnings || [])); }
  else if (preset) cal0 = preset;
  else if (s.autoCalibrate) {
    const feet = [], heads = [], widths = [], groups = [];
    for (const f of cand) for (const o of trackById.get(f.id).obs) {
      if (o.conf < 0.4 || clipped(o.box, W, H, crop)) continue;
      feet.push(o.footR); heads.push(o.headR); widths.push(o.box[2] - o.box[0]); groups.push(f.id);
    }
    const step = Math.max(1, Math.floor(feet.length / 4000));
    const pick = (a) => (step > 1 ? a.filter((_, i) => i % step === 0) : a);
    try {
      const g = estimateGround(pick(feet), pick(heads), pick(widths), W, H, s.fovDeg, s.personHeightM, pick(groups));
      cal0 = { source: 'auto', ground: g };
    } catch (e) {
      if (e instanceof AutoCalError) { ctx.calWarnings = [`Automatische veldschatting mislukt: ${e.message}`]; warnings.push(...ctx.calWarnings); } else throw e;
    }
  }
  ctx.cal0 = cal0;
  const hasGround = !!(cal0 && (cal0.ground || cal0.H));

  // 3) positie van elke observatie in het grondvlak (meter); zonder kalibratie in lichaamslengtes
  const posOf = (o) => {
    if (cal0?.ground) { const [X, Z] = applyH(cal0.ground.Hg, o.footR[0], o.footR[1]); return [X, -Z]; }
    if (cal0?.H) { const c = applyH(cal0.H, o.footR[0], o.footR[1]); return c; }
    const h = Math.max(1, o.box[3] - o.box[1]); return [o.footR[0] / h, o.footR[1] / h];
  };
  const unitM = hasGround ? 1.0 : 1.78;

  // 4) ID-herkoppeling van de kandidaten, in het grondvlak
  const candTracks = cand.filter((f) => f.n >= minFrames).map((f) => trackById.get(f.id));
  const colour6 = (obs) => {
    const t = obs.filter((o) => o.tor).map((o) => o.tor), l = obs.filter((o) => o.leg).map((o) => o.leg);
    if (!t.length) return null;
    const m = (a) => [0, 1, 2].map((k) => median(a.map((x) => x[k])));
    return l.length ? [...m(t), ...m(l)] : m(t);
  };
  const trackSumm = candTracks.map((t) => {
    const ts = t.obs.map((o) => o.t), P = smoothAniso(ts, t.obs.map(posOf));
    return { t, ...summarize(t.id, ts, P, colour6(t.obs)) };
  });
  const mapping = trackSumm.length > 1 ? stitch(trackSumm, unitM, { margin: STITCH_MARGIN }) : {};
  const idOf1 = (tid) => (mapping[tid] !== undefined ? mapping[tid] : tid);
  const idOfMerged = (tid) => { const a = idOf1(tid); return ctx.pass === 2 && ctx.extraMerges && ctx.extraMerges.has(a) ? ctx.extraMerges.get(a) : a; };
  // Tweede ronde: een identiteit met stukken aan beide kanten van het (in ronde 1 gevonden) net bestaat uit twee mensen: splitsen
  let splitMap = new Map();
  if (ctx.pass === 2 && ctx.trackA) {
    const members = new Map();
    for (const t of candTracks) {
      const id = idOfMerged(t.id);
      if (!members.has(id)) members.set(id, []);
      members.get(id).push({ tid: t.id, a: ctx.trackA.get(t.id), n: t.obs.length });
    }
    splitMap = splitAcrossNet(members, { margin: SPLIT_MARGIN[ctx.netConf1] || SPLIT_MARGIN.laag });
  }
  const idOf = (tid) => (splitMap.has(tid) ? splitMap.get(tid) : idOfMerged(tid));
  const nMerged = trackSumm.length ? trackSumm.length - new Set(trackSumm.map((x) => idOf(x.id))).size : 0;
  const ident = new Map();                 // identiteit → {id, obs[], tracks[]}
  for (const t of candTracks) {
    const id = idOf(t.id);
    if (!ident.has(id)) ident.set(id, { id, obs: [], tracks: [] });
    const it = ident.get(id);
    it.tracks.push(t.id);
    for (const o of t.obs) it.obs.push({ ...o, pos: posOf(o), tid: t.id });
  }
  for (const it of ident.values()) it.obs.sort((a, b) => a.t - b.t);

  // 5) kenmerken per identiteit (in meter)
  const idFeat = new Map();
  const colMed = (a) => (a.length ? [0, 1, 2].map((k) => median(a.map((l) => l[k]))) : null);
  for (const it of ident.values()) {
    const ts = it.obs.map((o) => o.t), P = it.obs.map((o) => o.pos);
    const sm = smoothAniso(ts, P);
    it.obs.forEach((o, k) => { o.sm = sm[k]; });
    const mx = median(sm.map((p) => p[0])), my = median(sm.map((p) => p[1]));
    const rad = sm.map((p) => Math.hypot(p[0] - mx, p[1] - my));
    const [dist, vmax] = hasGround ? trackDistance(ts, sm) : [0, 0];
    idFeat.set(it.id, { id: it.id, n: it.obs.length, t0: ts[0], t1: ts[ts.length - 1], dur: ts[ts.length - 1] - ts[0], mx, my, ext: percentile(rad, 90), dist, vmax,
      ts, sm, tor: colMed(it.obs.filter((o) => o.tor).map((o) => o.tor)), leg: colMed(it.obs.filter((o) => o.leg).map((o) => o.leg)), col6: colour6(it.obs),
      conf: median(it.obs.map((o) => o.conf)), rescued: it.tracks.some((tid) => rescued.has(tid)) });
  }

  // 6) rol op grond van de positie in meters: stilstaand, ver weg van de groep
  const idRole = new Map();
  const movers = [...idFeat.values()].filter((f) => f.n >= minFrames && !(f.dur >= 6 && f.ext < (hasGround ? 1.0 : 0.6)));
  const cen = movers.length ? [median(movers.map((f) => f.mx)), median(movers.map((f) => f.my))] : [0, 0];
  for (const f of idFeat.values()) {
    let r = 'speler', why = '';
    if (f.n < minFrames) { r = 'ruis'; why = 'te kort'; }
    else if (!f.rescued && f.dur >= 6 && f.ext < (hasGround ? 1.0 : 0.6) && f.dist / Math.max(f.dur, 1) < 0.5) { r = 'statisch'; why = 'beweegt nauwelijks'; }
    else if (hasGround && Math.hypot(f.mx - cen[0], f.my - cen[1]) > 14) { r = 'buiten'; why = 'ver van de rest van de spelers'; }
    idRole.set(f.id, { role: r, why });
  }

  // 7) net en veldindeling uit de posities van de spelers (teams staan altijd aan weerszijden van het net)
  const shirtRef = s.teamShirtColors && s.teamShirtColors.length >= 2 ? s.teamShirtColors : null;
  const playersNow = () => [...idFeat.values()].filter((f) => idRole.get(f.id).role === 'speler');
  const colourNow = () => colorTeams(playersNow().map((f) => ({ id: f.id, tor: f.tor, w: Math.sqrt(f.n) })), shirtRef);
  let ct = colourNow();
  let net = null, courtFrame = null;
  const netTrace = [];
  let netCmp = null;
  if (hasGround && !cal0.H) {
    const fitNow = () => {
      let P = playersNow().filter((f) => f.n >= Math.max(minFrames, 6));
      // losse uitschieters (ver van alle anderen) buiten de netfit houden: publiek, een voorbijganger, een verdwaalde detectie
      P = P.filter((f) => P.filter((g) => g !== f && Math.hypot(g.mx - f.mx, g.my - f.my) < 7).length >= 2 || P.length < 5);
      const colourUsable = ct.usable;                                   // twee echt verschillende kleurgroepen (niet zwart-op-zwart)
      const mk = (withColour) => P.map((f) => ({ id: f.id, w: Math.sqrt(f.n), pos: f.sm.map((p) => [p[0], -p[1]]), ts: f.ts, team: withColour ? ct.teams.get(f.id) : -1 }));
      netTrace.length = 0;
      // Eerst alleen de plek van de spelers. Kleur mag de netlijn alleen verfijnen als de lijn er geometrisch even goed van blijft en de
      // kleuren er echt bij passen; anders (bv. twee rode spelers in een verder zwart veld) bepaalt de plek.
      let fit = P.length >= 3 ? fitNetObs(mk(false), { useColor: false, trace: netTrace }) : null;
      const cmp = { geo: fit ? { phi: r1(fit.phi / DEG), off: r1(fit.offset), score: r2(fit.score), bal: r2(fit.balance), strad: r2(fit.straddle) } : null, colour: null, took: 'geo' };
      if (colourUsable && P.length >= 3) {
        const fc = fitNetObs(mk(true), { useColor: true });
        if (fc) {
          const geo = fc.score - 0.8 * (fc.agree - 0.5);
          cmp.colour = { phi: r1(fc.phi / DEG), off: r1(fc.offset), score: r2(fc.score), geoScore: r2(geo), bal: r2(fc.balance), strad: r2(fc.straddle), agree: r2(fc.agree) };
          if (!fit || (fc.agree >= 0.85 && fc.straddle <= fit.straddle + 0.03 && geo >= fit.score - 0.2)) { fit = fc; cmp.took = 'colour'; }
        }
      }
      netCmp = cmp;
      return { P, fit };
    };
    const frameOf = (fit, P) => {
      // kaartcoördinaten M = (X, −Z); φ is gemeten in (X, Z): u_M = (cos φ, −sin φ); a = u_M · M = X cos φ + Z sin φ
      const u = [Math.cos(fit.phi), -Math.sin(fit.phi)], v = [-u[1], u[0]];
      const bs = [];
      for (const f of P) for (const p of f.sm) bs.push(p[0] * v[0] + p[1] * v[1]);
      const lo = percentile(bs, 5), hi = percentile(bs, 95);
      const c = hi - lo >= 5.5 ? 0.5 * (median(bs) + (lo + hi) / 2) : median(bs);
      const mu = [fit.offset * u[0] + c * v[0], fit.offset * u[1] + c * v[1]];
      return { ...orientCourt(u, v, mu), mu };
    };
    let { P, fit } = fitNow();
    net = fit;
    if (fit) {
      courtFrame = frameOf(fit, P);
      // spelers buiten het veld (scheidsrechter bij de paal, bank, publiek) eruit en nog eens passen
      const margin = s.courtMarginM + AUTO_EXTRA_MARGIN_M;
      const toCourt = (p) => { const d = [p[0] - courtFrame.mu[0], p[1] - courtFrame.mu[1]]; return [COURT_L / 2 + d[0] * courtFrame.u[0] + d[1] * courtFrame.u[1], COURT_W / 2 + d[0] * courtFrame.v[0] + d[1] * courtFrame.v[1]]; };
      let changed = 0;
      if (s.filterOutsideCourt) for (const f of playersNow()) {
        const inside = f.sm.filter((p) => insideCourt(toCourt(p), f.rescued ? Math.min(margin, 0.4) : margin)).length;
        if (inside < 0.35 * f.sm.length) { idRole.set(f.id, { role: 'buiten', why: 'staat buiten het veld' }); changed++; }
      }
      if (changed) {
        ct = colourNow();
        ({ P, fit } = fitNow());
        if (fit) { net = fit; courtFrame = frameOf(fit, P); }
      }
    }
  }

  if (ctx.pass !== 2 && (courtFrame || cal0?.H)) {
    const sideOf = (f) => {
      if (cal0?.H) return f.mx < COURT_L / 2 ? 0 : 1;
      const { u, mu } = courtFrame;
      return (f.mx - mu[0]) * u[0] + (f.my - mu[1]) * u[1] < 0 ? 0 : 1;
    };
    const merges = new Map();
    const pl = playersNow().filter((f) => f.n >= minFrames);
    for (const side of [0, 1]) {
      const group = pl.filter((f) => sideOf(f) === side);
      if (group.length < 2) continue;
      const summ = group.map((f) => ({ ...summarize(f.id, f.ts, f.sm, f.col6) }));
      const m = stitch(summ, 1.0, { maxGapS: 8, colorMax: 40, tolM: 2.0, vmaxMs: 4.5, maxCost: 3.0, margin: STITCH_MARGIN });
      for (const [from, to] of Object.entries(m)) if (Number(from) !== to) merges.set(Number(from), to);
    }
    ctx.extraMerges = merges;
  }

  if (cal0?.H && s.filterOutsideCourt) {                  // kant-en-klare kalibratie: posities zijn al veldcoördinaten
    const margin = s.courtMarginM;
    for (const f of playersNow()) {
      const inside = f.sm.filter((p) => insideCourt(p, margin)).length;
      if (inside < 0.35 * f.sm.length) idRole.set(f.id, { role: 'buiten', why: 'staat buiten het veld' });
    }
    ct = colourNow();
  }

  // 8) uiteindelijke kalibratie-matrix (beeld → veldcoördinaten)
  let cal = null;
  let netConf = null;
  let courtAff = null;                       // M = (X, −Z) → veldcoördinaten (alleen bij automatische kalibratie)
  if (cal0?.H) { cal = { source: cal0.source || 'preset', H: cal0.H, diag: cal0.diag || {} }; netConf = 'hoog'; }
  else if (hasGround && courtFrame) {
    const { u, v, mu } = courtFrame;
    const A = [u[0], u[1], COURT_L / 2 - (mu[0] * u[0] + mu[1] * u[1]), v[0], v[1], COURT_W / 2 - (mu[0] * v[0] + mu[1] * v[1]), 0, 0, 1];
    const Dflip = [1, 0, 0, 0, -1, 0, 0, 0, 1];
    const g = cal0.ground;
    const Hc = mul3(mul3(A, Dflip), g.Hg);
    courtAff = A;
    const Pm = playersNow().flatMap((f) => f.sm.map((p) => ({ x: p[0], y: -p[1] })));
    const sp = net ? spreadAlong(Pm, net.phi, net.offset) : { length: 0, width: 0 };
    const w = [...g.warnings];
    if (sp.length && (sp.length < 6 || sp.length > 24)) w.push(`Spreiding van de spelers (${sp.length.toFixed(0)} m lang) past niet goed bij een veld van 18 m: de schaal kan afwijken.`);
    if (sp.width && (sp.width < 2.5 || sp.width > 14)) w.push(`Spreiding van de spelers (${sp.width.toFixed(0)} m breed) past niet goed bij een veld van 9 m.`);
    // de shirtkleuren bevestigen de splitsing: duidelijke teamkleuren die bij de netkant passen, of zwakke kleurverschillen die (bij genoeg
    // spelers) bijna precies samenvallen met de netkant — willekeurige tinten van zwart doen dat zelden, dus dat is een echte aanwijzing
    let weakAgree = 0, weakN = 0;
    if (net && ct.weak) {
      const items = playersNow().filter((f) => f.n >= minFrames).map((f) => {
        const a = median(f.sm.map((p) => p[0] * Math.cos(net.phi) - p[1] * Math.sin(net.phi)));
        return { id: f.id, side: a < net.offset ? 0 : 1, w: Math.sqrt(f.n) };
      });
      ({ agree: weakAgree, n: weakN } = labelAgreement(ct.weak.teams, items));
    }
    const weakBacked = weakN >= 8 && weakAgree >= 0.92;
    const strongBacked = !!net && net.useColor && net.agree >= 0.85 && ct.usable;
    const colourBacked = !!net && (strongBacked || weakBacked);
    const colAgree = Math.max(strongBacked ? net.agree : 0, weakBacked ? weakAgree : 0);
    netConf = !net ? 'geen'
      : (net.straddle <= 0.03 && net.gap >= 1.5 && net.balance >= 0.3) || (colourBacked && colAgree >= 0.92 && net.straddle <= 0.04 && net.balance >= 0.3) ? 'hoog'
        : (net.straddle <= 0.08 && net.gap >= 0.8 && net.balance >= 0.25) || (colourBacked && net.straddle <= 0.08 && net.balance >= 0.25) ? 'middel' : 'laag';
    if (!net) w.push('Het net kon niet uit de posities van de spelers worden afgeleid: de veldrichting is een gok. Draai of spiegel het veld in het tabblad Betrouwbaarheid.');
    else if (netConf === 'laag') w.push('Het net is onzeker: de twee teams staan niet duidelijk aan weerszijden. Controleer het veld en draai of spiegel indien nodig.');
    cal = {
      source: 'auto', H: Hc,
      diag: {
        camera_height_m: r2(g.hCam), tilt_deg: r1(g.theta / DEG), horizon_y_px: r1(g.cy - g.f * Math.tan(g.theta)), samples: g.kept,
        tilt_std_deg: g.tiltStd === null ? null : r1(g.tiltStd), height_rel_std: g.hRelStd === null ? null : r2(g.hRelStd), confidence: g.confidence,
        assumed_fov_deg: s.fovDeg, assumed_person_height_m: s.personHeightM, spread_length_m: r1(sp.length), spread_width_m: r1(sp.width),
        net: net ? { phi_deg: r1(net.phi / DEG), offset_m: r1(net.offset), gap_m: r1(net.gap), balance: r2(net.balance), straddle: r2(net.straddle), colour_agreement: r2(net.agree), confidence: netConf } : null,
        warnings: w,
      },
    };
  } else if (hasGround && !courtFrame) {
    warnings.push('Het veld kon niet worden georiënteerd (te weinig spelers om het net te vinden).');
  }
  if (ctx.pass !== 2 && (courtFrame || cal0?.H)) {
    // Onthoud voor de tweede ronde aan welke kant van het net elke track staat, en of een identiteit uit stukken aan beide kanten bestaat
    const netDist = cal0?.H ? (p) => p[0] - COURT_L / 2
      : (p) => (p[0] - courtFrame.mu[0]) * courtFrame.u[0] + (p[1] - courtFrame.mu[1]) * courtFrame.u[1];
    const byTid = new Map();
    for (const it of ident.values()) for (const o of it.obs) { if (!byTid.has(o.tid)) byTid.set(o.tid, []); byTid.get(o.tid).push(netDist(o.pos)); }
    ctx.trackA = new Map([...byTid].map(([tid, a]) => [tid, median(a)]));
    ctx.netConf1 = netConf;
    const members = new Map();
    for (const it of ident.values()) members.set(it.id, it.tracks.map((tid) => ({ tid, a: ctx.trackA.get(tid), n: byTid.get(tid).length })));
    ctx.crossNet = splitAcrossNet(members, { margin: SPLIT_MARGIN[netConf] || SPLIT_MARGIN.laag }).size > 0;
  }
  let calUse = null;
  if (cal) {
    const adj = isIdentityAdjust(s.courtAdjust) ? null : adjustMatrix(s.courtAdjust);
    calUse = { ...cal, H0: cal.H, H: adj ? mul3(adj, cal.H) : cal.H, adjusted: !!adj, aff: courtAff ? (adj ? mul3(adj, courtAff) : courtAff) : null };
    if (cal.source === 'auto') warnings.push('Veld automatisch geschat uit de spelers (nauwkeurigheid grofweg ±1–2 m; veldpositie en netlijn zijn een inschatting).', ...(cal.diag?.warnings || []));
    else warnings.push(...(cal.warnings || []));
    if (adj) warnings.push('Veldpositie handmatig gecorrigeerd (draaien/spiegelen/verschuiven).');
  } else warnings.push('Geen veldkalibratie: er zijn geen veldposities en geen filtering van publiek/bank mogelijk.');

  // 9) uiteindelijke spelersset en teams. Een team is een helft van het veld: de kant van het net is de hoofdaanwijzing (teams wisselen
  //    nooit van speelhelft), de shirtkleur telt mee als die echt twee groepen vormt én bij die kanten past. Zo staat blauw altijd links
  //    en oranje rechts van de netlijn op de kaart, en kunnen twee bijna gelijke (zwarte) shirts nooit als twee teams gelden.
  const keepIds = new Set(playersNow().filter((f) => f.n >= minFrames).map((f) => f.id));
  ct = colorTeams([...keepIds].map((id) => ({ id, tor: idFeat.get(id).tor, w: Math.sqrt(idFeat.get(id).n) })), shirtRef);
  const cH0 = calUse ? calUse.H : null;
  const NET_SIGMA = { hoog: 0.9, middel: 1.4, laag: 2.2, geen: 3.0 };
  const idX = [];
  for (const id of keepIds) {
    let x = null;
    if (cH0) {
      const xs = ident.get(id).obs.map((o) => (calUse.aff && o.sm ? applyH(calUse.aff, o.sm[0], o.sm[1]) : applyH(cH0, o.footR[0], o.footR[1])))
        .filter((c) => c && Number.isFinite(c[0])).map((c) => c[0]);
      if (xs.length) x = median(xs);
    }
    idX.push({ id, x, w: Math.sqrt(idFeat.get(id).n) });
  }
  const fused = fuseTeams(idX, ct, { netX: COURT_L / 2, netSigma: NET_SIGMA[netConf] || 2.2, haveNet: !!cH0 });
  const teams = fused.teams, teamConf = fused.conf;
  const teamInfo = { source: fused.source, colour_usable: ct.usable, colour_sep: r1(ct.sepAbs || 0), colour_agreement: r2(fused.colourAgree), flips: fused.flips };
  if (fused.source === 'geen' && keepIds.size > 3) warnings.push('Teamindeling onzeker: er is geen veld gevonden en de shirtkleuren lijken op elkaar.');
  else if (cH0 && (netConf === 'laag' || netConf === 'geen')) {
    warnings.push(ct.usable && fused.trust > 0.3
      ? 'Het net is onzeker: de teamindeling volgt de kant van de geschatte netlijn en de shirtkleur.'
      : 'Het net is onzeker en de shirtkleuren zeggen weinig: de teamindeling volgt alleen aan welke kant van de geschatte netlijn iemand staat. Klopt dat niet, draai of spiegel dan het veld in het tabblad Betrouwbaarheid.');
  }
  if (ct.usable && cH0 && fused.colourAgree > 0 && fused.colourAgree < 0.7) warnings.push('De shirtkleuren passen niet bij de twee kanten van het net; de teamindeling volgt het net.');

  // 10) uitvoer per beeld
  const where = new Map();                 // identiteit → [{fi, o}]
  for (const id of keepIds) where.set(id, ident.get(id).obs.map((o) => ({ fi: o.fi, o })));
  const margin = s.courtMarginM + (calUse && calUse.source === 'auto' ? AUTO_EXTRA_MARGIN_M : 0);
  const framesOut = frames.map((fr) => ({ t: fr.t, i: fr.i, players: [], others: [], ...(fr.cam ? { cam: fr.cam } : {}) }));
  const cH = calUse ? calUse.H : null;
  for (const id of keepIds) {
    let prev = null;
    for (const { fi, o } of where.get(id)) {
      const box = o.box.map((v) => Math.round(v * 10) / 10);
      let court = null, inPlay = true;
      if (cH) {
        const c = calUse.aff && o.sm ? applyH(calUse.aff, o.sm[0], o.sm[1]) : applyH(cH, o.footR[0], o.footR[1]);
        if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) { inPlay = insideCourt(c, margin); court = [r2(c[0]), r2(c[1])]; } else inPlay = false;
      }
      const reliable = !!cH && court !== null && !clipped(o.box, W, H, crop);
      const foot = footPoint(o.box);
      const ent = { id, di: o.di, bbox: box, conf: o.conf, foot: [r1(foot[0]), r1(foot[1])], court: reliable ? court : null, reliable, in_play: inPlay,
        team: teams.has(id) ? teams.get(id) : -1 };
      // korte gaten (de detector miste de speler even) opvullen met een lineaire schatting, duidelijk gemarkeerd (est)
      if (prev && fi - prev.fi > 1 && o.t - prev.o.t <= GAP_FILL_S) {
        const a = prev.ent, span = o.t - prev.o.t;
        const sp = a.court && ent.court ? Math.hypot(ent.court[0] - a.court[0], ent.court[1] - a.court[1]) / span : 0;
        if (sp <= 7) {
          for (let k = prev.fi + 1; k < fi; k++) {
            const u = (frames[k].t - prev.o.t) / span;
            const lerp = (p, q) => p + (q - p) * u;
            const bx = a.bbox.map((v, j) => Math.round(lerp(v, ent.bbox[j]) * 10) / 10);
            const fp = footPoint(bx), ok = a.reliable && ent.reliable;
            framesOut[k].players.push({ id, bbox: bx, conf: Math.round(Math.min(a.conf, ent.conf) * 0.5 * 1000) / 1000, foot: [r1(fp[0]), r1(fp[1])],
              court: ok ? [r2(lerp(a.court[0], ent.court[0])), r2(lerp(a.court[1], ent.court[1]))] : null, reliable: ok, in_play: a.in_play && ent.in_play, team: ent.team, est: true });
          }
        }
      }
      framesOut[fi].players.push(ent);
      prev = { fi, o, ent };
    }
  }
  for (const fr of framesOut) fr.players.sort((p, q) => p.id - q.id);
  // niet-spelers (alleen betrouwbare, voor het beeld): per track
  const others = [];
  for (const t of tracks) {
    const rl = role.get(t.id);
    const idr = idRole.get(idOf(t.id));
    let r = rl.role, why = rl.why;
    if (r === 'kandidaat') {
      if (!ident.has(idOf(t.id))) { r = 'ruis'; why = 'te kort'; }
      else { const q = idRole.get(idOf(t.id)); r = q.role; why = q.why; }
    }
    if (r === 'speler' || r === 'ruis') continue;
    if (t.obs.length < Math.max(minFrames, 4)) continue;
    const f = feats.get(t.id);
    if (!f || f.conf < 0.3) continue;
    others.push({ id: t.id, role: r, why, frames: t.obs.length, first_t: t.obs[0].t, last_t: t.obs[t.obs.length - 1].t });
    for (const o of t.obs) framesOut[o.fi].others.push({ id: t.id, role: r, bbox: o.box.map((v) => Math.round(v * 10) / 10) });
  }

  // 11) gladstrijken van de banen + afstand/snelheid per speler
  const tracksOut = [];
  const framesOfId = new Map();
  framesOut.forEach((fr, fi) => { for (const p of fr.players) { if (!framesOfId.has(p.id)) framesOfId.set(p.id, []); framesOfId.get(p.id).push([fi, p]); } });
  for (const id of [...keepIds].sort((a, b) => a - b)) {
    const items = (framesOfId.get(id) || []).filter(([, p]) => p.court !== null);
    let dist = 0, vmax = 0;
    if (items.length >= 3) {
      const ts = items.map(([fi]) => framesOut[fi].t);
      let sm = items.map(([, p]) => p.court);
      if (!calUse.aff) {                       // kant-en-klare kalibratie: nog gladstrijken in veldcoördinaten
        sm = smoothPositions(ts, hampel(ts, sm), SMOOTH_SIGMA_S);
        items.forEach(([, p], k) => { p.court = [r2(sm[k][0]), r2(sm[k][1])]; });
      }
      [dist, vmax] = trackDistance(ts, sm);
    }
    const f = idFeat.get(id);
    tracksOut.push({ id, team: teams.get(id), team_confidence: r2(teamConf.get(id) || 0), frames: (framesOfId.get(id) || []).length,
      shirt_hex: f.tor ? labToHex(f.tor) : null, first_t: f.t0, distance_m: r1(dist), max_speed_ms: r1(vmax), role: 'speler',
      short: (framesOfId.get(id) || []).length < SHORT_ID_FRAMES });
  }

  // 12) statistiek en waarschuwingen
  const nFr = Math.max(1, framesOut.length);
  const counts = framesOut.map((f) => f.players.length);
  const perTeam = { 0: tracksOut.filter((t) => t.team === 0).length, 1: tracksOut.filter((t) => t.team === 1).length };
  const nPl = counts.reduce((a, b) => a + b, 0);
  let unreliable = 0, confSum = 0, nEst = 0;
  for (const f of framesOut) for (const p of f.players) { if (!p.reliable) unreliable++; if (p.est) nEst++; confSum += p.conf; }
  const maxSim = counts.length ? Math.max(...counts) : 0;
  const roleCount = (r) => new Set(others.filter((o) => o.role === r).map((o) => o.id)).size;
  const stats = {
    tracks_total_raw: tracks.length, tracks_merged: nMerged, tracks_players: tracksOut.length,
    tracks_filtered: tracks.length - nMerged - tracksOut.length,
    players_team: { 0: perTeam[0], 1: perTeam[1] },
    avg_players_per_frame: r2(nPl / nFr), max_players_in_frame: maxSim, estimated_pct: r1((100 * nEst) / Math.max(1, nPl)),
    id_fragmentation: maxSim ? r2(tracksOut.length / maxSim) : null,
    unreliable_position_pct: r1((100 * unreliable) / Math.max(1, nPl)),
    avg_confidence: nPl ? Math.round((confSum / nPl) * 1000) / 1000 : 0,
    others: { statisch: roleCount('statisch'), buiten: roleCount('buiten'), voorwerp: roleCount('voorwerp') },
    ball_detection: null, actions: null,
  };
  if (maxSim && tracksOut.length > 1.8 * maxSim) warnings.push(`Er zijn ${tracksOut.length} nummers uitgedeeld voor maximaal ${maxSim} spelers tegelijk. De AI raakt spelers dus regelmatig kwijt en geeft ze later een nieuw nummer.`);
  if (s.maxPlayersPerTeam && Math.max(perTeam[0], perTeam[1]) > 2 * s.maxPlayersPerTeam) warnings.push('Er zijn veel meer nummers per team dan spelers op het veld horen te staan: waarschijnlijk kwijtgeraakte spelers die een nieuw nummer kregen.');
  if (nPl && unreliable / nPl > 0.3) warnings.push(`${stats.unreliable_position_pct}% van de posities is onbetrouwbaar (voeten buiten beeld of geen kalibratie) en wordt niet getoond.`);
  if (!tracksOut.length) warnings.push('Geen spelers gevonden. Controleer uitsnede, kalibratie en confidence-instellingen.');
  const nOthers = new Set(others.map((o) => o.id)).size;
  if (nOthers) warnings.push(`${nOthers} ${nOthers === 1 ? 'persoon is' : 'personen zijn'} niet als speler meegeteld (publiek, bank, scheidsrechter of een voorwerp).`);

  return {
    video: raw.video, processing: raw.processing,
    calibration: calUse ? { source: calUse.source, H: calUse.H, H0: calUse.H0, adjusted: calUse.adjusted, diag: calUse.diag || {}, warnings: calUse.source === 'auto' ? (calUse.diag?.warnings || []) : (calUse.warnings || []) } : null,
    tracks: tracksOut, others, frames: framesOut, stats, warnings,
    team_colors: s.teamColors, team_names: s.teamNames, crop, has_camera_track: hasCamAny,
    _debug: { ...dbg, idRole: [...idRole.entries()], net, teamsSep: ct.sepRatio, teamInfo, netTrace, netCmp, splits: [...splitMap], crossNet: !!ctx.crossNet, netConf1: ctx.netConf1, trackA: ctx.trackA ? [...ctx.trackA].map(([k, v]) => [k, Math.round(v * 100) / 100]) : null, idPos: [...idFeat.values()].map((f) => ({ id: f.id, n: f.n, role: idRole.get(f.id).role, tor: f.tor, pos: f.sm.filter((_, i) => i % 3 === 0).map((p) => [Math.round(p[0] * 100) / 100, Math.round(-p[1] * 100) / 100]) })), courtFrame },
  };
}
