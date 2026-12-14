// Net en veldindeling uit de spelers zelf. Het net scheidt de twee teams: er is een richting waarin het ene team aan de ene kant
// staat en het andere aan de andere kant, met een leeg stuk (het net) ertussen. Die richting is de lengteas van het veld, loodrecht
// daarop ligt het net. Dit is een schatting uit posities (en shirtkleuren); zonder duidelijke scheiding blijft de zekerheid laag.
import { median, percentile } from './util.js';

const DEG = Math.PI / 180;

/**
 * pts: [{x, y, w, team}] — positie in het grondvlak (meter), gewicht (bv. wortel van het aantal metingen), team 0/1/-1 (kleur).
 * Zoekt de richting φ (hoek van de lengteas) en de scheidingslijn die de punten in twee groepen splitst: grote afstand tussen
 * de groepen, evenwichtig, en — als de teamkleuren iets zeggen — passend bij de kleurindeling.
 * Return {phi (rad), offset (m langs de as), score, gap, balance, agree, sep, sides: [teamAanLageKant, teamAanHogeKant]} of null.
 */
export function fitNet(pts, { minEach = 2, phiStepDeg = 5 } = {}) {
  const n = pts.length;
  if (n < 2 * minEach) return null;
  const W = pts.reduce((a, p) => a + p.w, 0);
  const colored = pts.filter((p) => p.team === 0 || p.team === 1);
  const useColor = colored.length >= 4 && colored.some((p) => p.team === 0) && colored.some((p) => p.team === 1);
  let best = null;
  const evalPhi = (phi) => {
    const c = Math.cos(phi), s = Math.sin(phi);
    const a = pts.map((p) => p.x * c + p.y * s);
    const order = a.map((_, i) => i).sort((i, j) => a[i] - a[j]);
    let tw = 0, tm = 0;
    for (const i of order) { tw += pts[i].w; tm += pts[i].w * a[i]; }
    const mean = tm / tw;
    let tss = 0;
    for (const i of order) tss += pts[i].w * (a[i] - mean) ** 2;
    if (tss < 1e-9) return null;
    let cw = 0, cm = 0, bestK = null;
    for (let k = 0; k < n - 1; k++) {
      const i = order[k];
      cw += pts[i].w; cm += pts[i].w * a[i];
      if (k + 1 < minEach || n - (k + 1) < minEach) continue;
      const w0 = cw, w1 = tw - cw;
      if (Math.min(w0, w1) < 0.22 * tw) continue;                 // niet te scheef: beide teams staan op het veld
      const m0 = cm / w0, m1 = (tm - cm) / w1;
      const bcss = w0 * (m0 - mean) ** 2 + w1 * (m1 - mean) ** 2;
      const gap = a[order[k + 1]] - a[i];
      const ratio = bcss / tss;
      // kleur: hoeveel gewicht staat aan de kant die bij zijn teamkleur past (beste van de twee toewijzingen)
      let agree = 0.5;
      if (useColor) {
        let ok0 = 0, ok1 = 0, tot = 0;
        for (let q = 0; q < n; q++) {
          const p = pts[order[q]];
          if (p.team !== 0 && p.team !== 1) continue;
          tot += p.w;
          const low = q <= k;
          if ((p.team === 0) === low) ok0 += p.w; else ok1 += p.w;
        }
        agree = tot ? Math.max(ok0, ok1) / tot : 0.5;
      }
      const score = ratio + 0.35 * Math.min(gap / 2.5, 1) + (useColor ? 1.2 * (agree - 0.5) * 2 : 0);
      if (!bestK || score > bestK.score) bestK = { score, k, gap, ratio, agree, offset: (a[i] + a[order[k + 1]]) / 2, m0, m1, w0, w1 };
    }
    return bestK ? { phi, ...bestK } : null;
  };
  for (let d = 0; d < 180; d += phiStepDeg) { const r = evalPhi(d * DEG); if (r && (!best || r.score > best.score)) best = r; }
  if (!best) return null;
  const centre = best.phi;                                         // verfijnen: ±phiStep in stappen van 1°
  for (let d = -phiStepDeg; d <= phiStepDeg; d++) { const r = evalPhi(centre + d * DEG); if (r && r.score > best.score) best = r; }
  // welk team staat aan de lage kant (kleine a)?
  const c = Math.cos(best.phi), s = Math.sin(best.phi);
  let low0 = 0, low1 = 0;
  for (const p of colored) { const a = p.x * c + p.y * s; if (a < best.offset) { if (p.team === 0) low0 += p.w; else low1 += p.w; } else if (p.team === 0) low1 += p.w; else low0 += p.w; }
  // low0 = gewicht dat "team 0 laag / team 1 hoog" bevestigt
  const lowTeam = !useColor ? -1 : low0 >= low1 ? 0 : 1;
  const balance = Math.min(best.w0, best.w1) / (best.w0 + best.w1);
  return { phi: best.phi, offset: best.offset, score: best.score, gap: best.gap, ratio: best.ratio, balance, agree: best.agree, sep: Math.abs(best.m1 - best.m0), lowTeam, useColor };
}

/**
 * Net uit alle waarnemingen: groups = [{id, w, pos: [[x, y], …]}] (grondvlak in meter, één groep per speler-identiteit).
 * Een net is een lijn die het veld in twee evenwichtige helften deelt zonder dat een speler er (langdurig) overheen loopt: spelers
 * wisselen nooit van speelhelft. Gezocht wordt de lijn (hoek φ, afstand) met de laagste 'oversteek-straf' S (aandeel van de banen
 * dat aan beide kanten van de lijn komt), weinig waarnemingen vlak bij de lijn en een brede lege strook ertussen.
 * Return {phi, offset, score, gap, ratio, balance, straddle, nearFrac, margin, agree, lowTeam, useColor} of null.
 */
export function fitNetObs(groups, { phiStepDeg = 3, minBalance = 0.25, bandM = 0.75, useColor = false, minPoints = 40, trace = null, binS = 0.5, pfWeight = 0.6, balWeight = 0.25 } = {}) {
  const P = [], Gi = [], Wt = [], Tm = [];
  groups.forEach((g, gi) => g.pos.forEach((p) => { P.push(p); Gi.push(gi); Wt.push(g.w / g.pos.length); Tm.push(g.team === 0 || g.team === 1 ? g.team : -1); }));
  const N = P.length;
  if (N < minPoints || groups.length < 3) return null;
  // tijdvakjes: op elk moment staan er aan beide kanten van het net evenveel spelers in beeld (twee teams van gelijke grootte), onafhankelijk
  // van hoe vaak een nummer in stukken is geknipt. Alleen als de groepen tijdstempels hebben (g.ts, gelijk aan de lengte van g.pos).
  let binOf = null, cT = null, nBin = 0;
  if (pfWeight > 0 && groups.every((g) => g.ts && g.ts.length === g.pos.length)) {
    const tAll = [];
    groups.forEach((g) => g.ts.forEach((t) => tAll.push(t)));
    const t0 = Math.min(...tAll);
    binOf = new Int32Array(N);
    let q = 0, mx = 0;
    for (const g of groups) for (const t of g.ts) { const b = Math.floor((t - t0) / binS); binOf[q++] = b; if (b > mx) mx = b; }
    nBin = mx + 1;
    cT = new Int32Array(nBin);
    for (let i = 0; i < N; i++) cT[binOf[i]]++;
  }
  const nG = groups.map((g) => g.pos.length), wG = groups.map((g) => g.w);
  const totW = Wt.reduce((a, b) => a + b, 0), sumWG = wG.reduce((a, b) => a + b, 0);
  const colored = useColor && groups.filter((g) => g.team === 0).length >= 1 && groups.filter((g) => g.team === 1).length >= 1;
  const penOf = (l, n) => Math.max(0, Math.min(l, n - l) / n - 0.05);
  let best = null;
  const evalPhi = (phi) => {
    const c = Math.cos(phi), s = Math.sin(phi);
    const a = new Float64Array(N);
    for (let i = 0; i < N; i++) a[i] = P[i][0] * c + P[i][1] * s;
    const ord = Array.from({ length: N }, (_, i) => i).sort((i, j) => a[i] - a[j]);
    let mean = 0;
    for (const i of ord) mean += Wt[i] * a[i];
    mean /= totW;
    let tss = 0;
    for (const i of ord) tss += Wt[i] * (a[i] - mean) ** 2;
    if (tss < 1e-9) return null;
    const cumW = new Float64Array(N + 1);
    for (let q = 0; q < N; q++) cumW[q + 1] = cumW[q] + Wt[ord[q]];
    const low = new Float64Array(nG.length);
    let S = 0;                                         // som w_g · straf_g (alles hoog: l_g = 0 → straf 0)
    let cw = 0, cm = 0, hi = 0, lw = 0;
    const cL = binOf ? new Int32Array(nBin) : null;
    let sumMin = 0;                                    // som over de tijdvakjes van min(links, rechts)
    // colour: gewicht per team aan de lage kant
    let low0 = 0, low1 = 0, tot0 = 0, tot1 = 0;
    if (colored) for (let q = 0; q < N; q++) { if (Tm[q] === 0) tot0 += Wt[q]; else if (Tm[q] === 1) tot1 += Wt[q]; }
    let res = null;
    for (let k = 0; k < N - 1; k++) {
      const i = ord[k], g = Gi[i];
      const before = penOf(low[g], nG[g]);
      low[g] += 1;
      S += wG[g] * (penOf(low[g], nG[g]) - before);
      cw += Wt[i]; cm += Wt[i] * a[i];
      if (cL) { const b = binOf[i]; const m0 = Math.min(cL[b], cT[b] - cL[b]); cL[b]++; sumMin += Math.min(cL[b], cT[b] - cL[b]) - m0; }
      if (Tm[i] === 0) low0 += Wt[i]; else if (Tm[i] === 1) low1 += Wt[i];
      const bal = Math.min(cw, totW - cw) / totW;
      if (bal < minBalance) continue;
      const gap = a[ord[k + 1]] - a[i];
      if (gap <= 1e-6) continue;                      // niet snijden tussen gelijke punten
      const w0 = cw, w1 = totW - cw, m0 = cm / w0, m1 = (totW * mean - cm) / w1;
      const ratio = (w0 * (m0 - mean) ** 2 + w1 * (m1 - mean) ** 2) / tss;
      const off = (a[i] + a[ord[k + 1]]) / 2;
      // aandeel waarnemingen vlak bij de lijn (twee wijzers, beide lopen alleen vooruit)
      while (hi < N && a[ord[hi]] < off + bandM) hi++;
      while (lw < N && a[ord[lw]] <= off - bandM) lw++;
      const near = cumW[hi] - cumW[lw];
      const nearFrac = near / totW;
      const st = S / sumWG;
      let agree = 0.5;
      if (colored) {
        const ok0 = tot0 ? low0 / tot0 : 0, ok1 = tot1 ? low1 / tot1 : 0;       // aandeel van team 0/1 aan de lage kant
        agree = Math.max((ok0 + (1 - ok1)) / 2, (ok1 + (1 - ok0)) / 2);
      }
      // twee teams zijn even groot: bij twijfel wint de evenwichtiger splitsing (zwak, het filter minBalance blijft de ondergrens)
      const pfBal = cL ? sumMin / N : 0;
      const score = 0.6 * ratio + 0.4 * Math.min(gap / 2.5, 1) - 2.5 * st - 1.5 * nearFrac + balWeight * (bal / 0.5) + pfWeight * (pfBal / 0.5) + (colored ? 0.8 * (agree - 0.5) * 2 * 0.5 : 0);
      if (!res || score > res.score) res = { score, k, gap, ratio, straddle: st, nearFrac, agree, offGap: [a[i], a[ord[k + 1]]], balance: bal, off, ord: null, a };
    }
    if (!res) return null;
    if (trace) trace.push({ phi: Math.round(phi / DEG), score: +res.score.toFixed(3), gap: +res.gap.toFixed(2), straddle: +res.straddle.toFixed(3), near: +res.nearFrac.toFixed(3), ratio: +res.ratio.toFixed(3), bal: +res.balance.toFixed(2), agree: +res.agree.toFixed(2), off: +res.off.toFixed(1) });
    return { phi, ...res };
  };
  for (let d = 0; d < 180; d += phiStepDeg) { const r = evalPhi(d * DEG); if (r && (!best || r.score > best.score)) best = r; }
  if (!best) return null;
  const centre = best.phi;
  for (let d = -phiStepDeg + 1; d < phiStepDeg; d++) { if (d === 0) continue; const r = evalPhi(centre + d * DEG); if (r && r.score > best.score) best = r; }
  // netpositie binnen de lege strook: dicht bij het midden van het hele spel (spelers staan op beide helften ongeveer even diep)
  const { a, offGap } = best;
  const sortedA = Array.from(a).sort((x, y) => x - y);
  const ext0 = percentile(sortedA, 3), ext1 = percentile(sortedA, 97);
  const mid = (ext0 + ext1) / 2;
  let offset = best.off;
  if (best.gap > 1.0) offset = Math.min(offGap[1] - 0.4, Math.max(offGap[0] + 0.4, mid));
  const c = Math.cos(best.phi), sn = Math.sin(best.phi);
  let low0 = 0, low1 = 0;
  if (colored) for (let q = 0; q < N; q++) { if (Tm[q] < 0) continue; const lowSide = a[q] < offset; if ((Tm[q] === 0) === lowSide) low0 += Wt[q]; else low1 += Wt[q]; }
  return { phi: best.phi, offset, score: best.score, gap: best.gap, ratio: best.ratio, balance: best.balance, straddle: best.straddle, nearFrac: best.nearFrac,
    margin: best.gap, agree: best.agree, sep: ext1 - ext0, lowTeam: !colored ? -1 : low0 >= low1 ? 0 : 1, useColor: colored, extent: [ext0, ext1] };
}

/** Lengteas-spreiding en breedte-spreiding (5–95 percentiel) van de punten rond het net. */
export function spreadAlong(pts, phi, offset) {
  const c = Math.cos(phi), s = Math.sin(phi);
  const a = pts.map((p) => p.x * c + p.y * s - offset), b = pts.map((p) => -p.x * s + p.y * c);
  return { length: percentile(a, 95) - percentile(a, 5), width: percentile(b, 95) - percentile(b, 5), bMed: median(b), aMin: Math.min(...a), aMax: Math.max(...a) };
}
