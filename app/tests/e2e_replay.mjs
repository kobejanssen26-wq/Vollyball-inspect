// End-to-end test van de 3D-replay in een echte browser (headless Chromium, telefoonformaat): figuren, lijst met herkende bewegingen,
// springen naar een beweging, inzoomen op de actie en de terugval zonder houdingen. Gebruikt de voorbeeldanalyse, met in één speler
// een nagemaakte smash (houding met opgestoken arm en sprong) zodat er zeker een beweging te herkennen valt.
// Gebruik:  E2E_OUT=<map> node app/tests/e2e_replay.mjs [--wide]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildResult } from '../js/engine/builder.js';
import { defaultSettings } from '../js/engine/settings.js';
import { makePose, flat } from './lib/skeleton.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const out = process.env.E2E_OUT || '/tmp/e2e_replay';
fs.mkdirSync(out, { recursive: true });
const wide = process.argv.includes('--wide');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.txt': 'text/plain', '.json': 'application/json', '.css': 'text/css', '.mp4': 'video/mp4' };
const ORIGIN = 'http://app.test';

// ---- voorbeeldanalyse met een nagemaakte smash
const raw = JSON.parse(fs.readFileSync(path.join(appDir, 'sample', 'demo_raw.json'), 'utf8'));
const result = buildResult(raw, defaultSettings());
const perId = new Map();
for (const fr of result.frames) for (const p of fr.players) if (p.di != null && !p.est) { if (!perId.has(p.id)) perId.set(p.id, []); perId.get(p.id).push({ fr, p }); }
const [fakeId, rows] = [...perId.entries()].sort((a, b) => b[1].length - a[1].length)[0];
const mid = rows[Math.floor(rows.length / 2)].fr.t;
let changed = 0;
for (const { fr, p } of rows) {
  const dt = fr.t - mid;
  if (dt < -0.4 || dt > 0.4) continue;
  const b = p.bbox, h = b[3] - b[1];
  const up = Math.abs(dt) < 0.25;                                                       // arm omhoog en in de lucht rond het midden
  raw.pose.frames[fr.i][p.di] = flat(makePose([(b[0] + b[2]) / 2, b[3]], h, up ? { jump: 0.5, armR: { sho: 172, elb: 0 }, armL: { sho: 40, elb: 60 } } : {}));
  changed++;
}
console.log(`nagemaakte smash in nummer ${fakeId} rond ${mid.toFixed(2)} s (${changed} beelden aangepast)`);
const modified = JSON.stringify(raw);

const browser = await chromium.launch();
const ctx = await browser.newContext(wide ? { viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 } : { viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) { const t = m.text(); if (!/fonts\.g|ERR_|Failed to load resource/.test(t)) problems.push(`[${m.type()}] ${t.slice(0, 300)}`); } });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message} @ ${String(e.stack || '').split('\n').slice(1, 3).join(' | ')}`));
await page.route(`${ORIGIN}/**`, async (route) => {
  const u = new URL(route.request().url());
  if (u.pathname === '/sample/demo_raw.json') return route.fulfill({ status: 200, contentType: 'application/json', body: modified });
  const file = path.join(appDir, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!file.startsWith(appDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'niet gevonden' });
  await route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file), headers: { 'cache-control': 'no-store' } });
});
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
const check = (ok, msg) => { if (!ok) problems.push(`[test] ${msg}`); console.log(ok ? '  ✓' : '  ✗', msg); };
const shot = async (name) => { await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, `${name}.png`) }); };
const seek = async (t) => { await page.evaluate((v) => { const s = document.getElementById('scrub'); s.value = String(v); s.dispatchEvent(new Event('input', { bubbles: true })); }, t); await page.waitForTimeout(600); };

await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => /klaar|niet geladen/.test(document.getElementById('engineChip').innerText), null, { timeout: 120000 });
await page.click('#demoBtn');
await page.waitForSelector('#v-result:not([hidden])', { timeout: 30000 });
await page.waitForTimeout(800);

console.log('\n▶ lijst met herkende bewegingen');
const chips = page.locator('#evStrip .evchip[data-i]');
const n = await chips.count();
console.log('  knoppen:', (await chips.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' ; '));
check(n >= 1, `er is minstens één herkende beweging (${n})`);
check(await page.locator('#zoomToggle').count() === 1, 'de zoomknop staat in de lijst');

console.log('\n▶ naar een beweging springen');
await chips.first().click();
await page.waitForTimeout(900);
check(await page.locator('#modeSeg button[data-mode="3d"]').getAttribute('aria-pressed') === 'true', 'tikken op een beweging zet de weergave op 3D');
await seek(Number(await page.evaluate(() => document.getElementById('scrub').value)) + 0.5);
check((await page.locator('#evStrip .evchip.on').count()) >= 1, 'de beweging die nu loopt is gemarkeerd in de lijst');
await shot('01_beweging_3d');

console.log('\n▶ inzoomen aan/uit');
const z0 = await page.locator('#zoomToggle').getAttribute('aria-pressed');
await page.locator('#zoomToggle').click();
const z1 = await page.locator('#zoomToggle').getAttribute('aria-pressed');
check(z0 !== z1, `zoomknop wisselt (${z0} → ${z1})`);
await seek(Number(await page.evaluate(() => document.getElementById('scrub').value)));
await shot('02_zonder_zoom');
await page.locator('#zoomToggle').click();

console.log('\n▶ 2D en terug');
await page.click('#modeSeg button[data-mode="2d"]');
check(await page.locator('#zoomToggle').isHidden(), 'de zoomknop is in 2D verborgen');
await shot('03_2d');
await page.click('#modeSeg button[data-mode="3d"]');
check(await page.locator('#zoomToggle').isVisible(), 'de zoomknop is in 3D zichtbaar');

console.log('\n▶ afspelen door de beweging heen');
await seek(Math.max(0, mid - 1.2));
await page.click('#playBtn');
await page.waitForTimeout(2600);
await shot('04_afspelen');
await page.click('#playBtn');

console.log('\nproblemen in de browser:', problems.length);
for (const p of problems) console.log('  ', p);
await browser.close();
process.exit(problems.length ? 1 : 0);
