// Wie is een speler? Per track worden kenmerken berekend (grootte, beweging, kleur, houding) waarmee later (met het veld erbij)
// onderscheid gemaakt wordt tussen spelers en scheidsrechter, publiek, bank, voorwerpen (handdoek, tas) en foute detecties.
import { median, percentile } from './util.js';
import { smoothPositions } from './stitching.js';

const medOf = (a) => (a.length ? median(a) : NaN);

/** Kenmerken van één track (obs: zie tracks.js). W,H: beeldgrootte. */
export function trackFeatures(tr, W, H) {
  const obs = tr.obs, n = obs.length;
  const ts = obs.map((o) => o.t);
  const hs = obs.map((o) => o.box[3] - o.box[1]), ws = obs.map((o) => o.box[2] - o.box[0]);
  const h = medOf(hs), w = medOf(ws);
  const feet = obs.map((o) => o.footR);
  const sm = n >= 3 ? smoothPositions(ts, feet, 0.4) : feet;
  let path = 0, moving = 0, steps = 0;
  const sp = [];
  for (let i = 1; i < n; i++) {
    const dt = Math.max(ts[i] - ts[i - 1], 1e-3);
    const d = Math.hypot(sm[i][0] - sm[i - 1][0], sm[i][1] - sm[i - 1][1]);
    if (dt <= 0.6) { path += d; steps++; const v = d / dt / h; sp.push(v); if (v > 0.35) moving++; }
  }
  const xs = sm.map((p) => p[0]), ys = sm.map((p) => p[1]);
  const mx = medOf(xs), my = medOf(ys);
  const ext = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const stay = sm.filter((p) => Math.hypot(p[0] - mx, p[1] - my) < 0.5 * h).length / n;
  const dur = ts[n - 1] - ts[0];
  const col = (key) => {
    const l = obs.map((o) => o[key]).filter(Boolean);
    return l.length ? [0, 1, 2].map((k) => medOf(l.map((c) => c[k]))) : null;
  };
  return {
    id: tr.id, n, t0: ts[0], t1: ts[n - 1], dur,
    h, w, hRel: h / H, aspect: w / h, conf: medOf(obs.map((o) => o.conf)), confMin: Math.min(...obs.map((o) => o.conf)),
    cx: mx, cy: my, cyRel: my / H, cxRel: mx / W,
    pathN: path / h, extN: ext / h, stay, speedMed: sp.length ? medOf(sp) : 0, speedP90: sp.length ? percentile(sp, 90) : 0, moveFrac: steps ? moving / steps : 0,
    tor: col('tor'), leg: col('leg'),
  };
}
