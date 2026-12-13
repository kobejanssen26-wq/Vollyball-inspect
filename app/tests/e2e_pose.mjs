// End-to-end test van de houdingsherkenning in een echte (headless) Chromium: video laden → ONNX-model (RTMPose-t) → houdingen van de spelers.
// Gebruik:  node app/tests/e2e_pose.mjs video.mp4 raw.json [maxBeelden] [referentie-pose.json] [uitvoer.json]
//   raw.json: ruwe analyse (stap 1) van dezelfde video; een eventuele referentie (uit de Python-versie) wordt vergeleken (gemiddelde afstand per punt).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const [videoPath, rawPath, maxFramesArg, refPath, outPath] = process.argv.slice(2);
if (!videoPath || !rawPath) { console.log('gebruik: node app/tests/e2e_pose.mjs video.mp4 raw.json [maxBeelden] [referentie.json] [uitvoer.json]'); process.exit(1); }
const maxFrames = Number(maxFramesArg || 0);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.txt': 'text/plain', '.json': 'application/json', '.css': 'text/css' };
const ORIGIN = 'http://app.test';
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(`[browser ${m.type()}]`, m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.route(`${ORIGIN}/**`, async (route) => {
  const u = new URL(route.request().url());
  const file = u.pathname === '/' ? path.join(appDir, 'tests', 'harness.html') : path.join(appDir, decodeURIComponent(u.pathname));
  if (!file.startsWith(appDir) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'niet gevonden' });
  await route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file), headers: { 'cache-control': 'no-store' } });
});
fs.writeFileSync(path.join(appDir, 'tests', 'harness.html'), '<!doctype html><meta charset="utf-8"><title>harness</title><body>engine-test</body>');
await page.goto(`${ORIGIN}/`);

const videoB64 = fs.readFileSync(path.resolve(videoPath)).toString('base64');
const raw = JSON.parse(fs.readFileSync(path.resolve(rawPath), 'utf8'));
const t0 = Date.now();
const out = await page.evaluate(async ({ videoB64, raw, maxFrames }) => {
  const log = [];
  const imp = (p) => import(p);
  const ort = await imp('/vendor/ort.wasm.min.mjs');
  const { base64ToBytes } = await imp('/js/engine/detector.js');
  const { PoseEstimator, runPosePass } = await imp('/js/engine/pose.js');
  const { loadVideo, makeVideoSource } = await imp('/js/engine/video.js');
  const { buildResult } = await imp('/js/engine/builder.js');
  ort.env.wasm.wasmPaths = '/vendor/'; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
  const tm = performance.now();
  const txt = await (await fetch('/model/rtmpose_t.b64.txt')).text();
  const est = await PoseEstimator.create(ort, base64ToBytes(txt));
  log.push(`houdingsmodel geladen in ${((performance.now() - tm) / 1000).toFixed(1)} s`);
  const bin = Uint8Array.from(atob(videoB64), (c) => c.charCodeAt(0));
  const v = await loadVideo(new Blob([bin], { type: 'video/mp4' }));
  const src = makeVideoSource(v);
  const result = buildResult(raw, {});
  if (maxFrames) result.frames = result.frames.slice(0, maxFrames);
  const ts = performance.now();
  let sumMs = 0, nMs = 0;
  const { pose, stats } = await runPosePass({ source: src, estimator: est, result, onProgress: (p) => { sumMs += p.poseMs; nMs++; } });
  log.push(`houdingen: ${stats.poses} in ${stats.frames} beelden, ${((performance.now() - ts) / 1000).toFixed(1)} s (houdingsmodel gem. ${(sumMs / Math.max(1, nMs)).toFixed(0)} ms per beeld), gem. zekerheid ${stats.mean_score}, batch ${est.maxBatch}`);
  return { log, pose, stats };
}, { videoB64, raw, maxFrames });
console.log(out.log.join('\n'));
if (outPath) fs.writeFileSync(path.resolve(outPath), JSON.stringify(out.pose));
if (refPath) {
  const ref = JSON.parse(fs.readFileSync(path.resolve(refPath), 'utf8'));
  let n = 0, sum = 0, big = 0, scoreDiff = 0;
  for (const [k, rec] of Object.entries(out.pose.frames)) {
    const rf = ref.frames[k]; if (!rf) continue;
    for (const [di, kp] of Object.entries(rec)) {
      const rk = rf[di]; if (!rk) continue;
      for (let j = 0; j < 17; j++) {
        if (rk[j * 3 + 2] < 0.3) continue;
        const d = Math.hypot(kp[j * 3] - rk[j * 3], kp[j * 3 + 1] - rk[j * 3 + 1]);
        sum += d; n++; if (d > 3) big++; scoreDiff += Math.abs(kp[j * 3 + 2] - rk[j * 3 + 2]);
      }
    }
  }
  console.log(`vergelijking met Python-referentie: ${n} punten, gemiddelde afstand ${(sum / n).toFixed(2)} px, ${(100 * big / n).toFixed(1)}% verder dan 3 px, gem. verschil in zekerheid ${(scoreDiff / n).toFixed(3)}`);
}
console.log(`totaal ${((Date.now() - t0) / 1000).toFixed(0)} s`);
await browser.close();
