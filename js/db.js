/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   IndexedDB
   - kv:     App-Zustand (Projekte, Dokus, Einträge – ohne Bilder)
   - images: Bilder als Blob { id, archive?, thumb? }
   - outbox: PDFs, die noch nach OneDrive hochgeladen werden müssen
========================================================= */
// Name des Gerätespeichers. Ausweichspeicher, falls Safari den bisherigen nicht mehr öffnet
// (der alte bleibt unangetastet erhalten).
const DB_DEFAULT = "baudoc_db_v1";
const DB_NAME = (() => { try { return localStorage.getItem("stahlwork-db") || DB_DEFAULT; } catch { return DB_DEFAULT; } })();
const DB_VERSION = 2;
export const dbName = DB_NAME;

// Prüft, ob Safari überhaupt einen (neuen) Gerätespeicher öffnen kann
export function probeDb(name, ms = 5000) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (ok, why) => { if (!done) { done = true; resolve({ ok, why }); } };
    setTimeout(() => fin(false, "keine Antwort"), ms);
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => { try { req.result.createObjectStore("t"); } catch {} };
      req.onsuccess = () => { try { req.result.close(); } catch {} fin(true); };
      req.onerror = () => fin(false, String(req.error && req.error.message || req.error));
    } catch (e) { fin(false, e.message); }
  });
}

let dbPromise = null;
// Speicher hängt (Safari): weitere Zugriffe kurz ablehnen statt jedes Mal lange zu warten.
// Ein Hintergrund-Versuch prüft laufend, ob er wieder geht (startRecovery), und spätestens alle
// 3 s versucht auch ein normaler Zugriff, die Verbindung neu aufzubauen.
let dead = false;
let lastTry = 0;
export function markDead(v) { dead = v; if (v) { dbPromise = null; lastTry = Date.now(); startRecovery(); } }
export const isDead = () => dead;
// Zeitlimits (ms) – im Test kürzer einstellbar
export const LIMITS = { tx: 20000, open: 8000, recover: 5000 };

// iPhone: Beim Wechsel in eine andere App trennt iOS die Verbindung zum Gerätespeicher manchmal still.
// Nach der Rückkehr deshalb die Verbindung verwerfen; der nächste Zugriff öffnet eine neue.
export function resetDb() {
  const p = dbPromise;
  dbPromise = null;
  if (p) p.then((d) => { try { d.close(); } catch {} }, () => {});
}

// Wieder erreichbar: Aufrufer benachrichtigen (z. B. Hinweis, Reserve-Fotos übernehmen, Stand speichern)
const recoverFns = [];
export function onRecover(fn) { recoverFns.push(fn); }
let recovering = false;
export function startRecovery() {
  if (recovering) return;
  recovering = true;
  const loop = async () => {
    if (!dead) { recovering = false; return; }
    try {
      dbPromise = null;
      await Promise.race([openDb(true), new Promise((_, r) => setTimeout(() => r(new Error("keine Antwort")), LIMITS.open))]);
      await tx1("kv", "readonly", (st) => st.count(), LIMITS.open);
      dead = false;
      recovering = false;
      for (const fn of recoverFns) { try { await fn(); } catch (e) { console.warn(e); } }
    } catch {
      dead = true;
      setTimeout(loop, LIMITS.recover);
    }
  };
  setTimeout(loop, LIMITS.recover);
}

// Safari: IndexedDB ist direkt nach dem Start manchmal noch nicht bereit und
// "open" antwortet dann nie. Erst warten, bis indexedDB.databases() antwortet.
async function idbReady() {
  if (!indexedDB.databases) return;
  for (let i = 0; i < 20; i++) {
    const ok = await Promise.race([indexedDB.databases().then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 100))]);
    if (ok) return;
  }
}

export function openDb(force = false) {
  if (dead && !force) {
    if (Date.now() - lastTry < 3000) return Promise.reject(new Error("Gerätespeicher gerade nicht erreichbar"));
    lastTry = Date.now(); // gleich noch einmal versuchen – meist ist nur die alte Verbindung weg
    dbPromise = null;
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(async (resolve, reject) => {
    try { await idbReady(); } catch {}
    // nie endlos warten
    const timer = setTimeout(() => { dbPromise = null; reject(new Error("Gerätespeicher antwortet nicht")); }, LIMITS.open);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("images")) db.createObjectStore("images", { keyPath: "id" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      dead = false;
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; }; // Verbindung von Safari getrennt: beim nächsten Zugriff neu öffnen
      resolve(db);
    };
    req.onerror = () => { clearTimeout(timer); dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn("IndexedDB: Upgrade blockiert (andere BauDoc-Fenster schließen)");
  });
  return dbPromise;
}

// Jeder Zugriff mit Zeitlimit: Safari lässt Vorgänge manchmal einfach hängen –
// dann nicht endlos warten (z. B. „synchronisiert ewig“).
function tx1(storeName, mode, fn, ms = LIMITS.tx) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("Gerätespeicher antwortet nicht"), { hang: true })), ms);
    let t;
    try { t = db.transaction(storeName, mode); } catch (e) { clearTimeout(timer); dbPromise = null; reject(e); return; }
    let req;
    try { req = fn(t.objectStore(storeName)); } catch (e) { clearTimeout(timer); dbPromise = null; reject(e); return; }
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => { clearTimeout(timer); resolve(result); };
    t.onerror = () => { clearTimeout(timer); reject(t.error); };
    t.onabort = () => { clearTimeout(timer); reject(t.error); };
  }));
}
// Klappt ein Zugriff nicht (Verbindung weg, hängt): Verbindung neu aufbauen und EINMAL wiederholen –
// erst wenn auch das scheitert, gilt der Speicher als hängend (Hintergrund-Versuche laufen dann weiter).
async function tx(storeName, mode, fn) {
  try { return await tx1(storeName, mode, fn); }
  catch (e) {
    if (e && e.name === "QuotaExceededError") throw e; // Speicher voll: Wiederholen hilft nicht
    resetDb();
    try { return await tx1(storeName, mode, fn); }
    catch (e2) { if (e2 && e2.name !== "QuotaExceededError") markDead(true); throw e2; }
  }
}

/* ---------- Reserve für Fotos ----------
   Ist der Gerätespeicher gerade nicht erreichbar, wird ein neues Foto im Zwischenspeicher des Browsers
   (Cache Storage, getrennt vom Gerätespeicher) gesichert und später automatisch übernommen –
   so geht kein Foto verloren. Der Name beginnt bewusst nicht mit „stahlwork-“ (Service Worker räumt die auf). */
const RESERVE = "fotos-reserve";
const resUrl = (id, part) => `/__fotos-reserve/${encodeURIComponent(id)}/${part}`;
const hasCaches = () => typeof caches !== "undefined";
async function resPut(rec) {
  const c = await caches.open(RESERVE);
  for (const part of ["archive", "thumb"]) {
    if (rec[part]) await c.put(resUrl(rec.id, part), new Response(rec[part], { headers: { "content-type": rec[part].type || "image/jpeg" } }));
  }
}
async function resGet(id) {
  if (!hasCaches()) return undefined;
  const c = await caches.open(RESERVE);
  const out = { id };
  for (const part of ["archive", "thumb"]) { const r = await c.match(resUrl(id, part)); if (r) out[part] = await r.blob(); }
  return out.archive || out.thumb ? out : undefined;
}
async function resKeys() {
  if (!hasCaches()) return [];
  const c = await caches.open(RESERVE);
  const ids = new Set();
  for (const req of await c.keys()) { const m = new URL(req.url).pathname.match(/^\/__fotos-reserve\/([^/]+)\//); if (m) ids.add(decodeURIComponent(m[1])); }
  return [...ids];
}
async function resDelete(id) {
  if (!hasCaches()) return;
  const c = await caches.open(RESERVE);
  for (const part of ["archive", "thumb"]) await c.delete(resUrl(id, part));
}
// Reserve-Fotos in den Gerätespeicher übernehmen (beim Start und sobald er wieder erreichbar ist)
export async function flushReserve() {
  let n = 0;
  for (const id of await resKeys()) {
    const rec = await resGet(id);
    if (!rec) continue;
    const old = await tx1("images", "readonly", (st) => st.get(id));
    await tx1("images", "readwrite", (st) => st.put({ ...(old || {}), ...rec }));
    await resDelete(id);
    n++;
  }
  return n;
}
let reserveNoticeFn = null;
export function onReserve(fn) { reserveNoticeFn = fn; }

export const kvGet = (key) => tx("kv", "readonly", (s) => s.get(key));
export const kvSet = (key, val) => tx("kv", "readwrite", (s) => s.put(val, key));
export const kvDelete = (key) => tx("kv", "readwrite", (s) => s.delete(key));

export async function imgGet(id) {
  let rec, err = null;
  try { rec = await tx("images", "readonly", (s) => s.get(id)); } catch (e) { err = e; }
  if (rec) return rec;
  const r = await resGet(id).catch(() => undefined);
  if (r) return r;
  if (err) throw err;
  return rec;
}
export async function imgPut(rec) {
  try { return await tx("images", "readwrite", (s) => s.put(rec)); }
  catch (e) {
    if (!hasCaches()) throw e;
    try { await resPut(rec); } catch { throw e; }
    if (reserveNoticeFn) reserveNoticeFn();
    return rec.id;
  }
}
export async function imgDelete(id) {
  let err = null;
  try { await tx("images", "readwrite", (s) => s.delete(id)); } catch (e) { err = e; }
  await resDelete(id).catch(() => {});
  if (err) throw err;
}
export async function imgKeys() {
  const keys = await tx("images", "readonly", (s) => s.getAllKeys());
  return [...new Set([...keys, ...(await resKeys().catch(() => []))])];
}

/* ---------- Postausgang (PDFs zum Hochladen) ----------
   Wie bei den Fotos: hängt der Gerätespeicher, liegt das PDF vorläufig im Zwischenspeicher des Browsers
   und wird trotzdem hochgeladen bzw. später in den Gerätespeicher übernommen. */
const PDF_RES = "pdf-reserve";
const pdfUrl = (id, part) => `/__pdf-reserve/${encodeURIComponent(id)}/${part}`;
async function pdfResPut(rec) {
  const c = await caches.open(PDF_RES);
  const { blob, ...meta } = rec;
  await c.put(pdfUrl(rec.id, "blob"), new Response(blob, { headers: { "content-type": (blob && blob.type) || "application/pdf" } }));
  await c.put(pdfUrl(rec.id, "meta"), new Response(JSON.stringify(meta), { headers: { "content-type": "application/json" } }));
}
async function pdfResAll() {
  if (!hasCaches()) return [];
  const c = await caches.open(PDF_RES);
  const out = [];
  for (const req of await c.keys()) {
    const m = new URL(req.url).pathname.match(/^\/__pdf-reserve\/([^/]+)\/meta$/);
    if (!m) continue;
    const id = decodeURIComponent(m[1]);
    const meta = await (await c.match(req)).json().catch(() => null);
    const b = await c.match(pdfUrl(id, "blob"));
    if (meta && b) out.push({ ...meta, id, blob: await b.blob() });
  }
  return out;
}
async function pdfResDelete(id) {
  if (!hasCaches()) return false;
  const c = await caches.open(PDF_RES);
  const a = await c.delete(pdfUrl(id, "meta"));
  await c.delete(pdfUrl(id, "blob"));
  return a;
}
export async function outboxAll() {
  let list = [], err = null;
  if (!dead) { try { list = await tx("outbox", "readonly", (s) => s.getAll()); } catch (e) { err = e; } }
  let res = [];
  try { res = await pdfResAll(); } catch {}
  if (err && !hasCaches()) throw err;
  const ids = new Set(res.map((x) => x.id));
  return [...list.filter((x) => !ids.has(x.id)), ...res];
}
export async function outboxPut(rec) {
  try { return await tx("outbox", "readwrite", (s) => s.put(rec)); }
  catch (e) {
    if (!hasCaches() || (e && e.name === "QuotaExceededError")) throw e;
    try { await pdfResPut(rec); } catch { throw e; }
    return rec.id;
  }
}
export async function outboxDelete(id) {
  let gone = false;
  try { gone = await pdfResDelete(id); } catch {}
  try { await tx("outbox", "readwrite", (s) => s.delete(id)); }
  catch (e) { if (!gone) throw e; }
}
// PDFs aus dem Zwischenspeicher in den Gerätespeicher übernehmen (sobald er wieder erreichbar ist)
export async function flushPdfReserve() {
  let n = 0;
  for (const rec of await pdfResAll()) {
    await tx1("outbox", "readwrite", (st) => st.put(rec));
    await pdfResDelete(rec.id);
    n++;
  }
  return n;
}
