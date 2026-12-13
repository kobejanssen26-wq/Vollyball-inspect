import test from 'node:test';
import assert from 'node:assert/strict';
import { CameraStabilizer } from '../js/engine/stabilizer.js';
import { torsoColorLab } from '../js/engine/color.js';
import { rgbToLab } from '../js/engine/util.js';

// vloeiende, niet-repetitieve textuur die op elke (ook niet-gehele) positie te bemonsteren is
const F = (x, y) => {
  let v = 128;
  const comps = [[0.11, 0.07, 40, 0.3], [0.05, 0.19, 35, 1.1], [0.23, 0.03, 25, 2.0], [0.017, 0.031, 45, 0.7], [0.13, 0.17, 20, 4.2], [0.29, 0.21, 12, 5.0]];
  for (const [fx, fy, a, p] of comps) v += a * Math.sin(fx * x + fy * y + p);
  return v;
};
const frame = (w, h, ox, oy, rects = []) => {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = F(x + ox, y + oy);
  for (const [x1, y1, x2, y2, val] of rects) for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) if (x >= 0 && y >= 0 && x < w && y < h) g[y * w + x] = val;
  return g;
};

test('stabilizer vindt de verschuiving van de camera (subpixel) en negeert bewegende spelers', () => {
  const W = 160, H = 90, st = new CameraStabilizer({ workWidth: W });
  const offs = [[0, 0], [2.0, 1.0], [5.5, 1.5], [9.0, -2.0], [8.0, -4.5], [3.0, -3.0]];
  offs.forEach(([ox, oy], k) => {
    const rect = [20 + 12 * k, 30, 38 + 12 * k, 80, 250];                // 'speler' die door het beeld loopt
    const g = frame(W, H, ox, oy, [rect]);
    const r = st.update(g, W, H, [[rect[0], rect[1], rect[2], rect[3]]]);
    assert.ok(r.ok, `stap ${k} niet ok`);
    assert.ok(Math.abs(r.tx - ox) < 0.35 && Math.abs(r.ty - oy) < 0.35, `stap ${k}: (${r.tx.toFixed(2)}, ${r.ty.toFixed(2)}) ≠ (${ox}, ${oy})`);
  });
  assert.equal(st.failures, 0);
});

test('stabilizer: stilstaand beeld geeft geen drift; structuurloos beeld wordt niet verzonnen', () => {
  const W = 160, H = 90, st = new CameraStabilizer({ workWidth: W });
  for (let k = 0; k < 5; k++) st.update(frame(W, H, 0, 0), W, H, []);
  assert.ok(Math.abs(st.tx) < 0.05 && Math.abs(st.ty) < 0.05);
  const noise = (seed) => { let a = seed; const g = new Float32Array(W * H); for (let i = 0; i < g.length; i++) { a = (a * 1664525 + 1013904223) >>> 0; g[i] = 100 + (a >>> 24) * 0.9; } return g; };
  const st2 = new CameraStabilizer({ workWidth: W });
  st2.update(noise(1), W, H, []);
  const r = st2.update(noise(2), W, H, []);                              // twee onafhankelijke ruisbeelden: geen eenduidige match
  assert.equal(r.ok, false);
  assert.equal(st2.failures, 1);
  assert.equal(r.tx, 0);
});

test('shirtkleur: mediaan van het rompgebied, in Lab (OpenCV-schaal)', () => {
  const w = 40, h = 80, data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[4 * i] = 200; data[4 * i + 1] = 30; data[4 * i + 2] = 40; data[4 * i + 3] = 255; }   // rood shirt
  for (let y = 0; y < 8; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; data[o] = data[o + 1] = data[o + 2] = 255; }   // wit hoofd
  const lab = torsoColorLab({ data, width: w, height: h }, [0, 0, 40, 80]);
  const ref = rgbToLab(200, 30, 40);
  assert.ok(Math.hypot(lab[0] - ref[0], lab[1] - ref[1], lab[2] - ref[2]) < 1.5, JSON.stringify([lab, ref]));
  assert.equal(torsoColorLab({ data, width: w, height: h }, [0, 0, 4, 8]), null);   // te klein
});
