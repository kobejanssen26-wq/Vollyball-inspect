// Tekent het volleybalveld (18 × 9 m) van boven: plat (2D) of als perspectief-weergave met staande spelers (3D).
// Veldcoördinaten: x = lengte (0–18, net op x = 9), y = breedte (0–9). In 2D staat x naar rechts en y omlaag; in de staande
// stand (smalle schermen) is het veld 90° gedraaid, zonder spiegeling: x omhoog en y naar rechts. De 3D-camera draait om het veldmidden.

const L = 18, W = 9;
const RAD = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const PALETTE = {
  free: '#13202b', court: '#22394f', line: 'rgba(228,237,245,0.9)', lineSoft: 'rgba(228,237,245,0.38)', net: '#f3f7fa',
  ink: '#eaf0f6', ink2: '#9aabbb', text: '#0b1118', shadow: 'rgba(3,8,13,0.45)',
};

/** Leesbare tekstkleur op een vulkleur (hex). */
export function textOn(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#0b1118' : '#ffffff';
}

const withAlpha = (hex, a) => { const h = hex.replace('#', ''); return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`; };

// Sequentiële kleurenreeks voor de warmtekaart: één tint (aqua), van doorzichtig naar licht. Helderheid loopt monotoon op.
const HEAT_STOPS = [[0, 10, 59, 58, 0], [0.12, 11, 90, 82, 0.4], [0.4, 10, 143, 120, 0.66], [0.7, 61, 219, 181, 0.82], [1, 225, 255, 246, 0.94]];
export function heatColor(v) {
  v = clamp((v - 0.09) / 0.91, 0, 1);                 // zwakke uitlopers van de uitsmering blijven onzichtbaar
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    if (v <= HEAT_STOPS[i][0]) {
      const a = HEAT_STOPS[i - 1], b = HEAT_STOPS[i], k = (v - a[0]) / (b[0] - a[0] || 1);
      return [0, 1, 2, 3, 4].slice(1).map((j) => a[j] + (b[j] - a[j]) * k);
    }
  }
  return HEAT_STOPS[HEAT_STOPS.length - 1].slice(1);
}

export class CourtRenderer {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.mode = '2d'; this.orient = 'auto';
    this.az = null; this.el = 50 * RAD;                 // 3D-camera; az = null → automatisch per oriëntatie
    this.w = 0; this.h = 0; this.dpr = 1; this.hits = [];
    this._heatCanvas = null; this._heatKey = null;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.w = Math.max(10, r.width); this.h = Math.max(10, r.height);
    const W2 = Math.round(this.w * this.dpr), H2 = Math.round(this.h * this.dpr);
    if (this.canvas.width !== W2 || this.canvas.height !== H2) { this.canvas.width = W2; this.canvas.height = H2; }
  }

  get vertical() { return this.orient === 'v' || (this.orient === 'auto' && this.h > this.w * 1.08); }
  get azimuth() { return this.az ?? (this.vertical ? -78 * RAD : 14 * RAD); }

  /** Dichtstbijzijnde speler bij (x, y) in CSS-pixels van het canvas, of null. */
  pick(x, y, maxDist = 28) {
    let best = null, bd = maxDist;
    for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y) - h.r * 0.4; if (d < bd) { bd = d; best = h.id; } }
    return best;
  }

  draw(scene) {
    if (!this.w) this.resize();
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    this.hits = [];
    if (this.mode === '3d') this._draw3d(ctx, scene); else this._draw2d(ctx, scene);
  }

  // ------------------------------------------------------------------ 2D
  _layout2d() {
    const m = 2.2, vert = this.vertical;
    const spanX = (vert ? W : L) + 2 * m, spanY = (vert ? L : W) + 2 * m;
    const pad = 6;
    const s = Math.min((this.w - 2 * pad) / spanX, (this.h - 2 * pad - 14) / spanY);
    const ox = (this.w - spanX * s) / 2 + m * s, oy = (this.h - 14 - spanY * s) / 2 + m * s + 2;
    const P = vert ? (x, y) => [ox + y * s, oy + (L - x) * s] : (x, y) => [ox + x * s, oy + y * s];
    return { s, m, vert, ox, oy, P };
  }

  _poly(ctx, pts) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); }

  _draw2d(ctx, sc) {
    const { s, m, vert, P, ox, oy } = this._layout2d();
    const rect = (x0, y0, x1, y1) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
    // vloer: buitenzone en veld
    this._poly(ctx, rect(-m, -m, L + m, W + m)); ctx.fillStyle = PALETTE.free; ctx.fill();
    this._poly(ctx, rect(0, 0, L, W)); ctx.fillStyle = PALETTE.court; ctx.fill();
    // warmtekaart onder de lijnen
    if (sc.heat) this._drawHeat2d(ctx, sc.heat, s, vert, ox, oy);
    // 3 m-lijnen, middenlijn (net), buitenlijnen
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = PALETTE.lineSoft; ctx.lineWidth = Math.max(1, s * 0.07);
    for (const x of [6, 12]) { ctx.beginPath(); const a = P(x, 0), b = P(x, W); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
    this._poly(ctx, rect(0, 0, L, W)); ctx.strokeStyle = PALETTE.line; ctx.lineWidth = Math.max(1.5, s * 0.1); ctx.stroke();
    const n0 = P(L / 2, -0.5), n1 = P(L / 2, W + 0.5);
    ctx.strokeStyle = PALETTE.net; ctx.lineWidth = Math.max(2.5, s * 0.16);
    ctx.beginPath(); ctx.moveTo(n0[0], n0[1]); ctx.lineTo(n1[0], n1[1]); ctx.stroke();
    // maatverdeling (meter) langs de lange zijde
    ctx.fillStyle = PALETTE.ink2; ctx.font = `500 ${clamp(s * 0.55, 9, 11.5)}px system-ui, sans-serif`;
    ctx.textAlign = vert ? 'right' : 'center'; ctx.textBaseline = vert ? 'middle' : 'top';
    for (const x of [0, 6, 9, 12, 18]) {
      const p = vert ? P(x, 0) : P(x, W);
      const lab = x === 9 ? 'net' : `${x} m`;
      ctx.fillText(lab, vert ? p[0] - 6 : p[0], vert ? p[1] : p[1] + 5);
    }
    const labelR = clamp(s * 0.5, 8, 14.5);
    // teamvorm
    if (sc.hulls) for (const t of [0, 1]) this._drawHull2d(ctx, sc.players.filter((p) => p.team === t && Number.isFinite(p.x) && p.inPlay), P, sc.colors[t]);
    // gemiddelde plek (spookmarkeringen)
    if (sc.means) for (const [id, mp] of sc.means) {
      const pl = sc.players.find((p) => p.id === id); if (!pl) continue;
      const [x, y] = P(mp.x, mp.y);
      ctx.strokeStyle = withAlpha(sc.colors[pl.team] || '#fff', 0.7); ctx.setLineDash([3, 3]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, labelR * 0.8, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    }
    // sporen
    for (const tr of sc.trails || []) this._drawTrail(ctx, tr.pts.map((q) => P(q[0], q[1])), sc.colors[tr.team] || '#fff', labelR);
    // spelers: achterste (kleine y / grote x in beeld) eerst
    const pl = sc.players.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).map((p) => ({ ...p, sp: P(p.x, p.y) })).sort((a, b) => a.sp[1] - b.sp[1]);
    const anySel = sc.selected != null;
    for (const p of pl) {
      const [x, y] = p.sp, col = sc.colors[p.team] || '#9aabbb', sel = p.id === sc.selected;
      const a = p.alpha * (p.inPlay ? 1 : 0.4) * (anySel && !sel ? 0.55 : 1);
      ctx.globalAlpha = a;
      ctx.fillStyle = PALETTE.shadow; ctx.beginPath(); ctx.ellipse(x + 1.5, y + 2.5, labelR, labelR * 0.8, 0, 0, 7); ctx.fill();
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, labelR, 0, 7); ctx.fill();
      if (!p.inPlay) { ctx.setLineDash([3, 3]); ctx.strokeStyle = PALETTE.ink2; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(x, y, labelR + 2, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
      if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(x, y, labelR + 3, 0, 7); ctx.stroke(); }
      if (sc.showIds !== false) {
        ctx.fillStyle = textOn(col); ctx.font = `700 ${clamp(labelR * 0.95, 8.5, 13)}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(p.id), x, y + 0.5);
      }
      ctx.globalAlpha = 1;
      this.hits.push({ id: p.id, x, y, r: labelR });
    }
  }

  _drawHeat2d(ctx, heat, s, vert, ox, oy) {
    const cv = this._heatImage(heat);
    ctx.save();
    if (vert) ctx.transform(0, -s, s, 0, ox, oy + L * s); else ctx.transform(s, 0, 0, s, ox, oy);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cv, heat.x0 ?? -1.5, heat.y0 ?? -1.5, heat.w ?? 21, heat.h ?? 12);
    ctx.restore();
  }

  _heatImage(heat) {
    if (!this._heatCanvas) this._heatCanvas = document.createElement('canvas');
    const cv = this._heatCanvas;
    if (this._heatKey !== heat) {
      cv.width = heat.nx; cv.height = heat.ny;
      const c = cv.getContext('2d'), img = c.createImageData(heat.nx, heat.ny);
      const mx = heat.max || 1;
      for (let i = 0; i < heat.grid.length; i++) {
        const [r, g, b, a] = heatColor(Math.sqrt(heat.grid[i] / mx));      // wortel: ook weinig bezochte plekken blijven zichtbaar
        img.data[4 * i] = r; img.data[4 * i + 1] = g; img.data[4 * i + 2] = b; img.data[4 * i + 3] = a * 255;
      }
      c.putImageData(img, 0, 0);
      this._heatKey = heat;
    }
    return cv;
  }

  _drawHull2d(ctx, ps, P, color) {
    const pts = hullOf(ps.map((p) => [p.x, p.y])).map((q) => P(q[0], q[1]));
    if (pts.length < 2) return;
    ctx.save(); ctx.lineJoin = 'round';
    if (pts.length >= 3) { this._poly(ctx, pts); ctx.fillStyle = withAlpha(color, 0.13); ctx.fill(); ctx.strokeStyle = withAlpha(color, 0.55); ctx.lineWidth = 1.5; ctx.stroke(); }
    else { ctx.strokeStyle = withAlpha(color, 0.55); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); ctx.stroke(); }
    ctx.restore();
  }

  _drawTrail(ctx, pts, color, r) {
    if (pts.length < 2) return;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let i = 1; i < pts.length; i++) {
      ctx.strokeStyle = withAlpha(color, 0.12 + 0.7 * (i / pts.length)); ctx.lineWidth = 1.5 + 2 * (i / pts.length);
      ctx.beginPath(); ctx.moveTo(pts[i - 1][0], pts[i - 1][1]); ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke();
    }
  }

  // ------------------------------------------------------------------ 3D
  _camera() {
    const az = this.azimuth, el = this.el, D = 46;
    const T = [L / 2, W / 2, 0.5];
    const C = [T[0] + D * Math.cos(el) * Math.sin(az), T[1] + D * Math.cos(el) * Math.cos(az), T[2] + D * Math.sin(el)];
    const f = norm(sub(T, C)), r = norm(cross([0, 0, 1], f)), u = cross(f, r);
    const F = 1000;
    const raw = (x, y, z) => { const d = [x - C[0], y - C[1], z - C[2]], zc = dot(d, f); return [(F * dot(d, r)) / zc, (-F * dot(d, u)) / zc, zc]; };
    // passend maken in het canvas: veld + marge + hoogte van de spelers
    const m = 1.7, pts = [];
    for (const x of [-m, L + m]) for (const y of [-m, W + m]) { pts.push(raw(x, y, 0)); pts.push(raw(x, y, 2.2)); }
    pts.push(raw(L / 2, -0.6, 2.55), raw(L / 2, W + 0.6, 2.55));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys);
    const pad = 8, k = Math.min((this.w - 2 * pad) / (bx1 - bx0), (this.h - 2 * pad) / (by1 - by0));
    const offx = (this.w - (bx1 - bx0) * k) / 2 - bx0 * k, offy = (this.h - (by1 - by0) * k) / 2 - by0 * k;
    const proj = (x, y, z = 0) => { const p = raw(x, y, z); return [p[0] * k + offx, p[1] * k + offy, p[2]]; };
    // schaal (pixels per meter) op de plek van een punt: gemeten aan een kleine verplaatsing
    const ppm = (x, y) => { const a = proj(x, y, 0), b = proj(x + 1, y, 0), c = proj(x, y + 1, 0); return (Math.hypot(a[0] - b[0], a[1] - b[1]) + Math.hypot(a[0] - c[0], a[1] - c[1])) / 2; };
    return { proj, ppm, f, C };
  }

  _draw3d(ctx, sc) {
    const { proj, ppm } = this._camera();
    const poly3 = (pts, z = 0) => pts.map((q) => proj(q[0], q[1], z));
    const m = 3.0;
    this._poly(ctx, poly3([[-m, -m], [L + m, -m], [L + m, W + m], [-m, W + m]])); ctx.fillStyle = PALETTE.free; ctx.fill();
    this._poly(ctx, poly3([[0, 0], [L, 0], [L, W], [0, W]])); ctx.fillStyle = PALETTE.court; ctx.fill();
    // warmtekaart (cellen)
    if (sc.heat) {
      const h = sc.heat, mx = h.max || 1;
      for (let j = 0; j < h.ny; j++) for (let i = 0; i < h.nx; i++) {
        const v = h.grid[j * h.nx + i]; if (v / mx < 0.02) continue;
        const [r, g, b, a] = heatColor(Math.sqrt(v / mx));
        const x0 = (h.x0 ?? -1.5) + i * 0.5, y0 = (h.y0 ?? -1.5) + j * 0.5;
        this._poly(ctx, poly3([[x0, y0], [x0 + 0.5, y0], [x0 + 0.5, y0 + 0.5], [x0, y0 + 0.5]]));
        ctx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},${a})`; ctx.fill();
      }
    }
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const line = (a, b, col, w) => { const p = proj(a[0], a[1], a[2] || 0), q = proj(b[0], b[1], b[2] || 0); ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); };
    const sMid = ppm(L / 2, W / 2);
    for (const x of [6, 12]) line([x, 0], [x, W], PALETTE.lineSoft, Math.max(1, sMid * 0.06));
    this._poly(ctx, poly3([[0, 0], [L, 0], [L, W], [0, W]])); ctx.strokeStyle = PALETTE.line; ctx.lineWidth = Math.max(1.5, sMid * 0.09); ctx.stroke();
    line([L / 2, 0], [L / 2, W], PALETTE.line, Math.max(1.5, sMid * 0.08));
    // teamvorm en sporen op de vloer
    if (sc.hulls) for (const t of [0, 1]) {
      const ps = sc.players.filter((p) => p.team === t && Number.isFinite(p.x) && p.inPlay);
      const hl = hullOf(ps.map((p) => [p.x, p.y]));
      if (hl.length >= 3) { this._poly(ctx, poly3(hl)); ctx.fillStyle = withAlpha(sc.colors[t], 0.14); ctx.fill(); ctx.strokeStyle = withAlpha(sc.colors[t], 0.55); ctx.lineWidth = 1.5; ctx.stroke(); }
    }
    for (const tr of sc.trails || []) this._drawTrail(ctx, tr.pts.map((q) => { const p = proj(q[0], q[1], 0); return [p[0], p[1]]; }), sc.colors[tr.team] || '#fff', 8);
    if (sc.means) for (const [id, mp] of sc.means) {
      const pl = sc.players.find((p) => p.id === id); if (!pl) continue;
      const circle = Array.from({ length: 20 }, (_, i) => [mp.x + 0.4 * Math.cos((i / 20) * 2 * Math.PI), mp.y + 0.4 * Math.sin((i / 20) * 2 * Math.PI)]);
      this._poly(ctx, poly3(circle)); ctx.strokeStyle = withAlpha(sc.colors[pl.team] || '#fff', 0.75); ctx.setLineDash([3, 3]); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    }

    // objecten op diepte sorteren (ver → dichtbij): spelers en het net
    const objs = [];
    for (const p of sc.players) if (Number.isFinite(p.x) && Number.isFinite(p.y)) objs.push({ kind: 'p', p, z: proj(p.x, p.y, 0.9)[2] });
    objs.push({ kind: 'net', z: proj(L / 2, W / 2, 1.8)[2] });
    objs.sort((a, b) => b.z - a.z);
    const anySel = sc.selected != null;
    for (const o of objs) {
      if (o.kind === 'net') this._drawNet3d(ctx, proj, sMid); else this._drawFigure3d(ctx, o.p, proj, ppm, sc, anySel);
    }
  }

  _drawNet3d(ctx, proj, sMid) {
    const y0 = -0.5, y1 = W + 0.5, zt = 2.43, zb = 1.43, x = L / 2;
    const q = [proj(x, y0, zb), proj(x, y1, zb), proj(x, y1, zt), proj(x, y0, zt)];
    this._poly(ctx, q); ctx.fillStyle = 'rgba(232,240,247,0.13)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,240,247,0.30)';
    ctx.beginPath();
    for (let z = zb; z <= zt + 1e-6; z += 0.25) { const a = proj(x, y0, z), b = proj(x, y1, z); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    for (let y = y0; y <= y1 + 1e-6; y += 0.5) { const a = proj(x, y, zb), b = proj(x, y, zt); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
    const a = proj(x, y0, zt), b = proj(x, y1, zt);
    ctx.strokeStyle = PALETTE.net; ctx.lineWidth = Math.max(2, sMid * 0.07); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    for (const yy of [-0.9, W + 0.9]) {
      const f = proj(x, yy, 0), t = proj(x, yy, 2.5);
      ctx.strokeStyle = '#cfd9e2'; ctx.lineWidth = Math.max(2, sMid * 0.09); ctx.beginPath(); ctx.moveTo(f[0], f[1]); ctx.lineTo(t[0], t[1]); ctx.stroke();
    }
  }

  _drawFigure3d(ctx, p, proj, ppm, sc, anySel) {
    const col = sc.colors[p.team] || '#9aabbb', sel = p.id === sc.selected;
    const a = p.alpha * (p.inPlay ? 1 : 0.4) * (anySel && !sel ? 0.6 : 1);
    const foot = proj(p.x, p.y, 0), head = proj(p.x, p.y, 1.78), hip = proj(p.x, p.y, 0.92), sh = proj(p.x, p.y, 1.46), hd = proj(p.x, p.y, 1.66);
    const pm = ppm(p.x, p.y);
    ctx.globalAlpha = a;
    // schaduw (cirkel op de vloer)
    const sh0 = Array.from({ length: 14 }, (_, i) => proj(p.x + 0.42 * Math.cos((i / 14) * 2 * Math.PI), p.y + 0.42 * Math.sin((i / 14) * 2 * Math.PI), 0));
    this._poly(ctx, sh0); ctx.fillStyle = PALETTE.shadow; ctx.fill();
    if (sel) { const ring = Array.from({ length: 20 }, (_, i) => proj(p.x + 0.7 * Math.cos((i / 20) * 2 * Math.PI), p.y + 0.7 * Math.sin((i / 20) * 2 * Math.PI), 0)); this._poly(ctx, ring); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.stroke(); }
    // benen
    ctx.lineCap = 'round';
    ctx.strokeStyle = shade(col, -0.45); ctx.lineWidth = Math.max(2, pm * 0.2);
    ctx.beginPath(); ctx.moveTo(foot[0], foot[1]); ctx.lineTo(hip[0], hip[1]); ctx.stroke();
    // romp
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(4, pm * 0.5);
    ctx.beginPath(); ctx.moveTo(hip[0], hip[1] - pm * 0.05); ctx.lineTo(sh[0], sh[1]); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = Math.max(1.2, pm * 0.12);
    ctx.beginPath(); ctx.moveTo(hip[0] - pm * 0.1, hip[1] - pm * 0.05); ctx.lineTo(sh[0] - pm * 0.1, sh[1]); ctx.stroke();
    // hoofd
    ctx.fillStyle = '#e9eef3'; ctx.beginPath(); ctx.arc(hd[0], hd[1] - pm * 0.05, Math.max(2.5, pm * 0.14), 0, 7); ctx.fill();
    // nummer
    if (sc.showIds !== false) {
      const fs = clamp(pm * 0.42, 8, 13);
      ctx.font = `700 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = textOn(col); ctx.fillText(String(p.id), (hip[0] + sh[0]) / 2, (hip[1] + sh[1]) / 2);
    }
    ctx.globalAlpha = 1;
    this.hits.push({ id: p.id, x: (hip[0] + sh[0]) / 2, y: (head[1] + foot[1]) / 2, r: Math.max(14, (foot[1] - head[1]) * 0.5) });
  }
}

// ---- kleine hulpfuncties ----
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };

function shade(hex, amt) {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const o = c.map((v) => clamp(Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt), 0, 255));
  return `rgb(${o[0]},${o[1]},${o[2]})`;
}

function hullOf(pts) {
  const p = pts.filter((q) => Number.isFinite(q[0])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
