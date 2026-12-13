// ByteTrack (Zhang et al. 2022) — JavaScript-versie, gebaseerd op de Ultralytics-implementatie.
// Elke aanroep van update() is één "stap" (gesamplede frame). Bewegingsruis wordt geschaald met de stapgrootte (fps_eff),
// want de standaardwaarden gelden voor 30 beelden per seconde.

const TRACKED = 1, LOST = 2, REMOVED = 3, NEW = 0;

// ---------- minimale lineaire algebra (8×8 / 4×4) ----------
const zeros = (r, c) => Array.from({ length: r }, () => new Array(c).fill(0));
const eye = (n) => { const m = zeros(n, n); for (let i = 0; i < n; i++) m[i][i] = 1; return m; };
const mm = (A, B) => { const n = A.length, k = B.length, m = B[0].length, C = zeros(n, m); for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[i][t] * B[t][j]; C[i][j] = s; } return C; };
const tr = (A) => A[0].map((_, j) => A.map((r) => r[j]));
const add = (A, B) => A.map((r, i) => r.map((v, j) => v + B[i][j]));
const diag = (v) => v.map((x, i) => { const r = new Array(v.length).fill(0); r[i] = x; return r; });
function inv(M) { // Gauss-Jordan
  const n = M.length, A = M.map((r, i) => [...r, ...eye(n)[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c] || 1e-12; for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j]; }
  }
  return A.map((r) => r.slice(n));
}

class KalmanFilter {
  constructor(noiseScale = 1) {
    this.wp = (1 / 20) * noiseScale; this.wv = (1 / 160) * noiseScale;
    this.F = eye(8); for (let i = 0; i < 4; i++) this.F[i][4 + i] = 1;
    this.Ht = tr(eye(8).slice(0, 4));
  }
  initiate(m) {
    const h = m[3], std = [2 * this.wp * h, 2 * this.wp * h, 1e-2, 2 * this.wp * h, 10 * this.wv * h, 10 * this.wv * h, 1e-5, 10 * this.wv * h];
    return { mean: [...m, 0, 0, 0, 0], cov: diag(std.map((s) => s * s)) };
  }
  predict(mean, cov) {
    const h = mean[3], sp = [this.wp * h, this.wp * h, 1e-2, this.wp * h], sv = [this.wv * h, this.wv * h, 1e-5, this.wv * h];
    const Q = diag([...sp, ...sv].map((s) => s * s));
    const m = this.F.map((r) => r.reduce((a, v, j) => a + v * mean[j], 0));
    return { mean: m, cov: add(mm(mm(this.F, cov), tr(this.F)), Q) };
  }
  project(mean, cov) {
    const h = mean[3], std = [this.wp * h, this.wp * h, 1e-1, this.wp * h];
    const R = diag(std.map((s) => s * s));
    return { mean: mean.slice(0, 4), cov: add(cov.slice(0, 4).map((r) => r.slice(0, 4)), R) };
  }
  update(mean, cov, z) {
    const p = this.project(mean, cov);
    const PHt = cov.map((r) => r.slice(0, 4));                 // P·Hᵀ (8×4)
    const K = mm(PHt, inv(p.cov));                              // 8×4
    const innov = z.map((v, i) => v - p.mean[i]);
    const newMean = mean.map((v, i) => v + K[i].reduce((a, k, j) => a + k * innov[j], 0));
    const KSKt = mm(mm(K, p.cov), tr(K));
    const newCov = cov.map((r, i) => r.map((v, j) => v - KSKt[i][j]));
    return { mean: newMean, cov: newCov };
  }
}

// ---------- Hongaars algoritme (kleinste kosten) ----------
function hungarian(cost) { // n×m kostenmatrix, n ≤ m → toewijzing rij → kolom
  const n = cost.length, m = cost[0].length, INF = 1e18;
  const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0), p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0; const minv = new Array(m + 1).fill(INF), used = new Array(m + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) if (!used[j]) {
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const rowToCol = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) rowToCol[p[j] - 1] = j - 1;
  return rowToCol;
}

/** Wijst toe met kostendrempel: paren met kosten > thresh worden nooit gekoppeld. */
export function linearAssignment(cost, thresh, nRows = cost.length, nCols = cost.length ? cost[0].length : 0) {
  const n = nRows, m = nCols;
  if (!n || !m) return { matches: [], uA: [...Array(n).keys()], uB: [...Array(m).keys()] };
  const BIG = 1e6;
  const C = cost.map((r) => r.map((c) => (c <= thresh ? c : BIG)));
  let rowToCol;
  if (n <= m) rowToCol = hungarian(C);
  else { // meer rijen dan kolommen: transponeer, los op, en draai het resultaat terug
    const colToRow = hungarian(tr(C)); rowToCol = new Array(n).fill(-1);
    colToRow.forEach((r, c) => { if (r >= 0) rowToCol[r] = c; });
  }
  const matches = [], uA = [], usedB = new Set();
  rowToCol.forEach((j, i) => { if (j >= 0 && cost[i][j] <= thresh) { matches.push([i, j]); usedB.add(j); } else uA.push(i); });
  const uB = [...Array(m).keys()].filter((j) => !usedB.has(j));
  return { matches, uA, uB };
}

const iou = (a, b) => { // [x1,y1,x2,y2]
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h; return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
};
const iouDistance = (A, B) => A.map((a) => B.map((b) => 1 - iou(a.tlbr(), b.tlbr())));
const fuseScore = (cost, dets) => cost.map((r) => r.map((c, j) => 1 - (1 - c) * dets[j].score));
/** Straf voor een ander uiterlijk (alleen als beide kleuren kennen). appW = gewicht. */
const withAppearance = (cost, tracks, dets, appW) => (appW > 0 ? cost.map((r, i) => r.map((c, j) => { const d = appearanceDist(tracks[i].feat, dets[j].feat); return d === null ? c : c + appW * d; })) : cost);

/** Verschil in uiterlijk (0 = gelijk, 1 = heel anders) uit romp- en broekkleur; null als er geen kleur is. */
function appearanceDist(a, b) {
  if (!a || !b) return null;
  let s = 0, n = 0;
  if (a[0] && b[0]) { s += Math.hypot(0.4 * (a[0][0] - b[0][0]), a[0][1] - b[0][1], a[0][2] - b[0][2]); n++; }
  if (a[1] && b[1]) { s += 0.8 * Math.hypot(0.25 * (a[1][0] - b[1][0]), a[1][1] - b[1][1], a[1][2] - b[1][2]); n++; }
  return n ? Math.min(1, s / n / 45) : null;
}
const blendFeat = (old, nw, k = 0.25) => {
  if (!nw) return old;
  if (!old) return nw;
  return [0, 1].map((i) => (old[i] && nw[i] ? old[i].map((v, c) => v + k * (nw[i][c] - v)) : old[i] || nw[i]));
};

class STrack {
  constructor(tlbr, score, detIdx = -1, feat = null) {
    this.detIdx = detIdx; this.feat = feat;
    const w = tlbr[2] - tlbr[0], h = tlbr[3] - tlbr[1];
    this.measure = [tlbr[0] + w / 2, tlbr[1] + h / 2, w / Math.max(h, 1e-6), h];
    this.score = score; this.mean = null; this.cov = null; this.state = NEW; this.isActivated = false; this.trackId = 0; this.frameId = 0; this.startFrame = 0; this.len = 0;
  }
  tlbr() {
    const m = this.mean || [...this.measure, 0, 0, 0, 0], h = m[3], w = m[2] * h;
    return [m[0] - w / 2, m[1] - h / 2, m[0] + w / 2, m[1] + h / 2];
  }
  activate(kf, frameId, nextId) {
    this.trackId = nextId(); const s = kf.initiate(this.measure); this.mean = s.mean; this.cov = s.cov;
    this.len = 0; this.state = TRACKED; this.isActivated = frameId === 1; this.frameId = frameId; this.startFrame = frameId;
  }
  reActivate(kf, nt, frameId) {
    const s = kf.update(this.mean, this.cov, nt.measure); this.mean = s.mean; this.cov = s.cov;
    this.len = 0; this.state = TRACKED; this.isActivated = true; this.frameId = frameId; this.score = nt.score; this.detIdx = nt.detIdx; this.feat = blendFeat(this.feat, nt.feat);
  }
  update(kf, nt, frameId) {
    this.frameId = frameId; this.len++;
    const s = kf.update(this.mean, this.cov, nt.measure); this.mean = s.mean; this.cov = s.cov;
    this.state = TRACKED; this.isActivated = true; this.score = nt.score; this.detIdx = nt.detIdx; this.feat = blendFeat(this.feat, nt.feat);
  }
  predict(kf) { if (this.state !== TRACKED) this.mean[7] = 0; const s = kf.predict(this.mean, this.cov); this.mean = s.mean; this.cov = s.cov; }
}

export class ByteTracker {
  /**
   * @param {object} o  highThresh, lowThresh, newThresh, matchThresh, bufferSeconds, fps (effectieve analyse-fps)
   */
  constructor(o = {}) {
    const fps = o.fps || 30;
    this.appW = o.appearanceWeight ?? 0; this.high = o.highThresh ?? 0.3; this.low = o.lowThresh ?? 0.15; this.newT = o.newThresh ?? 0.4; this.matchT = o.matchThresh ?? 0.8;
    this.maxLost = Math.max(1, Math.round((o.bufferSeconds ?? 1.5) * fps));
    this.kf = new KalmanFilter(Math.min(8, Math.max(1, 30 / fps)));
    this.tracked = []; this.lost = []; this.removed = []; this.frameId = 0; this._id = 0;
    this.nextId = () => ++this._id;
  }

  /** dets: [{x1,y1,x2,y2,conf}] → [{id, x1,y1,x2,y2, conf, det}] voor tracks die in deze stap een detectie kregen (det = index in dets). */
  update(dets) {
    this.frameId++;
    const f = this.frameId, kf = this.kf;
    const all = dets.map((d, i) => new STrack([d.x1, d.y1, d.x2, d.y2], d.conf, i, d.feat || null));
    const hi = all.filter((t) => t.score >= this.high), lo = all.filter((t) => t.score > this.low && t.score < this.high);
    const activated = [], refind = [], lost = [], removed = [];

    const unconfirmed = this.tracked.filter((t) => !t.isActivated);
    const trackedActive = this.tracked.filter((t) => t.isActivated);
    const pool = joint(trackedActive, this.lost);
    pool.forEach((t) => t.predict(kf));

    // 1) hoge detecties ↔ pool
    let cost = withAppearance(fuseScore(iouDistance(pool, hi), hi), pool, hi, this.appW);
    let r = linearAssignment(cost, this.matchT, pool.length, hi.length);
    for (const [it, id] of r.matches) { const t = pool[it]; if (t.state === TRACKED) { t.update(kf, hi[id], f); activated.push(t); } else { t.reActivate(kf, hi[id], f); refind.push(t); } }
    let uTrack = r.uA, uDet = r.uB;

    // 2) lage detecties ↔ nog niet gekoppelde (nog gevolgde) tracks
    const rTracked = uTrack.map((i) => pool[i]).filter((t) => t.state === TRACKED);
    cost = iouDistance(rTracked, lo);
    r = linearAssignment(cost, 0.5, rTracked.length, lo.length);
    for (const [it, id] of r.matches) { const t = rTracked[it]; if (t.state === TRACKED) { t.update(kf, lo[id], f); activated.push(t); } else { t.reActivate(kf, lo[id], f); refind.push(t); } }
    for (const it of r.uA) { const t = rTracked[it]; if (t.state !== LOST) { t.state = LOST; lost.push(t); } }

    // 3) onbevestigde tracks ↔ overgebleven hoge detecties
    const detLeft = uDet.map((i) => hi[i]);
    cost = withAppearance(fuseScore(iouDistance(unconfirmed, detLeft), detLeft), unconfirmed, detLeft, this.appW);
    r = linearAssignment(cost, 0.7, unconfirmed.length, detLeft.length);
    for (const [it, id] of r.matches) { unconfirmed[it].update(kf, detLeft[id], f); activated.push(unconfirmed[it]); }
    for (const it of r.uA) { unconfirmed[it].state = REMOVED; removed.push(unconfirmed[it]); }

    // 4) nieuwe tracks
    for (const j of r.uB) { const t = detLeft[j]; if (t.score < this.newT) continue; t.activate(kf, f, this.nextId); activated.push(t); }

    // 5) te lang verloren → verwijderen
    for (const t of this.lost) if (f - t.frameId > this.maxLost) { t.state = REMOVED; removed.push(t); }

    this.tracked = joint(joint(this.tracked.filter((t) => t.state === TRACKED), activated), refind);
    this.lost = sub(this.lost, this.tracked); this.lost.push(...lost); this.lost = sub(this.lost, this.removed);
    [this.tracked, this.lost] = removeDuplicates(this.tracked, this.lost);
    this.removed.push(...removed); if (this.removed.length > 1000) this.removed = this.removed.slice(-999);

    return this.tracked.filter((t) => t.isActivated).map((t) => { const b = t.tlbr(); return { id: t.trackId, x1: b[0], y1: b[1], x2: b[2], y2: b[3], conf: t.score, det: t.detIdx }; });
  }
}

function joint(a, b) { const seen = new Set(a.map((t) => t.trackId)), out = [...a]; for (const t of b) if (!seen.has(t.trackId)) { seen.add(t.trackId); out.push(t); } return out; }
function sub(a, b) { const ids = new Set(b.map((t) => t.trackId)); return a.filter((t) => !ids.has(t.trackId)); }
function removeDuplicates(a, b) {
  const d = iouDistance(a, b), dupA = new Set(), dupB = new Set();
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (d[i][j] < 0.15) {
    const ta = a[i].frameId - a[i].startFrame, tb = b[j].frameId - b[j].startFrame;
    if (ta > tb) dupB.add(j); else dupA.add(i);
  }
  return [a.filter((_, i) => !dupA.has(i)), b.filter((_, j) => !dupB.has(j))];
}
