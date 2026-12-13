// Synthetische houdingen voor de tests van de bewegingsherkenning en de figuren: een speler van `h` pixels hoog die staat, springt en zijn armen beweegt.
import { KP } from '../../js/engine/actions.js';

/**
 * Eén houding als 17 × [x, y, zekerheid] (plat). foot = [x, y] van de voeten op de grond (beeldpixels, y naar beneden); h = lengte in pixels.
 * st: { jump (m), armL, armR } met arm = { sho: hoek van de bovenarm (graden, 0 = omlaag, 180 = recht omhoog), elb: hoek van de onderarm t.o.v. de bovenarm (0 = gestrekt) }.
 */
export function makePose(foot, h, st = {}) {
  const m = h / 1.78, [fx, fy0] = foot, fy = fy0 - (st.jump || 0) * m;
  const P = (dx, dy) => [fx + dx * m, fy - dy * m];                 // (zijwaarts, omhoog) in meters → pixels
  const pts = new Array(17);
  const set = (j, [x, y], s = 0.9) => { pts[j] = [x, y, s]; };
  set(KP.nose, P(0, 1.64)); set(KP.leye, P(-0.03, 1.67)); set(KP.reye, P(0.03, 1.67)); set(KP.lear, P(-0.08, 1.64)); set(KP.rear, P(0.08, 1.64));
  set(KP.lsho, P(-0.19, 1.45)); set(KP.rsho, P(0.19, 1.45)); set(KP.lhip, P(-0.1, 0.97)); set(KP.rhip, P(0.1, 0.97));
  const knee = (st.crouch || 0) * 0.12;
  set(KP.lkne, P(-0.11, 0.52 - knee * 0.3)); set(KP.rkne, P(0.11, 0.52 - knee * 0.3)); set(KP.lank, P(-0.11, 0.06)); set(KP.rank, P(0.11, 0.06));
  const arm = (a, side) => {                                        // hoek vanaf recht omlaag; positief = naar buiten en omhoog zwaaien
    const sx = side * 0.19, sy = 1.45, rad = (deg) => (deg * Math.PI) / 180;
    const th = rad(a.sho), ph = rad(a.sho + a.elb);
    const ex = sx + side * Math.sin(th) * 0.3, ey = sy - Math.cos(th) * 0.3;
    return [[ex, ey], [ex + side * Math.sin(ph) * 0.27, ey - Math.cos(ph) * 0.27]];
  };
  const L = arm(st.armL || { sho: 5, elb: 0 }, -1), R = arm(st.armR || { sho: 5, elb: 0 }, 1);
  set(KP.lelb, P(...L[0])); set(KP.lwri, P(...L[1])); set(KP.relb, P(...R[0])); set(KP.rwri, P(...R[1]));
  return pts;
}

export const flat = (pts) => pts.flatMap(([x, y, s]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, s]);

/**
 * Bouwt een resultaat + houdingen voor één speler. frames: [{t, foot:[x,y], h, st, court:[x,y]}]. Return {result, pose}.
 */
export function makeTrack(frames, { id = 1, team = 0 } = {}) {
  const result = { frames: [] }, pose = { version: 1, frames: {} };
  frames.forEach((f, i) => {
    const pts = makePose(f.foot, f.h, f.st);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const bbox = [Math.min(...xs) - 4, Math.min(f.foot[1] - f.h - 2, ...ys), Math.max(...xs) + 4, f.foot[1] - (f.st?.jump || 0) * (f.h / 1.78)];
    result.frames.push({ i, t: f.t, cam: [1, 0, 0, 0, 1, 0, 0, 0, 1], players: [{ id, team, di: 0, bbox, conf: 0.9, court: f.court || null, in_play: true, reliable: true }] });
    pose.frames[i] = { 0: flat(pts) };
  });
  return { result, pose };
}
