// Instellingenpaneel (onderste paneel) en bewaren van de instellingen op dit toestel.
import { S, $, h, store, on } from './util.js';
import { SCHEMA, ADJUST_DEFAULT, defaultSettings, normalizeSettings } from '../engine/settings.js';

const KEY = 'vb.settings.v1';
/** Per video bepaald in het voorbereidingsscherm; niet bewaren en niet tonen. */
const PER_VIDEO = new Set(['crop', 'startSeconds', 'maxSeconds', 'analysisFps', 'detSize']);
const TEAM_FIELDS = new Set(['teamColors', 'teamNames', 'teamShirtColors']);
/** Deze instellingen veranderen de veldschatting zelf; bij de rest blijft de schatting staan. */
export const CAL_KEYS = new Set(['autoCalibrate', 'autoOrient', 'personHeightM', 'fovDeg', 'minTrackSeconds']);

const GROUPS = [
  ['Veld', 'Veld en schaal', 'Bepaalt hoe het veld uit de spelers geschat wordt.', true],
  ['Filter', 'Personen filteren', 'Publiek, bank en scheidsrechter weglaten.', false],
  ['Weergave', 'Weergave', '', false],
  ['Tracking', 'Spelers volgen', 'Geldt voor een nieuwe analyse.', false],
  ['Analyse', 'Detectie', 'Geldt voor een nieuwe analyse.', false],
];

export function loadSettings() {
  S.settings = normalizeSettings(store.get(KEY, null));
  S.settings.crop = []; S.settings.startSeconds = 0; S.settings.maxSeconds = 0; S.settings.courtAdjust = { ...ADJUST_DEFAULT };
  return S.settings;
}

function persist() {
  const s = { ...S.settings };
  for (const k of PER_VIDEO) delete s[k];
  delete s.courtAdjust;
  store.set(KEY, s);
}

let onChange = () => {}, timer = 0, pending = new Set();
function changed(...keys) {
  keys.forEach((k) => pending.add(k));
  persist();
  clearTimeout(timer);
  timer = setTimeout(() => { const ks = [...pending]; pending = new Set(); onChange(ks); }, 250);
}

function commit(name, value, input) {
  const v = normalizeSettings({ [name]: value })[name];
  S.settings[name] = v;
  if (input && input.type !== 'checkbox' && String(input.value) !== String(v)) input.value = v;
  changed(name);
}

function fieldEl(f) {
  const id = `set-${f.name}`, help = f.help ? h('p', { class: 'hint' }, f.help) : null;
  if (f.type === 'bool') {
    const box = h('input', { type: 'checkbox', id, checked: !!S.settings[f.name] });
    box.addEventListener('change', () => commit(f.name, box.checked, box));
    return h('div', { class: 'field' }, h('label', { class: 'check', for: id }, box, f.label), help);
  }
  const inp = h('input', { type: 'number', id, inputmode: 'decimal', value: S.settings[f.name], min: f.min, max: f.max, step: f.step || 'any' });
  inp.addEventListener('change', () => { if (inp.value !== '') commit(f.name, Number(inp.value), inp); });
  return h('div', { class: 'field' }, h('label', { for: id }, f.label), inp, help);
}

function setListItem(key, i, value) {
  const list = S.settings[key].slice();
  list[i] = value;
  S.settings[key] = list;
  changed(key);
}

function teamsBlock() {
  const rows = [0, 1].map((i) => {
    const letter = i ? 'B' : 'A';
    const color = h('input', { type: 'color', value: S.settings.teamColors[i], 'aria-label': `Kleur van team ${letter}` });
    color.addEventListener('input', () => setListItem('teamColors', i, color.value));
    const name = h('input', { type: 'text', value: S.settings.teamNames[i], maxlength: 20, 'aria-label': `Naam van team ${letter}`, autocomplete: 'off' });
    name.addEventListener('input', () => setListItem('teamNames', i, name.value.trim() || `Team ${letter}`));
    return h('div', { class: 'team-row' }, color, name);
  });
  const fixed = S.settings.teamShirtColors.length === 2;
  const box = h('input', { type: 'checkbox', id: 'set-fixedShirts', checked: fixed });
  box.addEventListener('change', () => { S.settings.teamShirtColors = box.checked ? ['#203060', '#ffffff'] : []; changed('teamShirtColors'); renderBody(); });
  const shirts = fixed ? h('div', { class: 'team-row two' }, ...[0, 1].map((i) => {
    const c = h('input', { type: 'color', value: S.settings.teamShirtColors[i], 'aria-label': `Shirtkleur van team ${i ? 'B' : 'A'}` });
    c.addEventListener('input', () => setListItem('teamShirtColors', i, c.value));
    return h('label', { class: 'shirt' }, c, `Shirt ${i ? 'B' : 'A'}`);
  })) : null;
  return h('div', { class: 'stack' },
    h('div', { class: 'group-title' }, 'Teams'),
    ...rows,
    h('div', { class: 'field' },
      h('label', { class: 'check', for: 'set-fixedShirts' }, box, 'Teams herkennen op vaste shirtkleuren'),
      h('p', { class: 'hint' }, fixed ? 'Elke speler gaat naar het team met de dichtstbijzijnde shirtkleur. Kies de kleuren zoals ze er op de video uitzien.' : 'Uit: de app zoekt zelf twee kleurgroepen in de shirts. Zet dit aan als de teams verkeerd verdeeld zijn.')),
    shirts);
}

function renderBody() {
  const body = $('sheetBody');
  const groups = GROUPS.map(([key, title, sub, open]) => {
    const fields = SCHEMA.filter((f) => f.group === key && !PER_VIDEO.has(f.name) && !TEAM_FIELDS.has(f.name));
    if (!fields.length) return null;
    return h('details', { class: 'tips sgroup', open }, h('summary', {}, h('span', {}, title, sub ? h('small', {}, sub) : null)), h('div', { class: 'sfields' }, ...fields.map(fieldEl)));
  });
  body.replaceChildren(teamsBlock(), ...groups,
    h('button', { class: 'btn', type: 'button', onclick: resetAll }, 'Standaardwaarden herstellen'));
}

function resetAll() {
  const keep = { crop: S.settings.crop, startSeconds: S.settings.startSeconds, maxSeconds: S.settings.maxSeconds, courtAdjust: S.settings.courtAdjust };
  S.settings = { ...defaultSettings(), ...keep };
  persist(); renderBody();
  changed(...SCHEMA.map((f) => f.name));
}

export function openSheet() {
  renderBody();
  const sheet = $('sheet');
  sheet.inert = false; sheet.classList.add('on'); sheet.setAttribute('aria-hidden', 'false'); $('scrim').classList.add('on');
  $('sheetClose').focus({ preventScroll: true });
}
export function closeSheet() {
  const sheet = $('sheet');
  if (!sheet.classList.contains('on')) return;
  sheet.classList.remove('on'); sheet.setAttribute('aria-hidden', 'true'); sheet.inert = true; $('scrim').classList.remove('on');
  clearTimeout(timer);
  if (pending.size) { const ks = [...pending]; pending = new Set(); onChange(ks); }
}

export function initSettings({ onChange: cb }) {
  onChange = cb;
  $('sheet').inert = true;
  $('sheetClose').addEventListener('click', closeSheet);
  $('scrim').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  on('view', closeSheet);
}
