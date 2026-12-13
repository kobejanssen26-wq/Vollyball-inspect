// Analysescherm: loopt de video af met voortgang en een live voorbeeld (beeld met gevolgde spelers).
import { S, $, go, fmtDur, toast } from './util.js';
import { makeVideoSource } from '../engine/video.js';
import { runAnalysis } from '../engine/pipeline.js';
import { runPosePass } from '../engine/pose.js';

async function keepAwake() {
  try { if (navigator.wakeLock) return await navigator.wakeLock.request('screen'); } catch (e) { /* niet beschikbaar in deze viewer */ }
  return null;
}

/** Voert de analyse uit en toont het scherm. Return {raw, aborted, mode} met mode 'keep' (stop en bekijk), 'discard' of null. */
export async function runAnalysisView(settings) {
  go('analyze');
  $('anBar').style.width = '0%'; $('anFrame').textContent = '0'; $('anEta').textContent = '–'; $('anPlayers').textContent = '0';
  $('anPlayersLbl').textContent = 'spelers in beeld';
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

// Skelet van de houding (COCO, 17 punten): verbindingen tussen de punten
const BONES = [[5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 5], [0, 6]];

/**
 * Tweede stap van de analyse: de houding van elke speler (armen, benen, sprongen) bepalen, met een live voorbeeld van de skeletten.
 * result: uitvoer van buildResult voor de nieuwe analyse. Return {pose, stats, aborted} (pose is null als er niets gedaan is).
 */
export async function runPoseView(result) {
  go('analyze');
  $('anBar').style.width = '0%'; $('anFrame').textContent = '0'; $('anEta').textContent = '–'; $('anPlayers').textContent = '0';
  $('anTotalLbl').textContent = 'beelden (houdingen bepalen)';
  $('anPlayersLbl').textContent = 'houdingen bepaald';
  $('anHint').textContent = 'Nu wordt van elke speler de houding bepaald (armen, benen, sprongen). Daarmee kan de 3D-weergave laten zien wat een speler doet. Je kunt dit overslaan.';
  const stop = $('anStop'), cancel = $('anCancel'), keepLabel = stop.textContent, cancelHidden = cancel.hidden;
  stop.textContent = 'Overslaan en bekijken'; cancel.hidden = true;
  const ac = new AbortController();
  stop.onclick = () => ac.abort();
  const cv = $('anCanvas'), ctx = cv.getContext('2d');
  const lock = await keepAwake();
  const source = makeVideoSource(S.video);
  try {
    const { pose, stats } = await runPosePass({
      source, estimator: S.engine.pose, result, signal: ac.signal,
      onProgress: (p) => {
        $('anBar').style.width = `${(100 * p.done) / p.total}%`;
        $('anFrame').textContent = String(p.done);
        $('anTotalLbl').textContent = `van ${p.total} beelden (houdingen bepalen)`;
        $('anEta').textContent = p.done > 2 ? fmtDur(p.etaS) : '…';
        $('anPlayers').textContent = String(p.poses);
        $('anBar').parentElement.setAttribute('aria-valuenow', String(Math.round((100 * p.done) / p.total)));
      },
      onFrame: (f) => {
        const { img, crop, poses } = f;
        if (cv.width !== img.width || cv.height !== img.height) { cv.width = img.width; cv.height = img.height; }
        ctx.putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
        const kx = img.width / crop[2], ky = img.height / crop[3];
        ctx.lineCap = 'round'; ctx.lineWidth = Math.max(2, img.width / 300);
        for (const kp of poses) {
          const P = (j) => [(kp[j * 3] - crop[0]) * kx, (kp[j * 3 + 1] - crop[1]) * ky, kp[j * 3 + 2]];
          ctx.strokeStyle = '#4ade80';
          for (const [a, b] of BONES) { const A = P(a), B = P(b); if (A[2] < 0.3 || B[2] < 0.3) continue; ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke(); }
          for (let j = 0; j < 17; j++) { const q = P(j); if (q[2] < 0.3) continue; ctx.fillStyle = j === 9 || j === 10 ? '#fb7185' : '#e2e8f0'; ctx.beginPath(); ctx.arc(q[0], q[1], Math.max(2, img.width / 260), 0, 7); ctx.fill(); }
        }
      },
    });
    return { pose: stats.poses ? pose : null, stats, aborted: ac.signal.aborted };
  } finally {
    stop.textContent = keepLabel; cancel.hidden = cancelHidden;
    try { lock && lock.release(); } catch (e) { /* niets */ }
  }
}
