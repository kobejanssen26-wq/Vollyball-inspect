// Synthetische wedstrijd voor de tests van de analyse: twee teams van 6 op een veld van 18 × 9 m, een scheidsrechter bij het net,
// publiek, een handdoek op de grond, valse detecties en gemiste detecties. De camera is een gewone pinhole-camera.
// Wereld: X zijwaarts (m), Y omhoog, Z diepte (m, vanaf de camera). Het veld ligt met de lengte langs Z (camera achter een achterlijn)
// of langs X (camera aan de zijlijn), instelbaar.
export function rng(seed) {                       // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

export function makeCamera({ W = 1280, H = 720, fovDeg = 70, hCam = 4, tiltDeg = 22 } = {}) {
  const f = Math.max(W, H) / 2 / Math.tan((fovDeg * Math.PI) / 360), cx = W / 2, cy = H / 2, th = (tiltDeg * Math.PI) / 180;
  const sn = Math.sin(th), cs = Math.cos(th);
  const project = (X, Y, Z) => {                  // wereldpunt → pixel
    const dy = Y - hCam, xc = X, zc = -dy * sn + Z * cs, yc = -dy * cs - Z * sn;
    return [cx + (f * xc) / zc, cy + (f * yc) / zc, zc];
  };
  return { W, H, f, cx, cy, hCam, project };
}

/**
 * opts: { seed, seconds, fps, camera, along: 'Z'|'X', nearZ (afstand tot de dichtstbijzijnde achterlijn), colors:{A,B}, dropout, falsePos }
 * Return { raw, truth } met truth.players[frame] = [{id, team, box, foot:[X,Z]}], truth.people = statische personen.
 */
export function makeScene(opts = {}) {
  const o = { seed: 7, seconds: 20, fps: 8, along: 'Z', nearZ: 6, dropout: 0.12, falsePos: 0.5, colors: { A: [75, 140, 88], B: [225, 129, 131] }, ...opts };
  const cam = o.camera || makeCamera();
  const r = rng(o.seed);
  const L = 18, Wd = 9;
  // veldcoördinaten (u langs de lengte 0..18, v over de breedte 0..9) → wereld
  const toWorld = (u, v) => (o.along === 'Z' ? [v - Wd / 2 + (o.shiftX || 0), o.nearZ + u] : [u - L / 2 + (o.shiftX || 0), o.nearZ + 3 + v]);
  const players = [];
  for (let team = 0; team < 2; team++) for (let k = 0; k < 6; k++) {
    const row = k < 3 ? 0 : 1, col = k % 3;
    const u0 = team === 0 ? 9 - (row ? 6.5 : 3) : 9 + (row ? 6.5 : 3), v0 = 1.5 + col * 3;
    players.push({ id: team * 6 + k, team, u: u0, v: v0, u0, v0, vu: 0, vv: 0, h: 1.72 + 0.1 * r(), col: o.colors[team ? 'B' : 'A'].map((c, i) => c + gauss(r) * (i ? 3 : 7)), leg: [70 + 90 * r(), 128 + gauss(r) * 6, 128 + gauss(r) * 6] });
  }
  const frames = [], truthFrames = [];
  const n = Math.floor(o.seconds * o.fps), dt = 1 / o.fps;
  // vaste personen: scheidsrechter op het scheidsrechtersstoeltje, publiek, handdoek (breed, op de grond)
  const fixed = [];
  fixed.push({ kind: 'ref', X: toWorld(9, -0.8)[0], Z: toWorld(9, -0.8)[1], h: 1.85, col: [235, 128, 130] });
  for (let i = 0; i < 6; i++) { const p = toWorld(-2.5 + i * 4.2, 11.5 + 0.2 * r()); fixed.push({ kind: 'spec', X: p[0], Z: p[1], h: 1.3, col: [60 + 150 * r(), 120 + 20 * r(), 120 + 20 * r()] }); }
  const tw = toWorld(12, 7.5);
  fixed.push({ kind: 'towel', X: tw[0], Z: tw[1], h: 0.12, w: 0.7, col: [200, 150, 120] });
  for (let k = 0; k < n; k++) {
    const t = k * dt;
    for (const p of players) {
      // lopen naar een wisselend doel in de eigen helft (nooit over het net), soms een sprong naar het net
      if (!p.goal || r() < 0.06) {
        const half = p.team === 0 ? [0.8, 8.2] : [9.8, 17.2];
        p.goal = [half[0] + (half[1] - half[0]) * r(), 0.8 + 7.4 * r()];
      }
      const du = p.goal[0] - p.u, dv = p.goal[1] - p.v, d = Math.hypot(du, dv) || 1, sp = Math.min(2.2, d * 1.5);
      p.u += (du / d) * sp * dt; p.v += (dv / d) * sp * dt;
      p.u = p.team === 0 ? Math.min(Math.max(p.u, 0.3), 8.6) : Math.min(Math.max(p.u, 9.4), 17.7);
    }
    const d = [], truth = [];
    const add = (X, Y0, Z, h, w, col, id, kind, team, conf0, leg = [60, 128, 128]) => {
      const foot = cam.project(X, 0, Z), head = cam.project(X, h, Z);
      if (foot[2] <= 0.5) return;
      const hh = foot[1] - head[1], ww = (cam.f * w) / foot[2];
      const jit = () => gauss(r) * 1.2;
      const box = [foot[0] - ww / 2 + jit(), head[1] + jit(), foot[0] + ww / 2 + jit(), foot[1] + jit()];
      if (box[0] < 0 || box[2] > cam.W || box[1] < 0 || box[3] > cam.H) return;
      truth.push({ id, kind, team, box: box.slice(), foot: [X, Z] });
      const far = Math.min(1, Math.max(0, (foot[2] - 8) / 25));
      if (r() < o.dropout + 0.25 * far) return;
      const conf = Math.min(0.95, Math.max(0.12, conf0 - 0.35 * far + gauss(r) * 0.08));
      const tor = col.map((c) => c + gauss(r) * 4);
      d.push([...box.map((v) => Math.round(v * 10) / 10), Math.round(conf * 1000) / 1000, null, tor.map((v) => Math.round(v * 10) / 10), leg.map((c) => Math.round((c + gauss(r) * 3) * 10) / 10)]);
    };
    for (const p of players) { const [X, Z] = toWorld(p.u, p.v); add(X, 0, Z, p.h, 0.5, p.col, p.id, 'speler', p.team, 0.8, p.leg); }
    for (const f of fixed) add(f.X + gauss(r) * 0.02, 0, f.Z, f.h, f.w || 0.5, f.col, f.kind, f.kind, -1, f.kind === 'towel' ? 0.35 : 0.75);
    // valse detecties: willekeurige kleine vakjes
    while (r() < o.falsePos) {
      const x = 100 + r() * (cam.W - 200), y = 100 + r() * (cam.H - 300), h = 40 + r() * 60;
      d.push([x, y, x + h * 0.4, y + h, Math.round((0.1 + 0.1 * r()) * 1000) / 1000, null, [100, 128, 128], [100, 128, 128]]);
    }
    frames.push({ i: k, t: +t.toFixed(4), d });
    truthFrames.push(truth);
  }
  const raw = { version: 2, video: { width: cam.W, height: cam.H, fps: 30, frame_count: null, duration_s: o.seconds }, stride: null, crop: null, roi: [0, 0, cam.W, cam.H], frames,
    processing: { elapsed_s: 1, frames_processed: n, fps: 8, raw_detections: frames.reduce((a, f) => a + f.d.length, 0), device: 'test', model: 'synthetisch', analysis_fps: o.fps, start_s: 0, camera_tracking_failures: 0 } };
  return { raw, truth: truthFrames, camera: cam, fixed };
}

const iouBox = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
};

/** Koppelt de uitvoer van analyze() aan de waarheid: per uitgevoerd nummer de waarheids-id's waar het de meeste overlap mee had. */
export function matchOutput(res, truth) {
  const votes = new Map();                                 // uitvoer-id → Map(waarheid-id → aantal)
  const spurious = new Map();                              // uitvoer-id → aantal beelden dat het op een niet-speler lag
  res.frames.forEach((fr, k) => {
    for (const p of fr.players) {
      if (p.est) continue;                                     // opgevulde gaten zijn schattingen, geen metingen
      let best = null, bi = 0.3;
      for (const t of truth[k]) { const q = iouBox(p.bbox, t.box); if (q > bi) { bi = q; best = t; } }
      if (!votes.has(p.id)) votes.set(p.id, new Map());
      const key = best ? (best.kind === 'speler' ? best.id : best.kind) : 'onbekend';
      votes.get(p.id).set(key, (votes.get(p.id).get(key) || 0) + 1);
    }
  });
  return votes;
}
