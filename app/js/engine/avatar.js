// Van houdingen (punten in beeldpixels) naar een figuur in meters: per speler en moment 17 gewrichten als (zijwaarts, omhoog) ten
// opzichte van de heupen boven de voeten. De 3D-weergave plaatst dat figuur op de plek van de speler op het veld.
// Er wordt niets verzonnen over diepte: het figuur is zo plat als het beeld (zoals de camera de speler zag). Gewrichten die de AI
// niet zeker ziet, krijgen een rustige standaardstand ten opzichte van het gewricht erboven.
import { buildPoseSeries, KP } from './actions.js';
import { percentile } from './util.js';

export const BODY_M = 1.78;                                 // lengte van een speler (m), hoofd tot teen, waarmee de beeldschaal wordt omgerekend
const MIN_S = 0.3;

// ouder → kind met een bovengrens voor de lengte (m): foutieve punten die te ver weg staan worden teruggetrokken
export const LIMBS = [[KP.lsho, KP.lelb, 0.33], [KP.lelb, KP.lwri, 0.32], [KP.rsho, KP.relb, 0.33], [KP.relb, KP.rwri, 0.32],
  [KP.lhip, KP.lkne, 0.5], [KP.lkne, KP.lank, 0.5], [KP.rhip, KP.rkne, 0.5], [KP.rkne, KP.rank, 0.5]];

// standaardstand (m): [zijwaarts, omhoog] van de voeten af; links = negatief
export const REST = [
  [0, 1.64], [-0.03, 1.67], [0.03, 1.67], [-0.08, 1.64], [0.08, 1.64], [-0.19, 1.45], [0.19, 1.45], [-0.22, 1.19], [0.22, 1.19],
  [-0.21, 0.95], [0.21, 0.95], [-0.1, 0.97], [0.1, 0.97], [-0.11, 0.52], [0.11, 0.52], [-0.11, 0.06], [0.11, 0.06],
];

// plek van een gewricht als het zelf niet te zien is: [ouder, zijwaarts, omhoog] t.o.v. de ouder
const FALLBACK = { [KP.lelb]: [KP.lsho, -0.03, -0.27], [KP.lwri]: [KP.lelb, 0, -0.26], [KP.relb]: [KP.rsho, 0.03, -0.27], [KP.rwri]: [KP.relb, 0, -0.26],
  [KP.lkne]: [KP.lhip, 0, -0.44], [KP.lank]: [KP.lkne, 0, -0.44], [KP.rkne]: [KP.rhip, 0, -0.44], [KP.rank]: [KP.rkne, 0, -0.44] };

/** Figuur in rust, op ware grootte: {lat, up, conf} (Float32Array × 17). */
export function restFigure() {
  const f = { lat: new Float32Array(17), up: new Float32Array(17), conf: new Float32Array(17), jump: 0 };
  REST.forEach((p, j) => { f.lat[j] = p[0]; f.up[j] = p[1]; f.conf[j] = 0; });
  return f;
}

/** Houdt de ledematen binnen een redelijke lengte en vult onzekere gewrichten in. Verandert f ter plekke. */
export function tidyFigure(f) {
  for (const j of [KP.lsho, KP.rsho, KP.lhip, KP.rhip, KP.nose, KP.lear, KP.rear, KP.leye, KP.reye]) if (f.conf[j] < MIN_S) { f.lat[j] = REST[j][0]; f.up[j] = REST[j][1]; }
  for (const [p, c, len] of LIMBS) {
    if (f.conf[c] < MIN_S) {
      const [pp, dl, du] = FALLBACK[c];
      f.lat[c] = f.lat[pp] + dl; f.up[c] = f.up[pp] + du;
      continue;
    }
    const dx = f.lat[c] - f.lat[p], dy = f.up[c] - f.up[p], d = Math.hypot(dx, dy);
    if (d > len * 1.15) { const k = (len * 1.15) / d; f.lat[c] = f.lat[p] + dx * k; f.up[c] = f.up[p] + dy * k; }
  }
  return f;
}

/**
 * Bouwt de figuren uit een resultaat en de houdingen (zie actions.js: buildPoseSeries).
 * Return Map id → {id, team, n, ts, lat, up, conf (n×17), jump (n, m)}.
 */
export function buildAvatars(result, pose, series = null) {
  series = series || buildPoseSeries(result, pose);
  const out = new Map();
  for (const ser of series.values()) {
    const n = ser.n;
    const lat = new Float32Array(n * 17), up = new Float32Array(n * 17), conf = new Float32Array(n * 17), jump = new Float32Array(n);
    // vloerniveau: onderkant van het vak, 80e percentiel in een venster van ±0.7 s (tijdens een sprong is de onderkant omhoog)
    const bottoms = ser.box.map((b) => b[3]);
    for (let i = 0; i < n; i++) {
      const S = ser.scale[i] || 1, m = BODY_M / S;
      const w = [];
      for (let q = 0; q < n; q++) if (Math.abs(ser.ts[q] - ser.ts[i]) <= 0.7) w.push(bottoms[q]);
      const floorY = percentile(w, 80);
      const P = (j) => [ser.kp[(i * 17 + j) * 3], ser.kp[(i * 17 + j) * 3 + 1], ser.kp[(i * 17 + j) * 3 + 2]];
      const lh = P(KP.lhip), rh = P(KP.rhip), ls = P(KP.lsho), rs = P(KP.rsho);
      const cxBox = (ser.box[i][0] + ser.box[i][2]) / 2;
      const hipX = lh[2] >= MIN_S && rh[2] >= MIN_S ? (lh[0] + rh[0]) / 2 : ls[2] >= MIN_S && rs[2] >= MIN_S ? (ls[0] + rs[0]) / 2 : cxBox;
      for (let j = 0; j < 17; j++) {
        const p = P(j);
        lat[i * 17 + j] = (p[0] - hipX) * m;
        up[i * 17 + j] = (floorY - p[1]) * m;
        conf[i * 17 + j] = p[2];
      }
      const ank = [P(KP.lank), P(KP.rank)].filter((p) => p[2] >= MIN_S);
      jump[i] = ank.length ? Math.max(0, (floorY - Math.max(...ank.map((p) => p[1]))) * m - REST[KP.lank][1]) : 0;   // de enkel zit al 6 cm boven de zool
    }
    out.set(ser.id, { id: ser.id, team: ser.team, n, ts: ser.ts, lat, up, conf, jump });
  }
  return out;
}

const upper = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m + 1; else hi = m; } return lo; };

/** Figuur van een speler op tijdstip t (interpolatie tussen twee metingen), of null als er rond t geen houding gemeten is. */
export function figureAt(av, t, { tol = 0.3, maxGap = 0.5 } = {}) {
  const n = av.n, ts = av.ts;
  if (!n) return null;
  const i = upper(ts, t) - 1;
  let a, b, w;
  if (i < 0) { if (ts[0] - t > tol) return null; a = b = 0; w = 0; }
  else if (i >= n - 1) { if (t - ts[n - 1] > tol) return null; a = b = n - 1; w = 0; }
  else {
    const gap = ts[i + 1] - ts[i];
    if (gap > maxGap) { if (t - ts[i] <= tol) { a = b = i; w = 0; } else if (ts[i + 1] - t <= tol) { a = b = i + 1; w = 0; } else return null; }
    else { a = i; b = i + 1; w = (t - ts[i]) / gap; }
  }
  const f = { lat: new Float32Array(17), up: new Float32Array(17), conf: new Float32Array(17), jump: av.jump[a] + (av.jump[b] - av.jump[a]) * w };
  for (let j = 0; j < 17; j++) {
    const oa = a * 17 + j, ob = b * 17 + j;
    f.lat[j] = av.lat[oa] + (av.lat[ob] - av.lat[oa]) * w;
    f.up[j] = av.up[oa] + (av.up[ob] - av.up[oa]) * w;
    f.conf[j] = Math.min(av.conf[oa], av.conf[ob]);
  }
  return tidyFigure(f);
}
