// Scenario-bouwer voor lastige beelden (tests van de teamindeling): spelers rond een eigen thuispunt (geen vaste opstelling zoals in
// scene.mjs), instelbare shirtkleuren (ook zwart-op-zwart), wachtende (bijna stilstaande) spelers, camera laag en dichtbij zoals een
// telefoon aan de zijlijn. Zelfde rauwe formaat als de echte engine.
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gauss = (r) => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

export function makeCamera({ W = 720, H = 1280, fovDeg = 70, hCam = 1.6, tiltDeg = 4 } = {}) {
  const f = Math.max(W, H) / 2 / Math.tan((fovDeg * Math.PI) / 360), cx = W / 2, cy = H / 2, th = (tiltDeg * Math.PI) / 180;
  const sn = Math.sin(th), cs = Math.cos(th);
  const project = (X, Y, Z) => { const dy = Y - hCam, zc = -dy * sn + Z * cs, yc = -dy * cs - Z * sn; return [cx + (f * X) / zc, cy + (f * yc) / zc, zc]; };
  return { W, H, f, cx, cy, hCam, project };
}

/**
 * players: [{team, col:[L,a,b], home:[X,Z], roam:[rx,rz], still?:bool, h?, from?, to?}] in wereldcoördinaten (X zijwaarts, Z diepte, m);
 * from/to: de speler is alleen in beeld tussen die twee tijdstippen (s), bijvoorbeeld om twee mensen aan elkaar te laten plakken.
 * Spelers lopen rond hun thuispunt (stil: bijna niet). Return {raw, truth}; truth[k] = [{id, team, box}].
 */
export function makeBlob({ players, seconds = 24, fps = 8, seed = 3, dropout = 0.15, camera = makeCamera(), speed = 1.4 } = {}) {
  const r = rng(seed);
  const cam = camera;
  const st = players.map((p, id) => ({ ...p, id, X: p.home[0], Z: p.home[1], goal: null, h: p.h || 1.68 + 0.14 * r(), colv: p.col.map((c, i) => c + gauss(r) * (i ? 2.5 : 5)) }));
  const frames = [], truth = [];
  const n = Math.floor(seconds * fps), dt = 1 / fps;
  for (let k = 0; k < n; k++) {
    const d = [], tr = [];
    for (const p of st) {
      if ((p.from !== undefined && k * dt < p.from) || (p.to !== undefined && k * dt > p.to)) continue;      // alleen in beeld tussen from en to (seconden)
      if (!p.still) {
        if (!p.goal || r() < 0.07) p.goal = [p.home[0] + (r() - 0.5) * 2 * p.roam[0], p.home[1] + (r() - 0.5) * 2 * p.roam[1]];
        const du = p.goal[0] - p.X, dv = p.goal[1] - p.Z, dd = Math.hypot(du, dv) || 1, sp = Math.min(speed, dd * 1.5);
        p.X += (du / dd) * sp * dt; p.Z += (dv / dd) * sp * dt;
      } else { p.X += gauss(r) * 0.004; p.Z += gauss(r) * 0.004; }
      const foot = cam.project(p.X, 0, p.Z), head = cam.project(p.X, p.h, p.Z);
      if (foot[2] <= 0.5) continue;
      const hh = foot[1] - head[1], ww = (cam.f * 0.5) / foot[2];
      const jit = () => gauss(r) * 1.2;
      const box = [foot[0] - ww / 2 + jit(), head[1] + jit(), foot[0] + ww / 2 + jit(), foot[1] + jit()];
      if (box[0] < 0 || box[2] > cam.W || box[1] < 0 || box[3] > cam.H) continue;
      tr.push({ id: p.id, team: p.team, box: box.slice(), foot: [p.X, p.Z] });
      const far = Math.min(1, Math.max(0, (foot[2] - 8) / 25));
      if (r() < dropout + 0.25 * far) continue;
      const conf = Math.min(0.95, Math.max(0.12, 0.8 - 0.35 * far + gauss(r) * 0.08));
      const tor = p.colv.map((c) => c + gauss(r) * 4);
      const leg = [60 + 20 * r(), 128 + gauss(r) * 5, 128 + gauss(r) * 5];
      d.push([...box.map((v) => Math.round(v * 10) / 10), Math.round(conf * 1000) / 1000, null, tor.map((v) => Math.round(v * 10) / 10), leg.map((v) => Math.round(v * 10) / 10)]);
    }
    frames.push({ i: k, t: +(k * dt).toFixed(4), d });
    truth.push(tr);
  }
  const raw = { version: 2, video: { width: cam.W, height: cam.H, fps: 30, frame_count: null, duration_s: seconds }, stride: null, crop: null, roi: [0, 0, cam.W, cam.H], frames,
    processing: { elapsed_s: 1, frames_processed: n, fps: 8, raw_detections: frames.reduce((a, f) => a + f.d.length, 0), device: 'test', model: 'synthetisch', analysis_fps: fps, start_s: 0, camera_tracking_failures: 0 } };
  return { raw, truth, camera: cam };
}
