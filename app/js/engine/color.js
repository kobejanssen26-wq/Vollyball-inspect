// Shirtkleur per detectie: mediane Lab-kleur (OpenCV 8-bit schaal) van het rompgebied. Port van team_detection/team_classifier.py.
import { clamp } from './util.js';

const LIN = new Float64Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const E = 216 / 24389, K = 24389 / 27;
const f = (t) => (t > E ? Math.cbrt(t) : (K * t + 16) / 116);

/** Snelle sRGB (0..255) → Lab (OpenCV 8-bit schaal) via opzoektabel. Zelfde uitkomst als util.rgbToLab. */
export function rgb8ToLab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const fx = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const fy = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const fz = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [clamp(((116 * fy - 16) * 255) / 100, 0, 255), clamp(500 * (fx - fy) + 128, 0, 255), clamp(200 * (fy - fz) + 128, 0, 255)];
}

function medianOf(a, n) {
  const s = a.subarray(0, n).slice().sort();
  return n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Mediane Lab-kleur van een deel van de box: fy0–fy1 = deel van de boxhoogte, fx = deel van de breedte aan elke kant dat wordt weggelaten. */
export function regionColorLab(img, box, fy0, fy1, fx = 0.25) {
  const [x1, y1, x2, y2] = box;
  const w = x2 - x1, h = y2 - y1;
  if (w < 6 || h < 12) return null;
  const W = img.width, H = img.height;
  const cx1 = Math.floor(Math.max(0, x1 + w * fx)), cx2 = Math.floor(Math.min(W, x2 - w * fx));
  const cy1 = Math.floor(Math.max(0, y1 + h * fy0)), cy2 = Math.floor(Math.min(H, y1 + h * fy1));
  if (cx2 - cx1 < 2 || cy2 - cy1 < 2) return null;
  const n = (cx2 - cx1) * (cy2 - cy1);
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  let k = 0;
  const d = img.data;
  for (let y = cy1; y < cy2; y++) for (let x = cx1; x < cx2; x++) {
    const o = (y * W + x) * 4;
    const lab = rgb8ToLab(d[o], d[o + 1], d[o + 2]);
    L[k] = lab[0]; A[k] = lab[1]; B[k] = lab[2]; k++;
  }
  return [medianOf(L, k), medianOf(A, k), medianOf(B, k)];
}

/**
 * img: {data: RGBA-bytes, width, height}; box [x1,y1,x2,y2] in pixels van `img`.
 * Rompgebied: 15–55% van de boxhoogte, middelste 50% van de breedte. Return [L, a, b] of null (te klein).
 */
export function torsoColorLab(img, box) { return regionColorLab(img, box, 0.15, 0.55, 0.25); }

/** Kleur van het onderlichaam (korte broek / benen): 55–80% van de boxhoogte. Helpt om spelers uit elkaar te houden. */
export function legColorLab(img, box) { return regionColorLab(img, box, 0.55, 0.8, 0.25); }
