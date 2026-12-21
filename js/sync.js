/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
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
   - Die Liste aller Bauvorhaben steht in _BV/bauvorhaben.json (ab 3.38 allein maßgeblich).
   - Favoriten: Inhalt + alle Bilder werden auf dem Gerät gehalten.
   - Andere Bauvorhaben: Inhalt nur beim Öffnen, Bilder nur als
     Vorschau; Archivbilder werden nach dem Hochladen vom Gerät gelöscht.
========================================================= */
import * as od from "./onedrive.js";
import * as db from "./db.js";
import { CONFIG, APP_VERSION } from "./config.js";
import {
  S, saveNow, allProjects, ownProject, findByNumber, isActive, moveLocal, uniqueProjectId, setTitleParts, bvSnap,
  removeProjectLocal, normalizeProject, splitTitle, imagesOfDoc, imagesOfProject, anlagenOfDoc, origsOfDoc, filesOfDoc, filesOfProject,
} from "./store.js";
import { sanitizeName, projectLabel, sleep, isoDay, newId, estArchived } from "./util.js";
import { makeThumb } from "./images.js";
import { cleanGeo, geoValid } from "./geo.js";
import { contentCode } from "./integrity.js";
import { syncMon } from "./baumon.js";
import { syncKon } from "./baukon.js";
import { plFavorites } from "./pl.js";
import { syncTer, canEdit as terCanEdit } from "./bauter.js";
import { syncAusw } from "./bauter-ausw.js";
import { syncTag, pdfDir as tagPdfDir, canWrite as tagCanWrite } from "./bautag.js";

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
  let n = outboxCount + (S.state.remote.pendingFolderDeletes || []).length + (S.state.prefs.dirty ? 1 : 0) + (S.state.mon && (S.state.mon.dirty || (S.state.mon.archDirty || []).length) ? 1 : 0) + (S.state.kon && (S.state.kon.dirty || (S.state.kon.archDirty || []).length) ? 1 : 0) + (S.state.ter && (S.state.ter.dirty || (S.state.ter.archDirty || []).length) && terCanEdit() ? 1 : 0) + (S.state.tag && (S.state.tag.dirty || (S.state.tag.archDirty || []).length) && tagCanWrite() ? 1 : 0) + (S.state.rightsDirty ? 1 : 0);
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
    return JSON.stringify([S.state.projects, S.state.archivedProjects, S.state.selectedProjectId, S.state.mon && S.state.mon.data, S.state.kon && S.state.kon.data, S.state.ter && S.state.ter.data, S.state.tag && S.state.tag.data, S.state.tag && S.state.tag.auszugEtag]);
  } catch { return Math.random().toString(); }
}

export async function run({ full = false } = {}) {
  if (!od.isConfigured()) return setStatus("off");
  if (!od.isSignedIn()) return setStatus("signedout");
  if (!navigator.onLine) return setStatus("offline");
  if (running) { rerun = true; rerunFull = rerunFull || full; return; }

  running = true;
  primeDirs();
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
    else if (e && (e.status === 403 || e.status === 404) && od.getAblage()) setStatus("error", "Zugang wird noch eingerichtet – Eingaben bleiben auf dem Gerät.");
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
   BauTer: ter = lesen, terEdit = bearbeiten (schließt lesen ein). Ältere Versionen kennen ter nicht und lassen es unverändert.
   BauKon (seit 3.42): kon = bearbeiten (wie bisher), konRead = nur lesen. Ältere Versionen zeigen konRead nicht (kein BauKon).
   BauTag – Bautagesbericht (seit 3.46): tag = schreiben (Richtmeister: nur eigene eingeteilte Tage), tagRead = lesen (alle BV, PDF);
   verwalten (alle BV, auch abgeschickte ändern, löschen, PDF) hat, wer BauMon hat. */
export const RIGHT_KEYS = ["doc", "mon", "kon", "ter"];
const RIGHTS_FILE = "rechte.json";
// "3.36.0-beta" < "3.36.1-beta" < "3.40.0" (nur die Zahlen zählen; ab 3.45.8 ohne Zusatz)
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
  // BauMon seit 3.49: mon = bearbeiten (wie bisher), monRead = lesen
  const monEdit = has("mon"), mon = monEdit || has("monRead");
  return { doc: has("doc"), mon, monEdit, kon: has("kon") || has("konRead"), konEdit: has("kon"), ter: has("ter") || has("terEdit"), terEdit: has("terEdit"),
    tag: mon || has("tag") || has("tagRead"), tagWrite: monEdit || has("tag"), tagAdmin: monEdit, admin, owner: !!owner };
}
// irgendein Modul freigeschaltet? (BauTag allein reicht – Reiter Bautagesbericht in BauMon)
export function anyModule(r) { return !!(r && (RIGHT_KEYS.some((k) => r[k]) || r.tag)); }
/* Schutz der Rechte-Datei: Eine Fassung gilt nur, wenn sie vom Besitzer der Ablage gespeichert wurde
   oder von jemandem, der in der vorher gültigen Fassung Admin war. „Gespeichert von“ setzt Microsoft
   (lässt sich nicht fälschen). Ändert jemand anderes die Datei (z. B. direkt in OneDrive), gilt weiter die
   letzte gültige Fassung; Besitzer/Admins stellen sie beim nächsten Abgleich automatisch wieder her.
   Fehlt die Angabe (nicht prüfbar), gilt die Datei wie bisher – es wird niemand ausgesperrt. */
// Änderungen an den Rechten als einzelne Schritte – beim Speichern auf den aktuellen Stand der Datei angewendet,
// damit gleichzeitige Änderungen zweier Admins sich nicht gegenseitig überschreiben
//   { mail, user: { doc, mon, monRead, kon, konRead, ter, terEdit, own } } | { mail, del: true } | { mail, admin: true/false } | { ownerRights: { … } }
//   | { mail, roles: ["GL","PL","ML","RM"] } – Rollen nur als Kennzeichnung (seit 3.42, ohne Einfluss auf die Rechte)
export function applyRightsOps(d, ops) {
  const out = { format: "stahlwork-rechte", version: 1, ...(d || {}), users: { ...((d && d.users) || {}) }, admins: [...((d && d.admins) || [])].map((x) => String(x).toLowerCase()) };
  for (const op of ops || []) {
    if (op && typeof op.minVersion === "string") { if (VER_RE.test(op.minVersion) && verCmp(op.minVersion, out.minVersion) > 0) out.minVersion = op.minVersion; continue; } // nur erhöhen
    if (op && op.ownerRights && typeof op.ownerRights === "object") { out.ownerRights = { ...op.ownerRights }; continue; } // nur der Besitzer (siehe Einstellungen)
    if (op && op.ordner && typeof op.ordner === "object") { out.ordner = Object.fromEntries(od.DIR_KEYS.filter((k) => ID_OK.test(String(op.ordner[k] || ""))).map((k) => [k, String(op.ordner[k])])); continue; }
    if (op && op.freigabe && typeof op.freigabe === "object") { // vom Gerät mit Besitzer-Konto: gesetzte Zugriffe je Person
      out.freigaben = { ...(out.freigaben || {}) };
      for (const [k, v] of Object.entries(op.freigabe)) { const mm = String(k).toLowerCase(); if (typeof v === "string" && v) out.freigaben[mm] = v.slice(0, 400); else delete out.freigaben[mm]; }
      continue;
    }
    const m = String(op.mail || "").toLowerCase();
    if (!m) continue;
    if (op.del) { delete out.users[m]; out.admins = out.admins.filter((x) => x !== m); if (out.roles && out.roles[m]) { out.roles = { ...out.roles }; delete out.roles[m]; } continue; }
    if (Array.isArray(op.roles)) {
      const rs = ROLE_KEYS.filter((k) => op.roles.includes(k));
      out.roles = { ...(out.roles || {}) };
      if (rs.length) out.roles[m] = rs; else delete out.roles[m];
    }
    if (op.user) out.users[m] = { ...(out.users[m] || {}), ...op.user };
    if (op.admin === true && !out.admins.includes(m)) out.admins.push(m);
    if (op.admin === false) out.admins = out.admins.filter((x) => x !== m);
  }
  return out;
}
export const ROLE_KEYS = ["GL", "PL", "ML", "RM"];
const ID_OK = /^[A-Za-z0-9!._-]{1,200}$/;
/* Ordner-Verzeichnis (seit 3.43): Kennungen der Ordner, die einzeln freigegeben werden können –
   damit die App sie auch ohne Freigabe des Hauptordners findet. Pflegt der Besitzer bzw. ein Admin. */
let dirChecked = false;
async function dirMapOp(app, data) {
  if (dirChecked) return null;
  const want = {};
  const f = async (key, parentId, name) => { want[key] = (await od.ensureFolder(parentId, name)).id; return want[key]; };
  await f("bv", app.id, CONFIG.bvFolder || "_BV");
  await f("geraete", app.id, CONFIG.devicesFolder || "_Geraete");
  const doc = await f("doc", app.id, CONFIG.rootFolder);
  const dd = (await od.ensureFolder(doc, CONFIG.dataFolder)).id;
  await f("nutzer", dd, CONFIG.usersFolder);
  await f("mon", app.id, CONFIG.monFolder || "BauMon");
  await f("kon", app.id, CONFIG.konFolder || "BauKon");
  await f("ter", app.id, CONFIG.terFolder || "BauTer");
  await renameOldTag(app.id);
  await f("tag", app.id, CONFIG.tagFolder || "BauTag");
  const cur = data.ordner || {};
  if (od.DIR_KEYS.every((k) => cur[k] === want[k])) { dirChecked = true; return null; }
  return { ordner: want };
}
/* Ordner des Bautagesberichts hieß bis 3.48.3 „Baustelle“ – jetzt „BauTag“. Umbenannt (Kennung bleibt, Freigaben bleiben)
   vom Besitzer bzw. einem Admin mit Zugriff auf den Hauptordner, sonst vom Gerät eines Admins mit Besitzer-Konto. */
const OLD_TAG = "Baustelle";
async function renameOldTag(appId) {
  const name = CONFIG.tagFolder || "BauTag";
  const old = await od.getChild(appId, OLD_TAG);
  if (old && old.folder && !(await od.getChild(appId, name))) await od.renameExact(old.id, name);
}
let tagNameOk = false;
async function renameTagViaOwner() {
  const d = S.state.rightsData, r = S.state.rights || {};
  if (tagNameOk || !od.getAblage() || !od.ownerAccount() || !r.admin || !d || !d.ordner || !d.ordner.tag) return;
  const it = await od.itemById(d.ordner.tag, { owner: true });
  if (it && it.name === OLD_TAG) await od.renameExact(it.id, CONFIG.tagFolder || "BauTag", { owner: true });
  tagNameOk = true;
}
/* Umzug zu einer neuen Ablage (seit 3.43). In rechte.json der alten Ablage steht
     umzug: { state: "sperre" }                         – Umzug läuft: niemand schreibt (Eingaben bleiben auf dem Gerät)
     umzug: { state: "fertig", ziel: { driveId, itemId, rightsId, mapId, owner } } – neue Ablage
   Die Zuordnung alte -> neue OneDrive-Kennung (Datei mapId in der neuen Ablage, { format: "stahlwork-umzug", map })
   wird auf den Stand im Gerät angewendet; Änderungskennzeichen werden verworfen, damit alles frisch gelesen und
   lokale, noch nicht übertragene Eingaben mit dem neuen Stand zusammengeführt werden. Nichts Lokales wird gelöscht.
   Die alte Ablage bleibt unverändert (Sicherung).
   Das Umzugswerkzeug kopiert dazu den App-Ordner, ersetzt in allen .json-Dateien alte durch neue Kennungen,
   benennt BauDoc/_daten/bv-<alte Ordnerkennung>.json entsprechend um und legt die Zuordnung in der neuen Ablage ab. */
function umzugError(msg) { const e = new Error(msg); e.umzug = true; return e; }
const zielOk = (z) => !!(z && typeof z === "object" && [z.driveId, z.itemId, z.rightsId, z.mapId].every((x) => ID_OK.test(String(x || ""))));
const ETAG_KEY = /^(etag|eTag|.*ETag)$/;
export function remapIds(v, map) {
  const has = (k) => Object.prototype.hasOwnProperty.call(map, k);
  const walk = (x) => {
    if (typeof x === "string") return has(x) ? map[x] : x;
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== "object") return x;
    const pr = Object.getPrototypeOf(x);
    if (pr !== Object.prototype && pr !== null) return x; // z. B. Blob, Date
    const o = {};
    for (const [k, y] of Object.entries(x)) o[has(k) ? map[k] : k] = ETAG_KEY.test(k) ? null : walk(y);
    return o;
  };
  return walk(v);
}
async function switchAblage(z) {
  od.needAllScope(); // fremdes OneDrive (auch für den bisherigen Besitzer)
  let f;
  try { f = await od.getJsonById(z.mapId, z.driveId); }
  catch (e) { if (e && e.authRequired) throw e; if (e && (e.status === 403 || e.status === 404)) f = null; else throw e; }
  const map = f && f.data && f.data.format === "stahlwork-umzug" && f.data.map && typeof f.data.map === "object" ? f.data.map : null;
  if (!map) throw umzugError("Die Daten sind umgezogen – der Zugang wird noch eingerichtet. Eingaben bleiben auf dem Gerät.");
  const clean = Object.fromEntries(Object.entries(map).filter(([a, b]) => ID_OK.test(a) && ID_OK.test(String(b))));
  const st = S.state;
  const keep = new Set(["view", "accountId", "deviceId", "deviceReport"]);
  for (const k of Object.keys(st)) if (!keep.has(k)) st[k] = remapIds(st[k], clean);
  st.rightsOwnETag = null;
  st.rightsFileId = z.rightsId;
  st.rightsTampered = null;
  st.deviceReport = null; // in der neuen Ablage neu melden
  od.setAblage({ driveId: z.driveId, itemId: z.itemId, owner: z.owner || "", rightsId: z.rightsId });
  dirChecked = false;
  await saveNow();
  try { await od.writeAblagePointer(od.getAblage()); } catch (e) { console.warn("Merkzettel", e); }
}
/* Zugriffe je Ordner passend zu den Rechten (seit 3.43). Setzen kann sie nur der Besitzer der Ablage – also
   das Gerät des Besitzers oder eines Admins, der das Besitzer-Konto verbunden hat. Was gesetzt ist, steht je
   Person als Kennung in rechte.json („freigaben“); weicht sie vom Soll ab, zeigt die Benutzerliste
   „Freigabe ausstehend“. Zugriffe, die nicht von der App stammen (andere Personen), bleiben unberührt.
   Seit 3.48 generell nur noch Ordner-Freigaben: Der Hauptordner „Stahlwork“ wird niemandem mehr freigegeben (bestehende
   Freigaben werden entfernt, nachdem die Ordner-Freigaben gesetzt sind) – OneDrive-Zugriff = App-Rechte. */
const SHARE_KEYS = ["rechte", "bv", "geraete", "nutzer", "doc", "mon", "kon", "ter", "tag"];
const SHARE_EVERY = 24 * 3600e3;
function shareRolesOf(d, m) {
  const r = rightsFor(d, m, false);
  // eingetragen, alle Module aus (vorübergehend gesperrt): nur die Rechte-Datei lesen – so merkt die App die Freischaltung sofort
  if (!anyModule(r) && !r.admin) return d && d.users && d.users[m] ? { rechte: "read" } : null;
  // Rechte-Datei für alle nur lesen (seit 3.49.1): Admins ändern sie über das Besitzer-Konto – ohne dessen Anmeldung keine Änderung
  const o = { rechte: "read", bv: "write", geraete: "write", nutzer: "write" };
  if (r.doc) o.doc = "write";
  if (r.monEdit) o.mon = "write"; else if (r.mon) o.mon = "read";
  if (r.terEdit) o.ter = "write"; else if (r.ter || r.mon) o.ter = "read"; // BauMon zeigt anstehende Montagen aus BauTer
  if (r.konEdit) o.kon = "write"; else if (r.kon) o.kon = "read";
  if (r.tag) o.tag = "write"; // Baustelle: Berichte (schreiben) bzw. PDFs ablegen (lesen) – was erlaubt ist, regelt die App
  return o;
}
function hashStr(t) { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h.toString(36); }
export function shareSig(d, mail, rightsId) {
  const o = shareRolesOf(d || {}, String(mail || "").toLowerCase());
  if (!o) return "";
  const ord = (d && d.ordner) || {};
  // Ordner „BauTag“ (seit 3.46, bis 3.48.3 „Baustelle“) zählt nur bei Personen mit BauTag mit – für alle anderen bleibt die Kennung gleich
  const keys = SHARE_KEYS.filter((k) => k !== "tag" || o.tag);
  return keys.filter((k) => o[k]).map((k) => k + ":" + o[k][0]).join(",") + "#" + hashStr(keys.map((k) => (k === "rechte" ? rightsId : ord[k]) || "").join("|") + "|o");
}
// Freigabe für diese Person noch nicht (passend) gesetzt?
export function sharePending(d, mail) {
  if (!d || !d.ordner || !S.state.rightsFileId) return false;
  const m = String(mail || "").toLowerCase();
  return shareSig(d, m, S.state.rightsFileId) !== String((d.freigaben || {})[m] || "");
}
async function syncShares() {
  const st = S.state, d = st.rightsData, r = st.rights || {};
  if (!d || !d.ordner || !st.rightsFileId || !r.admin || !od.canManageShares()) return;
  const ab = od.getAblage();
  const me = String((od.getAccount() || {}).username || "").toLowerCase();
  let ownerMail = me;
  if (ab) {
    ownerMail = String(od.ownerAccount().username || "").toLowerCase();
    const key = ab.driveId + "|" + ownerMail;
    if (st.ownerDriveOk !== key) {
      if ((await od.ownerDriveId()) !== ab.driveId) { st.shareErr = { _owner: "Das verbundene Konto ist nicht der Besitzer der Ablage." }; return; }
      st.ownerDriveOk = key;
    }
  }
  const fr = d.freigaben || {};
  const rid = st.rightsFileId;
  const mails = [...new Set([...Object.keys(d.users || {}), ...adminsOf(d), ...Object.keys(fr)].map((x) => String(x).toLowerCase()))].filter((m) => m && m !== ownerMail);
  const full = Date.now() - (st.shareCheckAt || 0) > SHARE_EVERY;
  // fehlgeschlagen: erst nach einer Stunde erneut versuchen (nicht bei jedem Abgleich)
  const prevErr = st.shareErr && Date.now() - (st.shareErrAt || 0) < 3600e3 ? st.shareErr : {};
  const todo = mails.filter((m) => full || (shareSig(d, m, rid) !== String(fr[m] || "") && !prevErr[m]));
  if (!todo.length) { const keepErr = Object.fromEntries(Object.entries(prevErr).filter(([m]) => m !== "_owner" && mails.includes(m))); st.shareErr = Object.keys(keepErr).length ? keepErr : null; return; }
  const roles = {};
  const roleOf = (m) => roles[m] || (roles[m] = shareRolesOf(d, m) || {});
  const failed = {};
  const msg = (e) => String((e && e.message) || e).slice(0, 200);
  const ids = { ...d.ordner, rechte: rid, app: ab ? ab.itemId : (await od.getAppFolder()).id };
  // seit 3.48 immer: nur die Ordner passend zu den Rechten, der Hauptordner selbst wird nicht (mehr) freigegeben.
  // „app“ kommt zuletzt: erst die Ordner freigeben, dann die Freigabe des Hauptordners entfernen
  // seit 3.48.2: OneDrive legt eine Freigabe nicht an, solange die Person den Zugriff schon über den Hauptordner erbt.
  // Daher: 1) Ordner freigeben bzw. anpassen, 2) Hauptordner-Freigabe entfernen, 3) fehlende Ordner-Freigaben nachholen,
  // 4) prüfen – fehlt danach noch etwas, den Hauptordner sofort wieder freigeben (niemand bleibt ausgesperrt).
  const keys = [...SHARE_KEYS];
  let appRemoved = false;
  const lists = {};
  const relist = async (ks) => { for (const k of ks) { if (!ids[k]) continue; try { lists[k] = await od.listPerms(ids[k]); } catch (e) { if (e && e.authRequired) throw e; lists[k] = e; } } };
  await relist([...new Set([...keys, "app", "doc"])]);
  // eine Freigabe, die auch beim übergeordneten Ordner steht, ist geerbt (auch wenn OneDrive es nicht kennzeichnet)
  const above = (k) => (k === "app" ? [] : k === "nutzer" ? ["app", "doc"] : ["app"]);
  const inherited = (k, pid) => above(k).some((a) => Array.isArray(lists[a]) && lists[a].some((p) => p.id === pid));
  const curOf = (k) => (Array.isArray(lists[k]) ? lists[k].filter((p) => !inherited(k, p.id)) : null);
  // gemeinsame Freigabe mehrerer Personen (ältere Versionen, eine Einladung für alle), die für eine davon zu viel erlaubt
  // (entfernt, weniger Rechte, Hauptordner): wird ersetzt – alle darin kommen mit in diesen Abgleich und bekommen ihre eigene Freigabe.
  // Freigaben mit Personen außerhalb der Benutzerliste bleiben unberührt.
  const tooMuch = (k, p) => p.mails.some((m) => { const w = k === "app" ? null : roleOf(m)[k] || null; return !w || (p.role === "write" && w === "read"); });
  for (const k of [...keys, "app"]) for (const p of curOf(k) || []) {
    if (!p.shared || !p.mails.every((m) => mails.includes(m)) || !tooMuch(k, p)) continue;
    for (const m of p.mails) if (!todo.includes(m) && !prevErr[m]) todo.push(m);
  }
  const keepErr = Object.fromEntries(Object.entries(prevErr).filter(([m]) => m !== "_owner" && mails.includes(m) && !todo.includes(m)));
  for (const m of todo) roleOf(m);
  const invite = async (id, ms, role) => {
    try { await od.invitePerms(id, ms, role); }
    catch (e) { if (e && e.authRequired) throw e; for (const m of ms) { try { await od.invitePerms(id, [m], role); } catch (e2) { if (e2 && e2.authRequired) throw e2; failed[m] = msg(e2); } } }
  };
  for (const k of keys) {
    const id = ids[k];
    if (!id) continue;
    let cur = curOf(k);
    if (!cur) { for (const m of todo) failed[m] = msg(lists[k]); continue; }
    for (const p of cur.filter((x) => x.shared)) {
      if (!p.mails.every((m) => todo.includes(m) && !failed[m]) || !tooMuch(k, p)) continue;
      try { await od.deletePerm(id, p.id); cur = cur.filter((x) => x !== p); }
      catch (e) { if (e && e.authRequired) throw e; p.mails.forEach((m) => { failed[m] = msg(e); }); }
    }
    const add = { write: [], read: [] };
    for (const m of todo) {
      const want = roles[m][k] || null;
      // Freigaben mehrerer Personen nie löschen; zählt als vorhanden, wenn sie die gewünschte Stufe hat
      const sharedHit = want && cur.some((p) => p.shared && p.mails.includes(m) && p.role === want);
      const mine = cur.filter((p) => !p.shared && p.mail === m);
      const keep = want ? mine.find((p) => p.role === want) || (sharedHit ? "shared" : null) : null;
      try { for (const p of mine) if (p !== keep) await od.deletePerm(id, p.id); }
      catch (e) { if (e && e.authRequired) throw e; failed[m] = msg(e); continue; }
      if (want && !keep) add[want].push(m);
    }
    for (const role of ["write", "read"]) if (add[role].length) await invite(id, add[role], role);
  }
  // Hauptordner
  const appCur = curOf("app");
  if (appCur && appCur.length) {
    const gone = new Set();
    for (const p of appCur) {
      const ms = p.mails.filter((m) => mails.includes(m)); // nur Personen aus der Benutzerliste
      if (!ms.length || p.mails.length !== ms.length) continue; // fremde Personen in der Freigabe: nicht anfassen
      if (!ms.every((m) => todo.includes(m) && !failed[m])) continue;
      try { await od.deletePerm(ids.app, p.id); appRemoved = true; ms.forEach((m) => gone.add(m)); }
      catch (e) { if (e && e.authRequired) throw e; ms.forEach((m) => { failed[m] = msg(e); }); }
    }
    if (gone.size) {
      // Ordner-Freigaben, die bisher nur geerbt waren, jetzt setzen – und prüfen
      const has = (k, m, want) => { const c = curOf(k) || []; const ok = (p) => p.mails.includes(m) && (p.role === want || p.role === "write"); return c.some(ok) || (k === "nutzer" && (curOf("doc") || []).some(ok)); };
      for (let round = 0; round < 2; round++) {
        await relist([...new Set([...keys, "doc"])]);
        const miss = [];
        for (const m of gone) for (const k of keys) { const want = roles[m] && roles[m][k]; if (want && ids[k] && !has(k, m, want)) miss.push([k, m, want]); }
        if (!miss.length) break;
        if (round === 1) {
          // nicht wirksam: Hauptordner für diese Personen wieder freigeben
          for (const m of new Set(miss.map((x) => x[1]))) { await invite(ids.app, [m], "write"); failed[m] = failed[m] || "Ordner-Freigabe nicht wirksam – Hauptordner bleibt vorerst freigegeben"; }
          break;
        }
        for (const [k, m, want] of miss) await invite(ids[k], [m], want);
      }
    }
  }
  const upd = {};
  for (const m of todo) {
    const sig = shareSig(d, m, rid);
    // fehlgeschlagen: Kennung entfernen, falls sie noch „passt“ – so zeigt die Liste „Freigabe ausstehend“ und es wird erneut versucht
    if (failed[m]) { if (fr[m] && String(fr[m]) === sig) upd[m] = null; continue; }
    if (sig !== String(fr[m] || "")) upd[m] = sig || null;
  }
  const errs = { ...keepErr, ...failed };
  if (Object.keys(failed).length) st.shareErrAt = Date.now();
  st.shareErr = Object.keys(errs).length ? errs : null;
  if (full) st.shareCheckAt = Date.now();
  // Hauptordner-Freigabe entfernt: gleich noch einmal alles prüfen (Ordner-Freigaben, die bisher nur geerbt waren, ergänzen)
  if (appRemoved) { st.shareCheckAt = 0; schedule(3000); }
  if (Object.keys(upd).length) {
    st.rightsOps = [...(st.rightsDirty ? st.rightsOps || [] : []), { freigabe: upd }];
    st.rightsDirty = true;
    await syncRights();
  }
}
// Ordner-Verzeichnis aus dem gespeicherten Stand (nach dem App-Start, vor dem ersten Abgleich)
let dirsPrimed = false;
function primeDirs() {
  if (dirsPrimed) return;
  dirsPrimed = true;
  const d = S.state.rightsData;
  if (d && d.ordner) od.setDirIds(d.ordner);
}
// Kennung der Rechte-Datei merken (Einladungslink, gemeinsame Ablage ohne Freigabe des Hauptordners)
function rememberRightsId(id) {
  const st = S.state;
  if (st.rightsFileId !== id) st.rightsFileId = id;
  const ab = od.getAblage();
  if (ab && ab.rightsId !== id) {
    od.setAblage({ ...ab, rightsId: id });
    od.writeAblagePointer(od.getAblage()).catch((e) => console.warn("Merkzettel", e));
  }
}
export const rolesOf = (d, mail) => { const r = ((d && d.roles) || {})[String(mail || "").toLowerCase()]; return Array.isArray(r) ? ROLE_KEYS.filter((k) => r.includes(k)) : []; };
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
async function syncRights(depth = 0) {
  const st = S.state;
  const me = String((od.getAccount() || {}).username || "").toLowerCase();
  const owner = !od.getAblage();
  const ab = od.getAblage();
  const noShare = () => { st.rights = { doc: false, mon: false, monEdit: false, kon: false, konEdit: false, ter: false, terEdit: false, tag: false, tagWrite: false, tagAdmin: false, admin: false, owner: false, noShare: true, at: Date.now() }; };
  // Hauptordner freigegeben: wie bisher; sonst (nur einzelne Ordner freigegeben) die Rechte-Datei über ihre Kennung
  let app = null;
  try { app = await od.getAppFolder({ fresh: true }); }
  catch (e) {
    if (!(e && (e.status === 403 || e.status === 404) && !owner)) throw e;
    if (!(ab && (ab.rightsId || od.ownerAccount()))) { st.accessDiag = "Hauptordner " + e.status; noShare(); return; }
    od.markNoApp();
  }
  // Gerät mit verbundenem Besitzer-Konto: fehlt dem eigenen Konto (noch) der Zugriff, die Rechte-Datei über das
  // Besitzer-Konto lesen/schreiben – so kann sich das Gerät, das die Zugriffe setzt, nie selbst aussperren
  // (OneDrive meldet fehlenden Zugriff meist als „nicht gefunden“ – 404 zählt daher wie 403)
  let viaOwner = false;
  const readRights = async () => {
    if (app) { st.accessDiag = ""; return od.getJson(app.id, RIGHTS_FILE); }
    let own = "keine Kennung";
    if (ab.rightsId) {
      try { const f = await od.getJsonById(ab.rightsId); if (f) { st.accessDiag = ""; return f; } own = "404"; }
      catch (e) { if (!(e && (e.status === 403 || e.status === 404))) throw e; own = String(e.status); }
    }
    if (!od.ownerAccount()) { st.accessDiag = "eigenes Konto " + own; return undefined; }
    try {
      // über das Besitzer-Konto: über die Kennung, sonst über den Namen im Hauptordner (Kennung veraltet)
      let f = ab.rightsId ? await od.getJsonById(ab.rightsId, ab.driveId, { owner: true }).catch((e) => { if (e && (e.status === 403 || e.status === 404)) return null; throw e; }) : null;
      if (!f) f = await od.getJsonAt(ab.itemId, RIGHTS_FILE, { owner: true });
      st.ownerAuthErr = false;
      st.accessDiag = "eigenes Konto " + own + " · Besitzer-Konto " + (f ? "ok" : "404");
      if (f) { viaOwner = true; st.shareCheckAt = 0; } // eigener Zugriff fehlt: alle Zugriffe vollständig prüfen
      return f || undefined;
    } catch (e2) {
      if (e2 && e2.authRequired && !e2.owner) throw e2;
      st.ownerAuthErr = !!(e2 && e2.owner);
      st.accessDiag = "eigenes Konto " + own + " · Besitzer-Konto " + (e2 && e2.owner ? "Anmeldung abgelaufen" : String((e2 && (e2.status || e2.message)) || e2).slice(0, 80));
      console.warn("Rechte über Besitzer-Konto", e2);
      return undefined;
    }
  };
  // gemeinsame Ablage: Rechte-Datei nur über das Besitzer-Konto schreiben (Admin ohne verbundenes Besitzer-Konto: Änderungen bleiben vorgemerkt)
  const mayWrite = !ab || !!od.ownerAccount();
  const writeRights = async (obj, eTag) => {
    if (!ab) return od.putJson(app.id, RIGHTS_FILE, obj, eTag);
    try { const res = await od.putJsonById(st.rightsFileId || ab.rightsId, obj, eTag, { owner: true }); st.ownerAuthErr = false; return res; }
    catch (e) { if (e && e.owner) { st.ownerAuthErr = true; return { skipped: true }; } throw e; }
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await readRights();
    if (f === undefined || (!app && !f)) { noShare(); return; }
    if (f && f.id) rememberRightsId(f.id);
    let data = (f && f.data && f.data.format === "stahlwork-rechte") ? f.data : { format: "stahlwork-rechte", version: 1, admins: [], users: {} };
    if (f) data = await trustedRights(app || f.item || {}, f, data, me, owner);
    // Mindestversion (vom Admin gesetzt): ältere App gleicht nicht ab und schreibt damit auch nichts
    const minV = typeof data.minVersion === "string" && VER_RE.test(data.minVersion) ? data.minVersion : "";
    if (minV && verCmp(APP_VERSION, minV) < 0) {
      const e = new Error(`Diese App-Version (${APP_VERSION.replace(/-.*/, "")}) ist veraltet – bitte aktualisieren (mindestens ${minV.replace(/-.*/, "")}). Eingaben bleiben auf dem Gerät.`);
      e.outdated = minV;
      throw e;
    }
    // Umzug der Ablage (vom Besitzer eingeleitet): während des Umzugs nichts schreiben, danach zur neuen Ablage wechseln
    const uz = data.umzug && typeof data.umzug === "object" ? data.umzug : null;
    st.umzug = uz ? String(uz.state || "") : null; // für die Anzeige (Einstellungen)
    if (uz && uz.state === "sperre") throw umzugError("Die Daten werden gerade umgezogen – Eingaben bleiben auf dem Gerät und werden danach übertragen.");
    if (uz && uz.state === "fertig" && zielOk(uz.ziel) && uz.ziel.itemId !== (app ? app.id : ab && ab.itemId) && depth < 2) {
      await switchAblage(uz.ziel);
      return syncRights(depth + 1);
    }
    const r0 = rightsFor(data, me, owner);
    // Ordner-Verzeichnis pflegen (Besitzer/Admins mit Zugriff auf den Hauptordner, einmal je Sitzung)
    const dirOp = app && r0.admin && f ? await dirMapOp(app, data) : null;
    const taken = st.rightsDirty ? st.rightsOps || [] : [];
    const ops = [...taken, ...(dirOp ? [dirOp] : [])];
    const restore = st.rightsTampered && !st.rightsTampered.restored && r0.admin && !ops.length && mayWrite; // Besitzer/Admin: gültige Fassung wieder speichern
    if (restore) {
      const res = await writeRights({ ...data, format: "stahlwork-rechte", version: 1, changedAt: Date.now(), changedBy: me }, f ? f.eTag : null);
      if (res.conflict) continue;
      if (!res.skipped) { st.rightsOwnETag = res.eTag; st.rightsTampered = { ...st.rightsTampered, restored: true }; }
    } else if (ops.length && r0.admin && mayWrite) {
      const next = { ...applyRightsOps(data, ops), changedAt: Date.now(), changedBy: me };
      const res = await writeRights(next, f ? f.eTag : null);
      if (res.conflict) continue; // inzwischen geändert: neu lesen und Schritte erneut anwenden
      if (res.skipped) { od.setDirIds(data.ordner); st.rightsData = data; st.rights = rightsFor(data, me, owner); return; } // Besitzer-Konto abgelaufen: vorgemerkt lassen
      if (dirOp) dirChecked = true;
      st.rightsOwnETag = res.eTag;
      data = next;
      st.rightsTrusted = data;
      // nur die eben gespeicherten Schritte abhaken – währenddessen neu eingegebene bleiben für den nächsten Abgleich
      const rest = (st.rightsOps || []).slice(taken.length);
      st.rightsOps = rest;
      st.rightsDirty = rest.length > 0;
      if (st.rightsTampered) st.rightsTampered = { ...st.rightsTampered, restored: true }; // gültige Fassung ist damit wieder gespeichert
    } else if (owner && !f) {
      const res = await od.putJson(app.id, RIGHTS_FILE, data, null); // Rechte-Datei anlegen
      st.rightsOwnETag = res.eTag;
      if (res.id) rememberRightsId(res.id);
    }
    if (!dirOp && f) dirChecked = true;
    od.setDirIds(data.ordner);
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
  // Besitzer-Konto auf diesem Gerät verbunden (und gültig)? – für das Kennzeichen „Besitzer“ in der Benutzerliste (seit 3.49.1)
  const own = ownerLinked();
  if (dv.v === APP_VERSION && dv.user === user && !!dv.own === own && Date.now() - (dv.at || 0) < DEVICE_EVERY) return;
  const dir = await od.appDir("geraete", CONFIG.devicesFolder || "_Geraete");
  const rec = { format: "stahlwork-geraet", version: 1, user, name: (st.prefs && st.prefs.profile && st.prefs.profile.name) || acc.name || "", device: deviceName(), app: APP_VERSION, at: Date.now(), ...(own ? { owner: true } : {}) };
  await od.putJson(dir.id, `${st.deviceId}.json`, rec, null);
  st.deviceReport = { v: APP_VERSION, user, at: rec.at, own };
}
export function ownerLinked() {
  const st = S.state, ab = od.getAblage();
  if (!ab) return false; // eigene Ablage: Besitzer ohnehin
  const o = od.ownerAccount();
  return !!(o && !st.ownerAuthErr && st.ownerDriveOk === ab.driveId + "|" + String(o.username || "").toLowerCase());
}
// Übersicht (nur für Admins, beim Öffnen): alle gemeldeten Geräte
export async function listDevices() {
  primeDirs();
  const dir = await od.appDir("geraete", CONFIG.devicesFolder || "_Geraete");
  const kids = (await od.listChildren(dir.id)).filter((k) => !k.folder && /\.json$/.test(k.name));
  const out = await Promise.all(kids.map(async (k) => {
    try { const r = await od.getJson(dir.id, k.name); const d = r && r.data; return d && d.format === "stahlwork-geraet" ? { ...d, id: k.name.replace(/\.json$/, ""), itemId: k.id, dirId: dir.id } : null; } catch { return null; }
  }));
  return out.filter(Boolean);
}

// Gerät aus der Übersicht entfernen (meldet es sich wieder, erscheint es neu)
export async function removeDevice(d) { if (d && d.itemId && d.dirId) await od.deleteItemIn(d.itemId, d.dirId); }

export async function share(mail) { return od.shareAppFolder(mail); }
export async function unshare(mail) { return od.unshareAppFolder(mail); }
export async function inviteInfo() {
  const ab = od.getAblage();
  if (ab) return { driveId: ab.driveId, itemId: ab.itemId, rightsId: S.state.rightsFileId || ab.rightsId || "" };
  const app = await od.getAppFolder();
  return { driveId: app.parentReference && app.parentReference.driveId, itemId: app.id, rightsId: S.state.rightsFileId || "" };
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
  try { await syncShares(); }
  catch (e) {
    if (e && e.authRequired && !e.owner) throw e;
    console.warn("Freigaben", e);
    st.shareErr = { _owner: e && e.owner ? "Anmeldung des Besitzer-Kontos abgelaufen – bitte neu verbinden." : "Freigaben konnten nicht gesetzt werden: " + String((e && e.message) || e).slice(0, 200) };
  }
  try { await renameTagViaOwner(); } catch (e) { if (e && e.authRequired && !e.owner) throw e; console.warn("BauTag-Ordner", e); }
  const rights = st.rights || {};
  let firstError = null;
  // Bauvorhaben-Liste (Nummer, Bauherr, Ort, Kartenposition) ist die gemeinsame Grundlage aller Module;
  // die Inhalte von BauDoc (Dokus, Fotos, PDFs, Favoriten) nur mit BauDoc-Recht
  if (anyModule(rights) || rights.admin) {
    // Fehler hier dürfen den Abgleich von BauMon/BauKon nicht verhindern
    // 1) BV-Liste (_BV, allein maßgeblich), 2) BauDoc (Ordner, Dokus, Favoriten), 3) BV-Liste erneut, falls sich
    //    dabei etwas geändert hat (neuer Ordner, ausgelagertes Archiv-BV) – kostet nichts, wenn nicht
    let bvOk = true;
    try { await syncBvIndex(full); } catch (e) { if (e && e.authRequired) throw e; console.warn("_BV", e); firstError = e; bvOk = false; }
    let docOk = bvOk;
    try { const e = await syncBauDoc(full && bvOk, !!rights.doc); if (e && !firstError) firstError = e; } catch (e) { if (e && e.authRequired) throw e; console.warn("BauDoc", e); if (!firstError) firstError = e; docOk = false; }
    if (bvOk) try { await syncBvIndex(false); } catch (e) { if (e && e.authRequired) throw e; console.warn("_BV", e); if (!firstError) firstError = e; }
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
  if (rights.ter || rights.mon) { try { await syncTer({ full, names }); if (terCanEdit()) await syncAusw({ full }); await syncTerPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauTer", e); if (!firstError) firstError = e; } }
  // Bautagesbericht (Ordner BauTag) – nach BauMon, damit der Auszug der Planung aktuell ist
  // BauTag: fehlt die Freigabe für „BauTag“ noch (Übergang, bis der Besitzer sie gesetzt hat), still überspringen –
  // Eingaben bleiben auf dem Gerät, der übrige Abgleich zeigt keinen Fehler
  if (rights.tag) { try { await syncTag({ full }); await syncTagPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauTag", e); if (!firstError && !(e && (e.status === 403 || e.status === 404))) firstError = e; } }
  // BauKon (eigene Datei)
  if (rights.kon) { try { await syncKon({ full, names }); await syncKonPdfs(); } catch (e) { if (e && e.authRequired) throw e; console.warn("BauKon", e); if (!firstError) firstError = e; } }
  outboxCount = (await outboxSafe()).length;
  if (firstError) throw firstError;
}

// BauKon-PDFs (Einteilung) -> <App-Ordner>/BauKon/Einteilung/
async function syncKonPdfs() {
  const list = (await outboxSafe()).filter((o) => o.kon);
  if (!list.length) return;
  const dir = await od.appDir("kon", CONFIG.konFolder || "BauKon");
  const pdfDir = await od.ensureFolder(dir.id, "Einteilung");
  for (const o of list) {
    await od.uploadFile(pdfDir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

// Bautagesbericht-PDFs -> <App-Ordner>/BauTag/PDF/
async function syncTagPdfs() {
  const list = (await outboxSafe()).filter((o) => o.tag);
  if (!list.length) return;
  const dir = await tagPdfDir();
  for (const o of list) {
    await od.uploadFile(dir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

// BauTer-PDFs (Terminplan) -> <App-Ordner>/BauTer/Terminplan/
async function syncTerPdfs() {
  const list = (await outboxSafe()).filter((o) => o.ter);
  if (!list.length) return;
  const dir = await od.appDir("ter", CONFIG.terFolder || "BauTer");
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
  const dir = await od.appDir("mon", CONFIG.monFolder || "BauMon");
  const pdfDir = await od.ensureFolder(dir.id, "Montageplanung");
  for (const o of list) {
    await od.uploadFile(pdfDir.id, o.name, o.blob, "application/pdf");
    await db.outboxDelete(o.id);
    outboxCount = Math.max(0, outboxCount - 1);
  }
}

async function syncBauDoc(full, withContent = true) {
  const st = S.state;
  // nur einzelne Ordner freigegeben und kein BauDoc-Recht: nur die persönlichen Einstellungen (Ordner nutzer)
  if (!withContent && !od.appReachable()) {
    if (full || st.prefs.dirty) await syncPrefs(null, null);
    return null;
  }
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
  if (full && withContent) await refreshFolders(root, dataDir);
  // persönliche Einstellungen (Signatur, Microsoft-Profil, Favoriten) für jedes Modul
  if (full || S.state.prefs.dirty) await syncPrefs(root, dataDir);
  const outbox = withContent ? await outboxSafe() : [];
  const sel = st.selectedProjectId;
  // ohne BauDoc-Recht: nur neue/geänderte BV (z. B. aus BauMon angelegt) – keine Dokus/Fotos laden
  const targets = !withContent ? allProjects().filter((p) => p.dirty || p.moveTo) : allProjects().filter((p) =>
    p.dirty || p.moveTo || p.pendingDeletes.length || hasUnuploaded(p) ||
    (full && p.remote.folderId && p.remote.baseName && p.remote.baseName !== folderNameFor(p)) || // Ordnername an die BV-Liste anpassen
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

/* ---------- Bauvorhaben-Liste: <App-Ordner>/_BV/bauvorhaben.json (ab 3.38 allein maßgeblich) ----------
   Welche BV es gibt, steht nur hier – die Ordner in BauDoc folgen. Schlüssel je BV: feste Kennung
   (ältere BV: ID ihres BauDoc-Ordners, neue: „bv-…“). Je BV: Nummer, Bauherr, Ort, Kartenposition, Status,
   Projektleiter, BauDoc-Ordner (folder; leer = noch keine Doku, Ordner wird erst dann angelegt).
   Abgleich je Feldgruppe, die neuere Änderung gilt: Nummer/Bauherr/Ort/Position (changedAt, Dreiwege mit dem
   zuletzt gemeinsamen Stand), Status (statusAt), PL (plAt), Ordner (folderAt).
   Gelöschte BV stehen unter „del“ (Kennung -> Zeitpunkt), damit kein Gerät sie wieder anlegt; ein Gerät mit noch
   nicht hochgeladenen Dokus/Fotos holt das BV zurück (nichts geht verloren). */
const BV_FILE = "bauvorhaben.json";
const TOMB_MS = 400 * 24 * 3600e3;
let bvListOk = false;   // BV-Liste in dieser Sitzung aus OneDrive gelesen
let bvFollowUp = false; // angepasste Bezeichnung muss noch in Ordnername/Datendatei
let bvMigrated = true;  // Liste enthält bereits alle BV-Ordner (einmalige Übernahme bei der Umstellung auf 3.38)
let bvAdopted = false;  // in dieser Sitzung: alle BV-Ordner übernommen (vollständige Ordnerliste, nur mit BauDoc-Recht)
const KEY_PREFIX = "bv-";
export function bvKeyOf(p) {
  if (!p.bvKey) p.bvKey = (p.remote && p.remote.folderId) || KEY_PREFIX + newId();
  return p.bvKey;
}
// BV in der App gelöscht: für alle Geräte vermerken
export function tombBv(p) {
  if (!p || p.own || !p.bvKey) return;
  S.state.bvDel = { ...(S.state.bvDel || {}), [p.bvKey]: Date.now() };
}
function bvRecord(p) {
  return {
    number: p.number, client: p.client || "", place: p.place || "",
    geo: geoValid(p) ? { lat: p.geo.lat, lon: p.geo.lon, place: p.geo.place, label: p.geo.label || "" } : null,
    status: isActive(p) ? "active" : "archive", statusAt: Number(p.statusAt) || 0, statusBy: p.statusBy || "",
    pl: p.pl || "", plMail: p.plMail || "", plAt: Number(p.plAt) || 0,
    expAt: Number(p.expAt) || 0, expBy: p.expBy || "",
    folder: (p.remote && p.remote.folderId) || "", folderAt: Number(p.remote && p.remote.folderAt) || 0,
    createdAt: Number(p.createdAt) || 0, createdBy: p.createdBy || "",
  };
}
function cleanBvRecord(r, key) {
  if (!r || typeof r !== "object") return null;
  return {
    ...r, // unbekannte Felder (neuere App-Versionen) bleiben erhalten
    number: String(r.number || ""), client: String(r.client || ""), place: String(r.place || ""),
    geo: cleanGeo(r.geo), status: r.status === "archive" ? "archive" : "active", statusAt: Number(r.statusAt) || 0,
    pl: String(r.pl || "").slice(0, 80), plMail: /^[^@\s]{1,80}@[^@\s]{1,120}$/.test(String(r.plMail || "")) ? String(r.plMail).toLowerCase() : "", plAt: Number(r.plAt) || 0,
    // bis 3.37 war der Schlüssel die Ordner-ID
    folder: typeof r.folder === "string" ? r.folder : (key && !key.startsWith(KEY_PREFIX) ? key : ""), folderAt: Number(r.folderAt) || 0,
    // angelegt am/von (seit 3.44, für den Hinweis „Neue Bauvorhaben“ in BauKon) – ändert sich nicht mehr
    createdAt: Number(r.createdAt) || 0, createdBy: /^[^@\s]{1,80}@[^@\s]{1,120}$/.test(String(r.createdBy || "")) ? String(r.createdBy).toLowerCase() : "",
    // archiviert/wiederhergestellt von (seit 3.46, gehört zu statusAt) · zuletzt exportiert am/von (expAt)
    statusBy: MAIL_OK(r.statusBy) ? String(r.statusBy).toLowerCase() : "",
    expAt: Number(r.expAt) || 0, expBy: MAIL_OK(r.expBy) ? String(r.expBy).toLowerCase() : "",
  };
}
const MAIL_OK = (m) => /^[^@\s]{1,80}@[^@\s]{1,120}$/.test(String(m || ""));
const sameJ = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Ordner fehlt / wurde ersetzt: Doku-Ordner und Fotos neu hochladen (Inhalte auf dem Gerät bleiben)
function resetFolder(p, folderId, at) {
  p.remote = folderId ? { folderId, baseName: null, etag: null, folderAt: at } : { folderAt: at };
  for (const d of p.docs || []) {
    d.remote = {};
    for (const img of filesOfDoc(d)) delete img.rid;
  }
  p.pendingDeletes = [];
  if ((p.docs || []).length) { p.dirty = true; p.rev = (p.rev || 0) + 1; }
  else p.docs = folderId ? null : []; // nichts auf dem Gerät: Inhalt ggf. aus dem neuen Ordner laden
}
function projectFromRecord(key, R) {
  const p = {
    id: uniqueProjectId(R.number), number: R.number, title: "", fav: false,
    docs: R.folder ? null : [], deletedDocs: [], pendingDeletes: [], moveTo: null,
    remote: R.folder ? { folderId: R.folder, baseName: null, etag: null, folderAt: R.folderAt } : { folderAt: R.folderAt },
    updatedAt: 0, rev: 0, dirty: false, bvKey: key, statusAt: R.statusAt, statusBy: R.statusBy, expAt: R.expAt, expBy: R.expBy,
    pl: R.pl, plMail: R.plMail, plAt: R.plAt, geo: R.geo, createdAt: R.createdAt, createdBy: R.createdBy,
  };
  setTitleParts(p, R.client, R.place);
  normalizeProject(p);
  (R.status === "archive" ? S.state.archivedProjects : S.state.projects).push(p);
  return p;
}
// Doku-Inhalte auf diesem Gerät, die noch nicht in OneDrive sind
const hasLocalWork = (p) => hasUnuploaded(p) || (!!p.dirty && (p.docs || []).length > 0);

async function syncBvIndex(full) {
  const st = S.state;
  if (!st.bvBase || typeof st.bvBase !== "object") st.bvBase = {};
  const base = st.bvBase;
  const local = allProjects();
  for (const p of local) bvKeyOf(p);
  const localKeys = new Set(local.map((p) => p.bvKey));
  const pendingDel = { ...(st.bvDel || {}) };
  // geändert: ein BV weicht vom gemeinsamen Stand ab, ist neu oder wurde gelöscht
  const localChanged = Object.keys(pendingDel).length || local.some((p) => !sameJ(pick(bvRecord(p)), base[p.bvKey])) || Object.keys(base).some((k) => !localKeys.has(k));
  const migrate = !bvMigrated && bvAdopted;
  if (!full && !localChanged && !migrate) return;
  const dir = await od.appDir("bv", CONFIG.bvFolder || "_BV");
  for (let attempt = 0; attempt < 4; attempt++) {
    const remote = await od.getJson(dir.id, BV_FILE, { ifChanged: !localChanged && !migrate && st.bvETag ? st.bvETag : null });
    if (remote && remote.unchanged) { bvListOk = true; return; }
    const data = remote && remote.data && typeof remote.data === "object" ? remote.data : {};
    const bv = data.bv && typeof data.bv === "object" && !Array.isArray(data.bv) ? { ...data.bv } : {};
    const del = data.del && typeof data.del === "object" && !Array.isArray(data.del) ? { ...data.del } : {};
    bvMigrated = !!data.migrated || migrate;
    let write = !remote || (migrate && !data.migrated);
    const now = Date.now();
    // in der App gelöscht
    for (const [k, at] of Object.entries(pendingDel)) {
      if (bv[k]) delete bv[k];
      if (!(Number(del[k]) >= at)) del[k] = at;
      write = true;
    }
    for (const [k, at] of Object.entries(del)) if (!(Number(at) > now - TOMB_MS)) { delete del[k]; write = true; }
    const nb = {}; // neuer gemeinsamer Stand – erst nach erfolgreichem Schreiben übernehmen
    const byKey = new Map(local.map((p) => [p.bvKey, p]));
    const seen = new Set();
    for (const k of Object.keys(bv)) {
      const R = cleanBvRecord(bv[k], k);
      if (!R || !/^\d{5}$/.test(R.number)) continue;
      let p = byKey.get(k);
      if (p && !allProjects().includes(p)) p = null; // inzwischen entfernt
      if (!p) { p = projectFromRecord(k, R); seen.add(k); nb[k] = pick(R); continue; }
      seen.add(k);
      const L = bvRecord(p);
      const B = base[k] || null;
      const next = { ...R };
      // 1) Nummer, Bauherr, Ort, Kartenposition: haben beide Seiten seit dem letzten gemeinsamen Stand geändert,
      //    gilt die neueste Angabe (Zeitpunkt der Änderung); sonst die geänderte Seite
      const info = (x) => x ? [x.number, x.client, x.place, x.geo] : null;
      const edit = (st.bvEdits || {})[p.id];
      const lAt = edit && edit.snap === bvSnap(p) ? edit.at : 0;
      const rAt = Number(R.changedAt) || 0;
      const lChanged = B ? !sameJ(info(L), info(B)) : !!p.dirty || !R.client;
      const rChanged = B ? !sameJ(info(R), info(B)) : !lChanged;
      const takeLocal = lChanged && (!rChanged || lAt >= rAt);
      if (sameJ(info(L), info(R))) { /* gleich */ }
      else if (takeLocal) {
        next.number = L.number; next.client = L.client; next.place = L.place; next.geo = L.geo || (L.place === R.place ? R.geo : null);
        next.changedAt = lAt || now;
      } else if (R.client) {
        if (L.number !== R.number && /^\d{5}$/.test(R.number)) p.number = R.number;
        if (L.client !== R.client || L.place !== R.place) setTitleParts(p, R.client, R.place);
        if (R.geo && R.geo.place === p.place) { if (!sameJ(L.geo, R.geo)) { p.geo = R.geo; st.mapDirty = true; } }
        // Ordnername/Datendatei noch mit der älteren Angabe -> beim nächsten Abgleich nachziehen
        if (p.remote.folderId && folderNameFor(p) !== p.remote.baseName) { p.dirty = true; p.rev = (p.rev || 0) + 1; bvFollowUp = true; }
        if (edit) edit.snap = bvSnap(p); // übernommener Stand ist keine eigene Änderung
      }
      // 2) Status (aktiv/Archiv): die neuere Änderung gilt
      if (L.status !== R.status) {
        const lS = L.statusAt, rS = R.statusAt;
        const localWins = lS > rS || (lS === rS && !!B && L.status !== B.status && R.status === B.status);
        if (localWins) { next.status = L.status; next.statusAt = lS; next.statusBy = L.statusBy; }
        else { moveLocal(p, R.status); p.statusAt = rS; p.statusBy = R.statusBy; } // den Ordner verschiebt das Gerät, das geändert hat
      } else {
        if (L.statusBy !== R.statusBy) { // gleicher Status: „von“ nur ergänzen
          if (R.statusBy && R.statusAt >= L.statusAt) p.statusBy = R.statusBy; else if (L.statusBy) next.statusBy = L.statusBy;
        }
        // Archivdatum: fehlt es (vor der Aufzeichnung archiviert), aus der BV-Nr. nachempfinden und speichern
        if (R.status === "archive" && !(R.statusAt > 0)) { const est = L.statusAt > 0 ? L.statusAt : estArchived(p); if (est) { next.statusAt = est; p.statusAt = est; } }
        else if (R.statusAt > 0 && !(L.statusAt > 0)) p.statusAt = R.statusAt;
      }
      // 3) Projektleiter: die neuere Änderung gilt
      if (L.plAt > R.plAt) { next.pl = L.pl; next.plMail = L.plMail; next.plAt = L.plAt; }
      else if (R.plAt > L.plAt) { p.pl = R.pl; p.plMail = R.plMail; p.plAt = R.plAt; }
      // zuletzt exportiert: die neuere Angabe gilt
      if (L.expAt > R.expAt) { next.expAt = L.expAt; next.expBy = L.expBy; }
      else if (R.expAt > L.expAt) { p.expAt = R.expAt; p.expBy = R.expBy; }
      // angelegt am/von: einmal gesetzt, bleibt
      if (!R.createdAt && L.createdAt) { next.createdAt = L.createdAt; next.createdBy = L.createdBy; }
      else if (R.createdAt && L.createdAt !== R.createdAt) { p.createdAt = R.createdAt; p.createdBy = R.createdBy; }
      // 4) BauDoc-Ordner: die neuere Angabe gilt (angelegt, ersetzt, entfernt)
      if (L.folder !== R.folder) {
        if (L.folderAt > R.folderAt || (L.folderAt === R.folderAt && L.folder && !R.folder)) { next.folder = L.folder; next.folderAt = L.folderAt; }
        else resetFolder(p, R.folder, R.folderAt);
      }
      if (!sameJ(pickAt(next), pickAt(R))) { next.updatedAt = now; bv[k] = next; write = true; }
      nb[k] = pick(next);
    }
    // BV nur auf diesem Gerät: neu (auch offline angelegt) – oder anderswo gelöscht
    for (const p of [...allProjects()]) {
      const k = p.bvKey;
      if (seen.has(k)) continue;
      if (del[k] !== undefined && !hasLocalWork(p)) { await removeProjectLocal(p); continue; }
      delete del[k]; // gelöscht, aber hier liegen noch Dokus/Fotos -> BV bleibt
      const L = bvRecord(p);
      const e0 = (st.bvEdits || {})[p.id];
      bv[k] = { ...L, changedAt: (e0 && e0.at) || now, statusAt: L.statusAt || (L.status === "archive" && estArchived(p)) || now, updatedAt: now };
      nb[k] = pick(bv[k]);
      seen.add(k);
      write = true;
    }
    // gleiche Nummer zweimal (zwei Geräte haben gleichzeitig angelegt): das BV ohne Ordner und ohne Dokus entfällt
    const byNum = new Map();
    for (const p of allProjects()) { const a = byNum.get(p.number) || []; a.push(p); byNum.set(p.number, a); }
    for (const list of byNum.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => (b.remote.folderId ? 1 : 0) - (a.remote.folderId ? 1 : 0) || String(a.bvKey).localeCompare(String(b.bvKey)));
      for (const p of list.slice(1)) {
        if (p.remote.folderId || (p.docs || []).length || hasLocalWork(p)) continue;
        if (list[0].fav !== p.fav && p.fav) list[0].fav = true;
        delete bv[p.bvKey]; delete nb[p.bvKey]; del[p.bvKey] = now; write = true;
        await removeProjectLocal(p);
      }
    }
    const commit = () => {
      st.bvBase = nb;
      const left = { ...(st.bvDel || {}) };
      for (const k of Object.keys(pendingDel)) if (left[k] === pendingDel[k]) delete left[k];
      st.bvDel = left;
      bvListOk = true;
    };
    if (!write) { st.bvETag = remote && remote.eTag; commit(); return; }
    const res = await od.putJson(dir.id, BV_FILE, {
      ...data, format: "stahlwork-bv", version: 2, migrated: bvMigrated, savedAt: new Date().toISOString(),
      hinweis: "Liste aller Bauvorhaben (maßgeblich ab Stahlwork 3.38): Nummer, Bauherr, Ort, Kartenposition, Status, Projektleiter, BauDoc-Ordner. del = gelöschte BV.",
      bv, del,
    }, remote ? remote.eTag : null);
    if (res.conflict) continue; // anderes Gerät war schneller -> neu lesen und zusammenführen
    st.bvETag = res.eTag;
    commit();
    return;
  }
  throw new Error("Bauvorhaben-Liste: gleichzeitige Änderung – wird erneut versucht");
}
// nur die abgeglichenen Felder (ohne updatedAt und unbekannte Felder)
function pick(r) {
  return r ? { number: r.number, client: r.client, place: r.place, geo: r.geo || null, status: r.status, statusAt: Number(r.statusAt) || 0,
    pl: r.pl || "", plMail: r.plMail || "", plAt: Number(r.plAt) || 0, folder: r.folder || "", folderAt: Number(r.folderAt) || 0,
    createdAt: Number(r.createdAt) || 0, createdBy: r.createdBy || "", statusBy: r.statusBy || "", expAt: Number(r.expAt) || 0, expBy: r.expBy || "" } : null;
}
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
  const folder = dataDir ? await od.ensureFolder(dataDir.id, CONFIG.usersFolder) : await od.dirById("nutzer");
  const name = sanitizeName(String(acc.username || acc.homeAccountId || "nutzer").toLowerCase()) + ".json";
  let remote = await od.getJson(folder.id, name, { ifChanged: !pr.dirty ? pr.remoteETag : null });
  if (remote && remote.unchanged) return; // seit dem letzten Abgleich unverändert, lokal nichts Neues
  if (remote) pr.remoteETag = remote.eTag;

  // Umzug aus dem alten Ordner BauDoc/_Nutzer (bis Version 2.8)
  const legacyDir = root ? await od.getChild(root.id, CONFIG.legacyUsersFolder) : null;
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

/* BauDoc-Ordner den BV zuordnen (nur mit BauDoc-Recht, beim vollständigen Abgleich). Welche BV es gibt, bestimmt
   allein die BV-Liste (_BV); von Hand angelegte Ordner werden nicht übernommen (außer einmalig bei der Umstellung).
   Fehlt ein Ordner, wird direkt nachgesehen (ein Aussetzer von OneDrive löscht nichts):
   - archiviertes BV (z. B. auf den Server verschoben): BV entfällt, Prüfcodes bleiben
   - aktives BV: BV bleibt, der Ordner wird bei der nächsten Doku neu angelegt */
async function refreshFolders(root, dataDir) {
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
  // Schutz: OneDrive liefert plötzlich keinen einzigen BV-Ordner, obwohl das Gerät viele kennt (z. B. falsche Ablage)
  if (!found.length && allProjects().filter((p) => p.remote && p.remote.folderId).length >= 3) {
    throw new Error("In der Ablage wurden keine BV-Ordner gefunden – Abgleich zur Sicherheit abgebrochen. Bitte Ablage in den Einstellungen prüfen.");
  }
  const byId = new Map(found.map((f) => [f.item.id, f]));
  const linked = new Set();
  for (const p of [...allProjects()]) {
    const fid = p.remote && p.remote.folderId;
    if (!fid) continue;
    const f = byId.get(fid);
    if (f) {
      linked.add(fid);
      p.remote.baseName = f.item.name; // tatsächlicher Name – weicht er ab, benennt syncProject um
      const loc = isActive(p) ? "active" : "archive";
      if (!p.moveTo && loc !== f.loc) p.moveTo = loc; // Ordner liegt nicht passend zum Status
      continue;
    }
    const it = await od.getItem(fid); // fehlt er wirklich?
    if (it) { linked.add(fid); continue; } // liegt woanders (von Hand verschoben): unverändert lassen
    if (!isActive(p)) {
      await forgetMovedArchive(p, dataDir);
      tombBv(p);
      await removeProjectLocal(p);
    } else {
      resetFolder(p, null, Date.now());
    }
  }
  // BV ohne Ordner: vorhandenen Ordner mit derselben Nummer zuordnen
  for (const p of allProjects()) {
    if (p.remote.folderId) continue;
    const f = found.find((x) => x.number === p.number && !linked.has(x.item.id));
    if (!f) continue;
    linked.add(f.item.id);
    const docs = p.docs;
    resetFolder(p, f.item.id, Date.now());
    p.remote.baseName = f.item.name;
    if (!(docs || []).length) p.docs = null; // Inhalt aus dem Ordner laden
  }
  // einmalig bei der Umstellung auf 3.38: BV-Ordner, die noch nicht in der Liste stehen, übernehmen
  if (!bvMigrated) {
    for (const f of found) {
      if (linked.has(f.item.id) || findByNumber(f.number)) continue;
      const s = splitTitle(f.title);
      const p = projectFromRecord(f.item.id, { number: f.number, client: s.client, place: s.place, geo: null, status: f.loc, statusAt: 0,
        pl: "", plMail: "", plAt: 0, folder: f.item.id, folderAt: 0 });
      p.remote.baseName = f.item.name;
    }
    bvAdopted = true;
  }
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
    // noch keine Doku: kein Ordner nötig (das BV steht in der BV-Liste)
    if (!p.own && !(p.docs || []).length && !outbox.some((o) => o.projectId === p.id)) {
      const rev0 = p.rev;
      if (p.docs === null) p.docs = [];
      p.moveTo = null;
      if (p.rev === rev0) p.dirty = false;
      return;
    }
    const parent = isActive(p) ? root : await ensureArchive(root);
    const existing = (await od.listChildren(parent.id)).find((k) => {
      const m = k.folder && k.name.match(FOLDER_RE);
      return m && m[1] === p.number;
    });
    const f = existing || (await od.createFolder(parent.id, folderNameFor(p), "fail"));
    p.remote = { folderId: f.id, baseName: f.name, etag: null, folderAt: Date.now() };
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
export const bvRecordOf = (p) => bvRecord(p); // für den Export
