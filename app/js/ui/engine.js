// Laadt de AI-motor (ONNX Runtime Web + YOLO11n) één keer, met voortgang. Alles komt uit de eigen bestanden van de pagina.
import { Detector, base64ToBytes } from '../engine/detector.js';
import { PoseEstimator } from '../engine/pose.js';
import { S, emit } from './util.js';

const MODEL_URL = 'model/yolo11n.b64.txt';
const MODEL_BYTES_ESTIMATE = 14615992;
const POSE_URL = 'model/rtmpose_t.b64.txt';
const POSE_BYTES_ESTIMATE = 17800488;

async function fetchWithProgress(url, onProgress, estimate = MODEL_BYTES_ESTIMATE) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Het model kon niet geladen worden (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || estimate;
  if (!res.body || !res.body.getReader) return res.text();
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress(Math.min(0.99, got / total));
  }
  const all = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return new TextDecoder().decode(all);
}

export function ensureEngine() {
  const E = S.engine;
  if (E.promise) return E.promise;
  E.status = 'loading'; E.progress = 0; emit('engine');
  E.promise = (async () => {
    try {
      if (typeof WebAssembly !== 'object') throw new Error('Deze browser ondersteunt WebAssembly niet; de analyse kan hier niet draaien.');
      const [ort, txt] = await Promise.all([
        import('../../vendor/ort.wasm.min.mjs'),
        fetchWithProgress(MODEL_URL, (p) => { E.progress = p; emit('engine'); }),
      ]);
      E.progress = 1; emit('engine');
      const det = await Detector.create(ort, base64ToBytes(txt), { wasmPaths: new URL('vendor/', document.baseURI).href });
      E.ort = ort; E.detector = det; E.status = 'ready';
    } catch (e) {
      E.status = 'error'; E.error = e && e.message ? e.message : String(e);
      console.error(e);
    }
    emit('engine');
    return E;
  })();
  return E.promise;
}

/** Laadt het houdingsmodel (RTMPose-t) bij de eerste keer dat het nodig is. Resolved altijd; kijk naar S.engine.poseStatus ('ready' of 'error'). */
export function ensurePose() {
  const E = S.engine;
  if (E.posePromise) return E.posePromise;
  E.poseStatus = 'loading'; E.poseProgress = 0;
  E.posePromise = (async () => {
    try {
      await ensureEngine();
      if (E.status !== 'ready' || !E.ort) throw new Error('De AI-motor is niet beschikbaar.');
      const txt = await fetchWithProgress(POSE_URL, (p) => { E.poseProgress = p; }, POSE_BYTES_ESTIMATE);
      E.pose = await PoseEstimator.create(E.ort, base64ToBytes(txt));
      E.poseStatus = 'ready'; E.poseProgress = 1;
    } catch (e) {
      E.poseStatus = 'error'; E.poseError = e && e.message ? e.message : String(e);
      E.posePromise = null;                                  // een volgende poging mag opnieuw proberen
      console.error(e);
    }
    return E;
  })();
  return E.posePromise;
}
