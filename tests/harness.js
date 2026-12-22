/* Test-Umgebung: Fake-OneDrive (Microsoft Graph) + Fake-Anmeldung (MSAL), mehrere Geräte/Nutzer.
   Nur erfundene Testdaten (Domäne firma.test). Start: siehe tests/README.md */
const { chromium } = require("playwright");
const BASE = process.env.BASE || "http://localhost:8123/";
const OWNER = "test@firma.test";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "*" };

// ---------- Fake-Ablage ----------
const items = new Map(); // id -> { id, drive, name, parentId, folder, content, eTag, by }
const drives = new Map(); // driveId -> rootId
let seq = 0;
const nid = () => "it" + (++seq).toString(36) + "x" + Math.random().toString(36).slice(2, 7);
const driveOwner = new Map(); // driveId -> Anmeldename des Besitzers
function driveOf(mail) {
  const d = mail === OWNER ? "drv1" : "drv-" + mail.replace(/[^a-z0-9]/gi, "");
  driveOwner.set(d, mail);
  if (!drives.has(d)) { const r = { id: "root-" + d, drive: d, name: "root", parentId: null, folder: true, eTag: "e1", by: mail }; items.set(r.id, r); drives.set(d, r.id); }
  return d;
}
driveOf(OWNER);
const kids = (id) => [...items.values()].filter((x) => x.parentId === id);
const child = (id, name) => kids(id).find((x) => x.name.toLowerCase() === String(name).toLowerCase());
function findByPath(p, drive = "drv1") { let it = items.get(drives.get(drive)); for (const part of p.split("/")) it = it && child(it.id, part); return it || null; }
const children = (id) => kids(id);
function mkFolder(parentId, name, by = OWNER) { const p = items.get(parentId); const f = { id: nid(), drive: p.drive, name, parentId, folder: true, eTag: "e" + nid(), by }; items.set(f.id, f); return f; }
function putFile(parentId, name, content, by = OWNER) {
  const p = items.get(parentId);
  let f = child(parentId, name);
  if (!f) { f = { id: nid(), drive: p.drive, name, parentId, folder: false }; items.set(f.id, f); }
  f.content = Buffer.isBuffer(content) ? content : Buffer.from(content);
  f.eTag = "e" + nid(); f.by = by;
  return f;
}
function ensurePath(path, drive = "drv1") {
  let it = items.get(drives.get(drive));
  for (const part of path.split("/").filter(Boolean)) it = child(it.id, part) || mkFolder(it.id, part);
  return it;
}
function rmTree(id) { for (const k of kids(id)) rmTree(k.id); items.delete(id); }
function pathOf(it) { const parts = []; while (it && it.parentId) { parts.unshift(it.name); it = items.get(it.parentId); } return parts.join("/"); }
function json(it) {
  const o = { id: it.id, name: it.name, eTag: it.eTag, cTag: it.eTag, size: it.folder ? 0 : it.content.length,
    parentReference: { id: it.parentId, driveId: it.drive }, lastModifiedBy: { user: { email: it.by } }, createdBy: { user: { email: it.by } } };
  if (it.folder) o.folder = { childCount: kids(it.id).length }; else { o.file = { mimeType: "application/octet-stream" }; o["@microsoft.graph.downloadUrl"] = "https://graph.microsoft.com/dl/" + it.id; }
  return o;
}
const deleted = [];
// Zugriffsprüfung wie OneDrive (nur wenn eingeschaltet): Besitzer darf alles, sonst Freigaben am Element oder darüber
const acl = { on: false };
function roleOf(user, it) {
  if (driveOwner.get(it.drive) === user) return "write";
  let r = null;
  for (let n = it; n; n = items.get(n.parentId)) for (const p of n.perms || []) if (p.mails.includes(user)) r = r === "write" || p.role === "write" ? "write" : "read";
  return r;
}
function permsJson(it) {
  const out = [{ id: "own-" + it.drive, roles: ["owner"], grantedToV2: { user: { email: driveOwner.get(it.drive) } } }];
  // wie OneDrive for Business: mehrere Personen in einer Einladung = EINE Freigabe (grantedToIdentitiesV2)
  // Einladung (invite) = Link „Bestimmte Personen“ mit grantedToIdentitiesV2, wie OneDrive for Business
  const pj = (p) => (p.link ? { id: p.id, roles: [p.role], link: { scope: "users", type: p.role === "write" ? "edit" : "view" }, grantedToIdentitiesV2: p.mails.map((email) => ({ user: { email } })) }
    : p.mails.length > 1 ? { id: p.id, roles: [p.role], grantedToIdentitiesV2: p.mails.map((email) => ({ user: { email } })) } : { id: p.id, roles: [p.role], grantedToV2: { user: { email: p.mails[0] } } });
  for (const p of it.perms || []) out.push(pj(p));
  for (let n = items.get(it.parentId); n; n = items.get(n.parentId)) for (const p of n.perms || []) out.push({ ...pj(p), inheritedFrom: { id: n.id } });
  return out;
}
function setPerm(it, mail, role, link = false) { it.perms = it.perms || []; it.perms.push({ id: "pm" + nid(), mails: [].concat(mail).map((x) => String(x).toLowerCase()), role, link }); }
// wie OneDrive: wer den Zugriff (mindestens diese Stufe) schon erbt, bekommt durch eine Einladung keine eigene Freigabe
const inheritedRole = (user, it) => { let r = null; for (let n = items.get(it.parentId); n; n = items.get(n.parentId)) for (const p of n.perms || []) if (p.mails.includes(user)) r = r === "write" || p.role === "write" ? "write" : "read"; return r; };
const uploads = new Map();

async function graph(route) {
  const req = route.request();
  const url = new URL(req.url());
  const method = req.method();
  const ok = (body, status = 200) => route.fulfill({ status, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const err = (status, msg = "x") => route.fulfill({ status, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify({ error: { code: String(status), message: msg } }) });
  if (method === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
  const user = String(req.headers()["authorization"] || "").replace(/^Bearer /, "") || OWNER;
  let path = decodeURIComponent(url.pathname);
  if (path.startsWith("/dl/")) { const it = items.get(path.slice(4)); return it ? route.fulfill({ status: 200, headers: CORS, body: it.content }) : err(404); }
  if (path.startsWith("/upl/")) { // Upload in Teilen (Content-Range)
    const [, , pid, nm, by] = url.pathname.split("/").map(decodeURIComponent);
    const key = pid + "|" + nm; const buf = uploads.get(key) || [];
    const r = (req.headers()["content-range"] || "").match(/bytes (\d+)-(\d+)\/(\d+)/);
    buf.push(req.postDataBuffer()); uploads.set(key, buf);
    if (r && Number(r[2]) + 1 >= Number(r[3])) { uploads.delete(key); return ok(json(putFile(pid, nm, Buffer.concat(buf), by)), 201); }
    return ok({ nextExpectedRanges: [] }, 202);
  }
  path = path.replace(/^\/v1\.0/, "");
  if (path === "/me") return ok({ displayName: user, mail: user, userPrincipalName: user, givenName: "", surname: "" });
  let drive;
  let m;
  if (path.startsWith("/me/drive")) { drive = driveOf(user); path = path.slice("/me/drive".length); }
  else if ((m = path.match(/^\/drives\/([^/]+)/))) { drive = m[1]; path = path.slice(m[0].length); if (!drives.has(drive)) return err(404); }
  else return err(404);
  if (path === "" ) return ok({ id: drive });
  if (acl.on) { // Zugriff prüfen
    let it = null, mm2;
    if ((mm2 = path.match(/^\/items\/([^/:]+)/))) it = items.get(mm2[1]);
    else if (path.startsWith("/root")) it = items.get(drives.get(drive));
    if (it) {
      const permOp = /\/(permissions|invite)/.test(path);
      const r = roleOf(user, it);
      const need = method === "GET" && !permOp ? "read" : "write";
      if (permOp && driveOwner.get(it.drive) !== user) return err(403, "nur Besitzer");
      if (!r) return err(404, "itemNotFound"); // wie OneDrive: ohne Zugriff „nicht gefunden“
      if (need === "write" && r !== "write") return err(403, "accessDenied");
    }
  }
  const body = req.postDataBuffer();
  const bodyJ = () => { try { return JSON.parse(body.toString()); } catch { return {}; } };
  const ifMatch = req.headers()["if-match"];
  // /root:/a/b[:/content]
  if ((m = path.match(/^\/root:\/(.+?)(:\/content)?$/))) {
    const p = m[1];
    if (m[2] && method === "PUT") { const parts = p.split("/"); const name = parts.pop(); const dir = ensurePath(parts.join("/"), drive); return ok(json(putFile(dir.id, name, body || Buffer.alloc(0), user)), 201); }
    const it = findByPath(p, drive);
    if (!it) return err(404);
    if (method === "DELETE") { rmTree(it.id); return route.fulfill({ status: 204, headers: CORS }); }
    return ok(json(it));
  }
  if (path === "/root/children" && method === "POST") return createIn(drives.get(drive));
  if ((m = path.match(/^\/items\/([^/:]+)(.*)$/))) {
    const it = items.get(m[1]);
    const rest = m[2];
    if (!it) return err(404);
    let mm;
    if ((mm = rest.match(/^:\/(.+?):\/createUploadSession$/)) && method === "POST") return ok({ uploadUrl: "https://graph.microsoft.com/upl/" + it.id + "/" + encodeURIComponent(mm[1]) + "/" + encodeURIComponent(user) });
    if ((mm = rest.match(/^:\/(.+?):\/content$/)) && method === "PUT") {
      const ex = child(it.id, mm[1]);
      if (ifMatch && ex && ex.eTag !== ifMatch) return err(412);
      if (ifMatch && !ex) return err(412);
      return ok(json(putFile(it.id, mm[1], body || Buffer.alloc(0), user)), 201);
    }
    if ((mm = rest.match(/^:\/(.+?)$/)) && method === "GET") { const c = child(it.id, mm[1]); return c ? ok(json(c)) : err(404); }
    if (rest === "/children" && method === "GET") return ok({ value: kids(it.id).map(json) });
    if (rest === "/children" && method === "POST") return createIn(it.id);
    if (rest === "/content" && method === "GET") return route.fulfill({ status: 200, headers: CORS, body: it.content || Buffer.alloc(0) });
    if (rest === "/content" && method === "PUT") { if (ifMatch && it.eTag !== ifMatch) return err(412); it.content = body; it.eTag = "e" + nid(); it.by = user; return ok(json(it)); }
    if (rest === "/permissions" && method === "GET") return ok({ value: permsJson(it) });
    if (rest === "/invite" && method === "POST") { const b = bodyJ(); for (const role of b.roles || []) { const ms = (b.recipients || []).map((r) => String(r.email).toLowerCase()).filter((m) => { const ir = inheritedRole(m, it); return !(ir === "write" || ir === role); }); if (ms.length) setPerm(it, ms, role, true); } return ok({ value: [] }); }
    if (rest.startsWith("/permissions/") && method === "DELETE") { const pid = decodeURIComponent(rest.slice(13)); it.perms = (it.perms || []).filter((p) => p.id !== pid); return route.fulfill({ status: 204, headers: CORS }); }
    if (rest === "/versions") return ok({ value: [] });
    if (rest.startsWith("/thumbnails")) return err(404);
    if (rest === "" && method === "GET") return ok(json(it));
    if (rest === "" && method === "DELETE") { deleted.push(pathOf(it)); rmTree(it.id); return route.fulfill({ status: 204, headers: CORS }); }
    if (rest === "" && method === "PATCH") {
      const b = bodyJ();
      const parent = b.parentReference && b.parentReference.id ? b.parentReference.id : it.parentId;
      const name = b.name || it.name;
      const ex = child(parent, name);
      if (ex && ex.id !== it.id) return err(409);
      it.parentId = parent; it.name = name; it.eTag = "e" + nid();
      return ok(json(it));
    }
  }
  return err(400, "fake: " + method + " " + path);
  function createIn(parentId) {
    const b = bodyJ();
    const ex = child(parentId, b.name);
    if (ex) { if (b["@microsoft.graph.conflictBehavior"] === "fail") return err(409); return ok(json(ex)); }
    return ok(json(mkFolder(parentId, b.name, user)), 201);
  }
}

const FAKE_MSAL = `window.msal = (function(){
  class InteractionRequiredAuthError extends Error {}
  const acc = () => { const u = localStorage.getItem("__user") || "${OWNER}"; return { username: u, name: localStorage.getItem("__name") || "Nutzer, Test", homeAccountId: u, localAccountId: u }; };
  class PublicClientApplication {
    constructor() {}
    async initialize() {}
    async handleRedirectPromise() { return null; }
    getAllAccounts() { const o = localStorage.getItem("__owner"); return o ? [acc(), { username: o, name: localStorage.getItem("__ownerName") || o, homeAccountId: o, localAccountId: o }] : [acc()]; }
    setActiveAccount() {}
    getActiveAccount() { return acc(); }
    async acquireTokenSilent(o) { window.__silentOpts = o; if (localStorage.getItem("__hangSilent") === "1") return new Promise(() => {}); if (localStorage.getItem("__grantExpired") === "1") { const e = new Error("invalid_grant: 700084 - AADSTS700084: The refresh token was issued to a single page app (SPA), and therefore has a fixed, limited lifetime of 1.00:00:00"); e.errorCode = "invalid_grant"; e.errorMessage = e.message; throw e; } const u = (o && o.account && o.account.username) || acc().username; if (localStorage.getItem("__ownerFail") === "1" && u === localStorage.getItem("__owner")) throw new InteractionRequiredAuthError("abgelaufen"); return { accessToken: u }; }
    loginRedirect() {} logoutRedirect() {}
  }
  return { PublicClientApplication, InteractionRequiredAuthError, CacheLookupPolicy: { Default: 0, AccessToken: 1, AccessTokenAndRefreshToken: 2 } };
})();`;

async function newDevice(browser, { user = OWNER, name = "Nutzer, Test", viewport = { width: 1300, height: 900 }, mobile = false } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: "block", acceptDownloads: true, ...(mobile ? { hasTouch: true, isMobile: true } : {}) });
  await ctx.addInitScript(([u, n]) => { try { if (!localStorage.getItem("__user")) { localStorage.setItem("__user", u); localStorage.setItem("__name", n); } } catch {} }, [user, name]);
  await ctx.route("https://graph.microsoft.com/**", graph);
  await ctx.route("**/vendor/msal-browser.min.js", (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: FAKE_MSAL }));
  await ctx.route("**/js/config.js", async (r) => {
    const res = await r.fetch();
    const src = (await res.text()).replace(/orgDomains: \[[^\]]*\]/, 'orgDomains: ["firma.test"]');
    return r.fulfill({ status: 200, contentType: "application/javascript", body: src });
  });
  await ctx.route(/openstreetmap/, (r) => r.abort());
  await ctx.route(/api\.brightsky\.dev/, (r) => r.abort()); // Tests können eine eigene Wetter-Antwort davor setzen
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e && e.message || e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("dialog", (d) => { (page.__dialogs = page.__dialogs || []).push(d.message()); const a = page.__answer ? page.__answer(d.message()) : true; a ? d.accept() : d.dismiss(); });
  return { ctx, page, errors };
}
async function waitSync(page, ms = 20000) {
  await page.waitForFunction(() => window.__appReady, null, { timeout: ms });
  await page.waitForTimeout(500);
  await page.evaluate(async () => { const s = await import("/js/sync.js"); await s.run({ full: true }); });
  await page.waitForTimeout(300);
}
const OUT = require("path").join(__dirname, "out");
require("fs").mkdirSync(OUT + "/shots", { recursive: true }); require("fs").mkdirSync(OUT + "/dl", { recursive: true });
const assert = (c, msg) => { if (!c) throw new Error("FEHLER: " + msg); console.log("  ✓ " + msg); };
module.exports = { OUT, chromium, BASE, OWNER, items, drives, driveOf, acl, roleOf, setPerm, findByPath, children, putFile, ensurePath, pathOf, newDevice, waitSync, assert, deleted, CORS };
