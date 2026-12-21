/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Projektleiter (PL) – Grunddatum eines BV (ab 3.37)

   Gespeichert am BV (p.pl, p.plMail, p.plAt) und über _BV/bauvorhaben.json auf alle Geräte
   verteilt (siehe sync.js syncBvIndex: die neuere Änderung gilt).
   Auswahl: nur Nutzer der App (Name aus der Geräteliste bzw. aus dem Anmeldenamen); freie Namen seit 3.44 nicht mehr
   (ältere freie Einträge bleiben stehen, bis sie geändert werden).
   Wird ein Nutzer der App als PL eingetragen, bekommt er das BV einmal als Favorit (siehe plFavorites);
   Hinweis in BauDoc nur, wenn ihn jemand anderes eingetragen hat.
========================================================= */
import * as od from "./onedrive.js";
import { S, saveSoon, allProjects, favoritesChanged } from "./store.js";
import { escapeHtml as h, toast, personName } from "./util.js";

const mailRe = /^[^@\s]{1,80}@[^@\s]{1,120}$/;
// „max.mustermann@firma.de“ -> „Max Mustermann“ (nur wenn kein Name bekannt ist)
export function nameFromMail(mail) {
  const local = String(mail || "").split("@")[0];
  return local.split(/[._-]+/).filter(Boolean).map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(" ");
}
// Namen von Personen überall einheitlich „Nachname, V.“ (seit 3.49, vorher „Nachname, Vorname“)
export const lastFirst = personName;
// angezeigter PL eines BV: Nutzer der App als „Nachname, V.“; ältere freie Namen wie eingetragen (mit Komma ebenfalls kurz)
export function plName(p) { return p && p.pl ? (p.plMail ? userName(p.plMail, nameKnown(p.plMail) ? "" : p.pl) : String(p.pl).includes(",") ? personName(p.pl) : p.pl) : ""; }
// Terminplan (PDF): wie überall
export const plShort = plName;
function me() { return String((od.getAccount && od.getAccount() || {}).username || "").toLowerCase(); }

// Namen der Nutzer aus der Geräteliste (je Gerät meldet die App Anmeldename + Name) – einmal am Tag nachladen
let loading = false;
export function loadPlNames(listDevices, onDone) {
  const st = S.state;
  const c = st.plNames && typeof st.plNames === "object" ? st.plNames : null;
  if (loading || !od.isConfigured() || (c && Date.now() - (c.at || 0) < 24 * 3600e3)) return;
  loading = true;
  listDevices().then((devs) => {
    const names = {};
    for (const d of devs || []) { const m = String(d.user || "").toLowerCase(); if (mailRe.test(m) && d.name) names[m] = String(d.name).slice(0, 80); }
    st.plNames = { at: Date.now(), names };
    saveSoon();
    if (onDone) onDone();
  }).catch((e) => console.warn("PL-Namen", e)).finally(() => { loading = false; });
}

// voller Name eines Nutzers der App: vom Gerät gemeldet, eigenes Profil, sonst aus dem Anmeldenamen
function fullName(m, hint = "") {
  const st = S.state;
  const known = (st.plNames && st.plNames.names) || {};
  return String(hint || known[m] || (m === me() && st.prefs && st.prefs.profile && st.prefs.profile.name) || nameFromMail(m)).trim().replace(/\s+/g, " ");
}
// voller Name bekannt (nicht nur aus dem Anmeldenamen geraten)?
export function nameKnown(mail) {
  const st = S.state, m = String(mail || "").toLowerCase();
  return !!(((st.plNames && st.plNames.names) || {})[m] || (m === me() && st.prefs && st.prefs.profile && st.prefs.profile.name));
}
const split = (n) => { const i = n.indexOf(","); if (i >= 0) return [n.slice(0, i).trim(), n.slice(i + 1).trim()]; const w = n.split(" "); return w.length < 2 ? [n, ""] : [w[w.length - 1], w[0]]; };
// alle bekannten Nutzer der App (Rechte-Datei, Geräteliste, eigenes Konto, eingetragene PL)
function knownMails() {
  const st = S.state, d = st.rightsData || {}, out = new Set();
  for (const m of [...Object.keys(d.users || {}), ...(d.admins || []), ...Object.keys((st.plNames && st.plNames.names) || {}), me()]) if (m) out.add(String(m).toLowerCase());
  for (const p of allProjects()) if (p.plMail) out.add(String(p.plMail).toLowerCase());
  return [...out].filter((m) => mailRe.test(m));
}
// „Nachname, V.“ – bei gleichem Nachnamen so viele Buchstaben des Vornamens wie nötig („Müller, Ma.“ / „Müller, Mo.“)
let memo = null, memoAt = 0;
function labels() {
  if (memo && Date.now() - memoAt < 1500) return memo;
  const ps = knownMails().map((m) => { const [l, f] = split(fullName(m)); return { m, l, f }; });
  memo = new Map(ps.map((x) => [x.m, label(x, ps)]));
  memoAt = Date.now();
  return memo;
}
function label(x, ps) {
  const f = x.f.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ]+/, "");
  if (!f) return x.l;
  const lk = x.l.toLowerCase(), fk = f.toLowerCase();
  const others = ps.filter((o) => o.m !== x.m && o.l.toLowerCase() === lk).map((o) => o.f.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ]+/, "").toLowerCase());
  let k = 1;
  while (k < f.length && others.some((o) => o.startsWith(fk.slice(0, k)))) k++;
  const pre = f.charAt(0).toUpperCase() + f.slice(1, k).toLowerCase();
  return x.l + ", " + pre + (k < f.length || f.length === 1 ? "." : "");
}
// Name eines Nutzers der App als „Nachname, V.“ (eindeutig unter allen bekannten Nutzern)
export function userName(mail, devName = "") {
  const m = String(mail || "").toLowerCase();
  if (!m) return "";
  const hit = !devName && labels().get(m);
  if (hit) return hit;
  const x = (() => { const [l, f] = split(fullName(m, devName)); return { m, l, f }; })();
  const ps = [...knownMails().filter((o) => o !== m).map((o) => { const [l, f] = split(fullName(o)); return { m: o, l, f }; }), x];
  return label(x, ps);
}
// kurz „Nachname, V.“ (Benutzerliste) – seit 3.49 ohnehin überall so
export const shortName = personName;

// Auswahlliste: Nutzer der App (aus der Rechte-Datei, Geräteliste, eigenes Konto und bisher eingetragene PL mit Anmeldenamen)
export function plCandidates() {
  const st = S.state;
  const known = (st.plNames && st.plNames.names) || {};
  const out = new Map(); // Name (klein) -> { name, mail }
  const used = new Set(); // Anmeldenamen schon in der Liste
  const add = (name, mail) => { const n = String(name || "").trim(); if (!n || (mail && used.has(mail))) return; const k = mail || n.toLowerCase(); if (!out.has(k) || (mail && !out.get(k).mail)) { out.set(k, { name: n, mail: mail || "" }); if (mail) used.add(mail); } };
  const mails = new Set();
  const d = st.rightsData || {};
  for (const m of Object.keys(d.users || {})) mails.add(String(m).toLowerCase());
  for (const m of d.admins || []) mails.add(String(m).toLowerCase());
  for (const m of Object.keys(known)) mails.add(m);
  const my = me();
  if (my) mails.add(my);
  for (const m of mails) {
    if (!mailRe.test(m)) continue;
    add(userName(m), m);
  }
  for (const p of allProjects()) if (p.pl && p.plMail) add(plName(p), p.plMail);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "de", { sensitivity: "base" }));
}

// PL eines BV setzen (Nutzer der App: Name + Anmeldename; leer = kein PL)
export function setPl(p, name, mail) {
  const n = String(name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const m = n && mailRe.test(String(mail || "")) ? String(mail).toLowerCase() : "";
  if ((p.pl || "") === n && (p.plMail || "") === m) return false;
  p.pl = n; p.plMail = m; p.plAt = Date.now();
  // sich selbst eingetragen: Favorit ja, aber ohne Hinweis „zugewiesen“ (siehe plFavorites)
  if (m && m === me()) { if (!S.state.plQuiet || typeof S.state.plQuiet !== "object") S.state.plQuiet = {}; S.state.plQuiet[p.id] = p.plAt; }
  saveSoon();
  return true;
}

// Eingabefeld mit Vorschlägen (wie die Ortsvorschläge): onPick(name, mail) bei Auswahl bzw. beim Verlassen
export function plField({ id = "", value = "", mail = "", placeholder = "Name", what = "Projektleiter" } = {}, onPick) {
  const box = document.createElement("div");
  box.className = "place-field pl-field";
  box.innerHTML = `<input type="text" ${id ? `id="${h(id)}"` : ""} class="pl-in" value="${h(value)}" placeholder="${h(placeholder)}" autocomplete="off" enterkeyhint="done" /><div class="place-list pl-list"></div>`;
  const input = box.querySelector(".pl-in"), list = box.querySelector(".pl-list");
  let cur = { name: value || "", mail: mail || "" };
  const show = () => {
    const q = input.value.trim().toLowerCase();
    const xs = plCandidates().filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 40);
    list.innerHTML = xs.map((c) => `<button type="button" class="place-opt" data-n="${h(c.name)}" data-m="${h(c.mail)}">${h(c.name)}</button>`).join("");
    // pointerdown statt click: Auswahl vor dem Verlassen des Feldes (wie die Ortsvorschläge)
    for (const b of list.querySelectorAll("[data-n]")) b.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(b.dataset.n, b.dataset.m); });
  };
  const pick = (name, m) => {
    input.value = name; list.innerHTML = "";
    if (name === cur.name && (m || "") === cur.mail) return;
    cur = { name, mail: m || "" };
    if (onPick) onPick(cur.name, cur.mail);
  };
  input.addEventListener("focus", show);
  input.addEventListener("input", show);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); if (e.key === "Escape" && list.innerHTML) { e.stopPropagation(); list.innerHTML = ""; } });
  input.addEventListener("blur", () => {
    setTimeout(() => { list.innerHTML = ""; }, 120);
    const v = input.value.trim().replace(/\s+/g, " ");
    if (v === cur.name) return;
    if (!v) { pick("", ""); return; }
    // getippt: passt der Name genau (oder eindeutig als Teil) zu einem Nutzer der App, diesen übernehmen – freie Namen nicht
    const xs = plCandidates(), q = v.toLowerCase();
    const parts = xs.filter((c) => c.name.toLowerCase().includes(q));
    const hit = xs.find((c) => c.name.toLowerCase() === q) || (parts.length === 1 ? parts[0] : null);
    if (hit) { pick(hit.name, hit.mail); return; }
    input.value = cur.name;
    toast(`${what}: bitte einen Nutzer der App aus der Liste wählen.`, "warn", 5000);
  });
  box.value = () => ({ ...cur });
  return box;
}

/* ---------- Neues BV als PL zugewiesen: einmal als Favorit (nur mit BauDoc-Recht) ----------
   Je BV gemerkt, welche Zuweisung schon behandelt ist (Zeitstempel); Zuweisungen älter als 30 Tage lösen nichts mehr aus.
   Wieder entfernte Favoriten bleiben entfernt – erst eine neue Zuweisung fügt das BV erneut hinzu. */
export function plFavorites(canFav) {
  const st = S.state;
  const my = me();
  if (!my) return [];
  const old = Date.now() - 30 * 24 * 3600e3;
  const seen = st.plSeen && typeof st.plSeen === "object" ? st.plSeen : (st.plSeen = {});
  const quiet = st.plQuiet && typeof st.plQuiet === "object" ? st.plQuiet : (st.plQuiet = {});
  const hits = [], hint = [];
  let changed = false;
  for (const p of allProjects()) {
    const at = Number(p.plAt) || 0;
    if (!p.number || p.plMail !== my || at <= old || at <= (seen[p.id] || 0)) continue;
    seen[p.id] = at; changed = true;
    if (canFav && !p.fav) {
      p.fav = true;
      const x = { number: p.number, title: p.title || "", id: p.id };
      hits.push(x);
      if (quiet[p.id] !== at) hint.push(x); // selbst eingetragen: kein Hinweis
    }
  }
  for (const [id, at] of Object.entries(seen)) if (at <= old) { delete seen[id]; changed = true; }
  for (const [id, at] of Object.entries(quiet)) if (at <= old || (seen[id] || 0) >= at) { delete quiet[id]; changed = true; }
  if (hits.length) favoritesChanged();
  if (hint.length) st.plHint = [...(Array.isArray(st.plHint) ? st.plHint : []), ...hint].slice(-5);
  if (changed) saveSoon();
  return hits;
}
