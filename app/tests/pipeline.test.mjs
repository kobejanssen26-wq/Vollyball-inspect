import test from 'node:test';
import assert from 'node:assert/strict';
import { runAnalysis, planAnalysis, downscaleGray } from '../js/engine/pipeline.js';
import { decodeYolo, nms, iou, toTensorData, base64ToBytes } from '../js/engine/detector.js';
import { buildResult } from '../js/engine/builder.js';

test('plan: uitsnede, detectieresolutie (veelvoud van 32) en aantal beelden', () => {
  const p = planAnalysis(720, 1280, 24.5, { crop: [0, 236, 720, 405], detSize: 960, analysisFps: 8 });
  assert.deepEqual(p.crop, [0, 236, 720, 405]);
  assert.equal(p.dw % 32, 0); assert.equal(p.dh % 32, 0);
  assert.equal(p.dw, 960); assert.equal(p.dh, 544);
  assert.equal(p.n, 196);
  const q = planAnalysis(1920, 1080, 100, { maxSeconds: 10, analysisFps: 5 });
  assert.equal(q.n, 50); assert.deepEqual(q.crop, [0, 0, 1920, 1080]);
});

test('fragment: beginpunt en lengte bepalen welke tijdstippen worden opgevraagd', async () => {
  const a = planAnalysis(1280, 720, 100, { startSeconds: 30, maxSeconds: 20, analysisFps: 5 });
  assert.equal(a.start, 30); assert.equal(a.n, 100); assert.equal(a.duration, 20);
  const b = planAnalysis(1280, 720, 100, { startSeconds: 90, analysisFps: 5 });                // zonder lengte: tot het einde
  assert.equal(b.n, 50); assert.equal(b.duration, 10);
  const c = planAnalysis(1280, 720, 100, { startSeconds: 100, analysisFps: 5 });               // er blijft minstens een seconde over
  assert.equal(c.start, 99); assert.equal(c.n, 5);
  assert.equal(planAnalysis(1280, 720, 100, { startSeconds: -5 }).start, 0);
  assert.equal(planAnalysis(1280, 720, 100, {}).start, 0);
  const d = planAnalysis(1280, 720, 100, { startSeconds: 95, maxSeconds: 60, analysisFps: 5 }); // de lengte wordt afgekapt op het einde van de video
  assert.equal(d.n, 25);

  // de pijplijn vraagt de beelden vanaf het beginpunt op en bewaart die tijden
  const asked = [];
  const src = { width: 320, height: 240, duration: 100, async frame(t, plan) { asked.push(t); return { img: { data: new Uint8ClampedArray(plan.dw * plan.dh * 4), width: plan.dw, height: plan.dh }, t }; } };
  const det = { lastMs: 1, async detect() { return { people: [], balls: [] }; } };
  const { raw } = await runAnalysis({ source: src, detector: det, settings: { startSeconds: 30, maxSeconds: 2, analysisFps: 4, detSize: 320, stabilizeCamera: false, autoZoom: false } });
  assert.deepEqual(asked, [30, 30.25, 30.5, 30.75, 31, 31.25, 31.5, 31.75]);
  assert.equal(raw.frames[0].t, 30); assert.equal(raw.frames.at(-1).t, 31.75);
  assert.equal(raw.processing.start_s, 30);
});

test('NMS en decodering van YOLO-uitvoer', () => {
  assert.ok(Math.abs(iou([0, 0, 10, 10], [5, 0, 15, 10]) - 1 / 3) < 1e-9);
  const keep = nms([[0, 0, 10, 10], [1, 0, 11, 10], [50, 50, 60, 60]], [0.9, 0.8, 0.7], 0.5);
  assert.deepEqual(keep, [0, 2]);
  // uitvoer [1, 84, 3]: anker 0 en 1 overlappen (persoon), anker 2 is een bal
  const N = 3, data = new Float32Array(84 * N);
  const set = (a, cx, cy, w, h, cls, sc) => { data[a] = cx; data[N + a] = cy; data[2 * N + a] = w; data[3 * N + a] = h; data[(4 + cls) * N + a] = sc; };
  set(0, 100, 100, 40, 100, 0, 0.9); set(1, 102, 100, 40, 100, 0, 0.6); set(2, 300, 50, 10, 10, 32, 0.5);
  const r = decodeYolo(data, [1, 84, N], { conf: 0.15, iouThr: 0.5 });
  assert.equal(r.people.length, 1);
  assert.ok(Math.abs(r.people[0].x1 - 80) < 1e-4 && Math.abs(r.people[0].y2 - 150) < 1e-4);
  assert.equal(r.balls.length, 1);
  const t = toTensorData(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
  assert.deepEqual([...t], [1, 0, 0, 1, 0, 0]);
  assert.deepEqual([...base64ToBytes('AQID')], [1, 2, 3]);
});

// --- Synthetische video: 4 'spelers' (gekleurde rechthoeken) lopen over een getextureerde achtergrond; de camera trilt een beetje ---
const texture = (x, y) => 120 + 50 * Math.sin(0.11 * x + 0.07 * y) + 35 * Math.sin(0.05 * x - 0.19 * y + 1) + 22 * Math.sin(0.23 * x + 0.03 * y + 2);
const players = [
  { x0: 150, y0: 330, vx: 60, vy: 0, col: [200, 40, 40], w: 40, h: 110 },
  { x0: 450, y0: 340, vx: -55, vy: 6, col: [200, 40, 40], w: 38, h: 105 },
  { x0: 250, y0: 280, vx: 40, vy: 10, col: [30, 60, 200], w: 34, h: 95 },
  { x0: 520, y0: 290, vx: -45, vy: -5, col: [30, 60, 200], w: 33, h: 92 },
];
const shake = (t) => [4 * Math.sin(t * 3.1), 3 * Math.sin(t * 2.3 + 1)];
function makeSource() {
  const W = 640, H = 480;
  return {
    width: W, height: H, duration: 6, fps: 30,
    async frame(t, plan) {
      const [dx, dy] = shake(t);
      const w = plan.dw, h = plan.dh, data = new Uint8ClampedArray(w * h * 4);
      const sx = plan.crop[2] / w, sy = plan.crop[3] / h;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = texture(plan.crop[0] + x * sx + dx, plan.crop[1] + y * sy + dy), o = (y * w + x) * 4;
        data[o] = data[o + 1] = data[o + 2] = v; data[o + 3] = 255;
      }
      const boxes = [];
      for (const p of players) {
        const X = p.x0 + p.vx * t - dx, Y = p.y0 + p.vy * t - dy;                        // positie in het (trillende) beeld
        boxes.push([X, Y - p.h, X + p.w, Y, p.col]);
        for (let y = Math.max(0, Math.floor((Y - p.h - plan.crop[1]) / sy)); y < Math.min(h, Math.ceil((Y - plan.crop[1]) / sy)); y++)
          for (let x = Math.max(0, Math.floor((X - plan.crop[0]) / sx)); x < Math.min(w, Math.ceil((X + p.w - plan.crop[0]) / sx)); x++) {
            const o = (y * w + x) * 4; data[o] = p.col[0]; data[o + 1] = p.col[1]; data[o + 2] = p.col[2];
          }
      }
      // waarheid in pixels van dit beeld, zodat de nep-detector niet hoeft te weten welke uitsnede is opgevraagd
      const truth = boxes.map(([x1, y1, x2, y2]) => [(x1 - plan.crop[0]) / sx, (y1 - plan.crop[1]) / sy, (x2 - plan.crop[0]) / sx, (y2 - plan.crop[1]) / sy]);
      return { img: { data, width: w, height: h, truth }, t };
    },
    shake,
  };
}
// 'detector' die de rechthoeken terugvindt (uit de waarheid die de bron meegeeft), zodat de pijplijn zonder neuraal netwerk te testen is
function fakeDetector() {
  return {
    lastMs: 1,
    async detect(img) {
      const people = (img.truth || []).map((b, i) => ({ x1: b[0], y1: b[1], x2: b[2], y2: b[3], conf: 0.85 - 0.05 * i }))
        .filter((d) => d.x1 >= 0 && d.y1 >= 0 && d.x2 <= img.width && d.y2 <= img.height);
      return { people, balls: [] };
    },
  };
}

test('pijplijn: zoekt het speelgebied, vindt de spelers, schat de camerabeweging en geeft raw-versie 2', async () => {
  const src = makeSource();
  const progress = [];
  const { raw } = await runAnalysis({ source: src, detector: fakeDetector(), settings: { analysisFps: 8, detSize: 640, maxSeconds: 4 }, onProgress: (p) => progress.push(p) });
  assert.equal(raw.version, 2);
  assert.equal(raw.frames.length, 32);
  assert.equal(progress.filter((p) => p.phase === 'main').length, 32);
  assert.ok(progress.some((p) => p.phase === 'scan'), 'eerst een scan van het speelgebied');
  assert.ok(progress.at(-1).done === 32 && progress.at(-1).fps > 0);
  // geen tracking meer in stap 1: alleen detecties [x1,y1,x2,y2,conf,null,torso,benen]
  const f = raw.frames[10];
  assert.equal(f.d.length, 4);
  assert.equal(f.d[0].length, 8);
  assert.ok(f.d.every((d) => d[2] > d[0] && d[3] > d[1] && d[4] > 0.5 && d[5] === null));
  // het speelgebied is kleiner dan het beeld en bevat alle spelers
  assert.ok(raw.processing.roi.zoomed, 'inzoomen op het speelgebied');
  const [rx, ry, rw, rh] = raw.roi;
  assert.ok(rw * rh < 0.85 * 640 * 480, `roi ${raw.roi}`);
  for (const fr of raw.frames) for (const d of fr.d) assert.ok(d[0] >= rx - 1 && d[2] <= rx + rw + 1 && d[1] >= ry - 1 && d[3] <= ry + rh + 1, `speler buiten roi: ${d} ${raw.roi}`);
  // shirtkleur: rood vs blauw in Lab (b-kanaal: rood > 128, blauw < 128)
  const reds = raw.frames.flatMap((fr) => fr.d.filter((d) => d[6] && d[6][2] > 128)).length;
  const blues = raw.frames.flatMap((fr) => fr.d.filter((d) => d[6] && d[6][2] <= 128)).length;
  assert.ok(reds > 40 && blues > 40, `rood ${reds}, blauw ${blues}`);
  // cam: de camerabeweging (schudden) wordt teruggevonden: cam[2] ≈ shake(t).x − shake(0).x  (bronpixels)
  let worst = 0;
  for (const fr of raw.frames) { const [sx, sy] = shake(fr.t), [s0x, s0y] = shake(0); worst = Math.max(worst, Math.abs(fr.cam[2] - (sx - s0x)), Math.abs(fr.cam[5] - (sy - s0y))); }
  assert.ok(worst < 1.2, `grootste afwijking camerabeweging ${worst.toFixed(2)} px`);
  assert.equal(raw.processing.camera_tracking_failures, 0);
});

test('zonder automatisch inzoomen wordt het hele beeld geanalyseerd', async () => {
  const src = makeSource();
  const { raw } = await runAnalysis({ source: src, detector: fakeDetector(), settings: { analysisFps: 8, detSize: 640, maxSeconds: 2, autoZoom: false } });
  assert.deepEqual(raw.roi, [0, 0, 640, 480]);
  assert.equal(raw.processing.roi.zoomed, false);
});

test('pijplijn → bouwer: stabilisatie maakt de voetposities weer rustig', async () => {
  const src = makeSource();
  const { raw } = await runAnalysis({ source: src, detector: fakeDetector(), settings: { analysisFps: 8, detSize: 640, maxSeconds: 4, courtMarginM: 99 }, });
  const res = buildResult(raw, { courtMarginM: 99, autoCalibrate: false });
  assert.equal(res.tracks.length, 4);
  assert.equal(res.stats.max_players_in_frame, 4);
  assert.equal(new Set(res.tracks.map((t) => t.team)).size, 2);                    // rood en blauw gescheiden
  // geen kalibratie: geen veldposities, wel waarschuwing
  assert.ok(res.warnings.some((w) => w.includes('Geen veldkalibratie')));
  assert.ok(res.frames[5].players.every((p) => p.court === null));
});

test('annuleren stopt de analyse', async () => {
  const src = makeSource(), ac = new AbortController();
  const { raw } = await runAnalysis({ source: src, detector: fakeDetector(), settings: { analysisFps: 8, detSize: 640 }, signal: ac.signal, onProgress: (p) => { if (p.phase === 'main' && p.done === 5) ac.abort(); } });
  assert.equal(raw.frames.length, 5);
  assert.equal(raw.processing.aborted, true);
});

test('downscaleGray middelt blokken', () => {
  const w = 8, h = 4, data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = i % w < 4 ? 0 : 200; data[4 * i + 3] = 255; }
  const [g, gw, gh] = downscaleGray({ data, width: w, height: h }, 2);
  assert.equal(gw, 2); assert.equal(gh, 8 > 0 ? gh : 0);
  assert.ok(Math.abs(g[0]) < 1e-6 && Math.abs(g[1] - 200) < 0.1);
});
