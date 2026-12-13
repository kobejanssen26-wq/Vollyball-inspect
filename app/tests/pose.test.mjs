import test from 'node:test';
import assert from 'node:assert/strict';
import { boxToRect, sampleCrop, decodeSimcc, runPosePass, POSE_W, POSE_H, N_KP } from '../js/engine/pose.js';

const MEAN = [123.675, 116.28, 103.53], STD = [58.395, 57.12, 57.375];

function gradientImage(W, H) {                                  // R = x, G = y, B = 100
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; data[o] = x % 256; data[o + 1] = y % 256; data[o + 2] = 100; data[o + 3] = 255; }
  return { data, width: W, height: H };
}

test('boxToRect: uitsnede 25% ruimer en in de verhouding 192:256', () => {
  const r = boxToRect([100, 200, 160, 380]);                     // 60 × 180
  assert.ok(Math.abs(r.w / r.h - POSE_W / POSE_H) < 1e-9);
  assert.ok(Math.abs(r.cx - 130) < 1e-9 && Math.abs(r.cy - 290) < 1e-9);
  assert.ok(Math.abs(r.h - 225) < 1e-9);                        // hoog vak: hoogte × 1.25
  const wide = boxToRect([0, 0, 200, 100]);                      // breed vak: breedte bepaalt
  assert.ok(Math.abs(wide.w - 250) < 1e-9 && Math.abs(wide.h - 250 * 256 / 192) < 1e-9);
});

test('sampleCrop: bilineaire bemonstering en normalisatie komen overeen met de formule', () => {
  const img = gradientImage(400, 300);
  const rect = { cx: 200, cy: 150, w: 96, h: 128 };              // schaal 0.5 (2 bronpixels per uitsnedepixel)
  const data = new Float32Array(3 * POSE_W * POSE_H);
  sampleCrop(img, rect, data, 0);
  const n = POSE_W * POSE_H;
  for (const [u, v] of [[0, 0], [10, 20], [96, 128], [191, 255]]) {
    const x = 200 - 48 + u * 0.5, y = 150 - 64 + v * 0.5;          // de bron is een lineaire helling: bilineair is dan exact
    const o = v * POSE_W + u;
    assert.ok(Math.abs(data[o] - (x - MEAN[0]) / STD[0]) < 1e-4, `R op ${u},${v}`);
    assert.ok(Math.abs(data[o + n] - (y - MEAN[1]) / STD[1]) < 1e-4, `G op ${u},${v}`);
    assert.ok(Math.abs(data[o + 2 * n] - (100 - MEAN[2]) / STD[2]) < 1e-4, `B op ${u},${v}`);
  }
});

test('sampleCrop: buiten het beeld is zwart en een verschoven/geschaalde uitsnede van de bron klopt', () => {
  const img = gradientImage(100, 100);
  const rect = { cx: 0, cy: 0, w: 96, h: 128 };                  // de helft ligt buiten het beeld (links en boven)
  const data = new Float32Array(3 * POSE_W * POSE_H);
  sampleCrop(img, rect, data, 0);
  assert.ok(Math.abs(data[0] - (0 - MEAN[0]) / STD[0]) < 1e-6, 'linksboven is zwart');
  const n = POSE_W * POSE_H, o = 200 * POSE_W + 150;                // rechtsonder ligt in het beeld
  assert.ok(data[o] > (0 - MEAN[0]) / STD[0] && Number.isFinite(data[o + n]));
  // beeld = bron vanaf (50, 40), twee keer verkleind: bronpunt (x, y) ligt op ((x-50)/2, (y-40)/2)
  const big = gradientImage(100, 100);                           // R = beeld-x
  const rect2 = { cx: 100, cy: 80, w: 48, h: 64 };               // schaal 0.25
  const d2 = new Float32Array(3 * POSE_W * POSE_H);
  sampleCrop(big, rect2, d2, 0, { ox: 50, oy: 40, sx: 0.5, sy: 0.5 });
  const u = 96, v = 128, x = 100 - 24 + u * 0.25, imgX = (x - 50) * 0.5;
  assert.ok(Math.abs(d2[v * POSE_W + u] - (imgX - MEAN[0]) / STD[0]) < 1e-4);
});

test('decodeSimcc: piek in de uitvoer → positie in bronpixels, zekerheid = de kleinste van de twee pieken', () => {
  const bx = POSE_W * 2, by = POSE_H * 2;
  const sx = new Float32Array(2 * N_KP * bx), sy = new Float32Array(2 * N_KP * by);
  // tweede uitsnede (index 1), punt 9: x-bin 192 (= 96 px), y-bin 256 (= 128 px) → het midden van de uitsnede (192 × 256)
  sx[(1 * N_KP + 9) * bx + 192] = 0.8; sy[(1 * N_KP + 9) * by + 256] = 0.6;
  const rect = { cx: 300, cy: 400, w: 96, h: 128 };
  const kp = decodeSimcc(sx, sy, 1, rect);
  assert.equal(kp.length, N_KP * 3);
  assert.ok(Math.abs(kp[27] - 300) < 0.11 && Math.abs(kp[28] - 400) < 0.11, `midden: ${kp[27]},${kp[28]}`);
  assert.equal(kp[29], 0.6);
  // linksboven (bin 0, 0) → hoek van de uitsnede
  sx[(1 * N_KP + 0) * bx + 0] = 0.5; sy[(1 * N_KP + 0) * by + 0] = 0.5;
  const k0 = decodeSimcc(sx, sy, 1, rect);
  assert.ok(Math.abs(k0[0] - 252) < 0.11 && Math.abs(k0[1] - 336) < 0.11);
});

test('runPosePass: alleen gemeten spelers, houding per beeld en detectie-index, voortgang en afbreken', async () => {
  const result = { frames: [
    { i: 0, t: 0, players: [{ id: 1, di: 3, bbox: [100, 100, 140, 200] }, { id: 2, di: 5, bbox: [300, 120, 345, 215], est: true }, { id: 3, di: 6, bbox: [10, 10, 20, 25] }] },
    { i: 1, t: 0.125, players: [] },
    { i: 2, t: 0.25, players: [{ id: 1, di: 2, bbox: [104, 100, 144, 200] }, { id: 4, di: 0, bbox: [500, 100, 548, 200] }] },
  ] };
  const calls = [];
  const source = { width: 640, height: 480, async frame(t, view) { calls.push({ t, view }); return { img: gradientImage(view.dw, view.dh), t }; } };
  const estimator = { lastMs: 1, async estimate(img, boxes, view) { return boxes.map(() => new Array(51).fill(0).map((_, j) => (j % 3 === 2 ? 0.5 : view.ox))); } };
  const prog = [];
  const { pose, stats } = await runPosePass({ source, estimator, result, onProgress: (p) => prog.push(p) });
  assert.deepEqual(Object.keys(pose.frames), ['0', '2']);
  assert.deepEqual(Object.keys(pose.frames['0']), ['3']);                      // geschatte speler en piepklein vak overgeslagen
  assert.deepEqual(Object.keys(pose.frames['2']).sort(), ['0', '2']);
  assert.equal(stats.poses, 3);
  assert.equal(calls.length, 2);
  const [x0, y0, w, h] = calls[1].view.crop;                                      // de uitsnede bevat beide spelers met hun ruimte
  assert.ok(x0 <= 104 - 5 && x0 + w >= 548 + 5 && y0 <= 100 && y0 + h >= 200, `uitsnede ${calls[1].view.crop}`);
  assert.equal(prog.length, 2);
  assert.equal(prog.at(-1).done, 2);
  const ac = new AbortController(); ac.abort();
  const r2 = await runPosePass({ source, estimator, result, signal: ac.signal });
  assert.equal(r2.stats.poses, 0);
  assert.equal(r2.stats.aborted, true);
});
