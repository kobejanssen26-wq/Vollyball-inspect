// Automatische veldschatting ZONDER aangeklikte punten (pedestrian self-calibration). Port van court_calibration/auto.py;
// houd de constanten en stappen gelijk (er is een golden-test tegen de Python-versie).
//
// Idee: spelers zijn ongeveer even lang. Voor een pinhole-camera op hoogte h, kanteling θ (neerwaarts, geen roll) en bekend
// brandpunt f volgt uit de VOET van een persoon een positie op het grondvlak; het HOOFD moet dan op een bepaalde beeldrij
// terechtkomen. Het verschil met de gemeten bovenrand van de box is de residu. We zoeken (θ, h) die die residuen robuust
// (Cauchy) minimaliseren — dat negeert zittend publiek, scheidsrechters en foute boxen automatisch.
// Daarna wordt het grondvlak georiënteerd op het veld (lengteas = hoofdas van de spelerswolk, midden = mediaan ≈ net).
// Dit is een SCHATTING. Bij te weinig of te slechte data volgt een AutoCalError met uitleg: er wordt niets verzonnen.
import { median, percentile, rng, std, principalAxis2, mul3 } from './util.js';

export const COURT_L = 18.0, COURT_W = 9.0;

export class AutoCalError extends Error {}

const SIGMA_REL = 0.05;                 // verwachte relatieve fout op de spelerslengte in beeld
const PRIOR_H = 2.5, PRIOR_H_SIGMA = 0.9;
const PRIOR_T = (10 * Math.PI) / 180, PRIOR_T_SIGMA = (12 * Math.PI) / 180;
const PRIOR_WEIGHT = 25.0;              // = gewicht van ~25 spelerswaarnemingen
const RAD = Math.PI / 180;

const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));

/** Kostenraster over (θ-lijst × h-lijst). u, v: voetpixels; vt: gemeten bovenrand; ph: gemeten lengte in px. */
function costGrid(thetas, hs, u, v, vt, ph, f, cx, cy, hp) {
  const N = u.length, K = hs.length;
  const xs = new Float64Array(N), ys = new Float64Array(N);
  for (let n = 0; n < N; n++) { xs[n] = (u[n] - cx) / f; ys[n] = (v[n] - cy) / f; }
  const out = [];
  const lnPriorH = Math.log(PRIOR_H);
  for (const th of thetas) {
    const c = Math.cos(th), s = Math.sin(th);
    // per waarneming: p, q (onafhankelijk van h) en of de voetstraal de grond raakt
    const P = new Float64Array(N), Q = new Float64Array(N), bad = new Uint8Array(N);
    for (let n = 0; n < N; n++) {
      let den = ys[n] * c + s;
      if (den <= 1e-6) { bad[n] = 1; den = 1e-6; }
      const b = (c - ys[n] * s) / den;        // Z/h
      P[n] = c - b * s;
      Q[n] = s + b * c;
    }
    const row = new Float64Array(K);
    const priorT = ((th - PRIOR_T) / PRIOR_T_SIGMA) ** 2;
    for (let k = 0; k < K; k++) {
      const h = hs[k];
      let acc = 0;
      for (let n = 0; n < N; n++) {
        let r;
        if (bad[n]) r = 20.0;
        else {
          const yc = h * P[n] - hp * c;
          let zc = h * Q[n] - hp * s;
          if (Math.abs(zc) < 1e-6) zc = 1e-6;
          const vp = cy + (f * yc) / zc;
          r = (vp - vt[n]) / ph[n] / SIGMA_REL;
        }
        acc += Math.log1p(r * r);
      }
      acc += PRIOR_WEIGHT * 0.5 * (((Math.log(h) - lnPriorH) / PRIOR_H_SIGMA) ** 2 + priorT);
      row[k] = acc;
    }
    out.push(row);
  }
  return out;
}

function argmin2(grid) {
  let bi = 0, bj = 0, bv = Infinity;
  for (let i = 0; i < grid.length; i++) for (let j = 0; j < grid[i].length; j++) if (grid[i][j] < bv) { bv = grid[i][j]; bi = i; bj = j; }
  return [bi, bj, bv];
}

/** Robuuste schatting van (kanteling θ, camerahoogte h). feet/heads: arrays van [x, y]. Return {theta, h, cost}. */
export function fitPose(feet, heads, f, cx, cy, hp, thRange = [-6 * RAD, 60 * RAD], hRange = [0.7, 30.0]) {
  const u = feet.map((p) => p[0]), v = feet.map((p) => p[1]);
  const vt = heads.map((p) => p[1]);
  const ph = v.map((y, i) => Math.max(y - vt[i], 1.0));
  const thetas = linspace(thRange[0], thRange[1], 34);
  const lh = linspace(Math.log(hRange[0]), Math.log(hRange[1]), 44);
  const hs = lh.map(Math.exp);
  const grid = costGrid(thetas, hs, u, v, vt, ph, f, cx, cy, hp);
  let [i, j, best] = argmin2(grid);
  let th = thetas[i], h = hs[j];
  let dth = thetas[1] - thetas[0], dlh = lh[1] - lh[0];
  for (let it = 0; it < 6; it++) {                 // zoom-verfijning rond het beste punt
    const tg = linspace(-1, 1, 9).map((x) => th + x * dth);
    const hg = linspace(-1, 1, 9).map((x) => Math.exp(Math.log(h) + x * dlh));
    const g = costGrid(tg, hg, u, v, vt, ph, f, cx, cy, hp);
    const [a, b, bv] = argmin2(g);
    th = tg[a]; h = hg[b]; best = bv;
    dth /= 2.5; dlh /= 2.5;
  }
  return { theta: th, h, cost: best };
}

/** Pixel (u,v,1) → (X, Z, w) op het grondvlak (meter), camera op hoogte h, kantelhoek theta (neerwaarts), geen roll. */
export function groundHomography(f, cx, cy, theta, h) {
  const c = Math.cos(theta), s = Math.sin(theta);
  return [h / f, 0, (-h * cx) / f,
          0, (-h * s) / f, h * (c + (s * cy) / f),
          0, c / f, (-c * cy) / f + s];
}

export const applyH = (H, x, y) => {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
};

/** Symmetrische eigen-ontbinding van de 2×2-covariantie: grootste eigenvector. */
function covPrincipal(P) {
  const n = P.length;
  let mx = 0, my = 0;
  for (const p of P) { mx += p[0]; my += p[1]; }
  mx /= n; my /= n;
  let cxx = 0, cxy = 0, cyy = 0;
  for (const p of P) { const dx = p[0] - mx, dy = p[1] - my; cxx += dx * dx; cxy += dx * dy; cyy += dy * dy; }
  const d = Math.max(1, n - 1);       // numpy.cov: ddof = 1
  return principalAxis2(cxx / d, cxy / d, cyy / d);
}

const medianPt = (P) => [median(P.map((p) => p[0])), median(P.map((p) => p[1]))];

/** Robuust veldmidden en lengteas uit de spelerswolk M (N×2) in kaartcoördinaten (x rechts, y omlaag, camera in de oorsprong
 *  onderaan). Return {mu, u, v, sel}. */
export function orient(M) {
  let mu = medianPt(M);
  let u = [1, 0];
  let sel = M.map(() => true);
  for (let it = 0; it < 5; it++) {
    sel = M.map((p) => Math.hypot(p[0] - mu[0], p[1] - mu[1]) < 10.0);
    const S = M.filter((_, i) => sel[i]);
    if (S.length < 20) throw new AutoCalError('Te weinig punten om het veld te oriënteren.');
    u = covPrincipal(S);                 // hoofdas = lengte van het veld
    mu = medianPt(S);
  }
  let v = [-u[1], u[0]];                 // +90°-draaiing: geen spiegeling
  const cam = [-mu[0], -mu[1]];          // camera t.o.v. veldmidden
  const cu = cam[0] * u[0] + cam[1] * u[1], cv = cam[0] * v[0] + cam[1] * v[1];
  if (Math.abs(cv) >= Math.abs(cu)) {
    if (cv < 0) { u = [-u[0], -u[1]]; v = [-v[0], -v[1]]; }   // camera aan de onderkant (grote y)
  } else if (cu > 0) { u = [-u[0], -u[1]]; v = [-v[0], -v[1]]; }  // camera aan de linkerkant
  return { mu, u, v, sel };
}

/** Optionele hulp: kies `k` indices uit n zonder teruglegging (Fisher–Yates), deterministisch. */
function sampleIdx(n, k, rand) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < k; i++) { const j = i + Math.floor(rand() * (n - i)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, k);
}

/**
 * Camerahouding uit de voeten/hoofden van mensen (zonder het veld te oriënteren).
 * Return {Hg (beeld → grondvlak in meters: X rechts, Z diepte), theta, hCam, f, cx, cy, kept, narrow, confidence, warnings, tiltStd, hRelStd}.
 */
export function estimateGround(feet, heads, widths, W, Hpx, fovDeg, personH, groups = null, seed = 0, bootstrap = 12) {
  const warnings = [];
  const keep = [];
  for (let i = 0; i < feet.length; i++) {
    const ph = feet[i][1] - heads[i][1];
    if (ph > 25 && ph / Math.max(widths[i], 1) > 1.6) keep.push(i);
  }
  const F = keep.map((i) => feet[i]), Hd = keep.map((i) => heads[i]);
  const G = keep.map((i) => (groups ? groups[i] : i));
  if (F.length < 40) throw new AutoCalError(`Te weinig bruikbare spelers (${F.length}) voor automatische kalibratie. Gebruik een video waarop spelers duidelijk en geheel zichtbaar zijn.`);
  const ys = F.map((p) => p[1]);
  const depthSpread = Math.max(...ys) - Math.min(...ys);
  if (depthSpread < 0.02 * Hpx) throw new AutoCalError('De spelers staan allemaal op ongeveer dezelfde diepte in beeld; de camerahoek is daardoor niet te schatten.');
  const narrow = depthSpread < 0.06 * Hpx;       // weinig diepte-informatie: hoogte en kanteling zijn dan grotendeels aangenomen
  const f = Math.max(W, Hpx) / 2 / Math.tan((fovDeg * RAD) / 2);
  const cx = W / 2, cy = Hpx / 2;
  const { theta, h: hCam } = fitPose(F, Hd, f, cx, cy, personH);
  if (!(theta > -0.07 && theta < 1.1)) throw new AutoCalError(`Onwaarschijnlijke camerakanteling (${(theta / RAD).toFixed(0)}°); schatting onbetrouwbaar.`);
  if (!(hCam > 0.6 && hCam < 14)) throw new AutoCalError(`Onwaarschijnlijke camerahoogte (${hCam.toFixed(1)} m); schatting onbetrouwbaar.`);

  // onzekerheid: cluster-bootstrap over tracks
  const rand = rng(seed + 12345);
  const byGroup = new Map();
  G.forEach((g, i) => { if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(i); });
  const ug = [...byGroup.keys()];
  const thB = [], hB = [];
  if (ug.length >= 4 && bootstrap) {
    for (let b = 0; b < bootstrap; b++) {
      let idx = [];
      for (let k = 0; k < ug.length; k++) idx = idx.concat(byGroup.get(ug[Math.floor(rand() * ug.length)]));
      if (idx.length > 1500) idx = sampleIdx(idx.length, 1500, rand).map((k) => idx[k]);
      const r = fitPose(idx.map((i) => F[i]), idx.map((i) => Hd[i]), f, cx, cy, personH,
        [Math.max(-6 * RAD, theta - 12 * RAD), Math.min(60 * RAD, theta + 12 * RAD)],
        [Math.max(0.7, hCam / 2.2), Math.min(30, hCam * 2.2)]);
      thB.push(r.theta); hB.push(r.h);
    }
  }
  const tiltStd = thB.length ? std(thB) / RAD : null;
  const hRelStd = hB.length ? std(hB.map(Math.log)) : null;
  let confidence = 'onbekend';
  if (tiltStd !== null) {
    confidence = tiltStd < 2.0 && hRelStd < 0.12 ? 'hoog' : tiltStd < 5.0 && hRelStd < 0.30 ? 'middel' : 'laag';
    if (confidence === 'laag') warnings.push(`Onzekere camerahoek (spreiding kanteling ±${tiltStd.toFixed(0)}°, hoogte ±${(100 * hRelStd).toFixed(0)}%): de afstanden in het bovenaanzicht kunnen sterk afwijken.`);
  }
  if (hCam > 8 || theta < -0.035) {
    confidence = 'laag';
    warnings.push(`Opvallende camerahouding (hoogte ${hCam.toFixed(1)} m, kanteling ${(theta / RAD).toFixed(0)}°): de schatting is waarschijnlijk niet goed.`);
  }
  if (narrow) {
    confidence = 'laag';
    warnings.push('De spelers staan op bijna dezelfde diepte in beeld: de camerahoek is nauwelijks uit het beeld af te leiden. Camerahoogte en kanteling zijn grotendeels aangenomen, dus afstanden in de diepte kunnen sterk afwijken.');
  }
  return { Hg: groundHomography(f, cx, cy, theta, hCam), theta, hCam, f, cx, cy, kept: F.length, F, narrow, confidence, warnings, tiltStd, hRelStd };
}

/**
 * feet/heads: arrays van [x, y] (referentiebeeld), widths: boxbreedtes (px), groups: track-id's (voor de bootstrap).
 * Return {H (3×3 plat: beeld → veldcoördinaten), diag}. Gooit AutoCalError als het niet betrouwbaar kan.
 */
export function estimateAuto(feet, heads, widths, W, Hpx, fovDeg, personH, groups = null, seed = 0, bootstrap = 12) {
  const g = estimateGround(feet, heads, widths, W, Hpx, fovDeg, personH, groups, seed, bootstrap);
  const { Hg, theta, hCam, f, cx, cy, F, confidence } = g;
  const warnings = [...g.warnings];
  const M = F.map((p) => { const [X, Z] = applyH(Hg, p[0], p[1]); return [X, -Z]; });   // x rechts, y omlaag, camera onderaan
  const { mu, u, v, sel } = orient(M);
  const S = M.filter((_, i) => sel[i]);
  const a = S.map((p) => (p[0] - mu[0]) * u[0] + (p[1] - mu[1]) * u[1]);
  const bb = S.map((p) => (p[0] - mu[0]) * v[0] + (p[1] - mu[1]) * v[1]);
  const length = percentile(a, 95) - percentile(a, 5);
  const width = percentile(bb, 95) - percentile(bb, 5);
  if (length < 6 || length > 24) warnings.push(`Spreiding van de spelers (${length.toFixed(0)} m lang) past niet goed bij een veld van 18 m: de oriëntatie/schaal kan afwijken.`);
  if (width < 2.5 || width > 14) warnings.push(`Spreiding van de spelers (${width.toFixed(0)} m breed) past niet goed bij een veld van 9 m.`);
  const A = [u[0], u[1], COURT_L / 2 - (mu[0] * u[0] + mu[1] * u[1]),
             v[0], v[1], COURT_W / 2 - (mu[0] * v[0] + mu[1] * v[1]),
             0, 0, 1];
  const Dflip = [1, 0, 0, 0, -1, 0, 0, 0, 1];
  const Hc = mul3(mul3(A, Dflip), Hg);
  const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;
  const diag = {
    camera_height_m: r2(hCam), tilt_deg: r1(theta / RAD), horizon_y_px: r1(cy - f * Math.tan(theta)), samples: F.length,
    tilt_std_deg: g.tiltStd === null ? null : r1(g.tiltStd), height_rel_std: g.hRelStd === null ? null : r2(g.hRelStd), confidence,
    assumed_fov_deg: fovDeg, assumed_person_height_m: personH,
    spread_length_m: r1(length), spread_width_m: r1(width), warnings,
  };
  return { H: Hc, diag };
}
