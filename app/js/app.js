// Opstart en koppeling van de schermen: kiezen → voorbereiden → analyseren → resultaat.
import { S, $, go, toast, on } from './ui/util.js';
import { ensureEngine } from './ui/engine.js';
import { initHome } from './ui/home.js';
import { initPrepare, openPrepare, planChoice } from './ui/prepare.js';
import { runAnalysisView } from './ui/analyze.js';
import { initResult, showResultData, rebuild, stopPlayback } from './ui/result.js';
import { loadSettings, initSettings, openSheet, CAL_KEYS } from './ui/settings.js';
import { loadVideo, disposeVideo } from './engine/video.js';
import { ADJUST_DEFAULT } from './engine/settings.js';

const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function showError(id, msg) { const el = $(id); el.textContent = msg; el.hidden = !msg; }

function setVideo(v, name, isDemo) {
  const old = S.video;
  S.video = v; S.videoName = name; S.videoIsDemo = isDemo;
  $('videoHost').replaceChildren(v);
  if (old && old !== v) disposeVideo(old);
}

function busy(btn, label) {
  const keep = btn.innerHTML;
  btn.disabled = true; btn.textContent = label;
  return () => { btn.disabled = false; btn.innerHTML = keep; };
}

// ---------------------------------------------------------------- video kiezen
async function onPickFile(file) {
  showError('homeError', '');
  const done = busy($('pickBtn'), 'Video laden…');
  try {
    const v = await loadVideo(file);
    setVideo(v, file.name || 'Video', false);
    S.crop = null; S.raw = null; S.lastChoice = null;
    go('prepare');
    await openPrepare();
  } catch (e) {
    console.error(e);
    go('home');
    showError('homeError', (e && e.message) || 'De video kon niet geladen worden.');
  } finally { done(); }
}

async function onDemo() {
  showError('homeError', '');
  const done = busy($('demoBtn'), 'Voorbeeld laden…');
  try {
    const [vres, rres] = await Promise.all([fetch('sample/demo.mp4'), fetch('sample/demo_raw.json')]);
    if (!vres.ok || !rres.ok) throw new Error('De voorbeeldanalyse kon niet geladen worden.');
    const [buf, raw] = await Promise.all([vres.arrayBuffer(), rres.json()]);
    const v = await loadVideo(new Blob([buf], { type: 'video/mp4' }));
    setVideo(v, 'Voorbeeldanalyse', true);
    openResult(raw, 'Voorbeeldanalyse');
  } catch (e) {
    console.error(e);
    showError('homeError', (e && e.message) || 'De voorbeeldanalyse kon niet geladen worden.');
  } finally { done(); }
}

// ---------------------------------------------------------------- analyseren
async function onStart(plan) {
  showError('prepError', '');
  const btn = $('startBtn');
  if (S.engine.status !== 'ready') {
    const done = busy(btn, 'AI-model laden…');
    try { await ensureEngine(); } finally { done(); }
    if (S.engine.status !== 'ready') { showError('prepError', `Het AI-model kon niet geladen worden. ${S.engine.error || ''} Controleer je verbinding en probeer het opnieuw.`); return; }
  }
  S.settings.courtAdjust = { ...ADJUST_DEFAULT };
  S.lastChoice = planChoice();
  let out;
  try { out = await runAnalysisView({ ...S.settings, ...plan }); } catch (e) {
    console.error(e);
    go('prepare');
    showError('prepError', `De analyse is onderbroken: ${(e && e.message) || e}`);
    return;
  }
  if (out.mode === 'discard') { go('prepare'); return; }
  if (!out.raw || out.raw.frames.length < 3) {
    go('prepare');
    showError('prepError', 'Er zijn te weinig beelden geanalyseerd om iets te laten zien. Laat de analyse langer doorlopen.');
    return;
  }
  openResult(out.raw, S.videoName);
}

// ---------------------------------------------------------------- resultaat
function openResult(raw, title) {
  S.crop = raw.crop || null;
  go('result');
  try { showResultData({ raw, title }); } catch (e) {
    console.error(e);
    go(S.videoIsDemo ? 'home' : 'prepare');
    showError(S.videoIsDemo ? 'homeError' : 'prepError', `Het resultaat kon niet worden opgebouwd: ${(e && e.message) || e}`);
    return;
  }
  $('reanalyze').hidden = S.videoIsDemo;
}

async function onSettingsChange(keys) {
  if (!S.raw) return;
  toast('Opnieuw berekenen…', 1400);
  await nextPaint();
  try { rebuild({ reuseCal: !keys.some((k) => CAL_KEYS.has(k)) }); } catch (e) { console.error(e); toast('Dat is niet gelukt met deze instellingen.'); }
}

function boot() {
  loadSettings();
  initHome({ onPickFile, onDemo });
  initPrepare({ onBack: () => go('home'), onStart });
  initResult({ onBack: () => { stopPlayback(); go('home'); }, onSettings: openSheet });
  initSettings({ onChange: onSettingsChange });
  $('reanalyze').addEventListener('click', () => { stopPlayback(); go('prepare'); openPrepare({ presetCrop: S.crop, preset: S.lastChoice }); });
  const chip = $('engineChip');
  on('engine', () => { chip.classList.toggle('err', S.engine.status === 'error'); if (S.engine.status === 'error') chip.title = 'Tik om opnieuw te proberen'; });
  chip.addEventListener('click', () => { if (S.engine.status === 'error') { S.engine.promise = null; ensureEngine(); } });
  window.addEventListener('unhandledrejection', (e) => console.error('onverwerkte fout', e.reason));
  go('home');
  ensureEngine();
}

boot();
