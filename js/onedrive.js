/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   OneDrive über Microsoft Graph
   - Anmeldung mit dem Firmenkonto (MSAL, Redirect – funktioniert
     auch in der installierten iPhone-App)
   - Ordner/Dateien anlegen, hochladen, herunterladen
========================================================= */
import { CONFIG } from "./config.js";
import { sleep } from "./util.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SMALL_UPLOAD_MAX = 4 * 1024 * 1024 - 1;

let pca = null;
let account = null;

/* Gemeinsame Ablage: Ordner „Stahlwork“ im OneDrive eines anderen Kontos (freigegeben).
   Ohne Eintrag = eigenes OneDrive. Später z. B. das OneDrive der Info-Adresse. */
let ablage = null;
try { ablage = JSON.parse(localStorage.getItem("stahlwork-ablage") || "null"); } catch { ablage = null; }
if (ablage && !(ablage.driveId && ablage.itemId)) ablage = null;
export function getAblage() { return ablage; }
export function setAblage(a) {
  clearPrimed();
  ablage = a && a.driveId && a.itemId ? { driveId: String(a.driveId), itemId: String(a.itemId), owner: String(a.owner || "").slice(0, 120), ...(a.rightsId ? { rightsId: String(a.rightsId) } : {}) } : null;
  noApp = false;
  try { ablage ? localStorage.setItem("stahlwork-ablage", JSON.stringify(ablage)) : localStorage.removeItem("stahlwork-ablage"); } catch {}
}
// Fremdes OneDrive braucht zusätzlich Files.ReadWrite.All (nur dann anfragen – das eigene OneDrive geht ohne)
let allScope = (() => { try { return localStorage.getItem("stahlwork-scope-all") === "1"; } catch { return false; } })();
const scopes = () => (ablage || allScope ? [...CONFIG.scopes, "Files.ReadWrite.All"] : CONFIG.scopes);
// Umzug: das neue Ziel liegt in einem fremden OneDrive -> ab jetzt auch dafür anmelden
export function needAllScope() { allScope = true; try { localStorage.setItem("stahlwork-scope-all", "1"); } catch {} }
let authError = null; // z. B. Administratorzustimmung nötig
export function getAuthError() { return authError; }

export class GraphError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export class AuthRequired extends Error {
  constructor() { super("Anmeldung erforderlich"); this.authRequired = true; }
}

export function isConfigured() { return !!(CONFIG.clientId && window.msal); }
export function isSignedIn() { return !!account; }
export function getAccount() { return account; }

// https://buehler-stahlbau.github.io/stahlwork/  (ohne index.html)
export function redirectUri() {
  return location.origin + location.pathname.replace(/[^/]*$/, "");
}

export async function init() {
  if (!isConfigured()) return null;
  pca = new window.msal.PublicClientApplication({
    auth: {
      clientId: CONFIG.clientId,
      authority: `https://login.microsoftonline.com/${CONFIG.tenantId || "organizations"}`,
      redirectUri: redirectUri(),
      postLogoutRedirectUri: redirectUri(),
      navigateToLoginRequestUrl: false,
    },
    cache: { cacheLocation: "localStorage", storeAuthStateInCookie: false },
  });
  let res = null;
  try { localStorage.removeItem("mailCheckPending"); localStorage.removeItem("mailCheckResult"); } catch {}
  try {
    res = await pca.handleRedirectPromise();
  } catch (e) {
    // Zustimmung verweigert / Administrator nötig: App startet trotzdem und zeigt einen Hinweis
    authError = { code: (e && e.errorCode) || "", msg: String((e && e.errorMessage) || e || "").slice(0, 400) };
    console.warn("Anmeldung", e);
  } finally {
    // Anmelde-Antwort (#code=…) sofort aus der Adresse entfernen: beim Neuladen würde
    // sonst der alte, schon verbrauchte Code erneut eingelöst (Fehler AADSTS70008)
    if (/[#&](code|error|state)=/.test(location.hash)) {
      try { history.replaceState(history.state, "", location.pathname + location.search); } catch {}
    }
  }
  // Hauptkonto und (für Admins) zusätzlich verbundenes Konto des Besitzers der Ablage auseinanderhalten
  const lc = (x) => String(x || "").toLowerCase();
  const ls = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const all = pca.getAllAccounts() || [];
  const byName = (n) => (n ? all.find((a) => lc(a.username) === lc(n)) || null : null);
  const mainName = ls(MAIN_KEY);
  const connecting = ls(CONNECT_KEY);
  try { localStorage.removeItem(CONNECT_KEY); } catch {}
  if (res && res.account && connecting && mainName && lc(res.account.username) !== lc(mainName)) {
    try { localStorage.setItem(OWNER_KEY, res.account.username); } catch {}
    account = byName(mainName) || null;
  } else {
    const ownerName = ls(OWNER_KEY);
    account = (res && res.account) || byName(mainName) || all.find((a) => lc(a.username) !== lc(ownerName)) || all[0] || null;
  }
  if (account) { pca.setActiveAccount(account); try { localStorage.setItem(MAIN_KEY, account.username); } catch {} }
  ownerAcc = byName(ls(OWNER_KEY));
  if (ownerAcc && account && lc(ownerAcc.username) === lc(account.username)) ownerAcc = null;
  return account;
}

/* ---------- Besitzer-Konto (seit 3.43) ----------
   Admins können zusätzlich das Konto des Besitzers der Ablage verbinden. Damit setzt die App die Zugriffe
   je Ordner passend zu den Rechten (nur Besitzer dürfen das zuverlässig). Gearbeitet wird weiter mit dem eigenen Konto. */
const MAIN_KEY = "stahlwork-konto", OWNER_KEY = "stahlwork-besitzer-konto", CONNECT_KEY = "stahlwork-besitzer-verbinden";
let ownerAcc = null;
export function ownerAccount() { return ownerAcc; }
export function connectOwner() {
  try { localStorage.setItem(CONNECT_KEY, "1"); if (account) localStorage.setItem(MAIN_KEY, account.username); } catch {}
  return redirectLogin({ scopes: CONFIG.scopes, prompt: "select_account" });
}
export function disconnectOwner() { ownerAcc = null; try { localStorage.removeItem(OWNER_KEY); } catch {} }
async function getOwnerToken(forceRefresh = false) {
  if (!pca || !ownerAcc) throw new AuthRequired();
  try { return (await silent({ scopes: CONFIG.scopes, account: ownerAcc, forceRefresh })).accessToken; }
  catch (e) { const a = new AuthRequired(); a.owner = true; throw a; }
}
/* Anmeldedaten still erneuern – nur aus dem Speicher bzw. über das Erneuerungs-Token, NIE über ein verstecktes Fenster:
   Microsoft lädt dafür die Stahlwork-Seite unsichtbar im Hintergrund, die dort selbst wieder startet (Handy: Dauerschleife).
   Läuft die Anmeldung ab (Firmenvorgabe: täglich), kommt direkt „Neu anmelden“. Höchstens 20 s warten. */
const SILENT_WAIT = 20000;
function silent(req) {
  const pol = window.msal && window.msal.CacheLookupPolicy;
  const r = pol && pol.AccessTokenAndRefreshToken !== undefined ? { ...req, cacheLookupPolicy: pol.AccessTokenAndRefreshToken } : req;
  let t;
  return Promise.race([
    pca.acquireTokenSilent(r),
    new Promise((_, rej) => { t = setTimeout(() => rej(new GraphError(0, "Keine Verbindung zum Server")), SILENT_WAIT); }),
  ]).finally(() => clearTimeout(t));
}
// Anmeldung starten; hängt noch eine abgebrochene Anmeldung (z. B. App während der Anmeldung geschlossen), diese verwerfen
async function redirectLogin(req) {
  try { return await pca.loginRedirect(req); }
  catch (e) {
    if (!/interaction_in_progress/.test((e && e.errorCode) || "")) throw e;
    try { for (const s of [sessionStorage, localStorage]) for (const k of Object.keys(s)) if (/interaction\.status/.test(k)) s.removeItem(k); } catch {}
    return pca.loginRedirect(req);
  }
}
// darf dieses Gerät die Zugriffe setzen? eigenes OneDrive (Besitzer) oder verbundenes Besitzer-Konto
export function canManageShares() { return !ablage || !!ownerAcc; }

export function login() {
  return redirectLogin({ scopes: scopes(), prompt: "select_account" });
}
// Anmeldung abgelaufen (z. B. iPhone nach einiger Zeit): mit demselben Konto neu anmelden,
// meist ohne Passwort, weil Microsoft die Sitzung noch kennt
export function relogin() {
  return redirectLogin({ scopes: scopes(), loginHint: account ? account.username : undefined });
}
export function logout() {
  disconnectOwner();
  try { localStorage.removeItem(MAIN_KEY); } catch {}
  return pca.logoutRedirect({ account });
}

/* Neu anmelden nötig? Auch „invalid_grant“: Das Erneuerungs-Token einer Web-App gilt bei Microsoft fest 24 Stunden
   (AADSTS700084) bzw. wurde widerrufen – dann hilft nur die Anmeldung, kein Fehler im Abgleich. */
function needsLogin(e) {
  if (window.msal.InteractionRequiredAuthError && e instanceof window.msal.InteractionRequiredAuthError) return true;
  const code = `${(e && e.errorCode) || ""} ${(e && e.subError) || ""}`;
  if (/interaction_required|login_required|consent_required|no_tokens_found|invalid_grant|bad_token|token_expired/.test(code)) return true;
  return /AADSTS(700084|700082|50173|70043|50133)\b/.test(String((e && (e.errorMessage || e.message)) || ""));
}
async function getToken(forceRefresh = false) {
  if (!pca || !account) throw new AuthRequired();
  try {
    const r = await silent({ scopes: scopes(), account, forceRefresh });
    return r.accessToken;
  } catch (e) {
    if (e instanceof GraphError) throw e; // keine Antwort: später erneut versuchen
    if (needsLogin(e)) throw new AuthRequired();
    throw e;
  }
}

// Frische Anmeldedaten holen (z. B. nach einer neuen Freigabe, die Microsoft erst verzögert übernimmt)
export async function refreshToken() { try { await getToken(true); return true; } catch { return false; } }

/* ---------- Grundfunktion mit Wiederholung bei Drosselung ---------- */
const FIRST_WAIT = 10000;
// Herunterladen über die Download-Adresse (ohne Anmeldung): gleiches Zeitlimit und Wiederholung wie gfetch
async function dlfetch(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), attempt === 0 ? FIRST_WAIT : 30000);
    try { return await fetch(url, { cache: "no-store", signal: ctl ? ctl.signal : undefined }); }
    catch (e) { if (attempt < 2) { await sleep(1000 * (attempt + 1)); continue; } throw new GraphError(0, "Keine Verbindung zum Server"); }
    finally { if (timer) clearTimeout(timer); }
  }
}
async function gfetch(path, { method = "GET", body, headers = {}, owner = false } = {}) {
  const url = path.startsWith("https://") ? path : GRAPH + path;
  let force = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    const token = owner ? await getOwnerToken(force) : await getToken(force);
    let res;
    try {
      // Zeitlimit bis zur Antwort: schlechtes Handynetz soll den Abgleich nicht endlos blockieren.
      // Erster Versuch ohne Inhalt nur kurz: am iPhone hängt nach dem Wiederöffnen oft die erste
      // Anfrage an einer toten Verbindung – sofort neu versuchen statt 30 s zu warten.
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctl && setTimeout(() => ctl.abort(), body ? 120000 : attempt === 0 ? FIRST_WAIT : 30000);
      try { res = await fetch(url, { method, body, headers: { Authorization: `Bearer ${token}`, ...headers }, signal: ctl ? ctl.signal : undefined }); }
      finally { if (timer) clearTimeout(timer); }
    } catch (e) {
      if (attempt < 2) { await sleep(1000 * (attempt + 1)); continue; }
      throw new GraphError(0, "Keine Verbindung zum Server");
    }
    if (res.status === 401 && !force) { force = true; continue; }
    if ([429, 500, 502, 503, 504].includes(res.status) && attempt < 5) {
      const ra = Number(res.headers.get("Retry-After"));
      await sleep(ra > 0 ? ra * 1000 : 1000 * 2 ** attempt);
      continue;
    }
    return res;
  }
  throw new GraphError(0, "Der Server antwortet nicht");
}

async function toError(res) {
  let msg = "";
  try { const j = await res.json(); msg = (j.error && j.error.message) || ""; } catch {}
  return new GraphError(res.status, `Server-Fehler ${res.status}${msg ? ": " + msg : ""}`);
}

async function gjson(path, opts) {
  const res = await gfetch(path, opts);
  if (!res.ok) throw await toError(res);
  return res.status === 204 ? null : res.json();
}

const D = () => (ablage ? `/drives/${iid(ablage.driveId)}` : CONFIG.driveBase);

// OneDrive-Kennungen kommen teils aus Datendateien -> nur gültige Zeichen zulassen
function iid(id) {
  const v = String(id ?? "");
  if (!/^[A-Za-z0-9!._-]{1,200}$/.test(v)) throw new GraphError(400, "Ungültige Kennung");
  return encodeURIComponent(v);
}
const enc = (name) => encodeURIComponent(name);
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");
const JSON_HDR = { "Content-Type": "application/json" };

/* ---------- Ordner ---------- */
// Eigenes Microsoft-Profil (für die automatische E-Mail-Signatur)
export async function getMyProfile() {
  return gjson("/me?$select=displayName,givenName,surname,jobTitle,businessPhones,mobilePhone,faxNumber,mail,userPrincipalName");
}

export async function getByPath(path) {
  const res = await gfetch(`${D()}/root:/${encPath(path)}`);
  if (res.ok) return res.json();
  if (res.status === 404) return null;
  throw await toError(res);
}

/* ---------- Weniger Anfragen beim Abgleich ----------
   - primed: Inhalt eines Ordners EINMAL auflisten (Name, ID, Änderungskennzeichen) statt jede Datei einzeln
     abzufragen – gilt nur für den laufenden Abgleich und wird bei jedem Schreiben in den Ordner verworfen
   - folderMemo: feste App-Ordner (Stahlwork, BauDoc, _daten, BauMon …) in dieser Sitzung merken;
     bei einem Fehler im Abgleich wird alles verworfen und neu gesucht */
const primed = new Map(); // Ordner-ID -> Map(name klein -> Element)
const folderMemo = new Map(); // Schlüssel -> Ordner
export async function primeChildren(folderId) {
  const list = await listChildren(folderId);
  primed.set(folderId, new Map(list.map((k) => [String(k.name).toLowerCase(), k])));
  return list;
}
export function primeFrom(folderId, list) { primed.set(folderId, new Map(list.map((k) => [String(k.name).toLowerCase(), k]))); }
export function unprime() { primed.clear(); }
export function clearPrimed() { primed.clear(); folderMemo.clear(); noApp = false; }
const touched = (parentId) => { if (parentId) primed.delete(parentId); else primed.clear(); };

export async function getChild(parentId, name) {
  const pm = primed.get(parentId);
  if (pm) return pm.get(String(name).toLowerCase()) || null;
  const res = await gfetch(`${D()}/items/${iid(parentId)}:/${enc(name)}`);
  if (res.ok) return res.json();
  if (res.status === 404) return null;
  throw await toError(res);
}

export async function createFolder(parentId, name, conflict = "fail") {
  touched(parentId);
  const url = parentId ? `${D()}/items/${iid(parentId)}/children` : `${D()}/root/children`;
  const res = await gfetch(url, {
    method: "POST",
    headers: JSON_HDR,
    body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": conflict }),
  });
  if (res.ok) return res.json();
  if (res.status === 409 && conflict === "fail") {
    const existing = parentId ? await getChild(parentId, name) : await getByPath(name);
    if (existing) return existing;
  }
  throw await toError(res);
}

export async function ensureFolder(parentId, name) {
  const k = `${parentId}|${String(name).toLowerCase()}`;
  if (folderMemo.has(k)) return folderMemo.get(k);
  const f = (await getChild(parentId, name)) || (await createFolder(parentId, name, "fail"));
  if (f) folderMemo.set(k, f);
  return f;
}

// Hauptordner der App (darin je Sparte ein Ordner)
// fresh: wirklich bei Microsoft nachfragen (Zugriffsprüfung der gemeinsamen Ablage) – sonst gemerkt
export async function getAppFolder({ fresh = false } = {}) {
  if (!fresh && folderMemo.has("app")) return folderMemo.get("app");
  if (ablage) {
    const res = await gfetch(`${D()}/items/${iid(ablage.itemId)}`);
    if (res.ok) { const j = await res.json(); folderMemo.set("app", j); return j; }
    if (res.status === 403 || res.status === 404) throw new GraphError(res.status, "Kein Zugriff auf die gemeinsame Ablage – Freigabe fehlt oder wurde entfernt");
    throw await toError(res);
  }
  const a = (await getByPath(CONFIG.appFolder)) || (await createFolder(null, CONFIG.appFolder, "fail"));
  folderMemo.set("app", a);
  return a;
}

/* ---------- Ordner-Verzeichnis (seit 3.43) ----------
   Ist der Hauptordner nicht freigegeben (nur einzelne Ordner je Modul), findet die App die Ordner über ihre
   Kennungen in der Rechte-Datei (`ordner`, von Besitzer/Admins gepflegt). Sonst wie bisher über den Namen. */
let dirIds = {};
let noApp = false; // Hauptordner in dieser Sitzung nicht erreichbar
export function setDirIds(m) { dirIds = m && typeof m === "object" && !Array.isArray(m) ? { ...m } : {}; }
export function appReachable() { return !noApp; }
export function markNoApp() { if (ablage) noApp = true; }
export const DIR_KEYS = ["bv", "geraete", "doc", "nutzer", "mon", "kon", "ter", "tag"];
async function byId(key) {
  const id = dirIds[key];
  if (!id) throw new GraphError(403, "Kein Zugriff – Freigabe fehlt");
  const res = await gfetch(`${D()}/items/${iid(id)}?$select=id,name,eTag,folder,parentReference`);
  if (res.ok) return res.json();
  if (res.status === 403 || res.status === 404) throw new GraphError(res.status, "Kein Zugriff – Freigabe fehlt");
  throw await toError(res);
}
// Ordner eines Moduls direkt unter dem Hauptordner (key aus DIR_KEYS, name = Ordnername)
export async function appDir(key, name) {
  const k = "dir:" + key;
  if (folderMemo.has(k)) return folderMemo.get(k);
  if (!noApp) {
    try { const a = await getAppFolder(); const f = await ensureFolder(a.id, name); folderMemo.set(k, f); return f; }
    catch (e) { if (!ablage || !(e.status === 403 || e.status === 404) || !dirIds[key]) throw e; noApp = true; }
  }
  const f = await byId(key);
  folderMemo.set(k, f);
  return f;
}
// Ordner über seine Kennung aus dem Verzeichnis (z. B. nutzer = BauDoc/_daten/nutzer)
export async function dirById(key) {
  const k = "dir:" + key;
  if (folderMemo.has(k)) return folderMemo.get(k);
  const f = await byId(key);
  folderMemo.set(k, f);
  return f;
}
// Datei über ihre Kennung (z. B. die Rechte-Datei, wenn der Hauptordner nicht freigegeben ist)
export async function getJsonById(itemId, driveId, { owner = false } = {}) {
  const res = await gfetch(`${driveId ? `/drives/${iid(driveId)}` : D()}/items/${iid(itemId)}`, { owner });
  if (res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  const item = await res.json();
  const c = await fetchContent(item);
  return { data: await c.json(), eTag: item.eTag, id: item.id, modBy: userMail(item.lastModifiedBy), item };
}
// JSON-Datei im Ordner über ihren Namen (z. B. Rechte-Datei über das Besitzer-Konto, wenn die Kennung nicht passt)
export async function getJsonAt(parentId, name, { owner = false } = {}) {
  const res = await gfetch(`${D()}/items/${iid(parentId)}:/${enc(name)}`, { owner });
  if (res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  const item = await res.json();
  const c = await fetchContent(item);
  return { data: await c.json(), eTag: item.eTag, id: item.id, modBy: userMail(item.lastModifiedBy), item };
}
export async function putJsonById(itemId, obj, eTag, { owner = false } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (eTag) headers["If-Match"] = eTag;
  const res = await gfetch(`${D()}/items/${iid(itemId)}/content`, { method: "PUT", headers, body: JSON.stringify(obj, null, 1), owner });
  if (res.status === 412) return { conflict: true };
  if (!res.ok) throw await toError(res);
  const j = await res.json();
  return { eTag: j.eTag, id: j.id };
}

/* ---------- Merkzettel im EIGENEN OneDrive: welche gemeinsame Ablage nutze ich? ----------
   Damit jede weitere Installation (Home-Bildschirm-App am iPhone hat einen eigenen Speicher,
   neues Gerät, anderer Browser) die gemeinsame Ablage nach der Anmeldung von selbst findet. */
const POINTER = () => `${CONFIG.appFolder}/gemeinsame-ablage.json`;
export async function readAblagePointer() {
  const res = await gfetch(`${CONFIG.driveBase}/root:/${encPath(POINTER())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  const item = await res.json();
  const url = item["@microsoft.graph.downloadUrl"];
  const c = url ? await dlfetch(url) : await gfetch(`${CONFIG.driveBase}/items/${iid(item.id)}/content`);
  if (!c.ok) return null;
  const j = await c.json();
  return j && j.driveId && j.itemId ? { driveId: String(j.driveId), itemId: String(j.itemId), owner: String(j.owner || ""), ...(j.rightsId ? { rightsId: String(j.rightsId) } : {}) } : null;
}
export async function writeAblagePointer(a) {
  const res = await gfetch(`${CONFIG.driveBase}/root:/${encPath(POINTER())}:/content`, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ format: "stahlwork-ablage", driveId: a.driveId, itemId: a.itemId, owner: a.owner || "", ...(a.rightsId ? { rightsId: a.rightsId } : {}), at: new Date().toISOString() }, null, 1),
  });
  if (!res.ok) throw await toError(res);
}
export async function deleteAblagePointer() {
  const res = await gfetch(`${CONFIG.driveBase}/root:/${encPath(POINTER())}`);
  if (!res.ok) return;
  const item = await res.json();
  await gfetch(`${CONFIG.driveBase}/items/${iid(item.id)}`, { method: "DELETE" });
}

/* ---------- Freigabe des Hauptordners (nur der Besitzer der Ablage) ---------- */
export async function shareAppFolder(email) {
  const app = await getAppFolder();
  return gjson(`${D()}/items/${iid(app.id)}/invite`, {
    method: "POST", headers: JSON_HDR,
    body: JSON.stringify({ recipients: [{ email }], requireSignIn: true, sendInvitation: false, roles: ["write"] }),
  });
}
export async function unshareAppFolder(email) {
  const app = await getAppFolder();
  const j = await gjson(`${D()}/items/${iid(app.id)}/permissions`);
  const want = String(email).toLowerCase();
  let n = 0;
  for (const p of j.value || []) {
    if ((p.roles || []).includes("owner")) continue;
    if (permMail(p) === want) {
      await delPerm(app.id, p.id, {});
      n++;
    }
  }
  return n;
}

/* Zugriffe je Ordner (mit dem Besitzer-Konto, im eigenen OneDrive mit dem eigenen) */
const asOwner = () => ({ owner: !!ablage });
// alle Personen einer Freigabe (OneDrive kann mehrere Personen in einer Freigabe zusammenfassen)
const permMails = (p) => {
  const g = p.grantedToV2 || {};
  const us = [g.user, g.siteUser, p.grantedTo && p.grantedTo.user, ...(p.grantedToIdentitiesV2 || []).flatMap((x) => [x.user, x.siteUser]), ...(p.grantedToIdentities || []).map((x) => x.user)].filter(Boolean);
  const out = new Set();
  for (const u of us) {
    const m = String(u.email || u.userPrincipalName || String(u.loginName || "").split("|").pop() || "").toLowerCase();
    if (/^[^@\s]+@[^@\s]+$/.test(m)) out.add(m);
  }
  return [...out];
};
const permMail = (p) => permMails(p)[0] || "";
// direkt gesetzte Zugriffe (ohne geerbte, ohne Besitzer). mails = alle Personen der Freigabe;
// shared = mehrere Personen in einer Freigabe – wird nie einzeln gelöscht (sonst verlören alle anderen den Zugriff).
// Eine Einladung legt in OneDrive for Business meist einen Link „Bestimmte Personen“ an – mit einer Person zählt er als ihre Freigabe.
export async function listPerms(itemId) {
  const res = await gfetch(`${D()}/items/${iid(itemId)}/permissions`, asOwner());
  if (!res.ok) throw await toError(res);
  const j = await res.json();
  return (j.value || []).filter((p) => !p.inheritedFrom && !(p.roles || []).includes("owner"))
    .map((p) => { const mails = permMails(p); return { id: p.id, mail: mails[0] || "", mails, shared: mails.length > 1, role: (p.roles || []).includes("write") ? "write" : "read" }; })
    .filter((p) => p.mails.length);
}
// je Person eine eigene Freigabe (einzeln einladen) – so lässt sie sich später gezielt ändern oder entfernen
export async function invitePerms(itemId, mails, role) {
  for (const email of mails) {
    const res = await gfetch(`${D()}/items/${iid(itemId)}/invite`, { ...asOwner(), method: "POST", headers: JSON_HDR,
      body: JSON.stringify({ recipients: [{ email }], requireSignIn: true, sendInvitation: false, roles: [role] }) });
    if (!res.ok) throw await toError(res);
  }
}
export async function deletePerm(itemId, permId) { return delPerm(itemId, permId, asOwner()); }
async function delPerm(itemId, permId, opts) {
  const pid = String(permId || "");
  if (!/^[A-Za-z0-9!._=+\/-]{1,400}$/.test(pid)) throw new GraphError(400, "Ungültige Kennung");
  const res = await gfetch(`${D()}/items/${iid(itemId)}/permissions/${encodeURIComponent(pid)}`, { ...opts, method: "DELETE" });
  if (!res.ok && res.status !== 404) throw await toError(res);
}
// gehört das verbundene Besitzer-Konto wirklich zur Ablage?
export async function ownerDriveId() {
  const res = await gfetch(`${CONFIG.driveBase}?$select=id`, asOwner());
  if (!res.ok) throw await toError(res);
  return (await res.json()).id;
}

// Ordner der Sparte BauDoc: <Hauptordner>/BauDoc
// Ältere Ablage (BauDoc direkt in OneDrive oder unter einem früheren Hauptordner)
// wird als Ganzes verschoben – alle Verknüpfungen (IDs) bleiben dabei gültig.
export async function getRootFolder() {
  if (folderMemo.has("root")) return folderMemo.get("root");
  if (ablage) { const r = await appDir("doc", CONFIG.rootFolder); folderMemo.set("root", r); return r; }
  const app = CONFIG.appFolder;
  const path = `${app}/${CONFIG.rootFolder}`;
  const cur = await getByPath(path);
  if (cur) { folderMemo.set("root", cur); return cur; }
  const appF = (await getByPath(app)) || (await createFolder(null, app, "fail"));
  const olds = [CONFIG.rootFolder, ...(CONFIG.legacyAppFolders || []).map((a) => `${a}/${CONFIG.rootFolder}`)];
  for (const old of olds) {
    const o = await getByPath(old);
    if (o && o.folder && o.id !== appF.id) {
      await moveItem(o.id, appF.id);
      const moved = await getByPath(path);
      if (moved) return moved;
    }
  }
  return createFolder(appF.id, CONFIG.rootFolder, "fail");
}

export async function listChildren(itemId) {
  let url = `${D()}/items/${iid(itemId)}/children?$select=id,name,folder,file,eTag&$top=999`;
  const out = [];
  while (url) {
    const j = await gjson(url);
    out.push(...(j.value || []));
    url = j["@odata.nextLink"] || null;
  }
  return out;
}

// Element über seine Kennung (z. B. Ordner aus dem Verzeichnis, über das Besitzer-Konto)
export async function itemById(itemId, { owner = false } = {}) {
  const res = await gfetch(`${D()}/items/${iid(itemId)}?$select=id,name`, { owner });
  if (res.status === 404) return null;
  if (!res.ok) throw await toError(res);
  return res.json();
}
// genau diesen Namen setzen (kein Ausweichen auf „Name (2)“)
export async function renameExact(itemId, name, { owner = false } = {}) {
  touched(null); folderMemo.clear();
  const res = await gfetch(`${D()}/items/${iid(itemId)}`, { method: "PATCH", headers: JSON_HDR, body: JSON.stringify({ name }), owner });
  if (!res.ok) throw await toError(res);
  return res.json();
}
export async function renameItem(itemId, name) {
  touched(null);
  for (let i = 0; i < 5; i++) {
    const n = i ? `${name} (${i + 1})` : name;
    const res = await gfetch(`${D()}/items/${iid(itemId)}`, { method: "PATCH", headers: JSON_HDR, body: JSON.stringify({ name: n }) });
    if (res.ok) return res.json();
    if (res.status !== 409) throw await toError(res);
  }
  throw new GraphError(409, "Umbenennen nicht möglich – Name schon vergeben");
}

export async function moveItem(itemId, parentId) {
  touched(null);
  let res = await gfetch(`${D()}/items/${iid(itemId)}`, {
    method: "PATCH", headers: JSON_HDR, body: JSON.stringify({ parentReference: { id: parentId } }),
  });
  if (res.status === 409) {
    const item = await gjson(`${D()}/items/${iid(itemId)}`);
    res = await gfetch(`${D()}/items/${iid(itemId)}`, {
      method: "PATCH", headers: JSON_HDR,
      body: JSON.stringify({ parentReference: { id: parentId }, name: `${item.name} (${Date.now() % 10000})` }),
    });
  }
  if (!res.ok) throw await toError(res);
  return res.json();
}

export async function getItem(itemId) {
  const res = await gfetch(`${D()}/items/${iid(itemId)}?$select=id,name,parentReference`);
  if (res.ok) return res.json();
  if (res.status === 404) return null;
  throw await toError(res);
}

// Nur ausführen, wenn das Element wirklich im erwarteten Ordner liegt
// (Schutz gegen manipulierte Datendateien)
export async function isChildOf(itemId, parentId) {
  if (!itemId || !parentId) return false;
  const it = await getItem(itemId);
  return !!(it && it.parentReference && it.parentReference.id === parentId);
}

export async function deleteItemIn(itemId, parentId) {
  const it = await getItem(itemId);
  if (!it) return true; // schon weg
  if (!it.parentReference || it.parentReference.id !== parentId) {
    console.warn("Löschen verweigert: Element liegt nicht im erwarteten Ordner", itemId);
    return false;
  }
  await deleteItem(itemId);
  return true;
}

// Gelöschtes landet im OneDrive-Papierkorb
export async function deleteItem(itemId) {
  touched(null);
  const res = await gfetch(`${D()}/items/${iid(itemId)}`, { method: "DELETE" });
  if (res.ok || res.status === 404) return;
  throw await toError(res);
}

/* ---------- Dateien ---------- */
export async function uploadFile(parentId, name, blob, contentType = "application/octet-stream") {
  touched(parentId);
  if (blob.size <= SMALL_UPLOAD_MAX) {
    const res = await gfetch(`${D()}/items/${iid(parentId)}:/${enc(name)}:/content`, {
      method: "PUT", headers: { "Content-Type": contentType }, body: blob,
    });
    if (!res.ok) throw await toError(res);
    return res.json();
  }
  return uploadLarge(parentId, name, blob);
}

async function uploadLarge(parentId, name, blob) {
  const session = await gjson(`${D()}/items/${iid(parentId)}:/${enc(name)}:/createUploadSession`, {
    method: "POST", headers: JSON_HDR,
    body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }),
  });
  const CHUNK = 320 * 1024 * 10; // muss ein Vielfaches von 320 KiB sein
  let start = 0;
  let last = null;
  while (start < blob.size) {
    const end = Math.min(start + CHUNK, blob.size);
    let res = null;
    for (let a = 0; a < 4; a++) {
      try {
        res = await fetch(session.uploadUrl, {
          method: "PUT",
          headers: { "Content-Range": `bytes ${start}-${end - 1}/${blob.size}` },
          body: blob.slice(start, end),
        });
        if (res.ok || res.status < 500) break;
      } catch (e) {
        if (a === 3) throw new GraphError(0, "Upload abgebrochen (Verbindung)");
      }
      await sleep(1500 * (a + 1));
    }
    if (!res || !res.ok) throw await toError(res);
    last = res;
    start = end;
  }
  return last.json();
}

async function fetchContent(item) {
  const url = item["@microsoft.graph.downloadUrl"];
  const res = url ? await dlfetch(url) : await gfetch(`${D()}/items/${iid(item.id)}/content`);
  if (!res.ok) throw await toError(res);
  return res;
}

// ifChanged: Änderungskennzeichen des zuletzt gesehenen Stands – ist es gleich, wird der Inhalt NICHT geladen
export async function getJson(parentId, name, { ifChanged = null } = {}) {
  const item = await getChild(parentId, name);
  if (!item) return null;
  if (ifChanged && item.eTag === ifChanged) return { unchanged: true, eTag: item.eTag, id: item.id };
  const res = await fetchContent(item);
  return { data: await res.json(), eTag: item.eTag, id: item.id, modBy: userMail(item.lastModifiedBy) };
}
// Anmeldename (E-Mail) aus einer OneDrive-Angabe „erstellt/geändert von“ – diese Angaben setzt Microsoft, nicht die App
export function userMail(by) {
  const u = by && by.user;
  return String((u && (u.email || u.userPrincipalName)) || "").toLowerCase();
}
// Versionsverlauf einer Datei (neueste zuerst) und Inhalt einer früheren Fassung
export async function listVersions(itemId) {
  const j = await gjson(`${D()}/items/${iid(itemId)}/versions`);
  return j.value || [];
}
export async function getVersionJson(itemId, versionId) {
  const res = await gfetch(`${D()}/items/${iid(itemId)}/versions/${iid(versionId)}/content`);
  if (!res.ok) throw await toError(res);
  return res.json();
}

// eTag = nur überschreiben, wenn sich die Datei seitdem nicht geändert hat
export async function putJson(parentId, name, obj, eTag) {
  touched(parentId);
  const headers = { "Content-Type": "application/json" };
  if (eTag) headers["If-Match"] = eTag;
  const res = await gfetch(`${D()}/items/${iid(parentId)}:/${enc(name)}:/content`, {
    method: "PUT", headers, body: JSON.stringify(obj, null, 1),
  });
  if (res.status === 412) return { conflict: true };
  if (!res.ok) throw await toError(res);
  const j = await res.json();
  return { eTag: j.eTag, id: j.id };
}

export async function downloadBlob(itemId) {
  const item = await gjson(`${D()}/items/${iid(itemId)}`);
  const res = await fetchContent(item);
  return res.blob();
}

// Vorschaubild direkt von OneDrive (spart Datenvolumen)
export async function thumbnail(itemId) {
  const j = await gjson(`${D()}/items/${iid(itemId)}/thumbnails/0/medium`);
  try {
    const res = await fetch(j.url);
    if (res.ok) return { blob: await res.blob() };
  } catch {}
  return { url: j.url };
}

/* ---------- Umzug (seit 3.47): Ordnerinhalt mit Größe auflisten, Ziel-Ablage über das verbundene Konto ---------- */
// Inhalt eines Ordners der bisherigen Ablage (mit Größe – zum Vergleich nach dem Kopieren)
export async function listTree(itemId) {
  let url = `${D()}/items/${iid(itemId)}/children?$select=id,name,folder,file,eTag,size&$top=999`;
  const out = [];
  while (url) { const j = await gjson(url); out.push(...(j.value || [])); url = j["@odata.nextLink"] || null; }
  return out;
}
// Ziel: eigenes OneDrive des verbundenen Kontos (ownerAccount) – unabhängig von der derzeitigen Ablage
const TG = "/me/drive", TO = { owner: true };
export const target = {
  account: () => ownerAcc,
  async driveId() { return (await gjson(`${TG}?$select=id`, TO)).id; },
  async byPath(path) {
    const res = await gfetch(`${TG}/root:/${encPath(path)}`, TO);
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    throw await toError(res);
  },
  async createFolder(parentId, name) {
    const url = parentId ? `${TG}/items/${iid(parentId)}/children` : `${TG}/root/children`;
    return gjson(url, { ...TO, method: "POST", headers: JSON_HDR, body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) });
  },
  async list(itemId) {
    let url = `${TG}/items/${iid(itemId)}/children?$select=id,name,folder,file,size&$top=999`;
    const out = [];
    while (url) { const j = await gjson(url, TO); out.push(...(j.value || [])); url = j["@odata.nextLink"] || null; }
    return out;
  },
  async upload(parentId, name, blob) {
    if (blob.size <= SMALL_UPLOAD_MAX) return gjson(`${TG}/items/${iid(parentId)}:/${enc(name)}:/content`, { ...TO, method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: blob });
    const session = await gjson(`${TG}/items/${iid(parentId)}:/${enc(name)}:/createUploadSession`, { ...TO, method: "POST", headers: JSON_HDR, body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }) });
    return chunkUpload(session.uploadUrl, blob);
  },
  async putText(itemId, text) { return gjson(`${TG}/items/${iid(itemId)}/content`, { ...TO, method: "PUT", headers: JSON_HDR, body: text }); },
  async rename(itemId, name) { return gjson(`${TG}/items/${iid(itemId)}`, { ...TO, method: "PATCH", headers: JSON_HDR, body: JSON.stringify({ name }) }); },
  async remove(itemId) { const res = await gfetch(`${TG}/items/${iid(itemId)}`, { ...TO, method: "DELETE" }); if (!res.ok && res.status !== 404) throw await toError(res); },
  async invite(itemId, mails, role) {
    return gjson(`${TG}/items/${iid(itemId)}/invite`, { ...TO, method: "POST", headers: JSON_HDR, body: JSON.stringify({ recipients: mails.map((email) => ({ email })), requireSignIn: true, sendInvitation: false, roles: [role] }) });
  },
};
async function chunkUpload(uploadUrl, blob) {
  const CHUNK = 320 * 1024 * 10;
  let start = 0, last = null;
  while (start < blob.size) {
    const end = Math.min(start + CHUNK, blob.size);
    let res = null;
    for (let a = 0; a < 4; a++) {
      try { res = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Range": `bytes ${start}-${end - 1}/${blob.size}` }, body: blob.slice(start, end) }); if (res.ok || res.status < 500) break; }
      catch (e) { if (a === 3) throw new GraphError(0, "Upload abgebrochen (Verbindung)"); }
      await sleep(1500 * (a + 1));
    }
    if (!res || !res.ok) throw await toError(res);
    last = res; start = end;
  }
  return last.json();
}
