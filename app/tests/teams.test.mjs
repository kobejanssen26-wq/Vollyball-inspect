// Teamindeling: kleur alleen als de kleuren echt twee groepen vormen, de kant van het net als hoofdaanwijzing, nooit blauw en oranje
// door elkaar over het net, en wachtende (stilstaande) spelers tussen de andere spelers tellen mee.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, colorTeams, rescueWaiting, splitAcrossNet } from '../js/engine/analysis.js';
import { fuseTeams, labelAgreement } from '../js/engine/teamcolor.js';
import { makeBlob, makeCamera, rng } from './lib/blob.mjs';

const BLACK = [48, 128, 128], BLACK2 = [60, 129, 127], RED = [110, 175, 160], WHITE = [225, 127, 130];
const jitter = (r, c, s) => c.map((v, i) => v + (r() - 0.5) * s * (i ? 0.6 : 2));

test('kleurteams: zwart tegen zwart (alleen andere tint) is geen teamindeling', () => {
  const r = rng(5), items = [];
  for (let i = 0; i < 12; i++) items.push({ id: i, tor: jitter(r, i % 2 ? BLACK : BLACK2, 14), w: 3 });
  // ook flink wisselende toon (schaduw, belichting) verandert dat niet
  for (let i = 0; i < 12; i++) items.push({ id: 100 + i, tor: [30 + 50 * r(), 128 + (r() - 0.5) * 8, 128 + (r() - 0.5) * 8], w: 3 });
  const ct = colorTeams(items);
  assert.equal(ct.usable, false);
  for (const i of items) assert.equal(ct.teams.get(i.id), -1);
});

test('kleurteams: rood tegen zwart telt wel, met een minderheid van twee spelers', () => {
  const r = rng(9), items = [];
  for (let i = 0; i < 6; i++) items.push({ id: i, tor: jitter(r, BLACK, 10), w: 3 });
  for (let i = 0; i < 2; i++) items.push({ id: 10 + i, tor: jitter(r, RED, 10), w: 3 });
  const ct = colorTeams(items);
  assert.equal(ct.usable, true);
  assert.equal(new Set(items.slice(0, 6).map((i) => ct.teams.get(i.id))).size, 1);
  assert.notEqual(ct.teams.get(0), ct.teams.get(10));
  assert.equal(ct.teams.get(10), ct.teams.get(11));
});

test('kleurteams: één afwijkend shirt (libero) is geen team en telt als onbekend', () => {
  const r = rng(2), items = [];
  for (let i = 0; i < 6; i++) items.push({ id: i, tor: jitter(r, BLACK, 8), w: 3 });
  for (let i = 0; i < 6; i++) items.push({ id: 10 + i, tor: jitter(r, WHITE, 8), w: 3 });
  items.push({ id: 99, tor: [120, 200, 80], w: 2 });
  const ct = colorTeams(items);
  assert.equal(ct.usable, true);
  assert.equal(ct.teams.get(99), -1);
  assert.notEqual(ct.teams.get(0), ct.teams.get(10));
  // met één speler in de ene kleur is er geen tweede groep: dan geen kleurindeling
  const one = colorTeams([...items.slice(0, 6), { id: 50, tor: jitter(r, RED, 8), w: 3 }]);
  assert.equal(one.usable, false);
});

test('kleurteams: een zwak maar bestaand verschil dient alleen ter bevestiging (weak)', () => {
  const r = rng(4), items = [];
  for (let i = 0; i < 6; i++) items.push({ id: i, tor: [40 + r() * 6, 128 + (r() - 0.5) * 2, 128 + (r() - 0.5) * 2], w: 3 });
  for (let i = 0; i < 6; i++) items.push({ id: 10 + i, tor: [60 + r() * 6, 134 + (r() - 0.5) * 2, 121 + (r() - 0.5) * 2], w: 3 });
  const ct = colorTeams(items);
  assert.equal(ct.usable, false);
  assert.ok(ct.weak, 'weak ontbreekt');
  const agree = labelAgreement(ct.weak.teams, items.map((i) => ({ id: i.id, side: i.id < 10 ? 0 : 1 })));
  assert.ok(agree.agree > 0.99 && agree.n === 12, JSON.stringify(agree));
});

test('fuseTeams: team = kant van het net, ook als de kleurlabels andersom staan (blauw links)', () => {
  const ids = [], labels = new Map(), conf = new Map();
  for (let i = 0; i < 12; i++) { const left = i < 6; ids.push({ id: i, x: left ? 2 + i : 11 + (i - 6), w: 3 }); labels.set(i, left ? 1 : 0); conf.set(i, 0.9); }   // kleurgroep 1 staat links
  const f = fuseTeams(ids, { usable: true, teams: labels, conf }, { netSigma: 0.9 });
  for (let i = 0; i < 12; i++) assert.equal(f.teams.get(i), i < 6 ? 0 : 1, `id ${i}`);
  assert.equal(f.mapped, 1);
  assert.ok(f.source === 'net+kleur');
});

test('fuseTeams: kleur kan iemand ver aan de andere kant van het net nooit omzetten, vlak bij het net wel', () => {
  const ids = [{ id: 1, x: 12.5, w: 3 }, { id: 2, x: 9.4, w: 3 }];
  const labels = new Map([[1, 0], [2, 0]]);
  for (let k = 0; k < 5; k++) { ids.push({ id: 10 + k, x: 2 + k, w: 3 }); labels.set(10 + k, 0); ids.push({ id: 20 + k, x: 12 + k, w: 3 }); labels.set(20 + k, 1); }
  // kleur zegt: 1 hoort bij het linkerteam (fout), 2 bij het linkerteam (vlak bij het net), de rest klopt
  const conf = new Map(ids.map((q) => [q.id, 1]));
  const f = fuseTeams(ids, { usable: true, teams: labels, conf }, { netSigma: 0.9 });
  assert.equal(f.teams.get(1), 1, 'ver rechts van het net blijft rechts');
  assert.equal(f.teams.get(2), 0, 'vlak bij het net mag de kleur beslissen');
});

test('fuseTeams: kleur die niet bij de netkant past wordt genegeerd', () => {
  const ids = [], labels = new Map(), conf = new Map();
  for (let i = 0; i < 12; i++) { ids.push({ id: i, x: i < 6 ? 3 + i : 10 + (i - 6), w: 3 }); labels.set(i, i % 2); conf.set(i, 1); }   // kleur staat kriskras
  const f = fuseTeams(ids, { usable: true, teams: labels, conf }, { netSigma: 2.2 });
  for (let i = 0; i < 12; i++) assert.equal(f.teams.get(i), i < 6 ? 0 : 1);
  assert.equal(f.source, 'net');
});

test('fuseTeams: zonder veld bepaalt alleen bruikbare kleur nog iets', () => {
  const ids = [{ id: 1, x: null, w: 1 }, { id: 2, x: null, w: 1 }];
  const none = fuseTeams(ids, { usable: false, teams: new Map(), conf: new Map() }, { haveNet: false });
  assert.deepEqual([none.teams.get(1), none.teams.get(2)], [-1, -1]);
  const some = fuseTeams(ids, { usable: true, teams: new Map([[1, 0], [2, 1]]), conf: new Map([[1, 0.8], [2, 0.8]]) }, { haveNet: false });
  assert.deepEqual([some.teams.get(1), some.teams.get(2)], [0, 1]);
});

// ---- wachtende spelers ----
function feat(id, o) { return { id, n: 40, t0: 0, t1: 10, dur: 10, conf: 0.7, aspect: 0.4, h: 100, cx: 300, cy: 400, ...o }; }
function featsOf(list) { const f = new Map(), role = new Map(); for (const x of list) { f.set(x.id, x); role.set(x.id, { role: x.role || 'kandidaat' }); } return { f, role }; }

test('rescueWaiting: stilstaande persoon tussen de spelers telt als speler, publiek, zittende of voorste persoon niet', () => {
  const movers = [];
  for (let i = 0; i < 5; i++) movers.push(feat(i, { cx: 100 + 120 * i, cy: 300 + 25 * i, h: 70 + 15 * i }));          // h = 70 + 0.6 (cy − 300)
  const waiting = feat(10, { role: 'statisch', cx: 330, cy: 340, h: 94, dur: 14 });                                 // past precies op de lijn
  const audience = feat(11, { role: 'statisch', cx: 330, cy: 200, h: 40 });                                         // ver boven de spelers
  const seated = feat(12, { role: 'statisch', cx: 330, cy: 340, h: 94, aspect: 1.0 });                              // zittend: breed
  const small = feat(13, { role: 'statisch', cx: 330, cy: 340, h: 50 });                                            // veel te klein voor deze diepte
  const front = feat(14, { role: 'statisch', cx: 330, cy: 560, h: 218 });                                           // vóór de voorste speler (scheids bij de paal)
  const { f, role } = featsOf([...movers, waiting, audience, seated, small, front]);
  const out = rescueWaiting(f, role);
  assert.deepEqual([...out].sort((a, b) => a - b), [10]);
});

test('rescueWaiting: bij een volledige groep (≥ 9 tegelijk) worden stilstaanden niet teruggehaald', () => {
  const movers = [];
  for (let i = 0; i < 11; i++) movers.push(feat(i, { cx: 60 + 50 * i, cy: 300 + 12 * i, h: 70 + 7 * i }));
  const waiting = feat(30, { role: 'statisch', cx: 300, cy: 340, h: 96 });
  const { f, role } = featsOf([...movers, waiting]);
  assert.equal(rescueWaiting(f, role).size, 0);
});

// ---- hele analyse op een lastig scenario: twee groepen in zwart, telefoon aan de zijlijn ----
function sideScene({ colA, colB, seed = 3, still = false, relay = false }) {
  const camera = makeCamera({ hCam: 1.6, tiltDeg: 4 });
  const homesL = [[-1.5, 6], [-3, 9], [-2, 12], [-4.5, 7], [-1.2, 10], [-5, 11]], homesR = homesL.map(([x, z]) => [-x, z]);
  const P = [];
  homesL.forEach((h, i) => P.push({ team: 0, col: colA, home: h, roam: [1.0, 1.5], still: still && i === 0 }));
  homesR.forEach((h, i) => P.push({ team: 1, col: colB, home: h, roam: [1.0, 1.5], still: still && i === 0 }));
  // twee mensen die vlak bij het net achter elkaar in beeld komen, één links en één rechts: de herkoppeling plakt ze makkelijk aan elkaar
  if (relay) {
    P.push({ team: 0, col: colA, home: [-1.7, 8.5], roam: [0.3, 0.6], from: 0, to: 11 });
    P.push({ team: 1, col: colB, home: [1.7, 8.8], roam: [0.3, 0.6], from: 13, to: 24 });
  }
  return makeBlob({ players: P, seconds: 24, seed, camera, dropout: 0.2 });
}
function mapConsistency(res) {
  let ok = 0, all = 0;
  for (const fr of res.frames) for (const p of fr.players) if (p.court && p.team >= 0 && !p.est) { all++; if ((p.court[0] < 9) === (p.team === 0)) ok++; }
  return all ? ok / all : 0;
}

for (const seed of [3, 8]) {
  test(`analyse: zwart-op-zwart (seed ${seed}): blauw staat links van het net, oranje rechts, nooit door elkaar`, () => {
    const sc = sideScene({ colA: BLACK, colB: BLACK2, seed });
    const res = analyze(sc.raw, {}, null);
    const tm = new Set(res.tracks.map((t) => t.team));
    assert.ok(tm.has(0) && tm.has(1), `teams ${[...tm]}`);
    assert.ok(mapConsistency(res) >= 0.93, `kaartconsistentie ${mapConsistency(res).toFixed(2)}`);
    assert.equal(res._debug.teamInfo.colour_usable, false, 'zwart-op-zwart mag geen kleurteams geven');
    // het verschil in tint van zwart bepaalt de teams niet: de uitkomst hangt aan de positie
    assert.ok(res.tracks.every((t) => t.team === 0 || t.team === 1));
  });
}

test('analyse: rood tegen zwart: teams kloppen met de waarheid (op een omwisseling van de labels na)', () => {
  const sc = sideScene({ colA: BLACK, colB: RED, seed: 3 });
  const res = analyze(sc.raw, {}, null);
  assert.equal(res._debug.teamInfo.colour_usable, true);
  assert.ok(mapConsistency(res) >= 0.97, `kaartconsistentie ${mapConsistency(res).toFixed(2)}`);
  assert.ok(['hoog', 'middel'].includes(res.calibration.diag.net.confidence), res.calibration.diag.net.confidence);
});

test('analyse: een wachtende speler (staat bijna stil) blijft een speler en krijgt een team', () => {
  const sc = sideScene({ colA: BLACK, colB: BLACK2, seed: 5, still: true });
  const res = analyze(sc.raw, {}, null);
  // 12 spelers, 2 daarvan (één per team) staan stil: die horen er (bijna) allemaal bij, met een team
  const stillIds = res.tracks.filter((t) => t.frames >= 100);
  assert.ok(res.tracks.length >= 10, `${res.tracks.length} nummers`);
  assert.ok(res.tracks.every((t) => t.team === 0 || t.team === 1));
  assert.ok(stillIds.length >= 2, 'de wachtende spelers ontbreken');
});

// niemand loopt door het net: een identiteit met stukken aan beide kanten is twee mensen die aan elkaar geplakt zijn
function crossingIds(res, lo = 8, hi = 10, minObs = 4) {
  const out = [];
  for (const t of res.tracks) {
    let L = 0, R = 0;
    for (const fr of res.frames) for (const p of fr.players) if (p.id === t.id && p.court && !p.est) { if (p.court[0] < lo) L++; else if (p.court[0] > hi) R++; }
    if (L >= minObs && R >= minObs) out.push(t.id);
  }
  return out;
}
for (const seed of [8, 11]) {
  test(`analyse: aan elkaar geplakte spelers van beide kanten van het net worden gesplitst (seed ${seed})`, () => {
    const res = analyze(sideScene({ colA: BLACK, colB: BLACK2, seed, relay: true }).raw, {}, null);
    assert.deepEqual(crossingIds(res), [], 'een identiteit staat duidelijk aan beide kanten van het net');
    assert.ok(mapConsistency(res) >= 0.95, `kaartconsistentie ${mapConsistency(res).toFixed(2)}`);
  });
}

test('splitAcrossNet: alleen stukken die duidelijk aan beide kanten staan worden gesplitst', () => {
  const m = new Map();
  m.set(1, [{ tid: 1, a: -3, n: 20 }, { tid: 2, a: 2.5, n: 15 }, { tid: 3, a: 0.2, n: 5 }]);            // duidelijk beide kanten → splitsen
  m.set(7, [{ tid: 7, a: -2, n: 20 }, { tid: 8, a: 0.4, n: 15 }]);                                        // één stuk vlak bij het net: twijfelachtig, niet splitsen
  m.set(9, [{ tid: 9, a: 2, n: 20 }, { tid: 10, a: 3, n: 15 }]);                                          // allebei dezelfde kant
  m.set(12, [{ tid: 12, a: -2, n: 20 }, { tid: 13, a: 2, n: 2 }]);                                        // ander stuk te kort om iets te bewijzen
  const out = splitAcrossNet(m, { margin: 1.0, minN: 4 });
  assert.deepEqual([...out.keys()].sort((a, b) => a - b), [1, 2, 3]);
  assert.equal(out.get(1), 1);
  assert.equal(out.get(2), 2);
  assert.equal(out.get(3), 2, 'een stuk net aan de rechterkant volgt de rechterkant');
});
