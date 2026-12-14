// Teams uit shirtkleur. Kleur is één van de aanwijzingen voor de teamindeling (naast de kant van het net), maar alleen als de
// kleuren ook echt twee groepen vormen. Zwart tegen zwart, of twee tinten donkergrijs, mag NOOIT als twee teams gelden: dan
// splitst een k-means de toon van bijna dezelfde kleur willekeurig in tweeën ("oranje en blauw door elkaar").
// Daarom moet een kleurindeling aan vier eisen voldoen voordat hij `usable` is:
//   1. de twee groepsmiddens liggen in absolute zin ver uit elkaar (SEP_ABS, in de teamkleurruimte),
//   2. elke groep heeft minstens twee identiteiten en een redelijk deel van het gewicht (één afwijkend shirt is een libero),
//   3. er zit een leeg stuk tussen de groepen (de punten liggen niet in één continue wolk),
//   4. (buiten deze module) de indeling past bij de kant van het net: zie `fuseTeams`.
import { median } from './util.js';

/** Kleurruimte voor teams: tint (a, b) telt zwaarder dan lichtheid, die door schaduw, belichting en huid/haar varieert. */
export const teamFeat = (lab) => [0.15 * lab[0], lab[1] - 128, lab[2] - 128];
const dist3 = (p, c) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);

// Zwart ↔ donkergrijs ligt op ±7 eenheden, zwart ↔ marineblauw op ±25, zwart ↔ wit op ±30, zwart ↔ rood op ±75.
// Zo veel (in eenheden van de netonzekerheid) kan kleur de kant van het net hooguit overrulen: alleen vlak bij de netlijn.
const COLOUR_CAP = 1.3;
export const COLOR_GATES = { sepAbs: 14, weakSep: 7, minIds: 2, minShare: 0.15, valleyAbs: 5, valleyFrac: 0.2, outlierK: 3, outlierFloor: 5 };

/**
 * Twee kleurgroepen die best uit elkaar liggen, robuust tegen uitschieters (libero, scheidsrechter in wit, een gele hesje):
 * alle paren punten als beginpunt, een paar rondes 'getrimde' k-means (de 20% slechtst passende punten tellen niet mee voor de
 * middens). Kandidaten die niet aan de absolute eisen voldoen vallen af; van de rest wint de beste verhouding binnen/tussen.
 * Return {J, centers, within, sep, valley, n:[n0,n1], share} van de beste toelaatbare indeling, of {rejected: …} met de beste
 * afgekeurde (voor de diagnose), of null.
 */
function twoColourGroups(X, w, gates, trim = 0.2) {
  const n = X.length;
  const totalW = w.reduce((a, b) => a + b, 0);
  let best = null, bestWeak = null, bestRejected = null;
  const run = (c0, c1) => {
    let cs = [c0.slice(), c1.slice()];
    let last = null;
    for (let it = 0; it < 8; it++) {
      const d = X.map((x) => [dist3(x, cs[0]), dist3(x, cs[1])]);
      const lab = d.map((q) => (q[0] <= q[1] ? 0 : 1));
      const dm = d.map((q, i) => q[lab[i]]);
      const order = dm.map((_, i) => i).sort((i, j) => dm[i] - dm[j]);
      let keepW = 0, cut = 0;
      for (const i of order) { keepW += w[i]; cut++; if (keepW >= (1 - trim) * totalW) break; }
      const keep = new Set(order.slice(0, cut));
      const nc = [0, 1].map((g) => {
        let sw = 0; const m = [0, 0, 0];
        for (let i = 0; i < n; i++) if (keep.has(i) && lab[i] === g) { sw += w[i]; for (let k = 0; k < 3; k++) m[k] += w[i] * X[i][k]; }
        return sw > 0 ? m.map((v) => v / sw) : cs[g];
      });
      const moved = dist3(nc[0], cs[0]) + dist3(nc[1], cs[1]);
      cs = nc; last = { lab, dm, keep };
      if (moved < 1e-3) break;
    }
    if (!last) return;
    const sep = dist3(cs[0], cs[1]);
    if (sep < 1e-6) return;
    // het afgetrimde deel telt niet mee voor de eisen, tenzij het hele groepen zijn (dan was de trim te gretig): alle punten tellen mee
    let wk = [0, 0], nk = [0, 0], within = 0, wsum = 0;
    for (let i = 0; i < n; i++) if (last.keep.has(i)) { wk[last.lab[i]] += w[i]; nk[last.lab[i]]++; within += w[i] * last.dm[i]; wsum += w[i]; }
    within /= Math.max(wsum, 1e-9);
    // leeg stuk tussen de groepen, gemeten langs de as tussen de middens
    const u = [0, 1, 2].map((k) => (cs[1][k] - cs[0][k]) / sep);
    let max0 = -Infinity, min1 = Infinity;
    for (let i = 0; i < n; i++) {
      const p = (X[i][0] - cs[0][0]) * u[0] + (X[i][1] - cs[0][1]) * u[1] + (X[i][2] - cs[0][2]) * u[2];
      if (last.lab[i] === 0 && last.keep.has(i)) max0 = Math.max(max0, p);
      else if (last.lab[i] === 1 && last.keep.has(i)) min1 = Math.min(min1, p);
    }
    const valley = Number.isFinite(max0) && Number.isFinite(min1) ? Math.max(0, min1 - max0) : 0;
    const share = Math.min(wk[0], wk[1]) / Math.max(wsum, 1e-9);
    const J = within / sep;
    const cand = { J, centers: cs, within, sep, valley, n: nk, share };
    const base = Math.min(nk[0], nk[1]) >= gates.minIds && share >= gates.minShare;
    const ok = base && sep >= gates.sepAbs && valley >= Math.max(gates.valleyAbs, gates.valleyFrac * sep);
    if (ok) { if (!best || J < best.J) best = cand; }
    else if (base && sep >= gates.weakSep) { if (!bestWeak || J < bestWeak.J) bestWeak = cand; }       // zwak verschil: alleen ter bevestiging
    else if (!bestRejected || J < bestRejected.J) bestRejected = cand;
  };
  if (n < 2) return null;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dist3(X[i], X[j]) > 1e-6) run(X[i], X[j]);
  if (best) return { ...best, weak: null };
  if (bestWeak) return { rejected: true, ...bestWeak, weak: bestWeak };
  return bestRejected ? { rejected: true, ...bestRejected, weak: null } : null;
}

/**
 * Teams uit shirtkleur over identiteiten: {teams: Map id→0|1|-1, conf: Map, usable, sepRatio, sepAbs, centers, within, valley}.
 * items: [{id, tor, w?}]. `usable` is alleen waar als de kleuren twee duidelijk verschillende groepen vormen; anders zijn alle
 * teams −1 (onbekend). De labels 0/1 zijn willekeurig: wie links staat bepaalt `fuseTeams` aan de hand van de posities.
 * referenceHex: twee vaste shirtkleuren uit de instellingen (dan geen clustering).
 */
export function colorTeams(items, referenceHex = null, gates = COLOR_GATES) {
  const teams = new Map(), conf = new Map();
  const withCol = items.filter((i) => i.tor);
  const none = (extra = {}) => { items.forEach((i) => { teams.set(i.id, -1); conf.set(i.id, 0); }); return { teams, conf, usable: false, weak: null, sepRatio: 0, sepAbs: 0, centers: null, within: 0, valley: 0, ...extra }; };
  if (withCol.length < 2) return none();
  const X = withCol.map((i) => teamFeat(i.tor)), w = withCol.map((i) => i.w || 1);
  let centers, within, valley = 0, diagN = null, diagShare = null;
  if (referenceHex && referenceHex.length >= 2) {
    centers = referenceHex.slice(0, 2).map((h) => { const v = h.replace('#', ''); return teamFeat(rgbToLabLocal([0, 2, 4].map((k) => parseInt(v.slice(k, k + 2), 16)))); });
    within = X.reduce((a, x) => a + Math.min(dist3(x, centers[0]), dist3(x, centers[1])), 0) / X.length;
    valley = gates.valleyAbs;
  } else {
    const g = twoColourGroups(X, w, gates);
    if (!g) return none();
    if (g.rejected) {
      let weak = null;
      if (g.weak) {          // verschil te klein om als teamkleur te gelden; labels alleen voor een controle tegen de netkant (zie weakAgreement)
        const sdW = Math.max(g.weak.within, gates.outlierFloor), tmW = new Map();
        withCol.forEach((i, k) => { const d0 = dist3(X[k], g.weak.centers[0]), d1 = dist3(X[k], g.weak.centers[1]); tmW.set(i.id, Math.min(d0, d1) > gates.outlierK * sdW ? -1 : d0 <= d1 ? 0 : 1); });
        weak = { teams: tmW, sepAbs: g.weak.sep, within: g.weak.within };
      }
      return none({ sepRatio: g.sep / Math.max(g.within, 1e-6), sepAbs: g.sep, within: g.within, valley: g.valley, centers: g.centers, diag: { n: g.n, share: g.share }, weak });
    }
    centers = g.centers; within = g.within; valley = g.valley; diagN = g.n; diagShare = g.share;
  }
  const sep = dist3(centers[0], centers[1]) || 1;
  const label = (cs, wi) => {
    const tm = new Map(), cf = new Map(), sd = Math.max(wi, gates.outlierFloor), sp = dist3(cs[0], cs[1]) || 1;
    withCol.forEach((i, k) => {
      const d0 = dist3(X[k], cs[0]), d1 = dist3(X[k], cs[1]);
      if (Math.min(d0, d1) > gates.outlierK * sd) { tm.set(i.id, -1); cf.set(i.id, 0); return; }       // valt buiten beide kleuren (libero, scheidsrechter)
      tm.set(i.id, d0 <= d1 ? 0 : 1);
      cf.set(i.id, Math.min(1, Math.max(0, Math.abs(d0 - d1) / sp)));
    });
    items.filter((i) => !i.tor).forEach((i) => { tm.set(i.id, -1); cf.set(i.id, 0); });
    return [tm, cf];
  };
  const [tm, cf] = label(centers, within);
  tm.forEach((v, k) => teams.set(k, v)); cf.forEach((v, k) => conf.set(k, v));
  return { teams, conf, usable: true, weak: null, sepRatio: sep / Math.max(within, 1e-6), sepAbs: sep, centers, within, valley, diag: { n: diagN, share: diagShare } };
}

function rgbToLabLocal(rgb) {   // alleen voor vaste shirtkleuren uit de instellingen (zelden gebruikt)
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = rgb.map(lin);
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047, Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B, Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [((116 * f(Y) - 16) * 255) / 100, 500 * (f(X) - f(Y)) + 128, 200 * (f(Y) - f(Z)) + 128];
}

/**
 * Teamindeling uit ALLE aanwijzingen samen. Teams zijn per definitie de twee helften van het veld: team 0 aan de lage kant van het
 * net (links op de kaart), team 1 aan de hoge kant. De kant van het net (afstand tot de netlijn, in meters) is de hoofdstem;
 * shirtkleur (alleen als die `usable` is én bij de kant past) beslist bij wie dicht bij het net staat, waar de netpositie zelf
 * maar een inschatting is. Kleur kan zo nooit iemand ver aan de andere kant van het net zetten.
 *
 * ids:       [{id, x}]   x = mediane lengtepositie in het veld (m, net bij `netX`) of null als er geen veld is
 * colour:    uitkomst van colorTeams (clusters 0/1, willekeurig gelabeld)
 * netSigma:  onzekerheid van de netpositie in meters (hoog ≈ 0.9, laag ≈ 2.2)
 * Return {teams: Map id→0|1|-1, conf: Map, source: 'net'|'kleur'|'net+kleur'|'geen', colourAgree, flips, mapped}
 */
export function fuseTeams(ids, colour, { netX = 9, netSigma = 1.5, haveNet = true, colourWeight = 1 } = {}) {
  const teams = new Map(), conf = new Map();
  if (!haveNet) {                                                  // geen veld: alleen kleur kan nog iets zeggen (labels 0/1 zijn dan willekeurig)
    const ok = !!colour?.usable;
    for (const q of ids) {
      const c = ok ? colour.teams.get(q.id) : -1;
      teams.set(q.id, c === 0 || c === 1 ? c : -1);
      conf.set(q.id, c === 0 || c === 1 ? (colour.conf.get(q.id) || 0) : 0);
    }
    return { teams, conf, source: ok ? 'kleur' : 'geen', colourAgree: 0, flips: 0, mapped: null, trust: 0 };
  }
  const withX = ids.filter((q) => q.x !== null && Number.isFinite(q.x));
  // welke kleurgroep hoort links? Het gewicht-gemiddelde van de posities per kleurgroep beslist (alleen met genoeg bewijs).
  let colourOk = !!colour?.usable && colourWeight > 0, mapped = null, agree = 0.5;
  if (colourOk) {
    const sideOf = (q) => (q.x < netX ? 0 : 1);
    const lab = (q) => colour.teams.get(q.id);
    const vote = withX.filter((q) => lab(q) === 0 || lab(q) === 1);
    let same = 0, tot = 0;
    for (const q of vote) { const wgt = q.w || 1; tot += wgt; if (lab(q) === sideOf(q)) same += wgt; }
    if (tot > 0) { const a = same / tot; mapped = a >= 0.5 ? 0 : 1; agree = Math.max(a, 1 - a); }          // mapped=1: de kleurlabels zijn omgewisseld
    colourOk = tot > 0 && vote.length >= 3;
  }
  const colAgree = colourOk ? agree : 0;
  // kleur telt mee naarmate hij bij de kant van het net past; slechter dan 70% = niet vertrouwen (de kleuren zeggen dan iets anders dan het net)
  const trust = colourOk ? Math.max(0, Math.min(1, (colAgree - 0.7) / 0.25)) * colourWeight : 0;
  let flips = 0;
  for (const q of ids) {
    let L = 0, hasPos = false, hasCol = false;
    if (haveNet && q.x !== null && Number.isFinite(q.x)) { L += Math.max(-4, Math.min(4, (q.x - netX) / Math.max(netSigma, 0.3))); hasPos = true; }
    const c = trust > 0 ? colour.teams.get(q.id) : -1;
    if (c === 0 || c === 1) {
      const team1 = mapped === 1 ? 1 - c : c;                              // kleurgroep → teamnummer (links = 0)
      const strength = Math.max(0.35, Math.min(1, (colour.conf.get(q.id) || 0) * 1.6));
      L += (team1 ? 1 : -1) * COLOUR_CAP * trust * strength;
      hasCol = true;
    }
    if (!hasPos && !hasCol) { teams.set(q.id, -1); conf.set(q.id, 0); continue; }
    teams.set(q.id, L > 0 ? 1 : 0);
    conf.set(q.id, Math.min(1, Math.abs(L) / 3));
    if (hasPos && hasCol && ((q.x - netX) > 0) !== (L > 0)) flips++;
  }
  const source = !haveNet ? (colourOk ? 'kleur' : 'geen') : trust > 0.3 ? 'net+kleur' : 'net';
  return { teams, conf, source, colourAgree: colAgree, flips, mapped, trust };
}

/**
 * Hoe goed past een kleurindeling bij een tweedeling in ruimte? labels: Map id → 0|1|-1; items: [{id, side (0|1), w}].
 * Return {agree (0.5–1, beste van de twee toewijzingen), n (aantal gelabelde identiteiten)}. Bij willekeurige labels is dit ≈ 0.5 en
 * valt het bij weinig identiteiten flink uit: de aanroeper eist een minimum aantal (zie `n`).
 */
export function labelAgreement(labels, items) {
  let same = 0, tot = 0, n = 0;
  for (const q of items) {
    const l = labels.get(q.id);
    if (l !== 0 && l !== 1) continue;
    const w = q.w || 1; tot += w; n++;
    if (l === q.side) same += w;
  }
  if (!tot) return { agree: 0.5, n: 0 };
  const a = same / tot;
  return { agree: Math.max(a, 1 - a), n };
}
