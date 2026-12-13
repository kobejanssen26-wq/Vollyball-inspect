// Bewaarde analyses op dit toestel (IndexedDB). Bewaard wordt alleen de uitkomst van de analyse (posities per beeld) en een klein
// voorbeeldbeeld; de video zelf niet. Er wordt niets verstuurd. Als de browser opslag blokkeert, werkt de app gewoon zonder dit.
import { seekTo } from '../engine/video.js';

const DB_NAME = 'vb-library', DB_VER = 1, MAX_ITEMS = 12;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Geen opslag beschikbaar'));
    let r;
    try { r = indexedDB.open(DB_NAME, DB_VER); } catch (e) { return reject(e); }
    r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('meta', { keyPath: 'id' }); db.createObjectStore('raw'); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('Opslag niet beschikbaar'));
    r.onblocked = () => reject(new Error('Opslag geblokkeerd'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

const asPromise = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
function transaction(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Opslaan afgebroken'));
    out = fn(t);
  });
}

/** Alle bewaarde analyses (zonder de zware gegevens), nieuwste eerst. Leeg als opslag niet beschikbaar is. */
export async function listAnalyses() {
  try {
    const db = await openDb();
    const all = await asPromise(db.transaction('meta').objectStore('meta').getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  } catch (e) { return []; }
}

/** Bewaart een analyse; meta mag een id bevatten (dan wordt die vervangen). Bewaart hoogstens MAX_ITEMS, de oudste verdwijnen. Return het id. */
export async function saveAnalysis(meta, raw) {
  const db = await openDb();
  const id = meta.id || `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rec = { ...meta, id, createdAt: meta.createdAt || Date.now() };
  const json = JSON.stringify(raw);
  await transaction(db, ['meta', 'raw'], 'readwrite', (t) => { t.objectStore('meta').put(rec); t.objectStore('raw').put(json, id); });
  const all = await listAnalyses();
  for (const old of all.slice(MAX_ITEMS)) await removeAnalysis(old.id).catch(() => {});
  return id;
}

/** Haalt een bewaarde analyse op: { meta, raw } of null. */
export async function loadAnalysis(id) {
  const db = await openDb();
  const [meta, json] = await Promise.all([asPromise(db.transaction('meta').objectStore('meta').get(id)), asPromise(db.transaction('raw').objectStore('raw').get(id))]);
  if (!meta || !json) return null;
  return { meta, raw: JSON.parse(json) };
}

export async function removeAnalysis(id) {
  const db = await openDb();
  await transaction(db, ['meta', 'raw'], 'readwrite', (t) => { t.objectStore('meta').delete(id); t.objectStore('raw').delete(id); });
}

/** Past een paar velden van een bewaarde analyse aan (bv. de handmatige veldcorrectie). */
export async function updateMeta(id, patch) {
  const db = await openDb();
  await transaction(db, ['meta'], 'readwrite', (t) => {
    const store = t.objectStore('meta');
    const g = store.get(id);
    g.onsuccess = () => { if (g.result) store.put({ ...g.result, ...patch }); };
  });
}

/** Klein voorbeeldbeeld (JPEG als tekst) van de uitsnede op tijdstip t, of null. */
export async function makeThumb(video, crop, t, width = 200) {
  try {
    await seekTo(video, t, 4000);
    const [cx, cy, cw, ch] = crop || [0, 0, video.videoWidth, video.videoHeight];
    const c = document.createElement('canvas');
    c.width = width; c.height = Math.max(1, Math.round((width * ch) / cw));
    c.getContext('2d').drawImage(video, cx, cy, cw, ch, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.6);
  } catch (e) { return null; }
}
