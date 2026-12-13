// End-to-end test van de browser-engine in een echte (headless) Chromium: video laden → ONNX-model → tracking → veldschatting.
// Gebruik:  node app/tests/e2e_engine.mjs [pad/naar/video.mp4] [maxSeconden] [--crop=x,y,w,h] [--fps=8] [--size=960]
// Vereist: Playwright met Chromium, en de bestanden uit tools/prepare_assets.py. Serveert de map `app/` rechtstreeks uit het bestandssysteem
// (geen webserver nodig).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith(`--${n}=`)); return a ? a.split('=')[1] : d; };
const pos = args.filter((a) => !a.startsWith('--'));
const videoPath = path.resolve(pos[0] || path.join(appDir, '..', 'data', 'samples', 'demo.mp4'));
const maxSeconds = Number(pos[1] || 0);
const crop = (flag('crop', '0,236,720,405')).split(',').map(Number);
const fps = Number(flag('fps', 8)), size = Number(flag('size', 960));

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

const videoB64 = fs.readFileSync(videoPath).toString('base64');
const t0 = Date.now();
const out = await page.evaluate(async ({ videoB64, maxSeconds, crop, fps, size }) => {
  const log = [];
  const imp = (p) => import(p);
  const ort = await imp('/vendor/ort.wasm.min.mjs');
  const { Detector, base64ToBytes } = await imp('/js/engine/detector.js');
  const { loadVideo, makeVideoSource } = await imp('/js/engine/video.js');
  const { runAnalysis } = await imp('/js/engine/pipeline.js');
  const { buildResult } = await imp('/js/engine/builder.js');
  const tm = performance.now();
  const modelTxt = await (await fetch('/model/yolo11n.b64.txt')).text();
  const det = await Detector.create(ort, base64ToBytes(modelTxt), { wasmPaths: '/vendor/' });
  log.push(`model geladen in ${((performance.now() - tm) / 1000).toFixed(1)} s`);
  const bin = Uint8Array.from(atob(videoB64), (c) => c.charCodeAt(0));
  const v = await loadVideo(new Blob([bin], { type: 'video/mp4' }));
  log.push(`video ${v.videoWidth}×${v.videoHeight}, ${v.duration.toFixed(1)} s`);
  const src = makeVideoSource(v);
  const settings = { analysisFps: fps, detSize: size, maxSeconds, crop: crop.length === 4 ? crop : [] };
  const ta = performance.now();
  let detSum = 0, nP = 0;
  const { raw, plan } = await runAnalysis({ source: src, detector: det, settings, onProgress: (p) => { detSum += p.detMs; nP++; } });
  log.push(`gem. detectietijd ${(detSum / nP).toFixed(0)} ms per beeld`);
  log.push(`analyse: ${raw.frames.length} beelden in ${((performance.now() - ta) / 1000).toFixed(1)} s (${(raw.frames.length / ((performance.now() - ta) / 1000)).toFixed(2)} b/s), detectie ${plan.dw}×${plan.dh}`);
  const tb = performance.now();
  const res = buildResult(raw, settings);
  log.push(`bouwen: ${(performance.now() - tb).toFixed(0)} ms`);
  return { log, raw: { processing: raw.processing, n: raw.frames.length, dets: raw.frames.reduce((a, f) => a + f.d.length, 0), cam: raw.frames.slice(0, 3).map((f) => f.cam) },
    stats: res.stats, calibration: res.calibration && res.calibration.diag, warnings: res.warnings,
    tracks: res.tracks.map((t) => ({ id: t.id, team: t.team, frames: t.frames, dist: t.distance_m, v: t.max_speed_ms, hex: t.shirt_hex })),
    perFrame: res.frames.map((f) => f.players.length), rawJson: JSON.stringify(raw) };
}, { videoB64, maxSeconds, crop, fps, size });
console.log(out.log.join('\n'));
console.log('raw:', JSON.stringify(out.raw));
console.log('stats:', JSON.stringify(out.stats));
console.log('kalibratie:', JSON.stringify(out.calibration));
console.log('waarschuwingen:\n  ' + out.warnings.join('\n  '));
console.log('spelers per beeld (gem/max):', (out.perFrame.reduce((a, b) => a + b, 0) / out.perFrame.length).toFixed(1), Math.max(...out.perFrame));
console.log('tracks:', out.tracks.map((t) => `#${t.id}(t${t.team},${t.frames}f,${t.dist}m)`).join(' '));
fs.writeFileSync(path.join(process.env.E2E_OUT || '/tmp', 'e2e_raw.json'), out.rawJson);
console.log(`totaal ${((Date.now() - t0) / 1000).toFixed(0)} s; raw.json → ${path.join(process.env.E2E_OUT || '/tmp', 'e2e_raw.json')}`);
await browser.close();
