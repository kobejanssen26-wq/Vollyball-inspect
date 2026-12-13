// Voorbereiden: eerste beeld tonen, uitsnede kiezen (slepen), kwaliteit en lengte kiezen, tijd inschatten.
import { S, $, $$, nl, fmtApprox, clamp, on } from './util.js';
import { ensureEngine } from './engine.js';
import { grabFrame, makeVideoSource } from '../engine/video.js';
import { planAnalysis } from '../engine/pipeline.js';

export const QUALITY = { fast: { analysisFps: 5, detSize: 640 }, normal: { analysisFps: 8, detSize: 960 }, best: { analysisFps: 10, detSize: 1280 } };
const MIN_CROP = 96;
const P = { quality: 'normal', len: 0, crop: null, W: 0, H: 0, dur: 0, msPerPx: null, benchFor: null };

const cropOrFull = () => P.crop || [0, 0, P.W, P.H];
const isFull = (c) => c[0] === 0 && c[1] === 0 && c[2] === P.W && c[3] === P.H;

function placeRect() {
  const [x, y, w, h] = cropOrFull(), r = $('cropRect');
  r.style.left = `${(x / P.W) * 100}%`; r.style.top = `${(y / P.H) * 100}%`; r.style.width = `${(w / P.W) * 100}%`; r.style.height = `${(h / P.H) * 100}%`;
  const full = isFull([x, y, w, h]);
  r.style.boxShadow = full ? 'none' : '';
  r.style.borderColor = full ? 'transparent' : '#fff';
  $$('i', r).forEach((i) => { i.style.display = full ? 'none' : ''; });
  $('prepInfo').textContent = `${P.W} × ${P.H} px · ${nl(P.dur, 1)} s${full ? '' : ` · uitsnede ${w} × ${h} px`}`;
  updateEstimate();
}

export function currentPlanSettings() {
  const q = QUALITY[P.quality];
  return { analysisFps: q.analysisFps, detSize: q.detSize, maxSeconds: P.len, crop: isFull(cropOrFull()) ? [] : cropOrFull() };
}

function estimateSeconds(q) {
  if (!P.msPerPx) return null;
  const plan = planAnalysis(P.W, P.H, P.dur, { ...q, maxSeconds: P.len, crop: isFull(cropOrFull()) ? [] : cropOrFull() });
  return { s: (plan.n * plan.dw * plan.dh * P.msPerPx * 1.3) / 1000, n: plan.n };
}

function updateEstimate() {
  const el = $('qualityEst');
  const e = estimateSeconds(QUALITY[P.quality]);
  if (e) el.textContent = `${e.n} beelden, naar schatting ${fmtApprox(e.s)} op dit toestel.`;
  else if (S.engine.status === 'error') el.textContent = 'Het AI-model kon niet geladen worden; zie het startscherm.';
  else el.textContent = 'De tijd wordt ingeschat zodra het AI-model geladen is…';
}

async function benchmark() {
  if (P.benchFor === S.video || !S.video || S.engine.status !== 'ready') return;
  P.benchFor = S.video;
  try {
    const plan = planAnalysis(P.W, P.H, P.dur, { detSize: 640, analysisFps: 1, crop: isFull(cropOrFull()) ? [] : cropOrFull() });
    const fr = await makeVideoSource(S.video).frame(Math.min(1, P.dur / 2), plan);
    await S.engine.detector.detect(fr.img, {});                       // opwarmen
    const t0 = performance.now();
    await S.engine.detector.detect(fr.img, {});
    P.msPerPx = (performance.now() - t0) / (plan.dw * plan.dh);
  } catch (e) { console.warn('benchmark mislukt', e); P.benchFor = null; }
  updateEstimate();
}

function setSeg(id, attr, val) { $$(`#${id} button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(val)))); }

export function initPrepare({ onBack, onStart }) {
  $('prepBack').addEventListener('click', onBack);
  $('startBtn').addEventListener('click', () => onStart(currentPlanSettings()));
  $$('#qualitySeg button').forEach((b) => b.addEventListener('click', () => { P.quality = b.dataset.q; setSeg('qualitySeg', 'q', P.quality); updateEstimate(); }));
  $$('#lengthSeg button').forEach((b) => b.addEventListener('click', () => { P.len = Number(b.dataset.len); setSeg('lengthSeg', 'len', P.len); updateEstimate(); }));
  $$('#cropPresets button').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.crop, W = P.W, H = P.H;
    P.crop = k === 'full' ? null : k === 'top' ? [0, 0, W, Math.round(H / 2)] : k === 'mid' ? [0, Math.round(H / 4), W, Math.round(H / 2)] : [0, Math.round(H / 2), W, H - Math.round(H / 2)];
    placeRect();
  }));
  on('engine', () => { if (S.current === 'prepare') { benchmark(); updateEstimate(); } });

  // slepen van het kader
  const rect = $('cropRect'), box = $('cropBox');
  let drag = null;
  rect.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('i');
    drag = { mode: handle ? handle.className : 'move', x0: e.clientX, y0: e.clientY, c: [...cropOrFull()] };
    rect.setPointerCapture(e.pointerId); e.preventDefault();
  });
  rect.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const sc = box.getBoundingClientRect().width / P.W;
    const dx = (e.clientX - drag.x0) / sc, dy = (e.clientY - drag.y0) / sc;
    let [x, y, w, h] = drag.c;
    const m = drag.mode;
    if (m === 'move') { x = clamp(x + dx, 0, P.W - w); y = clamp(y + dy, 0, P.H - h); }
    else {
      let x1 = x + w, y1 = y + h;
      if (m.includes('w')) x = clamp(x + dx, 0, x1 - MIN_CROP);
      if (m.includes('e')) x1 = clamp(x1 + dx, x + MIN_CROP, P.W);
      if (m.includes('n')) y = clamp(y + dy, 0, y1 - MIN_CROP);
      if (m.includes('s')) y1 = clamp(y1 + dy, y + MIN_CROP, P.H);
      w = x1 - x; h = y1 - y;
    }
    P.crop = [Math.round(x), Math.round(y), Math.round(w), Math.round(h)];
    placeRect();
  });
  const end = () => { drag = null; };
  rect.addEventListener('pointerup', end); rect.addEventListener('pointercancel', end);
}

/** Toont het voorbereidingsscherm voor de geladen video (S.video). presetCrop: bv. voor de voorbeeldvideo. */
export async function openPrepare({ presetCrop = null } = {}) {
  const v = S.video;
  P.W = v.videoWidth; P.H = v.videoHeight; P.dur = v.duration; P.crop = presetCrop; P.benchFor = null; P.msPerPx = null;
  P.quality = 'normal'; P.len = 0;
  setSeg('qualitySeg', 'q', P.quality); setSeg('lengthSeg', 'len', P.len);
  $('prepError').hidden = true;
  const cv = $('cropCanvas');
  $('cropBox').style.setProperty('--ar', String(P.W / P.H));
  const frame = await grabFrame(v, Math.min(1, v.duration / 2), 900);
  cv.width = frame.width; cv.height = frame.height;
  cv.getContext('2d').drawImage(frame, 0, 0);
  placeRect();
  ensureEngine().then(() => { if (S.current === 'prepare') benchmark(); });
}

export const prepState = P;
