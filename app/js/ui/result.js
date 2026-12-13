// Resultaatscherm: video en bovenaanzicht gelijktijdig, tijdbalk, spelerkeuze, statistiek, warmtekaart en betrouwbaarheid.
import { S, $, $$, h, nl, fmtDur, fmtClock, clamp, toast, on, emit, ICON, note, store } from './util.js';
import { CourtRenderer } from './court.js';
import { drawSparkline, drawHeatRamp } from './charts.js';
import { playersAt, trailOf, heatmap, fmtTime, buildView, meanPositions, frameIndexAt, HEAT } from '../data.js';
import { buildResult } from '../engine/builder.js';
import { ADJUST_DEFAULT } from '../engine/settings.js';
import { seekTo } from '../engine/video.js';
import { detectActions, ACTION_LABEL, ACTION_COLOR } from '../engine/actions.js';
import { buildAvatars, figureAt } from '../engine/avatar.js';

const C = { t: 0, playing: false, raf: 0, dirty: true, pending: null, seeking: false, dragging: false, court: null, heat: null, sparkP: -1, present: '', vboxes: [], inited: false, vkey: '', vvid: null, evKey: '' };
const SPEEDS = [1, 0.5, 0.25, 2];
const OTHER_LABEL = { statisch: 'geen speler (stil)', buiten: 'buiten het veld', voorwerp: 'voorwerp' };

const colors = () => (S.result && S.result.team_colors) || ['#338ced', '#e76624'];
const teamCol = (team) => colors()[team] || '#9aabbb';
const teamName = (team) => ((S.result && S.result.team_names) || ['Team A', 'Team B'])[team] || 'Onbekend';
const dotFor = (team) => h('span', { class: 'dot', style: { background: teamCol(team) } });
const speedLabel = (s) => `${String(s).replace('.', ',')}×`;

// ---------------------------------------------------------------- opbouw en herberekenen
export function showResultData({ raw, title }) {
  S.raw = raw;
  S.ui.selected = null;
  rebuild({ reuseCal: false });
  $('resTitle').textContent = title || 'Resultaat';
  const crop = S.result.crop || [0, 0, S.video.videoWidth, S.video.videoHeight];
  $('stageVideo').style.setProperty('--vid-ar', `${crop[2]} / ${crop[3]}`);
  const v = S.view;
  const sc = $('scrub');
  sc.min = String(v.t0); sc.max = String(Math.max(v.tEnd, v.t0 + 0.1)); sc.value = String(v.t0);
  C.t = v.t0; C.playing = false; C.sparkP = -1; C.present = '';
  S.video.pause(); setPlayIcon();
  bindVideo();
  seek(v.t0);
  $('speedBtn').textContent = speedLabel(S.ui.speed);
  setTab('field');
  startLoop();
}

// Elke keer dat er een nieuw videobeeld klaar is, het scherm opnieuw tekenen (anders blijft het beeld zwart tot je op afspelen tikt).
// Zonder echte video (bewaarde analyse) komt er een melding met een knop om de video erbij te kiezen.
const markDirty = () => { C.dirty = true; };
function bindVideo() {
  const v = S.video, none = !!v.virtual;
  for (const ev of ['seeked', 'canplay', 'loadeddata']) v.addEventListener(ev, markDirty);   // dezelfde functie wordt maar één keer gekoppeld
  $('noVideo').hidden = !none;
  $('boxToggle').hidden = none;
  document.querySelector('.res-main').classList.toggle('novid', none);
}
/** Aanroepen nadat bij een bewaarde analyse de echte video is gekozen. */
export function videoAttached() { bindVideo(); seek(C.t); C.dirty = true; requestAnimationFrame(resizeAll); }

export function rebuild({ reuseCal = false } = {}) {
  const prev = S.result;
  const preset = reuseCal && prev && prev.calibration ? { source: prev.calibration.source, H: prev.calibration.H0 || prev.calibration.H, diag: prev.calibration.diag } : null;
  S.result = buildResult(S.raw, S.settings, preset);
  S.view = buildView(S.result);
  S.view.means = meanPositions(S.view, S.view.t0, S.view.tEnd);
  if (S.ui.selected != null && !S.view.tracks.has(S.ui.selected)) S.ui.selected = null;
  buildMotion();
  buildStrip(); renderStats(); renderQuality(); renderBadge(); renderEvents();
  C.dirty = true; C.sparkP = -1;
}

// ---------------------------------------------------------------- bewegingen (houding → figuren en herkende handelingen)
function buildMotion() {
  S.motion = null;
  const pose = S.raw && S.raw.pose;
  if (!pose || !pose.frames || !Object.keys(pose.frames).length) return;
  try {
    const act = detectActions(S.result, pose);
    const avatars = buildAvatars(S.result, pose, act.series);                      // dezelfde (licht gladgestreken) reeks: pieken van een smash blijven zichtbaar
    const span = Math.max(0.1, S.view.tEnd - S.view.t0);
    S.motion = { events: act.events, avatars, marks: act.events.map((e) => ({ p: (e.t - S.view.t0) / span, color: ACTION_COLOR[e.type] })) };
  } catch (e) { console.error('bewegingen herkennen mislukt', e); }
}

/** Hoe nadrukkelijk een herkende handeling nu getoond wordt (0 = niet, 1 = volledig): kort ervoor erin, daarna rustig eruit. */
const eventK = (e, t) => clamp((t - (e.t0 - 0.3)) / 0.15, 0, 1) * clamp((e.t1 + 0.9 - t) / 0.5, 0, 1);

function renderEvents() {
  const el = $('evStrip');
  el.replaceChildren();
  C.evKey = '';
  const m = S.motion;
  if (!m) {
    // een analyse zonder houdingen (oudere versie, of de stap is overgeslagen): leg uit waarom de figuren stilstaan
    el.hidden = !(S.raw && !S.raw.pose && S.settings.poses !== false && !S.videoIsDemo);
    if (!el.hidden) el.append(h('span', { class: 'hint' }, 'Zonder houdingen staan de 3D-figuren stil. Kies bij het tabblad Betrouwbaarheid “Opnieuw analyseren” om armen, sprongen en bewegingen te zien.'));
    return;
  }
  el.hidden = false;
  if (!m.events.length) { el.append(h('span', { class: 'hint' }, 'Geen smash, blok, service of set herkend in dit fragment.')); return; }
  el.append(h('button', { class: 'evchip zoomchip', id: 'zoomToggle', type: 'button', 'aria-pressed': String(S.ui.autoZoom), title: 'In 3D inzoomen op de speler van een herkende beweging', onclick: (e) => { S.ui.autoZoom = !S.ui.autoZoom; e.currentTarget.setAttribute('aria-pressed', String(S.ui.autoZoom)); C.dirty = true; } }, h('b', {}, 'ZOOM'), h('span', {}, 'op actie')));
  m.events.forEach((e, i) => el.append(h('button', { class: 'evchip', type: 'button', 'data-i': i, style: `--c: ${ACTION_COLOR[e.type]}`, title: `${ACTION_LABEL[e.type]} van nummer ${e.id}, ${Math.round(e.conf * 100)}% zeker`, onclick: () => gotoEvent(e) },
    h('i'), h('b', {}, ACTION_LABEL[e.type]), h('span', {}, `#${e.id} · ${fmtClock(e.t)}`))));
  syncZoomBtn();
}

/** De zoomknop in de lijst met bewegingen heeft alleen in 3D zin. */
function syncZoomBtn() { const b = $('zoomToggle'); if (b) b.hidden = S.ui.mode !== '3d'; }

function gotoEvent(e) {
  if (S.ui.selected !== e.id && S.view.tracks.has(e.id)) select(e.id);
  if (S.ui.mode !== '3d') { S.ui.mode = '3d'; $$('#modeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === '3d'))); syncZoomBtn(); }
  seek(Math.max(S.view.t0, e.t0 - 0.5));
  C.dirty = true;
}

// ---------------------------------------------------------------- afspelen
function setPlayIcon() { const b = $('playBtn'); b.innerHTML = C.playing ? ICON.pause : ICON.play; b.setAttribute('aria-label', C.playing ? 'Pauzeren' : 'Afspelen'); }

function play() {
  const v = S.video;
  if (C.t >= S.view.tEnd - 0.05) { C.t = S.view.t0; v.currentTime = C.t; }
  try { v.playbackRate = S.ui.speed; } catch (e) { /* snelheid niet ondersteund */ }
  const p = v.play();
  if (p && p.catch) p.catch(() => { C.playing = false; setPlayIcon(); toast('Afspelen is geblokkeerd. Tik nogmaals op afspelen.'); });
  C.playing = true; setPlayIcon();
}
function pause() { S.video.pause(); C.playing = false; setPlayIcon(); C.dirty = true; }

function seek(t) {
  C.t = clamp(t, S.view.t0, S.view.tEnd);
  C.pending = C.t; C.dirty = true;
  if (!C.seeking) applySeek();
}
async function applySeek() {
  C.seeking = true;
  while (C.pending !== null) {
    const t = C.pending; C.pending = null;
    try { await seekTo(S.video, t, 4000); } catch (e) { /* beeld niet beschikbaar */ }
    C.dirty = true;
  }
  C.seeking = false;
}

function startLoop() { cancelAnimationFrame(C.raf); C.raf = requestAnimationFrame(loop); }
function loop() {
  C.raf = requestAnimationFrame(loop);
  if (S.current !== 'result' || !S.view) return;
  const v = S.video;
  if (C.playing && !C.seeking) {
    C.t = v.currentTime;
    if (v.ended || C.t >= S.view.tEnd) { C.t = Math.min(C.t, S.view.tEnd); pause(); }
    C.dirty = true;
  }
  if (!C.dirty || S.ui.tab !== 'field') return;
  C.dirty = false;
  render();
}

// ---------------------------------------------------------------- tekenen
function scene(players) {
  const trails = [];
  const sel = S.ui.selected;
  if (sel != null) { const tr = S.view.tracks.get(sel); if (tr) trails.push({ id: sel, team: tr.team, pts: trailOf(S.view, sel, C.t, 3.0) }); }
  else if (S.ui.trails) for (const p of players) trails.push({ id: p.id, team: p.team, pts: trailOf(S.view, p.id, C.t, 1.6) });
  const means = sel != null && S.view.means.has(sel) ? new Map([[sel, S.view.means.get(sel)]]) : null;
  const sc = { players, selected: sel, colors: colors(), trails, hulls: S.ui.hulls, showIds: true, means };
  if (S.ui.mode === '3d') {
    sc.hud = { speed: S.ui.speed, clock: fmtTime(C.t) };
    const m = S.motion;
    if (m) {
      sc.figures = new Map();
      for (const p of players) { const av = m.avatars.get(p.id); const f = av && figureAt(av, C.t); if (f) sc.figures.set(p.id, f); }
      sc.active = new Map();
      let best = null;
      for (const e of m.events) {
        const k = eventK(e, C.t);
        if (k <= 0) continue;
        const prev = sc.active.get(e.id);
        if (!prev || k > prev.k) sc.active.set(e.id, { type: e.type, conf: e.conf, k });
        if (!best || k * e.conf > best.k * best.conf) best = { type: e.type, id: e.id, conf: e.conf, k, teamName: teamName(e.team) };
      }
      sc.banner = best;
    }
  }
  return sc;
}

/** Camera in 3D: zoomt rustig in op de speler van een herkende beweging (zodat je de armen en de sprong ziet) en daarna weer uit. */
function updateZoom(sc) {
  const cr = C.court, now = performance.now(), dt = Math.min(0.1, (now - (C.zoomT || now)) / 1000);
  C.zoomT = now;
  let tz = 1, tf = null;
  const b = sc.banner;
  if (S.ui.mode === '3d' && S.ui.autoZoom && b && b.k > 0.3) {
    const p = sc.players.find((q) => q.id === b.id);
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      const base = cr._camera().ppm(p.x, p.y) / (cr.zoom || 1);                       // pixels per meter zonder zoom
      tz = clamp(84 / (1.8 * Math.max(4, base)), 1.25, 2.0);
      tf = [p.x, p.y];
    }
  }
  if (tf) cr.focus = cr.focus && cr.zoom > 1.02 ? [cr.focus[0] + (tf[0] - cr.focus[0]) * Math.min(1, dt * 8), cr.focus[1] + (tf[1] - cr.focus[1]) * Math.min(1, dt * 8)] : tf;
  const a = 1 - Math.exp(-dt * 7);
  cr.zoom += (tz - cr.zoom) * a;
  if (Math.abs(tz - cr.zoom) < 0.01) cr.zoom = tz;
  else C.dirty = true;                                                                   // blijf tekenen tot de camera er is
  if (cr.zoom <= 1.001 && !tf) { cr.zoom = 1; cr.focus = null; }
}

function render() {
  const players = playersAt(S.view, C.t);
  C.court.mode = S.ui.mode;
  const sc = scene(players);
  updateZoom(sc);
  C.court.draw(sc);
  drawVideo(players);
  $('timeNow').textContent = fmtTime(C.t);                       // de eigen tijd van de video, zodat je het moment makkelijk terugvindt
  if (!C.dragging) $('scrub').value = String(C.t);
  const prog = (C.t - S.view.t0) / Math.max(0.1, S.view.tEnd - S.view.t0);
  if (Math.abs(prog - C.sparkP) > 0.003) { C.sparkP = prog; drawSparkline($('sparkCanvas'), S.view.activity, prog, S.motion ? S.motion.marks : null); }
  if (S.motion) markActiveEvent();
  const key = players.map((p) => p.id).join(',');
  if (key !== C.present) {
    C.present = key;
    const here = new Set(players.map((p) => p.id));
    $$('#strip .pchip').forEach((b) => b.classList.toggle('gone', !here.has(Number(b.dataset.id))));
  }
}

/** Markeert in de lijst met herkende bewegingen de handeling die nu in beeld is. */
function markActiveEvent() {
  const idx = [];
  S.motion.events.forEach((e, i) => { if (C.t >= e.t0 - 0.3 && C.t <= e.t1 + 0.9) idx.push(i); });
  const key = idx.join(',');
  if (key === C.evKey) return;
  C.evKey = key;
  const on = new Set(idx);
  $$('#evStrip .evchip').forEach((b) => b.classList.toggle('on', on.has(Number(b.dataset.i))));
  const first = $$('#evStrip .evchip').find((b) => b.classList.contains('on'));
  const bar = $('evStrip');
  // alleen de lijst zelf zijwaarts schuiven (scrollIntoView zou op een telefoon de hele pagina laten springen)
  if (first && C.playing && bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: Math.max(0, first.offsetLeft - 12), behavior: 'smooth' });
}

// Twee lagen: het videobeeld (wordt alleen vervangen als er een nieuw beeld klaar is, dus geen zwart flitsen
// tijdens het zoeken) en daarboven de vakjes (die elke keer opnieuw getekend worden).
function drawVideo(players) {
  const cv = $('videoCanvas'), ov = $('boxCanvas'), r = cv.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(10, r.width), H = Math.max(10, r.height);
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
  const v = S.video, crop = S.result.crop || [0, 0, v.videoWidth, v.videoHeight];
  let blank = false;
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; blank = true; }
  if (ov.width !== pw || ov.height !== ph) { ov.width = pw; ov.height = ph; }
  // andere video of andere uitsnede: eerst leegmaken, anders blijft er een rand van het vorige beeld staan
  const vkey = crop.join(',');
  if (C.vkey !== vkey || C.vvid !== v) { C.vkey = vkey; C.vvid = v; blank = true; }
  const [cx, cy, cw, ch] = crop, sc = Math.min(W / cw, H / ch), dw = cw * sc, dh = ch * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
  const vctx = cv.getContext('2d');
  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (v.virtual) {                                                 // geen beeld: donker vlak, de melding staat er als gewone tekst bovenop
    vctx.fillStyle = '#070b0f'; vctx.fillRect(0, 0, W, H);
    ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
    C.vboxes = [];
    return;
  }
  if (blank) { vctx.fillStyle = '#070b0f'; vctx.fillRect(0, 0, W, H); }
  if (v.readyState >= 2 && !v.seeking) {
    try { vctx.drawImage(v, cx, cy, cw, ch, ox, oy, dw, dh); } catch (e) { /* beeld nog niet beschikbaar */ }
  }
  const ctx = ov.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  C.vboxes = [];
  if (!S.ui.boxes) return;
  const sel = S.ui.selected;
  ctx.font = '700 11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
  // personen die de AI niet als speler telt (publiek, scheidsrechter, bank, voorwerpen): zacht grijs, zodat je ziet wat is weggelaten
  const fr = S.view.frames[frameIndexAt(S.view, C.t)];
  if (fr && Math.abs(fr.t - C.t) < 0.5) {
    ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.font = '600 10px system-ui, sans-serif';
    for (const o of fr.others || []) {
      const [x1, y1, x2, y2] = o.bbox;
      const X = ox + (x1 - cx) * sc, Y = oy + (y1 - cy) * sc, w = (x2 - x1) * sc, hh = (y2 - y1) * sc;
      if (X > W || Y > H || X + w < 0 || Y + hh < 0 || hh < 8) continue;
      ctx.globalAlpha = 0.55; ctx.strokeStyle = '#cbd5e1'; ctx.strokeRect(X, Y, w, hh);
      if (hh > 26) { ctx.fillStyle = '#cbd5e1'; ctx.fillText(OTHER_LABEL[o.role] || o.role, X + 2, Y + 7); }
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.font = '700 11px system-ui, sans-serif';
  }
  for (const p of players) {
    const [x1, y1, x2, y2] = p.box;
    const X = ox + (x1 - cx) * sc, Y = oy + (y1 - cy) * sc, w = (x2 - x1) * sc, hh = (y2 - y1) * sc;
    if (X > W || Y > H || X + w < 0 || Y + hh < 0) continue;
    const col = teamCol(p.team), isSel = p.id === sel;
    ctx.globalAlpha = (sel != null && !isSel ? 0.45 : 1) * p.alpha;
    ctx.strokeStyle = col; ctx.lineWidth = isSel ? 3 : 1.6;
    ctx.setLineDash(p.est ? [5, 4] : []);                        // gestippeld = de detector miste de speler even, positie is geschat
    ctx.strokeRect(X, Y, w, hh); ctx.setLineDash([]);
    const label = `#${p.id}`, tw = ctx.measureText(label).width + 8;
    ctx.fillStyle = col; ctx.fillRect(X, Math.max(0, Y - 15), tw, 15);
    ctx.fillStyle = '#0b1118'; ctx.fillText(label, X + 4, Math.max(0, Y - 15) + 8);
    ctx.globalAlpha = 1;
    C.vboxes.push({ id: p.id, x1: X, y1: Y, x2: X + w, y2: Y + hh });
  }
}

function resizeAll() { if (C.court) { C.court.resize(); } C.dirty = true; C.sparkP = -1; }

// ---------------------------------------------------------------- spelers kiezen
export function select(id) {
  S.ui.selected = S.ui.selected === id ? null : id;
  $$('#strip .pchip').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.id) === S.ui.selected)));
  $$('#playerTable tbody tr').forEach((tr) => tr.classList.toggle('sel', Number(tr.dataset.id) === S.ui.selected));
  C.dirty = true;
}

function buildStrip() {
  const strip = $('strip');
  strip.replaceChildren();
  for (const id of S.view.ids) {
    const tr = S.view.tracks.get(id);
    if (tr.meta && tr.meta.short && id !== S.ui.selected) continue;                       // een nummer van minder dan 2 s: wel op het veld, niet in de lijst
    strip.append(h('button', { class: 'pchip', type: 'button', 'data-id': id, 'aria-pressed': String(S.ui.selected === id), 'aria-label': `Speler ${id}, ${teamName(tr.team)}`, onclick: () => select(id) }, dotFor(tr.team), `#${id}`));
  }
  if (!S.view.ids.length) strip.append(h('span', { class: 'hint' }, 'Er zijn geen spelers gevonden. Zie het tabblad Betrouwbaarheid.'));
}

function renderBadge() {
  const b = $('calBadge'), cal = S.result.calibration;
  b.classList.remove('hoog', 'laag');
  if (!cal) { $('calBadgeTxt').textContent = 'Geen veld'; b.classList.add('laag'); return; }
  const conf = cal.diag && cal.diag.confidence;
  $('calBadgeTxt').textContent = cal.source === 'auto' ? `Geschat veld${conf && conf !== 'onbekend' ? ` · zekerheid ${conf}` : ''}` : 'Veld';
  if (conf === 'hoog') b.classList.add('hoog'); else if (conf === 'laag') b.classList.add('laag');
}

// ---------------------------------------------------------------- tabbladen
function setTab(tab) {
  S.ui.tab = tab;
  $$('.tabbar button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  for (const t of ['field', 'stats', 'quality']) $(`pane-${t}`).classList.toggle('on', t === tab);
  if (tab === 'field') requestAnimationFrame(resizeAll);
  if (tab === 'stats') requestAnimationFrame(() => { renderHeat(); });
}

// ---------------------------------------------------------------- statistiek
function playerRows() {
  return S.result.tracks.filter((t) => !t.short).map((t) => ({ id: t.id, team: t.team, secs: t.frames / S.view.fps, dist: t.distance_m, v: t.max_speed_ms }));
}

function renderStats() {
  if (!S.result) return;
  const r = S.result, st = r.stats, rows = playerRows();
  const conf = r.calibration && r.calibration.diag && r.calibration.diag.confidence;
  const simul = [0, 0];
  for (const f of S.view.frames) { const c = [0, 0]; for (const p of f.players) if (p.team === 0 || p.team === 1) c[p.team]++; simul[0] = Math.max(simul[0], c[0]); simul[1] = Math.max(simul[1], c[1]); }
  const tile = (value, unit, label) => h('div', { class: 'tile' }, h('b', {}, value, unit ? h('small', {}, unit) : null), h('span', {}, label));
  const partial = S.view.t0 > 0.6 || (S.video && S.view.tEnd < S.video.duration - 1.5);     // een stuk van de video, niet alles
  $('statTiles').replaceChildren(
    tile(String(st.max_players_in_frame), '', 'spelers tegelijk in beeld, maximaal'),
    tile(nl(S.view.duration, 1), 's', `geanalyseerd${partial ? ` (${fmtClock(S.view.t0)} – ${fmtClock(S.view.tEnd)})` : ''}, ${S.view.frames.length} beelden`),
    tile(nl(st.avg_players_per_frame, 1), '', 'spelers gemiddeld in beeld'),
    tile(`${simul[0]} · ${simul[1]}`, '', `${teamName(0)} · ${teamName(1)}, maximaal tegelijk`),
    tile(String(rows.length), '', 'nummers van minstens 2 s uitgedeeld door de AI'),
    ...(S.motion ? [tile(String(S.motion.events.length), '', 'bewegingen herkend (smash, blok, service, set)')] : []),
    tile(conf && r.calibration ? conf : r.calibration ? 'ingesteld' : 'geen', '', 'zekerheid van de veldschatting'),
  );

  const sel = $('heatSubject'), keep = S.ui.heatSubject;
  sel.replaceChildren(h('option', { value: 'all' }, 'Alle spelers'), h('option', { value: 't0' }, teamName(0)), h('option', { value: 't1' }, teamName(1)),
    ...[...rows].sort((a, b) => b.secs - a.secs).slice(0, 14).map((p) => h('option', { value: `p${p.id}` }, `Nummer ${p.id} · ${teamName(p.team)}`)));
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : 'all';
  S.ui.heatSubject = sel.value;

  const tbl = $('playerTable');
  tbl.replaceChildren(
    h('thead', {}, h('tr', {}, h('th', {}, 'Nr.'), h('th', {}, 'Tijd'), h('th', {}, 'Afstand'), h('th', {}, 'Snelheid'))),
    h('tbody', {}, ...[...rows].sort((a, b) => b.dist - a.dist).map((p) => h('tr', { 'data-id': p.id, class: S.ui.selected === p.id ? 'sel' : '', onclick: () => select(p.id) },
      h('td', {}, h('span', { class: 'pid' }, dotFor(p.team), `#${p.id}`)), h('td', {}, `${nl(p.secs, 1)} s`), h('td', {}, `${nl(p.dist, 1)} m`), h('td', {}, `${nl(p.v, 1)} m/s`)))));
}

function renderHeat() {
  if (!S.view) return;
  const subj = S.ui.heatSubject;
  const filter = subj === 'all' ? () => true : subj.startsWith('t') ? (tr) => tr.team === Number(subj.slice(1)) : (tr) => tr.id === Number(subj.slice(1));
  const hm = heatmap(S.view, filter);
  Object.assign(hm, { x0: HEAT.x0, y0: HEAT.y0, w: HEAT.w, h: HEAT.h });
  C.heat.mode = '2d'; C.heat.orient = 'h';
  C.heat.resize(); C.heat.draw({ players: [], colors: colors(), trails: [], heat: hm, selected: null });
  drawHeatRamp($('heatRamp'));
  $('heatInfo').textContent = hm.seconds ? `Samen ${nl(hm.seconds, 0)} spelerseconden op het veld. Een lichtere kleur betekent meer tijd op die plek.` : 'Geen posities om te tonen.';
}

function copyStats() {
  const lines = ['Speler\tTeam\tTijd (s)\tAfstand (m)\tSnelheid p95 (m/s)', ...playerRows().sort((a, b) => b.dist - a.dist).map((p) => [`#${p.id}`, teamName(p.team), nl(p.secs, 1), nl(p.dist, 1), nl(p.v, 1)].join('\t'))];
  const text = lines.join('\n');
  try { navigator.clipboard.writeText(text).then(() => toast('Gekopieerd'), () => toast('Kopiëren is hier niet toegestaan')); } catch (e) { toast('Kopiëren is hier niet toegestaan'); }
}

// ---------------------------------------------------------------- betrouwbaarheid
function renderQuality() {
  if (!S.result) return;
  const r = S.result, cal = r.calibration, d = (cal && cal.diag) || {};
  const box = $('calSummary');
  box.replaceChildren();
  if (!cal) box.append(note('warn', 'Er is geen veld geschat. Zonder veld zijn er geen posities in meters en kunnen toeschouwers niet worden weggefilterd.'));
  else {
    const conf = d.confidence || 'onbekend';
    box.append(h('div', { class: `conf ${conf}` }, h('i'), `Zekerheid: ${conf}`));
    box.append(h('p', { class: 'hint' }, cal.source === 'auto'
      ? 'Het veld is geschat uit de spelers zelf: hun lengte in beeld verraadt de camerahoek. Er hoefden geen punten aangeklikt te worden. Reken op een afwijking van grofweg 1 tot 2 meter, vooral in de diepte.'
      : 'Het veld is ingesteld met aangeklikte punten.'));
    if (cal.source === 'auto') {
      box.append(h('dl', { class: 'kvlist' },
        h('dt', {}, 'Camerahoogte (geschat)'), h('dd', {}, `${nl(d.camera_height_m, 1)} m`),
        h('dt', {}, 'Kanteling van de camera'), h('dd', {}, `${nl(d.tilt_deg, 0)}°${d.tilt_std_deg != null ? ` (±${nl(d.tilt_std_deg, 1)}°)` : ''}`),
        h('dt', {}, 'Spreiding van de spelers'), h('dd', {}, `${nl(d.spread_length_m, 0)} × ${nl(d.spread_width_m, 0)} m`),
        h('dt', {}, 'Metingen gebruikt'), h('dd', {}, String(d.samples)),
        h('dt', {}, 'Aangenomen spelerlengte'), h('dd', {}, `${nl(d.assumed_person_height_m, 2)} m`),
        h('dt', {}, 'Aangenomen gezichtsveld'), h('dd', {}, `${nl(d.assumed_fov_deg, 0)}°`)));
    }
  }
  const net = d.net;
  if (cal && net) {
    box.append(h('div', { class: `conf ${net.confidence === 'geen' ? 'laag' : net.confidence}` }, h('i'), `Netlijn en kant van het net: zekerheid ${net.confidence}`));
    box.append(h('p', { class: 'hint' }, 'De twee teams staan altijd aan weerszijden van het net. De AI zoekt de lijn die de spelers in twee groepen verdeelt, met een lege strook ertussen, en gebruikt die om te bepalen wie bij welk team hoort. '
      + (net.confidence === 'hoog' ? 'Hier is die strook duidelijk en wisselt niemand van kant.'
        : net.confidence === 'middel' ? 'Hier is de scheiding redelijk duidelijk. Kijk of de teams links en rechts goed staan; zo niet, draai of spiegel het veld hieronder.'
          : 'Hier is de scheiding onduidelijk (de camera staat laag of ver weg, of de spelers lopen door elkaar). De teams volgen dan de shirtkleur en kunnen verwisseld of op de verkeerde helft staan: draai of spiegel het veld hieronder als het niet klopt.')));
  }
  const adj = S.settings.courtAdjust;
  $('adjScale').value = String(adj.scale); $('adjScaleVal').textContent = `${Math.round(adj.scale * 100)}%`;

  const wl = $('warnList');
  wl.replaceChildren();
  const warns = r.warnings.filter((w) => !w.startsWith('Veld automatisch geschat'));
  if (!warns.length) wl.append(note('ok', 'Geen bijzondere meldingen.'));
  for (const w of warns) wl.append(note('warn', w));

  const p = r.processing || {}, st = r.stats;
  const nOthers = (r.others || []).length ? new Set(r.others.map((o) => o.id)).size : 0;
  const kv = [['Personen gevolgd', String(st.tracks_total_raw)], ['Niet als speler geteld (publiek, scheids, bank)', String(nOthers)], ['Plekken met een schatting (gat in de detectie)', st.estimated_pct != null ? `${nl(st.estimated_pct, 0)}%` : '–'],
    ['Speelgebied ingezoomd', p.roi && p.roi.zoomed ? 'ja' : 'nee'], ['Na samenvoegen van onderbroken trajecten', String(st.tracks_total_raw - st.tracks_merged)], ['Daarvan op het veld', String(st.tracks_players)],
    ['Nummers per speler (1 is ideaal)', st.id_fragmentation != null ? nl(st.id_fragmentation, 1) : '–'], ['Posities niet getoond', `${nl(st.unreliable_position_pct, 1)}%`],
    ['Analysetijd', p.elapsed_s ? fmtDur(p.elapsed_s) : '–'], ['Camerabeweging niet gevolgd', p.camera_tracking_failures != null ? `${p.camera_tracking_failures} beelden` : '–'], ['Model', p.model ? `${p.model} (${p.device === 'browser-wasm' ? 'in je browser' : p.device})` : '–']];
  $('procList').replaceChildren(...kv.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// ---------------------------------------------------------------- veld bijstellen
function adjust(kind) {
  const a = { ...S.settings.courtAdjust };
  const vert = C.court.vertical, step = 0.5;
  const shift = { left: vert ? ['dy', -step] : ['dx', -step], right: vert ? ['dy', step] : ['dx', step], up: vert ? ['dx', step] : ['dy', -step], down: vert ? ['dx', -step] : ['dy', step] };
  if (kind === 'rotL') a.rotDeg = (a.rotDeg - 90) % 360;
  else if (kind === 'rotR') a.rotDeg = (a.rotDeg + 90) % 360;
  else if (kind === 'flipX') a.flipX = !a.flipX;
  else if (kind === 'flipY') a.flipY = !a.flipY;
  else if (kind === 'reset') Object.assign(a, ADJUST_DEFAULT);
  else if (shift[kind]) a[shift[kind][0]] = Math.round((a[shift[kind][0]] + shift[kind][1]) * 100) / 100;
  S.settings.courtAdjust = a;
  rebuild({ reuseCal: true });
  emit('adjust', S.settings.courtAdjust);
}

// ---------------------------------------------------------------- koppelingen
export function initResult({ onBack, onSettings }) {
  C.court = new CourtRenderer($('courtCanvas'));
  C.heat = new CourtRenderer($('heatCanvas'));
  $('resBack').addEventListener('click', () => { pause(); onBack(); });
  $('resSettings').addEventListener('click', onSettings);
  $('playBtn').addEventListener('click', () => (C.playing ? pause() : play()));
  const sc = $('scrub');
  sc.addEventListener('pointerdown', () => { C.dragging = true; });
  const up = () => { C.dragging = false; };
  sc.addEventListener('pointerup', up); sc.addEventListener('pointercancel', up); sc.addEventListener('change', up);
  sc.addEventListener('input', () => seek(Number(sc.value)));
  $('speedBtn').addEventListener('click', () => {
    S.ui.speed = SPEEDS[(SPEEDS.indexOf(S.ui.speed) + 1) % SPEEDS.length];
    $('speedBtn').textContent = speedLabel(S.ui.speed);
    try { S.video.playbackRate = S.ui.speed; } catch (e) { toast('Deze snelheid wordt hier niet ondersteund'); }
  });
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $$('#modeSeg button').forEach((b) => b.addEventListener('click', () => {
    S.ui.mode = b.dataset.mode;
    $$('#modeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    syncZoomBtn();
    C.dirty = true;
  }));
  const toggle = (id, key, extra) => $(id).addEventListener('click', () => { S.ui[key] = !S.ui[key]; $(id).setAttribute('aria-pressed', String(S.ui[key])); if (extra) extra(); C.dirty = true; });
  toggle('boxToggle', 'boxes'); toggle('trailToggle', 'trails'); toggle('hullToggle', 'hulls'); 
  toggle('focusToggle', 'focus', () => { document.querySelector('.res-main').classList.toggle('focus', S.ui.focus); requestAnimationFrame(resizeAll); });
  $('calBadge').addEventListener('click', () => setTab('quality'));
  $('heatSubject').addEventListener('change', (e) => { S.ui.heatSubject = e.target.value; renderHeat(); });
  $('copyStats').addEventListener('click', copyStats);
  $$('[data-adj]').forEach((b) => b.addEventListener('click', () => adjust(b.dataset.adj)));
  $('adjScale').addEventListener('input', (e) => { S.settings.courtAdjust = { ...S.settings.courtAdjust, scale: Number(e.target.value) }; $('adjScaleVal').textContent = `${Math.round(e.target.value * 100)}%`; clearTimeout(C.adjT); C.adjT = setTimeout(() => { rebuild({ reuseCal: true }); emit('adjust', S.settings.courtAdjust); }, 120); });

  // tikken op het veld of de video kiest een speler; in 3D draaien door te slepen
  const cc = $('courtCanvas');
  let g = null;
  cc.addEventListener('pointerdown', (e) => { g = { x: e.clientX, y: e.clientY, az: C.court.azimuth, el: C.court.el, moved: false }; cc.setPointerCapture(e.pointerId); });
  cc.addEventListener('pointermove', (e) => {
    if (!g) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (Math.hypot(dx, dy) > 6) g.moved = true;
    if (g.moved && S.ui.mode === '3d') { C.court.az = g.az - dx * 0.008; C.court.el = clamp(g.el + dy * 0.006, 22 * Math.PI / 180, 82 * Math.PI / 180); C.dirty = true; }
  });
  cc.addEventListener('pointerup', (e) => {
    if (g && !g.moved) {
      const r = cc.getBoundingClientRect(), id = C.court.pick(e.clientX - r.left, e.clientY - r.top);
      if (id != null) select(id); else if (S.ui.selected != null) select(S.ui.selected);
    }
    g = null;
  });
  cc.addEventListener('dblclick', () => { C.court.az = null; C.court.el = 40 * Math.PI / 180; C.dirty = true; });
  $('boxCanvas').addEventListener('click', (e) => {
    const r = $('boxCanvas').getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const hit = C.vboxes.filter((b) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2).sort((a, b) => (a.x2 - a.x1) * (a.y2 - a.y1) - (b.x2 - b.x1) * (b.y2 - b.y1))[0];
    if (hit) select(hit.id); else if (S.ui.selected != null) select(S.ui.selected);
  });
  new ResizeObserver(resizeAll).observe($('stageCourt'));
  new ResizeObserver(() => { C.dirty = true; }).observe($('stageVideo'));
  window.addEventListener('resize', resizeAll);
  document.addEventListener('keydown', (e) => {
    if (S.current !== 'result' || e.target.closest('input,select,textarea')) return;
    if (e.key === ' ') { e.preventDefault(); C.playing ? pause() : play(); }
    else if (e.key === 'ArrowLeft') seek(C.t - 1); else if (e.key === 'ArrowRight') seek(C.t + 1);
  });
  on('view', (v) => { if (v !== 'result') { if (C.playing) pause(); } else { setTimeout(resizeAll, 30); } });
  document.fonts && document.fonts.ready.then(() => { C.dirty = true; });
}

export function stopPlayback() { if (C.playing) pause(); }
export const resultState = C;
