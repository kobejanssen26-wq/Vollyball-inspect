// Analysescherm: loopt de video af met voortgang en een live voorbeeld (beeld met gevolgde spelers).
import { S, $, go, fmtDur, toast } from './util.js';
import { makeVideoSource } from '../engine/video.js';
import { runAnalysis } from '../engine/pipeline.js';

async function keepAwake() {
  try { if (navigator.wakeLock) return await navigator.wakeLock.request('screen'); } catch (e) { /* niet beschikbaar in deze viewer */ }
  return null;
}

/** Voert de analyse uit en toont het scherm. Return {raw, aborted, mode} met mode 'keep' (stop en bekijk), 'discard' of null. */
export async function runAnalysisView(settings) {
  go('analyze');
  $('anBar').style.width = '0%'; $('anFrame').textContent = '0'; $('anEta').textContent = '–'; $('anPlayers').textContent = '0';
  $('anHint').textContent = 'De video wordt beeld voor beeld bekeken. Houd dit scherm open totdat de analyse klaar is.';
  const cv = $('anCanvas'), ctx = cv.getContext('2d');
  const ac = new AbortController();
  let mode = null;
  $('anStop').onclick = () => { mode = 'keep'; ac.abort(); };
  $('anCancel').onclick = () => { mode = 'discard'; ac.abort(); };
  const lock = await keepAwake();
  const source = makeVideoSource(S.video);
  let total = 0;
  try {
    const out = await runAnalysis({
      source, detector: S.engine.detector, settings, signal: ac.signal,
      onProgress: (p) => {
        const scan = p.phase === 'scan';
        total = p.total;
        if (scan) $('anHint').textContent = 'Eerst wordt gezocht waar gespeeld wordt (publiek en bank vallen buiten het speelgebied). Daarna wordt daar op ingezoomd.';
        $('anBar').style.width = `${(100 * p.done) / p.total}%`;
        $('anTotalLbl').textContent = scan ? `van ${p.total} proefbeelden (speelgebied zoeken)` : `van ${p.total} beelden`;
        $('anFrame').textContent = String(p.done);
        $('anEta').textContent = !scan && p.done > 2 ? fmtDur(p.etaS) : '…';
        $('anBar').parentElement.setAttribute('aria-valuenow', String(Math.round((100 * p.done) / p.total)));
      },
      onFrame: (f) => {
        const { img, view, plan, dets, balls } = f;
        if (f.k === 0 && f.phase !== 'scan') {
          const zoomed = view.crop.some((v, i) => Math.abs(v - plan.crop[i]) > 2);
          $('anHint').textContent = (zoomed ? 'Ingezoomd op het speelgebied. ' : '') + 'De video wordt beeld voor beeld bekeken. Houd dit scherm open totdat de analyse klaar is.';
        }
        if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
        ctx.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
        const [cx, cy, cw, ch] = view.crop, kx = img.width / cw, ky = img.height / ch;
        ctx.lineWidth = Math.max(2, img.width / 360);
        let n = 0;
        for (const d of dets) {                                   // alles wat de detector ziet; de analyse bepaalt daarna wie een speler is
          const x = (d[0] - cx) * kx, y = (d[1] - cy) * ky, w = (d[2] - d[0]) * kx, hh = (d[3] - d[1]) * ky;
          ctx.strokeStyle = d[4] >= 0.5 ? '#4ade80' : d[4] >= 0.25 ? '#facc15' : 'rgba(226,232,240,.55)';
          ctx.strokeRect(x, y, w, hh);
          if (d[4] >= 0.3) n++;
        }
        for (const b of balls || []) {                            // eventuele baldetecties (alleen ter info; de analyse beslist later of het een bal is)
          ctx.strokeStyle = '#fb923c'; ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
        }
        $('anPlayers').textContent = String(n);
      },
    });
    return { ...out, aborted: ac.signal.aborted, mode, total };
  } finally {
    try { lock && lock.release(); } catch (e) { /* niets */ }
  }
}
