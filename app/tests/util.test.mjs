import test from 'node:test';
import assert from 'node:assert/strict';
import { median, percentile, inv3, mul3, apply3, principalAxis2, rgbToLab, labToRgb, hexToLab, labToHex, kmeans2, rng } from '../js/engine/util.js';

const close = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

test('median/percentile gelijk aan numpy', () => {
  close(median([5, 1, 3]), 3); close(median([4, 1, 3, 2]), 2.5);
  close(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 9.55);
  close(percentile([10, 0, 5], 50), 5);
});

test('3×3 inverse en toepassen', () => {
  const H = [1.2, 0.1, 30, -0.05, 0.9, 10, 1e-4, 2e-4, 1];
  const Hi = inv3(H); const I = mul3(H, Hi);
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => close(I[i], v, 1e-9));
  const p = apply3(H, 100, 50); const q = apply3(Hi, p[0], p[1]);
  close(q[0], 100, 1e-7); close(q[1], 50, 1e-7);
});

test('hoofdas 2×2', () => {
  const [x, y] = principalAxis2(4, 0, 1); close(Math.abs(x), 1); close(y, 0);
  const [a, b] = principalAxis2(2.5, 1.5, 2.5); close(Math.abs(a), Math.SQRT1_2, 1e-9); close(Math.abs(b), Math.SQRT1_2, 1e-9);
});

test('Lab: waarden in OpenCV-schaal en rondreis', () => {
  const white = rgbToLab(255, 255, 255); close(white[0], 255, 0.5); close(white[1], 128, 1); close(white[2], 128, 1);
  const red = rgbToLab(255, 0, 0); assert.ok(red[1] > 190);                // OpenCV: a ≈ 208 voor rood
  for (const c of [[10, 48, 160], [240, 240, 240], [200, 30, 30], [30, 200, 90]]) {
    const back = labToRgb(...rgbToLab(...c)); c.forEach((v, i) => assert.ok(Math.abs(back[i] - v) <= 2, `${c} -> ${back}`));
  }
  assert.equal(labToHex(hexToLab('#2f6bff')).length, 7);
});

test('k-means scheidt donker en licht en is deterministisch', () => {
  const r = rng(3); const dark = hexToLab('#1030a0'), light = hexToLab('#f0f0f0');
  const X = [];
  for (let i = 0; i < 8; i++) X.push(dark.map((v) => v + (r() - 0.5) * 6)), X.push(light.map((v) => v + (r() - 0.5) * 6));
  const c = kmeans2(X); assert.ok(c[0][0] < 100 && c[1][0] > 200);
  assert.deepEqual(kmeans2(X), c);
});
