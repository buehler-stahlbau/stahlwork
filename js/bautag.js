/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Bautagesbericht (Recht „BauTag“, Reiter in BauMon): Daten und Abgleich

   Ablage in OneDrive (Ordner „BauTag“, bis 3.48.3 „Baustelle“, mit eigener Freigabe):
     Stahlwork/BauTag/_daten/bautag.json   <- Berichte (Datensätze mit ID, Änderungszeit, Grabsteinen – wie BauMon)
     Stahlwork/BauTag/_daten/auszug.json   <- Auszug der Montageplanung ohne Monteur-Namen: je Tag, BV und Trupp
                                                 Anzahl Personen, Geräte und der Richtmeister (Anmeldename). Schreiben
                                                 Geräte mit BauMon-Recht bei jeder Änderung; Nutzer ohne BauMon lesen ihn.
     Stahlwork/BauTag/PDF/<BV> Bautagesbericht KW…pdf
   Berichte, deren Tag länger als 120 Tage zurückliegt, liegen je Jahr in bautag-archiv-JJJJ.json (siehe plan-archive.js).

   Fällig ist ein Bericht je BV, Tag und Trupp, wenn laut Planung mindestens eine Person anwesend ist.
   Zuständig ist der Richtmeister des Trupps (in BauMon mit „Nutzer der App“ verknüpft), sonst der Montageleiter.
   Rechte: verwalten (mit BauMon) = alles; schreiben = nur eigene eingeteilte Tage, nach dem Abschicken nicht mehr änderbar;
   lesen = alle BV ansehen und PDF.
   Nummern: laufend je BV nach Datum; fest, sobald der Bericht in einer PDF des Montageleiters stand (siehe nrLabels).
========================================================= */
import * as od from "./onedrive.js";
import { CONFIG } from "./config.js";
import { S, saveSoon } from "./store.js";
import { newId } from "./util.js";
import { makeArchive } from "./plan-archive.js";
import { today, addDays } from "./plan-core.js";
import * as M from "./baumon.js";

export const KINDS = ["berichte"];
const FILE = "bautag.json";
const AUSZUG = "auszug.json";
const TOMB_MAX_AGE = 180 * 24 * 3600 * 1000;
const STALE_AGE = 150 * 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const KEEP_DAYS = 120;     // so lange bleiben Berichte in der Hauptdatei
export const PLAN_BACK = 365;     // Auszug/Planung: so weit zurück
export const PLAN_AHEAD = 14;     // … und voraus (künftige Tage zeigt die App nicht)
export const DONE_DAYS = 7;       // vollständige BV bleiben so lange in der Liste
export const WX = { sonnig: "sonnig", bewoelkt: "bewölkt", regen: "Regen", schnee: "Schnee" };
export const GRUENDE = ["Schlechtwetter", "Material fehlt", "Baustelle nicht frei", "Sonstiges"];

/* ---------- Rechte ---------- */
function R() {
  if (!od.isConfigured || !od.isConfigured() || !od.getAblage()) {
    const r = S.state.rights;
    return r && r.owner && od.isConfigured() ? r : { tag: true, tagWrite: true, tagAdmin: true, mon: true };
  }
  return S.state.rights || {};
}
export const canSee = () => !!R().tag;
export const canWrite = () => !!R().tagWrite;
export const canAdmin = () => !!R().tagAdmin;
export const canPdf = () => canAdmin() || (canSee() && !canWrite());
export function me() { return String(((od.getAccount && od.getAccount()) || {}).username || "").toLowerCase(); }

/* ---------- Zustand ---------- */
let checked = null;
export function tag() {
  const st = S.state;
  if (!st.tag || typeof st.tag !== "object" || Array.isArray(st.tag)) st.tag = {};
  const m = st.tag;
  if (!m.data || typeof m.data !== "object") m.data = {};
  for (const k of KINDS) if (!m.data[k] || typeof m.data[k] !== "object" || Array.isArray(m.data[k])) m.data[k] = {};
  if (!m.tomb || typeof m.tomb !== "object") m.tomb = {};
  if (typeof m.rev !== "number") m.rev = 0;
  if (checked !== m) checked = m;
  return m;
}

/* ---------- Archiv ---------- */
const ARCH = makeArchive({
  key: "bautag", format: "stahlwork-bautag-archiv", ends: { berichte: (r) => r.day }, keepDays: KEEP_DAYS,
  clean: (kind, r) => cleanRecord(kind, r), state: () => tag(), canEdit: () => canWrite(), folder: () => dataDir(),
});
export const archive = ARCH;
export async function tagDir() { return od.appDir("tag", CONFIG.tagFolder || "BauTag"); }
export async function dataDir() { return od.ensureFolder((await tagDir()).id, CONFIG.dataFolder); }

export function list(kind = "berichte") {
  const main = tag().data[kind];
  const out = Object.values(main);
  for (const r of ARCH.records(kind)) if (!main[r.id]) out.push(r);
  return out;
}
export function get(id, kind = "berichte") {
  if (!id) return null;
  const r = tag().data[kind][id];
  if (r) return r;
  const hit = ARCH.find(kind, id);
  return hit ? hit.rec : null;
}
let lastStamp = 0;
export function put(rec, kind = "berichte") {
  const m = tag();
  if (!rec.id) rec.id = newId();
  rec.updatedAt = lastStamp = Math.max(Date.now(), lastStamp + 1);
  const hit = !m.data[kind][rec.id] ? ARCH.find(kind, rec.id) : null;
  if (hit) {
    const y = ARCH.isOld(kind, rec) ? ARCH.yearOf(kind, rec) : null;
    if (y !== hit.y) ARCH.drop(hit.y, kind, rec.id, rec.updatedAt - 1);
    if (y) { ARCH.write(y, kind, rec); m.rev++; return rec; }
  }
  if (!m.edited || typeof m.edited !== "object") m.edited = {};
  m.edited[rec.id] = 1;
  m.data[kind][rec.id] = rec;
  m.dirty = true;
  m.rev++;
  saveSoon();
  return rec;
}
export function remove(id, kind = "berichte") {
  const m = tag();
  if (!m.data[kind][id]) {
    const hit = ARCH.find(kind, id);
    if (hit) { ARCH.drop(hit.y, kind, id); m.rev++; }
    return;
  }
  delete m.data[kind][id];
  m.tomb[id] = Date.now();
  m.dirty = true;
  m.rev++;
  saveSoon();
}

/* ---------- Baustelle ---------- */
export const keyOf = (x) => (x.bvNumber ? "#" + x.bvNumber : "n:" + String(x.baustelle || "").trim().toLowerCase());
export const siteLabel = (x) => [x.bvNumber, x.baustelle].filter(Boolean).join(" ") || "Baustelle";

/* ---------- Planung je Tag (aus BauMon bzw. aus dem Auszug) ----------
   [{ d, k, bv, n, t, tn, rn, rm, rms, ra, p, g }] – Tag, Baustellen-Schlüssel, BV-Nr., Bezeichnung, Trupp-ID, Trupp-Name(n),
   Name(n) der Richtmeister, erster Richtmeister und alle Richtmeister (Anmeldenamen), Richtmeister an dem Tag abwesend (Art der Abwesenheit bzw.
   „frei“; im Auszug nur „1“, ohne Grund), Anzahl Personen, Geräte. Ein Bericht je BV und Tag für alle auf der Baustelle:
   Mehrere Trupps an einem Tag werden zusammengefasst (Personen addiert, jeder ihrer Richtmeister darf schreiben).
   Der Bericht bleibt auch bei Abwesenheit den Richtmeistern zugeordnet. */
export const rmsOf = (s) => (s && Array.isArray(s.rms) && s.rms.length ? s.rms : s && s.rm ? [s.rm] : []);
const TN_SEP = " / ";
export const truppText = (tn) => (tn ? (String(tn).includes(TN_SEP) ? "Trupps " : "Trupp ") + tn : "");
// wer an dem Tag zuständig ist: Namen der Richtmeister, sonst der Trupp (kurz für Tabellen, lang für Kopfzeilen)
export const crewShort = (rn, tn) => rn || truppText(tn);
export const crewLong = (rn, tn) => (rn ? "Richtmeister " + rn : truppText(tn));
const joinNames = (xs) => [...new Set(xs.flatMap((v) => String(v || "").split(TN_SEP)).filter(Boolean))].join(TN_SEP);
function mergeDays(rows) {
  const by = new Map();
  for (const r of rows) { const id = `${r.d}|${r.k}`; if (!by.has(id)) by.set(id, []); by.get(id).push(r); }
  const out = [];
  for (const g of by.values()) {
    if (g.length === 1) { out.push({ ...g[0], rms: rmsOf(g[0]) }); continue; }
    // Trupps mit Richtmeister zuerst, dann nach Name
    g.sort((a, b) => (rmsOf(a).length ? 0 : 1) - (rmsOf(b).length ? 0 : 1) || String(a.tn).localeCompare(String(b.tn)));
    const rms = [...new Set(g.flatMap(rmsOf))];
    const withRm = g.filter((r) => rmsOf(r).length);
    const f = g[0];
    out.push({
      d: f.d, k: f.k, bv: (g.find((r) => r.bv) || f).bv || "", n: (g.find((r) => r.n) || f).n || "", t: f.t,
      tn: joinNames(g.map((r) => r.tn)), rn: joinNames(g.map((r) => r.rn)), rm: rms[0] || "", rms,
      ra: withRm.length && withRm.every((r) => r.ra) ? withRm[0].ra : "", // abwesend nur, wenn keiner der Richtmeister da ist
      p: g.reduce((a, r) => a + (Number(r.p) || 0), 0), g: [...new Set(g.flatMap((r) => r.g || []))],
    });
  }
  return out.sort((a, b) => a.d.localeCompare(b.d) || a.k.localeCompare(b.k));
}
let liveCache = { key: "", rows: [] };
export function planLive() {
  const t = today();
  const from = addDays(t, -PLAN_BACK), to = addDays(t, PLAN_AHEAD);
  const mm = M.mon();
  const ck = `${mm.rev}|${t}|${M.list("einsaetze").length}`;
  if (liveCache.key === ck) return liveCache.rows;
  // Abwesenheiten je Person (schnell nachschlagen)
  const abw = new Map();
  for (const a of M.list("abwesenheiten")) { if (!a.monteurId) continue; if (!abw.has(a.monteurId)) abw.set(a.monteurId, []); abw.get(a.monteurId).push(a); }
  const absOf = (pid, d) => (abw.get(pid) || []).find((a) => a.von <= d && a.bis >= d) || null;
  const absent = (pid, d) => !!absOf(pid, d);
  const bueh = M.list("buehnen");
  const map = new Map();
  for (const e of M.list("einsaetze")) {
    if (!e.von || !e.bis || e.bis < from || e.von > to) continue;
    const tr = e.truppId ? M.get("trupps", e.truppId) : null;
    const f = tr && tr.fuehrerId ? M.get("monteure", tr.fuehrerId) : null;
    const rm = f && M.kind(f) === "rm" && f.user ? String(f.user).toLowerCase() : "";
    const rn = f && M.kind(f) === "rm" ? String(f.name || "").trim() : "";
    const tn = tr ? M.truppName(tr) : "Ohne Trupp";
    const k = keyOf(e);
    const site = bueh.filter((b) => M.sameSite(b, e));
    for (let d = e.von > from ? e.von : from; d <= e.bis && d <= to; d = addDays(d, 1)) {
      let p = 0;
      for (const pid of e.monteure || []) if (!((e.off || {})[pid] || []).includes(d) && !absent(pid, d)) p++;
      for (const la of e.leiharbeiter || []) if (M.leihPresent(e, la, d)) p++;
      if (!p) continue;
      const g = [];
      for (const b of site) if (b.von && b.bis && b.von <= d && b.bis >= d && !(b.abgemeldetAm && b.abgemeldetAm < d)) g.push(b.typ || "Hebebühne");
      if (e.kran) g.push(e.kran);
      // Richtmeister an diesem Tag nicht da (krank, Urlaub … bzw. im Einsatz an dem Tag frei)
      const fa = rm && f ? absOf(f.id, d) : null;
      const ra = !rm || !f ? "" : fa ? String(fa.typ || "abwesend") : ((e.off || {})[f.id] || []).includes(d) ? "frei" : "";
      const id = `${d}|${k}|${e.truppId || ""}`;
      const cur = map.get(id);
      if (cur) { cur.p += p; for (const x of g) if (!cur.g.includes(x)) cur.g.push(x); if (ra && !cur.ra) cur.ra = ra; continue; }
      map.set(id, { d, k, bv: e.bvNumber || "", n: e.baustelle || "", t: e.truppId || "", tn, rn, rm, ra, p, g: [...new Set(g)] });
    }
  }
  const rows = mergeDays([...map.values()]);
  liveCache = { key: ck, rows };
  return rows;
}
const useLive = () => !!R().mon;
let azCache = { src: null, rows: [] };
export function plan() {
  if (useLive()) return planLive();
  const a = tag().auszug;
  const src = a && Array.isArray(a.tage) ? a.tage : null;
  if (!src) return [];
  if (azCache.src !== src) azCache = { src, rows: mergeDays(src) }; // auch ältere Auszüge (je Trupp) zusammenfassen
  return azCache.rows;
}
function cleanPlanRow(x) {
  if (!x || typeof x !== "object" || !DAY_RE.test(String(x.d || ""))) return null;
  const s = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
  return { d: x.d, k: s(x.k, 220), bv: /^\d{5}$/.test(x.bv || "") ? x.bv : "", n: s(x.n), t: ID_RE.test(String(x.t || "")) ? x.t : "", tn: s(x.tn, 200) || "Trupp", rn: s(x.rn, 200),
    rm: s(x.rm, 120).toLowerCase(), rms: Array.isArray(x.rms) ? x.rms.map((v) => s(v, 120).toLowerCase()).filter(Boolean).slice(0, 8) : [], ra: x.ra ? "1" : "", p: Math.max(0, Math.min(99, Number(x.p) || 0)), g: Array.isArray(x.g) ? x.g.map((v) => s(v, 60)).filter(Boolean).slice(0, 10) : [] };
}

/* ---------- Übersicht je Baustelle ---------- */
// Zeilen einer Baustelle: fällige Tage (bis heute) und Berichte zusammengeführt
function rowsOf(site, t) {
  const byDay = new Map();
  const add = (d) => { if (!byDay.has(d)) byDay.set(d, { slots: [], reps: [] }); return byDay.get(d); };
  for (const s of site.slots) if (s.d <= t) add(s.d).slots.push(s);
  for (const r of site.reps) add(r.day).reps.push(r);
  const rows = [];
  for (const [d, x] of byDay) {
    const left = x.reps.slice().sort((a, b) => (a.at || a.updatedAt || 0) - (b.at || b.updatedAt || 0));
    const pairs = x.slots.map((s) => { const i = left.findIndex((r) => r.truppId === s.t); return { d, s, r: i >= 0 ? left.splice(i, 1)[0] : null }; });
    for (const p of pairs) if (!p.r && left.length) p.r = left.shift();
    for (const r of left) pairs.push({ d, s: null, r });
    rows.push(...pairs);
  }
  return rows.sort((a, b) => a.d.localeCompare(b.d) || (a.s ? a.s.tn : "").localeCompare(b.s ? b.s.tn : ""));
}
export function overview() {
  const t = today();
  const sites = new Map();
  const site = (k, bv, n) => { if (!sites.has(k)) sites.set(k, { k, bv, n, slots: [], reps: [], last: "", first: "" }); const x = sites.get(k); if (!x.n && n) x.n = n; if (!x.bv && bv) x.bv = bv; return x; };
  for (const s of plan()) { const x = site(s.k, s.bv, s.n); x.slots.push(s); if (s.d > x.last) x.last = s.d; if (!x.first || s.d < x.first) x.first = s.d; }
  for (const r of list()) { const x = site(keyOf(r), r.bvNumber, r.baustelle); x.reps.push(r); if (r.day > x.last) x.last = r.day; if (!x.first || r.day < x.first) x.first = r.day; }
  const archived = new Set((S.state.archivedProjects || []).map((p) => p.number).filter(Boolean));
  const out = [];
  for (const x of sites.values()) {
    if (x.bv && archived.has(x.bv)) continue; // archivierte BV erscheinen nicht mehr
    x.rows = rowsOf(x, t);
    x.missing = x.rows.filter((r) => !r.r && r.d < t).length;
    x.status = x.last >= t ? "laeuft" : x.missing ? "beendet" : "voll";
    x.done = x.status === "voll" && x.last < addDays(t, -DONE_DAYS);
    x.labels = nrLabels(x.reps);
    out.push(x);
  }
  return out.sort((a, b) => (b.last || "").localeCompare(a.last || "") || a.k.localeCompare(b.k));
}
/* Nummern je BV: laufend nach Datum (mehrere Trupps an einem Tag = 4a, 4b). Bis ein Bericht in einer PDF des
   Montageleiters steht, rücken die Nummern bei Nachträgen nach; danach ist die Nummer fest (Feld nr). Ein Nachtrag vor einem
   festen Bericht bekommt X.1, X.2 … (X = letzter fester Bericht davor). „Tag entfallen“ hat keine Nummer. */
export function nrLabels(reps) {
  const xs = reps.filter((r) => !r.entfallen);
  const fixed = xs.filter((r) => r.nr);
  const maxFixedDay = fixed.reduce((a, r) => (r.day > a ? r.day : a), "");
  const ints = fixed.map((r) => parseInt(r.nr, 10) || 0);
  let cur = ints.length ? Math.max(...ints) : 0;
  const base = {};
  for (const r of fixed) base[r.id] = r.nr;
  const subs = {};
  for (const r of fixed) { const [i, k] = String(r.nr).split("."); if (k) subs[i] = Math.max(subs[i] || 0, parseInt(k, 10) || 0); }
  const open = xs.filter((r) => !r.nr).sort((a, b) => a.day.localeCompare(b.day) || (a.at || 0) - (b.at || 0) || a.id.localeCompare(b.id));
  const dayNr = {};
  for (const r of open) {
    if (dayNr[r.day]) { base[r.id] = dayNr[r.day]; continue; }
    const same = fixed.find((f) => f.day === r.day);
    let nr;
    if (same) nr = same.nr;
    else if (r.day > maxFixedDay) nr = String(++cur);
    else {
      const before = fixed.filter((f) => f.day < r.day).sort((a, b) => b.day.localeCompare(a.day))[0];
      const i = before ? String(parseInt(before.nr, 10) || 0) : "0";
      subs[i] = (subs[i] || 0) + 1;
      nr = `${i}.${subs[i]}`;
    }
    dayNr[r.day] = nr; base[r.id] = nr;
  }
  const by = new Map();
  for (const r of xs) { const n = base[r.id]; if (!by.has(n)) by.set(n, []); by.get(n).push(r); }
  const out = {};
  for (const [nr, g] of by) {
    if (g.length === 1) { out[g[0].id] = nr; continue; }
    g.sort((a, b) => a.day.localeCompare(b.day) || (a.at || 0) - (b.at || 0) || a.id.localeCompare(b.id));
    g.forEach((r, i) => { out[r.id] = nr + String.fromCharCode(97 + Math.min(i, 25)); });
  }
  return out;
}
// Nummer, die ein neuer Bericht an diesem Tag bekäme (Anzeige im Fenster)
export function previewNr(k, day, exceptId = "") {
  const reps = list().filter((r) => keyOf(r) === k && r.id !== exceptId);
  const lab = nrLabels([...reps, { id: "_neu", day, at: Date.now() }]);
  return lab._neu || "";
}
// PDF des Montageleiters: Nummern aller Berichte bis zum Ende des Zeitraums festschreiben
export function fixNumbers(k, upto) {
  if (!canAdmin()) return 0;
  const reps = list().filter((r) => keyOf(r) === k);
  const lab = nrLabels(reps);
  let n = 0;
  for (const r of reps) {
    if (r.entfallen || r.nr || r.day > upto || !lab[r.id]) continue;
    put({ ...r, nr: lab[r.id].replace(/[a-z]$/, "") });
    n++;
  }
  return n;
}
// darf diese Person den fälligen Tag schreiben? (verwalten: alle; schreiben: nur eigene eingeteilte Tage)
export function canWriteSlot(s) { return canAdmin() || (canWrite() && !!s && rmsOf(s).includes(me())); }
// schon ein Bericht (oder „Tag entfallen“) an diesem Tag auf diesem BV? Je Tag reicht einer für alle
export function reportOn(k, day) { return list().find((r) => keyOf(r) === k && r.day === day) || null; }
// Bericht ändern/löschen: nur verwalten (abgeschickt = fest)
export const canEditReport = () => canAdmin();

/* ---------- Datensätze ---------- */
const WT = Object.keys(WX);
function cleanWx(w) {
  if (!w || typeof w !== "object") return null;
  const t = w.t === null || w.t === "" || w.t === undefined || !Number.isFinite(Number(w.t)) ? null : Math.round(Math.max(-40, Math.min(50, Number(w.t))));
  return { w: WT.includes(w.w) ? w.w : "", t, wind: w.wind === true, frost: w.frost === true, hand: w.hand === true };
}
const SIG_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;
function keepExtra(clean, r) {
  if (!clean) return clean;
  const extra = {};
  let n = 0;
  for (const [k, v] of Object.entries(r)) {
    if (k in clean || n >= 20 || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) continue;
    let size = 0;
    try { size = JSON.stringify(v).length; } catch { continue; }
    if (size > 8000) continue;
    extra[k] = v; n++;
  }
  return { ...extra, ...clean };
}
function cleanRecord0(kind, r) {
  if (kind !== "berichte" || !r || typeof r !== "object" || !ID_RE.test(String(r.id || ""))) return null;
  const s = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
  if (!DAY_RE.test(String(r.day || ""))) return null;
  return {
    id: r.id, updatedAt: Number(r.updatedAt) || 0,
    bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "", baustelle: s(r.baustelle), day: r.day,
    truppId: ID_RE.test(String(r.truppId || "")) ? r.truppId : "", truppName: s(r.truppName, 200), rmNames: s(r.rmNames, 200),
    entfallen: s(r.entfallen, 40), entText: s(r.entText, 300),
    vm: cleanWx(r.vm), nm: cleanWx(r.nm),
    pers: Math.max(0, Math.min(99, Math.round(Number(r.pers) || 0))),
    geraete: Array.isArray(r.geraete) ? [...new Set(r.geraete.map((x) => s(x, 60).trim()).filter(Boolean))].slice(0, 12) : [],
    geraeteText: s(r.geraeteText, 300), arbeiten: s(r.arbeiten, 4000), vorkommnisse: s(r.vorkommnisse, 4000),
    sig: typeof r.sig === "string" && r.sig.length < 120000 && SIG_RE.test(r.sig) ? r.sig : "",
    nr: /^\d{1,4}(\.\d{1,3})?$/.test(String(r.nr || "")) ? String(r.nr) : "",
    by: s(r.by, 120).toLowerCase(), byName: s(r.byName, 80), at: Number(r.at) || 0,
    editBy: s(r.editBy, 120).toLowerCase(), editAt: Number(r.editAt) || 0,
  };
}
function cleanRecord(kind, r) { return keepExtra(cleanRecord0(kind, r), r); }

function mergeRemote(m, remote) {
  const now = Date.now();
  const stale = !!m.syncedAt && now - m.syncedAt > STALE_AGE;
  const tomb = { ...m.tomb };
  for (const [id, at] of Object.entries((remote && remote.tomb) || {})) {
    if (ID_RE.test(id) && Number(at) > (tomb[id] || 0)) tomb[id] = Number(at);
  }
  let localNewer = false;
  for (const kind of KINDS) {
    const r = (remote && remote.data && remote.data[kind]) || {};
    const out = {};
    for (const id of new Set([...Object.keys(m.data[kind]), ...Object.keys(r)])) {
      const a = m.data[kind][id];
      const b = cleanRecord(kind, r[id]);
      if (stale && a && !b && !(m.edited && m.edited[id])) continue;
      const pick = a && b ? ((a.updatedAt || 0) > (b.updatedAt || 0) ? a : b) : a || b;
      if (!pick) continue;
      if (tomb[id] && tomb[id] >= (pick.updatedAt || 0)) {
        if (b) localNewer = true;
        if (a && m.edited && m.edited[id] && (!b || (a.updatedAt || 0) > (b.updatedAt || 0)) && ARCH.isOld(kind, a)) ARCH.write(ARCH.yearOf(kind, a), kind, a);
        continue;
      }
      if (pick !== b) localNewer = true;
      out[id] = pick;
    }
    m.data[kind] = out;
  }
  for (const id of Object.keys(tomb)) if (now - tomb[id] > TOMB_MAX_AGE) delete tomb[id];
  m.tomb = tomb;
  const rt = (remote && remote.tomb) || {};
  if (Object.keys(tomb).some((id) => !rt[id])) localNewer = true;
  return localNewer;
}

/* ---------- Abgleich ---------- */
function fingerprint(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + str.length;
}
// Auszug der Planung: BauMon-Geräte schreiben ihn, wenn er sich geändert hat (auch einmal am Tag, da er ab heute zählt)
async function syncAuszug(dd, full) {
  const m = tag();
  if (useLive() && canAdmin()) { // nur wer BauMon bearbeiten darf, schreibt den Auszug (BauMon lesen: wie alle anderen lesen)
    const tage = planLive().map((r) => (r.ra ? { ...r, ra: "1" } : r)); // Abwesenheit ohne Grund (Datenschutz)
    const fp = fingerprint(JSON.stringify(tage));
    if (!full && m.auszugFp === fp) return;
    const remote = await od.getJson(dd.id, AUSZUG, { ifChanged: m.auszugEtag || null });
    if (remote && remote.unchanged && m.auszugFp === fp) return;
    if (remote && !remote.unchanged && remote.data && remote.data.fp === fp) { m.auszugEtag = remote.eTag; m.auszugFp = fp; return; }
    const res = await od.putJson(dd.id, AUSZUG, { format: "stahlwork-bautag-auszug", version: 1, fp, at: Date.now(), tage }, null);
    m.auszugEtag = res.eTag; m.auszugFp = fp;
    saveSoon();
    return;
  }
  const remote = await od.getJson(dd.id, AUSZUG, { ifChanged: m.auszug && m.auszugEtag ? m.auszugEtag : null });
  if (!remote || remote.unchanged) return;
  const d = remote.data && remote.data.format === "stahlwork-bautag-auszug" ? remote.data : null;
  m.auszug = { at: d ? Number(d.at) || 0 : 0, tage: d && Array.isArray(d.tage) ? d.tage.map(cleanPlanRow).filter(Boolean) : [] };
  m.auszugEtag = remote.eTag;
  m.rev++;
  saveSoon();
}
export async function syncTag({ full = false } = {}) {
  if (!canSee()) return false;
  const m = tag();
  const dd = await dataDir();
  const before = JSON.stringify(m.data);
  await syncAuszug(dd, full);
  if (full || m.dirty || (m.archDirty || []).length || !m.etag) {
    if (full) ARCH.noteFiles(await od.primeChildren(dd.id));
    await syncMain(m, dd);
    await ARCH.sync(dd, { full });
    if (full && canAdmin() && (await ARCH.archivePass(dd, (mm) => Object.values(mm.data.berichte).map((rec) => ({ kind: "berichte", rec }))))) await syncMain(m, dd);
  }
  saveSoon();
  return JSON.stringify(m.data) !== before;
}
async function syncMain(m, dd) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await od.getJson(dd.id, FILE, { ifChanged: !m.dirty && m.etag ? m.etag : null });
    if (remote && remote.unchanged) { m.syncedAt = Date.now(); break; }
    const rev = m.rev;
    let upload = m.dirty || !remote;
    if (remote && remote.eTag !== m.etag) upload = mergeRemote(m, remote.data) || upload;
    if (upload && canWrite()) {
      const res = await od.putJson(dd.id, FILE, { format: "stahlwork-bautag", version: 1, data: m.data, tomb: m.tomb }, remote ? remote.eTag : null);
      if (res.conflict) continue;
      m.etag = res.eTag;
      m.syncedAt = Date.now();
    } else if (remote) {
      m.etag = remote.eTag;
      m.syncedAt = Date.now();
    }
    if (m.rev === rev) { m.dirty = false; m.edited = {}; }
    break;
  }
}
// PDF in OneDrive ablegen: BauTag/PDF (gleicher Name = neuere Fassung ersetzt die ältere)
export async function pdfDir() { return od.ensureFolder((await tagDir()).id, "PDF"); }

export { cleanRecord as _cleanRecord, cleanPlanRow as _cleanPlanRow };
