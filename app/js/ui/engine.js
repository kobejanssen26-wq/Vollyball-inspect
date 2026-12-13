// Laadt de AI-motor (ONNX Runtime Web + YOLO11n) één keer, met voortgang. Alles komt uit de eigen bestanden van de pagina.
import { Detector, base64ToBytes } from '../engine/detector.js';
import { S, emit } from './util.js';

const MODEL_URL = 'model/yolo11n.b64.txt';
const MODEL_BYTES_ESTIMATE = 14615992;

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Het model kon niet geladen worden (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || MODEL_BYTES_ESTIMATE;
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
