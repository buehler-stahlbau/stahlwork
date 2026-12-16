/* =========================================================
   Abgleich mit OneDrive

   Ablage:
     BauDoc/
       _daten/                       <- nur für die App
         bv-<Ordner-ID>.json         <- Texte, Struktur je BV (klein)
         nutzer/<anmeldename>.json   <- Favoriten je Nutzer
         pruefcodes.json             <- Prüfcodes archivierter BV (auch nach dem Auslagern)
       12345 Neubau Lagerhalle/
         18.11.2026 Rohbau/
           12345 18.11.2026 Rohbau.pdf
           Bilder/
             20261118-143512-a3f91c.jpg   (≤ 1 MB)
       _Archiv/
         12345 .../                  <- archiviertes BV: vollständig (PDFs, Bilder,
           Stahlwork-Daten.json         Stahlwork-Daten.json) -> kann auf den Server

   Regeln:
   - Lokale Änderungen werden immer hochgeladen.
   - Die Liste aller Bauvorhaben wird immer geladen (nur Ordnernamen).
   - Favoriten: Inhalt + alle Bilder werden auf dem Gerät gehalten.
   - Andere Bauvorhaben: Inhalt nur beim Öffnen, Bilder nur als
     Vorschau; Archivbilder werden nach dem Hochladen vom Gerät gelöscht.
========================================================= */
import * as od from "./onedrive.js";
import * as db from "./db.js";
import { CONFIG, APP_VERSION } from "./config.js";
import {
  S, saveNow, allProjects, ownProject, findByNumber, isActive, moveLocal, uniqueProjectId, setTitleParts, bvSnap,
  removeProjectLocal, normalizeProject, imagesOfDoc, imagesOfProject, anlagenOfDoc, origsOfDoc, filesOfDoc, filesOfProject,
} from "./store.js";
import { sanitizeName, projectLabel, sleep, isoDay, newId } from "./util.js";
import { makeThumb } from "./images.js";
import { cleanGeo, geoValid } from "./geo.js";
import { contentCode } from "./integrity.js";
import { syncMon } from "./baumon.js";
import { syncKon } from "./baukon.js";
import { plFavorites } from "./pl.js";
import { syncTer, canEdit as terCanEdit } from "./bauter.js";

const ARCHIVE_FILE = "Stahlwork-Daten.json"; // im archivierten BV-Ordner: alle Daten des BV
const CODE_INDEX = "pruefcodes.json";        // _daten: Prüfcodes archivierter/ausgelagerter BV

// kurzer Fingerabdruck eines Textes (erkennt Änderungen)
function fingerprint(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + str.length;
}

// Eintrag für die Prüfcode-Übersicht
function codeEntry(p) {
  return {
    number: p.number, title: p.title, client: p.client || "", place: p.place || "",
    docs: (p.docs || []).map((d) => ({
      id: d.id, title: d.title, date: d.date, cur: contentCode(p, d),
      pdf: (d.pdfCodes || []).map((x) => ({ code: x.code, at: x.at })),
    })),
  };
}

const MAP_INDEX = "karte.json"; // _daten/karte.json: Übersicht je BV (Kartenposition, Anzahl Dokus, letzte Doku)

// Kurzübersicht eines geladenen BV
export function projectSummary(p) {
  if (!Array.isArray(p.docs)) return null;
  const last = p.docs.reduce((mx, d) => Math.max(mx, Date.parse(d.date) || 0), 0);
  return { docs: p.docs.length, last: last ? new Date(last).toISOString() : null };
}

const LEGACY_PROJECT_FILE = "baudoc.json"; // bis Version 2.8 im BV-Ordner

// Datendatei eines BV in _daten – über die feste OneDrive-ID des BV-Ordners,
// damit sie auch nach Umbenennen/Umnummerieren/Archivieren passt
function dataFileName(p) {
  return `bv-${String(p.remote.folderId || "").replace(/[^A-Za-z0-9_-]/g, "_")}.json`;
}
const FOLDER_RE = /^(\d{5})(?:\s+(.*))?$/;
const TOMBSTONE_MAX_AGE = 180 * 24 * 3600 * 1000;

/* ---------- Status ---------- */
// Gerätespeicher hängt (Safari): Warteschlange überspringen, Daten trotzdem abgleichen
const outboxSafe = () => db.outboxAll(); // hängt der Gerätespeicher: nur die PDFs aus der Reserve
export const status = { kind: "off", message: "", pending: 0, lastSync: null, outdated: null };
const statusListeners = new Set();
const dataListeners = new Set();
export const onStatus = (fn) => statusListeners.add(fn);
export const onData = (fn) => dataListeners.add(fn);

let outboxCount = 0;

function hasUnuploaded(p) {
  return filesOfProject(p).some((i) => !i.rid && !i.missing);
}

// noch nicht hochgeladene Änderungen auf diesem Gerät (frisch gezählt, auch vor dem ersten Abgleich)
export async function pendingNow() {
  try { outboxCount = (await outboxSafe()).length; } catch {}
  return countPending();
}
function countPending() {
  let n = outboxCount + (S.state.remote.pendingFolderDeletes || []).length + (S.state.prefs.dirty ? 1 : 0) + (S.state.mon && (S.state.mon.dirty || (S.state.mon.archDirty || []).length) ? 1 : 0) + (S.state.kon && (S.state.kon.dirty || (S.state.kon.archDirty || []).length) ? 1 : 0) + (S.state.ter && (S.state.ter.dirty || (S.state.ter.archDirty || []).length) && terCanEdit() ? 1 : 0) + (S.state.rightsDirty ? 1 : 0);
  const own = ownProject();
  for (const p of own ? [...allProjects(), own] : allProjects()) {
    if (p.dirty || p.moveTo) n++;
    n += (p.pendingDeletes || []).length;
    n += filesOfProject(p).filter((i) => !i.rid && !i.missing).length;
  }
  return n;
}

function setStatus(kind, message = "") {
  status.kind = kind;
  status.message = message;
  status.pending = countPending();
  statusListeners.forEach((fn) => { try { fn(status); } catch (e) { console.error(e); } });
}

export function refreshStatus() {
  if (status.kind === "syncing") return setStatus("syncing", status.message);
  if (!od.isConfigured()) return setStatus("off");
  if (!od.isSignedIn()) return setStatus("signedout", status.kind === "signedout" ? status.message : "");
  if (!navigator.onLine) return setStatus("offline");
  if (status.kind === "error") return setStatus("error", status.message);
  setStatus(countPending() ? "pending" : "idle");
}

export async function updateOutboxCount() {
  try { outboxCount = (await db.outboxAll()).length; } catch {}
  refreshStatus();
}

/* ---------- Steuerung ---------- */
let running = false;
let rerun = false;
let rerunFull = false;
let timer = null;
let nextFull = false;

export function schedule(delay = 3000, { full = false } = {}) {
  nextFull = nextFull || full;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const f = nextFull;
    nextFull = false;
    run({ full: f });
  }, delay);
}

export async function whenIdle() {
  while (running) await sleep(150);
}

function snapshot() {
  try {
    return JSON.stringify([S.state.projects, S.state.archivedProjects, S.state.selectedProjectId, S.state.mon && S.state.mon.data, S.state.kon && S.state.kon.data, S.state.ter && S.state.ter.data]);
  } catch { return Math.random().toString(); }
}

export async function run({ full = false } = {}) {
  if (!od.isConfigured()) return setStatus("off");
  if (!od.isSignedIn()) return setStatus("signedout");
  if (!navigator.onLine) return setStatus("offline");
  if (running) { rerun = true; rerunFull = rerunFull || full; return; }

  running = true;
  const before = snapshot();
  od.unprime();
  thumbBudget = THUMB_BATCH;
  setStatus("syncing");
  try {
    outboxCount = (await outboxSafe()).length;
    await syncAll(full);
    status.lastSync = Date.now();
    status.outdated = null;
    setStatus(countPending() ? "pending" : "idle");
  } catch (e) {
    console.warn("Sync-Fehler", e);
    od.clearPrimed(); // gemerkte Ordner können veraltet sein -> beim nächsten Mal neu suchen
    status.outdated = e && e.outdated ? e.outdated : null;
    if (e && e.authRequired) setStatus("signedout", "Anmeldung abgelaufen – bitte neu anmelden");
    else setStatus(navigator.onLine ? "error" : "offline", (e && e.message) || String(e));
  } finally {
    running = false;
    od.unprime();
    await saveNow();
    if (snapshot() !== before) dataListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    if (rerun) {
      const f = rerunFull;
      rerun = false;
      rerunFull = false;
      schedule(300, { full: f });
    }
  }
}

// Bauvorhaben öffnen, dessen Inhalt nur online liegt
export async function loadProject() {
  await whenIdle();
  await run({ full: false });
}

/* ---------- Ablauf ---------- */
/* ---------- Benutzer und Rechte (Datei rechte.json im Hauptordner der Ablage) ----------
   Besitzer der Ablage (eigenes OneDrive) darf alles und verwaltet die Rechte.
   Andere: Eintrag in rechte.json { users: { "<anmeldename>": { doc, mon, kon, ter, terEdit, own } }, admins: [...] }
   Module je Person, auch für Admins (ab 3.37): own = eigene Häkchen gesetzt. Admin ohne own (älterer Stand) = alle Module.
   Besitzer der Ablage: eigene Häkchen in ownerRights (fehlt = alle Module). Admin = darf Benutzer und Rechte verwalten.
   BauTer: ter = lesen, terEdit = bearbeiten (schließt lesen ein). Ältere Versionen kennen ter nicht und lassen es unverändert. */
export const RIGHT_KEYS = ["doc", "mon", "kon", "ter"];
const RIGHTS_FILE = "rechte.json";
// "3.36.0-beta" < "3.36.1-beta" < "3.40.0" (nur die Zahlen zählen)
export function verCmp(a, b) {
  const p = (v) => String(v || "").split("-")[0].split(".").map((x) => parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
const VER_RE = /^\d{1,3}(\.\d{1,3}){1,3}(-[a-z0-9]{1,12})?$/i;
export function rightsFor(data, me, owner) {
  const d = data || {};
  const admin = !!owner || (d.admins || []).map((x) => String(x).toLowerCase()).includes(me);
  const ownR = d.ownerRights && typeof d.ownerRights === "object" ? d.ownerRights : null;
  const u = owner ? ownR : ((d.users || {})[me] || null);
  const all = owner ? !ownR : admin && !(u && u.own); // älterer Stand: Besitzer/Admin hat alle Module
  const has = (k) => all || !!(u && u[k]);
  return { doc: has("doc"), mon: has("mon"), kon: has("kon"), ter: has("ter") || has("terEdit"), terEdit: has("terEdit"), admin, owner: !!owner };
}
// irgendein Modul freigeschaltet?
export function anyModule(r) { return !!(r && RIGHT_KEYS.some((k) => r[k])); }
/* Schutz der Rechte-Datei: Eine Fassung gilt nur, wenn sie vom Besitzer der Ablage gespeichert wurde
   oder von jemandem, der in der vorher gültigen Fassung Admin war. „Gespeichert von“ setzt Microsoft
   (lässt sich nicht fälschen). Ändert jemand anderes die Datei (z. B. direkt in OneDrive), gilt weiter die
   letzte gültige Fassung; Besitzer/Admins stellen sie beim nächsten Abgleich automatisch wieder her.
   Fehlt die Angabe (nicht prüfbar), gilt die Datei wie bisher – es wird niemand ausgesperrt. */
// Änderungen an den Rechten als einzelne Schritte – beim Speichern auf den aktuellen Stand der Datei angewendet,
// damit gleichzeitige Änderungen zweier Admins sich nicht gegenseitig überschreiben
//   { mail, user: { doc, mon, kon, ter, terEdit, own } } | { mail, del: true } | { mail, admin: true/false } | { ownerRights: { … } }
export function applyRightsOps(d, ops) {
  const out = { format: "stahlwork-rechte", version: 1, ...(d || {}), users: { ...((d && d.users) || {}) }, admins: [...((d && d.admins) || [])].map((x) => String(x).toLowerCase()) };
  for (const op of ops || []) {
    if (op && typeof op.minVersion === "string") { if (VER_RE.test(op.minVersion) && verCmp(op.minVersion, out.minVersion) > 0) out.minVersion = op.minVersion; continue; } // nur erhöhen
    if (op && op.ownerRights && typeof op.ownerRights === "object") { out.ownerRights = { ...op.ownerRights }; continue; } // nur der Besitzer (siehe Einstellungen)
    const m = String(op.mail || "").toLowerCase();
    if (!m) continue;
    if (op.del) { delete out.users[m]; out.admins = out.admins.filter((x) => x !== m); continue; }
    if (op.user) out.users[m] = { ...(out.users[m] || {}), ...op.user };
    if (op.admin === true && !out.admins.includes(m)) out.admins.push(m);
    if (op.admin === false) out.admins = out.admins.filter((x) => x !== m);
  }
  return out;
}
const adminsOf = (d) => ((d && d.admins) || []).map((x) => String(x).toLowerCase());
async function trustedRights(app, f, data, me, owner) {
  const st = S.state;
  const ownerMail = owner ? me : od.userMail(app.createdBy) || od.userMail(app.shared && app.shared.owner);
  const by = f.modBy;
  const ok = (who, prev) => !!who && (who === ownerMail || adminsOf(prev).includes(who));
  const seen = st.rightsTampered && st.rightsTampered.restored ? st.rightsTampered : null; // Hinweis bleibt, bis er weggeklickt wird
  st.rightsTampered = seen;
  if (f.eTag && f.eTag === st.rightsOwnETag) { st.rightsTrusted = data; return data; } // eben selbst gespeichert (auch bei abweichender Schreibweise der Adresse)
  if (!by || !ownerMail) return data; // nicht prüfbar
  const cache = st.rightsTrusted && st.rightsTrusted.format === "stahlwork-rechte" ? st.rightsTrusted : null;
  if (ok(by, cache)) { st.rightsTrusted = data; return data; }
  // Versionsverlauf von alt nach neu: jede Fassung gilt nur, wenn ihr Verfasser in der vorher gültigen Fassung berechtigt war
  let prev = cache, trusted = null;
  try {
    const vs = await od.listVersions(f.id);
    const older = vs.length && od.userMail(vs[0].lastModifiedBy) === by ? vs.slice(1) : vs; // vs[0] = aktuelle Fassung
    for (const v of older.slice(0, 50).reverse()) {
      const who = od.userMail(v.lastModifiedBy);
      if (!ok(who, prev)) continue;
      const d = await od.getVersionJson(f.id, v.id);
      if (d && d.format === "stahlwork-rechte") { prev = d; trusted = d; }
    }
  } catch (e) { console.warn("Rechte: Versionsverlauf", e); }
  if (ok(by, prev)) { st.rightsTrusted = data; return data; } // aktuelle Fassung von einem (inzwischen) berechtigten Admin
  const good = trusted || cache;
  if (!good) return data; // keine gültige Fassung auffindbar (z. B. Verlauf gelöscht) – nicht aussperren
  st.rightsTampered = { by, at: Date.now() };
  st.rightsTrusted = good;
  console.warn("Rechte-Datei außerhalb der App geändert von", by, "– letzte gültige Fassung gilt");
  return good;
}
async function syncRights() {
  const st = S.state;
  const me = String((od.getAccount() || {}).username || "").toLowerCase();
  const owner = !od.getAblage();
  let app;
  try { app = await od.getAppFolder({ fresh: true }); }
  catch (e) {
    if (e && (e.status === 403 || e.status === 404) && !owner) { st.rights = { doc: false, mon: false, kon: false, ter: false, terEdit: false, admin: false, owner: false, noShare: true, at: Date.now() }; return; }
    throw e;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await od.getJson(app.id, RIGHTS_FILE);
    let data = (f && f.data && f.data.format === "stahlwork-rechte") ? f.data : { format: "stahlwork-rechte", version: 1, admins: [], users: {} };
    if (f) data = await trustedRights(app, f, data, me, owner);
    // Mindestversion (vom Admin gesetzt): ältere App gleicht nicht ab und schreibt damit auch nichts
    const minV = typeof data.minVersion === "string" && VER_RE.test(data.minVersion) ? data.minVersion : "";
    if (minV && verCmp(APP_VERSION, minV) < 0) {
      const e = new Error(`Diese App-Version (${APP_VERSION.replace(/-.*/, "")}) ist veraltet – bitte aktualisieren (mindestens ${minV.replace(/-.*/, "")}). Deine Eingaben bleiben auf dem Gerät.`);
      e.outdated = minV;
      throw e;
    }
    const r0 = rightsFor(data, me, owner);
    const ops = st.rightsDirty ? st.rightsOps || [] : [];
    const restore = st.rightsTampered && !st.rightsTampered.restored && r0.admin && !ops.length; // Besitzer/Admin: gültige Fassung wieder speichern
    if (restore) {
      const res = await od.putJson(app.id, RIGHTS_FILE, { ...data, format: "stahlwork-rechte", version: 1, changedAt: Date.now(), changedBy: me }, f ? f.eTag : null);
      if (res.conflict) continue;
      st.rightsOwnETag = res.eTag;
      st.rightsTampered = { ...st.rightsTampered, restored: true };
    } else if (ops.length && r0.admin) {
      const next = { ...applyRightsOps(data, ops), changedAt: Date.now(), changedBy: me };
      const res = await od.putJson(app.id, RIGHTS_FILE, next, f ? f.eTag : null);
      if (res.conflict) continue; // inzwischen geändert: neu lesen und Schritte erneut anwenden
      st.rightsOwnETag = res.eTag;
      data = next;
      st.rightsTrusted = data;
      st.rightsOps = [];
      st.rightsDirty = false;
      if (st.rightsTampered) st.rightsTampered = { ...st.rightsTampered, restored: true }; // gültige Fassung ist damit wieder gespeichert
    } else if (owner && !f) {
      const res = await od.putJson(app.id, RIGHTS_FILE, data, null); // Rechte-Datei anlegen
      st.rightsOwnETag = res.eTag;
    }
    st.rightsData = data;
    st.rights = rightsFor(data, me, owner);
    return;
  }
}

/* ---------- Geräte: welche App-Version läuft wo (Übersicht für Admins) ----------
   Je Gerät eine kleine Datei <App-Ordner>/_Geraete/<Gerätekennung>.json – geschrieben, wenn sich die
   Version ändert, sonst höchstens alle 12 Stunden (für „zuletzt aktiv“). */
const DEVICE_EVERY = 12 * 3600e3;
function deviceName() {
  const ua = navigator.userAgent || "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android-Handy" : "Android-Tablet") : /Windows/.test(ua) ? "Windows-PC" : /Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Gerät";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  const app = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches ? (br ? `App (${br})` : "App") : (br ? `Browser (${br})` : "Browser");
  return [os, app].filter(Boolean).join(" · ");
}
async function syncDevice() {
  const st = S.state;
  const acc = od.getAccount();
  if (!acc) return;
  if (!st.deviceId || !/^[A-Za-z0-9_-]{6,64}$/.test(st.deviceId)) st.deviceId = newId();
  const user = String(acc.username || "").toLowerCase();
  const dv = st.deviceReport || {};
  if (dv.v === APP_VERSION && dv.user === user && Date.now() - (dv.at || 0) < DEVICE_EVERY) return;
  const app = await od.getAppFolder();
  const dir = await od.ensureFolder(app.id, CONFIG.devicesFolder || "_Geraete");
  const rec = { format: "stahlwork-geraet", version: 1, user, name: (st.prefs && st.prefs.profile && st.prefs.profile.name) || acc.name || "", device: deviceName(), app: APP_VERSION, at: Date.now() };
  await od.putJson(dir.id, `${st.deviceId}.json`, rec, null);
  st.deviceReport = { v: APP_VERSION, user, at: rec.at };
}
// Übersicht (nur für Admins, beim Öffnen): alle gemeldeten Geräte
export async function listDevices() {
  const app = await od.getAppFolder();
  const dir = (await od.listChildren(app.id)).find((k) => k.folder && k.name === (CONFIG.devicesFolder || "_Geraete")); // frisch, nicht aus gemerkter Liste
  if (!dir) return [];
  const kids = (await od.listChildren(dir.id)).filter((k) => !k.folder && /\.json$/.test(k.name));
  const out = await Promise.all(kids.map(async (k) => {
    try { const r = await od.getJson(dir.id, k.name); const d = r && r.data; return d && d.format === "stahlwork-geraet" ? { ...d, id: k.name.replace(/\.json$/, "") } : null; } catch { return null; }
  }));
  return out.filter(Boolean);
}

export async function share(mail) { return od.shareAppFolder(mail); }
export async function unshare(mail) { return od.unshareAppFolder(mail); }
export async function inviteInfo() {
  const app = await od.getAppFolder();
  return { driveId: app.parentReference && app.parentReference.driveId, itemId: app.id };
}

// BV-Bezeichnung: BauMon (Einsätze, Bühnen) und BauKon (Zuteilungen) führen die Bezeichnung des BV mit.
// Wird sie in BauDoc geändert (Bauherr/Ort), wird sie hier übernommen – nur der Text, sonst nichts.
// BV-Bezeichnungen (BV-Nr. -> Bezeichnung) für BauMon/BauKon – nur mit vollständiger BV-Liste aus OneDrive
// (in dieser Sitzung erfolgreich gelesen), sonst null = nichts anfassen. Übernommen wird erst beim Abgleich,
// auf den frisch mit OneDrive zusammengeführten Stand (siehe baumon.js/baukon.js syncMain).
function bvNames() {
  if (!bvListOk) return null;
  const byNum = new Map();
  for (const p of [...(S.state.archivedProjects || []), ...(S.state.projects || [])]) if (p.number && p.title) byNum.set(p.number, p.title);
  return byNum.size ? byNum : null;
}

async function syncAll(full) {
  const st = S.state;
  try { await syncRights(); }
  catch (e) { if (e && e.outdated) { try { await syncDevice(); } catch {} } throw e; } // veraltet: trotzdem in der Geräteliste zeigen
  try { await syncDevice(); } catch (e) { if (e && e.authRequired) throw e; console.warn("Gerät", e); }
  const rights = st.rights || {};
  let firstError = null;
  // Bauvorhaben-Liste (Nummer, Bauherr, Ort, Kartenposition) ist die gemeinsame Grundlage aller Module;
  // die Inhalte von BauDoc (Dokus, Fotos, PDFs, Favoriten) nur mit BauDoc-Recht
  if (anyModule(rights) || rights.admin) {
    // Fehler hier dürfen den Abgleich von BauMon/BauKon nicht verhindern
    let docOk = true;
    try { firstError = await syncBauDoc(full, !!rights.doc); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauDoc", e); firstError = e; docOk = false; }
    // Grunddaten aller BV zusätzlich in <App-Ordner>/_BV/bauvorhaben.json (Grundlage für alle Module) – nur nach vollständigem BauDoc-Abgleich
    if (docOk) try { await syncBvIndex(full); } catch (e) { if (e && e.authRequired) throw e; console.warn("_BV", e); if (!firstError) firstError = e; }
    // als Projektleiter neu zugewiesene BV: einmal als Favorit (Hinweis in BauDoc); Favoriten beim nächsten Abgleich speichern
    let plNew = false;
    if (docOk) try { plNew = plFavorites(!!rights.doc).length > 0; } catch (e) { console.warn("PL", e); }
    if (bvFollowUp || plNew) { bvFollowUp = false; schedule(1000, { full: plNew }); }
  }
  // geänderte BV-Bezeichnung (BauDoc) in BauMon und BauKon übernehmen – im jeweiligen Abgleich
  const names = bvNames();
  // BauMon (eigene Datei)
  if (rights.mon) { try { await syncMon({ full, names }); await syncMonPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauMon", e); if (!firstError) firstError = e; } }
  // BauTer (eigene Datei) – auch für BauMon (Hinweis „Demnächst laut Terminplanung“, nur lesen)
  if (rights.ter || rights.mon) { try { await syncTer({ full, names }); await syncTerPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauTer", e); if (!firstError) firstError = e; } }
  // BauKon (eigene Datei)
  if (rights.kon) { try { await syncKon({ full, names }); await syncKonPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauKon", e); if (!firstError) firstError = e; } }
  outboxCount = (await outboxSafe()).length;
  if (firstError) throw firstError;
}

// BauKon-PDFs (Einteilung) -> <App-Ordner>/BauKon/Einteilung/
async function syncKonPdfs() {
  const list = (await outboxSafe()).filter((o) => o.kon);
  if (!list.length) return;
  const appDir = await od.getAppFolder();
  const dir = await od.ensureFolder(appDir.id, CONFIG.konFolder || "BauKon");
  const pdfDir = await od.ensureFolder(dir.id, "Einteilung");
  for (const o of list) {
    await od.uploadFile(pdfDir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

// BauTer-PDFs (Terminplan) -> <App-Ordner>/BauTer/Terminplan/
async function syncTerPdfs() {
  const list = (await outboxSafe()).filter((o) => o.ter);
  if (!list.length) return;
  const appDir = await od.getAppFolder();
  const dir = await od.ensureFolder(appDir.id, CONFIG.terFolder || "BauTer");
  const pdfDir = await od.ensureFolder(dir.id, "Terminplan");
  for (const o of list) {
    await od.uploadFile(pdfDir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

// BauMon-PDFs (Montageplanung) -> <App-Ordner>/BauMon/Montageplanung/
async function syncMonPdfs() {
  const list = (await outboxSafe()).filter((o) => o.mon);
  if (!list.length) return;
  const appDir = await od.getAppFolder();
  const dir = await od.ensureFolder(appDir.id, CONFIG.monFolder || "BauMon");
  const pdfDir = await od.ensureFolder(dir.id, "Montageplanung");
  for (const o of list) {
    await od.uploadFile(pdfDir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

async function syncBauDoc(full, withContent = true) {
  const st = S.state;
  const root = await od.getRootFolder();
  st.remote.rootId = root.id;
  const dataDir = await od.ensureFolder(root.id, CONFIG.dataFolder);

  for (const id of [...st.remote.pendingFolderDeletes]) {
    await od.deleteItem(id);
    const df = await od.getChild(dataDir.id, dataFileName({ remote: { folderId: id } }));
    if (df) await od.deleteItem(df.id);
    st.remote.pendingFolderDeletes = st.remote.pendingFolderDeletes.filter((x) => x !== id);
  }

  if (full && withContent) await od.primeChildren(dataDir.id);
  if (full) await refreshListing(root, dataDir);
  // persönliche Einstellungen (Signatur, Microsoft-Profil, Favoriten) für jedes Modul
  if (full || S.state.prefs.dirty) await syncPrefs(root, dataDir);
  const outbox = withContent ? await outboxSafe() : [];
  const sel = st.selectedProjectId;
  // ohne BauDoc-Recht: nur neue/geänderte BV (z. B. aus BauMon angelegt) – keine Dokus/Fotos laden
  const targets = !withContent ? allProjects().filter((p) => p.dirty || p.moveTo) : allProjects().filter((p) =>
    p.dirty || p.moveTo || p.pendingDeletes.length || hasUnuploaded(p) ||
    outbox.some((o) => o.projectId === p.id) ||
    p.id === sel || // geöffnetes Bauvorhaben immer aktuell halten (1 kleine Abfrage)
    (full && p.fav && isActive(p)) ||
    (full && !isActive(p) && p.remote.folderId && !p.remote.archiveSnap) // ältere Archiv-BV vervollständigen
  );

  let firstError = null;
  for (const p of targets) {
    try {
      await syncProject(p, root, dataDir, outbox);
    } catch (e) {
      if (e && e.authRequired) throw e;
      console.warn(`Sync ${p.number} fehlgeschlagen`, e);
      if (!firstError) firstError = e;
    }
  }
  // eigene Dokus (nur mit BauDoc-Recht; je Nutzer eigener Ordner unter _Eigene)
  const own = withContent ? ownProject(true) : null;
  if (own && !own.remote.folderId && !(own.docs || []).length && !own.dirty) {
    // noch nichts angelegt: Ordner nur nachsehen (auf anderem Gerät angelegt?), nicht für jeden Nutzer anlegen
    try {
      const par = await od.getChild(root.id, CONFIG.ownFolder || "_Eigene");
      const f = par && par.folder ? await od.getChild(par.id, ownFolderName()) : null;
      if (!f) own.docs = own.docs || [];
    } catch (e) { if (e && e.authRequired) throw e; console.warn("Eigene Dokus", e); }
  }
  if (own && (own.remote.folderId || own.dirty || (own.docs || []).length || own.docs === null) && (full || own.dirty || own.docs === null || own.pendingDeletes.length || hasUnuploaded(own) || outbox.some((o) => o.projectId === own.id) || own.id === sel)) {
    try {
      await syncProject(own, root, dataDir, outbox);
    } catch (e) {
      if (e && e.authRequired) throw e;
      console.warn("Eigene Dokus", e);
      if (!firstError) firstError = e;
    }
  }
  if (full || S.state.mapDirty || (S.state.mapRemove || []).length) await syncMapIndex(dataDir);
  if (withContent && (full || Object.keys(S.state.codeIndexPending || {}).length)) await syncCodeIndex(dataDir);
  return firstError;
}

/* ---------- Grunddaten aller BV: <App-Ordner>/_BV/bauvorhaben.json ----------
   Je BV (Schlüssel = feste OneDrive-ID des BV-Ordners in BauDoc): Nummer, Bauherr, Ort, Kartenposition, Status.
   Übergang: Die BV-Ordner in BauDoc bleiben maßgeblich dafür, welche BV es gibt (ältere App-Versionen lesen
   nur diese). Bauherr/Ort/Position werden je Feld abgeglichen (Dreiwege: lokal, OneDrive, zuletzt gemeinsamer
   Stand) – so gehen Änderungen anderer Geräte nicht verloren. Einträge ohne BV-Ordner werden entfernt. */
const BV_FILE = "bauvorhaben.json";
let bvListOk = false; // BV-Liste in dieser Sitzung vollständig aus OneDrive gelesen
let bvFollowUp = false; // angepasste Bezeichnung muss noch in Ordnername/Datendatei
function bvRecord(p) {
  return {
    number: p.number, client: p.client || "", place: p.place || "",
    geo: geoValid(p) ? { lat: p.geo.lat, lon: p.geo.lon, place: p.geo.place, label: p.geo.label || "" } : null,
    status: isActive(p) ? "active" : "archive",
    // Projektleiter (ab 3.37): Name, Anmeldename (wenn Nutzer der App) und Zeitpunkt der Änderung
    pl: p.pl || "", plMail: p.plMail || "", plAt: Number(p.plAt) || 0,
  };
}
function cleanBvRecord(r) {
  if (!r || typeof r !== "object") return null;
  return {
    ...r, // unbekannte Felder (neuere App-Versionen) bleiben erhalten
    number: String(r.number || ""), client: String(r.client || ""), place: String(r.place || ""),
    geo: cleanGeo(r.geo), status: r.status === "archive" ? "archive" : "active",
    pl: String(r.pl || "").slice(0, 80), plMail: /^[^@\s]{1,80}@[^@\s]{1,120}$/.test(String(r.plMail || "")) ? String(r.plMail).toLowerCase() : "", plAt: Number(r.plAt) || 0,
  };
}
const sameJ = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
async function syncBvIndex(full) {
  const st = S.state;
  if (!st.bvBase || typeof st.bvBase !== "object") st.bvBase = {};
  const base = st.bvBase;
  const local = allProjects().filter((p) => p.remote && p.remote.folderId);
  const localIds = new Set(local.map((p) => p.remote.folderId));
  // geändert: ein BV weicht vom gemeinsamen Stand ab oder ist weggefallen (Ordner gelöscht/ausgelagert)
  const localChanged = local.some((p) => !sameJ(pick(bvRecord(p)), base[p.remote.folderId])) || Object.keys(base).some((fid) => !localIds.has(fid));
  if (!full && !localChanged) return;
  const app = await od.getAppFolder();
  const dir = await od.ensureFolder(app.id, CONFIG.bvFolder || "_BV");
  for (let attempt = 0; attempt < 4; attempt++) {
    const remote = await od.getJson(dir.id, BV_FILE, { ifChanged: !localChanged && st.bvETag ? st.bvETag : null });
    if (remote && remote.unchanged) return;
    const data = remote && remote.data && typeof remote.data === "object" ? remote.data : {};
    const bv = data.bv && typeof data.bv === "object" && !Array.isArray(data.bv) ? { ...data.bv } : {};
    let write = !remote;
    const nb = {}; // neuer gemeinsamer Stand – erst nach erfolgreichem Schreiben übernehmen
    const ids = new Set();
    for (const p of local) {
      const fid = p.remote.folderId;
      ids.add(fid);
      const L = bvRecord(p);
      const R = cleanBvRecord(bv[fid]);
      const B = base[fid] || null;
      if (!R) { const e0 = (st.bvEdits || {})[p.id]; bv[fid] = { ...L, changedAt: (e0 && e0.at) || Date.now(), updatedAt: Date.now() }; nb[fid] = pick(L); write = true; continue; }
      // Bauherr, Ort und Kartenposition: haben beide Seiten seit dem letzten gemeinsamen Stand geändert,
      // gilt die neueste Angabe (Zeitpunkt der Änderung); sonst die geänderte Seite
      const next = { ...R };
      const info = (x) => x ? [x.client, x.place, x.geo] : null;
      const edit = (st.bvEdits || {})[p.id];
      const lAt = edit && edit.snap === bvSnap(p) ? edit.at : 0; // 0 = Änderung kam von außen (z. B. Ordner umbenannt)
      const rAt = Number(R.changedAt) || 0;
      const lChanged = B ? !sameJ(info(L), info(B)) : !!p.dirty || !R.client;
      const rChanged = B ? !sameJ(info(R), info(B)) : !lChanged;
      const takeLocal = lChanged && (!rChanged || lAt >= rAt);
      if (sameJ(info(L), info(R))) { /* gleich */ }
      else if (takeLocal) {
        next.client = L.client; next.place = L.place; next.geo = L.geo || (L.place === R.place ? R.geo : null);
        next.changedAt = lAt || Date.now();
      } else if (R.client) {
        if (L.client !== R.client || L.place !== R.place) {
          setTitleParts(p, R.client, R.place);
          // Ordnername/Datendatei hier ggf. noch mit der älteren Angabe -> beim nächsten Abgleich nachziehen
          if (folderNameFor(p) !== p.remote.baseName) { p.dirty = true; p.rev = (p.rev || 0) + 1; bvFollowUp = true; }
        }
        if (R.geo && R.geo.place === p.place) { if (!sameJ(L.geo, R.geo)) { p.geo = R.geo; st.mapDirty = true; } }
        if (edit) edit.snap = bvSnap(p); // übernommener Stand ist keine eigene Änderung
      }
      // Projektleiter: die neuere Änderung gilt (eigener Zeitstempel, unabhängig von Bauherr/Ort)
      const lPl = Number(p.plAt) || 0, rPl = Number(R.plAt) || 0;
      if (lPl > rPl) { next.pl = p.pl || ""; next.plMail = p.plMail || ""; next.plAt = lPl; }
      else if (rPl > lPl) { p.pl = R.pl; p.plMail = R.plMail; p.plAt = rPl; }
      // Nummer und Status folgen dem BV-Ordner (Übergang: ältere Versionen kennen nur die Ordner)
      next.number = L.number; next.status = L.status;
      if (!sameJ(pickAt(next), pickAt(R))) { next.updatedAt = Date.now(); bv[fid] = next; write = true; }
      nb[fid] = pick(next);
    }
    // Einträge ohne BV-Ordner (gelöscht/ausgelagert) entfernen – nur mit vollständiger BV-Liste
    if (full && bvListOk) {
      for (const fid of Object.keys(bv)) if (!ids.has(fid)) { delete bv[fid]; write = true; }
    }
    const commit = () => { st.bvBase = nb; };
    if (!write) { st.bvETag = remote && remote.eTag; commit(); return; }
    const res = await od.putJson(dir.id, BV_FILE, {
      ...data, format: "stahlwork-bv", version: 1, savedAt: new Date().toISOString(),
      hinweis: "Grunddaten aller Bauvorhaben (Nummer, Bauherr, Ort, Kartenposition, Status, Projektleiter). Schlüssel = ID des BV-Ordners in BauDoc.",
      bv,
    }, remote ? remote.eTag : null);
    if (res.conflict) continue; // anderes Gerät war schneller -> neu lesen und zusammenführen
    st.bvETag = res.eTag;
    commit();
    return;
  }
  throw new Error("Bauvorhaben-Liste: gleichzeitige Änderung – wird erneut versucht");
}
// nur die abgeglichenen Felder (ohne updatedAt und unbekannte Felder)
function pick(r) { return r ? { number: r.number, client: r.client, place: r.place, geo: r.geo || null, status: r.status, pl: r.pl || "", plMail: r.plMail || "", plAt: Number(r.plAt) || 0 } : null; }
// geänderte Felder inkl. Zeitpunkt (für den Vergleich, ob geschrieben werden muss)
const pickAt = (r) => ({ ...pick(r), changedAt: r.changedAt || 0 });

/* Kartenpositionen aller BV in einer kleinen Datei, damit auch nicht geladene
   BV auf der Karte erscheinen */
async function syncMapIndex(dataDir) {
  const cache = S.state.mapIdx && S.state.mapIdx.eTag && S.state.mapIdx.bv ? S.state.mapIdx : null;
  let remote = await od.getJson(dataDir.id, MAP_INDEX, { ifChanged: cache ? cache.eTag : null });
  if (remote && remote.unchanged) remote = { data: { bv: cache.bv }, eTag: cache.eTag };
  const idx = (remote && remote.data && typeof remote.data === "object" && remote.data.bv) ? { ...remote.data.bv } : {};
  let changed = !remote;
  // ausgelagerte BV aus der Karte entfernen
  for (const fid of S.state.mapRemove || []) if (idx[fid]) { delete idx[fid]; changed = true; }
  S.state.mapRemove = [];
  for (const p of allProjects()) {
    const fid = p.remote && p.remote.folderId;
    if (!fid) continue;
    const raw = idx[fid] && typeof idx[fid] === "object" ? idx[fid] : {};
    const e = cleanGeo(raw);
    const next = { ...raw };
    // Kartenposition
    if (geoValid(p)) {
      next.lat = p.geo.lat; next.lon = p.geo.lon; next.place = p.geo.place; next.label = p.geo.label || "";
    } else if (e && e.place === p.place) {
      p.geo = e; // Position aus der Übersicht übernehmen
    }
    // Anzahl Dokus + letzte Doku
    const sum = projectSummary(p);
    if (sum) { next.docs = sum.docs; next.last = sum.last; }
    else if (Number.isInteger(raw.docs)) p.summary = { docs: raw.docs, last: typeof raw.last === "string" ? raw.last : null };
    if (JSON.stringify(next) !== JSON.stringify(raw)) { idx[fid] = next; changed = true; }
  }
  let eTag = remote && remote.eTag;
  if (changed) { const r = await od.putJson(dataDir.id, MAP_INDEX, { format: "baudoc-map", version: 1, bv: idx }, null); eTag = r && r.eTag; }
  S.state.mapIdx = eTag ? { eTag, bv: idx } : null;
  S.state.mapDirty = false;
}

/* Prüfcodes archivierter BV: _daten/pruefcodes.json
   Bleibt erhalten, wenn der BV-Ordner aus OneDrive (z. B. auf den Server) verschoben wird. */
async function syncCodeIndex(dataDir) {
  const st = S.state;
  const noPending = !Object.keys(st.codeIndexPending || {}).length;
  const remote = await od.getJson(dataDir.id, CODE_INDEX, { ifChanged: noPending && st.codeIndex && st.codeIndexETag ? st.codeIndexETag : null });
  if (remote && remote.unchanged) return;
  const idx = (remote && remote.data && typeof remote.data.bv === "object" && remote.data.bv) ? { ...remote.data.bv } : {};
  const pending = st.codeIndexPending || {};
  let changed = false;
  for (const [fid, e] of Object.entries(pending)) {
    if (e === null) { if (idx[fid]) { delete idx[fid]; changed = true; } }
    else if (JSON.stringify(idx[fid]) !== JSON.stringify(e)) { idx[fid] = e; changed = true; }
  }
  let eTag = remote && remote.eTag;
  if (changed) { const r = await od.putJson(dataDir.id, CODE_INDEX, { format: "stahlwork-codes", version: 1, bv: idx }, null); eTag = r && r.eTag; }
  st.codeIndexETag = eTag || null;
  st.codeIndex = idx;
  st.codeIndexPending = {};
}

/* Favoriten je Nutzer: BauDoc/_daten/nutzer/<anmeldename>.json */
async function syncPrefs(root, dataDir) {
  const acc = od.getAccount();
  if (!acc) return;
  const pr = S.state.prefs;
  // Microsoft-Profil für die automatische Signatur: höchstens alle 12 Stunden neu holen
  if (!pr.profileAt || Date.now() - pr.profileAt > 12 * 3600e3 || pr.profileFor !== acc.username) {
    try {
      const me = await od.getMyProfile();
      pr.profile = { name: [me.givenName, me.surname].filter(Boolean).join(" ") || me.displayName || "", job: me.jobTitle || "",
        phone: (me.businessPhones || [])[0] || "", mobile: me.mobilePhone || "", fax: me.faxNumber || "", mail: me.mail || me.userPrincipalName || "" };
      pr.profileAt = Date.now(); pr.profileFor = acc.username;
    } catch (e) { console.warn("Profil", e && e.message); }
  }
  const folder = await od.ensureFolder(dataDir.id, CONFIG.usersFolder);
  const name = sanitizeName(String(acc.username || acc.homeAccountId || "nutzer").toLowerCase()) + ".json";
  let remote = await od.getJson(folder.id, name, { ifChanged: !pr.dirty ? pr.remoteETag : null });
  if (remote && remote.unchanged) return; // seit dem letzten Abgleich unverändert, lokal nichts Neues
  if (remote) pr.remoteETag = remote.eTag;

  // Umzug aus dem alten Ordner BauDoc/_Nutzer (bis Version 2.8)
  const legacyDir = await od.getChild(root.id, CONFIG.legacyUsersFolder);
  if (legacyDir) {
    const legacy = await od.getJson(legacyDir.id, name);
    if (legacy) {
      if (!remote) {
        await od.putJson(folder.id, name, legacy.data, null);
        remote = await od.getJson(folder.id, name);
      }
      await od.deleteItem(legacy.id);
    }
    if (!(await od.listChildren(legacyDir.id)).length) await od.deleteItem(legacyDir.id);
  }
  const remoteAt = (remote && remote.data && remote.data.favUpdatedAt) || 0;
  // E-Mail-Signatur: neuere Fassung gewinnt
  const rd = (remote && remote.data) || {};
  if ((rd.sigUpdatedAt || 0) > (pr.sigUpdatedAt || 0)) { pr.mailSignature = rd.mailSignature || ""; pr.sigUpdatedAt = rd.sigUpdatedAt; }
  const sigNewer = (pr.sigUpdatedAt || 0) > (rd.sigUpdatedAt || 0);

  if (remote && remoteAt > (pr.favUpdatedAt || 0)) {
    const favs = new Set(remote.data.favorites || []);
    for (const p of allProjects()) {
      const was = p.fav;
      p.fav = favs.has(p.number);
      if (was && !p.fav) { try { await freeLocal(p); } catch (e) { console.warn(e); } }
    }
    pr.favUpdatedAt = remoteAt;
    pr.dirty = false;
    if (!sigNewer) return;
  }
  if (!remote || pr.dirty || sigNewer) {
    const rev = pr.rev;
    if (!pr.favUpdatedAt) pr.favUpdatedAt = Date.now();
    const put = await od.putJson(folder.id, name, {
      format: "baudoc-user",
      user: acc.username || "",
      favorites: allProjects().filter((p) => p.fav).map((p) => p.number).sort(),
      favUpdatedAt: pr.favUpdatedAt,
      mailSignature: pr.mailSignature || "",
      sigUpdatedAt: pr.sigUpdatedAt || 0,
    }, null);
    if (put && put.eTag) pr.remoteETag = put.eTag;
    if (pr.rev === rev) pr.dirty = false;
  }
}

async function ensureArchive(root) {
  return od.ensureFolder(root.id, CONFIG.archiveFolder);
}

function folderNameFor(p) {
  if (p.own) return ownFolderName();
  return sanitizeName(projectLabel(p));
}
function ownFolderName() {
  const a = od.getAccount();
  return sanitizeName(String((a && a.username) || "Unbekannt").toLowerCase());
}
// Ordner der eigenen Dokus: <BauDoc>/_Eigene/<Anmeldename>; liegt er nicht (mehr) unter der gemerkten ID,
// wird neu zugeordnet (Dokus/Fotos werden dann wieder hochgeladen – wie bei einem gelöschten BV-Ordner)
async function ensureOwnFolder(p, root) {
  const parent = await od.ensureFolder(root.id, CONFIG.ownFolder || "_Eigene");
  const f = await od.ensureFolder(parent.id, ownFolderName());
  if (p.remote.folderId === f.id) return;
  if (p.remote.folderId) {
    for (const d of p.docs || []) {
      d.remote = {};
      for (const img of filesOfDoc(d)) delete img.rid;
    }
    p.pendingDeletes = [];
    p.dirty = true;
  }
  p.remote = { folderId: f.id, baseName: f.name, etag: null };
}

/* Liste aller Bauvorhaben aus OneDrive (nur Ordnernamen) */
async function refreshListing(root, dataDir) {
  const st = S.state;
  const kids = await od.listChildren(root.id);
  od.primeFrom(root.id, kids);
  const arch = kids.find((k) => k.folder && k.name === CONFIG.archiveFolder);
  const archKids = arch ? await od.listChildren(arch.id) : [];

  const found = [];
  const collect = (list, loc) => {
    for (const k of list) {
      const m = k.folder && k.name.match(FOLDER_RE);
      if (m) found.push({ item: k, number: m[1], title: (m[2] || "").trim(), loc });
    }
  };
  collect(kids, "active");
  collect(archKids, "archive");
  const foundIds = new Set(found.map((f) => f.item.id));
  // Schutz: OneDrive liefert plötzlich keinen einzigen BV-Ordner, obwohl das Gerät viele kennt
  // (z. B. falscher/neu angelegter Ordner) -> nichts löschen, Abgleich abbrechen
  if (!found.length && allProjects().filter((p) => p.remote && p.remote.folderId).length >= 3) {
    bvListOk = false;
    throw new Error("In OneDrive wurden keine Bauvorhaben gefunden – Abgleich zur Sicherheit abgebrochen. Bitte Ablage in den Einstellungen prüfen.");
  }

  for (const f of found) {
    let p = allProjects().find((x) => x.remote && x.remote.folderId === f.item.id) || findByNumber(f.number);
    if (!p) {
      p = {
        id: uniqueProjectId(f.number), number: f.number, title: f.title, fav: false,
        docs: null, deletedDocs: [], pendingDeletes: [], moveTo: null,
        remote: { folderId: f.item.id, baseName: f.item.name, etag: null },
        updatedAt: 0, rev: 0, dirty: false,
      };
      normalizeProject(p);
      (f.loc === "archive" ? st.archivedProjects : st.projects).push(p);
      continue;
    }
    if (p.remote.folderId !== f.item.id) {
      if (p.remote.folderId && foundIds.has(p.remote.folderId)) {
        // zwei Ordner mit derselben BV-Nummer (zwei Geräte haben gleichzeitig angelegt):
        // alle Geräte einigen sich auf denselben Ordner (kleinste ID); ein leerer zweiter Ordner wird entfernt
        const canon = [p.remote.folderId, f.item.id].sort()[0];
        const hasDocs = (p.docs || []).some((d) => d.remote && d.remote.folderId);
        if (canon === f.item.id && !hasDocs && f.loc === (isActive(p) ? "active" : "archive")) {
          const old = p.remote.folderId;
          p.remote = { folderId: f.item.id, baseName: f.item.name, etag: null };
          try {
            if (!(await od.listChildren(old)).length) {
              await od.deleteItem(old);
              const df = await od.getChild(dataDir.id, dataFileName({ remote: { folderId: old } }));
              if (df) await od.deleteItem(df.id);
            }
          } catch (e) { console.warn("doppelter Ordner", e); }
        }
        continue;
      }
      p.remote = { folderId: f.item.id, baseName: f.item.name, etag: null };
    }
    if (p.remote.baseName !== f.item.name && !p.dirty) {
      p.remote.baseName = f.item.name;
      if (p.docs === null) { p.number = f.number; p.title = f.title; delete p.client; delete p.place; normalizeProject(p); }
      else if (p.number !== f.number && !findByNumber(f.number)) p.number = f.number; // auf anderem Gerät umnummeriert
    }
    const loc = isActive(p) ? "active" : "archive";
    if (!p.moveTo && loc !== f.loc) moveLocal(p, f.loc);
  }

  // Ordner in OneDrive gelöscht?
  for (const p of allProjects()) {
    if (!p.remote.folderId || foundIds.has(p.remote.folderId)) continue;
    if (p.dirty || hasUnuploaded(p)) {
      // Lokale Änderungen vorhanden -> neu anlegen statt löschen
      p.remote = {};
      for (const d of p.docs || []) {
        d.remote = {};
        for (const img of filesOfDoc(d)) delete img.rid;
      }
      p.dirty = true;
    } else {
      if (!isActive(p)) await forgetMovedArchive(p, dataDir);
      await removeProjectLocal(p);
    }
  }
  bvListOk = true;
}

// Zurückgeholter Ordner: Doku-Ordner und Fotos über ihre Namen neu zuordnen
// (beim Kopieren vom Server bekommen alle Dateien in OneDrive neue IDs)
async function relinkArchive(folderId, proj) {
  const data = JSON.parse(JSON.stringify(proj));
  const kids = (await od.listChildren(folderId)).filter((k) => k.folder);
  for (const d of data.docs) {
    const r = d.remote || {};
    const f = kids.find((k) => k.name === r.baseName);
    if (!f) { d.remote = { folderId: null, baseName: null, bilderId: null }; continue; }
    const bilder = (await od.listChildren(f.id)).find((k) => k.folder && k.name === "Bilder");
    d.remote = { folderId: f.id, baseName: f.name, bilderId: bilder ? bilder.id : null };
    const files = bilder ? await od.listChildren(bilder.id) : [];
    const byName = new Map(files.filter((x) => x.file).map((x) => [x.name, x.id]));
    for (const e of d.entries || []) {
      for (const i of e.images || []) {
        i.rid = byName.get(imageFileName(i)) || byName.get(`${i.id}.jpg`) || null;
        if (i.orig && i.orig.id) i.orig.rid = byName.get(`${i.orig.id}.jpg`) || null;
      }
    }
    if (anlagenOfDoc(d).length) {
      const af = (await od.listChildren(f.id)).find((k) => k.folder && k.name === ANL_FOLDER);
      if (af) d.remote.anlagenId = af.id;
      const aFiles = af ? await od.listChildren(af.id) : [];
      const aByName = new Map(aFiles.filter((x) => x.file).map((x) => [x.name, x.id]));
      for (const a of anlagenOfDoc(d)) {
        a.rid = aByName.get(anlageFileName(a)) || null;
        if (a.mkf && a.mkf.id) a.mkf.rid = aByName.get(anlageFileName(a, true)) || null;
      }
    }
  }
  return data;
}

// Archiviertes BV wurde aus OneDrive verschoben (z. B. auf den Server):
// Prüfcodes behalten, Datendatei und Karteneintrag aufräumen
async function forgetMovedArchive(p, dataDir) {
  const st = S.state;
  const fid = p.remote.folderId;
  const known = (st.codeIndexPending || {})[fid] || (st.codeIndex || {})[fid];
  const entry = Array.isArray(p.docs) ? codeEntry(p) : known;
  if (entry) {
    st.codeIndexPending = { ...(st.codeIndexPending || {}), [fid]: { ...entry, gone: new Date().toISOString() } };
  }
  try {
    const df = await od.getChild(dataDir.id, dataFileName(p));
    if (df) await od.deleteItemIn(df.id, dataDir.id);
  } catch (e) { console.warn("Datendatei aufräumen", e); }
  st.mapRemove = [...(st.mapRemove || []), fid];
}

async function syncProject(p, root, dataDir, outbox) {
  // 1) Projektordner
  if (p.own) await ensureOwnFolder(p, root);
  if (!p.remote.folderId) {
    const parent = isActive(p) ? root : await ensureArchive(root);
    const existing = (await od.listChildren(parent.id)).find((k) => {
      const m = k.folder && k.name.match(FOLDER_RE);
      return m && m[1] === p.number;
    });
    const f = existing || (await od.createFolder(parent.id, folderNameFor(p), "fail"));
    p.remote = { folderId: f.id, baseName: f.name, etag: null };
    p.moveTo = null;
  }

  // 2) Archivieren / Wiederherstellen
  if (p.moveTo) {
    const parent = p.moveTo === "archive" ? await ensureArchive(root) : root;
    await od.moveItem(p.remote.folderId, parent.id);
    if (p.moveTo === "active") {
      const af = await od.getChild(p.remote.folderId, ARCHIVE_FILE);
      if (af) await od.deleteItemIn(af.id, p.remote.folderId);
      p.remote.archiveSnap = null;
      S.state.codeIndexPending = { ...(S.state.codeIndexPending || {}), [p.remote.folderId]: null };
    }
    p.moveTo = null;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    // 3) Stand aus OneDrive holen und zusammenführen
    // unverändert seit dem letzten Abgleich (gleiches Änderungskennzeichen, keine lokale Änderung): nichts laden
    let remote = await od.getJson(dataDir.id, dataFileName(p), { ifChanged: !p.dirty && p.docs !== null && p.remote.etag ? p.remote.etag : null });
    const same = !!(remote && remote.unchanged);
    let legacy = null;
    if (!remote) {
      // bis Version 2.8 lag die Datei als baudoc.json im BV-Ordner -> umziehen
      legacy = await od.getJson(p.remote.folderId, LEGACY_PROJECT_FILE);
      if (legacy) remote = { data: legacy.data, eTag: legacy.eTag, id: null };
    }
    if (!remote) {
      // Ordner z. B. vom Server zurückgeholt: alle Daten stehen in Stahlwork-Daten.json
      const arc = await od.getJson(p.remote.folderId, ARCHIVE_FILE);
      const a = arc && arc.data;
      if (a && a.format === "stahlwork-bv-archiv" && a.project && Array.isArray(a.project.docs)) {
        remote = { data: await relinkArchive(p.remote.folderId, a.project), eTag: null, id: null, restored: true };
        if (a.folderId && a.folderId !== p.remote.folderId) {
          S.state.codeIndexPending = { ...(S.state.codeIndexPending || {}), [a.folderId]: null }; // alter Eintrag "ausgelagert"
        }
        if (p.docs !== null && !p.docs.length) p.docs = null; // leeren Stand durch die Archivdaten ersetzen
      }
    }
    if (!same && remote && (remote.restored || remote.eTag !== p.remote.etag)) {
      if (p.docs === null) adoptRemote(p, remote.data);
      else await mergeRemote(p, remote.data);
    }
    if (p.docs === null) p.docs = [];

    // 4) Ordnername an Bezeichnung anpassen
    const want = folderNameFor(p);
    if (!p.own && want !== p.remote.baseName) {
      await od.renameItem(p.remote.folderId, want);
      p.remote.baseName = want;
    }

    // 5) Doku-Ordner + Bilder
    for (const d of p.docs) await syncDoc(p, d);

    // 6) Gelöschtes in OneDrive entfernen (-> Papierkorb)
    for (const job of [...p.pendingDeletes]) {
      if (typeof job === "string") await od.deleteItem(job); // ältere Version (lokal erzeugt)
      else if (job && job.id && job.parent) await od.deleteItemIn(job.id, job.parent);
      p.pendingDeletes = p.pendingDeletes.filter((x) => x !== job);
    }

    // 7) PDFs ablegen
    for (const o of outbox.filter((x) => x.projectId === p.id && !x.done)) {
      const d = p.docs.find((x) => x.id === o.docId);
      if (d) {
        await syncDoc(p, d, true, true);
        await od.uploadFile(d.remote.folderId, o.name, o.blob, "application/pdf");
      }
      await db.outboxDelete(o.id);
      o.done = true;
      outboxCount = Math.max(0, outboxCount - 1);
    }

    // 8) Datendatei in _daten schreiben (nur wenn sich etwas geändert hat oder umgezogen wird)
    const rev = p.rev;
    const json = serialize(p);
    if (same && !p.dirty) {
      // nichts zu tun – Stand in OneDrive ist der zuletzt gesehene
    } else if (!remote || legacy || remote.restored || JSON.stringify(remote.data) !== JSON.stringify(json)) {
      const res = await od.putJson(dataDir.id, dataFileName(p), json, remote && !legacy && !remote.restored ? remote.eTag : null);
      if (res.conflict) continue; // zwischenzeitlich von anderem Gerät geändert -> nochmal
      p.remote.etag = res.eTag;
      if (legacy) await od.deleteItem(legacy.id); // alte baudoc.json aus dem BV-Ordner entfernen
    } else {
      p.remote.etag = remote.eTag;
    }
    // Archiv: alle Daten zusätzlich in den BV-Ordner + Prüfcodes merken
    if (!isActive(p)) {
      const fp = fingerprint(JSON.stringify(json));
      if (p.remote.archiveSnap !== fp) {
        await od.putJson(p.remote.folderId, ARCHIVE_FILE, {
          format: "stahlwork-bv-archiv", version: 1, savedAt: new Date().toISOString(), folderId: p.remote.folderId,
          hinweis: "Alle Daten dieses Bauvorhabens aus Stahlwork (Texte, Unterschriften, Prüfcodes). PDFs und Bilder liegen in den Unterordnern.",
          project: json,
        }, null);
        p.remote.archiveSnap = fp;
      }
      const e = codeEntry(p);
      if (JSON.stringify((S.state.codeIndex || {})[p.remote.folderId]) !== JSON.stringify(e)) {
        S.state.codeIndexPending = { ...(S.state.codeIndexPending || {}), [p.remote.folderId]: e };
      }
    }
    if (p.rev === rev) p.dirty = false;
    const sum = projectSummary(p);
    if (sum && JSON.stringify(sum) !== JSON.stringify(p.summary || null)) { p.summary = sum; if (!p.own) S.state.mapDirty = true; }

    // 9) Speicher auf dem Gerät
    await applyCachePolicy(p);
    return;
  }
  throw new Error(`${p.own ? "Eigene Dokus" : "Bauvorhaben " + p.number}: gleichzeitige Änderung – wird erneut versucht`);
}

// PDF-Anlagen liegen im Doku-Ordner unter „Anlagen“, Dateiname „<Kennung> <Originalname>.pdf“ (eindeutig, lesbar)
export const ANL_FOLDER = "Anlagen";
// Fotos in „Bilder“: „<Kennung>.jpg“; markierte Fotos „<Kennung> markiert.jpg“.
// Das Original eines markierten Fotos liegt daneben als normales Foto (für spätere Änderungen der Markierungen).
export function imageFileName(img) { return img.orig && img.orig.id ? `${img.id} markiert.jpg` : `${img.id}.jpg`; }
export function anlageFileName(a, marked = false) {
  const stem = sanitizeName(String(a.name || "Anlage").replace(/\.pdf$/i, "")).slice(0, 80) || "Anlage";
  return `${a.id} ${stem}${marked ? " markiert" : ""}.pdf`;
}

export function docFolderName(d) {
  const dt = new Date(d.date);
  return sanitizeName(`${isNaN(dt) ? "" : isoDay(dt) + " "}${d.title || "Dokumentation"}`);
}

const verifiedIds = new Set(); // in dieser Sitzung geprüfte Ordner

async function verifyDocFolders(p, d) {
  const r = d.remote || {};
  if (r.folderId && !verifiedIds.has(r.folderId)) {
    if (await od.isChildOf(r.folderId, p.remote.folderId)) verifiedIds.add(r.folderId);
    else { console.warn("Doku-Ordner gehört nicht zum BV – wird neu angelegt", d.id); d.remote = {}; return; }
  }
  if (r.bilderId && !verifiedIds.has(r.bilderId)) {
    if (await od.isChildOf(r.bilderId, r.folderId)) verifiedIds.add(r.bilderId);
    else d.remote.bilderId = null;
  }
  if (r.anlagenId && !verifiedIds.has(r.anlagenId)) {
    if (await od.isChildOf(r.anlagenId, r.folderId)) verifiedIds.add(r.anlagenId);
    else d.remote.anlagenId = null;
  }

}

async function syncDoc(p, d, retry = true, write = false) {
  if (!d.remote) d.remote = {};
  const want = docFolderName(d);
  // nichts zu schreiben (Ordner da, Name passt, keine neuen Fotos, kein PDF): keine Anfrage
  if (!write && d.remote.folderId && d.remote.baseName === want && !filesOfDoc(d).some((i) => !i.rid && !i.missing)) return;
  await verifyDocFolders(p, d);
  try {
    if (!d.remote.folderId) {
      const f = await od.createFolder(p.remote.folderId, want, "rename");
      d.remote = { folderId: f.id, baseName: want, bilderId: null, anlagenId: null };
      verifiedIds.add(f.id);
    } else if (d.remote.baseName !== want) {
      await od.renameItem(d.remote.folderId, want);
      d.remote.baseName = want;
    }

    // PDF-Anlagen: Unterordner „Anlagen“ im Doku-Ordner
    // dazu die markierte Fassung („… markiert.pdf“), falls die Anlage markiert ist
    const aTodo = [];
    for (const a of anlagenOfDoc(d)) {
      if (!a.rid && !a.missing) aTodo.push({ f: a, a, marked: false });
      if (a.mkf && a.mkf.id && !a.mkf.rid && !a.mkf.missing) aTodo.push({ f: a.mkf, a, marked: true });
    }
    if (aTodo.length && !d.remote.anlagenId) {
      const af = await od.ensureFolder(d.remote.folderId, ANL_FOLDER);
      d.remote.anlagenId = af.id;
      verifiedIds.add(af.id);
    }
    for (const { f, a, marked } of aTodo) {
      const rec = await db.imgGet(f.id);
      if (!rec || !rec.archive) { f.missing = true; continue; }
      const item = await od.uploadFile(d.remote.anlagenId, anlageFileName(a, marked), rec.archive, "application/pdf");
      f.rid = item.id;
      setStatus("syncing");
    }

    // Fotos und Originale markierter Fotos: beide in „Bilder“ (Name zeigt, was markiert ist)
    const todo = [...imagesOfDoc(d), ...origsOfDoc(d)].filter((i) => !i.rid && !i.missing);
    if (!todo.length) return;
    if (!d.remote.bilderId) {
      const b = await od.ensureFolder(d.remote.folderId, "Bilder");
      d.remote.bilderId = b.id;
      verifiedIds.add(b.id);
    }
    for (const img of todo) {
      const rec = await db.imgGet(img.id);
      if (!rec || !rec.archive) { img.missing = true; continue; }
      const item = await od.uploadFile(d.remote.bilderId, imageFileName(img), rec.archive, "image/jpeg");
      img.rid = item.id;
      setStatus("syncing");
    }
  } catch (e) {
    if (retry && e && e.status === 404) {
      d.remote = {};
      return syncDoc(p, d, false);
    }
    throw e;
  }
}

/* ---------- Format von baudoc.json ---------- */
// Felder, die eine neuere App-Version kennt, diese aber nicht: unverändert weitergeben statt verwerfen –
// sonst würde ein noch nicht neu geladenes Gerät beim Abgleich neue Angaben (z. B. „nicht im PDF“) entfernen.
const EXTRA_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const DOC_KNOWN = new Set(["id", "title", "date", "updatedAt", "metaAt", "protocol", "pdfCodes", "deletedEntries", "deletedAtt", "remote", "entries"]);
const ENTRY_KNOWN = new Set(["id", "description", "updatedAt", "images", "anlage"]);
const ANL_KNOWN = new Set(["id", "rid", "name", "pages", "size", "mk", "mkf"]);
const IMG_KNOWN = new Set(["id", "rid", "orig", "mk"]);
function extraFields(o, known) {
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(o || {})) {
    if (known.has(k) || n >= 20 || !EXTRA_KEY.test(k) || v === undefined || typeof v === "function") continue;
    let size = 0;
    try { size = JSON.stringify(v).length; } catch { continue; }
    if (size > 8000) continue;
    out[k] = v; n++;
  }
  return out;
}

function serialize(p) {
  return {
    format: "baudoc-project",
    version: 2,
    number: p.number,
    title: p.title,
    client: p.client || "",
    place: p.place || "",
    geo: p.geo || null,
    updatedAt: p.updatedAt || 0,
    deletedDocs: p.deletedDocs || [],
    docs: (p.docs || []).map((d) => ({
      ...extraFields(d, DOC_KNOWN),
      id: d.id,
      title: d.title,
      date: d.date,
      updatedAt: d.updatedAt || 0,
      metaAt: d.metaAt || 0,
      protocol: d.protocol || null,
      pdfCodes: d.pdfCodes || [],
      deletedEntries: d.deletedEntries || [],
      deletedAtt: d.deletedAtt || [],
      remote: {
        folderId: d.remote?.folderId || null,
        baseName: d.remote?.baseName || null,
        bilderId: d.remote?.bilderId || null,
        ...(d.remote?.anlagenId ? { anlagenId: d.remote.anlagenId } : {}),
      },
      entries: (d.entries || []).map((e) => ({
        ...extraFields(e, ENTRY_KNOWN),
        id: e.id,
        description: e.description || "",
        updatedAt: e.updatedAt || 0,
        images: (e.images || []).map((i) => ({ ...extraFields(i, IMG_KNOWN), id: i.id, rid: i.rid || null,
          ...(i.orig && i.orig.id ? { orig: { id: i.orig.id, rid: i.orig.rid || null }, mk: Array.isArray(i.mk) ? i.mk : [] } : {}) })),
        ...(e.anlage && e.anlage.id ? { anlage: {
          ...extraFields(e.anlage, ANL_KNOWN), id: e.anlage.id, rid: e.anlage.rid || null,
          name: String(e.anlage.name || "Anlage.pdf"), pages: e.anlage.pages || 0, size: e.anlage.size || 0,
          ...(e.anlage.mk && typeof e.anlage.mk === "object" && Object.keys(e.anlage.mk).length ? { mk: e.anlage.mk } : {}),
          ...(e.anlage.mkf && e.anlage.mkf.id ? { mkf: { id: e.anlage.mkf.id, rid: e.anlage.mkf.rid || null } } : {}),
        } } : {}),
      })),
    })),
  };
}

function cleanDoc(d) {
  const c = JSON.parse(JSON.stringify(d));
  c.remote = c.remote || {};
  for (const e of c.entries || []) {
    for (const i of e.images || []) {
      if (!i.rid) delete i.rid;
      if (i.orig && !i.orig.rid) delete i.orig.rid;
      if (i.orig && !i.orig.id) { delete i.orig; delete i.mk; }
    }
    if (e.anlage && !e.anlage.rid) delete e.anlage.rid;
    if (e.anlage && e.anlage.mkf && !e.anlage.mkf.id) delete e.anlage.mkf;
    if (e.anlage && e.anlage.mkf && !e.anlage.mkf.rid) delete e.anlage.mkf.rid;
  }
  return c;
}

function adoptTitle(p, r) {
  if (r.geo !== undefined) p.geo = cleanGeo(r.geo);
  if (r.number && /^\d{5}$/.test(r.number)) p.number = r.number;
  if (!r.title) return;
  p.title = r.title;
  if (typeof r.client === "string") { p.client = r.client; p.place = r.place || ""; }
  else { delete p.client; delete p.place; } // wird aus title abgeleitet
}

function adoptRemote(p, r) {
  adoptTitle(p, r);
  p.updatedAt = r.updatedAt || 0;
  p.deletedDocs = r.deletedDocs || [];
  p.docs = (r.docs || []).map(cleanDoc);
  normalizeProject(p);
}

// Zusammenführen auf Ebene der Dokumentationen: neuere Version gewinnt
/* ---------- Zusammenführen einer Doku (beide Seiten haben sie geändert) ----------
   - Kopfdaten (Titel, Datum, Protokoll ein/aus): neuere Fassung
   - Einträge: je Eintrag die neuere Fassung; neue Einträge beider Seiten bleiben erhalten;
     gelöschte Einträge bleiben gelöscht (Grabstein)
   - Teilnehmer/Unterschriften: je Person die neuere Fassung, gelöschte bleiben gelöscht
   - PDF-Prüfcodes: alle beider Seiten */
const MERGE_ENTRIES = true;
function mergeTombs(a, b) {
  const m = new Map();
  for (const t of [...(a || []), ...(b || [])]) if (t && t.id && (!m.has(t.id) || m.get(t.id) < t.at)) m.set(t.id, t.at);
  const now = Date.now();
  return [...m].map(([id, at]) => ({ id, at })).filter((t) => now - t.at < TOMBSTONE_MAX_AGE);
}
function mergeList(lList, rList, tombs, fallbackL, fallbackR, keepRid) {
  const dead = new Map(tombs.map((t) => [t.id, t.at]));
  const rById = new Map((rList || []).map((x) => [x.id, x]));
  const lById = new Map((lList || []).map((x) => [x.id, x]));
  const pick = (id) => {
    const l = lById.get(id), r = rById.get(id);
    let x;
    if (l && r) x = (r.updatedAt || fallbackR) > (l.updatedAt || fallbackL) ? r : l;
    else x = l || r;
    const t = x === l ? (x.updatedAt || fallbackL) : (x.updatedAt || fallbackR);
    if (dead.has(id) && dead.get(id) >= t) return null;
    if (keepRid && l && r) keepRid(x, x === l ? r : l);
    return x;
  };
  // Reihenfolge: OneDrive-Stand, lokale neue Einträge an ihrer Stelle einfügen
  const order = (rList || []).map((x) => x.id);
  let prev = -1;
  for (const x of lList || []) {
    const i = order.indexOf(x.id);
    if (i >= 0) { prev = i; continue; }
    order.splice(prev + 1, 0, x.id);
    prev++;
  }
  const out = order.map(pick).filter(Boolean);
  // Einträge der App haben Zeit-IDs (JJJJMMTT-hhmmss-…): dann nach Entstehung sortieren
  if (out.every((x) => /^\d{8}-\d{6}-/.test(x.id))) out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}
function mergeDoc(ld, rd) {
  const lAt = ld.updatedAt || 0, rAt = rd.updatedAt || 0;
  // Felder einer neueren App-Version auf Doku-Ebene: übernehmen, wenn sie lokal fehlen oder dort neuer sind
  const rNewer = (rd.metaAt || rAt) > (ld.metaAt || lAt);
  for (const [k, v] of Object.entries(extraFields(rd, DOC_KNOWN))) if (!(k in ld) || rNewer) ld[k] = v;
  // Kopfdaten
  if ((rd.metaAt || rAt) > (ld.metaAt || lAt)) {
    ld.title = rd.title; ld.date = rd.date; ld.metaAt = rd.metaAt || rAt;
    if (rd.protocol) { ld.protocol = ld.protocol || {}; ld.protocol.enabled = rd.protocol.enabled; }
  }
  // Einträge (Fotos: OneDrive-IDs der anderen Seite übernehmen, wenn sie fehlen)
  ld.deletedEntries = mergeTombs(ld.deletedEntries, rd.deletedEntries);
  ld.entries = mergeList(ld.entries, rd.entries, ld.deletedEntries, lAt, rAt, (win, other) => {
    const rids = new Map((other.images || []).map((i) => [i.id, i.rid]));
    for (const i of win.images || []) if (!i.rid && rids.get(i.id)) i.rid = rids.get(i.id);
    const orids = new Map((other.images || []).filter((i) => i.orig && i.orig.rid).map((i) => [i.orig.id, i.orig.rid]));
    for (const i of win.images || []) if (i.orig && !i.orig.rid && orids.get(i.orig.id)) i.orig.rid = orids.get(i.orig.id);
    if (win.anlage && other.anlage && win.anlage.id === other.anlage.id && !win.anlage.rid && other.anlage.rid) win.anlage.rid = other.anlage.rid;
    const wm = win.anlage && win.anlage.mkf, om = other.anlage && other.anlage.mkf;
    if (wm && om && wm.id === om.id && !wm.rid && om.rid) wm.rid = om.rid;
  });
  // Protokoll
  if (ld.protocol || rd.protocol) {
    const lp = ld.protocol || {}, rp = rd.protocol || {};
    ld.deletedAtt = mergeTombs(ld.deletedAtt, rd.deletedAtt);
    const attendees = mergeList(lp.attendees || [], rp.attendees || [], ld.deletedAtt, lAt, rAt);
    const out = { ...(rAt > lAt ? rp : lp), ...lp, enabled: (ld.protocol || rp).enabled, attendees };
    for (const k of ["contractor", "client"]) {
      const a = lp[k], b = rp[k];
      out[k] = a && b ? ((b.updatedAt || rAt) > (a.updatedAt || lAt) ? b : a) : a || b || { name: "" };
    }
    ld.protocol = out;
  }
  // PDF-Prüfcodes
  const codes = new Map();
  for (const c of [...(ld.pdfCodes || []), ...(rd.pdfCodes || [])]) if (c && c.code && !codes.has(c.code + c.at)) codes.set(c.code + c.at, c);
  ld.pdfCodes = [...codes.values()].sort((a, b) => a.at - b.at).slice(-30);
  // OneDrive-Ordner der Doku
  ld.remote = ld.remote || {};
  for (const k of ["folderId", "baseName", "bilderId", "anlagenId"]) if (!ld.remote[k] && rd.remote && rd.remote[k]) ld.remote[k] = rd.remote[k];
  ld.updatedAt = Math.max(lAt, rAt);
}

async function mergeRemote(p, r) {
  if ((r.updatedAt || 0) > (p.updatedAt || 0)) {
    adoptTitle(p, r);
    p.updatedAt = r.updatedAt;
  }

  const tomb = new Map();
  for (const t of [...(p.deletedDocs || []), ...(r.deletedDocs || [])]) {
    if (!tomb.has(t.id) || tomb.get(t.id) < t.at) tomb.set(t.id, t.at);
  }
  const now = Date.now();
  p.deletedDocs = [...tomb].map(([id, at]) => ({ id, at })).filter((t) => now - t.at < TOMBSTONE_MAX_AGE);

  const rById = new Map((r.docs || []).map((d) => [d.id, d]));
  const isDeleted = (d) => tomb.has(d.id) && tomb.get(d.id) >= (d.updatedAt || 0);

  for (let i = p.docs.length - 1; i >= 0; i--) {
    const ld = p.docs[i];
    const rd = rById.get(ld.id);
    if (isDeleted(ld)) {
      p.docs.splice(i, 1);
      for (const img of filesOfDoc(ld)) { try { await db.imgDelete(img.id); } catch {} }
      continue;
    }
    if (!rd) continue;
    if (MERGE_ENTRIES) {
      const before = new Set(filesOfDoc(ld).map((x) => x.id));
      mergeDoc(ld, cleanDoc(rd));
      for (const img of filesOfDoc(ld)) before.delete(img.id);
      for (const id of before) { try { await db.imgDelete(id); } catch {} } // Fotos, die nicht mehr vorkommen
    } else if ((rd.updatedAt || 0) > (ld.updatedAt || 0)) {
      // Remote ist neuer -> lokal ersetzen (Objekt bleibt dasselbe)
      const oldRids = new Map(filesOfDoc(ld).map((x) => [x.id, x.rid]));
      const oldIds = new Set(oldRids.keys());
      const oldRemote = ld.remote || {};
      const fresh = cleanDoc(rd);
      for (const k of Object.keys(ld)) delete ld[k];
      Object.assign(ld, fresh);
      ld.remote = { ...oldRemote, ...Object.fromEntries(Object.entries(fresh.remote).filter(([, v]) => v)) };
      for (const img of filesOfDoc(ld)) {
        if (!img.rid && oldRids.get(img.id)) img.rid = oldRids.get(img.id);
        oldIds.delete(img.id);
      }
      for (const id of oldIds) { try { await db.imgDelete(id); } catch {} }
    } else {
      // Lokal ist neuer/gleich -> nur fehlende OneDrive-IDs übernehmen
      const rRids = new Map(filesOfDoc(rd).map((x) => [x.id, x.rid]));
      for (const img of filesOfDoc(ld)) if (!img.rid && rRids.get(img.id)) img.rid = rRids.get(img.id);
      ld.remote = ld.remote || {};
      for (const k of ["folderId", "baseName", "bilderId", "anlagenId"]) {
        if (!ld.remote[k] && rd.remote && rd.remote[k]) ld.remote[k] = rd.remote[k];
      }
    }
  }

  const localIds = new Set(p.docs.map((d) => d.id));
  for (const rd of r.docs || []) {
    if (!localIds.has(rd.id) && !isDeleted(rd)) p.docs.push(cleanDoc(rd));
  }
  normalizeProject(p);
}

/* ---------- Was bleibt auf dem Gerät? ---------- */
/* Fotos auf dem Gerät: überall nur Vorschaubilder (volles Foto beim Antippen, für PDF und ZIP aus OneDrive).
   - noch nicht hochgeladene Fotos (ohne OneDrive-ID) bleiben vollständig, bis sie sicher in OneDrive liegen
   - Favoriten: Vorschaubilder werden vorab geholt (auch ohne Netz sichtbar) – je Abgleich höchstens THUMB_BATCH */
const THUMB_BATCH = 40;
let thumbBudget = THUMB_BATCH;
async function applyCachePolicy(p) {
  // PDF-Anlagen: nach dem Hochladen nur noch in OneDrive (kommen bei Bedarf wieder)
  for (const d of p.docs || []) for (const a of anlagenOfDoc(d)) {
    if (!a.rid) continue;
    try { const rec = await db.imgGet(a.id); if (rec) await db.imgDelete(a.id); } catch (e) { console.warn("Anlage-Cache", a.id, e); }
    if (a.mkf && a.mkf.id && a.mkf.rid) { try { const rec = await db.imgGet(a.mkf.id); if (rec) await db.imgDelete(a.mkf.id); } catch {} }
  }
  // Originale markierter Fotos: werden nur zum erneuten Markieren gebraucht -> nach dem Hochladen nur in OneDrive
  for (const d of p.docs || []) for (const o of origsOfDoc(d)) {
    if (!o.rid) continue;
    try { const rec = await db.imgGet(o.id); if (rec) await db.imgDelete(o.id); } catch (e) { console.warn("Original-Cache", o.id, e); }
  }
  for (const img of imagesOfProject(p)) {
    if (!img.rid) continue; // noch nicht in OneDrive: Original bleibt auf dem Gerät
    try {
      const rec = await db.imgGet(img.id);
      if (rec && rec.archive) {
        const thumb = rec.thumb || (await makeThumb(rec.archive));
        await db.imgPut({ id: img.id, thumb }); // Original liegt in OneDrive -> Platz auf dem Gerät freigeben
      } else if (p.fav && !(rec && rec.thumb) && thumbBudget > 0 && navigator.onLine) {
        thumbBudget--;
        const t = await od.thumbnail(img.rid);
        if (t && t.blob) await db.imgPut({ id: img.id, thumb: t.blob });
      }
    } catch (e) {
      if (e && e.authRequired) throw e;
      console.warn("Bild-Cache", img.id, e);
    }
  }
}

// Favorit entfernt -> Archivbilder (die schon online sind) vom Gerät löschen
export async function freeLocal(p) {
  if (p.fav || !od.isConfigured()) return;
  for (const img of imagesOfProject(p)) {
    if (!img.rid) continue;
    const rec = await db.imgGet(img.id);
    if (rec && rec.archive) {
      const thumb = rec.thumb || (await makeThumb(rec.archive));
      await db.imgPut({ id: img.id, thumb });
    }
  }
}
