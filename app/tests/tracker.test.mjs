import test from 'node:test';
import assert from 'node:assert/strict';
import { ByteTracker, linearAssignment } from '../js/engine/tracker.js';
import { rng } from '../js/engine/util.js';

test('Hongaars algoritme: optimale toewijzing + drempel', () => {
  const cost = [[0.1, 0.9, 0.9], [0.9, 0.2, 0.9], [0.9, 0.9, 0.3]];
  const r = linearAssignment(cost, 0.8);
  assert.deepEqual(r.matches.sort((a, b) => a[0] - b[0]), [[0, 0], [1, 1], [2, 2]]);
  const r2 = linearAssignment([[0.95, 0.2]], 0.5);                       // 1 rij, 2 kolommen: kolom 1 wint
  assert.deepEqual(r2.matches, [[0, 1]]); assert.deepEqual(r2.uB, [0]);
  const r3 = linearAssignment([[0.1], [0.2], [0.05]], 0.5);              // meer rijen dan kolommen
  assert.deepEqual(r3.matches, [[2, 0]]); assert.deepEqual(r3.uA.sort(), [0, 1]);
  assert.deepEqual(linearAssignment([], 0.5), { matches: [], uA: [], uB: [] });
});

const box = (x, y, w = 50, h = 150, conf = 0.9) => ({ x1: x, y1: y, x2: x + w, y2: y + h, conf });

test('ID blijft behouden bij beweging en korte occlusie', () => {
  const tr = new ByteTracker({ fps: 15, bufferSeconds: 1.5 });
  const ids = [];
  for (let f = 0; f < 60; f++) {
    const dets = [box(100 + 3 * f, 200)];
    if (!(f >= 20 && f < 26)) dets.push(box(500 - 2 * f, 220));     // tweede speler: 6 stappen onzichtbaar
    ids.push(tr.update(dets).map((o) => [Math.round(o.x1 / 100), o.id]));
  }
  const early = new Map(ids[10]), late = new Map(ids[59]);
  const idsEarly = [...early.values()], idsLate = [...late.values()];
  assert.equal(new Set(idsEarly).size, 2);
  assert.deepEqual(new Set(idsLate), new Set(idsEarly));              // zelfde twee ID's na de occlusie
});

test('kruisende spelers wisselen niet van ID', () => {
  const tr = new ByteTracker({ fps: 15 });
  let a, b;
  for (let f = 0; f < 50; f++) {
    const out = tr.update([box(100 + 8 * f, 200), box(500 - 8 * f, 205)]);
    if (f === 5) { a = out.find((o) => o.x1 < 300).id; b = out.find((o) => o.x1 > 300).id; }
    if (f === 49) { assert.equal(out.find((o) => o.x1 > 300).id, a); assert.equal(out.find((o) => o.x1 < 300).id, b); }   // 5 → rechts, 5 ← links: door elkaar heen gelopen
  }
});

test('zwakke detecties (occlusie) houden track vast; ruis start geen track', () => {
  const tr = new ByteTracker({ fps: 15, newThresh: 0.4 });
  const r = rng(5); let id0 = null, kept = 0;
  for (let f = 0; f < 40; f++) {
    const weak = f >= 15 && f < 22;
    const out = tr.update([box(300 + f, 200, 50, 150, weak ? 0.2 : 0.9), box(50 + 200 * r(), 50 + 300 * r(), 40, 100, 0.2)]);
    const main = out.find((o) => Math.abs(o.x1 - (300 + f)) < 20);
    if (f === 5) id0 = main.id;
    if (f > 22 && main && main.id === id0) kept++;
    assert.ok(out.every((o) => o.conf >= 0.15));
  }
  assert.ok(kept >= 15, `kept ${kept}`);
});

test('geen detecties levert geen fouten', () => {
  const tr = new ByteTracker({ fps: 10 });
  for (let f = 0; f < 5; f++) assert.deepEqual(tr.update([]), []);
});
