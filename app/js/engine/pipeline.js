// De analyse-pijplijn (stap 1): loopt de video beeld voor beeld af en bewaart wat er te zien is, zonder al te beslissen wat een speler is.
//   1. scan: een paar beelden verspreid over het fragment → waar wordt gespeeld? (roi.js; publiek en bank vallen buiten het speelgebied)
//   2. hoofdronde: seek → uitsnede van het speelgebied op detectieresolutie → persoondetectie met lage drempel → shirt- en broekkleur
//      → camerabeweging (stabilizer.js op een klein beeld van het hele kader)
// Alles wat daarna gebeurt (tracking, rollen, veld, teams, ID's) staat in analysis.js en draait zonder neuraal netwerk, zodat een
// bewaarde analyse opnieuw doorgerekend kan worden met andere instellingen. Ruwe indeling: versie 2 (zie analysis.js).
// De pijplijn kent geen DOM: een `source` levert de beelden (zie makeVideoSource in video.js), zodat hij ook in Node te testen is.
import { torsoColorLab, legColorLab } from './color.js';
import { CameraStabilizer } from './stabilizer.js';
import { planRoi } from './roi.js';
import { normalizeSettings } from './settings.js';

const round32 = (v) => Math.max(64, Math.round(v / 32) * 32);
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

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

/** Beeld op detectieresolutie voor een uitsnede [x, y, w, h] van de bron: nooit meer dan 2× vergroten. */
export function viewFor(crop, detSize) {
  const scale = Math.min(2, detSize / Math.max(crop[2], crop[3]));
  return { crop, dw: round32(crop[2] * scale), dh: round32(crop[3] * scale) };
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
const r1 = (v) => Math.round(v * 10) / 10;

/**
 * source: { width, height, duration, frame(t, view) → Promise<{ img: {data,width,height}, t }> }, met view = {crop:[x,y,w,h], dw, dh}:
 *         de uitsnede `crop` van de bron, geschaald naar dw × dh pixels.
 * detector: { detect(img, {conf, iouThr}) → Promise<{people:[{x1,y1,x2,y2,conf}], balls}> }  (coördinaten in `img`-pixels)
 * Return { raw, plan }.
 */
export async function runAnalysis({ source, detector, settings, onProgress = null, onFrame = null, signal = null }) {
  const plan = planAnalysis(source.width, source.height, source.duration, settings);
  const s = plan.s;
  const [cx, cy, cw, ch] = plan.crop;
  const t0 = performance.now();
  const aborted = () => !!signal?.aborted;

  // ---- 1. speelgebied zoeken
  let roiInfo = { zoomed: false, movers: 0, statics: 0, reason: 'uitgeschakeld', scan_frames: 0 };
  let roi = plan.crop.slice();
  if (s.autoZoom) {
    const nScan = clampN(Math.round(plan.duration / 2), 8, 14);
    const scanLong = round32(Math.max(640, 0.66 * s.detSize));
    const sv = viewFor(plan.crop, scanLong);
    const scan = [];
    for (let k = 0; k < nScan && !aborted(); k++) {
      const t = plan.start + ((k + 0.5) / nScan) * Math.max(0.1, plan.duration - 0.05);
      let fr;
      try { fr = await source.frame(t, sv); } catch (e) { continue; }
      const res = await detector.detect(fr.img, { conf: 0.2, iouThr: 0.5 });
      const kx = cw / sv.dw, ky = ch / sv.dh;
      scan.push({ t: fr.t, dets: res.people.map((d) => [cx + d.x1 * kx, cy + d.y1 * ky, cx + d.x2 * kx, cy + d.y2 * ky, d.conf]) });
      onProgress?.({ phase: 'scan', done: k + 1, total: nScan, elapsedS: (performance.now() - t0) / 1000, etaS: 0, fps: 0, detMs: detector.lastMs || 0 });
      onFrame?.({ phase: 'scan', k, t: fr.t, img: fr.img, view: sv, plan, dets: scan[scan.length - 1].dets.map((d) => [d[0], d[1], d[2], d[3], d[4]]), balls: [] });
      await nextTick();
    }
    if (scan.length >= 4) {
      const pr = planRoi(scan, plan.crop);
      roi = pr.roi; roiInfo = { zoomed: pr.zoomed, movers: pr.movers, statics: pr.statics, reason: pr.reason, scan_frames: scan.length };
    } else roiInfo = { ...roiInfo, reason: 'te weinig scanbeelden', scan_frames: scan.length };
  }

  // ---- 2. hoofdronde
  const view = viewFor(roi, s.detSize);
  const kx = roi[2] / view.dw, ky = roi[3] / view.dh;
  const thumbW = 160, thumbView = { crop: plan.crop, dw: thumbW, dh: Math.max(8, Math.round((thumbW * ch) / cw)) };
  const stab = s.stabilizeCamera ? new CameraStabilizer({ workWidth: thumbW }) : null;
  const frames = [];
  let rawDets = 0;
  const tMain = performance.now();
  for (let k = 0; k < plan.n; k++) {
    if (aborted()) break;
    let fr;
    try { fr = await source.frame(plan.start + k / plan.fps, view); } catch (e) { if (aborted()) break; continue; }   // een beeld dat niet te lezen is overslaan
    const img = fr.img;
    const res = await detector.detect(img, { conf: s.conf, iouThr: s.iou });
    const dets = [];
    for (const d of res.people) {
      const x1 = clampN(roi[0] + d.x1 * kx, 0, source.width), x2 = clampN(roi[0] + d.x2 * kx, 0, source.width);
      const y1 = clampN(roi[1] + d.y1 * ky, 0, source.height), y2 = clampN(roi[1] + d.y2 * ky, 0, source.height);
      if (y2 - y1 < s.minBoxHeightPx || x2 - x1 <= 3) continue;
      const box = [d.x1, d.y1, d.x2, d.y2];
      const tor = torsoColorLab(img, box), leg = legColorLab(img, box);
      dets.push([r1(x1), r1(y1), r1(x2), r1(y2), +d.conf.toFixed(3), null, tor ? tor.map((v) => r1(v)) : null, leg ? leg.map((v) => r1(v)) : null]);
    }
    rawDets += dets.length;
    const frame = { i: k, t: +fr.t.toFixed(4), d: dets };
    if (stab) {
      try {
        const th = (await source.frame(fr.t, thumbView)).img;                  // klein beeld van het hele kader, voor de camerabeweging
        const [g, gw, gh] = downscaleGray(th, thumbW);
        const sc = cw / gw;                                                    // werkpixel → bronpixel
        const boxes = dets.filter((d) => d[4] >= 0.3).map((d) => [(d[0] - cx) / sc, (d[1] - cy) / sc, (d[2] - cx) / sc, (d[3] - cy) / sc]);
        const r = stab.update(g, gw, gh, boxes);
        frame.cam = [1, 0, +(r.tx * sc).toFixed(3), 0, 1, +(r.ty * sc).toFixed(3), 0, 0, 1];
      } catch (e) { /* camerabeweging van dit beeld overslaan */ }
    }
    frames.push(frame);
    const elapsed = (performance.now() - tMain) / 1000, done = k + 1;
    onProgress?.({ phase: 'main', done, total: plan.n, elapsedS: elapsed, etaS: (elapsed / done) * (plan.n - done), fps: done / Math.max(elapsed, 1e-6), detMs: detector.lastMs || 0 });
    onFrame?.({ k, t: fr.t, img, view, plan, dets, balls: res.balls });
    await nextTick();                                                          // ruimte voor de interface (annuleren, voortgang)
  }
  const elapsed = (performance.now() - t0) / 1000;
  const raw = {
    version: 2,
    video: { width: source.width, height: source.height, fps: source.fps || null, frame_count: null, duration_s: +source.duration.toFixed(3) },
    stride: null, crop: s.crop.length === 4 ? plan.crop : null, roi, frames,
    processing: { elapsed_s: +elapsed.toFixed(2), frames_processed: frames.length, fps: +(frames.length / Math.max(elapsed, 1e-6)).toFixed(2), raw_detections: rawDets,
      device: 'browser-wasm', model: 'yolo11n', analysis_fps: plan.fps, start_s: +plan.start.toFixed(3), camera_tracking_failures: stab ? stab.failures : 0,
      det_size: s.detSize, det_view: [view.dw, view.dh], roi: roiInfo, aborted: aborted() },
  };
  return { raw, plan };
}
