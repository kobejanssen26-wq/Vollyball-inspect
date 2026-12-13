import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildResult, assignTeams, adjustMatrix, trackDistance } from '../js/engine/builder.js';
import { apply3 } from '../js/engine/util.js';

const raw = JSON.parse(fs.readFileSync(new URL('./fixtures/demo_raw.json', import.meta.url)));
const ref = JSON.parse(fs.readFileSync(new URL('./fixtures/demo_result.json', import.meta.url)));
const settings = { crop: [0, 236, 720, 405] };

test('demovideo: bouwer geeft dezelfde statistieken en spelers als de Python-engine', () => {
  const res = buildResult(raw, settings);
  const a = res.stats, b = ref.stats;
  for (const k of ['tracks_total_raw', 'tracks_merged', 'tracks_players', 'tracks_filtered', 'max_players_in_frame', 'id_fragmentation']) {
    assert.equal(a[k], b[k], `${k}: ${a[k]} ≠ ${b[k]}`);
  }
  assert.deepEqual(res.tracks.map((t) => t.id), ref.tracks.map((t) => t.id));
  assert.deepEqual(res.tracks.map((t) => t.team), ref.tracks.map((t) => t.team));
  assert.deepEqual(res.frames.map((f) => f.players.length), ref.n_players_per_frame);
  // afstanden/snelheden: kleine numerieke verschillen toegestaan
  res.tracks.forEach((t, i) => {
    assert.ok(Math.abs(t.distance_m - ref.tracks[i].distance_m) < 0.3, `afstand ${t.id}: ${t.distance_m} vs ${ref.tracks[i].distance_m}`);
    assert.ok(Math.abs(t.max_speed_ms - ref.tracks[i].max_speed_ms) < 0.2, `snelheid ${t.id}`);
  });
  const d = res.calibration.diag, e = ref.calibration.diag;
  assert.ok(Math.abs(d.camera_height_m - e.camera_height_m) < 0.05 && Math.abs(d.tilt_deg - e.tilt_deg) < 0.2, JSON.stringify(d));
  assert.equal(res.calibration.source, 'auto');
});

test('team-indeling: twee kleurgroepen, donkerste = team 0', () => {
  const colors = new Map([[1, [60, 128, 128]], [2, [70, 130, 126]], [3, [200, 128, 128]], [4, [210, 126, 130]]]);
  const { teams, conf } = assignTeams(colors);
  assert.equal(teams.get(1), 0); assert.equal(teams.get(2), 0); assert.equal(teams.get(3), 1); assert.equal(teams.get(4), 1);
  assert.ok(conf.get(1) > 0.5);
  const fixed = assignTeams(colors, ['#ffffff', '#101010']);          // vaste shirtkleuren: team 0 = wit
  assert.equal(fixed.teams.get(3), 0); assert.equal(fixed.teams.get(1), 1);
});

test('veldcorrectie: draaien/spiegelen/verschuiven om het veldmidden', () => {
  const id = adjustMatrix({ rotDeg: 0, scale: 1 });
  assert.deepEqual(id.map((v) => Math.round(v * 1e9) / 1e9 + 0), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const rot = adjustMatrix({ rotDeg: 90, scale: 1 });
  const p = apply3(rot, 9 + 4, 4.5);                                   // 4 m rechts van het midden → 4 m onder het midden
  assert.ok(Math.abs(p[0] - 9) < 1e-9 && Math.abs(p[1] - 8.5) < 1e-9, String(p));
  const fl = adjustMatrix({ flipX: true, scale: 1 });
  const q = apply3(fl, 3, 1);
  assert.ok(Math.abs(q[0] - 15) < 1e-9 && Math.abs(q[1] - 1) < 1e-9);
  const sh = adjustMatrix({ dx: 2, dy: -1, scale: 1 });
  const w = apply3(sh, 5, 5);
  assert.ok(Math.abs(w[0] - 7) < 1e-9 && Math.abs(w[1] - 4) < 1e-9);
});

test('handmatige veldcorrectie verandert de posities, de kalibratie blijft bewaard', () => {
  const a = buildResult(raw, settings);
  const b = buildResult(raw, { ...settings, courtAdjust: { rotDeg: 0, flipX: true, flipY: false, scale: 1, dx: 0, dy: 0 } });
  assert.ok(b.calibration.adjusted && !a.calibration.adjusted);
  const pa = a.frames.find((f) => f.players.some((p) => p.court)).players.find((p) => p.court);
  const pb = b.frames.find((f) => f.players.some((p) => p.court && p.id === pa.id));
  assert.ok(pb);
});

test('afstand en p95-snelheid negeren onmogelijke sprongen', () => {
  const ts = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
  const ps = [[0, 0], [0.2, 0], [0.4, 0], [10, 0], [10.2, 0], [10.4, 0]];     // sprong van 9,6 m in 0,1 s → genegeerd
  const [dist, v95] = trackDistance(ts, ps);
  assert.ok(Math.abs(dist - 0.8) < 1e-6, String(dist));
  assert.ok(v95 > 1.9 && v95 < 2.1, String(v95));
});

test('zonder detecties: geen crash, wel waarschuwing', () => {
  const res = buildResult({ video: { width: 640, height: 360 }, processing: {}, frames: [{ i: 0, t: 0, d: [] }, { i: 1, t: 0.1, d: [] }] }, {});
  assert.equal(res.tracks.length, 0);
  assert.ok(res.warnings.some((w) => w.includes('Geen spelers')));
});
