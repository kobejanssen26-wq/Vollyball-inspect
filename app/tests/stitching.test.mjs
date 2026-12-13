import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { summarize, stitch, smoothPositions, hampel } from '../js/engine/stitching.js';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/stitch_cases.json', import.meta.url)));

test('stitch geeft dezelfde koppelingen als Python', () => {
  for (const c of fx.stitch) {
    const tracks = c.tracks.map((t) => summarize(t.id, t.ts, t.ps, t.color));
    const m = stitch(tracks, c.unit_m);
    const expect = c.mapping;
    const diff = Object.keys(expect).filter((k) => m[k] !== expect[k]);
    assert.equal(diff.length, 0, `${diff.length} verschillen, bv. ${diff[0]}: ${m[diff[0]]} ≠ ${expect[diff[0]]}`);
  }
});

test('hampel + gladstrijken komen overeen met Python (< 1 mm)', () => {
  for (const c of fx.hampel) {
    const out = hampel(c.ts, c.ps);
    out.forEach((p, i) => { assert.ok(Math.abs(p[0] - c.out[i][0]) < 1e-3 && Math.abs(p[1] - c.out[i][1]) < 1e-3, `hampel ${i}`); });
  }
  for (const c of fx.smooth) {
    const out = smoothPositions(c.ts, c.ps, c.sigma);
    out.forEach((p, i) => { assert.ok(Math.abs(p[0] - c.out[i][0]) < 1e-3 && Math.abs(p[1] - c.out[i][1]) < 1e-3, `smooth ${i}: ${p} ≠ ${c.out[i]}`); });
  }
});

test('koppelt niet bij overlap in tijd of te grote afstand', () => {
  const ts = (a, b) => Array.from({ length: 20 }, (_, i) => a + ((b - a) * i) / 19);
  const line = (t, x0, vx) => t.map((tt) => [x0 + vx * tt, 4]);
  const a = summarize(1, ts(0, 2), line(ts(0, 2), 2, 1), [100, 128, 128]);
  const bNear = summarize(2, ts(2.4, 5), line(ts(2.4, 5), 2, 1), [101, 128, 128]);
  const bFar = summarize(3, ts(2.4, 5), line(ts(2.4, 5), 15, 1), [101, 128, 128]);
  const bOverlap = summarize(4, ts(1, 4), line(ts(1, 4), 3, 1), [100, 128, 128]);
  assert.equal(stitch([a, bNear])[2], 1);
  assert.equal(stitch([a, bFar])[3], 3);
  assert.equal(stitch([a, bOverlap])[4], 4);
  const bDark = summarize(5, ts(2.4, 5), line(ts(2.4, 5), 4.4, 1), [20, 128, 128]);
  assert.equal(stitch([a, bDark])[5], 5);                         // andere shirtkleur → andere speler
});

test('gladstrijken vermindert ruis en houdt een rechte lijn recht', () => {
  const ts = Array.from({ length: 60 }, (_, i) => i / 15);
  const ps = ts.map((t, i) => [2 * t + (i % 2 ? 0.1 : -0.1), 3]);
  const sm = smoothPositions(ts, ps, 0.3);
  const err = sm.reduce((a, p, i) => a + Math.abs(p[0] - 2 * ts[i]), 0) / sm.length;
  assert.ok(err < 0.05, `gemiddelde fout ${err}`);
});
