// Opstart en koppeling van de schermen: kiezen → voorbereiden → analyseren → resultaat.
import { S, $, go, toast, on } from './ui/util.js';
import { ensureEngine, ensurePose } from './ui/engine.js';
import { initHome } from './ui/home.js';
import { initPrepare, openPrepare, planChoice } from './ui/prepare.js';
import { runAnalysisView, runPoseView } from './ui/analyze.js';
import { buildResult } from './engine/builder.js';
import { initResult, showResultData, rebuild, stopPlayback, videoAttached } from './ui/result.js';
import { saveAnalysis, loadAnalysis, updateMeta, makeThumb } from './ui/library.js';
import { loadSettings, initSettings, openSheet, CAL_KEYS } from './ui/settings.js';
import { loadVideo, disposeVideo, VirtualVideo } from './engine/video.js';
import { ADJUST_DEFAULT } from './engine/settings.js';

const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function showError(id, msg) { const el = $(id); el.textContent = msg; el.hidden = !msg; }

function setVideo(v, name, isDemo) {
  const old = S.video;
  S.video = v; S.videoName = name; S.videoIsDemo = isDemo;
  if (v instanceof Node) $('videoHost').replaceChildren(v); else $('videoHost').replaceChildren();   // een VirtualVideo heeft geen element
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
    S.crop = null; S.raw = null; S.lastChoice = null; S.libraryId = null;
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
    S.libraryId = null;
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
  S.libraryId = null;
  const wantPose = S.settings.poses !== false;
  if (wantPose) ensurePose();                                    // het houdingsmodel alvast laden terwijl de video wordt geanalyseerd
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
  if (wantPose && out.mode !== 'keep') await addPoses(out.raw);
  const thumb = await makeThumb(S.video, out.raw.crop, out.raw.frames[0].t + 0.5);
  openResult(out.raw, S.videoName);
  remember(out.raw, thumb);
}

/** Bepaalt de houdingen van de spelers (tweede stap) en bewaart ze bij de ruwe gegevens; bij een fout blijft de analyse gewoon bruikbaar. */
async function addPoses(raw) {
  try {
    await ensurePose();
    if (S.engine.poseStatus !== 'ready') { toast('Het houdingsmodel kon niet geladen worden; de 3D-weergave blijft eenvoudig.', 4500); return; }
    const result = buildResult(raw, S.settings, null);
    const r = await runPoseView(result);
    if (r.pose) raw.pose = r.pose;
  } catch (e) {
    console.error(e);
    toast('Bewegingen herkennen is niet gelukt; de rest van de analyse is gewoon beschikbaar.', 4500);
  }
}

// ---------------------------------------------------------------- bewaren en opnieuw openen
async function remember(raw, thumb) {
  try {
    const t0 = raw.frames[0].t, t1 = raw.frames[raw.frames.length - 1].t;
    S.libraryId = await saveAnalysis({ title: S.videoName, thumb, range: [t0, t1], video: raw.video, players: S.result ? S.result.stats.tracks_players : null, choice: S.lastChoice, courtAdjust: S.settings.courtAdjust }, raw);
    toast('Analyse bewaard op dit toestel', 1800);
  } catch (e) { console.warn('bewaren mislukt', e); }
}

async function onOpenSaved(id) {
  showError('homeError', '');
  try {
    const rec = await loadAnalysis(id);
    if (!rec) throw new Error('Deze analyse is niet meer beschikbaar.');
    const { meta, raw } = rec;
    setVideo(new VirtualVideo({ width: raw.video.width, height: raw.video.height, duration: raw.video.duration_s }), meta.title, false);
    S.libraryId = id; S.lastChoice = meta.choice || null;
    S.settings.courtAdjust = { ...ADJUST_DEFAULT, ...(meta.courtAdjust || {}) };
    openResult(raw, meta.title);
  } catch (e) {
    console.error(e);
    showError('homeError', (e && e.message) || 'De analyse kon niet geopend worden.');
  }
}

async function onAttachVideo(file) {
  try {
    const v = await loadVideo(file);
    const want = S.raw && S.raw.video;
    if (want && (v.videoWidth !== want.width || v.videoHeight !== want.height || Math.abs(v.duration - want.duration_s) > 1.5)) {
      disposeVideo(v);
      toast('Dit lijkt een andere video dan bij deze analyse (andere afmetingen of lengte).', 4500);
      return;
    }
    stopPlayback();
    setVideo(v, S.videoName, false);
    $('reanalyze').hidden = false;
    videoAttached();
  } catch (e) { toast((e && e.message) || 'De video kon niet geladen worden.', 4500); }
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
  $('reanalyze').hidden = S.videoIsDemo || !!S.video.virtual;
}

async function onSettingsChange(keys) {
  if (!S.raw) return;
  toast('Opnieuw berekenen…', 1400);
  await nextPaint();
  try { rebuild({ reuseCal: !keys.some((k) => CAL_KEYS.has(k)) }); } catch (e) { console.error(e); toast('Dat is niet gelukt met deze instellingen.'); }
}

function boot() {
  loadSettings();
  initHome({ onPickFile, onDemo, onOpenSaved });
  initPrepare({ onBack: () => go('home'), onStart });
  initResult({ onBack: () => { stopPlayback(); go('home'); }, onSettings: openSheet });
  initSettings({ onChange: onSettingsChange });
  $('attachBtn').addEventListener('click', () => $('attachInput').click());
  $('attachInput').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) onAttachVideo(f); });
  let adjTimer = 0;
  on('adjust', (a) => {                                      // handmatige veldcorrectie bewaren bij de bewaarde analyse
    if (!S.libraryId) return;
    const id = S.libraryId;
    clearTimeout(adjTimer); adjTimer = setTimeout(() => updateMeta(id, { courtAdjust: a }).catch(() => {}), 500);
  });
  $('reanalyze').addEventListener('click', () => { stopPlayback(); go('prepare'); openPrepare({ presetCrop: S.crop, preset: S.lastChoice }); });
  const chip = $('engineChip');
  on('engine', () => { chip.classList.toggle('err', S.engine.status === 'error'); if (S.engine.status === 'error') chip.title = 'Tik om opnieuw te proberen'; });
  chip.addEventListener('click', () => { if (S.engine.status === 'error') { S.engine.promise = null; ensureEngine(); } });
  window.addEventListener('unhandledrejection', (e) => console.error('onverwerkte fout', e.reason));
  go('home');
  ensureEngine();
}

boot();
