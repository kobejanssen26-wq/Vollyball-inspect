// Camerastabilisatie (verschuiving): volgt de achtergrond tussen opeenvolgende geanalyseerde beelden, zodat het bovenaanzicht stabiel
// blijft als de telefoon trilt of pant. Alleen translatie (voor kleine pan/tilt een goede benadering; geen zoom of rotatie).
// Methode: blokvergelijking (gemiddeld absoluut verschil) op een verkleind grijsbeeld, in twee schalen, met subpixel-verfijning.
// Spelers (hun boxen, uitgebreid) worden buiten beschouwing gelaten. Bij te weinig structuur of een dubbelzinnige match wordt
// de beweging als 0 aangenomen en als mislukking geteld — er wordt niets verzonnen. Subpixel via Lucas–Kanade.

/** RGBA → grijs (Float32Array). */
export function toGray(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0, o = 0; i < g.length; i++, o += 4) g[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
  return g;
}

function downsample2(g, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) / 4;
  }
  return [out, w2, h2];
}

function downsampleMask2(m, w, h) {      // een pixel is alleen geldig als alle vier geldig zijn
  const w2 = w >> 1, h2 = h >> 1, out = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * w2 + x] = m[i] & m[i + 1] & m[i + w] & m[i + w + 1];
  }
  return out;
}

/** Gemiddeld absoluut verschil voor verschuiving (dx, dy): cur(x, y) ↔ prev(x + dx, y + dy). Alleen geldige pixels in beide. */
function sad(prev, mp, cur, mc, w, h, dx, dy, step = 1) {
  const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy);
  let s = 0, n = 0;
  for (let y = y0; y < y1; y += step) {
    const rowC = y * w, rowP = (y + dy) * w + dx;
    for (let x = x0; x < x1; x += step) {
      if (!mc[rowC + x] || !mp[rowP + x]) continue;
      s += Math.abs(cur[rowC + x] - prev[rowP + x]); n++;
    }
  }
  return n < 0.2 * (w * h) / (step * step) ? Infinity : s / n;
}

function search(prev, mp, cur, mc, w, h, cx, cy, R, step) {
  let best = Infinity, bx = cx, by = cy, sum = 0, cnt = 0;
  const grid = [];
  for (let dy = cy - R; dy <= cy + R; dy++) {
    const row = [];
    for (let dx = cx - R; dx <= cx + R; dx++) {
      const v = sad(prev, mp, cur, mc, w, h, dx, dy, step);
      row.push(v);
      if (v < best) { best = v; bx = dx; by = dy; }
      if (Number.isFinite(v)) { sum += v; cnt++; }
    }
    grid.push(row);
  }
  return { best, bx, by, mean: cnt ? sum / cnt : Infinity, grid, gx: cx - R, gy: cy - R };
}

/** Bilineaire monstername van een grijsbeeld (buiten het beeld: NaN). */
function bil(g, w, h, x, y) {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return NaN;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const a = g[y0 * w + x0], b = g[y0 * w + x1], c = g[y1 * w + x0], d = g[y1 * w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** Gauss-Newton-verfijning (Lucas–Kanade) van een startverschuiving (sx, sy) tot subpixelnauwkeurigheid. Null als het niet convergeert. */
function refineLK(prev, mp, cur, mc, w, h, sx, sy) {
  for (let it = 0; it < 6; it++) {
    let a = 0, b = 0, c = 0, ex = 0, ey = 0, n = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      if (!mc[y * w + x]) continue;
      const px = x + sx, py = y + sy;
      const ix = Math.round(px), iy = Math.round(py);
      if (ix < 1 || iy < 1 || ix > w - 2 || iy > h - 2 || !mp[iy * w + ix]) continue;
      const P = bil(prev, w, h, px, py);
      const gx = (bil(prev, w, h, px + 0.5, py) - bil(prev, w, h, px - 0.5, py));
      const gy = (bil(prev, w, h, px, py + 0.5) - bil(prev, w, h, px, py - 0.5));
      const e = cur[y * w + x] - P;
      if (!Number.isFinite(e + gx + gy)) continue;
      a += gx * gx; b += gx * gy; c += gy * gy; ex += gx * e; ey += gy * e; n++;
    }
    const det = a * c - b * b;
    if (n < 50 || det < 1e-6 * (a + c + 1e-9) ** 2) return it === 0 ? null : [sx, sy];
    const dx = (c * ex - b * ey) / det, dy = (a * ey - b * ex) / det;
    if (!Number.isFinite(dx + dy) || Math.abs(dx) > 2 || Math.abs(dy) > 2) return it === 0 ? null : [sx, sy];
    sx += dx; sy += dy;
    if (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005) break;
  }
  return [sx, sy];
}

export class CameraStabilizer {
  /** workWidth: breedte van het grijsbeeld waarop gematcht wordt (px). maxShift: maximale verschuiving per stap in werkpixels. */
  constructor({ workWidth = 160, maxShift = 14 } = {}) {
    this.workWidth = workWidth; this.maxShift = maxShift;
    this.prev = null; this.prevMask = null; this.w = 0; this.h = 0;
    this.tx = 0; this.ty = 0; this.failures = 0; this.frames = 0;
  }

  /** gray: Float32Array (w×h) van het huidige beeld; boxes: [[x1,y1,x2,y2]] in werkpixels (spelers). Return {tx, ty, ok} cumulatief in werkpixels
   *  (positie in referentiebeeld = positie in dit beeld + (tx, ty)). */
  update(gray, w, h, boxes = []) {
    const mask = new Uint8Array(w * h).fill(1);
    for (const b of boxes) {
      const pw = (b[2] - b[0]) * 0.15, ph = (b[3] - b[1]) * 0.1;
      const x0 = Math.max(0, Math.floor(b[0] - pw)), x1 = Math.min(w, Math.ceil(b[2] + pw));
      const y0 = Math.max(0, Math.floor(b[1] - ph)), y1 = Math.min(h, Math.ceil(b[3] + ph));
      for (let y = y0; y < y1; y++) mask.fill(0, y * w + x0, y * w + x1);
    }
    this.frames++;
    let ok = true;
    if (this.prev && this.w === w && this.h === h) {
      const d = this._estimate(this.prev, this.prevMask, gray, mask, w, h);
      if (d) { this.tx += d[0]; this.ty += d[1]; } else { ok = false; this.failures++; }
    }
    this.prev = gray; this.prevMask = mask; this.w = w; this.h = h;
    return { tx: this.tx, ty: this.ty, ok };
  }

  _estimate(prev, mp, cur, mc, w, h) {
    // grof: halve resolutie
    const [p2, w2, h2] = downsample2(prev, w, h), [c2, ,] = downsample2(cur, w, h);
    const mp2 = downsampleMask2(mp, w, h), mc2 = downsampleMask2(mc, w, h);
    const R = Math.max(2, Math.round(this.maxShift / 2));
    const s1 = search(p2, mp2, c2, mc2, w2, h2, 0, 0, R, 1);
    if (!Number.isFinite(s1.best)) return null;
    // fijn: rond 2× de grove schatting
    const R2 = 2;
    const s2 = search(prev, mp, cur, mc, w, h, s1.bx * 2, s1.by * 2, R2, 1);
    if (!Number.isFinite(s2.best)) return null;
    // structuur-/eenduidigheidscontrole: de beste match moet duidelijk beter zijn dan het gemiddelde in het zoekvenster
    const flat = Number.isFinite(s1.mean) && s1.best > 0.85 * s1.mean;
    if (flat && s1.mean < 3) return [0, 0];               // geen structuur maar ook geen verschil: stilstaand beeld
    if (flat) return null;
    // subpixel: Lucas–Kanade rond de beste gehele verschuiving (blijft bij de gehele waarde als dat niet lukt)
    const r = refineLK(prev, mp, cur, mc, w, h, s2.bx, s2.by);
    if (r && Math.abs(r[0] - s2.bx) <= 1.5 && Math.abs(r[1] - s2.by) <= 1.5) return r;
    return [s2.bx, s2.by];
  }
}
