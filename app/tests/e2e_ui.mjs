// End-to-end test van de hele interface op telefoonformaat (headless Chromium): start → voorbeeld → 2D/3D → statistiek → betrouwbaarheid,
// en optioneel een eigen analyse van de voorbeeldvideo. Maakt schermafbeeldingen.
// Gebruik:  E2E_OUT=<map> node app/tests/e2e_ui.mjs [--analyze] [--wide] [--vp=390x780] [--len=30] [--start=8] [--quality=fast]
// Met E2E_DUMP_RAW=1 (en --analyze) wordt de ruwe analyse van de eigen run als raw.json in E2E_OUT gezet, om hem in Node na te rekenen.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith(`--${n}=`)); return a ? a.split('=')[1] : d; };
const has = (n) => args.includes(`--${n}`);
const out = process.env.E2E_OUT || '/tmp/e2e_ui';
fs.mkdirSync(out, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.txt': 'text/plain', '.json': 'application/json', '.css': 'text/css', '.mp4': 'video/mp4' };
const ORIGIN = 'http://app.test';
const demoVideo = path.resolve(appDir, 'sample', 'demo.mp4');

const wide = has('wide');
const [vpW, vpH] = (flag('vp', '390x780')).split('x').map(Number);          // telefoonformaat, bv. --vp=375x667
const browser = await chromium.launch();
const ctx = await browser.newContext(wide ? { viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 }
  : { viewport: { width: vpW, height: vpH }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) { const t = m.text(); if (!/fonts\.g|ERR_|Failed to load resource/.test(t)) problems.push(`[${m.type()}] ${t.slice(0, 300)}`); } });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message} @ ${String(e.stack || '').split('\n').slice(1, 4).join(' | ')}`));
await page.route(`${ORIGIN}/**`, async (route) => {
  const u = new URL(route.request().url());
  if (/fonts\.(googleapis|gstatic)/.test(u.host)) return route.abort();
  const file = path.join(appDir, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!file.startsWith(appDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'niet gevonden' });
  await route.fulfill({ status: 200, contentType: MIME[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file), headers: { 'cache-control': 'no-store' } });
});
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());

const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(out, `${name}.png`) }); console.log('  ✓ schermafbeelding', name); };
const step = (s) => console.log(`\n▶ ${s}`);
const text = (sel) => page.locator(sel).first().innerText();

step('start');
await page.goto(`${ORIGIN}/`);
await page.waitForSelector('#v-home:not([hidden])');
await page.waitForFunction(() => /klaar|niet geladen/.test(document.getElementById('engineChip').innerText), null, { timeout: 120000 });
console.log('  AI-chip:', (await text('#engineChip')).replace(/\s+/g, ' '));
await shot('01_start');

step('voorbeeldanalyse openen');
await page.click('#demoBtn');
await page.waitForSelector('#v-result:not([hidden])', { timeout: 30000 });
await page.waitForTimeout(800);
console.log('  titel:', await text('#resTitle'), '| badge:', (await text('#calBadge')).replace(/\s+/g, ' '));
console.log('  spelers in strook:', await page.locator('#strip .pchip').count());
await shot('02_resultaat_2d');

step('afspelen');
await page.click('#playBtn');
await page.waitForTimeout(2500);
console.log('  tijd:', await text('#timeNow'));
await shot('03_afspelen');
await page.click('#playBtn');

step('speler kiezen en sporen');
await page.locator('#strip .pchip').nth(2).click();
await page.click('#trailToggle');
await shot('04_speler_gekozen');

step('3D');
await page.click('#modeSeg button[data-mode="3d"]');
await shot('05_3d');
const cc = await page.locator('#courtCanvas').boundingBox();
await page.mouse.move(cc.x + cc.width / 2, cc.y + cc.height / 2);
await page.mouse.down(); await page.mouse.move(cc.x + cc.width / 2 - 60, cc.y + cc.height / 2 + 20, { steps: 6 }); await page.mouse.up();
await shot('06_3d_gedraaid');
await page.click('#modeSeg button[data-mode="2d"]');

step('alleen veld');
if (!wide) { await page.click('#focusToggle'); await shot('07_alleen_veld'); await page.click('#focusToggle'); }

step('tab spelers');
await page.click('.tabbar button[data-tab="stats"]');
await page.waitForTimeout(500);
await shot('08_spelers');
await page.evaluate(() => document.querySelector('#pane-stats .scroll').scrollTo(0, 560));
await shot('09_spelers_tabel');
await page.selectOption('#heatSubject', 't0');
await page.evaluate(() => document.querySelector('#pane-stats .scroll').scrollTo(0, 280));
await shot('10_warmtekaart_team');

step('tab betrouwbaarheid');
await page.click('.tabbar button[data-tab="quality"]');
await page.waitForTimeout(300);
await shot('11_betrouwbaarheid');
await page.evaluate(() => document.querySelector('#pane-quality .scroll').scrollTo(0, 520));
await shot('12_betrouwbaarheid_veld');
console.log('  veld bijstellen: draai rechtsom');
await page.click('[data-adj="rotR"]');
await page.waitForTimeout(600);
await page.click('[data-adj="reset"]');
await page.waitForTimeout(600);

step('instellingen');
await page.click('.tabbar button[data-tab="field"]');
await page.click('#resSettings');
await page.waitForTimeout(500);
await shot('13_instellingen');
await page.click('#sheetClose');

if (has('analyze')) {
  step('eigen analyse van de voorbeeldvideo');
  await page.click('#resBack');
  await page.setInputFiles('#fileInput', demoVideo);
  await page.waitForSelector('#v-prepare:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await shot('20_voorbereiden');
  await page.click('#cropPresets button[data-crop="top"]');
  await page.click(`#qualitySeg button[data-q="${flag('quality', 'fast')}"]`);
  await page.click(`#lengthSeg button[data-len="${flag('len', '30')}"]`);
  if (flag('start', null) !== null) {                       // beginpunt kiezen met de schuif (seconden)
    await page.evaluate((v) => { const s = document.getElementById('startSlider'); s.value = v; s.dispatchEvent(new Event('input', { bubbles: true })); }, flag('start'));
    await page.waitForTimeout(600);
    console.log('  fragment:', await text('#rangeLbl'));
  }
  await page.waitForTimeout(800);
  console.log('  schatting:', await text('#qualityEst'));
  await shot('21_voorbereiden_gekozen');
  await page.click('#startBtn');
  await page.waitForSelector('#v-analyze:not([hidden])');
  await page.waitForFunction(() => Number(document.getElementById('anFrame').innerText) >= 6 && !/proef/.test(document.getElementById('anTotalLbl').innerText), null, { timeout: 180000 });
  await shot('22_analyseren');
  await page.waitForSelector('#v-result:not([hidden])', { timeout: 600000 });
  await page.waitForTimeout(1000);
  console.log('  resultaat: titel', await text('#resTitle'), '| spelers in strook', await page.locator('#strip .pchip').count());
  await shot('23_eigen_resultaat');
  if (process.env.E2E_DUMP_RAW) {                           // ruwe analyse (stap 1) uit de browseropslag halen om de volgende stap in Node na te rekenen
    const dumped = await page.evaluate(() => new Promise((resolve) => {
      const r = indexedDB.open('vb-library');
      r.onsuccess = () => {
        const db = r.result, out = { meta: null, raw: null };
        const m = db.transaction('meta').objectStore('meta').getAll();
        m.onsuccess = () => {
          const last = (m.result || []).sort((a, b) => b.createdAt - a.createdAt)[0];
          out.meta = last || null;
          if (!last) return resolve(out);
          const g = db.transaction('raw').objectStore('raw').get(last.id);
          g.onsuccess = () => { out.raw = g.result || null; resolve(out); };
        };
      };
      r.onerror = () => resolve({ meta: null, raw: null });
    }));
    if (dumped.raw) { fs.writeFileSync(path.join(out, 'raw.json'), dumped.raw); fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(dumped.meta)); console.log('  ruwe analyse bewaard:', path.join(out, 'raw.json')); }
  }
  await page.click('.tabbar button[data-tab="quality"]');
  await page.waitForTimeout(300);
  await shot('24_eigen_betrouwbaarheid');

  step('opnieuw analyseren onthoudt de keuzes');
  const before = { range: (await text('#rangeLbl')) };
  await page.click('#reanalyze');
  await page.waitForSelector('#v-prepare:not([hidden])');
  await page.waitForTimeout(1200);
  const again = { range: await text('#rangeLbl'), quality: await page.locator('#qualitySeg button[aria-pressed="true"]').innerText(), len: await page.locator('#lengthSeg button[aria-pressed="true"]').innerText() };
  console.log('  na opnieuw:', JSON.stringify(again));
  if (flag('start', null) !== null && !/^0:0[1-9]|^0:[1-5]\d|^[1-9]:/.test(again.range)) problems.push(`[test] beginpunt niet onthouden: ${again.range}`);
  await shot('25_opnieuw_voorbereiden');

  step('bewaarde analyse: openen zonder video, afspelen, video erbij kiezen');
  await page.click('#prepBack');
  await page.waitForSelector('#v-home:not([hidden])');
  await page.waitForSelector('#savedBox:not([hidden])', { timeout: 5000 });
  console.log('  bewaard:', (await text('#savedList .saved-text')).replace(/\n/g, ' | '), '| aantal:', await page.locator('#savedList .saved-item').count());
  await shot('26_start_met_bewaard');
  await page.click('#savedList .saved-open');
  await page.waitForSelector('#v-result:not([hidden])');
  await page.waitForTimeout(800);
  const noVid = await page.locator('#noVideo').isVisible();
  console.log('  melding "video niet bewaard" zichtbaar:', noVid);
  if (!noVid) problems.push('[test] bewaarde analyse zonder video toont geen melding');
  await shot('27_bewaard_zonder_video');
  const t0 = await text('#timeNow');
  await page.click('#playBtn');
  await page.waitForTimeout(1500);
  const t1 = await text('#timeNow');
  await page.click('#playBtn');
  console.log('  klok zonder video:', t0, '->', t1);
  if (t0 === t1) problems.push('[test] de klok loopt niet zonder video');
  await page.setInputFiles('#attachInput', demoVideo);
  await page.waitForTimeout(1500);
  const noVid2 = await page.locator('#noVideo').isVisible();
  console.log('  na video kiezen: melding zichtbaar:', noVid2);
  if (noVid2) problems.push('[test] melding blijft staan na het kiezen van de video');
  await shot('28_bewaard_met_video');
  step('bewaarde analyse verwijderen');
  await page.click('#resBack');
  await page.waitForSelector('#savedBox:not([hidden])');
  await page.click('#savedList .saved-del');
  await page.click('#savedList .saved-del');
  await page.waitForTimeout(600);
  console.log('  na verwijderen zichtbaar:', await page.locator('#savedBox').isVisible());
}

console.log(`\nproblemen in de browser: ${problems.length}`);
problems.forEach((p) => console.log('  ', p));
await browser.close();
