/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauKon – Einteilung der Konstrukteure: Daten und Abgleich

   Ablage in OneDrive:  Stahlwork/BauKon/_daten/baukon.json

   Datensätze je Art mit eigener ID und Änderungszeit. Beim Abgleich gewinnt je
   Datensatz der neuere Stand; Gelöschtes wird über "Grabsteine" gemerkt (wie BauMon).
     konstrukteure: { name, aktiv, azubi, schule: Rhythmus, teilzeit, frei: Rhythmus }
                    Rhythmus = { w2: 14-tägig?, a: [Wochentage Woche A], b: [Woche B], ref: Montag Woche A }
                    Wochentage 1 = Mo … 5 = Fr
     zuteilungen:   { kId, bvNumber, baustelle, von, bis, text, codes: { "JJJJ-MM-TT": "U" } }
     abwesenheiten: { kId, typ: urlaub|krank|ausgleich|schule|arbeit, von, bis, notiz }
                    "arbeit" = Ausnahme: Schul-/Teilzeit-freier Tag wird zum Arbeitstag
     ausgeblendet:  { bvNumber, by } – Hinweis „Neue Bauvorhaben“ für dieses BV ausgeblendet (gilt für alle, seit 3.44)
========================================================= */
import * as od from "./onedrive.js";
import { CONFIG } from "./config.js";
import { S, saveSoon } from "./store.js";
import { newId } from "./util.js";
import { makeArchive } from "./plan-archive.js";
import { addDays, mondayOf, parseDay, today, holiday, wdName, shortDate, longDate, krankVorUrlaub } from "./plan-core.js";

export const KINDS = ["konstrukteure", "zuteilungen", "abwesenheiten", "ausgeblendet"];
const FILE = "baukon.json";
const TOMB_MAX_AGE = 180 * 24 * 3600 * 1000;
// Gerät länger nicht abgeglichen als Löschvermerke halten (mit Puffer): Einträge, die nur noch hier liegen
// und hier nicht geändert wurden, sind inzwischen gelöscht/archiviert -> nicht wieder hochladen
const STALE_AGE = 150 * 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- Kürzel ---------- */
export const STAHL = ["U", "V", "D", "M", "A", "W"]; // Reihenfolge wie in der PDF-Legende
export const ROH = ["F", "S", "B"];
export const CODE_NAMES = {
  U: "Übersichten", W: "Werkstattpläne", A: "Ableiten", V: "Verankerungspläne", M: "Modell", D: "Details",
  B: "Bewehrungspläne", F: "Fundamente", S: "Schalpläne",
};
// Art eines Balkens: "stahl" / "roh" nach den eingetragenen Kürzeln, "" = Platzhalter (noch ohne Kürzel)
export function artOf(z) {
  const cs = Object.values((z && z.codes) || {});
  if (cs.some((c) => STAHL.includes(c))) return "stahl";
  if (cs.some((c) => ROH.includes(c))) return "roh";
  return "";
}
export function codesFor(z) { const a = artOf(z); return a === "stahl" ? STAHL : a === "roh" ? ROH : [...STAHL, ...ROH]; }

/* ---------- Abwesenheit ---------- */
export const ABW_TYPES = { urlaub: "Urlaub", krank: "Krank", ausgleich: "Ausgleich", schule: "Schule", schulung: "Schulung", frei: "Frei (Teilzeit)" };
export const ABW_SHORT = { urlaub: "U", krank: "K", ausgleich: "A", schule: "S", schulung: "S", frei: "T" }; // Schulung: „S“ in eigener Farbe

/* ---------- Zustand ---------- */
let checked = null;
export function kon() {
  const st = S.state;
  if (!st.kon || typeof st.kon !== "object" || Array.isArray(st.kon)) st.kon = {};
  const m = st.kon;
  if (!m.data || typeof m.data !== "object") m.data = {};
  for (const k of KINDS) if (!m.data[k] || typeof m.data[k] !== "object" || Array.isArray(m.data[k])) m.data[k] = {};
  if (!m.tomb || typeof m.tomb !== "object") m.tomb = {};
  if (typeof m.rev !== "number") m.rev = 0;
  if (checked !== m) { checked = m; if (resolveConflicts(m)) { m.dirty = true; m.rev++; } }
  return m;
}

// Bearbeiten: Recht „BauKon bearbeiten“ (eigenes OneDrive: Besitzer nach seinen Häkchen)
// gespeicherte Rechte von vor 3.42 (ohne konEdit): kon = bearbeiten
export function canEdit() {
  const r = S.state.rights;
  if (od.getAblage && od.getAblage()) return !!(r && (r.konEdit !== undefined ? r.konEdit : r.kon));
  return !r || !r.owner || r.konEdit !== false;
}

/* ---------- Archiv: vorbei seit mehr als 12 Monaten -> je Jahr eigene Datei (siehe plan-archive.js) ---------- */
const ARCH_ENDS = { zuteilungen: (r) => r.bis, abwesenheiten: (r) => r.bis };
const ARCH = makeArchive({
  key: "baukon", format: "stahlwork-baukon-archiv", ends: ARCH_ENDS,
  clean: (kind, r) => cleanRecord(kind, r), toFile: (d) => toFile(d), state: () => kon(), canEdit: () => canEdit(), folder: () => dataDir(),
  // Farbton der Balken wechselt je Person von Zuteilung zu Zuteilung: Anzahl der archivierten mitzählen, damit nichts umspringt
  afterMove: (m, moved) => {
    const n = {};
    for (const { kind, rec } of moved) if (kind === "zuteilungen" && rec.kId) n[rec.kId] = (n[rec.kId] || 0) + 1;
    for (const [kId, c] of Object.entries(n)) {
      const k = m.data.konstrukteure[kId];
      if (k && c % 2) m.data.konstrukteure[kId] = { ...k, toneBase: (k.toneBase === 1 ? 0 : 1), updatedAt: Math.max(Date.now(), (k.updatedAt || 0) + 1) };
    }
  },
});
export const archive = ARCH;
async function dataDir() {
  const dir = await od.appDir("kon", CONFIG.konFolder || "BauKon");
  return od.ensureFolder(dir.id, CONFIG.dataFolder);
}

export function list(kind) {
  const main = kon().data[kind];
  const out = Object.values(main);
  if (ARCH_ENDS[kind]) for (const r of ARCH.records(kind)) if (!main[r.id]) out.push(r);
  return out;
}
export function get(kind, id) {
  if (!id) return null;
  const r = kon().data[kind][id];
  if (r || !ARCH_ENDS[kind]) return r || null;
  const hit = ARCH.find(kind, id);
  return hit ? hit.rec : null;
}
// Farbton je Balken (0/1): wechselt in der Zeile einer Person von Zuteilung zu Zuteilung (nach Beginn sortiert)
export function toneMap(kId) {
  const m = kon();
  const k = m.data.konstrukteure[kId];
  const base = k && k.toneBase === 1 ? 1 : 0;
  const sort = (a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id);
  const main = Object.values(m.data.zuteilungen).filter((z) => z.kId === kId).sort(sort);
  const arch = ARCH.records("zuteilungen").filter((z) => z.kId === kId && !m.data.zuteilungen[z.id]).sort(sort);
  const out = new Map();
  main.forEach((z, i) => out.set(z.id, (i + base) % 2));
  arch.forEach((z, j) => out.set(z.id, (((base - (arch.length - j)) % 2) + 2) % 2));
  return out;
}
let lastStamp = 0; // streng steigend: die zuletzt gespeicherte Eingabe ist immer die neueste
export function put(kind, rec) {
  const m = kon();
  if (!rec.id) rec.id = newId();
  rec.updatedAt = lastStamp = Math.max(Date.now(), lastStamp + 1);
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
  const m = kon();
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
// nach einer Änderung Widersprüche sofort auflösen (neueste Eingabe gilt)
export function settle() {
  const m = kon();
  if (resolveConflicts(m)) { m.dirty = true; m.rev++; saveSoon(); }
}

/* ---------- Werktage ---------- */
export function isWeekday(d) { return !["Sa", "So"].includes(wdName(d)); }
export function weekdayNum(d) { return (parseDay(d).getDay() + 6) % 7 + 1; } // 1 = Mo … 7 = So
export function nextWeekday(d) { while (!isWeekday(d)) d = addDays(d, 1); return d; }
export function prevWeekday(d) { while (!isWeekday(d)) d = addDays(d, -1); return d; }
// Werktage (Mo–Fr) von … bis
export function weekdays(von, bis) {
  const out = [];
  for (let d = von; d <= bis; d = addDays(d, 1)) if (isWeekday(d)) out.push(d);
  return out;
}
// um n Werktage verschieben (n darf negativ sein)
export function shiftWeekdays(d, n) {
  let x = d;
  const step = n < 0 ? -1 : 1;
  for (let i = 0; i < Math.abs(n); i++) { x = addDays(x, step); while (!isWeekday(x)) x = addDays(x, step); }
  return x;
}

/* ---------- Rhythmus (Schultage, Teilzeit) ---------- */
export function rhythmHit(r, d) {
  if (!r || !Array.isArray(r.a)) return false;
  const wd = weekdayNum(d);
  if (!r.w2) return r.a.includes(wd);
  const ref = mondayOf(r.ref && DAY_RE.test(r.ref) ? r.ref : d);
  const weeks = Math.round((parseDay(mondayOf(d)) - parseDay(ref)) / (7 * 86400000));
  return (((weeks % 2) + 2) % 2 === 0 ? r.a : r.b || []).includes(wd);
}
// gültiger Rhythmus an einem Tag: frühere Fassungen stehen in k.schuleHist / k.freiHist ({ …Rhythmus, bis })
export function rhythmAt(k, key, d) {
  const hs = k && k[key + "Hist"];
  if (Array.isArray(hs)) for (const e of hs) if (e && d <= e.bis) return e;
  return k ? k[key] : null;
}
// Rhythmus ändern ab einem Datum: bis zum Vortag gilt weiter der bisherige
export function withRhythm(k, key, r, ab) {
  const old = k[key];
  const same = JSON.stringify(rhythm(old)) === JSON.stringify(rhythm(r));
  if (same) return {};
  const hist = (Array.isArray(k[key + "Hist"]) ? k[key + "Hist"] : []).filter((e) => e && DAY_RE.test(e.bis || ""));
  if (!ab || !DAY_RE.test(ab)) return { [key]: r, [key + "Hist"]: hist };
  const prevDay = addDays(ab, -1);
  const was = rhythmAt(k, key, prevDay);
  const keep = hist.filter((e) => e.bis < prevDay);
  const hasOld = was && ((was.a || []).length || (was.b || []).length);
  return { [key]: r, [key + "Hist"]: hasOld ? [...keep, { ...rhythm(was), bis: prevDay }] : keep };
}
// Text des heute gültigen Rhythmus, dazu eine schon eingetragene spätere Änderung
export function rhythmNow(k, key, t) {
  const cur = rhythmAt(k, key, t);
  const txt = rhythmText(cur);
  const e = (Array.isArray(k[key + "Hist"]) ? k[key + "Hist"] : []).find((x) => x && t <= x.bis);
  if (!e) return txt;
  const nx = addDays(e.bis, 1);
  return [txt, `ab ${shortDate(nx)}: ${rhythmText(rhythmAt(k, key, nx)) || "keine"}`].filter(Boolean).join(" · ");
}
export function rhythmText(r) {
  if (!r || !(r.a || []).length && !(r.b || []).length) return "";
  const n = (xs) => (xs || []).slice().sort().map((x) => ["", "Mo", "Di", "Mi", "Do", "Fr"][x]).join(", ") || "–";
  return r.w2 ? `14-tägig: Woche A ${n(r.a)} · Woche B ${n(r.b)}` : `jede Woche ${n(r.a)}`;
}

export function absRec(kId, d) {
  let arb = null;
  for (const a of list("abwesenheiten")) if (a.kId === kId && a.von <= d && a.bis >= d) { if (a.typ !== "arbeit") return a; arb = a; }
  return arb;
}
// Regelmäßige Tage (Schule bei Azubis, frei bei Teilzeit), die in von…bis liegen, aber nicht mehr in keepVon…keepBis:
// als „Arbeitstag (Ausnahme)“ eintragen – so verschwindet ein verschobener/gelöschter regelmäßiger Tag dort wirklich
export function patternHit(k, typ, d) {
  if (!k) return false;
  if (typ === "schule") return !!k.azubi && rhythmHit(rhythmAt(k, "schule", d), d);
  if (typ === "frei") return !!k.teilzeit && rhythmHit(rhythmAt(k, "frei", d), d);
  return false;
}
export function keepSchoolFree(k, von, bis, keepVon = null, keepBis = null) { return keepPatternFree(k, "schule", von, bis, keepVon, keepBis); }
export function keepPatternFree(k, typ, von, bis, keepVon = null, keepBis = null) {
  if (!k || !["schule", "frei"].includes(typ) || !von || !bis) return 0;
  let run = null, n = 0;
  const flush = () => { if (run) { put("abwesenheiten", { kId: k.id, typ: "arbeit", von: run[0], bis: run[1], notiz: "" }); n++; run = null; } };
  for (let d = von; d <= bis; d = addDays(d, 1)) {
    const keep = keepVon && d >= keepVon && d <= keepBis;
    if (!keep && isWeekday(d) && !holiday(d) && patternHit(k, typ, d) && !absRec(k.id, d)) {
      if (run && addDays(run[1], 1) === d) run[1] = d; else { flush(); run = [d, d]; }
    } else flush();
  }
  flush();
  return n;
}
// Was ist an diesem Tag mit der Person? null = normaler Arbeitstag
//   { typ: "feiertag" | urlaub | krank | ausgleich | schule | "frei", rec?, pattern?, name? }
export function dayInfo(k, d) {
  const hol = holiday(d);
  if (hol) return { typ: "feiertag", name: hol };
  const a = absRec(k.id, d);
  if (a && a.typ !== "arbeit") return { typ: a.typ, rec: a };
  if (a) return null; // Ausnahme: Arbeitstag
  if (patternHit(k, "schule", d)) return { typ: "schule", pattern: true };
  if (patternHit(k, "frei", d)) return { typ: "frei", pattern: true };
  return null;
}
// Arbeitstag der Person? (Mo–Fr, kein Feiertag, keine Abwesenheit, nicht Schule/Teilzeit-frei)
export function isWorkday(k, d) { return isWeekday(d) && !(k && dayInfo(k, d)); }
export function nextWork(k, d) { let x = d; for (let i = 0; i < 800 && !isWorkday(k, x); i++) x = addDays(x, 1); return x; }
export function prevWork(k, d) { let x = d; for (let i = 0; i < 800 && !isWorkday(k, x); i++) x = addDays(x, -1); return x; }
export function workDays(k, von, bis) { const out = []; for (let d = von; d <= bis; d = addDays(d, 1)) if (isWorkday(k, d)) out.push(d); return out; }
// n Arbeitstage ab start (freie Tage werden übersprungen wie das Wochenende)
export function layoutDays(k, start, n) {
  const out = [];
  let d = nextWork(k, start);
  for (let i = 0; i < 2000 && out.length < Math.max(1, n); i++) { out.push(d); d = nextWork(k, addDays(d, 1)); }
  return out;
}
// Kürzel der Reihe nach (je Arbeitstag) auf neue Tage übertragen
export function remapCodes(kOld, z, newDays) {
  const old = workDays(kOld, z.von, z.bis), codes = {};
  old.forEach((d, i) => { const c = (z.codes || {})[d]; if (c && newDays[i]) codes[newDays[i]] = c; });
  return codes;
}
export function arbeitRec(kId, d) { const a = absRec(kId, d); return a && a.typ === "arbeit" ? a : null; }

/* ---------- Auswertungen ---------- */
export function sortedKonstrukteure(all = false) {
  return list("konstrukteure").filter((x) => all || x.aktiv !== false).sort((a, b) => a.name.localeCompare(b.name, "de", { sensitivity: "base" }));
}
export function bvLabel(x) { return [x.bvNumber, x.baustelle].filter(Boolean).join(" ") || "Bauvorhaben"; }
// andere Zuteilungen derselben Person, die sich mit z überschneiden
export function overlaps(z) {
  return list("zuteilungen").filter((o) => o.id !== z.id && o.kId === z.kId && o.von <= z.bis && o.bis >= z.von);
}
export function overlapText(list) {
  return list.slice(0, 6).map((o) => `${bvLabel(o)} (${shortDate(o.von)}–${shortDate(o.bis)})`).join("\n");
}
export function personUsage(id) {
  return { zut: list("zuteilungen").filter((z) => z.kId === id).length, abw: list("abwesenheiten").filter((a) => a.kId === id).length };
}
/* ---------- Abwesenheit geändert: BV behalten ihre Dauer in Arbeitstagen ----------
   Vor der Änderung: Arbeitstage je BV merken (snapshot). Danach (reflow): jedes BV der Person neu legen –
   gleich viele Arbeitstage ab seinem Beginn (bzw. nach dem vorherigen BV); kommt ein freier Tag dazu,
   wird es länger und die folgenden rücken nach; fällt einer weg, wird es kürzer (folgende bleiben stehen). */
export function snapshot(kId) {
  const k = get("konstrukteure", kId);
  const m = new Map();
  if (!k) return m;
  for (const z of list("zuteilungen").filter((z) => z.kId === kId)) m.set(z.id, workDays(k, z.von, z.bis));
  return m;
}
export function reflow(kId, snap) {
  const k = get("konstrukteure", kId);
  if (!k || !snap) return 0;
  const zs = list("zuteilungen").filter((z) => z.kId === kId).sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id));
  let prevEnd = null, n = 0;
  for (const z of zs) {
    const old = snap.get(z.id);
    if (!old) { prevEnd = prevEnd && prevEnd > z.bis ? prevEnd : z.bis; continue; }
    let start = nextWork(k, z.von);
    if (prevEnd && start <= prevEnd) start = nextWork(k, addDays(prevEnd, 1));
    const nd = layoutDays(k, start, Math.max(1, old.length));
    const codes = {};
    old.forEach((d, i) => { const c = (z.codes || {})[d]; if (c && nd[i]) codes[nd[i]] = c; });
    const von = nd[0], bis = nd[nd.length - 1];
    if (von !== z.von || bis !== z.bis || JSON.stringify(codes) !== JSON.stringify(z.codes || {})) { put("zuteilungen", { ...z, von, bis, codes }); n++; }
    prevEnd = bis;
  }
  return n;
}

/* ---------- BV verschieben (gleiche Person) ----------
   - das gezogene BV bildet mit den direkt NACHFOLGENDEN BV eine Kette und wird mit ihnen gemeinsam verschoben;
     direkt davor angrenzende BV gehören nicht dazu und bleiben stehen (beim Verschieben nach rechts entsteht dort eine Lücke)
   - später: trifft die Kette auf weitere BV, werden diese mitgeschoben (Lücken dazwischen werden aufgebraucht)
   - früher: davor liegende BV werden in ihre Lücken zurückgeschoben; vergangene Planung bleibt unverändert
     (kein BV beginnt vor heute; ein BV, das schon begonnen hat, wird nie verschoben)
   Rückgabe: { recs: [geänderte Zuteilungen] } oder { err: "Hinweis" } */
export function planMove(zid, delta) {
  const z = get("zuteilungen", zid);
  const k = z && get("konstrukteure", z.kId);
  if (!z || !k || !delta) return { recs: [] };
  const t = today();
  if (z.von < t) return { err: "Dieses BV hat schon begonnen – Verschieben würde die vergangene Planung ändern. Ende ziehen geht weiterhin." };
  const zs = list("zuteilungen").filter((x) => x.kId === k.id).sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id));
  const n = (x) => Math.max(1, workDays(k, x.von, x.bis).length);
  const adj = (a, b) => nextWork(k, addDays(a.bis, 1)) >= b.von;
  const i = zs.findIndex((x) => x.id === z.id);
  const i0 = i;
  let i1 = i;
  while (i1 < zs.length - 1 && adj(zs[i1], zs[i1 + 1])) i1++;
  const chain = zs.slice(i0, i1 + 1);
  const out = new Map();
  const lay = (x, nd) => out.set(x.id, { ...x, von: nd[0], bis: nd[nd.length - 1], codes: remapCodes(k, x, nd) });
  const forward = (start, xs) => { let s = start, last = null; for (const x of xs) { const nd = layoutDays(k, s, n(x)); lay(x, nd); last = nd[nd.length - 1]; s = addDays(last, 1); } return last; };
  if (delta > 0) {
    let last = forward(nextWork(k, shiftWeekdays(chain[0].von, delta)), chain);
    for (const o of zs.slice(i1 + 1)) { if (o.von > last) break; last = forward(addDays(last, 1), [o]); }
  } else {
    const floor = nextWork(k, t);
    let ok = false;
    for (let S = nextWork(k, shiftWeekdays(chain[0].von, delta)); S < chain[0].von; S = nextWork(k, addDays(S, 1))) {
      if (S < floor) continue;
      out.clear();
      forward(S, chain);
      let E = S;
      ok = true;
      for (const p of zs.slice(0, i0).reverse()) {
        if (p.bis < E) break;
        if (p.von < t) { ok = false; break; }
        const nd = [];
        for (let d = addDays(E, -1), c = 0; nd.length < n(p) && c < 2000; d = addDays(d, -1), c++) if (isWorkday(k, d)) nd.unshift(d);
        if (!nd.length || nd[0] < t) { ok = false; break; }
        lay(p, nd);
        E = nd[0];
      }
      if (ok) break;
    }
    if (!ok) return { err: "Früher geht nicht: davor ist alles belegt – die vergangene Planung bleibt unverändert." };
  }
  const recs = [...out.values()].filter((x) => { const o = get("zuteilungen", x.id); return o.von !== x.von || o.bis !== x.bis || JSON.stringify(o.codes || {}) !== JSON.stringify(x.codes || {}); });
  return { recs };
}

export function removePerson(id) {
  for (const z of list("zuteilungen").filter((z) => z.kId === id)) remove("zuteilungen", z.id);
  for (const a of list("abwesenheiten").filter((a) => a.kId === id)) remove("abwesenheiten", a.id);
  remove("konstrukteure", id);
}

/* ---------- Widersprüche nach dem Abgleich (Ergebnis auf allen Geräten gleich) ---------- */
// Zeiträume derselben Person, die sich überschneiden: der zuletzt geänderte gilt,
// der ältere wird an diesen Tagen gekürzt (ggf. geteilt oder gelöscht)
function trimOverlaps(m, kind) {
  const D = m.data[kind];
  const byP = new Map();
  for (const a of Object.values(D)) {
    if (!a.kId || !a.von || !a.bis) continue;
    if (!byP.has(a.kId)) byP.set(a.kId, []);
    byP.get(a.kId).push(a);
  }
  let changed = false;
  const now = Date.now();
  for (const items of byP.values()) {
    if (items.length < 2) continue;
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.id.localeCompare(b.id));
    const kept = [];
    for (const a of items) {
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
      // Zuteilungen: nur Werktage zählen (ein Rest nur aus Sa/So entfällt)
      if (kind === "zuteilungen") parts = parts.map(([v, b]) => [nextWeekday(v), prevWeekday(b)]).filter(([v, b]) => v <= b);
      if (parts.length === 1 && parts[0][0] === a.von && parts[0][1] === a.bis) { kept.push(a); continue; }
      changed = true;
      if (!parts.length) { delete D[a.id]; m.tomb[a.id] = now; continue; }
      parts.forEach(([v, b], i) => {
        const id = i === 0 ? a.id : `${a.id}-${i}`.slice(0, 64);
        const rec = { ...a, id, von: v, bis: b, updatedAt: a.updatedAt || 0 };
        if (kind === "zuteilungen") {
          const codes = {};
          for (const [d, c] of Object.entries(a.codes || {})) if (d >= v && d <= b) codes[d] = c;
          rec.codes = codes;
        }
        D[id] = rec;
        kept.push(rec);
      });
    }
  }
  return changed;
}
// dieselbe Person zweimal angelegt (gleicher Name) -> zu einer zusammenführen
function mergeDupPeople(m) {
  const D = m.data;
  const byName = new Map();
  for (const p of Object.values(D.konstrukteure)) {
    const k = String(p.name || "").trim().toLowerCase();
    if (!k) continue;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(p);
  }
  let changed = false;
  const now = Date.now();
  for (const items of byName.values()) {
    if (items.length < 2) continue;
    items.sort((a, b) => a.id.localeCompare(b.id));
    const keep = items[0];
    for (const dup of items.slice(1)) {
      for (const kind of ["zuteilungen", "abwesenheiten"]) {
        for (const r of Object.values(D[kind])) if (r.kId === dup.id) D[kind][r.id] = { ...r, kId: keep.id, updatedAt: now };
      }
      delete D.konstrukteure[dup.id];
      m.tomb[dup.id] = now;
      changed = true;
    }
  }
  return changed;
}
// Codes nur innerhalb des Zeitraums und nur an Werktagen
function cleanCodes(m) {
  let changed = false;
  for (const z of Object.values(m.data.zuteilungen)) {
    const codes = z.codes || {};
    const bad = Object.keys(codes).filter((d) => d < z.von || d > z.bis || !isWeekday(d));
    if (!bad.length) continue;
    const c2 = { ...codes }; bad.forEach((d) => delete c2[d]);
    m.data.zuteilungen[z.id] = { ...z, codes: c2 };
    changed = true;
  }
  return changed;
}
function resolveConflicts(m) {
  const a = mergeDupPeople(m);
  const kv = krankVorUrlaub(m.data.abwesenheiten, "kId", m.tomb); // Krank überschreibt Urlaub
  const b = trimOverlaps(m, "abwesenheiten") || kv;
  const c = trimOverlaps(m, "zuteilungen");
  const d = cleanCodes(m);
  return a || b || c || d;
}

/* ---------- Betriebsurlaub: für mehrere Personen auf einmal (danach je Person normaler Urlaub) ---------- */
export function betriebsurlaub(ids, von, bis, notiz = "Betriebsurlaub") {
  for (const kId of ids) put("abwesenheiten", { kId, typ: "urlaub", von, bis, notiz });
  settle();
}

/* ---------- Abgleich mit OneDrive ---------- */
function rhythm(v) {
  const days = (xs) => (Array.isArray(xs) ? [...new Set(xs.map(Number).filter((x) => x >= 1 && x <= 5))].sort() : []);
  const r = v && typeof v === "object" ? v : {};
  return { w2: r.w2 === true, a: days(r.a), b: days(r.b), ref: typeof r.ref === "string" && DAY_RE.test(r.ref) ? r.ref : "" };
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
function cleanRecord(kind, r) { const c = keepExtra(cleanRecord0(kind, r), r); if (c && kind === "abwesenheiten") delete c.tzFrei; return c; }
// frühere Fassungen eines Rhythmus (nach „bis“ sortiert)
function hist(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((e) => e && typeof e === "object" && DAY_RE.test(e.bis || "")).map((e) => ({ ...rhythm(e), bis: e.bis })).sort((a, b) => a.bis.localeCompare(b.bis)).slice(-60);
}
// für die Datei: „frei“ als { typ: "arbeit", tzFrei: true } (ältere Versionen behalten es so unverändert)
function toFile(data) {
  const ab = {};
  for (const [id, a] of Object.entries(data.abwesenheiten || {})) ab[id] = a.typ === "frei" ? { ...a, typ: "arbeit", tzFrei: true } : a;
  return { ...data, abwesenheiten: ab };
}
function cleanRecord0(kind, r) {
  if (!r || typeof r !== "object" || !ID_RE.test(String(r.id || ""))) return null;
  const s = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
  const day = (v) => (typeof v === "string" && DAY_RE.test(v) ? v : "");
  const kid = (v) => (ID_RE.test(String(v || "")) ? v : null);
  const base = { id: r.id, updatedAt: Number(r.updatedAt) || 0 };
  switch (kind) {
    case "konstrukteure": return { ...base, name: s(r.name, 80), aktiv: r.aktiv !== false, azubi: r.azubi === true, schule: rhythm(r.schule), teilzeit: r.teilzeit === true, frei: rhythm(r.frei), schuleHist: hist(r.schuleHist), freiHist: hist(r.freiHist), ...(r.toneBase === 1 ? { toneBase: 1 } : {}) };
    case "zuteilungen": {
      const codes = {};
      if (r.codes && typeof r.codes === "object" && !Array.isArray(r.codes)) {
        for (const [d, c] of Object.entries(r.codes)) if (DAY_RE.test(d) && (STAHL.includes(c) || ROH.includes(c))) codes[d] = c;
      }
      return { ...base, kId: kid(r.kId), bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "", baustelle: s(r.baustelle), von: day(r.von), bis: day(r.bis), text: s(r.text, 120), codes };
    }
    case "ausgeblendet": return { ...base, bvNumber: /^\d{5}$/.test(r.bvNumber || "") ? r.bvNumber : "", by: s(r.by, 120) };
    case "abwesenheiten": return { ...base, kId: kid(r.kId), typ: r.typ === "arbeit" && r.tzFrei === true ? "frei" : ["krank", "ausgleich", "schule", "schulung", "arbeit", "frei"].includes(r.typ) ? r.typ : "urlaub", von: day(r.von), bis: day(r.bis), notiz: s(r.notiz, 500) };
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
        if (a && m.edited && m.edited[id] && (!b || (a.updatedAt || 0) > (b.updatedAt || 0)) && ARCH_ENDS[kind] && ARCH.isOld(kind, a)) ARCH.write(ARCH.yearOf(kind, a), kind, a);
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
export async function syncKon({ full = false, names = null } = {}) {
  const m = kon();
  if (!full && !m.dirty && !(m.archDirty || []).length && !namesDiffer(m, names)) return false;
  const dd = await dataDir();
  const before = JSON.stringify(m.data);
  if (full) ARCH.noteFiles(await od.primeChildren(dd.id)); // eine Anfrage: Hauptdatei + welche Archiv-Jahre es gibt
  await syncMain(m, dd, names);
  await ARCH.sync(dd, { full });
  // einmal am Tag: seit mehr als 12 Monaten Vorbeies ins Archiv (erst sicher dort, dann aus der Hauptdatei)
  if (full && (await ARCH.archivePass(dd, pickOld))) await syncMain(m, dd);
  saveSoon();
  return JSON.stringify(m.data) !== before;
}
// Archiv-Kandidaten: Abwesenheiten; Zuteilungen je Person nur von vorne (nach Beginn sortiert),
// damit der Farbwechsel der Balken (toneMap) stimmig bleibt
function pickOld(m) {
  const cut = ARCH.cutoff();
  const out = Object.values(m.data.abwesenheiten).map((rec) => ({ kind: "abwesenheiten", rec }));
  const byK = new Map();
  for (const z of Object.values(m.data.zuteilungen)) { if (!byK.has(z.kId)) byK.set(z.kId, []); byK.get(z.kId).push(z); }
  for (const zs of byK.values()) {
    zs.sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id));
    let n = 0;
    while (n < zs.length && zs[n].bis && zs[n].bis < cut) n++;
    for (const rec of zs.slice(0, n)) out.push({ kind: "zuteilungen", rec });
  }
  return out;
}
// BV-Bezeichnung aus BauDoc (names: BV-Nr. -> Bezeichnung) übernehmen – NUR auf den gerade mit OneDrive
// abgeglichenen Stand, nie auf einen veralteten lokalen (sonst überschriebe der neue Zeitstempel fremde Änderungen)
const NAME_KINDS = ["zuteilungen"];
function namesDiffer(m, names) {
  if (!names || !names.size || !canEdit()) return false;
  return NAME_KINDS.some((kind) => Object.values(m.data[kind]).some((r) => { const t = r.bvNumber && names.get(r.bvNumber); return t && r.baustelle !== t; }));
}
function applyNames(m, names) {
  if (!namesDiffer(m, names)) return false;
  for (const kind of NAME_KINDS) for (const r of Object.values(m.data[kind])) {
    const t = r.bvNumber && names.get(r.bvNumber);
    if (t && r.baustelle !== t) m.data[kind][r.id] = { ...r, baustelle: t, updatedAt: (lastStamp = Math.max(Date.now(), lastStamp + 1)) };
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
      const res = await od.putJson(dd.id, FILE, { format: "stahlwork-baukon", version: 1, data: toFile(m.data), tomb: m.tomb }, remote ? remote.eTag : null);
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

export { today, longDate, shortDate };
export { cleanRecord as _cleanRecord, toFile as _toFile }; // für Tests
