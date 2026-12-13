// Browser-specifiek: een video-bestand laden en beelden uitlezen als bron voor de analyse-pijplijn (pipeline.js).

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function videoErrorMessage(v) {
  const e = v && v.error;
  if (!e) return 'De video kon niet geladen worden.';
  if (e.code === 4) return 'Deze video kan je browser niet afspelen (vaak H.265/HEVC of een ongebruikelijk formaat). Probeer een MP4 met H.264, of zet de camera-instelling op “meest compatibel”.';
  if (e.code === 3) return 'De video lijkt beschadigd of kon niet gedecodeerd worden.';
  return 'De video kon niet geladen worden.';
}

/** Laadt een video-bestand (File/Blob) of URL in een verborgen <video>. Resolved zodra het eerste beeld beschikbaar is. */
export function loadVideo(fileOrUrl) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
    v.preload = 'auto'; v.crossOrigin = 'anonymous';
    const url = typeof fileOrUrl === 'string' ? fileOrUrl : URL.createObjectURL(fileOrUrl);
    v._objectUrl = typeof fileOrUrl === 'string' ? null : url;
    const to = setTimeout(() => done(new Error('Het laden van de video duurt te lang.')), 45000);
    const done = (err) => { clearTimeout(to); v.onerror = v.onloadeddata = null; err ? reject(err) : resolve(v); };
    v.onerror = () => done(new Error(videoErrorMessage(v)));
    v.onloadeddata = () => {
      if (!v.videoWidth || !v.videoHeight || !isFinite(v.duration)) return done(new Error('Deze video heeft geen leesbare afmetingen of duur.'));
      done();
    };
    v.src = url;
    v.load();
  });
}

/**
 * Een video zonder beeld: dezelfde eigenschappen als een <video> (tijd, afspelen, zoeken), zodat het resultaatscherm ook werkt
 * als de video er niet (meer) is, bijvoorbeeld bij een bewaarde analyse. De klok loopt dan op de tijd van het toestel.
 */
export class VirtualVideo extends EventTarget {
  constructor({ width, height, duration }) {
    super();
    this.virtual = true;
    this.videoWidth = width; this.videoHeight = height; this.duration = duration;
    this.readyState = 0; this.seeking = false; this.playbackRate = 1;
    this._t = 0; this._playing = false; this._last = 0;
  }
  _tick() {
    if (!this._playing) return;
    const now = performance.now();
    this._t = Math.min(this.duration, this._t + ((now - this._last) / 1000) * this.playbackRate);
    this._last = now;
    if (this._t >= this.duration) this._playing = false;
  }
  get currentTime() { this._tick(); return this._t; }
  set currentTime(t) {
    this._t = Math.max(0, Math.min(this.duration, Number(t) || 0));
    this._last = performance.now();
    setTimeout(() => this.dispatchEvent(new Event('seeked')), 0);
  }
  get paused() { this._tick(); return !this._playing; }
  get ended() { this._tick(); return this._t >= this.duration - 1e-3; }
  play() { this._tick(); this._playing = this._t < this.duration; this._last = performance.now(); return Promise.resolve(); }
  pause() { this._tick(); this._playing = false; }
}

export function disposeVideo(v) {
  if (v && v.virtual) { v.pause(); return; }
  try { v.pause(); } catch (e) { /* niets */ }
  if (v._objectUrl) { URL.revokeObjectURL(v._objectUrl); v._objectUrl = null; }
  v.removeAttribute('src'); v.load();
}

/** Zoekt naar tijdstip t (s) en wacht tot het beeld klaar is. */
export function seekTo(v, t, timeout = 6000) {
  return new Promise((resolve, reject) => {
    t = Math.max(0, Math.min(v.duration - 0.001, t));
    if (Math.abs(v.currentTime - t) < 1e-3 && v.readyState >= 2) return resolve();
    let to;
    const on = async () => { clearTimeout(to); v.removeEventListener('seeked', on); await wait(0); resolve(); };
    to = setTimeout(() => { v.removeEventListener('seeked', on); reject(new Error('Zoeken in de video duurde te lang.')); }, timeout);
    v.addEventListener('seeked', on);
    v.currentTime = t;
  });
}

/** Bron voor runAnalysis: levert een uitsnede van het beeld op tijdstip t, geschaald naar dw × dh (view = {crop, dw, dh}). */
export function makeVideoSource(v) {
  const canvases = new Map();
  const canvasFor = (dw, dh) => {
    const key = `${dw}x${dh}`;
    let e = canvases.get(key);
    if (!e) {
      const canvas = document.createElement('canvas');
      canvas.width = dw; canvas.height = dh;
      e = { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
      canvases.set(key, e);
      if (canvases.size > 6) canvases.delete(canvases.keys().next().value);
    }
    return e;
  };
  return {
    width: v.videoWidth, height: v.videoHeight, duration: v.duration,
    async frame(t, view) {
      await seekTo(v, t);
      const { ctx } = canvasFor(view.dw, view.dh);
      const [cx, cy, cw, ch] = view.crop;
      ctx.drawImage(v, cx, cy, cw, ch, 0, 0, view.dw, view.dh);
      const id = ctx.getImageData(0, 0, view.dw, view.dh);
      return { img: { data: id.data, width: id.width, height: id.height }, t: v.currentTime };
    },
  };
}

/** Eén los beeld (voor uitsnede-keuze / voorbeeld) als canvas. */
export async function grabFrame(v, t, maxW = 640) {
  await seekTo(v, t);
  const s = Math.min(1, maxW / v.videoWidth);
  const c = document.createElement('canvas');
  c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  return c;
}
