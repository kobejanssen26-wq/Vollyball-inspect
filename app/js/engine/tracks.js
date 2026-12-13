// Tracking in de nabewerking (offline): van losse detecties per beeld naar tracks. De detectiestap geeft per beeld alle personen
// (ook zwakke); hier worden ze met ByteTrack gekoppeld, met een lage drempel zodat ook kleine/wazige spelers een track krijgen.
// Of een track een speler is, wordt NIET hier beslist maar in roles.js (beweging, positie, kleur, houding).
import { ByteTracker } from './tracker.js';
import { apply3, median } from './util.js';

export const TRACK_DEFAULTS = { highThresh: 0.25, lowThresh: 0.1, newThresh: 0.25, matchThresh: 0.9, bufferSeconds: 2.0, appearanceWeight: 0.45 };

/**
 * raw.frames[k].d = [[x1, y1, x2, y2, conf, kp|null, torsoLab|null, legLab|null], …]  (volledige-beeldpixels)
 * Return { tracks: [{id, obs:[…]}], fps }. Een observatie: {fi, t, box, conf, kp, tor, leg, footR, headR} (…R = in het referentiebeeld).
 */
export function trackRaw(raw, opts = {}) {   // opts.cut = false: niet knippen bij kruisingen (zie breakAtInteractions)
  const frames = raw.frames, n = frames.length;
  const fps = n > 1 && frames[n - 1].t > frames[0].t ? (n - 1) / (frames[n - 1].t - frames[0].t) : (raw.processing?.analysis_fps || 8);
  const o = { ...TRACK_DEFAULTS, ...opts };
  const tracker = new ByteTracker({ highThresh: o.highThresh, lowThresh: o.lowThresh, newThresh: o.newThresh, matchThresh: o.matchThresh, bufferSeconds: o.bufferSeconds, appearanceWeight: o.appearanceWeight, fps });
  const byId = new Map();
  frames.forEach((fr, fi) => {
    const dets = fr.d.map((d) => ({ x1: d[0], y1: d[1], x2: d[2], y2: d[3], conf: d[4], feat: d[6] || d[7] ? [d[6] || null, d[7] || null] : null }));
    const out = tracker.update(dets);
    const cam = fr.cam || null;
    const toRef = (x, y) => (cam ? apply3(cam, x, y) : [x, y]);
    for (const tr of out) {
      if (tr.det < 0) continue;                                // alleen echte metingen (geen voorspellingen)
      const d = fr.d[tr.det];
      const box = [d[0], d[1], d[2], d[3]];
      const ob = { fi, di: tr.det, t: fr.t, box, conf: d[4], kp: d[5] || null, tor: d[6] || null, leg: d[7] || null,
        footR: toRef((box[0] + box[2]) / 2, box[3]), headR: toRef((box[0] + box[2]) / 2, box[1]) };
      if (!byId.has(tr.id)) byId.set(tr.id, []);
      byId.get(tr.id).push(ob);
    }
  });
  const tracks = splitTracks([...byId.entries()].map(([id, obs]) => ({ id, obs })), o);
  return { tracks: o.cut === false ? tracks : breakAtInteractions(tracks, o), fps };
}

/**
 * Een tracker koppelt soms een detectie van een andere persoon aan een bestaande track (een speler die voor een toeschouwer langs
 * loopt, twee spelers die elkaar kruisen). Zo'n track bevat dan stukken van twee personen. Hier knippen we de tracks door op plekken
 * waar het niet meer om dezelfde persoon kan gaan: de grootte springt (een kleine toeschouwer ↔ een grote speler) of de persoon zou
 * sneller dan een mens bewegen. De stukken kunnen later (herkoppeling, met kleur en positie) weer netjes worden samengevoegd.
 */
export function splitTracks(tracks, { sizeRatio = 1.5, speedH = 4.5, jumpSlack = 0.5 } = {}) {
  const out = [];
  let nextId = tracks.reduce((m, t) => Math.max(m, t.id), 0) + 1;
  for (const tr of tracks) {
    const obs = tr.obs;
    if (obs.length < 2) { out.push(tr); continue; }
    let seg = [obs[0]];
    const flush = () => { if (seg.length) out.push({ id: out.some((x) => x.id === tr.id) ? nextId++ : tr.id, obs: seg }); };
    for (let i = 1; i < obs.length; i++) {
      const a = seg[seg.length - 1], b = obs[i];
      const recent = seg.slice(-5).map((o) => o.box[3] - o.box[1]);
      const ha = median(recent), hb = b.box[3] - b.box[1];
      const dt = Math.max(b.t - a.t, 1e-3), hm = (ha + hb) / 2;
      const jump = Math.hypot(b.footR[0] - a.footR[0], b.footR[1] - a.footR[1]);
      const sizeJump = hb / ha > sizeRatio || ha / hb > sizeRatio;
      const fast = (jump - jumpSlack * hm) / dt > speedH * hm;
      if (sizeJump || fast) { flush(); seg = [b]; } else seg.push(b);
    }
    flush();
  }
  return out;
}

/**
 * Waar twee personen in beeld over elkaar heen lopen (kruisen, blok, samenscholen) kan de tracker van persoon wisselen. Voor elk
 * zo'n kruispunt vergelijken we twee verklaringen met een eenvoudig bewegingsmodel (rechtdoor met de snelheid van vlak ervoor):
 * 'iedereen loopt door' en 'de twee wisselden van persoon'. Past de tweede ongeveer even goed, dan knippen we beide tracks
 * halverwege het kruispunt door. De stukken worden daarna in de herkoppeling alleen samengevoegd als positie, snelheid en
 * kleur ondubbelzinnig bij elkaar horen; anders krijgt de speler liever een nieuw nummer dan dat twee spelers stiekem ruilen.
 */
export function breakAtInteractions(tracks, { overlap = 0.35, runGap = 2, minSegObs = 2, swapRatio = 1.6, slackH = 0.5, skipIds = null } = {}) {
  const byFrame = new Map();
  tracks.forEach((tr, ti) => tr.obs.forEach((o, oi) => {
    if (!byFrame.has(o.fi)) byFrame.set(o.fi, []);
    byFrame.get(o.fi).push([ti, oi, o.box, skipIds && skipIds.has(tr.id)]);   // vaste personen (publiek, scheids) knippen we niet
  }));
  const pairs = new Map();                                     // "ta:tb" → frame-indexen waarin ze elkaar overlappen
  for (const [fi, list] of byFrame) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      if (list[a][3] || list[b][3]) continue;                  // een vaste plek (publiek, bank): daar kan geen speler van persoon wisselen
      const A = list[a][2], B = list[b][2];
      const w = Math.min(A[2], B[2]) - Math.max(A[0], B[0]), h = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
      if (w <= 0 || h <= 0) continue;
      const small = Math.min((A[2] - A[0]) * (A[3] - A[1]), (B[2] - B[0]) * (B[3] - B[1]));
      if (small > 0 && (w * h) / small >= overlap) {
        const key = Math.min(list[a][0], list[b][0]) + ':' + Math.max(list[a][0], list[b][0]);
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(fi);
      }
    }
  }
  const slope = (obs) => {                                     // snelheid (px/s) van het voetpunt over de laatste stukjes
    const n = obs.length;
    if (n < 2) return [0, 0];
    const t0 = obs[0].t, tm = obs.reduce((s, o) => s + o.t, 0) / n;
    let stt = 0, sx = 0, sy = 0;
    const mx = obs.reduce((s, o) => s + o.footR[0], 0) / n, my = obs.reduce((s, o) => s + o.footR[1], 0) / n;
    for (const o of obs) { const dt = o.t - tm; stt += dt * dt; sx += dt * (o.footR[0] - mx); sy += dt * (o.footR[1] - my); }
    return stt > 1e-9 ? [sx / stt, sy / stt] : (t0, [0, 0]);
  };
  const cutsOf = tracks.map(() => []);
  for (const [key, frs0] of pairs) {
    const [ta, tb] = key.split(':').map(Number);
    const frs = [...new Set(frs0)].sort((x, y) => x - y);
    const runs = [];
    let s0 = frs[0], prev = frs[0];
    for (let k = 1; k < frs.length; k++) { if (frs[k] - prev > runGap) { runs.push([s0, prev]); s0 = frs[k]; } prev = frs[k]; }
    runs.push([s0, prev]);
    for (const [f0, f1] of runs) {
      const side = (tr) => {
        const pre = tr.obs.filter((o) => o.fi < f0).slice(-4), post = tr.obs.find((o) => o.fi > f1);
        return pre.length && post ? { last: pre[pre.length - 1], v: slope(pre), post, h: median(pre.map((o) => o.box[3] - o.box[1])) } : null;
      };
      const A = side(tracks[ta]), B = side(tracks[tb]);
      let cut = true;
      if (A && B) {
        const pred = (S, t) => [S.last.footR[0] + S.v[0] * (t - S.last.t), S.last.footR[1] + S.v[1] * (t - S.last.t)];
        const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
        const straight = d(A.post.footR, pred(A, A.post.t)) + d(B.post.footR, pred(B, B.post.t));
        const swapped = d(A.post.footR, pred(B, A.post.t)) + d(B.post.footR, pred(A, B.post.t));
        const hm = (A.h + B.h) / 2;
        cut = swapped <= swapRatio * straight + slackH * hm;    // de wissel verklaart de metingen even goed → onzeker
      } else if (!A && !B) cut = false;
      if (cut) { const mid = Math.floor((f0 + f1) / 2); cutsOf[ta].push(mid); cutsOf[tb].push(mid); }
    }
  }
  const out = [];
  let nextId = tracks.reduce((m, t) => Math.max(m, t.id), 0) + 1;
  tracks.forEach((tr, ti) => {
    const cuts = [...new Set(cutsOf[ti])].sort((x, y) => x - y);
    if (!cuts.length) { out.push(tr); return; }
    let seg = [], first = true;
    const flush = () => { if (seg.length) { out.push({ id: first ? tr.id : nextId++, obs: seg }); first = false; } };
    let ci = 0;
    for (const ob of tr.obs) {
      while (ci < cuts.length && ob.fi > cuts[ci]) { if (seg.length >= minSegObs) { flush(); seg = []; } ci++; }
      seg.push(ob);
    }
    flush();
  });
  return out;
}
