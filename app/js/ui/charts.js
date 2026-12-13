// Kleine grafieken: intensiteitslijn onder de tijdbalk en de kleurenreeks van de warmtekaart.
import { heatColor } from './court.js';

function sizeCanvas(canvas) {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = Math.max(10, r.width), h = Math.max(10, r.height);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** Intensiteit van het spel (gemiddelde snelheid) over de tijd. Het afgespeelde deel is helderder. values: Float32Array per beeld. */
export function drawSparkline(canvas, values, progress = 0, marks = null) {
  const { ctx, w, h } = sizeCanvas(canvas);
  const n = values.length;
  if (n < 2) return;
  const sorted = Float32Array.from(values).sort();
  const top = Math.max(0.5, sorted[Math.floor(0.98 * (n - 1))]);
  const xs = (i) => 1 + (i / (n - 1)) * (w - 2), ys = (v) => h - 3 - Math.min(1, v / top) * (h - 8);
  const path = () => { ctx.beginPath(); ctx.moveTo(xs(0), h); for (let i = 0; i < n; i++) ctx.lineTo(xs(i), ys(values[i])); ctx.lineTo(xs(n - 1), h); ctx.closePath(); };
  const line = () => { ctx.beginPath(); for (let i = 0; i < n; i++) (i ? ctx.lineTo : ctx.moveTo).call(ctx, xs(i), ys(values[i])); };
  const px = progress * w;
  // niet afgespeeld
  ctx.save(); ctx.beginPath(); ctx.rect(px, 0, w - px, h); ctx.clip();
  path(); ctx.fillStyle = 'rgba(154,171,187,0.14)'; ctx.fill();
  line(); ctx.strokeStyle = 'rgba(154,171,187,0.5)'; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.stroke(); ctx.restore();
  // afgespeeld
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, px, h); ctx.clip();
  path(); ctx.fillStyle = 'rgba(234,240,246,0.2)'; ctx.fill();
  line(); ctx.strokeStyle = '#eaf0f6'; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.stroke(); ctx.restore();
  // streepjes voor herkende bewegingen (kleur per soort)
  if (marks) for (const m of marks) { if (m.p < 0 || m.p > 1) continue; ctx.strokeStyle = m.color; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(1 + m.p * (w - 2), 1); ctx.lineTo(1 + m.p * (w - 2), 9); ctx.stroke(); }
}

/** Kleurenschaal voor de warmtekaart (weinig → veel tijd). */
export function drawHeatRamp(canvas) {
  const { ctx, w, h } = sizeCanvas(canvas);
  ctx.fillStyle = '#22394f'; ctx.fillRect(0, 0, w, h);
  for (let x = 0; x < w; x++) { const [r, g, b, a] = heatColor(Math.sqrt(x / (w - 1))); ctx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},${a})`; ctx.fillRect(x, 0, 1.2, h); }
}
