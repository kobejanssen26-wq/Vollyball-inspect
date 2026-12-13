// Houdingsherkenning: 17 lichaamspunten (COCO) per speler met RTMPose-t (ONNX Runtime Web, in de browser).
// De spelers komen uit het analyse-resultaat (analysis.js): alleen wie als speler is aangemerkt krijgt een houding, met de
// detectie-index `di` als sleutel. Resultaat: pose = {version:1, model, frames: {"<beeld i>": {"<di>": [x, y, zekerheid, × 17]}}}
// met x, y in pixels van de originele video. Alles hier is zonder DOM te testen (een `source` levert de beelden).
//
// Model: RTMPose-t (Apache-2.0, OpenMMLab). Invoer [N,3,256,192] (RGB, genormaliseerd), uitvoer simcc_x [N,17,384] en simcc_y [N,17,512]
// (twee keer zo fijn als de uitsnede). Uitsnede: het vak van de speler, 25% ruimer, in de verhouding 192:256.

export const POSE_W = 192, POSE_H = 256, N_KP = 17, SIMCC_RATIO = 2;
const MEAN = [123.675, 116.28, 103.53], STD = [58.395, 57.12, 57.375];
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;
const nextTick = () => new Promise((r) => setTimeout(r, 0));

/** Uitsnede voor een persoonsvak [x1,y1,x2,y2]: midden, breedte, hoogte (bronpixels) in de verhouding van het model. */
export function boxToRect(box, pad = 1.25) {
  const cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
  let w = (box[2] - box[0]) * pad, h = (box[3] - box[1]) * pad;
  if (w > (h * POSE_W) / POSE_H) h = (w * POSE_H) / POSE_W; else w = (h * POSE_W) / POSE_H;
  return { cx, cy, w, h };
}

/**
 * Vult data[off ..] met de genormaliseerde uitsnede (kanaal-eerst, RGB), bilineair bemonsterd. img = {data: RGBA, width, height} is het
 * stuk van de bron dat begint op (ox, oy) en met factor (sx, sy) is geschaald ten opzichte van de bron. Buiten het beeld: zwart (zoals het model verwacht).
 */
export function sampleCrop(img, rect, data, off, { ox = 0, oy = 0, sx = 1, sy = 1 } = {}) {
  const { data: px, width: W, height: H } = img;
  const n = POSE_W * POSE_H, kx = rect.w / POSE_W, ky = rect.h / POSE_H;
  const x0 = rect.cx - rect.w / 2, y0 = rect.cy - rect.h / 2;
  const zero = [-MEAN[0] / STD[0], -MEAN[1] / STD[1], -MEAN[2] / STD[2]];
  for (let v = 0; v < POSE_H; v++) {
    const y = ((y0 + v * ky) - oy) * sy;
    const yi = Math.floor(y), fy = y - yi;
    for (let u = 0; u < POSE_W; u++) {
      const x = ((x0 + u * kx) - ox) * sx;
      const xi = Math.floor(x), fx = x - xi;
      const o = off + v * POSE_W + u;
      if (xi < -1 || yi < -1 || xi >= W || yi >= H) { data[o] = zero[0]; data[o + n] = zero[1]; data[o + 2 * n] = zero[2]; continue; }
      // vier buurpixels; wat buiten het beeld valt telt als zwart
      const ok00 = xi >= 0 && yi >= 0, ok10 = xi + 1 < W && yi >= 0, ok01 = xi >= 0 && yi + 1 < H, ok11 = xi + 1 < W && yi + 1 < H;
      const i00 = (yi * W + xi) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      for (let c = 0; c < 3; c++) {
        const val = (ok00 ? px[i00 + c] * w00 : 0) + (ok10 ? px[i10 + c] * w10 : 0) + (ok01 ? px[i01 + c] * w01 : 0) + (ok11 ? px[i11 + c] * w11 : 0);
        data[o + c * n] = (val - MEAN[c]) / STD[c];
      }
    }
  }
}

/** Zet de uitvoer van het model voor één uitsnede (index i van de batch) om naar 17 × [x, y, zekerheid] in bronpixels (plat, 51 getallen). */
export function decodeSimcc(sx, sy, i, rect, bx = POSE_W * SIMCC_RATIO, by = POSE_H * SIMCC_RATIO) {
  const out = new Array(N_KP * 3);
  const kx = rect.w / POSE_W, ky = rect.h / POSE_H;
  for (let j = 0; j < N_KP; j++) {
    const ox = (i * N_KP + j) * bx, oy = (i * N_KP + j) * by;
    let mx = -Infinity, ax = 0, my = -Infinity, ay = 0;
    for (let b = 0; b < bx; b++) { const v = sx[ox + b]; if (v > mx) { mx = v; ax = b; } }
    for (let b = 0; b < by; b++) { const v = sy[oy + b]; if (v > my) { my = v; ay = b; } }
    const cx = ax / SIMCC_RATIO, cy = ay / SIMCC_RATIO;
    out[j * 3] = r1(rect.cx - rect.w / 2 + cx * kx);
    out[j * 3 + 1] = r1(rect.cy - rect.h / 2 + cy * ky);
    out[j * 3 + 2] = r2(Math.max(0, Math.min(mx, my)));
  }
  return out;
}

export class PoseEstimator {
  constructor(ort, session) {
    this.ort = ort; this.session = session; this.inputName = session.inputNames[0];
    this.maxBatch = 8; this.lastMs = 0;
  }

  /** modelBytes: Uint8Array (.onnx). De ort-omgeving (wasm-paden) is al ingesteld door de persoonsdetector. */
  static async create(ort, modelBytes) {
    const session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return new PoseEstimator(ort, session);
  }

  async _run(data, n) {
    const x = new this.ort.Tensor('float32', data.subarray(0, n * 3 * POSE_W * POSE_H), [n, 3, POSE_H, POSE_W]);
    const res = await this.session.run({ [this.inputName]: x });
    const names = this.session.outputNames;
    return { sx: res[names[0]].data, sy: res[names[1]].data };
  }

  /**
   * img: een stuk van de bron (zie sampleCrop); boxes: [[x1,y1,x2,y2]] in bronpixels; view: {ox, oy, sx, sy} van dat stuk.
   * Return per vak 51 getallen (x, y, zekerheid × 17).
   */
  async estimate(img, boxes, view = {}) {
    const t0 = performance.now();
    const out = [];
    const per = 3 * POSE_W * POSE_H;
    for (let a = 0; a < boxes.length; a += this.maxBatch) {
      const chunk = boxes.slice(a, a + this.maxBatch);
      const rects = chunk.map((b) => boxToRect(b));
      const data = new Float32Array(chunk.length * per);
      rects.forEach((r, i) => sampleCrop(img, r, data, i * per, view));
      let res;
      try { res = await this._run(data, chunk.length); } catch (e) {
        if (chunk.length === 1) throw e;
        this.maxBatch = 1;                                          // sommige uitvoeringen kennen alleen batchgrootte 1
        res = null;
      }
      if (!res) { for (let i = 0; i < chunk.length; i++) out.push(...(await this.estimate(img, [chunk[i]], view))); continue; }
      rects.forEach((r, i) => out.push(decodeSimcc(res.sx, res.sy, i, r)));
    }
    this.lastMs = performance.now() - t0;
    return out;
  }
}

/**
 * Houdingen voor alle spelers van een analyse-resultaat. source: zie pipeline.js (frame(t, view) → {img, t}).
 * result: uitvoer van buildResult (frames[].players met bbox en di). Return { pose, stats }.
 */
export async function runPosePass({ source, estimator, result, onProgress = null, onFrame = null, signal = null, minBoxH = 26, maxPixels = 2.6e6 }) {
  const t0 = performance.now();
  const aborted = () => !!signal?.aborted;
  const todo = [];
  result.frames.forEach((fr, k) => {
    const ps = fr.players.filter((p) => !p.est && p.di != null && p.bbox[3] - p.bbox[1] >= minBoxH);
    if (ps.length) todo.push({ k, fr, ps });
  });
  const pose = { version: 1, model: 'rtmpose-t', frames: {} };
  let n = 0, done = 0, scoreSum = 0, scoreN = 0;
  const W = source.width, H = source.height;
  for (const { k, fr, ps } of todo) {
    if (aborted()) break;
    const rects = ps.map((p) => boxToRect(p.bbox));
    // één uitsnede van het beeld die alle uitsneden voor de houdingen bevat, op ware grootte (of kleiner bij heel grote uitsneden)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rects) { x0 = Math.min(x0, r.cx - r.w / 2); y0 = Math.min(y0, r.cy - r.h / 2); x1 = Math.max(x1, r.cx + r.w / 2); y1 = Math.max(y1, r.cy + r.h / 2); }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    const cw = Math.max(8, x1 - x0), ch = Math.max(8, y1 - y0);
    const sc = Math.min(1, Math.sqrt(maxPixels / (cw * ch)));
    const view = { crop: [x0, y0, cw, ch], dw: Math.max(8, Math.round(cw * sc)), dh: Math.max(8, Math.round(ch * sc)) };
    let got;
    try { got = await source.frame(fr.t, view); } catch (e) { if (aborted()) break; done++; continue; }     // een beeld dat niet te lezen is overslaan
    const sx = got.img.width / cw, sy = got.img.height / ch;
    const res = await estimator.estimate(got.img, ps.map((p) => p.bbox), { ox: x0, oy: y0, sx, sy });
    const rec = {};
    ps.forEach((p, i) => { rec[p.di] = res[i]; for (let j = 2; j < 51; j += 3) { scoreSum += res[i][j]; scoreN++; } n++; });
    pose.frames[fr.i ?? k] = rec;
    done++;
    onFrame?.({ k, t: fr.t, img: got.img, crop: [x0, y0, cw, ch], boxes: ps.map((p) => p.bbox), poses: res, ids: ps.map((p) => p.id) });
    const elapsed = (performance.now() - t0) / 1000;
    onProgress?.({ phase: 'pose', done, total: todo.length, elapsedS: elapsed, etaS: (elapsed / done) * (todo.length - done), poses: n, poseMs: estimator.lastMs || 0 });
    await nextTick();
  }
  const stats = { frames: Object.keys(pose.frames).length, poses: n, mean_score: scoreN ? r2(scoreSum / scoreN) : 0, elapsed_s: r1((performance.now() - t0) / 1000), aborted: aborted() };
  pose.stats = stats;
  return { pose, stats };
}
