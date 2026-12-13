// Analysescherm: loopt de video af met voortgang en een live voorbeeld (beeld met gevolgde spelers).
import { S, $, go, fmtDur, toast } from './util.js';
import { makeVideoSource } from '../engine/video.js';
import { runAnalysis } from '../engine/pipeline.js';

const hue = (id) => `hsl(${(id * 47) % 360} 85% 62%)`;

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
        total = p.total;
        $('anBar').style.width = `${(100 * p.done) / p.total}%`;
        $('anTotalLbl').textContent = `van ${p.total} beelden`;
        $('anFrame').textContent = String(p.done);
        $('anEta').textContent = p.done > 2 ? fmtDur(p.etaS) : '…';
        $('anBar').parentElement.setAttribute('aria-valuenow', String(Math.round((100 * p.done) / p.total)));
      },
      onFrame: (f) => {
        const { img, plan, tracked } = f;
        if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
        ctx.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
        const [cx, cy, cw, ch] = plan.crop, kx = img.width / cw, ky = img.height / ch;
        ctx.lineWidth = Math.max(2, img.width / 360); ctx.font = `700 ${Math.max(11, img.width / 60)}px system-ui, sans-serif`; ctx.textBaseline = 'bottom';
        for (const t of tracked) {
          const x = (t[1] - cx) * kx, y = (t[2] - cy) * ky, w = (t[3] - t[1]) * kx, hh = (t[4] - t[2]) * ky;
          ctx.strokeStyle = hue(t[0]); ctx.strokeRect(x, y, w, hh);
          ctx.fillStyle = hue(t[0]); ctx.fillText(`#${t[0]}`, x + 2, y - 2);
        }
        $('anPlayers').textContent = String(tracked.length);
      },
    });
    return { ...out, aborted: ac.signal.aborted, mode, total };
  } finally {
    try { lock && lock.release(); } catch (e) { /* niets */ }
  }
}
