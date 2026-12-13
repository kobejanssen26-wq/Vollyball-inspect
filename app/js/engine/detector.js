// Persoonsdetectie met YOLO11n via ONNX Runtime Web (WASM, in de browser — er gaat niets naar een server).
// Model: yolo11n.onnx (dynamische invoer, uitvoer [1, 84, N]: cx, cy, w, h + 80 COCO-klassen; klasse 0 = persoon, 32 = bal).

export const PERSON = 0, SPORTS_BALL = 32;

export function iou(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
}

/** Greedy NMS. boxes: [[x1,y1,x2,y2]], scores: [..]. Return indices (op score aflopend). */
export function nms(boxes, scores, iouThr = 0.5, maxDet = 100) {
  const order = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
  const keep = [];
  for (const i of order) {
    let ok = true;
    for (const j of keep) if (iou(boxes[i], boxes[j]) > iouThr) { ok = false; break; }
    if (ok) { keep.push(i); if (keep.length >= maxDet) break; }
  }
  return keep;
}

/** Decodeert de ruwe YOLO-uitvoer naar personen (en kandidaat-ballen). Coördinaten in pixels van de invoerafbeelding. */
export function decodeYolo(data, dims, { conf = 0.15, iouThr = 0.5, ballConf = 0.12, maxDet = 100 } = {}) {
  const N = dims[2], C = dims[1];
  const people = { boxes: [], scores: [] }, balls = { boxes: [], scores: [] };
  const hasBall = C > 4 + SPORTS_BALL;
  for (let a = 0; a < N; a++) {
    const sp = data[(4 + PERSON) * N + a];
    const sb = hasBall ? data[(4 + SPORTS_BALL) * N + a] : 0;
    if (sp < conf && sb < ballConf) continue;
    const cx = data[a], cy = data[N + a], w = data[2 * N + a], h = data[3 * N + a];
    const box = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
    if (sp >= conf) { people.boxes.push(box); people.scores.push(sp); }
    if (sb >= ballConf) { balls.boxes.push(box); balls.scores.push(sb); }
  }
  const pick = (g, thr, mx) => nms(g.boxes, g.scores, thr, mx).map((i) => ({ x1: g.boxes[i][0], y1: g.boxes[i][1], x2: g.boxes[i][2], y2: g.boxes[i][3], conf: g.scores[i] }));
  return { people: pick(people, iouThr, maxDet), balls: pick(balls, 0.4, 5) };
}

/** RGBA (Uint8ClampedArray) → Float32Array [1,3,h,w] (0..1). */
export function toTensorData(rgba, w, h) {
  const n = w * h, out = new Float32Array(3 * n);
  for (let i = 0, o = 0; i < n; i++, o += 4) { out[i] = rgba[o] / 255; out[n + i] = rgba[o + 1] / 255; out[2 * n + i] = rgba[o + 2] / 255; }
  return out;
}

export class Detector {
  constructor(ort, session) { this.ort = ort; this.session = session; this.inputName = session.inputNames[0]; this.outputName = session.outputNames[0]; this.lastMs = 0; }

  /** @param ort  de onnxruntime-web module; modelBytes: Uint8Array (.onnx); opts.wasmPaths: map met de wasm-bestanden. */
  static async create(ort, modelBytes, { wasmPaths = './vendor/', threads = 1 } = {}) {
    ort.env.wasm.wasmPaths = wasmPaths;
    ort.env.wasm.numThreads = threads;
    ort.env.wasm.proxy = false;
    const session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return new Detector(ort, session);
  }

  /** img: {data: RGBA, width, height} (breedte/hoogte bij voorkeur een veelvoud van 32). */
  async detect(img, opts = {}) {
    const t0 = performance.now();
    const x = new this.ort.Tensor('float32', toTensorData(img.data, img.width, img.height), [1, 3, img.height, img.width]);
    const res = await this.session.run({ [this.inputName]: x });
    const out = res[this.outputName];
    const r = decodeYolo(out.data, out.dims, opts);
    this.lastMs = performance.now() - t0;
    return r;
  }
}

/** Base64-tekst (zoals het modelbestand in de app) → bytes. */
export function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
