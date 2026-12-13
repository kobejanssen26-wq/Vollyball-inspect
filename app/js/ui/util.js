// Kleine hulpfuncties voor de interface: DOM, opmaak, opslag, meldingen, gedeelde toestand.
export const $ = (id) => document.getElementById(id);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** h('div', {class:'x', onclick: fn}, 'tekst', child) */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
  return el;
}

export const nl = (x, d = 1) => Number(x).toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
export const fmtDur = (s) => {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  return m < 60 ? `${m} min ${String(r).padStart(2, '0')} s` : `${Math.floor(m / 60)} u ${m % 60} min`;
};
/** Klokstijl m:ss, bv. 3:05. */
export const fmtClock = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const fmtApprox =(s) => (s < 45 ? 'minder dan een minuut' : s < 90 ? 'ongeveer een minuut' : `ongeveer ${Math.round(s / 60)} minuten`);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---- opslag (kan ontbreken of een fout geven in de viewer) ----
export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* niets */ } },
};

// ---- melding ----
let toastTimer = 0;
export function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---- gedeelde toestand en gebeurtenissen ----
export const S = {
  settings: null,
  engine: { status: 'idle', progress: 0, error: null, ort: null, detector: null, promise: null, pose: null, poseStatus: 'idle', poseProgress: 0, poseError: null, posePromise: null },
  video: null, videoName: '', videoIsDemo: false,
  crop: null,                       // gekozen uitsnede [x, y, w, h] in videopixels, of null
  raw: null, result: null, view: null,
  ui: { tab: 'field', mode: '2d', boxes: true, trails: false, hulls: false, focus: false, autoZoom: true, selected: null, speed: 1, heatSubject: 'all' },
};
const listeners = {};
export const on = (ev, fn) => { (listeners[ev] ||= []).push(fn); };
export const emit = (ev, ...a) => { (listeners[ev] || []).forEach((f) => f(...a)); };

export function go(view) {
  for (const v of ['home', 'prepare', 'analyze', 'result']) $(`v-${v}`).hidden = v !== view;
  S.current = view;
  emit('view', view);
}

export const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4a1 1 0 001.5.86l11.6-7.2a1 1 0 000-1.72L9.5 3.94A1 1 0 008 4.8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.4v.2"/></svg>',
  ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.2 9.6"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.2M12 7.8v.2"/></svg>',
};
export const note = (kind, text) => h('div', { class: `note ${kind}`, html: kind === 'warn' ? ICON.warn : kind === 'ok' ? ICON.ok : kind === 'bad' ? ICON.warn : ICON.info }, h('div', {}, text));
