/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauTer – Auswertung: Auslastung der Fertigung je Woche (Soll / Ist / Simulation)

   Ablage in OneDrive:  Stahlwork/BauTer/_daten/auswertung.json  (eigene Datei: ältere App-Versionen
   kennen sie nicht und können sie daher nicht überschreiben). Nur mit dem Recht „BauTer bearbeiten“.
     anfragen:      { name, t, fk, von, bis, on }            – noch nicht beauftragt, nur in der Auswertung
     verschiebung:  { bvNumber, fids ([] = alle Abschnitte; seit 3.41, vorher nur fid), fid (nur für ältere Versionen), wo (Wochen, ±), on }  – Planung bleibt unverändert
     soll:          id "std": { h } Standard je Woche; id = Montag "JJJJ-MM-TT": { h } von Hand
   Beim Abgleich gewinnt je Datensatz der neuere Stand; Gelöschtes über Grabsteine (wie bauter.json).

   Soll automatisch (vom Standard): je fehlendem Arbeitstag Mo–Fr (Feiertag, Betriebsurlaub) −20 %,
   Brückentag (Feiertag am Do → Fr bzw. am Di → Mo, wenn dieser nicht ohnehin fehlt) zusätzlich −10 %,
   je Ferientag BW (Mo–Fr, nicht schon abgezogen) −3 %; auf 10 h gerundet. Ein Wert von Hand geht vor.
   Tonnage-Ansicht: Soll = Standard ÷ 7,0 h/t (2.100 h = 300 t) mit derselben Kürzung, auf 10 t gerundet.
========================================================= */
import * as od from "./onedrive.js";
import { S, saveSoon } from "./store.js";
import { newId } from "./util.js";
import * as K from "./bauter.js";
import { addDays, mondayOf, holiday, schoolHoliday } from "./plan-core.js";

export const KINDS = ["anfragen", "verschiebung", "soll"];
const FILE = "auswertung.json";
const TOMB_MAX_AGE = 180 * 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SOLL_STD = 2100;

function st() {
  const s = S.state;
  if (!s.terAusw || typeof s.terAusw !== "object" || Array.isArray(s.terAusw)) s.terAusw = {};
  const m = s.terAusw;
  if (!m.data || typeof m.data !== "object") m.data = {};
  for (const k of KINDS) if (!m.data[k] || typeof m.data[k] !== "object" || Array.isArray(m.data[k])) m.data[k] = {};
  if (!m.tomb || typeof m.tomb !== "object") m.tomb = {};
  if (typeof m.rev !== "number") m.rev = 0;
  return m;
}
export const rev = () => st().rev;
export function list(kind) { return Object.values(st().data[kind]); }
export function get(kind, id) { return (id && st().data[kind][id]) || null; }
let lastStamp = 0;
export function put(kind, rec) {
  const m = st();
  if (!rec.id) rec.id = newId();
  rec.updatedAt = lastStamp = Math.max(Date.now(), lastStamp + 1);
  m.data[kind][rec.id] = rec;
  m.dirty = true; m.rev++;
  saveSoon();
  return rec;
}
export function remove(kind, id) {
  const m = st();
  if (!m.data[kind][id]) return;
  delete m.data[kind][id];
  m.tomb[id] = Date.now();
  m.dirty = true; m.rev++;
  saveSoon();
}

/* ---------- Bereinigen (fremde/alte Daten) ---------- */
export function cleanRecord(kind, r) {
  if (!r || typeof r !== "object" || !ID_RE.test(String(r.id || ""))) return null;
  const s = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const day = (v) => (typeof v === "string" && DAY_RE.test(v) ? v : "");
  const num = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 ? Math.min(x, 10000000) : 0; };
  const base = { id: r.id, updatedAt: Number(r.updatedAt) || 0 };
  switch (kind) {
    case "anfragen": return { ...base, name: s(r.name, 60), t: num(r.t), fk: K.fkRound(r.fk) || K.FK_DEFAULT, von: day(r.von), bis: day(r.bis), on: r.on === true };
    case "verschiebung": {
      const wo = Math.round(Number(r.wo) || 0);
      const fids = Array.isArray(r.fids) ? [...new Set(r.fids.filter((x) => ID_RE.test(String(x || ""))))].slice(0, 50) : [];
      return { ...base, bvNumber: /^\d{5}$/.test(String(r.bvNumber || "")) ? String(r.bvNumber) : "", fid: ID_RE.test(String(r.fid || "")) ? r.fid : "", ...(fids.length ? { fids } : {}), wo: Math.max(-52, Math.min(52, wo)), on: r.on === true };
    }
    case "soll": return r.id === "std" || DAY_RE.test(r.id) ? { ...base, h: num(r.h) } : null;
  }
  return null;
}

/* ---------- Abgleich ---------- */
function merge(m, remote) {
  const tomb = { ...m.tomb };
  for (const [id, at] of Object.entries((remote && remote.tomb) || {})) if (ID_RE.test(id) && Number(at) > (tomb[id] || 0)) tomb[id] = Number(at);
  let localNewer = false;
  for (const kind of KINDS) {
    const r = (remote && remote.data && remote.data[kind]) || {};
    const out = {};
    for (const id of new Set([...Object.keys(m.data[kind]), ...Object.keys(r)])) {
      const a = m.data[kind][id], b = cleanRecord(kind, r[id]);
      const pick = a && b ? ((a.updatedAt || 0) > (b.updatedAt || 0) ? a : b) : a || b;
      if (!pick) continue;
      if (tomb[id] && tomb[id] >= (pick.updatedAt || 0)) { if (b) localNewer = true; continue; }
      if (pick !== b) localNewer = true;
      out[id] = pick;
    }
    m.data[kind] = out;
  }
  const now = Date.now();
  for (const id of Object.keys(tomb)) if (now - tomb[id] > TOMB_MAX_AGE) delete tomb[id];
  m.tomb = tomb;
  const rt = (remote && remote.tomb) || {};
  if (Object.keys(tomb).some((id) => !rt[id])) localNewer = true;
  return localNewer;
}
// nur mit „BauTer bearbeiten“; gibt true zurück, wenn sich etwas geändert hat
export async function syncAusw({ full = false } = {}) {
  if (!K.canEdit()) return false;
  const m = st();
  if (!full && !m.dirty) return false;
  const dd = await K.dataDir();
  const before = JSON.stringify(m.data);
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await od.getJson(dd.id, FILE, { ifChanged: !m.dirty && m.etag ? m.etag : null });
    if (remote && remote.unchanged) break;
    const r0 = m.rev;
    let upload = m.dirty || !remote;
    if (remote && remote.eTag !== m.etag) upload = merge(m, remote.data) || upload;
    if (upload) {
      const res = await od.putJson(dd.id, FILE, { format: "stahlwork-bauter-auswertung", version: 1, data: m.data, tomb: m.tomb }, remote ? remote.eTag : null);
      if (res.conflict) continue;
      m.etag = res.eTag;
    } else if (remote) m.etag = remote.eTag;
    if (m.rev === r0) m.dirty = false;
    break;
  }
  saveSoon();
  return JSON.stringify(m.data) !== before;
}

/* ---------- Soll ---------- */
export function sollStd() { const r = get("soll", "std"); return r && r.h > 0 ? r.h : SOLL_STD; }
const lost = (d) => !!holiday(d) || K.isBU(d);
// automatisches Soll einer Woche (Montag) mit Begründung
export function sollAuto(mo, base = sollStd()) {
  const days = Array.from({ length: 5 }, (_, i) => addDays(mo, i));
  const off = days.filter(lost);
  let pct = 20 * off.length;
  const why = [];
  if (off.length) why.push(off.length === 5 ? "Woche zu" : `${off.length} Tag${off.length > 1 ? "e" : ""} zu`);
  const bridge = (holiday(days[3]) && !lost(days[4]) ? 1 : 0) + (holiday(days[1]) && !lost(days[0]) ? 1 : 0);
  if (bridge) { pct += 10 * bridge; why.push(bridge > 1 ? "2 Brückentage" : "Brückentag"); }
  const fer = days.filter((d) => !lost(d) && schoolHoliday(d)).length;
  if (fer) { pct += 3 * fer; why.push(`${fer} Ferientag${fer > 1 ? "e" : ""}`); }
  const f = (100 - Math.min(100, pct)) / 100;
  const h = Math.max(0, Math.round((base * f) / 10) * 10);
  const t = Math.max(0, Math.round((base / K.FK_DEFAULT * f) / 10) * 10); // Tonnage: Standard ÷ 7,0 (2.100 h = 300 t), gleiche Kürzung
  return { h, t, why: why.join(", ") };
}
export function sollOf(mo) {
  const a = sollAuto(mo);
  const r = get("soll", mo);
  return r ? { h: r.h, t: Math.round(r.h / K.FK_DEFAULT / 10) * 10, hand: true, auto: a.h, autoT: a.t, why: "von Hand" } : { h: a.h, t: a.t, hand: false, auto: a.h, autoT: a.t, why: a.why };
}
export function setSoll(mo, h) {
  const r = get("soll", mo);
  if (h == null) { if (r) remove("soll", mo); return; }
  put("soll", { ...(r || {}), id: mo, h: Math.max(0, Math.round(h)) });
}
export function setSollStd(h) { const r = get("soll", "std"); put("soll", { ...(r || {}), id: "std", h: Math.max(0, Math.round(h)) }); }

/* ---------- Simulation ---------- */
// Abschnitt um wo Wochen verschoben (Schlösser wandern mit)
export function shifted(f, wo) {
  const n = wo * 7, lock = {};
  for (const [mo, v] of Object.entries(f.lock || {})) lock[addDays(mo, n)] = v;
  return { ...f, von: addDays(f.von, n), bis: addDays(f.bis, n), lock };
}
// gewählte Abschnitte einer Verschiebung ([] = alle); ältere Einträge haben nur fid
export const fidsOf = (v) => (Array.isArray(v.fids) && v.fids.length ? v.fids : v.fid ? [v.fid] : []);
export const sectionsFor = (v) => { const ids = fidsOf(v); return K.sectionsOf(v.bvNumber).filter((f) => !ids.length || ids.includes(f.id)); };
// „alle Abschnitte“ / „Abschnitt 1 + 3“ / „Fertigung“
export function secLabel(v) {
  const all = K.sectionsOf(v.bvNumber), ids = fidsOf(v);
  if (!ids.length) return all.length > 1 ? "alle Abschnitte" : "Fertigung";
  const nums = all.map((f, i) => (ids.includes(f.id) ? i + 1 : 0)).filter(Boolean);
  return `Abschnitt${nums.length > 1 ? "e" : ""} ${nums.join(" + ")}`;
}
const addWeeks = (out, f, sign) => { for (const w of K.weeksOf(f)) if (w.at) { const o = out[w.mo] || (out[w.mo] = { t: 0, h: 0 }); o.t += sign * w.t; o.h += sign * w.h; } };
export function anfrageSection(a) { return { von: a.von, bis: a.bis, t: a.t, h: Math.round(a.t * a.fk), lock: {} }; }
// je Woche (Montag) ab start: { mo, soll, ist, anf, ver } – jeweils { t, h }
export function series(start, n, { anf: withAnf = true, ver: withVer = true } = {}) {
  const ist = K.weekTotals([...new Set(K.list("fertigung").map((f) => f.bvNumber).filter(Boolean))]);
  const anf = {}, ver = {};
  if (withAnf) for (const a of list("anfragen")) if (a.on && a.von && a.bis && a.von <= a.bis) addWeeks(anf, anfrageSection(a), 1);
  if (withVer) for (const v of list("verschiebung")) if (v.on && v.wo) for (const f of sectionsFor(v)) { addWeeks(ver, f, -1); addWeeks(ver, shifted(f, v.wo), 1); }
  const z = { t: 0, h: 0 };
  return Array.from({ length: n }, (_, i) => {
    const mo = addDays(mondayOf(start), i * 7);
    return { mo, soll: sollOf(mo), ist: ist[mo] || z, anf: anf[mo] || z, ver: ver[mo] || z };
  });
}
export const anyOn = () => list("anfragen").some((a) => a.on) || list("verschiebung").some((v) => v.on && v.wo);
