import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, colorTeams, imageRole } from '../js/engine/analysis.js';
import { fitNetObs } from '../js/engine/layout.js';
import { buildResult } from '../js/engine/builder.js';
import { makeScene, matchOutput, makeCamera, rng } from './lib/scene.mjs';

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

function summarizeRun(along, extra = {}) {
  const sc = makeScene({ along, seconds: 24, ...extra });
  const res = analyze(sc.raw, {}, null);
  const votes = matchOutput(res, sc.truth);
  // per uitvoer-nummer: meerderheid van de waarheid
  const owner = new Map(), purity = new Map();
  for (const [id, m] of votes) {
    let best = null, tot = 0;
    for (const [k, n] of m) { tot += n; if (!best || n > best[1]) best = [k, n]; }
    owner.set(id, best[0]); purity.set(id, best[1] / tot);
  }
  return { sc, res, owner, purity };
}

for (const along of ['Z', 'X']) {
  test(`synthetische wedstrijd (camera ${along === 'Z' ? 'achter de achterlijn' : 'aan de zijlijn'}): spelers erin, scheids/publiek/handdoek eruit`, () => {
    const { res, owner, sc } = summarizeRun(along);
    // niemand van de vaste personen telt mee als speler
    const bad = [...owner.entries()].filter(([, k]) => typeof k !== 'number');
    assert.equal(bad.length, 0, `niet-spelers als speler uitgevoerd: ${JSON.stringify(bad)}`);
    // bijna alle echte spelers zijn gevonden; het aantal nummers blijft beperkt (herkoppeling) maar twijfelgevallen krijgen liever een
    // nieuw nummer dan dat twee spelers van nummer ruilen
    const found = new Set([...owner.values()]);
    assert.ok(found.size >= 11, `gevonden spelers ${found.size} van 12`);
    assert.ok(res.tracks.length <= 70, `nummers ${res.tracks.length} voor 12 spelers`);
    assert.ok(res.stats.max_players_in_frame <= 13, `${res.stats.max_players_in_frame} tegelijk`);
    // zuiverheid: welk deel van de uitvoer hoort bij de persoon waar het nummer meestal bij hoort (teamgenoten lijken sprekend op elkaar)
    const votes = matchOutput(res, sc.truth);
    let tot = 0, good = 0, teamGood = 0;
    for (const m of votes.values()) {
      const byTeam = [0, 0];
      let sum = 0, best = 0;
      for (const [k, n] of m) if (typeof k === 'number') { sum += n; best = Math.max(best, n); byTeam[k < 6 ? 0 : 1] += n; }
      tot += sum; good += best; teamGood += Math.max(...byTeam);
    }
    assert.ok(good / tot > 0.7, `spelers wisselen van nummer: zuiverheid ${(good / tot).toFixed(2)}`);
    assert.ok(teamGood / tot > 0.97, `een nummer bevat spelers van beide teams: ${(teamGood / tot).toFixed(2)}`);
    // de niet-spelers staan als zodanig in `others`
    const roles = new Set(res.others.map((x) => x.role));
    assert.ok(roles.has('statisch'), `others: ${JSON.stringify(res.others.slice(0, 5))}`);
  });

  test(`synthetische wedstrijd (${along}): teams staan aan weerszijden van het net, in veldcoördinaten`, () => {
    const { res, owner } = summarizeRun(along);
    assert.ok(res.calibration && res.calibration.source === 'auto');
    const net = res.calibration.diag.net;
    assert.ok(net && net.confidence !== 'laag', `net: ${JSON.stringify(net)}`);
    // gemiddelde veldpositie per echte team
    const pos = { 0: [], 1: [] };
    for (const fr of res.frames) for (const p of fr.players) if (p.court && typeof owner.get(p.id) === 'number') pos[owner.get(p.id) < 6 ? 0 : 1].push(p.court);
    const mx = [mean(pos[0].map((c) => c[0])), mean(pos[1].map((c) => c[0]))];
    assert.ok(Math.abs(mx[0] - mx[1]) > 5, `teams liggen te dicht bij elkaar: ${mx}`);
    assert.ok(Math.min(...mx) < 9 && Math.max(...mx) > 9, `net (x = 9) ligt niet tussen de teams: ${mx}`);
    // en dat zijn ook de twee teams in de uitvoer
    const teamOf = new Map(res.tracks.map((t) => [t.id, t.team]));
    const agree = { same: 0, diff: 0 };
    for (const [id, k] of owner) { if (typeof k !== 'number') continue; const t = teamOf.get(id); if (t < 0) continue; if ((k < 6 ? 0 : 1) === t) agree.same++; else agree.diff++; }
    const frac = Math.max(agree.same, agree.diff) / (agree.same + agree.diff);
    assert.ok(frac > 0.9, `teamindeling klopt maar voor ${(100 * frac).toFixed(0)}%`);
    // de spelers staan binnen (of vlak bij) het veld
    const inside = [...pos[0], ...pos[1]].filter((c) => c[0] > -3 && c[0] < 21 && c[1] > -3 && c[1] < 12).length / (pos[0].length + pos[1].length);
    assert.ok(inside > 0.9, `${(100 * inside).toFixed(0)}% binnen het veld`);
  });
}

test('buildResult kiest de nieuwe analyse bij raw-versie 2', () => {
  const sc = makeScene({ seconds: 10 });
  const res = buildResult(sc.raw, {});
  assert.ok(Array.isArray(res.others));
  assert.ok(res.stats.others);
});

test('kleurteams: twee kleuren, een afwijkende (libero) telt niet mee', () => {
  const items = [];
  for (let i = 0; i < 6; i++) items.push({ id: i, tor: [70 + i, 150, 90], w: 3 });                 // team A: blauw
  for (let i = 0; i < 6; i++) items.push({ id: 10 + i, tor: [200 + i, 130, 135], w: 3 });           // team B: wit/geel
  items.push({ id: 99, tor: [120, 190, 170], w: 1 });                                               // libero in rood/oranje
  const ct = colorTeams(items);
  assert.ok(ct.sepRatio > 2, `sepRatio ${ct.sepRatio}`);
  const a = new Set(items.slice(0, 6).map((i) => ct.teams.get(i.id))), b = new Set(items.slice(6, 12).map((i) => ct.teams.get(i.id)));
  assert.equal(a.size, 1); assert.equal(b.size, 1);
  assert.notEqual([...a][0], [...b][0]);
});

test('netfit: twee groepen met een leeg stuk ertussen, spelers wisselen niet van kant', () => {
  const r = rng(3), groups = [];
  for (let g = 0; g < 12; g++) {
    const side = g < 6 ? -1 : 1, pos = [];
    for (let k = 0; k < 40; k++) pos.push([(r() - 0.5) * 8, side * (1.2 + 7 * r())]);       // net op y = 0 (phi = 90°)
    groups.push({ id: g, w: 6, pos, team: -1 });
  }
  const fit = fitNetObs(groups);
  assert.ok(fit, 'geen fit');
  const phi = ((fit.phi * 180) / Math.PI + 360) % 180;
  assert.ok(Math.abs(phi - 90) < 10, `phi ${phi}`);
  assert.ok(Math.abs(fit.offset) < 1.2, `offset ${fit.offset}`);
  assert.ok(fit.straddle < 0.02 && fit.gap > 1.5, JSON.stringify(fit));
});

test('rol uit beeldkenmerken: stilstaand/voorwerp/kandidaat', () => {
  const base = { n: 120, dur: 15, h: 90, aspect: 0.4, conf: 0.7, stay: 1, extN: 0.05, moveFrac: 0, pathN: 0.5, hRel: 0.1 };
  assert.equal(imageRole(base, 8)[0], 'statisch');
  assert.equal(imageRole({ ...base, aspect: 1.8 }, 8)[0], 'voorwerp');
  assert.equal(imageRole({ ...base, stay: 0.4, extN: 1.5, moveFrac: 0.6, pathN: 12 }, 8)[0], 'kandidaat');
  assert.equal(imageRole({ ...base, n: 2 }, 8)[0], 'ruis');
  // een scheidsrechter schuifelt wat (grote uitsnede, maar nauwelijks weg afgelegd): nog steeds stilstaand
  assert.equal(imageRole({ ...base, extN: 0.9, stay: 0.86, moveFrac: 0.11, pathN: 2.0 }, 8)[0], 'statisch');
  // een speler die even stilstaat (voor de opslag) is nog geen publiek
  assert.equal(imageRole({ ...base, dur: 3.4, n: 27 }, 8)[0], 'kandidaat');
});
