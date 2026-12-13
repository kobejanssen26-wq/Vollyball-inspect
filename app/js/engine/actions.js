// Bewegingen herkennen uit de houdingen (pose) van de spelers: smash, blok, service, set.
// Alles is regelgebaseerd en meet wat te zien is: handen boven het hoofd, sprong, snelheid van de arm, afstand tot het net.
// Opvangen/pass wordt bewust niet herkend: een laag/gebogen houding lijkt op beeld te veel op 'klaarstaan' en lopen; dat vraagt de bal.
// Elke gebeurtenis krijgt een zekerheid (0–1); wat te onzeker is, wordt niet getoond. Zonder bal kan de AI niet zien of een
// aanraking écht plaatsvond; het gaat dus om bewegingen die bij die handelingen horen ("lijkt op een smash").
import { median, percentile } from './util.js';
import { smoothPositions } from './stitching.js';

export const KP = { nose: 0, leye: 1, reye: 2, lear: 3, rear: 4, lsho: 5, rsho: 6, lelb: 7, relb: 8, lwri: 9, rwri: 10, lhip: 11, rhip: 12, lkne: 13, rkne: 14, lank: 15, rank: 16 };
export const ACTION_LABEL = { smash: 'SMASH', blok: 'BLOK', service: 'SERVICE', set: 'SET' };
export const ACTION_COLOR = { smash: '#ff5d5d', blok: '#a78bfa', service: '#fbbf24', set: '#4ade80' };

const MIN_S = 0.3;
const UP_MIN = 0.1;                                              // pols minstens zoveel lichaamslengtes boven het hoofd = 'arm omhoog'
const BOTH_MIN = -0.03;                                          // beide polsen minstens zo hoog (t.o.v. het hoofd) = handen bij het voorhoofd
const MAX_ARM_S = 1.5;                                           // langer dan dit is het geen handeling maar een staande houding                                              // keypoint-zekerheid waaronder een punt niet gebruikt wordt
const kpAt = (ser, i, j) => { const o = (i * 17 + j) * 3; return [ser.kp[o], ser.kp[o + 1], ser.kp[o + 2]]; };

/**
 * Houdingsreeksen per speler. pose: {frames: {k: {di: [x,y,s × 17]}}} in bronpixels van het volledige beeld.
 * Return Map id → {id, team, n, ts, fi, kp (Float32Array n×17×3, glad, in het referentiebeeld), scale (px, lichaamslengte per beeld), court, box}.
 */
export function buildPoseSeries(result, pose, { sigmaS = 0.09 } = {}) {
  const per = new Map();
  result.frames.forEach((fr, k) => {
    const pf = pose.frames[fr.i ?? k];
    if (!pf) return;
    for (const p of fr.players) {
      if (p.est || p.di == null) continue;
      const raw = pf[p.di];
      if (!raw) continue;
      let a = per.get(p.id);
      if (!a) { a = { id: p.id, team: p.team, ts: [], fi: [], kp: [], box: [], court: [], raw: [] }; per.set(p.id, a); }
      const cam = fr.cam;
      const tx = cam ? cam[2] : 0, ty = cam ? cam[5] : 0;           // camerabeweging is een verschuiving (stabilizer)
      const row = new Array(51);
      for (let j = 0; j < 17; j++) { row[j * 3] = raw[j * 3] + tx; row[j * 3 + 1] = raw[j * 3 + 1] + ty; row[j * 3 + 2] = raw[j * 3 + 2]; }
      a.ts.push(fr.t); a.fi.push(k); a.kp.push(row); a.box.push([p.bbox[0] + tx, p.bbox[1] + ty, p.bbox[2] + tx, p.bbox[3] + ty]); a.court.push(p.court || null);
    }
  });
  const out = new Map();
  for (const a of per.values()) {
    const n = a.ts.length;
    if (n < 3) continue;
    const kp = new Float32Array(n * 51);
    // zachtjes gladstrijken per punt, gewogen met de zekerheid; punten met te lage zekerheid worden uit de omgeving ingevuld
    for (let j = 0; j < 17; j++) {
      const ok = a.kp.map((r) => r[j * 3 + 2] >= MIN_S);
      for (let i = 0; i < n; i++) {
        let sw = 0, sx = 0, sy = 0, smax = 0;
        for (let q = i; q >= 0 && a.ts[i] - a.ts[q] <= 3 * sigmaS; q--) { if (!ok[q]) continue; const w = Math.exp(-0.5 * ((a.ts[i] - a.ts[q]) / sigmaS) ** 2) * a.kp[q][j * 3 + 2]; sw += w; sx += w * a.kp[q][j * 3]; sy += w * a.kp[q][j * 3 + 1]; smax = Math.max(smax, a.kp[q][j * 3 + 2]); }
        for (let q = i + 1; q < n && a.ts[q] - a.ts[i] <= 3 * sigmaS; q++) { if (!ok[q]) continue; const w = Math.exp(-0.5 * ((a.ts[q] - a.ts[i]) / sigmaS) ** 2) * a.kp[q][j * 3 + 2]; sw += w; sx += w * a.kp[q][j * 3]; sy += w * a.kp[q][j * 3 + 1]; smax = Math.max(smax, a.kp[q][j * 3 + 2]); }
        const o = (i * 17 + j) * 3;
        if (sw > 0) { kp[o] = sx / sw; kp[o + 1] = sy / sw; kp[o + 2] = ok[i] ? a.kp[i][j * 3 + 2] : Math.min(a.kp[i][j * 3 + 2], 0.5 * smax); }
        else { kp[o] = a.kp[i][j * 3]; kp[o + 1] = a.kp[i][j * 3 + 1]; kp[o + 2] = 0; }
      }
    }
    // lichaamslengte in pixels: mediaan van de vakhoogte, lokaal (±1 s) om diepteverschil te volgen; de vak bovenkant stijgt bij opgestoken armen,
    // daarom de mediaan over een venster in plaats van het momentane vak
    const hs = a.box.map((b) => b[3] - b[1]);
    const scale = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const w = [];
      for (let q = 0; q < n; q++) if (Math.abs(a.ts[q] - a.ts[i]) <= 1.0) w.push(hs[q]);
      scale[i] = percentile(w, 60);
    }
    out.set(a.id, { id: a.id, team: a.team, n, ts: a.ts, fi: a.fi, kp, scale, court: a.court, box: a.box });
  }
  return out;
}

/** Kenmerken per beeld voor één speler (alles in lichaamslengtes, omhoog is positief). */
export function poseFeatures(ser) {
  const n = ser.n, f = { headY: new Float32Array(n), wristUp: [new Float32Array(n), new Float32Array(n)], wristShoulder: [new Float32Array(n), new Float32Array(n)],
    elbow: [new Float32Array(n), new Float32Array(n)], knee: new Float32Array(n), jump: new Float32Array(n), wristGap: new Float32Array(n), ankleY: new Float32Array(n),
    wristSpeed: [new Float32Array(n), new Float32Array(n)], ok: new Uint8Array(n), lean: new Float32Array(n), hipY: new Float32Array(n), shoY: new Float32Array(n) };
  const ang = (a, b, c) => { const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]]; const d = Math.hypot(...v1) * Math.hypot(...v2); return d < 1e-6 ? 180 : (Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / d))) * 180) / Math.PI; };
  const ankles = [];
  for (let i = 0; i < n; i++) {
    const S = ser.scale[i] || 1;
    const P = (j) => kpAt(ser, i, j);
    const head = [KP.nose, KP.leye, KP.reye, KP.lear, KP.rear].map(P).filter((p) => p[2] >= MIN_S);
    const sho = [KP.lsho, KP.rsho].map(P), hip = [KP.lhip, KP.rhip].map(P), ank = [KP.lank, KP.rank].map(P);
    const shoOk = sho.filter((p) => p[2] >= MIN_S), hipOk = hip.filter((p) => p[2] >= MIN_S), ankOk = ank.filter((p) => p[2] >= MIN_S);
    f.ok[i] = head.length && shoOk.length && hipOk.length ? 1 : 0;
    const hy = head.length ? head.reduce((s, p) => s + p[1], 0) / head.length : ser.box[i][1] + 0.08 * S;
    const sy = shoOk.length ? shoOk.reduce((s, p) => s + p[1], 0) / shoOk.length : hy + 0.15 * S;
    const py = hipOk.length ? hipOk.reduce((s, p) => s + p[1], 0) / hipOk.length : sy + 0.3 * S;
    f.headY[i] = hy; f.hipY[i] = py; f.shoY[i] = sy;
    for (let side = 0; side < 2; side++) {
      const w = P(side ? KP.rwri : KP.lwri), e = P(side ? KP.relb : KP.lelb), s = P(side ? KP.rsho : KP.lsho);
      const good = w[2] >= MIN_S;
      f.wristUp[side][i] = good ? (hy - w[1]) / S : -1;
      f.wristShoulder[side][i] = good ? (sy - w[1]) / S : -1;
      f.elbow[side][i] = good && e[2] >= MIN_S && s[2] >= MIN_S ? ang(s, e, w) : 90;
    }
    const lw = P(KP.lwri), rw = P(KP.rwri);
    f.wristGap[i] = lw[2] >= MIN_S && rw[2] >= MIN_S ? Math.hypot(lw[0] - rw[0], lw[1] - rw[1]) / S : 9;
    const kn = [[KP.lhip, KP.lkne, KP.lank], [KP.rhip, KP.rkne, KP.rank]].map((t) => { const q = t.map(P); return q.every((p) => p[2] >= MIN_S) ? ang(q[0], q[1], q[2]) : null; }).filter((v) => v !== null);
    f.knee[i] = kn.length ? Math.min(...kn) : 170;
    // enkelhoogte: laagste (grootste y) goed gezien enkel, anders onderkant van het vak
    f.ankleY[i] = ankOk.length ? Math.max(...ankOk.map((p) => p[1])) : ser.box[i][3];
    ankles.push(f.ankleY[i]);
    f.lean[i] = shoOk.length && hipOk.length ? Math.atan2(shoOk.reduce((s, p) => s + p[0], 0) / shoOk.length - hipOk.reduce((s, p) => s + p[0], 0) / hipOk.length, py - sy) * 180 / Math.PI : 0;
  }
  // sprong: hoeveel de enkels boven de 'grondstand' van dat moment komen (80e percentiel van de enkelhoogte in een venster van ±0.7 s)
  for (let i = 0; i < n; i++) {
    const w = [];
    for (let q = 0; q < n; q++) if (Math.abs(ser.ts[q] - ser.ts[i]) <= 0.7) w.push(ankles[q]);
    const base = percentile(w, 80);
    f.jump[i] = Math.max(0, (base - ankles[i]) / (ser.scale[i] || 1)) * 1.75;          // meters
  }
  // polssnelheid in lichaamslengtes per seconde
  for (let side = 0; side < 2; side++) {
    for (let i = 1; i < n; i++) {
      const dt = ser.ts[i] - ser.ts[i - 1];
      if (dt <= 0 || dt > 0.3) continue;
      const a = kpAt(ser, i - 1, side ? KP.rwri : KP.lwri), b = kpAt(ser, i, side ? KP.rwri : KP.lwri);
      if (a[2] < MIN_S || b[2] < MIN_S) continue;
      f.wristSpeed[side][i] = Math.hypot(b[0] - a[0], b[1] - a[1]) / (ser.scale[i] || 1) / dt;
    }
  }
  return f;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const ramp = (v, a, b) => clamp01((v - a) / (b - a));                // 0 bij a, 1 bij b

/**
 * Zoekt bewegingen in de houdingen. result: uitvoer van buildResult (frames[].players met di, court, team); pose: zie buildPoseSeries.
 * opts.netX: x van het net in veldcoördinaten (standaard 9).
 * Return { events: [{id, team, type, t, t0, t1, conf, court:[x,y]|null, jump_m, ...}], series }.
 */
export function detectActions(result, pose, { netX = 9, minConf = 0.4, sigmaS = 0.04 } = {}) {
  const series = buildPoseSeries(result, pose, { sigmaS });          // nauwelijks gladstrijken: een armzwaai duurt maar een paar beelden
  const events = [];
  const debug = [];
  const episodes = (flag, ts, gapS) => {
    const out = [];
    let i0 = -1, last = -1;
    for (let i = 0; i < flag.length; i++) {
      if (flag[i]) { if (i0 < 0) i0 = i; last = i; }
      else if (i0 >= 0 && ts[i] - ts[last] > gapS) { out.push([i0, last]); i0 = -1; }
    }
    if (i0 >= 0) out.push([i0, last]);
    return out;
  };
  for (const ser of series.values()) {
    if (ser.n < 6) continue;
    const f = poseFeatures(ser);
    const n = ser.n;
    const courtAt = (i) => ser.court[i] || null;
    const netDist = (i) => { const c = courtAt(i); return c ? Math.abs(c[0] - netX) : null; };
    const endDist = (i) => { const c = courtAt(i); return c ? (c[0] < netX ? c[0] : 2 * netX - c[0]) : null; };   // afstand tot de eigen achterlijn (negatief: erachter)
    const hi = new Float32Array(n);                                        // hoogste pols boven het hoofd (lichaamslengtes)
    for (let i = 0; i < n; i++) hi[i] = Math.max(f.wristUp[0][i], f.wristUp[1][i]);
    // ---- 1) armen omhoog: een stuk waarin een pols duidelijk boven het hoofd komt, nadat de armen eerst lager waren
    const up = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const lo = Math.min(f.wristUp[0][i], f.wristUp[1][i]);
      // één pols duidelijk boven het hoofd, of allebei de handen ongeveer op voorhoofdshoogte of hoger en dicht bij elkaar (set)
      up[i] = f.ok[i] && (hi[i] > UP_MIN || (lo > BOTH_MIN && f.wristGap[i] < 0.5)) ? 1 : 0;
    }
    for (const [a, b] of episodes(up, ser.ts, 0.2)) {
      const lo = Math.max(0, a - 2), hiI = Math.min(n - 1, b + 2);
      let pk = a, pv = -9;
      for (let i = a; i <= b; i++) if (hi[i] > pv) { pv = hi[i]; pk = i; }
      const side = f.wristUp[1][pk] > f.wristUp[0][pk] ? 1 : 0;
      // hoeveel de arm omhoog ging: piek min het laagste punt in de 0.8 s ervoor (een arm die al lang omhoog staat is geen handeling)
      let before = pv;
      for (let i = a - 1; i >= 0 && ser.ts[a] - ser.ts[i] <= 0.8; i--) before = Math.min(before, hi[i]);
      const rise = pv - before;
      let both = 0, tot = 0, jump = 0, spd = 0, gapMin = 9, kneeMin = 180;
      for (let i = lo; i <= hiI; i++) {
        jump = Math.max(jump, f.jump[i]); spd = Math.max(spd, f.wristSpeed[side][i]); gapMin = Math.min(gapMin, f.wristGap[i]); kneeMin = Math.min(kneeMin, f.knee[i]);
      }
      for (let i = a; i <= b; i++) { tot++; if (f.wristUp[0][i] > 0.03 && f.wristUp[1][i] > 0.03) both++; }          // alleen binnen het stuk zelf
      const bothFrac = both / tot, dur = ser.ts[b] - ser.ts[a] + 0.12;
      const nd = netDist(pk), ed = endDist(pk), el = Math.max(f.elbow[side][pk], 0);
      // zekerheid per soort
      const near = nd == null ? 0.5 : 1 - ramp(nd, 1.8, 3.6);                 // dicht bij het net
      const back = ed == null ? 0.4 : 1 - ramp(ed, 1.2, 3.5);                   // dicht bij de achterlijn
      const air = ramp(jump, 0.12, 0.38);
      const straight = ramp(el, 120, 165);
      const motion = ramp(rise, 0.12, 0.35);                                   // duidelijke beweging omhoog
      const score = {
        blok: 0.32 * ramp(bothFrac, 0.35, 0.8) + 0.3 * near + 0.16 * air + 0.1 * straight + 0.06 * (1 - ramp(spd, 2.0, 4.5)) + 0.06 * motion,
        smash: 0.3 * air + 0.24 * ramp(spd, 1.6, 4.0) + 0.12 * (1 - ramp(bothFrac, 0.35, 0.8)) + 0.12 * (nd == null ? 0.4 : 1 - ramp(nd, 3.5, 7.5)) + 0.1 * ramp(pv, 0.15, 0.5) + 0.12 * motion,
        service: 0.38 * back + 0.2 * ramp(spd, 1.2, 3.5) + 0.16 * ramp(pv, 0.12, 0.45) + 0.1 * (1 - ramp(bothFrac, 0.4, 0.8)) + 0.08 * (nd == null ? 0.4 : ramp(nd, 5, 9)) + 0.08 * motion,
        set: 0.28 * ramp(bothFrac, 0.5, 0.9) + 0.22 * (1 - air) + 0.16 * ramp(0.45 - gapMin, 0, 0.2) + 0.12 * (1 - ramp(spd, 1.0, 2.5)) + 0.1 * (1 - ramp(pv, 0.25, 0.5)) + 0.12 * motion,
      };
      let best = null;
      for (const [k, v] of Object.entries(score)) if (!best || v > best[1]) best = [k, v];
      const second = Object.values(score).sort((x, y) => y - x)[1];
      let conf = clamp01(best[1] * (0.75 + 0.5 * Math.min(1, (best[1] - second) / 0.2)));
      // stilstaande/lange armen-omhoog en kleine bewegingen zijn geen handeling
      if (dur > MAX_ARM_S) conf *= 0.3;
      if (rise < 0.1) conf *= 0.4;
      const c = courtAt(pk);
      debug.push({ id: ser.id, t: ser.ts[pk], score, bothFrac, jump, spd, nd, ed, pv, dur, rise, conf });
      if (conf >= minConf) events.push({ id: ser.id, team: ser.team, type: best[0], t: ser.ts[pk], t0: ser.ts[a], t1: ser.ts[b], conf: Math.round(conf * 100) / 100, court: c, jump_m: Math.round(jump * 100) / 100, arm: side });
    }
  }
  // ---- 2) dubbele meldingen (zelfde beweging onder twee nummers, of kort na elkaar) samenvoegen: de zekerste blijft
  events.sort((x, y) => y.conf - x.conf);
  const kept = [];
  for (const e of events) {
    const dup = kept.find((k) => Math.abs(k.t - e.t) < 0.5 && (k.id === e.id || (k.team === e.team && (!k.court || !e.court || Math.hypot(k.court[0] - e.court[0], k.court[1] - e.court[1]) < 2.0))));
    if (!dup) kept.push(e);
  }
  kept.sort((x, y) => x.t - y.t);
  return { events: kept, series, debug };
}

export { median };
