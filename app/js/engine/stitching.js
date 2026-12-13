// Tracklet-stitching, uitschieterfilter en gladstrijken van banen. Port van player_tracking/stitching.py (golden-test aanwezig).
//
// ByteTrack geeft een nieuw ID wanneer een speler lang genoeg uit beeld/achter iemand verdween. Fragment A (eindigt) → B
// (begint later, zonder overlap in tijd) worden gekoppeld als B begint waar A volgens zijn snelheid verwacht wordt, de
// shirtkleur overeenkomt en het tijdsgat kort is. Twee fragmenten die tegelijk bestaan zijn per definitie verschillende
// spelers en worden nooit samengevoegd. Greedy op laagste kost; elk fragment hoogstens één opvolger/voorganger.
import { median } from './util.js';

/** Kleinste-kwadratenhelling van positie tegen tijd (eenheden per seconde). ts: [n], ps: [[x,y]…]. */
function vel(ts, ps) {
  const n = ts.length;
  if (n < 2 || Math.max(...ts) - Math.min(...ts) < 1e-6) return [0, 0];
  const tm = ts.reduce((a, b) => a + b, 0) / n;
  let stt = 0, stx = 0, sty = 0;
  for (let i = 0; i < n; i++) { const dt = ts[i] - tm; stt += dt * dt; stx += dt * ps[i][0]; sty += dt * ps[i][1]; }
  return [stx / stt, sty / stt];
}

/** ts: oplopende tijden, ps: posities [[x,y]…], color: Lab of null. k: aantal punten voor de beginsnelheid. */
export function summarize(id, ts, ps, color, k = 4) {
  const n = ts.length;
  return { id, t0: ts[0], t1: ts[n - 1], n, p0: ps[0].slice(), p1: ps[n - 1].slice(),
           v0: vel(ts.slice(0, k), ps.slice(0, k)), v1: vel(ts.slice(-k), ps.slice(-k)), color: color || null };
}

export function colorDistance(a, b) {
  if (!a || !b) return null;
  const d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2];
  const torso = Math.sqrt((0.4 * d0) ** 2 + d1 * d1 + d2 * d2);     // lichtheid weegt minder (schaduw/belichting)
  if (a.length >= 6 && b.length >= 6) {                              // romp + broek/benen: gemiddelde van beide
    const e0 = a[3] - b[3], e1 = a[4] - b[4], e2 = a[5] - b[5];
    return 0.5 * (torso + Math.sqrt((0.3 * e0) ** 2 + e1 * e1 + e2 * e2));
  }
  return torso;
}

/** Return {oud id: nieuw id}. unitM = meter per positie-eenheid (1 bij meters, ~1.78 bij lichaamslengtes). */
export function stitch(tracks, unitM = 1.0, { maxGapS = 3.0, colorMax = 28.0, tolM = 1.2, vmaxMs = 4.0, maxCost = 2.4, margin = 0 } = {}) {
  const tol = tolM / unitM, vmax = vmaxMs / unitM;
  const cands = [];
  for (let i = 0; i < tracks.length; i++) {
    const a = tracks[i];
    for (let j = 0; j < tracks.length; j++) {
      if (i === j) continue;
      const b = tracks[j];
      const gap = b.t0 - a.t1;
      if (gap <= 0 || gap > maxGapS) continue;                    // B moet ná A beginnen (geen overlap)
      let vx = a.v1[0], vy = a.v1[1];
      const sp = Math.hypot(vx, vy);
      if (sp > vmax) { vx *= vmax / sp; vy *= vmax / sp; }
      const px = a.p1[0] + vx * gap, py = a.p1[1] + vy * gap;
      const d = Math.hypot(b.p0[0] - px, b.p0[1] - py);
      const allowed = tol + 0.8 * vmax * gap;
      if (d > allowed) continue;
      const cd = colorDistance(a.color, b.color);
      if (cd !== null && cd > colorMax) continue;
      const cost = d / allowed + (cd !== null ? cd / colorMax : 0.4) + 0.05 * gap;
      if (cost <= maxCost) cands.push([cost, i, j]);
    }
  }
  cands.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  // Dubbelzinnige koppelingen (margin > 0): als twee fragmenten die tegelijk bestaan (dus verschillende personen) bijna even goed
  // op hetzelfde vervolg (of voorganger) passen, weten we niet wie wie is. Dan koppelen we geen van beide, zodat een speler liever
  // een nieuw nummer krijgt dan dat twee spelers stiekem van nummer ruilen.
  const ambiguous = new Set();
  if (margin > 0) {
    const overlap = (a, b) => tracks[a].t0 < tracks[b].t1 && tracks[b].t0 < tracks[a].t1;
    const byJ = new Map(), byI = new Map();
    cands.forEach((c, k) => { (byJ.get(c[2]) || byJ.set(c[2], []).get(c[2])).push(k); (byI.get(c[1]) || byI.set(c[1], []).get(c[1])).push(k); });
    cands.forEach((c, k) => {
      for (const k2 of byJ.get(c[2])) if (k2 !== k && cands[k2][1] !== c[1] && overlap(cands[k2][1], c[1]) && Math.abs(cands[k2][0] - c[0]) < margin) { ambiguous.add(k); break; }
      if (!ambiguous.has(k)) for (const k2 of byI.get(c[1])) if (k2 !== k && cands[k2][2] !== c[2] && overlap(cands[k2][2], c[2]) && Math.abs(cands[k2][0] - c[0]) < margin) { ambiguous.add(k); break; }
    });
  }
  const succ = new Map(), pred = new Map();
  for (let k = 0; k < cands.length; k++) {
    const [, i, j] = cands[k];
    if (ambiguous.has(k)) continue;
    if (succ.has(i) || pred.has(j)) continue;
    let tail = j;                                                 // voorkom een cykel
    while (succ.has(tail)) tail = succ.get(tail);
    if (tail === i) continue;
    succ.set(i, j);
    pred.set(j, i);
  }
  const mapping = {};
  tracks.forEach((tr, k) => {
    let head = k;
    while (pred.has(head)) head = pred.get(head);
    mapping[tr.id] = tracks[head].id;
  });
  return mapping;
}

/** Gladstrijken van een baan (offline, symmetrisch): gaussische lokaal-lineaire regressie op tijd. Geen vertraging, weinig
 *  bias aan de uiteinden. Punten verder dan 3σ tellen niet mee, dus gaten worden niet 'opgevuld'. */
export function smoothPositions(ts, ps, sigmaS = 0.3) {
  const n = ts.length;
  if (n < 3) return ps.map((p) => p.slice());
  const out = new Array(n);
  let lo = 0;
  for (let i = 0; i < n; i++) {
    while (ts[i] - ts[lo] > 3 * sigmaS) lo++;
    let S0 = 0, S1 = 0, S2 = 0, Tx0 = 0, Tx1 = 0, Ty0 = 0, Ty1 = 0, m = 0, tmin = Infinity, tmax = -Infinity;
    for (let j = lo; j < n && ts[j] - ts[i] <= 3 * sigmaS; j++) {
      const dt = ts[j] - ts[i];
      const w = Math.exp(-0.5 * (dt / sigmaS) ** 2);
      const w2 = w * w;                                           // lstsq op √w-geschaalde rijen = gewogen met w²
      S0 += w2; S1 += w2 * dt; S2 += w2 * dt * dt;
      Tx0 += w2 * ps[j][0]; Tx1 += w2 * dt * ps[j][0];
      Ty0 += w2 * ps[j][1]; Ty1 += w2 * dt * ps[j][1];
      m++; if (dt < tmin) tmin = dt; if (dt > tmax) tmax = dt;
    }
    const det = S0 * S2 - S1 * S1;
    if (m < 3 || tmax - tmin < 1e-6 || Math.abs(det) < 1e-12) { out[i] = ps[i].slice(); continue; }
    // normaalvergelijkingen voor [1, dt]: waarde in dt = 0 is de eerste component
    out[i] = [(Tx0 * S2 - Tx1 * S1) / det, (Ty0 * S2 - Ty1 * S1) / det];
  }
  return out;
}

/** Vervangt uitschieters (box-sprongen) door de lokale mediaan. Per coördinaat: |x − mediaan| > max(k·1,4826·MAD, floor). */
export function hampel(ts, ps, windowS = 0.6, k = 3.5, floor = 0.25) {
  const n = ts.length;
  const out = ps.map((p) => p.slice());
  if (n < 5) return out;
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) {
    while (ts[i] - ts[lo] > windowS) lo++;
    while (hi < n && ts[hi] - ts[i] <= windowS) hi++;
    if (hi - lo < 5) continue;
    for (let c = 0; c < ps[0].length; c++) {
      const vals = [];
      for (let j = lo; j < hi; j++) vals.push(ps[j][c]);
      const med = median(vals);
      const mad = 1.4826 * median(vals.map((v) => Math.abs(v - med)));
      if (Math.abs(ps[i][c] - med) > Math.max(k * mad, floor)) out[i][c] = med;
    }
  }
  return out;
}
