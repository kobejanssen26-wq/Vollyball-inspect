// Speelgebied zoeken: een paar beelden verspreid over het fragment worden vluchtig bekeken. Personen die op elk beeld op dezelfde plek
// staan (publiek, bank, een hesje, het selfie-beeldje in een montage) horen niet bij het spel. De rest bepaalt een uitsnede waar de
// echte analyse op inzoomt: spelers worden daardoor groter in beeld en worden beter gevonden.
import { iou } from './detector.js';

const pct = (a, p) => {
  const s = Float64Array.from(a).sort();
  if (!s.length) return NaN;
  const k = (p / 100) * (s.length - 1), lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
};

/**
 * scan: [{ dets: [[x1,y1,x2,y2,conf], …] }] per scanbeeld (bronpixels). Return per beeld per detectie of die 'statisch' is:
 * op minstens `frac` van de andere beelden staat op dezelfde plek (IoU ≥ iouThr) een detectie van vergelijkbare grootte.
 */
export function staticFlags(scan, { iouThr = 0.5, frac = 0.5 } = {}) {
  const n = scan.length;
  return scan.map((fr, k) => fr.dets.map((d) => {
    let hits = 0;
    for (let j = 0; j < n; j++) {
      if (j === k) continue;
      if (scan[j].dets.some((e) => iou(d, e) >= iouThr)) hits++;
    }
    return n > 2 && hits >= Math.max(2, Math.ceil(frac * (n - 1)));
  }));
}

/**
 * Bepaalt het speelgebied. crop = [x, y, w, h] (bronpixels) waarbinnen is gescand.
 * Return { roi:[x,y,w,h], zoomed, movers, statics, reason }.
 */
export function planRoi(scan, crop, { minConf = 0.25, minMovers = 8, margin = 0.12, maxAreaFrac = 0.85, minFrac = 0.35 } = {}) {
  const [cx, cy, cw, ch] = crop;
  const flags = staticFlags(scan);
  const stat = [], mov = [];
  scan.forEach((fr, k) => fr.dets.forEach((d, i) => {
    if (d[4] < minConf) return;
    const w = d[2] - d[0], h = d[3] - d[1];
    if (h < 8 || w / h > 1.1) return;
    (flags[k][i] ? stat : mov).push(d);
  }));
  const full = (reason) => ({ roi: [cx, cy, cw, ch], zoomed: false, movers: mov.length, statics: stat.length, reason });
  if (mov.length < minMovers) return full('te weinig bewegende personen gezien');
  const hs = mov.map((d) => d[3] - d[1]), medH = pct(hs, 50);
  const use = mov.filter((d) => d[3] - d[1] >= 0.4 * medH);
  if (use.length < minMovers) return full('te weinig bruikbare personen');
  let x1 = pct(use.map((d) => d[0]), 3), x2 = pct(use.map((d) => d[2]), 97);
  let y1 = pct(use.map((d) => d[1]), 3), y2 = pct(use.map((d) => d[3]), 97);
  const m = margin * Math.max(x2 - x1, y2 - y1) + 0.6 * medH;                      // ruimte voor springende spelers en voeten
  x1 -= m; x2 += m; y1 -= 1.2 * m; y2 += 0.5 * m;
  // niet kleiner dan een deel van het beeld (anders zoomt de detector in op een klein stuk en mist hij spelers aan de rand)
  const minW = minFrac * cw, minH = minFrac * ch;
  if (x2 - x1 < minW) { const c = (x1 + x2) / 2; x1 = c - minW / 2; x2 = c + minW / 2; }
  if (y2 - y1 < minH) { const c = (y1 + y2) / 2; y1 = c - minH / 2; y2 = c + minH / 2; }
  x1 = Math.max(cx, x1); y1 = Math.max(cy, y1); x2 = Math.min(cx + cw, x2); y2 = Math.min(cy + ch, y2);
  const roi = [Math.round(x1), Math.round(y1), Math.round(x2 - x1), Math.round(y2 - y1)];
  if (roi[2] * roi[3] >= maxAreaFrac * cw * ch) return { ...full('speelgebied beslaat bijna het hele beeld'), movers: mov.length };
  return { roi, zoomed: true, movers: mov.length, statics: stat.length, reason: '' };
}
