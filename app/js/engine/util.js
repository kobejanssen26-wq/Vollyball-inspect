// Kleine wiskundige hulpfuncties (geen afhankelijkheden). Matrices 3×3 zijn platte arrays van 9, rij voor rij.

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function median(arr) {
  const n = arr.length;
  if (!n) return NaN;
  const s = Float64Array.from(arr).sort();
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Percentiel met lineaire interpolatie (zoals numpy.percentile). p in 0..100. */
export function percentile(arr, p) {
  const n = arr.length;
  if (!n) return NaN;
  const s = Float64Array.from(arr).sort();
  const k = (p / 100) * (n - 1);
  const lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
}

export const mean = (arr) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
export const std = (arr) => { const m = mean(arr); return Math.sqrt(mean(arr.map((v) => (v - m) ** 2))); };

/** Deterministische pseudo-random generator (mulberry32). */
export function rng(seed = 0) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- 3×3-matrices ----
export const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mul3(A, B) {
  const C = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return C;
}

export function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-300) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
          B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
          C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** Past een homography toe op (x, y); geeft [x', y'] (of null als w≈0). */
export function apply3(M, x, y) {
  const w = M[6] * x + M[7] * y + M[8];
  if (Math.abs(w) < 1e-12) return null;
  return [(M[0] * x + M[1] * y + M[2]) / w, (M[3] * x + M[4] * y + M[5]) / w];
}

// ---- symmetrische 2×2 eigen-ontbinding: grootste eigenvector ----
export function principalAxis2(cxx, cxy, cyy) {
  const t = (cxx + cyy) / 2, d = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy * cxy);
  const l1 = t + d;
  let vx, vy;
  if (Math.abs(cxy) > 1e-12) { vx = l1 - cyy; vy = cxy; } else if (cxx >= cyy) { vx = 1; vy = 0; } else { vx = 0; vy = 1; }
  const n = Math.hypot(vx, vy) || 1;
  return [vx / n, vy / n];
}

// ---- kleur: sRGB ↔ Lab in OpenCV 8-bit schaal (L 0..255, a/b + 128) ----
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const LAB_E = 216 / 24389, LAB_K = 24389 / 27;
const fLab = (t) => (t > LAB_E ? Math.cbrt(t) : (LAB_K * t + 16) / 116);
export function rgbToLab(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const fx = fLab(X), fy = fLab(Y), fz = fLab(Z);
  return [clamp(((116 * fy - 16) * 255) / 100, 0, 255), clamp(500 * (fx - fy) + 128, 0, 255), clamp(200 * (fy - fz) + 128, 0, 255)];
}
export function labToRgb(L8, a8, b8) {
  const L = (L8 * 100) / 255, a = a8 - 128, b = b8 - 128;
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t) => (t ** 3 > LAB_E ? t ** 3 : (116 * t - 16) / LAB_K);
  const X = inv(fx) * 0.95047, Y = (L > LAB_K * LAB_E ? ((L + 16) / 116) ** 3 : L / LAB_K), Z = inv(fz) * 1.08883;
  const R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const G = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
  const B_ = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  const gam = (c) => clamp(Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055)), 0, 255);
  return [gam(R), gam(G), gam(B_)];
}
export function hexToLab(hex) {
  const h = hex.replace('#', '');
  return rgbToLab(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
}
export const labToHex = (lab) => '#' + labToRgb(lab[0], lab[1], lab[2]).map((v) => v.toString(16).padStart(2, '0')).join('');

/** k-means met k = 2 op 3-D punten (k-means++ init, 10 pogingen, deterministisch). Geeft middens gesorteerd op L (donker eerst). */
export function kmeans2(X, seed = 7) {
  const n = X.length;
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  let best = null;
  const rand = rng(seed);
  for (let attempt = 0; attempt < 10; attempt++) {
    const c = [X[Math.floor(rand() * n)]];
    const dist = X.map((p) => d2(p, c[0]));
    const total = dist.reduce((a, b) => a + b, 0) || 1;
    let r = rand() * total, idx = 0;
    for (; idx < n - 1; idx++) { r -= dist[idx]; if (r <= 0) break; }
    c.push(X[idx]);
    let centers = c.map((p) => p.slice());
    let assign = new Array(n).fill(0);
    for (let it = 0; it < 50; it++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        const a = d2(X[i], centers[0]) <= d2(X[i], centers[1]) ? 0 : 1;
        if (a !== assign[i]) { assign[i] = a; changed = true; }
      }
      const sums = [[0, 0, 0, 0], [0, 0, 0, 0]];
      for (let i = 0; i < n; i++) { const s = sums[assign[i]]; s[0] += X[i][0]; s[1] += X[i][1]; s[2] += X[i][2]; s[3]++; }
      centers = sums.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[k]));
      if (!changed && it > 0) break;
    }
    const inertia = X.reduce((acc, p, i) => acc + d2(p, centers[assign[i]]), 0);
    if (!best || inertia < best.inertia) best = { centers, inertia };
  }
  return best.centers.sort((a, b) => a[0] - b[0]);
}
