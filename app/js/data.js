// Gegevenslaag voor de weergave: bouwt per speler tijdreeksen uit het resultaat en geeft posities op elk tijdstip (interpolatie).
// Er wordt niets verzonnen: over een gat groter dan `maxGapS` wordt niet geïnterpoleerd, de speler verdwijnt dan uit beeld.

const upperBound = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m + 1; else hi = m; } return lo; };

/** Bouwt de weergavegegevens uit een resultaat van buildResult(). */
export function buildView(result) {
  const frames = result.frames;
  const n = frames.length;
  const t0 = n ? frames[0].t : 0, tEnd = n ? frames[n - 1].t : 0;
  const fps = n > 1 && tEnd > t0 ? (n - 1) / (tEnd - t0) : 1;
  const acc = new Map();
  frames.forEach((f) => {
    for (const p of f.players) {
      let a = acc.get(p.id);
      if (!a) { a = { id: p.id, team: p.team, ts: [], x: [], y: [], box: [], inPlay: [], rel: [], conf: [], est: [] }; acc.set(p.id, a); }
      a.ts.push(f.t);
      a.x.push(p.court ? p.court[0] : NaN); a.y.push(p.court ? p.court[1] : NaN);
      a.box.push(p.bbox[0], p.bbox[1], p.bbox[2], p.bbox[3]);
      a.inPlay.push(p.in_play ? 1 : 0); a.rel.push(p.reliable ? 1 : 0); a.conf.push(p.conf); a.est.push(p.est ? 1 : 0);
    }
  });
  const meta = new Map(result.tracks.map((t) => [t.id, t]));
  const tracks = new Map();
  for (const [id, a] of acc) {
    tracks.set(id, { id, team: meta.get(id)?.team ?? a.team, meta: meta.get(id) || null, n: a.ts.length,
      ts: Float64Array.from(a.ts), x: Float32Array.from(a.x), y: Float32Array.from(a.y), box: Float32Array.from(a.box),
      inPlay: Uint8Array.from(a.inPlay), rel: Uint8Array.from(a.rel), conf: Float32Array.from(a.conf), est: Uint8Array.from(a.est) });
  }
  const ids = [...tracks.keys()].sort((a, b) => tracks.get(a).team - tracks.get(b).team || a - b);
  const view = { t0, tEnd, duration: tEnd - t0, fps, tracks, ids, frames, maxGapS: 0.6, tol: 0.75 / fps, clip: [t0, tEnd] };
  view.activity = activity(view);
  return view;
}

/** Index van het beeld dat het dichtst bij tijdstip t ligt. */
export function frameIndexAt(view, t) {
  const fr = view.frames;
  let lo = 0, hi = fr.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (fr[m].t < t) lo = m + 1; else hi = m; }
  return lo > 0 && Math.abs(fr[lo - 1].t - t) < Math.abs(fr[lo].t - t) ? lo - 1 : lo;
}

/** Positie/box van een speler op tijdstip t (interpolatie), of null als er rond t geen meting is. */
export function sampleAt(tr, t, maxGapS, tol, clip = null) {
  const n = tr.n, ts = tr.ts;
  if (!n) return null;
  const i = upperBound(ts, t) - 1;
  let a, b, w;
  if (i < 0) { if (ts[0] - t > tol) return null; a = b = 0; w = 0; }
  else if (i >= n - 1) { if (t - ts[n - 1] > tol) return null; a = b = n - 1; w = 0; }
  else {
    const gap = ts[i + 1] - ts[i];
    if (gap > maxGapS) {
      if (t - ts[i] <= tol) { a = b = i; w = 0; } else if (ts[i + 1] - t <= tol) { a = b = i + 1; w = 0; } else return null;
    } else { a = i; b = i + 1; w = (t - ts[i]) / gap; }
  }
  const L = (arr, k, s = 1) => arr[a * s + k] + (arr[b * s + k] - arr[a * s + k]) * w;
  const x = (tr.rel[a] && tr.rel[b]) || a === b ? L(tr.x, 0) : NaN;
  const y = (tr.rel[a] && tr.rel[b]) || a === b ? L(tr.y, 0) : NaN;
  // zacht in-/uitfaden aan de uiteinden van een track, behalve aan het begin en einde van de video zelf (daar begint niets 'echt')
  const fadeIn = clip && ts[0] <= clip[0] + tol ? 1 : (t - ts[0] + tol) / 0.3;
  const fadeOut = clip && ts[n - 1] >= clip[1] - tol ? 1 : (ts[n - 1] - t + tol) / 0.3;
  const edge = Math.min(1, fadeIn, fadeOut);
  return { x, y, box: [L(tr.box, 0, 4), L(tr.box, 1, 4), L(tr.box, 2, 4), L(tr.box, 3, 4)], inPlay: !!(tr.inPlay[a] || tr.inPlay[b]), rel: !!tr.rel[a], est: !!(tr.est && tr.est[a] && tr.est[b]), alpha: Math.max(0, edge) };
}

export function playersAt(view, t, maxGapS = view.maxGapS) {
  const out = [];
  for (const id of view.ids) {
    const tr = view.tracks.get(id);
    const s = sampleAt(tr, t, maxGapS, view.tol, view.clip);
    if (s) out.push({ id, team: tr.team, ...s });
  }
  return out;
}

/** Spoor van één speler over de afgelopen `seconds` seconden (alleen betrouwbare posities, geen gaten overbrugd). */
export function trailOf(view, id, t, seconds = 2.0, maxGapS = view.maxGapS) {
  const tr = view.tracks.get(id);
  if (!tr) return [];
  const pts = [];
  let last = -Infinity;
  for (let i = upperBound(tr.ts, t - seconds); i < tr.n && tr.ts[i] <= t; i++) {
    if (!Number.isFinite(tr.x[i])) continue;
    if (pts.length && tr.ts[i] - last > maxGapS) pts.length = 0;
    pts.push([tr.x[i], tr.y[i]]); last = tr.ts[i];
  }
  return pts;
}

/** Gemiddelde snelheid van alle spelers per beeld (m/s), glad gemaakt — maat voor de intensiteit van het spel. */
function activity(view) {
  const n = view.frames.length;
  const sp = new Float32Array(n);
  const lastPos = new Map();
  view.frames.forEach((f, i) => {
    let s = 0, c = 0;
    for (const p of f.players) {
      if (!p.court) continue;
      const prev = lastPos.get(p.id);
      if (prev && f.t - prev.t <= view.maxGapS && f.t > prev.t) {
        const v = Math.hypot(p.court[0] - prev.x, p.court[1] - prev.y) / (f.t - prev.t);
        if (v < 9) { s += v; c++; }
      }
      lastPos.set(p.id, { x: p.court[0], y: p.court[1], t: f.t });
    }
    sp[i] = c ? s / c : 0;
  });
  const out = new Float32Array(n), W = 3;
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) { s += sp[j]; c++; } out[i] = s / c; }
  return out;
}

/** Warmtekaart: hoeveel tijd (s) brengen spelers door per plek. Raster van 0,5 m over het veld plus marge. */
export const HEAT = { x0: -1.5, y0: -1.5, w: 21, h: 12, cell: 0.5 };
export function heatmap(view, filter = () => true, sigma = 0.8, dt = 0.1) {
  const nx = Math.round(HEAT.w / HEAT.cell), ny = Math.round(HEAT.h / HEAT.cell);
  const grid = new Float32Array(nx * ny);
  let seconds = 0;
  const R = Math.ceil((3 * sigma) / HEAT.cell);
  for (const id of view.ids) {
    const tr = view.tracks.get(id);
    if (!filter(tr)) continue;
    for (let t = tr.ts[0]; t <= tr.ts[tr.n - 1]; t += dt) {
      const s = sampleAt(tr, t, view.maxGapS, view.tol);
      if (!s || !Number.isFinite(s.x) || !s.inPlay) continue;
      seconds += dt;
      const gx = (s.x - HEAT.x0) / HEAT.cell, gy = (s.y - HEAT.y0) / HEAT.cell;
      for (let j = Math.max(0, Math.floor(gy) - R); j <= Math.min(ny - 1, Math.floor(gy) + R); j++) {
        for (let i = Math.max(0, Math.floor(gx) - R); i <= Math.min(nx - 1, Math.floor(gx) + R); i++) {
          const dx = (i + 0.5 - gx) * HEAT.cell, dy = (j + 0.5 - gy) * HEAT.cell;
          grid[j * nx + i] += dt * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
        }
      }
    }
  }
  let max = 0;
  for (const v of grid) if (v > max) max = v;
  return { grid, nx, ny, max, seconds };
}

/** Convexe omhulling (monotone chain) van punten [[x,y]…]. */
export function hull(pts) {
  const p = pts.filter((q) => Number.isFinite(q[0])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  const up = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Gemiddelde plek van elke speler over een tijdvenster [a, b] (s). Return Map id → {x, y, n}. */
export function meanPositions(view, a, b) {
  const out = new Map();
  for (const id of view.ids) {
    const tr = view.tracks.get(id);
    let sx = 0, sy = 0, c = 0;
    for (let i = upperBound(tr.ts, a - 1e-9); i < tr.n && tr.ts[i] <= b; i++) if (Number.isFinite(tr.x[i]) && tr.inPlay[i]) { sx += tr.x[i]; sy += tr.y[i]; c++; }
    if (c) out.set(id, { x: sx / c, y: sy / c, n: c });
  }
  return out;
}

export const fmtTime = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60), r = s - m * 60; return `${m}:${r.toFixed(1).padStart(4, '0')}`; };
