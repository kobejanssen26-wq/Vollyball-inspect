// Voorbereiden: beeld tonen, stuk van de video kiezen (begin + lengte), uitsnede kiezen (slepen), kwaliteit kiezen, tijd inschatten.
import { S, $, $$, h, nl, fmtApprox, fmtDur, fmtClock, clamp, on } from './util.js';
import { ensureEngine } from './engine.js';
import { grabFrame, makeVideoSource } from '../engine/video.js';
import { planAnalysis } from '../engine/pipeline.js';

export const QUALITY = { fast: { analysisFps: 5, detSize: 640 }, normal: { analysisFps: 8, detSize: 960 }, best: { analysisFps: 10, detSize: 1280 } };
const MIN_CROP = 96;
const SHORT_VIDEO_S = 20;          // korter dan dit: geen keuze van een stuk nodig, de hele video is het stuk
const LONG_VIDEO_S = 150;          // langer dan dit: standaard maar een minuut analyseren
const P = { quality: 'normal', touched: false, autoQuality: false, len: 0, start: 0, crop: null, W: 0, H: 0, dur: 0, msPerPx: null, benchFor: null };

const cropOrFull = () => P.crop || [0, 0, P.W, P.H];
const isFull = (c) => c[0] === 0 && c[1] === 0 && c[2] === P.W && c[3] === P.H;

/** Begin, einde en lengte (s) van het gekozen stuk. */
function rangeInfo() {
  const start = clamp(P.start, 0, Math.max(0, P.dur - 1));
  const end = P.len > 0 ? Math.min(P.dur, start + P.len) : P.dur;
  return { start, end, secs: Math.max(0, end - start) };
}

function updateRange() {
  const r = rangeInfo();
  $('rangeLbl').replaceChildren(`${fmtClock(r.start)} – ${fmtClock(r.end)}`, h('span', {}, `  ·  ${fmtDur(r.secs)}`));
}

function placeRect() {
  const [x, y, w, h2] = cropOrFull(), r = $('cropRect');
  r.style.left = `${(x / P.W) * 100}%`; r.style.top = `${(y / P.H) * 100}%`; r.style.width = `${(w / P.W) * 100}%`; r.style.height = `${(h2 / P.H) * 100}%`;
  const full = isFull([x, y, w, h2]);
  r.style.boxShadow = full ? 'none' : '';
  r.style.borderColor = full ? 'transparent' : '#fff';
  $$('i', r).forEach((i) => { i.style.display = full ? 'none' : ''; });
  $('prepInfo').textContent = `${P.W} × ${P.H} px · ${nl(P.dur, 1)} s${full ? '' : ` · uitsnede ${w} × ${h2} px`}`;
  updateEstimate();
}

export function currentPlanSettings() {
  const q = QUALITY[P.quality];
  return { analysisFps: q.analysisFps, detSize: q.detSize, startSeconds: rangeInfo().start, maxSeconds: P.len, crop: isFull(cropOrFull()) ? [] : cropOrFull() };
}

/** De gekozen opties, om bij "opnieuw analyseren" terug te zetten. */
export const planChoice = () => ({ start: P.start, len: P.len, quality: P.quality });

function planFor(q) {
  return planAnalysis(P.W, P.H, P.dur, { ...q, startSeconds: P.start, maxSeconds: P.len, crop: isFull(cropOrFull()) ? [] : cropOrFull() });
}

function estimateSeconds(q) {
  if (!P.msPerPx) return null;
  const plan = planFor(q);
  const withPose = S.settings.poses !== false ? 1.55 : 1;                 // de houdingsstap kost ongeveer de helft extra (gemeten: 0,3 s per beeld naast 0,6 s voor de spelers)
  return { s: (plan.n * plan.dw * plan.dh * P.msPerPx * 1.3 * withPose) / 1000, n: plan.n };
}

function updateEstimate() {
  const el = $('qualityEst');
  const e = estimateSeconds(QUALITY[P.quality]);
  if (e) {
    let txt = `${e.n} beelden, naar schatting ${fmtApprox(e.s)} op dit toestel.`;
    if (P.autoQuality) txt += ' Snel is gekozen omdat dit toestel er bij Normaal lang over zou doen; je kunt dat hierboven aanpassen.';
    else if (e.s > 900) txt += ' Dat is lang: kies een korter stuk of de kwaliteit Snel.';
    el.textContent = txt;
  } else if (S.engine.status === 'error') el.textContent = 'Het AI-model kon niet geladen worden; zie het startscherm.';
  else el.textContent = 'De tijd wordt ingeschat zodra het AI-model geladen is…';
}

async function benchmark() {
  if (P.benchFor === S.video || !S.video || S.engine.status !== 'ready') return;
  P.benchFor = S.video;
  try {
    const plan = planAnalysis(P.W, P.H, P.dur, { detSize: 640, analysisFps: 1, crop: isFull(cropOrFull()) ? [] : cropOrFull() });
    const fr = await makeVideoSource(S.video).frame(Math.min(P.start + 1, P.dur / 2), plan);
    await S.engine.detector.detect(fr.img, {});                       // opwarmen
    const t0 = performance.now();
    await S.engine.detector.detect(fr.img, {});
    P.msPerPx = (performance.now() - t0) / (plan.dw * plan.dh);
    // nog niets zelf gekozen en Normaal duurt op dit toestel erg lang: begin dan met Snel
    if (!P.touched && P.quality === 'normal') {
      const n = estimateSeconds(QUALITY.normal), f = estimateSeconds(QUALITY.fast);
      if (n && f && n.s > 300 && f.s < n.s) { P.quality = 'fast'; P.autoQuality = true; setSeg('qualitySeg', 'q', P.quality); }
    }
  } catch (e) { console.warn('benchmark mislukt', e); P.benchFor = null; }
  updateEstimate();
}

function setSeg(id, attr, val) { $$(`#${id} button`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(val)))); }

// Voorbeeldbeeld op het gekozen beginpunt; bij snel slepen alleen het laatste verzoek uitvoeren.
let frameBusy = false, frameWant = null;
async function showFrameAt(t) {
  frameWant = t;
  if (frameBusy) return;
  frameBusy = true;
  try {
    while (frameWant !== null) {
      const tt = frameWant; frameWant = null;
      const frame = await grabFrame(S.video, tt, 900);
      const cv = $('cropCanvas');
      if (cv.width !== frame.width || cv.height !== frame.height) { cv.width = frame.width; cv.height = frame.height; }
      cv.getContext('2d').drawImage(frame, 0, 0);
    }
  } catch (e) { /* beeld niet beschikbaar: het vorige blijft staan */ } finally { frameBusy = false; }
}
const previewTime = () => clamp(rangeInfo().start + 0.5, 0, Math.max(0, P.dur - 0.1));

export function initPrepare({ onBack, onStart }) {
  $('prepBack').addEventListener('click', onBack);
  $('startBtn').addEventListener('click', () => onStart(currentPlanSettings()));
  $$('#qualitySeg button').forEach((b) => b.addEventListener('click', () => { P.quality = b.dataset.q; P.touched = true; P.autoQuality = false; setSeg('qualitySeg', 'q', P.quality); updateEstimate(); }));
  $$('#lengthSeg button').forEach((b) => b.addEventListener('click', () => { P.len = Number(b.dataset.len); setSeg('lengthSeg', 'len', P.len); updateRange(); updateEstimate(); }));
  $('startSlider').addEventListener('input', (e) => { P.start = Number(e.target.value); updateRange(); updateEstimate(); showFrameAt(previewTime()); });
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
    let [x, y, w, h2] = drag.c;
    const m = drag.mode;
    if (m === 'move') { x = clamp(x + dx, 0, P.W - w); y = clamp(y + dy, 0, P.H - h2); }
    else {
      let x1 = x + w, y1 = y + h2;
      if (m.includes('w')) x = clamp(x + dx, 0, x1 - MIN_CROP);
      if (m.includes('e')) x1 = clamp(x1 + dx, x + MIN_CROP, P.W);
      if (m.includes('n')) y = clamp(y + dy, 0, y1 - MIN_CROP);
      if (m.includes('s')) y1 = clamp(y1 + dy, y + MIN_CROP, P.H);
      w = x1 - x; h2 = y1 - y;
    }
    P.crop = [Math.round(x), Math.round(y), Math.round(w), Math.round(h2)];
    placeRect();
  });
  const end = () => { drag = null; };
  rect.addEventListener('pointerup', end); rect.addEventListener('pointercancel', end);
}

/**
 * Toont het voorbereidingsscherm voor de geladen video (S.video).
 * presetCrop: bv. voor de voorbeeldvideo of bij opnieuw analyseren; preset: eerder gekozen { start, len, quality }.
 */
export async function openPrepare({ presetCrop = null, preset = null } = {}) {
  const v = S.video;
  P.W = v.videoWidth; P.H = v.videoHeight; P.dur = v.duration; P.crop = presetCrop; P.benchFor = null; P.msPerPx = null;
  P.touched = !!preset; P.autoQuality = false;
  P.quality = preset && QUALITY[preset.quality] ? preset.quality : 'normal';
  P.len = preset ? Number(preset.len) || 0 : (P.dur > LONG_VIDEO_S ? 60 : 0);
  const room = Math.max(0, P.dur - Math.min(10, P.dur * 0.5));          // er moet altijd minstens ~10 s overblijven
  P.start = clamp(preset ? Number(preset.start) || 0 : 0, 0, room);
  setSeg('qualitySeg', 'q', P.quality); setSeg('lengthSeg', 'len', P.len);
  const sl = $('startSlider');
  sl.max = String(room); sl.value = String(P.start);
  $('rangeOpt').hidden = P.dur <= SHORT_VIDEO_S;
  $('prepError').hidden = true;
  $('cropBox').style.setProperty('--ar', String(P.W / P.H));
  updateRange();
  await showFrameAt(previewTime());
  placeRect();
  ensureEngine().then(() => { if (S.current === 'prepare') benchmark(); });
}

export const prepState = P;
