import test from 'node:test';
import assert from 'node:assert/strict';
import { detectActions, ACTION_LABEL } from '../js/engine/actions.js';
import { makeTrack } from './lib/skeleton.mjs';

const seq = (n, fn, court = [5, 4.5], dt = 0.1) => Array.from({ length: n }, (_, i) => ({ t: i * dt, foot: [300, 400], h: 110, court, ...fn(i, i * dt) }));
const down = { sho: 5, elb: 0 };
const run = (frames, opts) => { const { result, pose } = makeTrack(frames); return detectActions(result, pose, opts); };
const types = (r) => r.events.map((e) => e.type);

// aanloop-zwaai: arm naar achteren/omhoog gebogen, dan snel gestrekt omhoog en weer omlaag
const smashArm = (t, t0) => (t < t0 ? down : t < t0 + 0.2 ? { sho: 120, elb: 60 } : t < t0 + 0.4 ? { sho: 175, elb: 0 } : t < t0 + 0.6 ? { sho: 80, elb: -20 } : down);

test('een speler die stilstaat of loopt levert geen bewegingen op', () => {
  assert.deepEqual(types(run(seq(60, () => ({ st: { armL: down, armR: down } })))), []);
  const walking = run(seq(60, (i, t) => ({ foot: [300 + 8 * t, 400], st: { armL: { sho: 12 * Math.sin(t * 6), elb: 0 }, armR: { sho: -12 * Math.sin(t * 6), elb: 0 } } })));
  assert.deepEqual(types(walking), []);
});

test('smash: sprong met snelle zwaai van één arm, niet vlak bij het net', () => {
  const r = run(seq(60, (i, t) => ({ st: { jump: t > 2.9 && t < 3.5 ? 0.55 * Math.sin(((t - 2.9) / 0.6) * Math.PI) : 0, armR: smashArm(t, 2.9), armL: t > 2.9 && t < 3.5 ? { sho: 60, elb: 40 } : down } })), { minConf: 0.3 });
  const e = r.events.find((x) => x.type === 'smash');
  assert.ok(e, `verwachtte een smash: ${JSON.stringify(r.events)}`);
  assert.ok(e.t > 2.9 && e.t < 3.6, `tijdstip ${e.t}`);
  assert.ok(e.jump_m > 0.3, `sprong ${e.jump_m}`);
  assert.ok(e.conf >= 0.5 && e.conf <= 1);
  assert.ok(!types(r).includes('blok') && !types(r).includes('set'));
});

test('blok: beide armen recht omhoog bij het net, met een sprong', () => {
  const r = run(seq(40, (i, t) => ({ st: { jump: t > 1.5 && t < 2.1 ? 0.35 * Math.sin(((t - 1.5) / 0.6) * Math.PI) : 0, armL: t > 1.5 && t < 2.1 ? { sho: 178, elb: 0 } : down, armR: t > 1.5 && t < 2.1 ? { sho: 178, elb: 0 } : down } }), [8.2, 4.5]), { minConf: 0.3 });
  const e = r.events.find((x) => x.type === 'blok');
  assert.ok(e, `verwachtte een blok: ${JSON.stringify(r.events)}`);
  assert.ok(e.t > 1.5 && e.t < 2.2);
});

test('set: beide handen boven het voorhoofd met gebogen ellebogen, zonder sprong', () => {
  const up = { sho: 130, elb: 50 };
  const r = run(seq(40, (i, t) => ({ st: { armL: t > 1.5 && t < 2.0 ? up : down, armR: t > 1.5 && t < 2.0 ? up : down } }), [7, 4.5]), { minConf: 0.3 });
  const e = r.events.find((x) => x.type === 'set');
  assert.ok(e, `verwachtte een set: ${JSON.stringify(r.events)}`);
  assert.ok(e.t > 1.5 && e.t < 2.1);
});

test('service: één arm omhoog vlak bij de eigen achterlijn', () => {
  const r = run(seq(60, (i, t) => ({ st: { armR: smashArm(t, 2.9), jump: 0 } }), [0.6, 4.5]), { minConf: 0.3 });
  const e = r.events.find((x) => x.type === 'service');
  assert.ok(e, `verwachtte een service: ${JSON.stringify(r.events)}`);
  assert.ok(e.t > 2.9 && e.t < 3.6);
});

test('armen die lang omhoog blijven staan zijn geen handeling', () => {
  const r = run(seq(80, () => ({ st: { armL: { sho: 175, elb: 0 }, armR: { sho: 175, elb: 0 } } }), [8, 4.5]));
  assert.deepEqual(types(r), []);
});

test('zekerheid en tijden zijn netjes en elk label heeft een tekst', () => {
  const r = run(seq(60, (i, t) => ({ st: { jump: t > 2.9 && t < 3.5 ? 0.5 : 0, armR: smashArm(t, 2.9) } })), { minConf: 0.3 });
  for (const e of r.events) {
    assert.ok(ACTION_LABEL[e.type], e.type);
    assert.ok(e.conf >= 0 && e.conf <= 1 && e.t0 <= e.t && e.t <= e.t1);
    assert.equal(typeof e.id, 'number');
  }
});
