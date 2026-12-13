import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAvatars, figureAt, tidyFigure, restFigure, BODY_M } from '../js/engine/avatar.js';
import { KP } from '../js/engine/actions.js';
import { makeTrack } from './lib/skeleton.mjs';

const seq = (n, fn, dt = 0.1) => Array.from({ length: n }, (_, i) => ({ t: i * dt, foot: [200, 300], h: 100, court: [5, 4.5], ...fn(i, i * dt) }));

test('figuren: staand figuur heeft de goede verhoudingen in meters', () => {
  const { result, pose } = makeTrack(seq(30, () => ({})));
  const av = buildAvatars(result, pose).get(1);
  assert.ok(av && av.n === 30);
  const f = figureAt(av, 1.5);
  assert.ok(Math.abs(f.up[KP.nose] - 1.64) < 0.08, `hoofd ${f.up[KP.nose]}`);
  assert.ok(Math.abs(f.up[KP.lank] - 0.06) < 0.06, `enkel ${f.up[KP.lank]}`);
  assert.ok(Math.abs(f.lat[KP.lsho] + 0.19) < 0.02 && Math.abs(f.lat[KP.rsho] - 0.19) < 0.02, 'schouders links en rechts');
  assert.ok(f.up[KP.lwri] < 1.1 && f.up[KP.lwri] > 0.7, `pols omlaag ${f.up[KP.lwri]}`);
  assert.ok(f.jump < 0.03, `geen sprong ${f.jump}`);
  assert.ok(BODY_M > 1.6 && BODY_M < 2);
});

test('figuren: opgestoken arm komt boven het hoofd en een sprong tilt het hele figuur', () => {
  const { result, pose } = makeTrack(seq(40, (i, t) => ({ st: { jump: t > 1.5 && t < 2.1 ? 0.5 : 0, armR: t > 1.5 && t < 2.1 ? { sho: 175, elb: 0 } : { sho: 5, elb: 0 } } })));
  const av = buildAvatars(result, pose).get(1);
  const air = figureAt(av, 1.8), ground = figureAt(av, 0.8);
  assert.ok(air.up[KP.rwri] > 2.3, `pols in de lucht ${air.up[KP.rwri]}`);
  assert.ok(air.up[KP.rwri] > air.up[KP.nose] + 0.3, 'pols boven het hoofd');
  assert.ok(Math.abs(air.jump - 0.5) < 0.08, `sprong ${air.jump}`);
  assert.ok(Math.abs(air.up[KP.nose] - ground.up[KP.nose] - 0.5) < 0.08, 'hoofd gaat net zoveel omhoog als de sprong');
  assert.ok(ground.up[KP.rwri] < 1.1);
});

test('figuren: tussenliggende tijden worden geïnterpoleerd, ver van een meting is er niets', () => {
  const { result, pose } = makeTrack(seq(10, () => ({})), {});
  const av = buildAvatars(result, pose).get(1);
  assert.ok(figureAt(av, 0.45));
  assert.equal(figureAt(av, 5), null);
  assert.equal(figureAt(av, -1), null);
  const a = figureAt(av, 0.3), b = figureAt(av, 0.35);
  assert.ok(Math.abs(a.up[KP.nose] - b.up[KP.nose]) < 0.05);
});

test('figuren: onzekere of te lange ledematen worden hersteld, kernpunten vallen terug op de standaardstand', () => {
  const f = restFigure();
  f.conf.fill(0.9);
  f.lat[KP.lwri] = -3; f.up[KP.lwri] = 4;                    // een pols die 3 m verderop staat
  f.conf[KP.rwri] = 0.05;                                     // en een onzekere pols
  f.conf[KP.nose] = 0.05; f.lat[KP.nose] = 9; f.up[KP.nose] = -5;
  tidyFigure(f);
  assert.ok(Math.hypot(f.lat[KP.lwri] - f.lat[KP.lelb], f.up[KP.lwri] - f.up[KP.lelb]) <= 0.32 * 1.15 + 1e-6, 'onderarm teruggebracht');
  assert.ok(Math.hypot(f.lat[KP.rwri] - f.lat[KP.relb], f.up[KP.rwri] - f.up[KP.relb]) < 0.4, 'onzekere pols hangt onder de elleboog');
  assert.ok(Math.abs(f.up[KP.nose] - 1.64) < 1e-6, 'neus in standaardstand');
});
