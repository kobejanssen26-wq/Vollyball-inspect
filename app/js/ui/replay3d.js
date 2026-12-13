// De 3D-weergave ("replay"): het veld in perspectief met net en palen, spelers als figuren die bewegen zoals de AI ze in de video zag
// (armen, benen, sprongen), een ring en spoor onder de gekozen speler, een label bij herkende bewegingen (smash, blok, service, set)
// en een kader met snelheid en tijd. De figuren komen uit avatar.js; zonder houding staat een speler in rust.
// Het figuur is zo plat als het beeld waaruit het komt (een kartonnen figuur die altijd naar de kijker draait); diepte wordt niet verzonnen.
import { KP, ACTION_LABEL, ACTION_COLOR } from '../engine/actions.js';
import { restFigure, tidyFigure } from '../engine/avatar.js';

const L = 18, W = 9;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SKIN = ['#f1c9a5', '#e2b08a', '#c98a5b', '#8f5a3a', '#f4d3b6'];
const HAIR = ['#2a1b12', '#4b3322', '#8b6a3a', '#17130f', '#c8a35a'];

export const STYLE = {
  bg0: '#071a22', bg1: '#0d3341', free: '#0f4252', freeEdge: '#164f61',
  wood0: '#d79a58', wood1: '#bf7d40', board: 'rgba(90,50,18,0.10)', line: '#f6f1e6', lineSoft: 'rgba(246,241,230,0.5)',
  shadow: 'rgba(5,12,16,0.38)', ink: '#e8f0f6', red: '#ff4d4d', post: '#2f6bd8',
};

const hex = (h) => { const s = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)); };
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const rgbOf = (c) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
const shade = (h, amt) => { const c = typeof h === 'string' ? hex(h) : h; return c.map((v) => clamp(Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt), 0, 255)); };
const textOn = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? '#0b1118' : '#ffffff'; };
const roundRect = (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };

/** Tekent de hele 3D-weergave. r = CourtRenderer (camera, afmetingen, treffers), sc = scène (zie result.js: scene()). */
export function drawReplay3d(r, ctx, sc) {
  const { proj, ppm, right } = r._camera();
  const w = r.w, h = r.h;
  // achtergrond
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, STYLE.bg0); bg.addColorStop(1, STYLE.bg1);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  const poly3 = (pts, z = 0) => pts.map((q) => proj(q[0], q[1], z));
  const fill = (pts, style) => { r._poly(ctx, pts); ctx.fillStyle = style; ctx.fill(); };
  const m = 3.2;
  fill(poly3([[-m, -m], [L + m, -m], [L + m, W + m], [-m, W + m]]), STYLE.free);
  ctx.strokeStyle = STYLE.freeEdge; ctx.lineWidth = 1; r._poly(ctx, poly3([[-m, -m], [L + m, -m], [L + m, W + m], [-m, W + m]])); ctx.stroke();
  // het speelveld: hout met plankjes
  const corners = poly3([[0, 0], [L, 0], [L, W], [0, W]]);
  const wood = ctx.createLinearGradient(corners[0][0], corners[0][1], corners[2][0], corners[2][1]);
  wood.addColorStop(0, STYLE.wood0); wood.addColorStop(1, STYLE.wood1);
  fill(corners, wood);
  const sMid = ppm(L / 2, W / 2);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const seg = (a, b, col, lw, z = 0) => { const p = proj(a[0], a[1], z), q = proj(b[0], b[1], z); ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); };
  for (let y = 0.45; y < W; y += 0.45) seg([0, y], [L, y], STYLE.board, Math.max(0.6, sMid * 0.03));
  for (const x of [6, 12]) seg([x, 0], [x, W], STYLE.lineSoft, Math.max(1, sMid * 0.06));
  r._poly(ctx, corners); ctx.strokeStyle = STYLE.line; ctx.lineWidth = Math.max(1.6, sMid * 0.09); ctx.stroke();
  seg([L / 2, 0], [L / 2, W], STYLE.line, Math.max(1.6, sMid * 0.08));

  // teamvorm op de vloer (optioneel)
  if (sc.hulls) for (const t of [0, 1]) {
    const hl = hullOf(sc.players.filter((p) => p.team === t && Number.isFinite(p.x) && p.inPlay).map((p) => [p.x, p.y]));
    if (hl.length >= 3) { r._poly(ctx, poly3(hl)); ctx.fillStyle = rgba(hex(sc.colors[t]), 0.16); ctx.fill(); ctx.strokeStyle = rgba(hex(sc.colors[t]), 0.6); ctx.lineWidth = 1.5; ctx.stroke(); }
  }
  // sporen (rood bij de gekozen of actieve speler, anders in teamkleur)
  for (const tr of sc.trails || []) {
    const hot = tr.id === sc.selected || (sc.active && sc.active.has(tr.id));
    const pts = tr.pts.map((q) => proj(q[0], q[1], 0.02));
    if (pts.length < 2) continue;
    const col = hot ? hex(STYLE.red) : hex(sc.colors[tr.team] || '#ffffff');
    for (let i = 1; i < pts.length; i++) {
      const k = i / pts.length;
      ctx.strokeStyle = rgba(col, 0.15 + 0.8 * k); ctx.lineWidth = (hot ? 1.6 : 1.1) + (hot ? 2.2 : 1.4) * k;
      ctx.beginPath(); ctx.moveTo(pts[i - 1][0], pts[i - 1][1]); ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke();
    }
  }
  // gemiddelde plek van de gekozen speler
  if (sc.means) for (const [id, mp] of sc.means) {
    const pl = sc.players.find((p) => p.id === id); if (!pl) continue;
    const circle = Array.from({ length: 24 }, (_, i) => [mp.x + 0.45 * Math.cos((i / 24) * 2 * Math.PI), mp.y + 0.45 * Math.sin((i / 24) * 2 * Math.PI)]);
    r._poly(ctx, poly3(circle)); ctx.strokeStyle = rgba(hex(sc.colors[pl.team] || '#ffffff'), 0.8); ctx.setLineDash([4, 4]); ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]);
  }
  // ringen en schaduwen onder de spelers (op de vloer, dus vóór alle staande dingen)
  const anySel = sc.selected != null;
  for (const p of sc.players) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const fig = sc.figures && sc.figures.get(p.id);
    const air = fig ? clamp(fig.jump, 0, 0.8) : 0;
    const circle = (rad, n = 22) => Array.from({ length: n }, (_, i) => proj(p.x + rad * Math.cos((i / n) * 2 * Math.PI), p.y + rad * Math.sin((i / n) * 2 * Math.PI), 0.01));
    r._poly(ctx, circle(0.42 - 0.12 * air)); ctx.fillStyle = `rgba(4,10,14,${0.34 - 0.16 * air})`; ctx.fill();          // schaduw wordt kleiner en lichter bij een sprong
    const sel = p.id === sc.selected, act = sc.active && sc.active.get(p.id);
    if (sel || act) {
      const col = hex(sc.colors[p.team] || '#ffffff');
      const a = p.alpha * (act ? 0.5 + 0.5 * act.k : 1);
      r._poly(ctx, circle(0.78)); ctx.strokeStyle = rgba(col, 0.28 * a); ctx.lineWidth = Math.max(5, sMid * 0.3); ctx.stroke();
      ctx.strokeStyle = rgba(col, 0.95 * a); ctx.lineWidth = Math.max(2, sMid * 0.1); ctx.stroke();
    }
  }

  // staande objecten van ver naar dichtbij: net (in stukken), palen en spelers
  const objs = [];
  const netY = [];
  for (let y = -0.5; y < W + 0.5 - 1e-6; y += 1.25) netY.push(y);
  for (const y0 of netY) objs.push({ kind: 'net', y0, y1: Math.min(W + 0.5, y0 + 1.25), z: proj(L / 2, (y0 + Math.min(W + 0.5, y0 + 1.25)) / 2, 1.2)[2] });
  for (const y of [-0.9, W + 0.9]) objs.push({ kind: 'post', y, z: proj(L / 2, y, 1.2)[2] });
  for (const p of sc.players) if (Number.isFinite(p.x) && Number.isFinite(p.y)) objs.push({ kind: 'p', p, z: proj(p.x, p.y, 0.9)[2] });
  if (sc.ball) objs.push({ kind: 'ball', z: proj(sc.ball.x, sc.ball.y, sc.ball.z || 1)[2] });
  objs.sort((a, b) => b.z - a.z);
  for (const o of objs) {
    if (o.kind === 'net') drawNetPart(ctx, proj, o.y0, o.y1, sMid);
    else if (o.kind === 'post') drawPost(ctx, proj, o.y, sMid);
    else if (o.kind === 'ball') drawBall(ctx, proj, ppm, sc.ball);
    else drawPlayer(r, ctx, o.p, sc, proj, ppm, right, anySel);
  }
  drawHud(r, ctx, sc);
}

// ------------------------------------------------------------------ net en palen
function drawNetPart(ctx, proj, y0, y1, sMid) {
  const x = L / 2, zt = 2.43, zb = 1.43;
  const q = [proj(x, y0, zb), proj(x, y1, zb), proj(x, y1, zt), proj(x, y0, zt)];
  ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
  ctx.fillStyle = 'rgba(236,244,250,0.11)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(236,244,250,0.34)'; ctx.beginPath();
  for (let z = zb; z <= zt + 1e-6; z += 0.1) { const a = proj(x, y0, z), b = proj(x, y1, z); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  for (let y = Math.ceil(y0 / 0.1) * 0.1; y <= y1 + 1e-6; y += 0.1) { const a = proj(x, y, zb), b = proj(x, y, zt); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  ctx.stroke();
  const a = proj(x, y0, zt), b = proj(x, y1, zt);                                  // witte band bovenaan
  ctx.strokeStyle = '#f4f7fa'; ctx.lineWidth = Math.max(2, sMid * 0.07); ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.lineCap = 'round';
  const c = proj(x, y0, zb), d = proj(x, y1, zb);
  ctx.strokeStyle = 'rgba(244,247,250,0.75)'; ctx.lineWidth = Math.max(1.2, sMid * 0.035); ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
}

function drawPost(ctx, proj, y, sMid) {
  const x = L / 2, f = proj(x, y, 0), t = proj(x, y, 2.55), pad = proj(x, y, 1.2), padTop = proj(x, y, 2.2);
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#8795a1'; ctx.lineWidth = Math.max(2.5, sMid * 0.1); ctx.beginPath(); ctx.moveTo(f[0], f[1]); ctx.lineTo(t[0], t[1]); ctx.stroke();
  ctx.strokeStyle = STYLE.post; ctx.lineWidth = Math.max(4, sMid * 0.2); ctx.beginPath(); ctx.moveTo(pad[0], pad[1]); ctx.lineTo(padTop[0], padTop[1]); ctx.stroke();
}

function drawBall(ctx, proj, ppm, b) {
  const p = proj(b.x, b.y, b.z || 1), pm = ppm(b.x, b.y), rad = Math.max(3, pm * 0.12);
  if (b.trail && b.trail.length > 1) {
    for (let i = 1; i < b.trail.length; i++) {
      const a = proj(b.trail[i - 1][0], b.trail[i - 1][1], b.trail[i - 1][2] || 1), c = proj(b.trail[i][0], b.trail[i][1], b.trail[i][2] || 1), k = i / b.trail.length;
      ctx.strokeStyle = `rgba(255,214,90,${0.15 + 0.6 * k})`; ctx.lineWidth = 1 + 2.4 * k; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); ctx.stroke();
    }
  }
  ctx.fillStyle = '#ffd65a'; ctx.strokeStyle = '#a8741a'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, 7); ctx.fill(); ctx.stroke();
}

// ------------------------------------------------------------------ spelers
function drawPlayer(r, ctx, p, sc, proj, ppm, right, anySel) {
  const fig = (sc.figures && sc.figures.get(p.id)) || null;
  const f = fig || restFigure();
  const sel = p.id === sc.selected, act = sc.active && sc.active.get(p.id);
  const a = p.alpha * (p.inPlay ? 1 : 0.4) * (anySel && !sel && !act ? 0.62 : 1);
  const shirt = hex((sc.shirts && sc.shirts[p.team]) || sc.colors[p.team] || '#9aabbb');
  const team = hex(sc.colors[p.team] || '#9aabbb');
  const pm = ppm(p.x, p.y);
  const rx = right[0], ry = right[1];
  const J = (j) => proj(p.x + f.lat[j] * rx, p.y + f.lat[j] * ry, Math.max(0, f.up[j]));
  const pts = []; for (let j = 0; j < 17; j++) pts.push(J(j));
  ctx.globalAlpha = a;
  const skin = hex(SKIN[p.id % SKIN.length]), hair = hex(HAIR[(p.id * 3) % HAIR.length]);
  const tiny = pm < 9;
  const outline = (w) => w + Math.max(1.4, pm * 0.035);
  const limb = (i, j, wm, col) => {
    const A = pts[i], B = pts[j];
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(6,12,16,0.5)'; ctx.lineWidth = outline(wm * pm); ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
    ctx.strokeStyle = rgbOf(col); ctx.lineWidth = wm * pm; ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke();
  };
  const mid = (i, j, k = 0.5) => [pts[i][0] + (pts[j][0] - pts[i][0]) * k, pts[i][1] + (pts[j][1] - pts[i][1]) * k];
  const shorts = shade(shirt, -0.62), legCol = skin;

  // benen: bovenbeen in broek, onderbeen huid, schoen
  for (const [h, k, an] of [[KP.lhip, KP.lkne, KP.lank], [KP.rhip, KP.rkne, KP.rank]]) {
    limb(k, an, 0.1, legCol);
    limb(h, k, 0.16, shorts);
    ctx.fillStyle = '#f2f4f6'; ctx.strokeStyle = 'rgba(6,12,16,0.55)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(pts[an][0], pts[an][1] + pm * 0.03, Math.max(1.8, pm * 0.1), Math.max(1.2, pm * 0.05), 0, 0, 7); ctx.fill(); ctx.stroke();
  }
  // romp: veelhoek van schouders naar heupen (minimaal even breed als een romp is)
  const sM = mid(KP.lsho, KP.rsho), pM = mid(KP.lhip, KP.rhip);
  const ax = sM[0] - pM[0], ay = sM[1] - pM[1], al = Math.hypot(ax, ay) || 1, nx = -ay / al, ny = ax / al;
  const wS = Math.max(Math.hypot(pts[KP.lsho][0] - pts[KP.rsho][0], pts[KP.lsho][1] - pts[KP.rsho][1]), pm * 0.36);
  const wH = Math.max(Math.hypot(pts[KP.lhip][0] - pts[KP.rhip][0], pts[KP.lhip][1] - pts[KP.rhip][1]), pm * 0.3);
  const torso = [[sM[0] + nx * wS / 2, sM[1] + ny * wS / 2], [sM[0] - nx * wS / 2, sM[1] - ny * wS / 2], [pM[0] - nx * wH / 2, pM[1] - ny * wH / 2], [pM[0] + nx * wH / 2, pM[1] + ny * wH / 2]];
  const tpath = () => { ctx.beginPath(); torso.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); };
  ctx.lineJoin = 'round';
  tpath(); ctx.strokeStyle = 'rgba(6,12,16,0.5)'; ctx.lineWidth = Math.max(2.4, pm * 0.12) + 1.4; ctx.stroke();
  tpath(); ctx.fillStyle = rgbOf(shirt); ctx.fill(); ctx.strokeStyle = rgbOf(shirt); ctx.lineWidth = Math.max(2.4, pm * 0.12); ctx.stroke();
  if (!tiny) {                                                                       // lichte rand links, donkerder rechts: geeft volume
    ctx.strokeStyle = rgba(shade(shirt, 0.35), 0.5); ctx.lineWidth = Math.max(1, pm * 0.05); ctx.beginPath(); ctx.moveTo(torso[0][0], torso[0][1]); ctx.lineTo(torso[3][0], torso[3][1]); ctx.stroke();
    ctx.strokeStyle = rgba(shade(shirt, -0.45), 0.45); ctx.beginPath(); ctx.moveTo(torso[1][0], torso[1][1]); ctx.lineTo(torso[2][0], torso[2][1]); ctx.stroke();
  }
  // hoofd
  const hp = [KP.nose, KP.leye, KP.reye, KP.lear, KP.rear].map((j) => pts[j]);
  const hx = hp.reduce((s, q) => s + q[0], 0) / hp.length, hy = hp.reduce((s, q) => s + q[1], 0) / hp.length;
  const hr = Math.max(2.6, pm * 0.12);
  ctx.fillStyle = rgbOf(skin); ctx.strokeStyle = 'rgba(6,12,16,0.55)'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(hx, hy - hr * 0.1, hr, 0, 7); ctx.fill(); ctx.stroke();
  ctx.fillStyle = rgbOf(hair); ctx.beginPath(); ctx.arc(hx, hy - hr * 0.2, hr * 1.02, Math.PI * 1.02, Math.PI * 1.98); ctx.fill();
  // armen: bovenarm in mouw (teamkleur), onderarm huid, hand
  const arms = [[KP.lsho, KP.lelb, KP.lwri], [KP.rsho, KP.relb, KP.rwri]].sort((u, v) => f.up[u[2]] - f.up[v[2]]);      // de hoogste arm bovenop
  for (const [s, e, wr] of arms) {
    limb(e, wr, 0.075, skin);
    limb(s, e, 0.105, shirt);
    ctx.fillStyle = rgbOf(skin); ctx.strokeStyle = 'rgba(6,12,16,0.55)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(pts[wr][0], pts[wr][1], Math.max(1.8, pm * 0.058), 0, 7); ctx.fill(); ctx.stroke();
  }
  // nummer op de borst
  if (sc.showIds !== false && !tiny) {
    const fs = clamp(pm * 0.34, 8, 13);
    ctx.font = `800 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const c = [(sM[0] + pM[0]) / 2, (sM[1] + pM[1]) / 2];
    ctx.fillStyle = textOn(shirt); ctx.fillText(String(p.id), c[0], c[1] + 0.5);
  }
  // teamkleur als stipje boven het hoofd (of boven een opgestoken hand), zodat het team ook bij gelijke shirts te zien is
  let topY = hy - hr * 1.5;
  for (const wr of [KP.lwri, KP.rwri]) if (f.up[wr] > f.up[KP.nose]) topY = Math.min(topY, pts[wr][1] - 6);
  ctx.fillStyle = rgbOf(team); ctx.beginPath(); ctx.arc(hx, topY - 4, Math.max(2, pm * 0.05), 0, 7); ctx.fill();
  ctx.globalAlpha = 1;
  // label bij een herkende beweging
  if (act) drawBubble(ctx, hx, topY - Math.max(10, pm * 0.12), act, p, a);
  r.hits.push({ id: p.id, x: (sM[0] + pM[0]) / 2, y: (hy + pts[KP.lank][1]) / 2, r: Math.max(14, Math.abs(pts[KP.lank][1] - hy) * 0.55) });
}

function drawBubble(ctx, x, y, act, p, alpha) {
  const col = ACTION_COLOR[act.type] || '#ffffff';
  const text = ACTION_LABEL[act.type] || act.type;
  ctx.font = '800 10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 14, h = 17, X = x - w / 2, Y = y - h - 5;
  ctx.globalAlpha = clamp(act.k, 0, 1) * Math.max(0.5, alpha);
  roundRect(ctx, X, Y, w, h, 8.5); ctx.fillStyle = 'rgba(8,16,22,0.88)'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke();
  ctx.fillStyle = col; ctx.fillText(text, x, Y + h / 2 + 0.5);
  ctx.beginPath(); ctx.moveTo(x - 3.5, Y + h); ctx.lineTo(x, Y + h + 4.5); ctx.lineTo(x + 3.5, Y + h); ctx.closePath(); ctx.fillStyle = 'rgba(8,16,22,0.88)'; ctx.fill();
  ctx.globalAlpha = 1;
}

// ------------------------------------------------------------------ kader (HUD)
function drawHud(r, ctx, sc) {
  const w = r.w;
  const hud = sc.hud;
  if (hud) {
    const sp = `${String(hud.speed).replace('.', ',')}×`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const txt = (t, y, font, fill) => { ctx.font = font; ctx.lineJoin = 'round'; ctx.lineWidth = 3.2; ctx.strokeStyle = 'rgba(6,14,20,0.85)'; ctx.strokeText(t, 10, y); ctx.fillStyle = fill; ctx.fillText(t, 10, y); };
    txt(hud.speed < 1 ? `3D REPLAY · SLOW MOTION ${sp}` : `3D REPLAY · ${sp}`, 62, '800 10px system-ui, sans-serif', 'rgba(240,246,250,0.92)');
    txt(hud.clock, 77, '700 12px system-ui, sans-serif', '#ffffff');
  }
  const b = sc.banner;
  if (b && w > 200) {
    // een compacte pil rechts naast de klok: soort handeling, nummer en hoe zeker de AI is (het blijft een schatting)
    const col = ACTION_COLOR[b.type] || '#fff';
    const label = `${ACTION_LABEL[b.type] || b.type} #${b.id}`, sub = `${Math.round(b.conf * 100)}%`;
    ctx.font = '800 12px system-ui, sans-serif';
    const lw = ctx.measureText(label).width;
    ctx.font = '700 10px system-ui, sans-serif';
    const sw = ctx.measureText(sub).width;
    const pw = lw + sw + 34, ph = 26, X = w - 10 - pw, Y = 56;
    ctx.globalAlpha = clamp(b.k, 0, 1);
    roundRect(ctx, X, Y, pw, ph, 13); ctx.fillStyle = 'rgba(8,16,22,0.86)'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X + 12, Y + ph / 2, 3.5, 0, 7); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = '800 12px system-ui, sans-serif'; ctx.fillStyle = col; ctx.fillText(label, X + 21, Y + ph / 2 + 0.5);
    ctx.font = '700 10px system-ui, sans-serif'; ctx.fillStyle = 'rgba(232,240,246,0.72)'; ctx.fillText(sub, X + 21 + lw + 6, Y + ph / 2 + 0.5);
    ctx.globalAlpha = 1;
  }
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

export { tidyFigure };
