/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauTer – Terminplanung (Grobplanung nach Auftragserteilung): Daten und Abgleich

   Ablage in OneDrive:  Stahlwork/BauTer/_daten/bauter.json

   Datensätze je Art mit eigener ID und Änderungszeit. Beim Abgleich gewinnt je Datensatz der
   neuere Stand; Gelöschtes wird über "Grabsteine" gemerkt (wie BauMon/BauKon).
     plaene:          { bvNumber, baustelle, exc: [1–4], dv: "3.2"|"3.3"|"3.4"|"3.5"|"", kz: "AB" }  – je BV einer
     fertigung:       { bvNumber, von, bis, t, fk, h, txt, lock: { "<Montag JJJJ-MM-TT>": { t, h } } }  – Abschnitte
                      fk = Faktor Stunden je Tonne (eine Nachkommastelle), h = t × fk (gerundet, gespeichert)
                      fremd = Fremdfertigung (Firma in txt): schraffiert, zählt nicht zur Auslastung der Werkstatt (ab 3.40)
     montage:         { bvNumber, von, bis, lief, txt, extra: ["JJJJ-MM-TT", …] }  – lief = nur Lieferung
     betriebsurlaub:  { von, bis, notiz }
   Der Projektleiter ist ein Grunddatum des BV (siehe pl.js), nicht Teil dieser Datei.

   Verteilung der Fertigung auf Wochen: nach Arbeitstagen (Mo–Fr ohne Feiertage BW und Betriebsurlaub),
   ganze Zahlen (größter Rest). Festgehaltene Wochen (lock) behalten ihren Wert, der Rest des Abschnitts
   verteilt sich auf die übrigen Wochen – die Summe des Abschnitts bleibt gleich.
   Anlaufwoche: ab 10 Arbeitstagen bekommt die erste Woche mit Arbeitstagen keine Tonnage/Stunden
   (die Fertigung läuft erst an); von Hand eingetragene Werte (Schloss) gelten trotzdem.
========================================================= */
import * as od from "./onedrive.js";
import { CONFIG } from "./config.js";
import { S, saveSoon } from "./store.js";
import { newId } from "./util.js";
import { makeArchive } from "./plan-archive.js";
import { addDays, mondayOf, parseDay, today, holiday, isoWeek, wdName } from "./plan-core.js";

export const KINDS = ["plaene", "fertigung", "montage", "betriebsurlaub"];
const FILE = "bauter.json";
const TOMB_MAX_AGE = 180 * 24 * 3600 * 1000;
const STALE_AGE = 150 * 24 * 3600 * 1000; // siehe baukon.js
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DV = ["3.2", "3.3", "3.4", "3.5"];

/* ---------- Zustand ---------- */
let checked = null;
export function ter() {
  const st = S.state;
  if (!st.ter || typeof st.ter !== "object" || Array.isArray(st.ter)) st.ter = {};
  const m = st.ter;
  if (!m.data || typeof m.data !== "object") m.data = {};
  for (const k of KINDS) if (!m.data[k] || typeof m.data[k] !== "object" || Array.isArray(m.data[k])) m.data[k] = {};
  if (!m.tomb || typeof m.tomb !== "object") m.tomb = {};
  if (typeof m.rev !== "number") m.rev = 0;
  if (checked !== m) { checked = m; if (resolveConflicts(m)) { m.dirty = true; m.rev++; } }
  return m;
}

// Bearbeiten: Recht „BauTer bearbeiten“ (eigenes OneDrive: Besitzer nach seinen Häkchen; ohne Anmeldung: immer)
export function canEdit() {
  if (!od.isConfigured || !od.isConfigured()) return true;
  const r = S.state.rights;
  if (!od.getAblage || !od.getAblage()) return !r || !r.owner || r.terEdit !== false;
  return !!(r && r.terEdit);
}

/* ---------- Archiv: vorbei seit mehr als 12 Monaten -> je Jahr eigene Datei (siehe plan-archive.js) ---------- */
// Ende eines Plans = letzter Termin des BV (ohne Termine: nie archivieren)
function planEnd(bv) {
  let e = "";
  if (!bv) return e;
  const m = ter();
  for (const k of ["fertigung", "montage"]) {
    for (const r of Object.values(m.data[k])) if (r.bvNumber === bv && r.bis > e) e = r.bis;
    for (const r of ARCH ? ARCH.records(k) : []) if (r.bvNumber === bv && r.bis > e) e = r.bis;
  }
  return e;
}
// wieder in die Planung geholt (neuer Bauabschnitt): zählt ab diesem Tag als Ende
const plEnd = (r) => { const e = planEnd(r.bvNumber), w = r.wieder || ""; return w > e ? w : e; };
const ARCH_ENDS = { plaene: (r) => plEnd(r), fertigung: (r) => r.bis, montage: (r) => r.bis, betriebsurlaub: (r) => r.bis };
let ARCH = null;
ARCH = makeArchive({
  key: "bauter", format: "stahlwork-bauter-archiv", ends: ARCH_ENDS,
  clean: (kind, r) => cleanRecord(kind, r), state: () => ter(), canEdit: () => canEdit(), folder: () => dataDir(),
});
export const archive = ARCH;
export async function dataDir() {
  const dir = await od.appDir("ter", CONFIG.terFolder || "BauTer");
  return od.ensureFolder(dir.id, CONFIG.dataFolder);
}

export function list(kind) {
  const main = ter().data[kind];
  const out = Object.values(main);
  for (const r of ARCH.records(kind)) if (!main[r.id]) out.push(r);
  return out;
}
// nur die laufenden Datensätze (ohne Archiv)
export function listMain(kind) { return Object.values(ter().data[kind]); }
export function get(kind, id) {
  if (!id) return null;
  const r = ter().data[kind][id];
  if (r) return r;
  const hit = ARCH.find(kind, id);
  return hit ? hit.rec : null;
}
let lastStamp = 0; // streng steigend: die zuletzt gespeicherte Eingabe ist immer die neueste
export function put(kind, rec) {
  const m = ter();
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
export function remove(kind, id) {
  const m = ter();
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
// BV aus der Planung nehmen: Plan, Abschnitte und Montagen
export function removePlan(bv) {
  for (const k of ["fertigung", "montage", "plaene"]) for (const r of list(k).filter((x) => x.bvNumber === bv)) remove(k, r.id);
}

/* ---------- Pläne ---------- */
export function planOf(bv) {
  if (!bv) return null;
  const xs = list("plaene").filter((p) => p.bvNumber === bv);
  const main = ter().data.plaene;
  return xs.find((p) => main[p.id]) || xs[0] || null;
}
export function sectionsOf(bv) { return list("fertigung").filter((f) => f.bvNumber === bv).sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id)); }
export function montagenOf(bv) { return list("montage").filter((x) => x.bvNumber === bv).sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id)); }
// Gesamt-Tonnage/-Stunden eines BV = Summe der Abschnitte
export function totalsOf(bv) {
  const fs = sectionsOf(bv);
  return { t: fs.reduce((a, f) => a + (f.t || 0), 0), h: fs.reduce((a, f) => a + (f.h || 0), 0), parts: fs.map((f) => f.t || 0) };
}
// „aktiv“ wie beim Archiv: noch ohne Termine oder letzter Termin innerhalb der letzten 12 Monate
export function isActivePlan(p) { const e = plEnd(p); return !e || e >= ARCH.cutoff(); }
// Plan wartet auf Termine: noch gar keine oder – wieder in die Planung geholt – noch keine ab diesem Tag
export function waitsForDates(bv) {
  const p = planOf(bv);
  if (!p) return false;
  const xs = [...sectionsOf(bv), ...montagenOf(bv)];
  return !xs.length || (!!p.wieder && !xs.some((x) => x.bis >= p.wieder));
}
// alle Termine vorbei (vor heute)?
export function onlyPast(bv) { const xs = [...sectionsOf(bv), ...montagenOf(bv)]; return xs.length > 0 && !xs.some((x) => x.bis >= today()); }
export function lastDate(bv) { return [...sectionsOf(bv), ...montagenOf(bv)].reduce((a, x) => (x.bis > a ? x.bis : a), ""); }
export function activePlans() { const main = ter().data.plaene; return Object.values(main).filter(isActivePlan); }
// Kürzel bei einem anderen aktiven BV schon vergeben?
export function kzTaken(kz, bv) {
  const k = String(kz || "").trim().toUpperCase();
  if (!k) return null;
  return activePlans().find((p) => p.kz === k && p.bvNumber !== bv) || null;
}
const LEGAL = /^(gmbh|ag|kg|co|ohg|gbr|ug|mbh|e\.?k\.?|e\.?v\.?|se|und|&|\+|gebr\.?|die|der|das|stadt|gemeinde)$/i;
const plain = (s) => String(s || "").replace(/Ä/g, "A").replace(/Ö/g, "O").replace(/Ü/g, "U").replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "s").toUpperCase().replace(/[^A-Z]/g, "");
// Vorschlag aus dem Bauherrn: Anfangsbuchstaben der ersten zwei Wörter, sonst weitere Buchstaben – bei aktiven BV noch frei
export function suggestKz(client, bv) {
  const words = String(client || "").split(/[\s,./-]+/).filter((w) => w && !LEGAL.test(w)).map(plain).filter(Boolean);
  const cands = [];
  const w1 = words[0] || "", w2 = words[1] || "";
  if (w1 && w2) cands.push(w1[0] + w2[0]);
  for (let i = 1; i < w1.length; i++) cands.push(w1[0] + w1[i]);
  if (w2) for (let i = 1; i < w2.length; i++) cands.push(w1[0] + w2[i]);
  for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") if (w1) cands.push(w1[0] + c);
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") cands.push(a + b);
  return cands.find((c) => c.length === 2 && !kzTaken(c, bv)) || "";
}
export function excText(exc) { const xs = (exc || []).slice().sort(); return xs.length ? "EXC " + xs.join("+") : ""; }

/* ---------- Arbeitstage ---------- */
// Betriebsurlaub wird je Tag sehr oft gefragt (Verteilung, Balken): Liste kurz zwischenspeichern
let buCache = null, buKey = "", buAt = 0;
function buList() {
  const key = ter().rev + "|" + ARCH._years.size;
  const now = Date.now();
  if (!buCache || key !== buKey || now - buAt > 2000) { buCache = list("betriebsurlaub").filter((b) => b.von && b.bis); buKey = key; buAt = now; }
  return buCache;
}
export function isBU(d) { return buList().some((b) => b.von <= d && d <= b.bis); }
export function buOf(d) { return buList().find((b) => b.von <= d && d <= b.bis) || null; }
export function isWeekend(d) { const w = wdName(d); return w === "Sa" || w === "So"; }
// Arbeitstag der Fertigung: Mo–Fr, kein Feiertag, kein Betriebsurlaub
export function isWorkday(d) { return !isWeekend(d) && !holiday(d) && !isBU(d); }
// Montagetag: wie Arbeitstag, zusätzlich einzeln ergänzte Tage (Wochenende, Feiertag, Betriebsurlaub)
export function isMontageDay(m, d) { return d >= m.von && d <= m.bis && (isWorkday(d) || (m.extra || []).includes(d)); }
// freie Tage im Zeitraum, die sich zur Montage ergänzen lassen
export function extraCandidates(von, bis) {
  const out = [];
  if (!von || !bis || von > bis) return out;
  for (let d = von, n = 0; d <= bis && n < 400; d = addDays(d, 1), n++) if (!isWorkday(d)) out.push(d);
  return out;
}

/* ---------- Betriebsurlaub und bestehende Termine (seit 3.42) ----------
   Anlegen/Ändern: Balken, die Arbeitstage verlieren, werden je Balken verschoben (gleich viele Arbeitstage:
   beginnt er vorher, wird er länger; beginnt er im Urlaub, wandert er dahinter) oder vom Urlaub überschrieben.
   Löschen/Verkürzen: nur Balken, die vor dem Urlaub beginnen und danach weitergehen, rücken zusammen;
   alle anderen bleiben, wo sie sind. Berechnet mit einer vorgegebenen Betriebsurlaubs-Liste (ohne zu speichern). */
const wdWith = (d, bus) => !isWeekend(d) && !holiday(d) && !bus.some((b) => b.von <= d && d <= b.bis);
const dayOk = (kind, r, d, bus) => wdWith(d, bus) || (kind === "montage" && (r.extra || []).includes(d));
export function barDays(kind, r, bus) {
  let n = 0;
  for (let d = r.von, i = 0; d <= r.bis && i < 800; d = addDays(d, 1), i++) if (dayOk(kind, r, d, bus)) n++;
  return n;
}
function nthDay(kind, r, von, n, bus) {
  let last = von;
  for (let d = von, c = 0, i = 0; i < 800; d = addDays(d, 1), i++) if (dayOk(kind, r, d, bus)) { c++; last = d; if (c >= n) return d; }
  return last;
}
function firstDay(kind, r, from, bus) { let d = from; for (let i = 0; i < 400 && !dayOk(kind, r, d, bus); i++) d = addDays(d, 1); return d; }
const extraIn = (r) => (r.extra ? { extra: r.extra.filter((d) => d >= r.von && d <= r.bis) } : {});
// Balken mit gleich vielen Tagen bei neuer Betriebsurlaubs-Liste
// keepVon: Balken beginnt vor dem Urlaub – Anfang bleibt, nur das Ende wandert
export function shiftBar(kind, r, n, bus, keepVon = false) {
  const von = keepVon ? r.von : firstDay(kind, r, r.von, bus);
  const next = { ...r, von, bis: nthDay(kind, r, von, n, bus) };
  return kind === "montage" ? { ...next, ...extraIn(next) } : next;
}
// betroffene Balken beim Anlegen/Ändern: [{ kind, r, n0, n1, shifted }]
export function buAffected(bu, busBefore, busAfter, recs) {
  const out = [];
  for (const [kind, r] of recs) {
    if (!r.von || !r.bis || r.von > bu.bis || r.bis < bu.von) continue;
    const n0 = barDays(kind, r, busBefore), n1 = barDays(kind, r, busAfter);
    if (n0 && n1 < n0) out.push({ kind, r, n0, n1, shifted: shiftBar(kind, r, n0, busAfter, r.von < bu.von) });
  }
  return out.sort((a, b) => a.r.bvNumber.localeCompare(b.r.bvNumber) || a.r.von.localeCompare(b.r.von));
}
// beim Löschen/Verkürzen: Balken über den alten Urlaub hinweg rücken zusammen: [[kind, neu]]
export function buShrink(old, busBefore, busAfter, recs) {
  const out = [];
  for (const [kind, r] of recs) {
    if (!(r.von < old.von && r.bis > old.bis)) continue;
    const n0 = barDays(kind, r, busBefore);
    const bis = nthDay(kind, r, r.von, n0, busAfter);
    if (n0 && bis < r.bis) { const next = { ...r, bis }; out.push([kind, kind === "montage" ? { ...next, ...extraIn(next) } : next]); }
  }
  return out;
}

/* ---------- Verteilung der Fertigung auf Wochen ---------- */
const RAMP_MIN_AT = 10; // ab so vielen Arbeitstagen bleibt die erste Woche ohne Tonnage
export const FK_DEFAULT = 7;
export const fkRound = (v) => { const x = Math.round(Number(String(v ?? "").replace(",", ".")) * 10) / 10; return Number.isFinite(x) && x > 0 ? Math.min(x, 1000) : 0; };
// Faktor eines Abschnitts (ältere Abschnitte ohne Faktor: aus Stunden ÷ Tonnage)
export function fkOf(f) { return fkRound(f && f.fk) || (f && f.t > 0 && f.h > 0 ? fkRound(f.h / f.t) : 0); }
// Vorschlag für einen neuen Abschnitt: Faktor des letzten Abschnitts des BV, sonst Standard
export function fkSuggest(bv) { const xs = sectionsOf(bv).map(fkOf).filter(Boolean); return xs.length ? xs[xs.length - 1] : FK_DEFAULT; }
// Wochen eines Abschnitts: [{ mo, kw, at, days: [Arbeitstage], t, h, locked }]
export function weeksOf(f) {
  const out = [];
  if (!f || !f.von || !f.bis || f.von > f.bis) return out;
  for (let mo = mondayOf(f.von), n = 0; mo <= f.bis && n < 200; mo = addDays(mo, 7), n++) {
    const days = [];
    for (let i = 0; i < 5; i++) { const d = addDays(mo, i); if (d >= f.von && d <= f.bis && isWorkday(d)) days.push(d); }
    out.push({ mo, kw: isoWeek(mo), at: days.length, days, t: 0, h: 0, locked: false });
  }
  const lock = f.lock || {};
  for (const w of out) if (lock[w.mo] && w.at) w.locked = true;
  const worked = out.filter((w) => w.at);
  const ramp = worked.length >= 2 && worked.reduce((a, w) => a + w.at, 0) >= RAMP_MIN_AT ? worked[0] : null;
  if (ramp) ramp.ramp = true;
  let free = out.filter((w) => !w.locked && w.at && w !== ramp);
  if (!free.length) free = out.filter((w) => !w.locked && w.at); // alle anderen festgehalten: Rest doch in die Anlaufwoche
  const A = free.reduce((a, w) => a + w.at, 0);
  for (const key of ["t", "h"]) {
    for (const w of out) if (w.locked) w[key] = Math.max(0, Math.round(Number(lock[w.mo][key]) || 0));
    const rem = Math.max(0, Math.round(Number(f[key]) || 0) - out.filter((w) => w.locked).reduce((a, w) => a + w[key], 0));
    if (!A) continue;
    const raw = free.map((w) => (rem * w.at) / A);
    const fl = raw.map(Math.floor);
    let rest = rem - fl.reduce((a, b) => a + b, 0);
    raw.map((r, i) => [r - fl[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, i]) => { if (rest > 0) { fl[i]++; rest--; } });
    free.forEach((w, i) => (w[key] = fl[i]));
  }
  return out;
}
// Summe der Wochenwerte (kann bei zu hoch festgehaltenen Wochen von der Summe des Abschnitts abweichen)
export function weeksSum(ws) { return { t: ws.reduce((a, w) => a + w.t, 0), h: ws.reduce((a, w) => a + w.h, 0) }; }
// Schlösser auf Wochen im Zeitraum (mit Arbeitstagen) beschränken
export function cleanLocks(f) {
  const ok = new Set(weeksOf({ ...f, lock: {} }).filter((w) => w.at).map((w) => w.mo));
  const out = {};
  for (const [mo, v] of Object.entries(f.lock || {})) if (ok.has(mo)) out[mo] = v;
  return out;
}
// je BV und Woche (Montag): Summe aller Abschnitte
// werk: nur eigene Fertigung (ohne Fremdfertigung) – für die Summen der Werkstatt
export function weekTotalsOf(bv, werk = false) {
  const out = {};
  for (const f of sectionsOf(bv)) if (!(werk && f.fremd)) for (const w of weeksOf(f)) {
    if (!w.at) continue;
    const o = out[w.mo] || (out[w.mo] = { t: 0, h: 0 });
    o.t += w.t; o.h += w.h;
  }
  return out;
}
// je Woche (Montag) über alle BV – Auslastung der eigenen Werkstatt (ohne Fremdfertigung)
export function weekTotals(bvs) {
  const out = {};
  for (const bv of bvs) for (const [mo, v] of Object.entries(weekTotalsOf(bv, true))) {
    const o = out[mo] || (out[mo] = { t: 0, h: 0 });
    o.t += v.t; o.h += v.h;
  }
  return out;
}
// je Monat ("JJJJ-MM") über alle Abschnitte: Wochenwerte anteilig nach Arbeitstagen auf die Monate verteilt
export function monthTotals() {
  const out = {};
  for (const f of list("fertigung")) if (!f.fremd) for (const w of weeksOf(f)) {
    if (!w.at) continue;
    for (const d of w.days) {
      const k = d.slice(0, 7);
      const o = out[k] || (out[k] = { t: 0, h: 0 });
      o.t += w.t / w.at; o.h += w.h / w.at;
    }
  }
  return out;
}

/* ---------- BauMon: demnächst anstehende Montagen (laufende Woche + 2 Wochen) ---------- */
export function upcomingMontagen(from = today()) {
  const von = mondayOf(from), bis = addDays(von, 20);
  return list("montage").filter((m) => m.bvNumber && m.bis >= from && m.von <= bis).sort((a, b) => a.von.localeCompare(b.von) || a.bvNumber.localeCompare(b.bvNumber));
}

/* ---------- Widersprüche nach dem Abgleich (Ergebnis auf allen Geräten gleich) ---------- */
// dasselbe BV zweimal eingeplant (zwei Geräte gleichzeitig): der zuletzt geänderte Plan gilt
function mergeDupPlans(m) {
  const byBv = new Map();
  for (const p of Object.values(m.data.plaene)) {
    if (!p.bvNumber) continue;
    if (!byBv.has(p.bvNumber)) byBv.set(p.bvNumber, []);
    byBv.get(p.bvNumber).push(p);
  }
  let changed = false;
  const now = Date.now();
  for (const xs of byBv.values()) {
    if (xs.length < 2) continue;
    xs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.id.localeCompare(b.id));
    for (const dup of xs.slice(1)) { delete m.data.plaene[dup.id]; m.tomb[dup.id] = Math.max(now, dup.updatedAt || 0); changed = true; }
  }
  return changed;
}
// Schlösser und Ergänzungstage nur innerhalb des Zeitraums
function cleanRanges(m) {
  let changed = false;
  for (const x of Object.values(m.data.montage)) {
    const ex = (x.extra || []).filter((d) => d >= x.von && d <= x.bis);
    if (ex.length !== (x.extra || []).length) { m.data.montage[x.id] = { ...x, extra: ex }; changed = true; }
  }
  return changed;
}
function resolveConflicts(m) {
  const a = mergeDupPlans(m);
  const b = cleanRanges(m);
  return a || b;
}

/* ---------- Abgleich mit OneDrive ---------- */
// Felder, die eine neuere App-Version kennt, diese aber nicht: unverändert weitergeben (siehe baukon.js)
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
function cleanRecord0(kind, r) {
  if (!r || typeof r !== "object" || !ID_RE.test(String(r.id || ""))) return null;
  const s = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
  const day = (v) => (typeof v === "string" && DAY_RE.test(v) ? v : "");
  const num = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 ? Math.min(x, 10000000) : 0; };
  const bv = (v) => (/^\d{5}$/.test(String(v || "")) ? String(v) : "");
  const base = { id: r.id, updatedAt: Number(r.updatedAt) || 0 };
  switch (kind) {
    case "plaene": return { ...base, bvNumber: bv(r.bvNumber), baustelle: s(r.baustelle),
      exc: Array.isArray(r.exc) ? [...new Set(r.exc.map(Number).filter((x) => x >= 1 && x <= 4))].sort() : [],
      dv: DV.includes(r.dv) ? r.dv : "", kz: /^[A-Z]{2}$/.test(String(r.kz || "")) ? r.kz : "", wieder: day(r.wieder) };
    case "fertigung": {
      const lock = {};
      if (r.lock && typeof r.lock === "object" && !Array.isArray(r.lock)) for (const [mo, v] of Object.entries(r.lock)) if (DAY_RE.test(mo) && v && typeof v === "object") lock[mo] = { t: num(v.t), h: num(v.h) };
      const fk = fkRound(r.fk);
      return { ...base, bvNumber: bv(r.bvNumber), von: day(r.von), bis: day(r.bis), t: num(r.t), ...(fk ? { fk } : {}), h: num(r.h), txt: s(r.txt, 60), lock, ...(r.fremd === true ? { fremd: true } : {}) };
    }
    case "montage": return { ...base, bvNumber: bv(r.bvNumber), von: day(r.von), bis: day(r.bis), lief: r.lief === true, txt: s(r.txt, 60),
      extra: Array.isArray(r.extra) ? [...new Set(r.extra.filter((d) => DAY_RE.test(String(d))))].sort().slice(0, 200) : [] };
    case "betriebsurlaub": return { ...base, von: day(r.von), bis: day(r.bis), notiz: s(r.notiz, 120) };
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
      if (!pick) continue;
      if (tomb[id] && tomb[id] >= (pick.updatedAt || 0)) {
        if (b) localNewer = true;
        // inzwischen von einem anderen Gerät archiviert, hier aber noch nicht hochgeladen geändert: Änderung ins Archiv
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
  if (resolveConflicts(m)) localNewer = true;
  const rt = (remote && remote.tomb) || {};
  if (Object.keys(tomb).some((id) => !rt[id])) localNewer = true;
  return localNewer;
}

// Gibt true zurück, wenn sich durch den Abgleich etwas geändert hat
/* Neue BV (angelegt seit 3.49) erscheinen von selbst oben „noch ohne Termine“ – einmal je BV, mit fester Kennung
   „auto-<BV>“: wieder herausgenommen bleibt herausgenommen, auf mehreren Geräten gleichzeitig angelegt = derselbe Eintrag.
   Nur auf Geräten mit BauTer-Bearbeiten-Recht und erst nach dem Abgleich (Stand der anderen Geräte bekannt). */
const AUTO_SINCE = Date.parse("2026-12-21T00:00:00Z");
const AUTO_DAYS = 60;
function autoCandidates() {
  if (!canEdit()) return [];
  const m = ter();
  const has = new Set();
  for (const k of ["plaene", "fertigung", "montage"]) for (const r of list(k)) if (r.bvNumber) has.add(r.bvNumber);
  return (S.state.projects || []).filter((p) => {
    const c = Number(p.createdAt) || 0;
    if (!/^\d{5}$/.test(String(p.number || "")) || c < AUTO_SINCE || Date.now() - c > AUTO_DAYS * 864e5 || has.has(p.number)) return false;
    const id = "auto-" + p.number;
    return !m.tomb[id] && !m.data.plaene[id] && !ARCH.find("plaene", id);
  });
}
function autoPlanNew() {
  const xs = autoCandidates();
  for (const p of xs) put("plaene", { id: "auto-" + p.number, bvNumber: p.number, baustelle: p.title || p.client || "", exc: [], dv: "", kz: "" });
  return xs.length;
}
export async function syncTer({ full = false, names = null } = {}) {
  const m = ter();
  const auto = autoCandidates().length > 0;
  if (!full && !auto && !m.dirty && !(m.archDirty || []).length && !namesDiffer(m, names)) return false;
  const dd = await dataDir();
  const before = JSON.stringify(m.data);
  if (full) ARCH.noteFiles(await od.primeChildren(dd.id));
  await syncMain(m, dd, names);
  if (auto && autoPlanNew()) await syncMain(m, dd);
  await ARCH.sync(dd, { full });
  if (full && (await ARCH.archivePass(dd, pickOld))) await syncMain(m, dd);
  saveSoon();
  return JSON.stringify(m.data) !== before;
}
// Archiv-Kandidaten: alles mit Ende (Pläne: letzter Termin des BV)
function pickOld(m) {
  const out = [];
  for (const kind of KINDS) for (const rec of Object.values(m.data[kind])) out.push({ kind, rec });
  return out;
}
// BV-Bezeichnung aus BauDoc übernehmen – nur auf den gerade mit OneDrive abgeglichenen Stand (siehe baukon.js)
function namesDiffer(m, names) {
  if (!names || !names.size || !canEdit()) return false;
  return Object.values(m.data.plaene).some((r) => { const t = r.bvNumber && names.get(r.bvNumber); return t && r.baustelle !== t; });
}
function applyNames(m, names) {
  if (!namesDiffer(m, names)) return false;
  for (const r of Object.values(m.data.plaene)) {
    const t = r.bvNumber && names.get(r.bvNumber);
    if (t && r.baustelle !== t) m.data.plaene[r.id] = { ...r, baustelle: t, updatedAt: (lastStamp = Math.max(Date.now(), lastStamp + 1)) };
  }
  return true;
}
async function syncMain(m, dd, names = null) {
  let renamed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await od.getJson(dd.id, FILE, { ifChanged: !m.dirty && m.etag ? m.etag : null });
    if (remote && remote.unchanged) {
      m.syncedAt = Date.now();
      if (!applyNames(m, names)) break;
      renamed = true; m.dirty = true; m.rev++; saveSoon();
      continue;
    }
    const rev = m.rev;
    let upload = m.dirty || !remote;
    if (remote && remote.eTag !== m.etag) upload = mergeRemote(m, remote.data) || upload;
    if (applyNames(m, names)) { upload = true; renamed = true; }
    if (upload && canEdit()) {
      const res = await od.putJson(dd.id, FILE, { format: "stahlwork-bauter", version: 1, data: m.data, tomb: m.tomb }, remote ? remote.eTag : null);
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

export { today, parseDay };
export { cleanRecord as _cleanRecord }; // für Tests
