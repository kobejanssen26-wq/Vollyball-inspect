// Bouwt het afspeelbare resultaat uit ruwe detecties (raw) + instellingen:
// camerastabilisatie → voetpunt → veldcoördinaten, ID-herkoppeling, filtering van niet-spelers, teams, gladstrijken,
// statistieken en waarschuwingen. Positie is null (niet verzonnen) als er geen kalibratie is of het voetpunt niet betrouwbaar is.
// Port van animation/builder.py — dezelfde stappen en drempels; golden-test tegen de Python-uitvoer op de demovideo.
import { median, apply3, mul3, I3, kmeans2, hexToLab, labToHex, percentile } from './util.js';
import { estimateAuto, AutoCalError, COURT_L, COURT_W } from './calib.js';
import { summarize, stitch, smoothPositions, hampel } from './stitching.js';
import { normalizeSettings } from './settings.js';

export const SMOOTH_SIGMA_S = 0.3;       // tijdsgladstrijking van de banen (seconden)
export const AUTO_EXTRA_MARGIN_M = 1.5;  // extra marge buiten het veld bij een geschat (niet door lijnen verankerd) veld

const r2 = (x) => Math.round(x * 100) / 100;
const r1 = (x) => Math.round(x * 10) / 10;

/** Matrix (3×3) van de handmatige correctie: draaien/spiegelen/schalen om het veldmidden, daarna verschuiven. */
export function adjustMatrix(a) {
  if (!a) return I3();
  const th = ((a.rotDeg || 0) * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const sx = (a.flipX ? -1 : 1) * (a.scale || 1), sy = (a.flipY ? -1 : 1) * (a.scale || 1);
  const m00 = c * sx, m01 = -s * sy, m10 = s * sx, m11 = c * sy;
  const cx = COURT_L / 2, cy = COURT_W / 2;
  return [m00, m01, cx - (m00 * cx + m01 * cy) + (a.dx || 0), m10, m11, cy - (m10 * cx + m11 * cy) + (a.dy || 0), 0, 0, 1];
}

export const isIdentityAdjust = (a) => !a || (!a.rotDeg && !a.flipX && !a.flipY && (a.scale || 1) === 1 && !a.dx && !a.dy);

/** Teamindeling op shirtkleur: k-means (2 groepen) of nearest-to-reference bij vaste shirtkleuren. Team 0 = donkerste groep.
 *  colors: Map id → Lab. Return {teams: Map id → 0|1, conf: Map id → 0..1}. */
export function assignTeams(colors, referenceHex = null) {
  const ids = [...colors.keys()];
  const teams = new Map(), conf = new Map();
  if (!ids.length) return { teams, conf };
  const X = ids.map((i) => colors.get(i));
  let centers;
  if (referenceHex && referenceHex.length >= 2) centers = referenceHex.slice(0, 2).map(hexToLab);
  else if (ids.length >= 2) centers = kmeans2(X);
  else { teams.set(ids[0], 0); conf.set(ids[0], 0); return { teams, conf }; }
  const dist = (p, c) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
  const sep = dist(centers[0], centers[1]) || 1;
  ids.forEach((id, i) => {
    const d0 = dist(X[i], centers[0]), d1 = dist(X[i], centers[1]);
    teams.set(id, d0 <= d1 ? 0 : 1);
    conf.set(id, Math.min(1, Math.max(0, Math.abs(d0 - d1) / sep)));
  });
  return { teams, conf };
}

const footPoint = (b) => [(b[0] + b[2]) / 2, b[3]];
const insideCourt = (c, margin) => c[0] >= -margin && c[0] <= COURT_L + margin && c[1] >= -margin && c[1] <= COURT_W + margin;

function clipped(box, W, H, crop) {
  const [x1, , x2, y2] = box;
  let c = y2 >= H - 2 || x1 <= 1 || x2 >= W - 1;
  if (crop) {
    const [cx0, cy0, cw, ch] = crop;
    c = c || y2 >= cy0 + ch - 2 || x1 <= cx0 + 1 || x2 >= cx0 + cw - 1;
  }
  return c;
}

// Afstand en snelheid zijn lastig uit posities die per beeld een halve meter kunnen schommelen (vooral bij verre spelers): opgeteld per beeld
// geeft dat honderden meters nepafstand. Daarom: extra gladstrijken, daarna stappen van ~0,5 s meten. Een sprong van >9 m/s tussen twee beelden
// (ID-wissel) knipt de baan in stukken.
export const STATS_SIGMA_S = 0.5, STATS_STEP_S = 0.5, STATS_GAP_S = 1.2, STATS_MAX_SPEED = 8.5, STATS_JUMP_SPEED = 9.0;

/** Afgelegde afstand (m) en snelheid die 95% van de tijd niet overschreden wordt (m/s); indicatief. ts: tijden, ps: [x, y] per tijd. */
export function trackDistance(ts, ps) {
  if (ts.length < 3) return [0, 0];
  let dist = 0;
  const sps = [];
  const segment = (a, b) => {                                   // indices [a, b)
    if (b - a < 3) return;
    const t = ts.slice(a, b), sm = smoothPositions(t, ps.slice(a, b), STATS_SIGMA_S);
    let k = 0;
    for (let j = 1; j < t.length; j++) {
      const dt = t[j] - t[k];
      if (dt < STATS_STEP_S - 1e-6) continue;
      if (dt <= STATS_GAP_S) {
        const step = Math.hypot(sm[j][0] - sm[k][0], sm[j][1] - sm[k][1]), sp = step / dt;
        if (sp < STATS_MAX_SPEED) { dist += step; sps.push(sp); }
      }
      k = j;
    }
    const tail = t[t.length - 1] - t[k];                          // restant aan het einde van het stuk meetellen
    if (k < t.length - 1 && tail >= STATS_STEP_S / 2) {
      const step = Math.hypot(sm[t.length - 1][0] - sm[k][0], sm[t.length - 1][1] - sm[k][1]), sp = step / tail;
      if (sp < STATS_MAX_SPEED) { dist += step; sps.push(sp); }
    }
  };
  let start = 0;
  for (let i = 1; i < ts.length; i++) {
    const dt = Math.max(ts[i] - ts[i - 1], 1e-3);
    if (Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]) / dt >= STATS_JUMP_SPEED) { segment(start, i); start = i; }
  }
  segment(start, ts.length);
  return [dist, sps.length ? percentile(sps, 95) : 0];
}

function resolveCalibration(dets, trackLen, s, W, H, crop, minFrames, warnings, preset) {
  if (preset) return preset;
  if (!s.autoCalibrate) return null;
  let sel = dets.filter((d) => trackLen.get(d.tid) >= Math.max(3, Math.floor(minFrames / 2)) && d.conf >= 0.4 && !clipped(d.box, W, H, crop));
  if (!sel.length) { warnings.push('Automatische veldschatting mislukt: geen bruikbare spelerdetecties.'); return null; }
  const step = Math.max(1, Math.floor(sel.length / 4000));
  if (step > 1) sel = sel.filter((_, i) => i % step === 0);
  try {
    const { H: Hc, diag } = estimateAuto(sel.map((d) => d.footR), sel.map((d) => d.headR), sel.map((d) => d.width), W, H,
      s.fovDeg, s.personHeightM, sel.map((d) => d.tid));
    return { source: 'auto', H: Hc, diag };
  } catch (e) {
    if (e instanceof AutoCalError) { warnings.push(`Automatische veldschatting mislukt: ${e.message}`); return null; }
    throw e;
  }
}

function calWarnings(cal) {
  if (cal.source === 'auto') {
    return ['Veld automatisch geschat uit de spelers (nauwkeurigheid grofweg ±1–2 m, de veldpositie en netlijn zijn een inschatting).', ...(cal.diag?.warnings || [])];
  }
  return cal.warnings || [];
}

/** Oriëntatiecontrole: de twee teams staan aan weerszijden van het net, dus het verschil tussen hun middelpunten ligt langs de
 *  lengteas van het veld (x). Ligt het duidelijk langs de breedte (y), dan staat het geschatte veld 90° gedraaid.
 *  Return 0, 90 of -90 (graden, om het veldmidden). Bewust voorzichtig: alleen bij een sterk en consistent signaal. */
export function teamAxisRotation(framesOut) {
  const dxs = [], dys = [], xs = [];
  for (const f of framesOut) {
    const g = [[], []];
    for (const p of f.players) if (p.court && p.in_play && (p.team === 0 || p.team === 1)) { g[p.team].push(p.court); xs.push(p.court[0]); }
    if (g[0].length < 2 || g[1].length < 2) continue;
    const c = g.map((a) => [a.reduce((t, q) => t + q[0], 0) / a.length, a.reduce((t, q) => t + q[1], 0) / a.length]);
    dxs.push(c[1][0] - c[0][0]); dys.push(c[1][1] - c[0][1]);
  }
  if (dxs.length < 8) return 0;
  const dx = median(dxs), dy = median(dys);
  const across = dxs.filter((x, i) => Math.abs(dys[i]) > 1.5 * Math.abs(x)).length / dxs.length;
  if (Math.hypot(dx, dy) < 3 || Math.abs(dy) < 2 * Math.abs(dx) || across < 0.75) return 0;
  // na het draaien wordt de huidige lengte-spreiding de breedte: die moet in een veld van 9 m (plus marge) passen
  if (percentile(xs, 95) - percentile(xs, 5) > 12) return 0;
  return dy < 0 ? 90 : -90;
}

/**
 * raw: {video:{width,height,…}, processing, frames:[{i,t,cam?,d:[[tid,x1,y1,x2,y2,conf,lab|null]…]}]}  (coördinaten in het volledige beeld)
 * settings: zie settings.js. preset: optioneel kant-en-klare kalibratie {source, H, diag} (beeld → veld).
 */
export function buildResult(raw, settings, preset = null) {
  const s = normalizeSettings(settings);
  const W = raw.video.width, H = raw.video.height;
  const crop = s.crop && s.crop.length === 4 ? s.crop : (raw.crop && raw.crop.length === 4 ? raw.crop : null);
  const warnings = [];
  const framesRaw = raw.frames;
  const nF = framesRaw.length;
  const hasCamAny = framesRaw.some((fr) => fr.cam);
  const nfail = raw.processing?.camera_tracking_failures;
  if (nfail && nfail > 0.1 * Math.max(1, nF)) warnings.push(`Camerabeweging kon in ${nfail} beelden niet gevolgd worden (weinig achtergrondstructuur?). Het bovenaanzicht kan daar afwijken.`);

  const fpsS = nF > 1 && framesRaw[nF - 1].t > framesRaw[0].t ? (nF - 1) / (framesRaw[nF - 1].t - framesRaw[0].t) : 1;
  const minFrames = s.minTrackFrames > 0 ? s.minTrackFrames : Math.max(3, Math.ceil(s.minTrackSeconds * fpsS - 1e-6));

  // 1) voet- en hoofdpunt per detectie in het (stabiele) referentiebeeld
  const dets = [];
  framesRaw.forEach((fr, fi) => {
    const cam = fr.cam || null;
    const toRef = (x, y) => (cam ? apply3(cam, x, y) : [x, y]);
    for (const [tid, x1, y1, x2, y2, conf, lab] of fr.d) {
      const box = [x1, y1, x2, y2];
      const f = footPoint(box);
      dets.push({ fi, tid, box, footR: toRef(f[0], f[1]), headR: toRef((x1 + x2) / 2, y1), width: x2 - x1, conf, lab });
    }
  });
  const trackLen = new Map();
  for (const d of dets) trackLen.set(d.tid, (trackLen.get(d.tid) || 0) + 1);

  // 2) kalibratie: kant-en-klaar (voorrang) of automatisch geschat; daarna de handmatige correctie
  const cal0 = resolveCalibration(dets, trackLen, s, W, H, crop, minFrames, warnings, preset);
  let cal = null;
  if (cal0) {
    const adj = isIdentityAdjust(s.courtAdjust) ? null : adjustMatrix(s.courtAdjust);
    cal = { ...cal0, H0: cal0.H, H: adj ? mul3(adj, cal0.H) : cal0.H, adjusted: !!adj };
    warnings.push(...calWarnings(cal));
    if (adj) warnings.push('Veldpositie handmatig gecorrigeerd (draaien/spiegelen/verschuiven).');
  } else warnings.push('Geen veldkalibratie: er zijn geen veldposities en geen filtering van publiek/bank mogelijk.');
  const margin = s.courtMarginM + (cal && cal.source === 'auto' ? AUTO_EXTRA_MARGIN_M : 0);

  // 3) per detectie: veldpositie, betrouwbaarheid
  const recs = [];
  for (const d of dets) {
    let court = null, inPlay = null;
    let pos = [d.footR[0] / Math.max(1, d.box[3] - d.box[1]), d.footR[1] / Math.max(1, d.box[3] - d.box[1])];   // zonder kalibratie: in lichaamslengtes
    if (cal) {
      const c = apply3(cal.H, d.footR[0], d.footR[1]);
      if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) { inPlay = insideCourt(c, margin); court = [r2(c[0]), r2(c[1])]; pos = c; }
      else { inPlay = false; }
    }
    const reliable = !!cal && court !== null && !clipped(d.box, W, H, crop);
    const foot = footPoint(d.box);
    recs.push({ fi: d.fi, id: d.tid, bbox: d.box.map((v) => Math.round(v * 10) / 10), conf: d.conf, foot: [r1(foot[0]), r1(foot[1])],
      court: reliable ? court : null, reliable, in_play: inPlay === null ? true : inPlay, _pos: pos, _lab: d.lab });
  }

  // 4) ID-herkoppeling (alleen kandidaten die op het veld horen)
  const byTrack = () => {
    const m = new Map();
    for (const r of recs) { if (!m.has(r.id)) m.set(r.id, []); m.get(r.id).push(r); }
    return m;
  };
  let framesByTrack = byTrack();
  const nTracksRaw = framesByTrack.size;
  const nIn = (rs) => rs.reduce((a, r) => a + (r.in_play ? 1 : 0), 0);
  const cand = [...framesByTrack.entries()].filter(([, rs]) => !cal || !s.filterOutsideCourt || nIn(rs) >= 0.5 * rs.length).map(([t]) => t);
  const summaries = cand.map((t) => {
    const rs = framesByTrack.get(t);
    const labs = rs.filter((r) => r._lab).map((r) => r._lab);
    const col = labs.length ? [0, 1, 2].map((k) => median(labs.map((l) => l[k]))) : null;
    return summarize(t, rs.map((r) => framesRaw[r.fi].t), rs.map((r) => r._pos), col);
  });
  const mapping = summaries.length > 1 ? stitch(summaries, cal ? 1.0 : 1.78) : {};
  const nMerged = summaries.length ? summaries.length - new Set(Object.values(mapping)).size : 0;
  if (summaries.length > 1) for (const r of recs) { const m = mapping[r.id]; if (m !== undefined) r.id = m; }
  framesByTrack = byTrack();

  // 5) welke tracks zijn spelers?
  const keep = new Set();
  for (const [t, rs] of framesByTrack) {
    if (rs.length < minFrames) continue;
    if (cal && s.filterOutsideCourt && nIn(rs) < 0.5 * rs.length) continue;
    keep.add(t);
  }

  // 6) teams
  const colors = new Map();
  for (const t of keep) {
    const labs = framesByTrack.get(t).filter((r) => r._lab).map((r) => r._lab);
    if (labs.length) colors.set(t, [0, 1, 2].map((k) => median(labs.map((l) => l[k]))));
  }
  const { teams, conf: teamConf } = assignTeams(colors, s.teamShirtColors && s.teamShirtColors.length >= 2 ? s.teamShirtColors : null);

  const framesOut = framesRaw.map((fr) => ({ t: fr.t, i: fr.i, players: [], ...(fr.cam ? { cam: fr.cam } : {}) }));
  for (const r of recs) {
    if (!keep.has(r.id)) continue;
    const fo = framesOut[r.fi];
    const { fi, _pos, _lab, ...rest } = r;
    fo.players.push({ ...rest, team: teams.has(r.id) ? teams.get(r.id) : -1 });
  }

  // 6b) staat het veld 90° gedraaid? (alleen bij een automatisch geschat veld, zonder kant-en-klare kalibratie)
  if (!preset && cal && cal0.source === 'auto' && s.autoOrient) {
    const rot = teamAxisRotation(framesOut);
    if (rot) {
      const note = `Het veld is automatisch ${Math.abs(rot)}° gedraaid: de twee teams staan elk aan een kant van het net.`;
      return buildResult(raw, settings, { source: 'auto', H: mul3(adjustMatrix({ rotDeg: rot }), cal0.H), diag: { ...cal0.diag, auto_rotated_deg: rot, warnings: [...(cal0.diag?.warnings || []), note] } });
    }
  }

  // 7) gladstrijken van de banen (voetjitter) + per speler: afstand/snelheid (indicatief)
  const where = new Map();
  framesOut.forEach((fr, fi) => { for (const p of fr.players) { if (!where.has(p.id)) where.set(p.id, []); where.get(p.id).push([fi, p]); } });
  const tracksOut = [];
  for (const t of [...keep].sort((a, b) => a - b)) {
    const items = where.get(t).filter(([, p]) => p.court !== null);
    let dist = 0, vmax = 0;
    if (items.length >= 3) {
      const ts = items.map(([fi]) => framesOut[fi].t);
      const sm = smoothPositions(ts, hampel(ts, items.map(([, p]) => p.court)), SMOOTH_SIGMA_S);
      items.forEach(([, p], k) => { p.court = [r2(sm[k][0]), r2(sm[k][1])]; });
      [dist, vmax] = trackDistance(ts, sm);
    }
    tracksOut.push({ id: t, team: teams.has(t) ? teams.get(t) : -1, team_confidence: r2(teamConf.get(t) || 0), frames: framesByTrack.get(t).length,
      shirt_hex: colors.has(t) ? labToHex(colors.get(t)) : null, first_t: framesOut[where.get(t)[0][0]].t, distance_m: r1(dist), max_speed_ms: r1(vmax) });
  }

  // 8) statistieken + waarschuwingen
  const nFr = Math.max(1, framesOut.length);
  const counts = framesOut.map((f) => f.players.length);
  const perTeam = { 0: tracksOut.filter((t) => t.team === 0).length, 1: tracksOut.filter((t) => t.team === 1).length };
  const nPl = counts.reduce((a, b) => a + b, 0);
  let unreliable = 0, confSum = 0;
  for (const f of framesOut) for (const p of f.players) { if (!p.reliable) unreliable++; confSum += p.conf; }
  const maxSim = counts.length ? Math.max(...counts) : 0;
  const stats = {
    tracks_total_raw: nTracksRaw, tracks_merged: nMerged, tracks_players: tracksOut.length,
    tracks_filtered: nTracksRaw - nMerged - tracksOut.length,
    players_team: { 0: perTeam[0], 1: perTeam[1] },
    avg_players_per_frame: r2(nPl / nFr), max_players_in_frame: maxSim,
    id_fragmentation: maxSim ? r2(tracksOut.length / maxSim) : null,
    unreliable_position_pct: r1((100 * unreliable) / Math.max(1, nPl)),
    avg_confidence: nPl ? Math.round((confSum / nPl) * 1000) / 1000 : 0,
    ball_detection: null, actions: null,
  };
  if (maxSim && tracksOut.length > 1.8 * maxSim) warnings.push(`Er zijn ${tracksOut.length} nummers uitgedeeld voor maximaal ${maxSim} spelers tegelijk. De AI raakt spelers dus regelmatig kwijt en geeft ze later een nieuw nummer.`);
  if (s.maxPlayersPerTeam && Math.max(perTeam[0], perTeam[1]) > 2 * s.maxPlayersPerTeam) warnings.push('Er zijn veel meer nummers per team dan spelers op het veld horen te staan: waarschijnlijk publiek, reserves of kwijtgeraakte spelers.');
  if (nPl && unreliable / nPl > 0.3) warnings.push(`${stats.unreliable_position_pct}% van de posities is onbetrouwbaar (voeten buiten beeld of geen kalibratie) en wordt niet getoond.`);
  if (!tracksOut.length) warnings.push('Geen spelers gevonden. Controleer uitsnede, kalibratie en confidence-instellingen.');
  if (tracksOut.filter((t) => t.team_confidence < 0.15).length > 0.3 * Math.max(1, tracksOut.length)) warnings.push('Teamindeling is onzeker voor veel spelers (shirtkleuren lijken op elkaar). Stel vaste shirtkleuren in.');

  return {
    video: raw.video, processing: raw.processing,
    calibration: cal ? { source: cal.source, H: cal.H, H0: cal.H0, adjusted: cal.adjusted, diag: cal.diag || {}, warnings: calWarnings(cal) } : null,
    tracks: tracksOut, frames: framesOut, stats, warnings,
    team_colors: s.teamColors, team_names: s.teamNames, crop, has_camera_track: hasCamAny,
  };
}
