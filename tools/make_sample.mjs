// Maakt de voorbeeldbestanden voor de app uit een ruwe analyse (raw.json van de browser-engine, bv. via app/tests/e2e_engine.mjs):
//   app/sample/demo_raw.json  de ruwe detecties van de demovideo (zodat de voorbeeldanalyse direct opent)
//   app/sample/hero.json      een korte lus met veldposities voor het beeld op het startscherm
// Gebruik: node tools/make_sample.mjs pad/naar/raw.json [x,y,w,h] [pad/naar/pose.json]
//   pose.json: de houdingen van de spelers (app/tests/e2e_pose.mjs); ze worden in demo_raw.json bewaard zodat de voorbeeldanalyse de 3D-weergave met bewegingen toont
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildResult } from '../app/js/engine/builder.js';
import { buildView, sampleAt } from '../app/js/data.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawPath = process.argv[2];
const crop = (process.argv[3] || '0,236,720,405').split(',').map(Number);
if (!rawPath) { console.error('Geef het pad naar raw.json op.'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
raw.crop = crop;
if (process.argv[4]) raw.pose = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));
const out = path.join(root, 'app', 'sample');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'demo_raw.json'), JSON.stringify(raw));

const res = buildResult(raw, { crop });
const view = buildView(res);
// kies het venster van 10 s met de meeste betrouwbare spelers op het veld
const WIN = 10, step = 0.5;
let best = { t: view.t0, score: -1 };
for (let t = view.t0; t + WIN <= view.tEnd + 1e-6; t += step) {
  let s = 0, n = 0;
  for (let u = t; u < t + WIN; u += 0.5) { for (const id of view.ids) { const p = sampleAt(view.tracks.get(id), u, view.maxGapS, view.tol); if (p && Number.isFinite(p.x) && p.inPlay) s++; } n++; }
  if (s / n > best.score) best = { t, score: s / n };
}
const tracks = [];
for (const id of view.ids) {
  const tr = view.tracks.get(id);
  const ts = [], x = [], y = [];
  for (let i = 0; i < tr.n; i++) if (tr.ts[i] >= best.t && tr.ts[i] <= best.t + WIN && Number.isFinite(tr.x[i]) && tr.inPlay[i] && tr.x[i] > -0.4 && tr.x[i] < 18.4 && tr.y[i] > -0.4 && tr.y[i] < 9.4) { ts.push(+(tr.ts[i] - best.t).toFixed(3)); x.push(+tr.x[i].toFixed(2)); y.push(+tr.y[i].toFixed(2)); }
  if (ts.length >= 6) tracks.push({ id, team: tr.team, ts, x, y });
}
fs.writeFileSync(path.join(out, 'hero.json'), JSON.stringify({ duration: WIN, fps: view.fps, tracks }));
console.log(`demo_raw.json (${(fs.statSync(path.join(out, 'demo_raw.json')).size / 1024).toFixed(0)} kB), hero.json: ${tracks.length} spelers, venster vanaf ${best.t.toFixed(1)} s (gem. ${best.score.toFixed(1)} spelers)`);
console.log('spelers:', res.stats.tracks_players, 'waarschuwingen:', res.warnings.length);
