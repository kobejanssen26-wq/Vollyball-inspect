import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { estimateAuto, AutoCalError } from '../js/engine/calib.js';
import { apply3 } from '../js/engine/util.js';

const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/calib_cases.json', import.meta.url)));

for (const c of cases) {
  test(`kalibratie komt overeen met Python: ${c.name}`, () => {
    const t0 = Date.now();
    const { H, diag } = estimateAuto(c.feet, c.heads, c.widths, c.W, c.H, c.fov, c.person_h, c.groups, 0, 0);
    // zelfde brandpunt/kanteling/hoogte als de referentie (de optimalisatie is deterministisch)
    assert.ok(Math.abs(diag.tilt_deg - c.diag.tilt_deg) < 0.15, `tilt ${diag.tilt_deg} vs ${c.diag.tilt_deg}`);
    assert.ok(Math.abs(diag.camera_height_m / c.diag.camera_height_m - 1) < 0.01, `hoogte ${diag.camera_height_m} vs ${c.diag.camera_height_m}`);
    assert.ok(Math.abs(diag.horizon_y_px - c.diag.horizon_y_px) < 3, `horizon ${diag.horizon_y_px} vs ${c.diag.horizon_y_px}`);
    assert.equal(diag.samples, c.diag.samples);
    // geprojecteerde posities: binnen 5 cm van Python
    let maxd = 0;
    for (let i = 0; i < c.feet.length; i += 7) {
      const a = apply3(H, c.feet[i][0], c.feet[i][1]);
      const b = apply3(c.H_out, c.feet[i][0], c.feet[i][1]);
      maxd = Math.max(maxd, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
    assert.ok(maxd < 0.05, `max afwijking ${maxd.toFixed(3)} m (${Date.now() - t0} ms)`);
  });
}

test('bootstrap geeft een onzekerheid en betrouwbaarheidslabel', () => {
  const c = cases[0];
  const { diag } = estimateAuto(c.feet, c.heads, c.widths, c.W, c.H, c.fov, c.person_h, c.groups, 0, 8);
  assert.ok(diag.tilt_std_deg !== null && diag.tilt_std_deg < 5, JSON.stringify(diag));
  assert.ok(['hoog', 'middel', 'laag'].includes(diag.confidence));
});

test('herstelt de geometrie van een synthetische scène (afstanden tussen spelers)', () => {
  const c = cases[0];
  const { H } = estimateAuto(c.feet, c.heads, c.widths, c.W, c.H, c.fov, c.person_h, c.groups, 0, 0);
  const est = c.feet.map((p) => apply3(H, p[0], p[1]));
  const per = c.per, errs = [];
  for (let i = 0; i < est.length; i += per) for (let j = i + per; j < est.length; j += per) {
    const de = Math.hypot(est[i][0] - est[j][0], est[i][1] - est[j][1]);
    const dt = Math.hypot(c.truth[i][0] - c.truth[j][0], c.truth[i][1] - c.truth[j][1]);
    errs.push(Math.abs(de - dt));
  }
  errs.sort((a, b) => a - b);
  assert.ok(errs[Math.floor(errs.length / 2)] < 0.6, `mediane fout ${errs[Math.floor(errs.length / 2)]}`);
});

test('weigert slechte data (alles op dezelfde diepte, te weinig punten)', () => {
  const feet = Array.from({ length: 100 }, (_, i) => [100 + i * 7, 600 + Math.sin(i) * 3]);
  const heads = feet.map((p) => [p[0], p[1] - 120]);
  assert.throws(() => estimateAuto(feet, heads, feet.map(() => 50), 1920, 1080, 70, 1.78), AutoCalError);
  assert.throws(() => estimateAuto(feet.slice(0, 10), heads.slice(0, 10), feet.slice(0, 10).map(() => 50), 1920, 1080, 70, 1.78), AutoCalError);
});

test('weinig diepte-informatie: wel een schatting, maar met lage zekerheid en een uitleg', () => {
  const c = cases[0];
  const ys = c.feet.map((p) => p[1]).sort((a, b) => a - b), med = ys[Math.floor(ys.length / 2)];
  const idx = c.feet.map((p, i) => i).filter((i) => Math.abs(c.feet[i][1] - med) < 0.028 * c.H);
  assert.ok(idx.length >= 40, `te weinig punten in de band (${idx.length})`);
  const pick = (a) => idx.map((i) => a[i]);
  const spread = Math.max(...pick(c.feet).map((p) => p[1])) - Math.min(...pick(c.feet).map((p) => p[1]));
  assert.ok(spread > 0.02 * c.H && spread < 0.06 * c.H, `spreiding ${spread}`);
  const { diag } = estimateAuto(pick(c.feet), pick(c.heads), pick(c.widths), c.W, c.H, c.fov, c.person_h, pick(c.groups), 0, 6);
  assert.equal(diag.confidence, 'laag');
  assert.ok(diag.warnings.some((w) => w.includes('bijna dezelfde diepte')));
});
