// Startscherm: AI-status, bestand kiezen, voorbeeldanalyse en de kleine animatie van een echte analyse.
import { CourtRenderer } from './court.js';
import { playersAt } from '../data.js';
import { S, $, on, nl } from './util.js';

function heroView(d) {
  const tracks = new Map();
  for (const t of d.tracks) {
    const n = t.ts.length;
    tracks.set(t.id, { id: t.id, team: t.team, n, ts: Float64Array.from(t.ts), x: Float32Array.from(t.x), y: Float32Array.from(t.y), box: new Float32Array(4 * n),
      inPlay: new Uint8Array(n).fill(1), rel: new Uint8Array(n).fill(1) });
  }
  return { tracks, ids: [...tracks.keys()], maxGapS: 0.6, tol: 0.75 / d.fps, duration: d.duration };
}

export function initHome({ onPickFile, onDemo }) {
  const chip = $('engineChip');
  const paint = () => {
    const E = S.engine;
    if (E.status === 'ready') chip.replaceChildren(Object.assign(document.createElement('span'), { className: 'dot', style: 'background:var(--ok)' }), 'AI-model klaar');
    else if (E.status === 'error') { chip.replaceChildren('AI-model niet geladen'); chip.title = E.error || ''; chip.style.borderColor = 'var(--bad)'; }
    else chip.replaceChildren(Object.assign(document.createElement('span'), { className: 'spinner' }), `AI-model laden ${Math.round(E.progress * 100)}%`);
  };
  on('engine', paint); paint();

  const input = $('fileInput');
  $('pickBtn').addEventListener('click', () => input.click());
  input.addEventListener('change', () => { const f = input.files && input.files[0]; input.value = ''; if (f) onPickFile(f); });
  $('demoBtn').addEventListener('click', onDemo);

  // animatie met echte posities uit de voorbeeldanalyse
  const canvas = $('heroCanvas'), court = new CourtRenderer(canvas);
  court.orient = 'h';
  let view = null, raf = 0;
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frame = (t) => {
    if (!view) return;
    const players = playersAt(view, t);
    court.draw({ players, selected: null, colors: S.settings.teamColors, trails: [], hulls: false, showIds: false });
  };
  const loop = () => {
    raf = 0;
    if (S.current !== 'home' || document.hidden) return;
    frame(((performance.now() / 1000) * 0.9) % view.duration);
    raf = requestAnimationFrame(loop);
  };
  const start = () => { if (view && !raf && !reduce) raf = requestAnimationFrame(loop); };
  on('view', (v) => { if (v === 'home') { court.resize(); frame(view ? view.duration * 0.4 : 0); start(); } });
  document.addEventListener('visibilitychange', start);
  new ResizeObserver(() => { court.resize(); frame(view ? view.duration * 0.4 : 0); }).observe(canvas);
  fetch('sample/hero.json').then((r) => r.json()).then((d) => { view = heroView(d); court.resize(); frame(view.duration * 0.4); start(); }).catch(() => { /* geen animatie */ });
}
