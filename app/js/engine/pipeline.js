// De analyse-pijplijn: loopt de video beeld voor beeld af (zoeken naar tijdstip → uitsnede → detectie → tracking → shirtkleur →
// camerastabilisatie) en levert de ruwe resultaten (zelfde indeling als raw.json van de Python-engine).
// De pijplijn kent geen DOM: een `source` levert de beelden (zie makeVideoSource in video.js), zodat hij ook in Node te testen is.
import { ByteTracker } from './tracker.js';
import { torsoColorLab } from './color.js';
import { CameraStabilizer, toGray } from './stabilizer.js';
import { normalizeSettings } from './settings.js';

const round32 = (v) => Math.max(64, Math.round(v / 32) * 32);

/** Bepaalt uitsnede, detectieresolutie en aantal te analyseren beelden. */
export function planAnalysis(width, height, duration, settings) {
  const s = normalizeSettings(settings);
  let [cx, cy, cw, ch] = [0, 0, width, height];
  if (s.crop.length === 4) {
    cx = Math.max(0, Math.min(width - 16, Math.round(s.crop[0]))); cy = Math.max(0, Math.min(height - 16, Math.round(s.crop[1])));
    cw = Math.max(16, Math.min(width - cx, Math.round(s.crop[2]))); ch = Math.max(16, Math.min(height - cy, Math.round(s.crop[3])));
  }
  const scale = s.detSize / Math.max(cw, ch);
  // fragment: vanaf `start` (s), hoogstens `maxSeconds` lang (0 = tot het einde); er blijft altijd minstens een seconde over
  const start = Math.max(0, Math.min(s.startSeconds, Math.max(0, duration - 1)));
  const avail = Math.max(0, duration - start);
  const dur = s.maxSeconds > 0 ? Math.min(avail, s.maxSeconds) : avail;
  const n = Math.max(1, Math.floor(dur * s.analysisFps));
  return { crop: [cx, cy, cw, ch], dw: round32(cw * scale), dh: round32(ch * scale), n, fps: s.analysisFps, start, duration: dur, s };
}

/** Verkleint een RGBA-beeld naar een grijsbeeld van breedte `ww` (gemiddelde per blok). */
export function downscaleGray(img, ww) {
  const { data, width: W, height: H } = img;
  const wh = Math.max(8, Math.round((H * ww) / W)), fx = W / ww, fy = H / wh;
  const g = new Float32Array(ww * wh);
  for (let y = 0; y < wh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < ww; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const o = (yy * W + xx) * 4; s += 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]; n++; }
      g[y * ww + x] = s / n;
    }
  }
  return [g, ww, wh];
}

const nextTick = () => new Promise((r) => setTimeout(r, 0));

/**
 * source: { width, height, duration, frame(t, plan) → Promise<{ img: {data,width,height} (uitsnede op detectieresolutie), t }> }
 * detector: { detect(img, {conf, iouThr}) → Promise<{people:[{x1,y1,x2,y2,conf}], balls}> }  (coördinaten in `img`-pixels)
 * Return { raw, plan }.
 */
export async function runAnalysis({ source, detector, settings, onProgress = null, onFrame = null, signal = null }) {
  const plan = planAnalysis(source.width, source.height, source.duration, settings);
  const s = plan.s;
  const [cx, cy, cw, ch] = plan.crop;
  const kx = cw / plan.dw, ky = ch / plan.dh;
  const tracker = new ByteTracker({ highThresh: s.trackHighThresh, lowThresh: s.trackLowThresh, newThresh: s.newTrackThresh,
    matchThresh: s.matchThresh, bufferSeconds: s.trackBufferSeconds, fps: plan.fps });
  const stab = s.stabilizeCamera ? new CameraStabilizer({ workWidth: 160 }) : null;
  const frames = [];
  let rawDets = 0;
  const t0 = performance.now();
  for (let k = 0; k < plan.n; k++) {
    if (signal?.aborted) break;
    let fr;
    try { fr = await source.frame(plan.start + k / plan.fps, plan); } catch (e) { if (signal?.aborted) break; continue; }   // een beeld dat niet te lezen is overslaan
    const img = fr.img;
    const res = await detector.detect(img, { conf: s.conf, iouThr: s.iou });
    const dets = res.people
      .map((d) => ({ x1: cx + d.x1 * kx, y1: cy + d.y1 * ky, x2: cx + d.x2 * kx, y2: cy + d.y2 * ky, conf: d.conf, src: d }))
      .map((d) => ({ ...d, x1: Math.max(0, Math.min(source.width, d.x1)), x2: Math.max(0, Math.min(source.width, d.x2)), y1: Math.max(0, Math.min(source.height, d.y1)), y2: Math.max(0, Math.min(source.height, d.y2)) }))
      .filter((d) => d.y2 - d.y1 >= s.minBoxHeightPx && d.x2 - d.x1 > 4);
    rawDets += dets.length;
    const tracked = tracker.update(dets);
    const out = [];
    for (const tr of tracked) {
      const det = dets[tr.det];
      let lab = null;
      if (det) lab = torsoColorLab(img, [det.src.x1, det.src.y1, det.src.x2, det.src.y2]);
      out.push([tr.id, +tr.x1.toFixed(1), +tr.y1.toFixed(1), +tr.x2.toFixed(1), +tr.y2.toFixed(1), +tr.conf.toFixed(3), lab ? lab.map((v) => +v.toFixed(1)) : null]);
    }
    const frame = { i: k, t: +fr.t.toFixed(4), d: out };
    if (stab) {
      const [g, gw, gh] = downscaleGray(img, 160);
      const sc = plan.crop[2] / gw;                                  // werkpixel → bronpixel
      const boxes = out.map((o) => [(o[1] - cx) / sc, (o[2] - cy) / sc, (o[3] - cx) / sc, (o[4] - cy) / sc]);
      const r = stab.update(g, gw, gh, boxes);
      frame.cam = [1, 0, +(r.tx * sc).toFixed(3), 0, 1, +(r.ty * sc).toFixed(3), 0, 0, 1];
    }
    frames.push(frame);
    const elapsed = (performance.now() - t0) / 1000, done = k + 1;
    onProgress?.({ done, total: plan.n, elapsedS: elapsed, etaS: (elapsed / done) * (plan.n - done), fps: done / Math.max(elapsed, 1e-6), detMs: detector.lastMs || 0 });
    onFrame?.({ k, t: fr.t, img, plan, tracked: out, dets, balls: res.balls });
    await nextTick();                                                 // ruimte voor de interface (annuleren, voortgang)
  }
  const elapsed = (performance.now() - t0) / 1000;
  const raw = {
    video: { width: source.width, height: source.height, fps: source.fps || null, frame_count: null, duration_s: +source.duration.toFixed(3) },
    stride: null, crop: s.crop.length === 4 ? plan.crop : null, frames,
    processing: { elapsed_s: +elapsed.toFixed(2), frames_processed: frames.length, fps: +(frames.length / Math.max(elapsed, 1e-6)).toFixed(2), raw_detections: rawDets,
      device: 'browser-wasm', model: 'yolo11n', analysis_fps: plan.fps, start_s: +plan.start.toFixed(3), camera_tracking_failures: stab ? stab.failures : 0, aborted: !!signal?.aborted },
  };
  return { raw, plan };
}
