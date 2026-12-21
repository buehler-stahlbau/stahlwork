/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauMon – Daten und Abgleich

   Ablage in OneDrive:
     Stahlwork/BauMon/_daten/
       baumon.json     <- Stammdaten + Einteilung (für die App)
       abmelden.json   <- fällige Bühnen je Tag (für die tägliche E-Mail, Power Automate)

   Datensätze je Art (vermieter, monteure, trupps, einsaetze, buehnen) mit
   eigener ID und Änderungszeit. Beim Abgleich gewinnt je Datensatz der neuere
   Stand; Gelöschtes wird über "Grabsteine" gemerkt.
========================================================= */
import * as od from "./onedrive.js";
import { CONFIG } from "./config.js";
import { S, saveSoon } from "./store.js";
import { newId } from "./util.js";
import { makeArchive } from "./plan-archive.js";

// ignoriert: Hinweis „Demnächst laut Terminplanung“ für eine Montage ausgeblendet (gilt für alle, seit 3.42)
export const KINDS = ["vermieter", "monteure", "trupps", "einsaetze", "buehnen", "abwesenheiten", "farben", "ignoriert"];
const FILE = "baumon.json";
const DUE_FILE = "abmelden.json";
const TOMB_MAX_AGE = 180 * 24 * 3600 * 1000;
// Gerät länger nicht abgeglichen als Löschvermerke halten (mit Puffer): Einträge, die nur noch hier liegen
// und hier nicht geändert wurden, sind inzwischen gelöscht/archiviert -> nicht wieder hochladen
const STALE_AGE = 150 * 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- Zustand ---------- */
// Jede Bühne ein eigener Eintrag: ältere Einträge mit Anzahl > 1 aufteilen.
// Feste Kennungen (<id>_2, <id>_3 …), damit zwei Geräte beim Aufteilen dasselbe Ergebnis erzeugen.
function splitBuehnen(m) {
  let changed = false;
  const now = Date.now();
  for (const b of Object.values(m.data.buehnen || {})) {
    const n = Number(b.anzahl) || 1;
    if (n <= 1) continue;
    for (let i = 2; i <= n; i++) {
      const id = `${b.id}_${i}`.slice(0, 64);
      if (!m.data.buehnen[id] && !m.tomb[id]) m.data.buehnen[id] = { ...b, id, anzahl: 1, updatedAt: now };
    }
    m.data.buehnen[b.id] = { ...b, anzahl: 1, updatedAt: now };
    changed = true;
  }
  return changed;
}
/* ---------- Widersprüche nach dem Abgleich zweier Geräte auflösen ----------
   (z. B. beide tragen gleichzeitig etwas ein). Ergebnis ist auf allen Geräten gleich. */
// Dieselbe Person zweimal angelegt (gleicher Name) -> zu einer zusammenführen
function mergeDupPeople(m) {
  const D = m.data;
  const byName = new Map();
  for (const p of Object.values(D.monteure)) {
    const k = String(p.name || "").trim().toLowerCase();
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(p);
  }
  let changed = false;
  const now = Date.now();
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.id.localeCompare(b.id));
    const keep = list[0];
    for (const dup of list.slice(1)) {
      const rep = (id) => (id === dup.id ? keep.id : id);
      for (const t of Object.values(D.trupps)) {
        if (t.fuehrerId !== dup.id && !(t.monteure || []).includes(dup.id)) continue;
        D.trupps[t.id] = { ...t, fuehrerId: t.fuehrerId ? rep(t.fuehrerId) : t.fuehrerId, monteure: [...new Set((t.monteure || []).map(rep))], updatedAt: now };
      }
      for (const e of Object.values(D.einsaetze)) {
        const off = e.off || {};
        if (!(e.monteure || []).includes(dup.id) && !off[dup.id]) continue;
        const o2 = { ...off };
        if (o2[dup.id]) { o2[keep.id] = [...new Set([...(o2[keep.id] || []), ...o2[dup.id]])].sort(); delete o2[dup.id]; }
        D.einsaetze[e.id] = { ...e, monteure: [...new Set((e.monteure || []).map(rep))], off: o2, updatedAt: now };
      }
      for (const a of Object.values(D.abwesenheiten)) if (a.monteurId === dup.id) D.abwesenheiten[a.id] = { ...a, monteurId: keep.id, updatedAt: now };
      if (dup.aktiv !== false && keep.aktiv === false) D.monteure[keep.id] = { ...keep, aktiv: true, updatedAt: now };
      delete D.monteure[dup.id];
      m.tomb[dup.id] = now;
      changed = true;
    }
  }
  // zwei Trupps desselben Richtmeisters/Malers -> einer
  const byLead = new Map();
  for (const t of Object.values(D.trupps)) {
    if (!t.fuehrerId) continue;
    if (!byLead.has(t.fuehrerId)) byLead.set(t.fuehrerId, []);
    byLead.get(t.fuehrerId).push(t);
  }
  for (const list of byLead.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.id.localeCompare(b.id));
    const keep = list[0];
    let mon = [...(keep.monteure || [])];
    for (const dup of list.slice(1)) {
      mon = [...new Set([...mon, ...(dup.monteure || [])])];
      for (const e of Object.values(D.einsaetze)) if (e.truppId === dup.id) D.einsaetze[e.id] = { ...e, truppId: keep.id, updatedAt: now };
      delete D.trupps[dup.id];
      m.tomb[dup.id] = now;
    }
    D.trupps[keep.id] = { ...D.trupps[keep.id], monteure: mon, name: keep.name || list.map((x) => x.name).find(Boolean) || "", updatedAt: now };
    changed = true;
  }
  return changed;
}
// Abwesenheiten derselben Person, die sich überschneiden: der zuletzt eingetragene Eintrag gilt,
// der ältere wird an diesen Tagen gekürzt (ggf. geteilt oder gelöscht)
function resolveAbsences(m) {
  const D = m.data;
  const kv = krankVorUrlaub(D.abwesenheiten, "monteurId", m.tomb); // Krank überschreibt Urlaub
  const byP = new Map();
  for (const a of Object.values(D.abwesenheiten)) {
    if (!a.monteurId || !a.von || !a.bis) continue;
    if (!byP.has(a.monteurId)) byP.set(a.monteurId, []);
    byP.get(a.monteurId).push(a);
  }
  let changed = false;
  const now = Date.now();
  for (const list of byP.values()) {
    if (list.length < 2) continue;
    // neueste zuerst (bei Gleichstand: feste Reihenfolge nach ID)
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.id.localeCompare(b.id));
    const kept = [];
    for (const a of list) {
      let parts = [[a.von, a.bis]];
      for (const k of kept) {
        const next = [];
        for (const [v, b] of parts) {
          if (k.bis < v || k.von > b) { next.push([v, b]); continue; }
          if (v < k.von) next.push([v, addDays(k.von, -1)]);
          if (b > k.bis) next.push([addDays(k.bis, 1), b]);
        }
        parts = next;
      }
      if (parts.length === 1 && parts[0][0] === a.von && parts[0][1] === a.bis) { kept.push(a); continue; }
      changed = true;
      if (!parts.length) { delete D.abwesenheiten[a.id]; m.tomb[a.id] = now; continue; }
      parts.forEach(([v, b], i) => {
        const id = i === 0 ? a.id : `${a.id}-${i}`.slice(0, 64);
        const rec = { ...a, id, von: v, bis: b, updatedAt: (a.updatedAt || 0) };
        D.abwesenheiten[id] = rec;
        kept.push(rec);
      });
    }
  }
  return changed || kv;
}
// Eine Person ist an einem Tag nur in EINEM Trupp: der zuletzt geänderte Einsatz gilt,
// beim älteren ist sie an diesen Tagen nicht eingeplant (ganz belegt -> aus der Besetzung)
function resolveDoubleBookings(m) {
  const D = m.data;
  const absent = (pid, d) => Object.values(D.abwesenheiten).some((a) => a.monteurId === pid && a.von <= d && a.bis >= d);
  const list = Object.values(D.einsaetze).filter((e) => e.von && e.bis && (e.monteure || []).length)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.id.localeCompare(b.id));
  const busy = new Map(); // "pid|tag" -> truppId (bzw. Einsatz-ID ohne Trupp)
  let changed = false;
  for (const e of list) {
    const group = e.truppId || "e:" + e.id;
    const off = {};
    for (const [k, v] of Object.entries(e.off || {})) off[k] = v.slice();
    let touched = false;
    for (const pid of e.monteure) {
      for (let d = e.von; d <= e.bis; d = addDays(d, 1)) {
        if ((off[pid] || []).includes(d) || absent(pid, d)) continue;
        const k = pid + "|" + d, g = busy.get(k);
        if (g === undefined) busy.set(k, group);
        else if (g !== group) { (off[pid] = off[pid] || []).push(d); touched = true; }
      }
    }
    if (!touched) continue;
    let n = 0; for (let d = e.von; d <= e.bis; d = addDays(d, 1)) n++;
    const monteure = e.monteure.filter((pid) => (off[pid] || []).length < n);
    for (const k of Object.keys(off)) { if (!monteure.includes(k)) delete off[k]; else off[k].sort(); }
    D.einsaetze[e.id] = { ...e, monteure, off }; // Zeitstempel bleibt (Reihenfolge „neueste gilt“ stabil)
    changed = true;
  }
  return changed;
}
// Abwesenheiten sofort bereinigen (z. B. Krank über Urlaub eingetragen)
export function settleAbsences() {
  const m = mon();
  if (resolveAbsences(m)) { m.dirty = true; m.rev++; saveSoon(); }
}
function resolveConflicts(m) {
  const a = mergeDupPeople(m);
  const b = resolveAbsences(m);
  const c = resolveDoubleBookings(m);
  return a || b || c;
}
let splitChecked = null;
export function mon() {
  const st = S.state;
  if (!st.mon || typeof st.mon !== "object" || Array.isArray(st.mon)) st.mon = {};
  const m = st.mon;
  if (!m.data || typeof m.data !== "object") m.data = {};
  for (const k of KINDS) if (!m.data[k] || typeof m.data[k] !== "object" || Array.isArray(m.data[k])) m.data[k] = {};
  if (!m.tomb || typeof m.tomb !== "object") m.tomb = {};
  if (typeof m.rev !== "number") m.rev = 0;
  if (m.zoom === "tage") m.zoom = "personal";
  if (m.zoom === "wochen") m.zoom = "kompakt";
  if (!["kompakt", "personal", "buehnen"].includes(m.zoom)) m.zoom = "personal";
  if (splitChecked !== m) { splitChecked = m; if (splitBuehnen(m) | resolveConflicts(m)) { m.dirty = true; m.rev++; } }
  return m;
}

// Bearbeiten: später nur die Montageleiter (Liste in config.js), bis dahin alle
export function canEdit() {
  // gemeinsame Ablage: Recht „BauMon“ aus der Rechte-Verwaltung
  const r = S.state.rights;
  if (od.getAblage && od.getAblage()) return !!(r && (r.monEdit !== undefined ? r.monEdit : r.mon)); // gespeicherte Rechte von vor 3.49: mon = bearbeiten
  if (r && r.owner && r.monEdit === false) return false;
  const list = (CONFIG.monEditors || []).map((x) => String(x).toLowerCase());
  if (!list.length) return true;
  const acc = od.getAccount && od.getAccount();
  return !!(acc && list.includes(String(acc.username || "").toLowerCase()));
}

/* ---------- Archiv: vorbei seit mehr als 12 Monaten -> je Jahr eigene Datei (siehe plan-archive.js) ---------- */
const ARCH_ENDS = {
  einsaetze: (r) => r.bis,
  abwesenheiten: (r) => r.bis,
  buehnen: (r) => (r.abgemeldetAm ? (r.bis && r.bis > r.abgemeldetAm ? r.bis : r.abgemeldetAm) : ""), // nur abgemeldete
};
const ARCH = makeArchive({
  key: "baumon", format: "stahlwork-baumon-archiv", ends: ARCH_ENDS,
  clean: (kind, r) => cleanRecord(kind, r), state: () => mon(), canEdit: () => canEdit(), folder: () => dataDir(),
});
export const archive = ARCH;
async function dataDir() {
  const dir = await od.appDir("mon", CONFIG.monFolder || "BauMon");
  return od.ensureFolder(dir.id, CONFIG.dataFolder);
}

export function list(kind) {
  const main = mon().data[kind];
  const out = Object.values(main);
  if (ARCH_ENDS[kind]) for (const r of ARCH.records(kind)) if (!main[r.id]) out.push(r);
  return out;
}
export function get(kind, id) {
  if (!id) return null;
  const r = mon().data[kind][id];
  if (r || !ARCH_ENDS[kind]) return r || null;
  const hit = ARCH.find(kind, id);
  return hit ? hit.rec : null;
}

export function put(kind, rec) {
  const m = mon();
  if (!rec.id) rec.id = newId();
  rec.updatedAt = Date.now();
  // Eintrag aus einem geladenen Archiv-Jahr: dort ändern (bzw. bei neuem Datum ins passende Jahr / zurück in die Hauptdaten)
  const hit = ARCH_ENDS[kind] && !m.data[kind][rec.id] ? ARCH.find(kind, rec.id) : null;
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

export function remove(kind, id) {
  const m = mon();
  if (!m.data[kind][id]) {
    const hit = ARCH_ENDS[kind] && ARCH.find(kind, id);
    if (hit) { ARCH.drop(hit.y, kind, id); m.rev++; }
    return;
  }
  delete m.data[kind][id];
  m.tomb[id] = Date.now();
  m.dirty = true;
  m.rev++;
  saveSoon();
}

/* ---------- Datum + Feiertage: gemeinsam mit BauKon (plan-core.js) ---------- */
import { dayStr, today, parseDay, addDays, mondayOf, isoWeek, wdName, shortDate, longDate, holidaysBW, holiday, krankVorUrlaub } from "./plan-core.js";
export { dayStr, today, parseDay, addDays, mondayOf, isoWeek, wdName, shortDate, longDate, holidaysBW, holiday };

// angezeigter Zeitraum: aktuelle Woche + zwei kommende
export function range() {
  const start = mondayOf(today());
  return { start, end: addDays(start, 20) };
}

/* ---------- Auswertungen ---------- */
// Trupp heißt wie sein Richtmeister (z. B. "Steeb"); ohne Richtmeister: eigener Name oder die Monteure
export function truppName(t) {
  if (!t) return "Ohne Trupp";
  if (t.name) return t.name;
  const f = get("monteure", t.fuehrerId);
  if (f) return f.name;
  const names = (t.monteure || []).map((id) => get("monteure", id)).filter(Boolean).map((m) => m.name);
  return names.length ? names.slice(0, 2).join(", ") + (names.length > 2 ? " …" : "") : "Trupp";
}
export function baustelleLabel(x) {
  return [x.bvNumber, x.baustelle].filter(Boolean).join(" ") || "Baustelle";
}
// Trupps alphabetisch nach Name (= Richtmeister) – überall gleich: Übersicht, Planung, PDF, Stammdaten
export function sortedTrupps() {
  return list("trupps").sort((a, b) => (isMalerTrupp(a) - isMalerTrupp(b)) || truppName(a).localeCompare(truppName(b), "de", { sensitivity: "base" }));
}
export function sortedMonteure(all = false) {
  return list("monteure").filter((x) => all || x.aktiv !== false).sort((a, b) => a.name.localeCompare(b.name));
}
// Namen übernehmen: Richtmeister (je mit eigenem Trupp) und Monteure; Vorhandene werden nicht doppelt angelegt
export function importPeople({ rm = [], m = [], maler = [] }) {
  const clean = (a) => [...new Set((a || []).map((x) => String(x).trim().slice(0, 80)).filter(Boolean))];
  const byName = new Map(list("monteure").map((x) => [x.name.toLowerCase(), x]));
  let neuM = 0, neuRm = 0, neuT = 0, neuMa = 0;
  // Richtmeister und Maler bekommen je eine eigene Zeile (Trupp) in der Planung
  const withTrupp = (name, kat) => {
    let p = byName.get(name.toLowerCase());
    if (!p) { p = put("monteure", { name, aktiv: true, rm: kat === "rm", maler: kat === "maler" }); byName.set(name.toLowerCase(), p); kat === "rm" ? neuRm++ : neuMa++; }
    else if (kind(p) !== kat) p = put("monteure", { ...p, rm: kat === "rm", maler: kat === "maler", aktiv: true });
    if (ensureTrupp(p)) neuT++;
  };
  for (const name of clean(rm)) withTrupp(name, "rm");
  for (const name of clean(maler)) withTrupp(name, "maler");
  for (const name of clean(m)) {
    if (!byName.has(name.toLowerCase())) { const p = put("monteure", { name, aktiv: true, rm: false, maler: false }); byName.set(name.toLowerCase(), p); neuM++; }
  }
  return { neuRm, neuM, neuT, neuMa };
}
// Person löschen: aus Trupps, Einsätzen (inkl. Tages-Ausnahmen) und Krank/Urlaub entfernen.
// Führt sie einen Trupp ohne weitere Mitglieder, wird der Trupp aufgelöst (Einsätze -> „Ohne Trupp“).
export function personUsage(id) {
  const ts = list("trupps");
  const own = ts.filter((t) => t.fuehrerId === id);
  return {
    einsaetze: list("einsaetze").filter((e) => (e.monteure || []).includes(id)).length,
    fuehrt: own.map((t) => truppName(t)),
    truppWeg: own.filter((t) => !(t.monteure || []).some((m) => m !== id)),
    trupps: ts.filter((t) => t.fuehrerId !== id && (t.monteure || []).includes(id)).length,
    abw: list("abwesenheiten").filter((a) => a.monteurId === id).length,
  };
}
export function removePerson(id) {
  for (const t of list("trupps")) {
    if (t.fuehrerId !== id && !(t.monteure || []).includes(id)) continue;
    const rest = (t.monteure || []).filter((m) => m !== id);
    if (t.fuehrerId === id && !rest.length) {
      for (const e of list("einsaetze").filter((e) => e.truppId === t.id)) put("einsaetze", { ...e, truppId: null });
      remove("trupps", t.id);
    } else put("trupps", { ...t, monteure: rest, fuehrerId: t.fuehrerId === id ? null : t.fuehrerId });
  }
  for (const e of list("einsaetze")) {
    if (!(e.monteure || []).includes(id) && !(e.off && e.off[id])) continue;
    const off = { ...(e.off || {}) }; delete off[id];
    put("einsaetze", { ...e, monteure: (e.monteure || []).filter((m) => m !== id), off });
  }
  for (const a of list("abwesenheiten").filter((a) => a.monteurId === id)) remove("abwesenheiten", a.id);
  remove("monteure", id);
}
/* ---------- Feste Farbe je BV ----------
   Ein BV bekommt beim ersten Erscheinen in der Planung eine Farbe, die dann dauerhaft bleibt
   (App, PDF, alle Geräte – wird mit den BauMon-Daten abgeglichen). Gewählt wird die Farbe,
   die bei den aktuell laufenden/kommenden BV am wenigsten vorkommt. */
export const PALETTE = [
  "#2e5b8a", "#5b7f3a", "#a07a14", "#6a4c8c", "#2e7f7a", "#8c3f52", "#c0622f", "#5f5e59", "#4a90b8", "#b0567d", "#7d8c2e", "#3d3d6b",
  "#8a5a2e", "#2f6b4f", "#7a3b8f", "#1f7a8c", "#9c4a1a", "#4f6d2a", "#b5476a", "#3f5fa8", "#7b6b2a", "#5a3e6e", "#2a8a5c", "#6b7a8f",
];
const colorKey = (x) => (x.bvNumber ? "#" + x.bvNumber : "n:" + (x.baustelle || "").trim().toLowerCase());
function hashStr(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h; }
const colorId = (key) => (key.startsWith("#") ? "f" + key.slice(1) : "fn" + hashStr(key).toString(36));
export function colorOf(x) {
  const key = colorKey(x);
  const r = get("farben", colorId(key));
  return PALETTE[(r ? r.farbe : hashStr(key)) % PALETTE.length];
}
export function ensureColors(items) {
  if (!canEdit()) return false;
  const first = new Map();
  for (const x of items) {
    const k = colorKey(x);
    if (get("farben", colorId(k))) continue;
    const v = x.von || x.bis || "";
    if (!first.has(k) || v < first.get(k)) first.set(k, v);
  }
  if (!first.size) return false;
  // Farben der laufenden/kommenden BV (letzte 4 Wochen bis Zukunft) zählen
  const from = addDays(today(), -28);
  const active = new Set([...list("einsaetze").filter((e) => e.bis >= from), ...list("buehnen").filter((b) => !b.abgemeldetAm && (b.bis || "") >= from)].map(colorKey));
  const use = new Array(PALETTE.length).fill(0);
  for (const k of active) { const r = get("farben", colorId(k)); if (r) use[r.farbe % PALETTE.length]++; }
  const keys = [...first.keys()].sort((a, b) => first.get(a).localeCompare(first.get(b)) || a.localeCompare(b));
  for (const k of keys) {
    let best = 0;
    for (let i = 1; i < use.length; i++) if (use[i] < use[best]) best = i;
    put("farben", { id: colorId(k), key: k, farbe: best });
    use[best]++;
  }
  return true;
}
// Farbe eines BV bewusst ändern (nächste freie Farbe)
export function nextColor(x) {
  const key = colorKey(x), id = colorId(key);
  const r = get("farben", id);
  const cur = r ? r.farbe : hashStr(key) % PALETTE.length;
  put("farben", { id, key, farbe: (cur + 1) % PALETTE.length });
}

// Kategorie einer Person: "rm" (Richtmeister), "maler" oder "monteur"
export function kind(p) { return p && p.maler ? "maler" : p && p.rm ? "rm" : "monteur"; }
export const PERSON_KINDS = { rm: "Richtmeister", monteur: "Monteur", maler: "Maler" };
function ensureTrupp(p) {
  if (list("trupps").some((t) => t.fuehrerId === p.id)) return false;
  put("trupps", { name: "", fuehrerId: p.id, monteure: [p.id], sort: list("trupps").length });
  return true;
}
export function setKind(p, k) {
  const np = put("monteure", { ...p, rm: k === "rm", maler: k === "maler" });
  if (k !== "monteur") ensureTrupp(np);
  return np;
}
// Maler-Zeile? (Trupp, dessen "Richtmeister" ein Maler ist)
export function isMalerTrupp(t) { const f = t && t.fuehrerId && get("monteure", t.fuehrerId); return !!(f && f.maler); }

// Doppelt eingeteilt? Monteure (auch Richtmeister) dürfen je Tag nur in EINEM Trupp stehen.
// Derselbe Trupp darf zwei Baustellen am Tag haben (Wechsel, Kurzeinsatz).
// Liefert je betroffener Person den anderen Einsatz.
export function conflicts(e, ids = e.monteure) {
  const out = [];
  if (!e.von || !e.bis) return out;
  const off = e.off || {};
  for (const o of list("einsaetze")) {
    if (o.id === e.id || o.bis < e.von || o.von > e.bis) continue;
    if (e.truppId && o.truppId === e.truppId) continue; // gleicher Trupp: zwei Baustellen erlaubt
    const from = o.von > e.von ? o.von : e.von, to = o.bis < e.bis ? o.bis : e.bis;
    for (const mid of ids || []) {
      if (!(o.monteure || []).includes(mid)) continue;
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (!(off[mid] || []).includes(d) && !isAbsent(mid, d) && present(o, mid, d)) { out.push({ monteurId: mid, other: o, day: d }); break; }
      }
    }
  }
  return out;
}
// Wochenende und Feiertage sind standardmäßig nicht eingeplant – bei neuen Einsätzen, beim Verlängern/Verschieben
// und für neu eingeteilte Personen (danach je Tag in der Personal-Ansicht änderbar, wie bisher).
// Nur bestehende Tage bleiben, wie sie sind (dort von Hand Eingetragenes wird nicht überschrieben).
// Besteht der Einsatz nur aus freien Tagen (z. B. Samstagseinsatz), wird nichts ausgespart.
const freeDay = (d) => ["Sa", "So"].includes(wdName(d)) || !!holiday(d);
export function freeOff(prev, next, moveDelta = 0) {
  const free = [];
  let work = false;
  for (let d = next.von; d && d <= next.bis; d = addDays(d, 1)) { if (freeDay(d)) free.push(d); else work = true; }
  const off = {};
  for (const [k, v] of Object.entries(next.off || {})) off[k] = v.slice();
  if (!work || !free.length) return off;
  const before = new Set((prev && prev.monteure) || []);
  for (const mid of next.monteure || []) {
    let mine = off[mid] || [];
    let add;
    if (!prev || !before.has(mid)) add = free; // neu eingeteilt: alle freien Tage aussparen
    else if (moveDelta) {
      // verschoben: mitgewanderte Wochenend-/Feiertage, die jetzt Werktage sind, wieder einplanen; freie Tage im neuen Zeitraum aussparen
      mine = mine.filter((d) => !(freeDay(addDays(d, -moveDelta)) && !freeDay(d)));
      add = free;
    } else add = free.filter((d) => d < prev.von || d > prev.bis); // verlängert: nur die neu hinzugekommenen freien Tage
    off[mid] = [...new Set([...mine, ...add])].sort();
  }
  return off;
}
/* ---------- Leiharbeiter (Freitext je Einsatz, eigene Zeile in der Personal-Ansicht) ---------- */
export function leihPresent(e, la, day) { return day >= e.von && day <= e.bis && !(la.off || []).includes(day); }
export function toggleLeihDay(e, lid, day) {
  const las = (e.leiharbeiter || []).map((x) => (x.id === lid ? { ...x, off: (x.off || []).includes(day) ? x.off.filter((d) => d !== day) : [...(x.off || []), day].sort() } : x));
  put("einsaetze", { ...e, leiharbeiter: las });
}
// wie freeOff: neu -> alle freien Tage aus; verlängert -> neue freie Tage aus; verschoben -> mitwandern, freie Tage neu setzen
export function leihFreeOff(prev, next, moveDelta = 0) {
  const free = [];
  let work = false;
  for (let d = next.von; d && d <= next.bis; d = addDays(d, 1)) { if (freeDay(d)) free.push(d); else work = true; }
  const before = new Map(((prev && prev.leiharbeiter) || []).map((x) => [x.id, x]));
  return (next.leiharbeiter || []).map((la) => {
    let off = (la.off || []).slice();
    const old = before.get(la.id);
    if (moveDelta && old) off = off.map((d) => addDays(d, moveDelta)).filter((d) => !(freeDay(addDays(d, -moveDelta)) && !freeDay(d)));
    if (work && free.length) {
      const add = !old || moveDelta ? free : free.filter((d) => d < prev.von || d > prev.bis);
      off = [...new Set([...off, ...add])];
    }
    return { ...la, off: off.filter((d) => d >= next.von && d <= next.bis).sort() };
  });
}

// Neuer Einsatz (frühere Bezeichnung)
export function weekendOff(e) { return freeOff(null, e); }
// Doppelbelegung übergehen: betroffene Personen an den Tagen, an denen sie woanders eingeplant sind,
// hier nicht einplanen (bleiben bei der anderen Baustelle). Ganz belegt -> aus der Besetzung nehmen.
export function withoutConflicts(e) {
  const off = {};
  for (const [k, v] of Object.entries(e.off || {})) off[k] = v.slice();
  for (const o of list("einsaetze")) {
    if (o.id === e.id || o.bis < e.von || o.von > e.bis) continue;
    if (e.truppId && o.truppId === e.truppId) continue;
    const from = o.von > e.von ? o.von : e.von, to = o.bis < e.bis ? o.bis : e.bis;
    for (const mid of e.monteure || []) {
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (present(o, mid, d) && !(off[mid] || []).includes(d)) (off[mid] = off[mid] || []).push(d);
      }
    }
  }
  let n = 0; for (let d = e.von; d <= e.bis; d = addDays(d, 1)) n++;
  const monteure = (e.monteure || []).filter((mid) => (off[mid] || []).length < n);
  const next = { ...e, monteure, off };
  next.off = cleanOff(next);
  return next;
}
// Ist die Person an diesem Tag auf dem Einsatz? (eingeplant, nicht ausgenommen, nicht krank/Urlaub)
export function present(e, pid, day) {
  return (e.monteure || []).includes(pid) && day >= e.von && day <= e.bis && !((e.off || {})[pid] || []).includes(day) && !isAbsent(pid, day);
}
export function isAbsent(pid, day) { return list("abwesenheiten").some((a) => a.monteurId === pid && a.von <= day && a.bis >= day); }
export function absentRec(pid, day) { return list("abwesenheiten").find((a) => a.monteurId === pid && a.von <= day && a.bis >= day) || null; }
// Abweichungen aufräumen: nur Tage im Zeitraum, nur eingeplante Personen
export function cleanOff(e) {
  const out = {};
  for (const [pid, ds] of Object.entries(e.off || {})) {
    if (!(e.monteure || []).includes(pid)) continue;
    const keep = ds.filter((d) => d >= e.von && d <= e.bis);
    if (keep.length) out[pid] = keep;
  }
  return out;
}
export function shiftOff(off, delta) {
  const out = {};
  for (const [pid, ds] of Object.entries(off || {})) out[pid] = ds.map((d) => addDays(d, delta));
  return out;
}
// Person an einem Tag auf einem Einsatz ein-/austragen. Liefert eine Fehlermeldung oder null.
export function toggleDay(e, pid, day) {
  const p = get("monteure", pid);
  if (!p) return "Person nicht gefunden.";
  if (present(e, pid, day)) {
    const off = { ...(e.off || {}) };
    off[pid] = [...new Set([...(off[pid] || []), day])].sort();
    let crew = e.monteure.slice();
    // an keinem Tag mehr dabei -> ganz aus dem Einsatz nehmen
    let all = true;
    for (let d = e.von; d <= e.bis; d = addDays(d, 1)) if (!off[pid].includes(d)) { all = false; break; }
    if (all) { crew = crew.filter((x) => x !== pid); delete off[pid]; }
    put("einsaetze", { ...e, monteure: crew, off });
    return null;
  }
  const tr = get("trupps", e.truppId);
  if (tr && isMalerTrupp(tr) && pid !== tr.fuehrerId) return "Maler-Trupps bestehen nur aus dem Maler.";
  const a = absentRec(pid, day);
  if (a) return `${p.name} ist an diesem Tag ${ABW_SATZ[a.typ] || "abwesend"}.`;
  for (const o of list("einsaetze")) {
    if (o.id === e.id || (e.truppId && o.truppId === e.truppId)) continue;
    if (present(o, pid, day)) return `${p.name} ist an diesem Tag schon bei ${baustelleLabel(o)} (${truppName(get("trupps", o.truppId))}).`;
  }
  const off = { ...(e.off || {}) };
  let crew = e.monteure.slice();
  if (!crew.includes(pid)) {
    crew.push(pid);
    const ds = [];
    for (let d = e.von; d <= e.bis; d = addDays(d, 1)) if (d !== day) ds.push(d);
    if (ds.length) off[pid] = ds; else delete off[pid];
  } else {
    off[pid] = (off[pid] || []).filter((d) => d !== day);
    if (!off[pid].length) delete off[pid];
  }
  put("einsaetze", { ...e, monteure: crew, off });
  return null;
}
// Höchstens zwei Baustellen je Trupp und Tag. Liefert den ersten Tag, an dem es mehr wären (sonst null).
export const MAX_SITES_PER_DAY = 2;
export function overbooked(e) {
  if (!e.truppId || !e.von || !e.bis) return null;
  const others = list("einsaetze").filter((o) => o.id !== e.id && o.truppId === e.truppId && o.von <= e.bis && o.bis >= e.von);
  if (others.length < MAX_SITES_PER_DAY) return null;
  for (let d = e.von; d <= e.bis; d = addDays(d, 1)) {
    if (others.filter((o) => o.von <= d && o.bis >= d).length >= MAX_SITES_PER_DAY) return d;
  }
  return null;
}
export function overbookedText(e, d) {
  return `${truppName(get("trupps", e.truppId))} hat am ${longDate(d)} schon ${MAX_SITES_PER_DAY} Baustellen – mehr sind je Tag nicht möglich.`;
}

// Krank / Urlaub
export const ABW_TYPES = { urlaub: "Urlaub", krank: "Krank", ausgleich: "Ausgleich", schulung: "Schulung" }; // Ausgleich = Überstundenabbau
export const ABW_SHORT = { urlaub: "U", krank: "K", ausgleich: "A", schulung: "Sch" };
const ABW_SATZ = { urlaub: "im Urlaub", krank: "krank", ausgleich: "im Ausgleich (Überstundenabbau)", schulung: "in der Schulung" };
export function absences(monteurId, von, bis) {
  return list("abwesenheiten").filter((a) => a.monteurId === monteurId && a.von && a.bis && a.von <= bis && a.bis >= von);
}
export function absentOn(day) {
  return list("abwesenheiten").filter((a) => a.monteurId && a.von <= day && a.bis >= day && get("monteure", a.monteurId));
}
// Eingeplante Personen, die im Zeitraum krank sind oder Urlaub haben
export function absenceConflicts(e, ids = e.monteure) {
  const out = [];
  if (!e.von || !e.bis) return out;
  for (const mid of ids || []) for (const a of absences(mid, e.von, e.bis)) out.push({ monteurId: mid, abw: a });
  return out; // nur noch als Hinweis: an diesen Tagen ist die Person automatisch nicht eingeteilt
}
export function absenceText(list) {
  return list.slice(0, 6).map((c) => `${(get("monteure", c.monteurId) || {}).name || "?"}: ${ABW_TYPES[c.abw.typ]} ${shortDate(c.abw.von)}–${shortDate(c.abw.bis)}`).join("\n");
}

export function conflictText(list) {
  return list.slice(0, 6).map((c) => {
    const p = get("monteure", c.monteurId);
    const o = c.other;
    const von = o.von > "" ? `${shortDate(o.von)}–${shortDate(o.bis)}` : "";
    return `${p ? p.name : "?"}: schon bei ${baustelleLabel(o)} (${truppName(get("trupps", o.truppId))}, ${von})`;
  }).join("\n") + (list.length > 6 ? `\n… und ${list.length - 6} weitere` : "");
}

export function activeOn(day) {
  return list("einsaetze").filter((e) => e.von <= day && e.bis >= day);
}
// gleiche Baustelle: gleiche BV-Nummer, sonst gleicher Name
export function sameSite(a, b) {
  if (a.bvNumber || b.bvNumber) return !!a.bvNumber && a.bvNumber === b.bvNumber;
  return (a.baustelle || "").trim().toLowerCase() === (b.baustelle || "").trim().toLowerCase();
}
export function buehnenOf(site) { return list("buehnen").filter((b) => sameSite(b, site)); }

// Bühnen von Vermietern, die abgemeldet werden müssen (ab dem Werktag vor dem Mietende)
// Abmelden fällig ab dem Werktag (Mo–Fr, ohne Feiertage) VOR dem Mietende:
// Mietende Di 24.11. -> rot ab Mo 23.11.; Mietende Mo 30.11. -> rot ab Fr 27.11.
export function abmeldenAb(b) {
  let d = addDays(b.bis, -1);
  while (["Sa", "So"].includes(wdName(d)) || holiday(d)) d = addDays(d, -1);
  return d;
}
export function isDue(b, day = today()) {
  return !b.abgemeldetAm && !!b.bis && abmeldenAb(b) <= day;
}
export function dueBuehnen(day = today()) {
  return list("buehnen")
    .filter((b) => isDue(b, day))
    .sort((a, b) => a.bis.localeCompare(b.bis));
}

// Bestellen fällig: angelegt, beim Vermieter aber noch nicht bestellt – ab zwei Werktagen (Mo–Fr, ohne Feiertage)
// vor dem Mietbeginn. Beispiel: Mietbeginn Mo 07.12. -> fällig ab Do 03.12. Eigene Geräte nie.
export function bestellenAb(b) {
  let d = b.von;
  for (let n = 0; n < 2;) { d = addDays(d, -1); if (!["Sa", "So"].includes(wdName(d)) && !holiday(d)) n++; }
  return d;
}
// nur Bühnen, die ausdrücklich „noch nicht bestellt“ angelegt wurden (bestellOffen) – ältere Einträge ohne
// Bestell-Vermerk gelten nicht als offen (sie wurden vor dieser Funktion angelegt, Bestellstand unbekannt)
export function needsOrder(b) { return !!b.bestellOffen && !!b.vermieterId && !b.bestelltVon && !b.abgemeldetAm && !!b.von; }
export function isOrderDue(b, day = today()) { return needsOrder(b) && bestellenAb(b) <= day; }
export function isOrderLate(b, day = today()) { return isOrderDue(b, day) && b.von <= day; } // Mietbeginn erreicht: rot
export function orderDueBuehnen(day = today()) {
  return list("buehnen").filter((b) => isOrderDue(b, day)).sort((a, b) => a.von.localeCompare(b.von));
}

/* ---------- Abmelde-E-Mail an den Vermieter ---------- */
export function buehneText(b) {
  const n = Number(b.anzahl) > 1 ? `${b.anzahl}x ` : "";
  return `${n}${b.typ || "Bühne"}`;
}
// Signatur: eigene aus den Einstellungen, sonst automatisch aus dem Microsoft-Profil + Firmenblock
export const SIG_FIRMA = [
  "Friedrich Bühler GmbH & Co. KG",
  "Daimlerstr. 7 + 11 · 72213 Altensteig",
];
export const SIG_RECHT = [
  "Kommanditgesellschaft, Sitz Altensteig, Registergericht Stuttgart HRA 340760",
  "Komplementär: Bühler GmbH, Sitz Altensteig, Registergericht Stuttgart HRB 340170",
  "Geschäftsführer: Dipl.-Ing. (FH) Ulrich Bühler, Dipl.-Ing. (FH) Volker Bühler",
];
export function autoSignature() {
  const p = S.state.prefs && S.state.prefs.profile;
  if (!p || !p.name) return "";
  // Fax mit gleicher Vorwahl wie Telefon kurz: "Tel. +49 (0) 7453 9398-0 · Fax -33"
  let fax = p.fax || "";
  const pre = p.phone.lastIndexOf("-");
  if (fax && pre > 0 && fax.startsWith(p.phone.slice(0, pre + 1))) fax = fax.slice(pre);
  const tel = [p.phone ? `Tel. ${p.phone}` : "", fax ? `Fax ${fax}` : ""].filter(Boolean).join(" · ");
  return [
    `i. A. ${p.name}`, ...(p.job ? [p.job] : []), "",
    ...SIG_FIRMA, "",
    ...(tel ? [tel] : []), ...(p.mobile ? [`Mobil ${p.mobile}`] : []), ...(tel || p.mobile ? [""] : []),
    ...(p.mail ? [p.mail] : []), "www.buehler-stahlbau.de", "",
    ...SIG_RECHT,
  ].join("\n");
}
export function ownSignature() { return String((S.state.prefs && S.state.prefs.mailSignature) || "").trim(); }
export function signature() { return ownSignature() || autoSignature(); }
// vor dem Mietbeginn abgemeldet = storniert (noch nicht geliefert)
export function isStorno(b, day = today()) { return !!b.von && b.von > (b.abgemeldetAm || day); }
// „abgemeldet per E-Mail am 01.12.“ / „storniert telefonisch am …“
export function abmeldeText(b) {
  const wie = b.abgemeldetWie === "telefon" ? " telefonisch" : b.abgemeldetWie === "mail" ? " per E-Mail" : "";
  return `${isStorno(b) ? "storniert" : "abgemeldet"}${wie} am ${shortDate(b.abgemeldetAm)}`;
}
export function abmeldeMail(vermieter, buehnen, absender, day = today()) {
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const sites = [...new Set(buehnen.map((b) => baustelleLabel(b)))];
  // vor dem Mietbeginn: Stornierung · nach dem geplanten Mietende: Mietende = heute (die Miete endet erst mit der Abmeldung)
  const storno = buehnen.filter((b) => isStorno(b, day)), ab = buehnen.filter((b) => !isStorno(b, day));
  const art = !ab.length ? "Stornierung" : !storno.length ? "Abmeldung" : "Abmeldung/Stornierung";
  const subject = `${art} ${buehnen.length > 1 ? "Bühnen/Krane" : "Bühne/Kran"} – ${sites.join(", ")}`;
  const ende = (b) => (b.bis && b.bis >= day ? b.bis : day);
  const group = (bs, key) => {
    const grouped = new Map();
    for (const b of bs) {
      const k = [b.typ, baustelleLabel(b), b.standort, b.auftragsNr, key(b)].join("|");
      if (grouped.has(k)) grouped.get(k).anzahl += Number(b.anzahl) || 1;
      else grouped.set(k, { ...b, anzahl: Number(b.anzahl) || 1 });
    }
    return [...grouped.values()];
  };
  const head = (b) => {
    const parts = [`- ${buehneText(b)}`, `Baustelle: ${baustelleLabel(b)}${b.standort ? ", " + b.standort : ""}`];
    if (b.auftragsNr) parts.push(`Nummer: ${b.auftragsNr}`);
    return parts;
  };
  const abLines = group(ab, ende).map((b) => [...head(b), `Mietende: ${ende(b) === day && b.bis !== day ? "heute, " : ""}${longDate(ende(b))}`].join("\n  "));
  const stLines = group(storno, (b) => b.von).map((b) => [...head(b), `Mietbeginn (bestellt): ${longDate(b.von)}`].join("\n  "));
  const body = [
    anrede, "",
    ...(ab.length ? ["hiermit melden wir Folgendes ab und bitten um Abholung:", "", ...abLines, ""] : []),
    ...(storno.length ? [`hiermit stornieren wir ${ab.length ? "außerdem " : ""}folgende Bestellung:`, "", ...stLines, ""] : []),
    // Signatur: eigene (Einstellungen) oder automatisch aus dem Microsoft-Profil – sonst Name + Firma
    ...(signature() ? [...(/gr(u|ü)(ß|ss)/i.test(signature().split("\n")[0]) ? [] : ["Mit freundlichen Grüßen", ""]), signature()] : ["Mit freundlichen Grüßen", "", absender ? `i. A. ${absender}` : "", "", ...SIG_FIRMA, "www.buehler-stahlbau.de"]),
  ].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/* ---------- Bestell-E-Mail an den Vermieter (Bühnen + Krane) ---------- */
export function bestellMail(vermieter, buehnen, absender) {
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const sites = [...new Set(buehnen.map((b) => baustelleLabel(b)))];
  const subject = `Bestellung ${buehnen.length > 1 ? "Bühnen/Krane" : "Bühne/Kran"} – ${sites.join(", ")}`;
  const grouped = new Map();
  for (const b of buehnen) {
    const k = [b.typ, baustelleLabel(b), b.standort, b.auftragsNr, b.von, b.bis].join("|");
    if (grouped.has(k)) grouped.get(k).anzahl += Number(b.anzahl) || 1;
    else grouped.set(k, { ...b, anzahl: Number(b.anzahl) || 1 });
  }
  const lines = [...grouped.values()].map((b) => {
    const parts = [`- ${buehneText(b)}`, `Baustelle: ${baustelleLabel(b)}${b.standort ? ", " + b.standort : ""}`];
    if (b.auftragsNr) parts.push(`Nummer: ${b.auftragsNr}`);
    parts.push(`Mietbeginn: ${longDate(b.von)}`);
    if (b.bis) parts.push(`Mietende (voraussichtlich): ${longDate(b.bis)}`);
    return parts.join("\n  ");
  });
  const body = [
    anrede, "",
    "hiermit bestellen wir:", "",
    ...lines, "",
    "Bitte bestätigen Sie uns die Bestellung.", "",
    ...(signature() ? [...(/gr(u|ü)(ß|ss)/i.test(signature().split("\n")[0]) ? [] : ["Mit freundlichen Grüßen", ""]), signature()] : ["Mit freundlichen Grüßen", "", absender ? `i. A. ${absender}` : "", "", ...SIG_FIRMA, "www.buehler-stahlbau.de"]),
  ].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/* ---------- Mietfrei / geänderter Mietbeginn (E-Mail an den Vermieter) ---------- */
export function mietfreiOn(b, d) { return (b.mietfrei || []).find((p) => p.von <= d && p.bis >= d) || null; }
function mailSig(absender) {
  return signature() ? [...(/gr(u|ü)(ß|ss)/i.test(signature().split("\n")[0]) ? [] : ["Mit freundlichen Grüßen", ""]), signature()] : ["Mit freundlichen Grüßen", "", absender ? `i. A. ${absender}` : "", "", ...SIG_FIRMA, "www.buehler-stahlbau.de"];
}
function geraetLines(b) {
  const parts = [`- ${buehneText(b)}`, `Baustelle: ${baustelleLabel(b)}${b.standort ? ", " + b.standort : ""}`];
  if (b.auftragsNr) parts.push(`Nummer: ${b.auftragsNr}`);
  return parts.join("\n  ");
}
const zr = (p) => `${longDate(p.von)} bis ${longDate(p.bis)}`;
// neu: Mietfrei melden · alt+neu: Änderung · nur alt: Mietfrei entfällt
export function mietfreiMail(vermieter, b, neu, alt, absender) {
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const subject = `${neu && !alt ? "Mietfrei-Meldung" : "Änderung Mietfrei-Meldung"} Bühne/Kran – ${baustelleLabel(b)}`;
  const text = neu && !alt ? [`für folgendes Gerät melden wir eine mietfreie Zeit vom ${zr(neu)}:`]
    : neu ? [`die gemeldete mietfreie Zeit für folgendes Gerät ändert sich:`, `bisher: ${zr(alt)}`, `neu: ${zr(neu)}`]
    : [`die gemeldete mietfreie Zeit vom ${zr(alt)} für folgendes Gerät entfällt – das Gerät wird in dieser Zeit wie geplant genutzt.`];
  const body = [anrede, "", ...text, "", geraetLines(b), "", ...mailSig(absender)].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
export function mietfreiMailMulti(vermieter, bs, neu, absender) {
  if (bs.length === 1) return mietfreiMail(vermieter, bs[0], neu, null, absender);
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const sites = [...new Set(bs.map((b) => baustelleLabel(b)))];
  const subject = `Mietfrei-Meldung Bühnen/Krane – ${sites.join(", ")}`;
  const body = [anrede, "", `für folgende Geräte melden wir eine mietfreie Zeit vom ${zr(neu)}:`, "", ...bs.map(geraetLines), "", ...mailSig(absender)].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
export function beginnMail(vermieter, b, altVon, absender) {
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const subject = `Änderung Mietbeginn Bühne/Kran – ${baustelleLabel(b)}`;
  const body = [anrede, "", "der Mietbeginn für folgendes Gerät ändert sich:", `bisher: ${longDate(altVon)}`, `neu: ${longDate(b.von)}`, "",
    geraetLines(b), ...(b.bis ? [`  Mietende (voraussichtlich): ${longDate(b.bis)}`] : []), "", "Bitte bestätigen Sie uns die Änderung.", "", ...mailSig(absender)].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// mehrere Geräte EINES Vermieters: items = [{ b: <Gerät mit neuem Mietbeginn>, altVon }]
export function beginnMailMulti(vermieter, items, absender) {
  if (items.length === 1) return beginnMail(vermieter, items[0].b, items[0].altVon, absender);
  const anrede = vermieter.ansprechpartner ? `Guten Tag ${vermieter.ansprechpartner},` : "Sehr geehrte Damen und Herren,";
  const sites = [...new Set(items.map((x) => baustelleLabel(x.b)))];
  const subject = `Änderung Mietbeginn Bühnen/Krane – ${sites.join(", ")}`;
  const lines = items.map(({ b, altVon }) => [geraetLines(b), `  Mietbeginn bisher: ${longDate(altVon)}`, `  Mietbeginn neu: ${longDate(b.von)}`, ...(b.bis ? [`  Mietende (voraussichtlich): ${longDate(b.bis)}`] : [])].join("\n"));
  const body = [anrede, "", "der Mietbeginn für folgende Geräte ändert sich:", "", ...lines, "", "Bitte bestätigen Sie uns die Änderung.", "", ...mailSig(absender)].join("\n");
  return `mailto:${encodeURIComponent(vermieter.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/* ---------- Datei für die tägliche E-Mail (Power Automate) ----------
   Je Tag (heute + 60 Tage) die bis dahin fälligen, nicht abgemeldeten Bühnen –
   fertig als Text/HTML, damit der Ablauf nur noch den heutigen Tag auslesen muss. */
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function dueFile() {
  const t0 = today();
  const tage = {};
  for (let i = 0; i <= 60; i++) {
    const day = addDays(t0, i);
    const due = dueBuehnen(day);
    const rows = due.map((b) => {
      const v = get("vermieter", b.vermieterId);
      return { buehne: buehneText(b), baustelle: baustelleLabel(b), bis: b.bis, vermieter: v ? v.firma : "Bühler (eigene)", email: v ? v.email || "" : "" };
    });
    const text = rows.map((r) => `- ${r.buehne} – ${r.baustelle} – ${r.vermieter} (Mietende ${longDate(r.bis)})`).join("\n");
    const html = rows.length
      ? `<p>Diese Bühnen können abgemeldet werden:</p><ul>${rows.map((r) => `<li><b>${esc(r.buehne)}</b> – ${esc(r.baustelle)} – ${esc(r.vermieter)} (Mietende ${esc(longDate(r.bis))})</li>`).join("")}</ul>`
      : "";
    tage[day] = { anzahl: rows.length, text, html, buehnen: rows };
  }
  return { format: "stahlwork-buehnen-abmelden", version: 1, stand: new Date().toISOString(), tage };
}

/* ---------- Abgleich mit OneDrive ---------- */
function offMap(v) {
  const out = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, arr] of Object.entries(v)) {
    if (!ID_RE.test(k) || !Array.isArray(arr)) continue;
    const ds = [...new Set(arr.filter((d) => typeof d === "string" && DAY_RE.test(d)))].slice(0, 400).sort();
    if (ds.length) out[k] = ds;
  }
  return out;
}
// Felder, die eine neuere App-Version kennt, diese aber nicht: unverändert weitergeben statt verwerfen
// (sonst könnte ein Gerät mit älterer Version beim Hochladen neue Angaben löschen)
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
function cleanRecord(kind, r) { return keepExtra(cleanRecord0(kind, r), r); }
function leihList(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => x && ID_RE.test(String(x.id || "")) && typeof x.name === "string" && x.name.trim()).slice(0, 30)
    .map((x) => ({ id: x.id, name: x.name.trim().slice(0, 80), off: Array.isArray(x.off) ? [...new Set(x.off.filter((d) => typeof d === "string" && DAY_RE.test(d)))].sort().slice(0, 400) : [] }));
}
function mietfreiList(v) {
  if (!Array.isArray(v)) return [];
  const ok = (d) => typeof d === "string" && DAY_RE.test(d);
  return v.filter((p) => p && ok(p.von) && ok(p.bis) && p.von <= p.bis).slice(0, 30)
    .map((p) => ({ von: p.von, bis: p.bis, at: ok(p.at) ? p.at : "", wie: p.wie === "telefon" ? "telefon" : "mail" }))
    .sort((a, b) => a.von.localeCompare(b.von));
}
function cleanRecord0(kind, r) {
  if (!r || typeof r !== "object" || !ID_RE.test(String(r.id || ""))) return null;
  const s = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
  const day = (v) => (typeof v === "string" && DAY_RE.test(v) ? v : "");
  const ids = (v) => (Array.isArray(v) ? v.filter((x) => ID_RE.test(String(x))) : []);
  const base = { id: r.id, updatedAt: Number(r.updatedAt) || 0 };
  switch (kind) {
    case "vermieter": return { ...base, firma: s(r.firma), ansprechpartner: s(r.ansprechpartner), email: s(r.email), telefon: s(r.telefon), kundenNr: s(r.kundenNr) };
    case "monteure": return { ...base, name: s(r.name), aktiv: r.aktiv !== false, rm: r.rm === true && r.maler !== true, maler: r.maler === true, ...(r.user ? { user: s(r.user, 120).toLowerCase() } : {}) }; // user: Nutzer der App (Richtmeister, Bautagesbericht)
    case "trupps": return { ...base, name: s(r.name), fuehrerId: ID_RE.test(String(r.fuehrerId || "")) ? r.fuehrerId : null, monteure: ids(r.monteure), sort: Number(r.sort) || 0 };
    case "einsaetze": return { ...base, truppId: ID_RE.test(String(r.truppId || "")) ? r.truppId : null, bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "",
      baustelle: s(r.baustelle), von: day(r.von), bis: day(r.bis), monteure: ids(r.monteure), off: offMap(r.off), leih: s(r.leih, 500), kran: s(r.kran), abschnitt: s(r.abschnitt, 120), leiharbeiter: leihList(r.leiharbeiter), notiz: s(r.notiz, 2000) };
    case "abwesenheiten": return { ...base, monteurId: ID_RE.test(String(r.monteurId || "")) ? r.monteurId : null,
      typ: ["krank", "ausgleich", "schulung"].includes(r.typ) ? r.typ : "urlaub", von: day(r.von), bis: day(r.bis), notiz: s(r.notiz, 500) };
    case "ignoriert": return { ...base, mid: ID_RE.test(String(r.mid || "")) ? r.mid : null, bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "", von: day(r.von), bis: day(r.bis), by: s(r.by, 120) };
    case "farben": return { ...base, key: s(r.key, 160), farbe: Number.isInteger(r.farbe) && r.farbe >= 0 && r.farbe < 64 ? r.farbe : 0 };
    case "buehnen": return { ...base, bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "", baustelle: s(r.baustelle), standort: s(r.standort),
      vermieterId: ID_RE.test(String(r.vermieterId || "")) ? r.vermieterId : null, typ: s(r.typ), anzahl: Math.max(1, Math.min(99, Number(r.anzahl) || 1)),
      von: day(r.von), bis: day(r.bis), abgemeldetAm: day(r.abgemeldetAm), auftragsNr: s(r.auftragsNr), notiz: s(r.notiz, 1000),
      bestelltVon: day(r.bestelltVon), bestelltAm: day(r.bestelltAm), bestelltWie: ["mail", "telefon"].includes(r.bestelltWie) ? r.bestelltWie : "", abgemeldetWie: ["mail", "telefon"].includes(r.abgemeldetWie) ? r.abgemeldetWie : "", bestellOffen: r.bestellOffen === true && !r.bestelltVon, mietfrei: mietfreiList(r.mietfrei) };
  }
  return null;
}

function mergeRemote(m, remote) {
  const now = Date.now();
  const stale = !!m.syncedAt && now - m.syncedAt > STALE_AGE;
  const tomb = { ...m.tomb };
  for (const [id, at] of Object.entries((remote && remote.tomb) || {})) {
    if (ID_RE.test(id) && Number(at) > (tomb[id] || 0)) tomb[id] = Number(at);
  }
  // localNewer = OneDrive-Stand muss aktualisiert werden
  let localNewer = false;
  for (const kind of KINDS) {
    const r = (remote && remote.data && remote.data[kind]) || {};
    const out = {};
    const ids = new Set([...Object.keys(m.data[kind]), ...Object.keys(r)]);
    for (const id of ids) {
      const a = m.data[kind][id];
      const b = cleanRecord(kind, r[id]);
      if (stale && a && !b && !(m.edited && m.edited[id])) continue; // nur noch hier, nicht hier geändert -> weg
      const pick = a && b ? ((a.updatedAt || 0) > (b.updatedAt || 0) ? a : b) : a || b;
      if (tomb[id] && tomb[id] >= (pick.updatedAt || 0)) {
        if (b) localNewer = true; // in OneDrive noch vorhanden -> dort löschen
        // inzwischen von einem anderen Gerät archiviert, hier aber noch nicht hochgeladen geändert: Änderung ins Archiv
        if (a && m.edited && m.edited[id] && (!b || (a.updatedAt || 0) > (b.updatedAt || 0)) && ARCH_ENDS[kind] && ARCH.isOld(kind, a)) ARCH.write(ARCH.yearOf(kind, a), kind, a);
        continue;
      }
      if (pick !== b) localNewer = true; // fehlt in OneDrive oder dort älter
      out[id] = pick;
    }
    m.data[kind] = out;
  }
  for (const id of Object.keys(tomb)) if (now - tomb[id] > TOMB_MAX_AGE) delete tomb[id];
  m.tomb = tomb;
  if (splitBuehnen(m)) localNewer = true; // ältere Geräte: Anzahl > 1 aufteilen
  if (resolveConflicts(m)) localNewer = true; // gleichzeitig auf zwei Geräten eingetragen
  const rt = (remote && remote.tomb) || {};
  if (Object.keys(tomb).some((id) => !rt[id])) localNewer = true;
  m.tomb = tomb;
  return localNewer;
}

function fingerprint(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + str.length;
}

// Gibt true zurück, wenn sich durch den Abgleich etwas geändert hat
export async function syncMon({ full = false, names = null } = {}) {
  const m = mon();
  if (!full && !m.dirty && !(m.archDirty || []).length && !namesDiffer(m, names)) return false;
  const dd = await dataDir();
  const before = JSON.stringify(m.data);
  if (full) ARCH.noteFiles(await od.primeChildren(dd.id)); // eine Anfrage: Hauptdatei + welche Archiv-Jahre es gibt
  await syncMain(m, dd, names);
  await ARCH.sync(dd, { full });
  // einmal am Tag: seit mehr als 12 Monaten Vorbeies ins Archiv (erst sicher dort, dann aus der Hauptdatei)
  if (full && (await ARCH.archivePass(dd, (mm) => Object.keys(ARCH_ENDS).flatMap((kind) => Object.values(mm.data[kind]).map((rec) => ({ kind, rec })))))) await syncMain(m, dd);
  // Datei für die tägliche E-Mail (nur wenn sich die fälligen Bühnen geändert haben oder ein neuer Tag ist)
  if (canEdit()) {
    const due = dueFile();
    const fp = fingerprint(JSON.stringify(due.tage));
    if (fp !== m.dueFp) {
      await od.putJson(dd.id, DUE_FILE, due, null);
      m.dueFp = fp;
    }
  }
  saveSoon();
  return JSON.stringify(m.data) !== before;
}
// BV-Bezeichnung aus BauDoc (names: BV-Nr. -> Bezeichnung) übernehmen – NUR auf den gerade mit OneDrive
// abgeglichenen Stand, nie auf einen veralteten lokalen (sonst überschriebe der neue Zeitstempel fremde Änderungen)
const NAME_KINDS = ["einsaetze", "buehnen"];
function namesDiffer(m, names) {
  if (!names || !names.size || !canEdit()) return false;
  return NAME_KINDS.some((kind) => Object.values(m.data[kind]).some((r) => { const t = r.bvNumber && names.get(r.bvNumber); return t && r.baustelle !== t; }));
}
function applyNames(m, names) {
  if (!namesDiffer(m, names)) return false;
  for (const kind of NAME_KINDS) for (const r of Object.values(m.data[kind])) {
    const t = r.bvNumber && names.get(r.bvNumber);
    if (t && r.baustelle !== t) m.data[kind][r.id] = { ...r, baustelle: t, updatedAt: Date.now() };
  }
  return true;
}
async function syncMain(m, dd, names = null) {
  let renamed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    // keine lokale Änderung und Datei unverändert (gleiches Änderungskennzeichen): nicht herunterladen
    const remote = await od.getJson(dd.id, FILE, { ifChanged: !m.dirty && m.etag ? m.etag : null });
    if (remote && remote.unchanged) {
      m.syncedAt = Date.now();
      // lokaler Stand = OneDrive-Stand: Bezeichnung hier übernehmen und hochladen
      if (!applyNames(m, names)) break;
      renamed = true; m.dirty = true; m.rev++; saveSoon();
      continue;
    }
    const rev = m.rev;
    let upload = m.dirty || !remote;
    if (remote && remote.eTag !== m.etag) upload = mergeRemote(m, remote.data) || upload;
    if (applyNames(m, names)) { upload = true; renamed = true; }
    if (upload && canEdit()) {
      const res = await od.putJson(dd.id, FILE, { format: "stahlwork-baumon", version: 1, data: m.data, tomb: m.tomb }, remote ? remote.eTag : null);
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
  if (renamed) { m.rev++; saveSoon(); }
}

// nur für automatische Tests
export { cleanRecord as _cleanRecord };
