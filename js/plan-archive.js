/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Planungs-Archiv – gemeinsam für BauMon und BauKon

   Abgeschlossene Einträge, die seit mehr als 12 Monaten vorbei sind, liegen nicht mehr in der
   Hauptdatei (baumon.json / baukon.json), sondern je Jahr in einer eigenen Datei:
     _daten/baumon-archiv-2025.json   (Jahr = Jahr des Endes)
   Die Hauptdatei bleibt dadurch klein und der tägliche Abgleich schnell.

   Für die Bedienung ändert sich nichts: ein Jahr wird bei Bedarf geladen (Planung/PDF in der
   Vergangenheit, „In älteren Jahren suchen“) und ist dann ganz normal sichtbar und bearbeitbar –
   Änderungen landen in der Datei dieses Jahres. Archivdateien werden nie gelöscht.

   Sicherheit: Einträge werden ZUERST ins Archiv geschrieben (mit Änderungskennzeichen, bei
   gleichzeitiger Änderung neu zusammengeführt) und erst danach aus der Hauptdatei entfernt
   (Grabstein – ältere App-Versionen entfernen sie dann ebenfalls).
========================================================= */
import * as od from "./onedrive.js";
import * as db from "./db.js";
import { S, saveSoon } from "./store.js";
import { today, addDays } from "./plan-core.js";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const KEEP_DAYS = 365; // so lange bleiben vorbei Einträge in der Hauptdatei

/* opts:
   key       "baumon" | "baukon"
   format    Kennung in der Datei
   ends      { art: (rec) => Ende "JJJJ-MM-TT" oder "" (nicht archivierbar) }
   clean     (art, roh) => sauberer Datensatz oder null
   toFile    (data) => data für die Datei (optional)
   state     () => Zustand der Hauptdaten (mon()/kon())
   canEdit   () => darf schreiben
   folder    async () => _daten-Ordner
   keepDays  so lange bleiben vorbei Einträge in der Hauptdatei (Standard KEEP_DAYS) */
export function makeArchive(opts) {
  const KINDS = Object.keys(opts.ends);
  const fileOf = (y) => `${opts.key}-archiv-${y}.json`;
  const kvKey = (y) => `${opts.key}-archiv-${y}`;
  const FILE_RE = new RegExp(`^${opts.key}-archiv-(\\d{4})\\.json$`, "i");
  const years = new Map(); // Jahr -> { data, tomb, etag, dirty, loaded, fresh }
  const listeners = [];
  let inflight = null;

  const st = () => {
    const m = opts.state();
    if (!Array.isArray(m.archYears)) m.archYears = [];
    if (!Array.isArray(m.archDirty)) m.archDirty = [];
    return m;
  };
  const blank = () => ({ data: Object.fromEntries(KINDS.map((k) => [k, {}])), tomb: {}, etag: null, dirty: false, loaded: false, fresh: false });
  const yearObj = (y) => { if (!years.has(y)) years.set(y, blank()); return years.get(y); };

  function cutoff() { return addDays(today(), -(opts.keepDays || KEEP_DAYS)); }
  function endOf(kind, rec) { const f = opts.ends[kind]; return (f && rec && f(rec)) || ""; }
  function isOld(kind, rec) { const e = endOf(kind, rec); return !!e && e < cutoff(); }
  function yearOf(kind, rec) { return Number(endOf(kind, rec).slice(0, 4)); }

  /* ---------- gemerkte Jahre auf dem Gerät (auch ohne Netz) ---------- */
  const saveTimers = new Map();
  function persist(y) {
    clearTimeout(saveTimers.get(y));
    saveTimers.set(y, setTimeout(async () => {
      saveTimers.delete(y);
      const a = years.get(y);
      if (!a) return;
      try { await db.kvSet(kvKey(y), { data: a.data, tomb: a.tomb, etag: a.etag, dirty: a.dirty, loaded: a.loaded }); } catch (e) { console.warn("Archiv speichern", y, e); }
    }, 300));
  }
  async function flush() {
    for (const [y, t] of [...saveTimers]) {
      clearTimeout(t); saveTimers.delete(y);
      const a = years.get(y);
      if (a) try { await db.kvSet(kvKey(y), { data: a.data, tomb: a.tomb, etag: a.etag, dirty: a.dirty, loaded: a.loaded }); } catch {}
    }
  }
  async function restore(y) {
    if (years.has(y)) return years.get(y);
    let saved = null;
    try { saved = await db.kvGet(kvKey(y)); } catch {}
    const a = blank();
    if (saved && saved.data) {
      for (const k of KINDS) a.data[k] = saved.data[k] || {};
      a.tomb = saved.tomb || {};
      a.etag = saved.etag || null;
      a.dirty = !!saved.dirty;
      a.loaded = !!saved.loaded;
    }
    if (!years.has(y)) years.set(y, a);
    return years.get(y);
  }
  function markDirty(y) {
    const a = yearObj(y);
    a.dirty = true;
    const m = st();
    if (!m.archDirty.includes(y)) m.archDirty.push(y);
    persist(y);
    saveSoon();
  }

  /* ---------- Lesen ---------- */
  function records(kind) {
    const out = [];
    for (const a of years.values()) for (const r of Object.values(a.data[kind] || {})) out.push(r);
    return out;
  }
  function find(kind, id) {
    if (!id) return null;
    for (const [y, a] of years) { const r = a.data[kind] && a.data[kind][id]; if (r) return { y, rec: r }; }
    return null;
  }

  /* ---------- Schreiben ---------- */
  // Datensatz ins Archiv-Jahr y (neuerer Stand gewinnt)
  function write(y, kind, rec) {
    const a = yearObj(y);
    const cur = a.data[kind][rec.id];
    if (cur && (cur.updatedAt || 0) > (rec.updatedAt || 0)) return;
    if ((a.tomb[rec.id] || 0) >= (rec.updatedAt || 0)) return; // dort inzwischen gelöscht
    a.data[kind][rec.id] = rec;
    markDirty(y);
  }
  function drop(y, kind, id, at = Date.now()) {
    const a = years.get(y);
    if (!a) return;
    delete a.data[kind][id];
    a.tomb[id] = Math.max(a.tomb[id] || 0, at);
    markDirty(y);
  }

  /* ---------- Zusammenführen mit der Datei ---------- */
  function merge(a, remote) {
    const tomb = { ...a.tomb };
    for (const [id, at] of Object.entries((remote && remote.tomb) || {})) if (ID_RE.test(id) && Number(at) > (tomb[id] || 0)) tomb[id] = Number(at);
    let localNewer = false;
    for (const kind of KINDS) {
      const r = (remote && remote.data && remote.data[kind]) || {};
      const out = {};
      for (const id of new Set([...Object.keys(a.data[kind]), ...Object.keys(r)])) {
        const x = a.data[kind][id];
        const b = r[id] ? opts.clean(kind, r[id]) : null;
        const pick = x && b ? ((x.updatedAt || 0) > (b.updatedAt || 0) ? x : b) : x || b;
        if (!pick) continue;
        if (tomb[id] && tomb[id] >= (pick.updatedAt || 0)) { if (b) localNewer = true; continue; }
        if (pick !== b) localNewer = true;
        out[id] = pick;
      }
      a.data[kind] = out;
    }
    const rt = (remote && remote.tomb) || {};
    if (Object.keys(tomb).some((id) => !rt[id])) localNewer = true;
    a.tomb = tomb;
    return localNewer;
  }
  const online = () => od.isSignedIn() && navigator.onLine !== false;

  // ein Jahr mit OneDrive abgleichen (laden, zusammenführen, ggf. hochladen); true = Stand in OneDrive ist sicher
  async function syncYear(dd, y) {
    const a = yearObj(y);
    const m = st();
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await od.getJson(dd.id, fileOf(y), { ifChanged: !a.dirty && a.loaded && a.etag ? a.etag : null });
      if (remote && remote.unchanged) { a.fresh = true; return true; }
      if (!remote && !a.dirty) { a.loaded = true; a.fresh = true; persist(y); return true; } // (noch) keine Datei für dieses Jahr
      let upload = a.dirty || !remote;
      if (remote && remote.eTag !== a.etag) upload = merge(a, remote.data) || upload;
      else if (remote && !a.loaded) upload = merge(a, remote.data) || upload;
      a.loaded = true;
      if (upload && !opts.canEdit()) { a.etag = remote ? remote.eTag : null; a.fresh = true; persist(y); return false; }
      if (upload) {
        const body = { format: opts.format, version: 1, year: y, data: opts.toFile ? opts.toFile(a.data) : a.data, tomb: a.tomb };
        const res = await od.putJson(dd.id, fileOf(y), body, remote ? remote.eTag : null);
        if (res.conflict) continue;
        a.etag = res.eTag;
      } else if (remote) a.etag = remote.eTag;
      a.dirty = false;
      a.fresh = true;
      m.archDirty = m.archDirty.filter((x) => x !== y);
      if (!m.archYears.includes(y)) m.archYears.push(y);
      persist(y);
      return true;
    }
    return false;
  }

  // im Abgleich: offene Änderungen hochladen, geladene Jahre auffrischen
  async function sync(dd, { full = false } = {}) {
    const m = st();
    for (const y of [...m.archDirty]) await restore(y);
    let changed = false;
    for (const [y, a] of [...years]) {
      if (!a.dirty && !(full && a.loaded)) continue;
      const before = a.etag;
      if (await syncYear(dd, y)) changed = changed || a.etag !== before;
    }
    if (changed) emit();
    return changed;
  }

  // Jahre aus der Ordnerliste übernehmen (welche Archivdateien gibt es?)
  function noteFiles(list) {
    const m = st();
    const ys = list.map((k) => FILE_RE.exec(String(k.name || ""))).filter(Boolean).map((x) => Number(x[1]));
    const merged = [...new Set([...m.archYears, ...ys])].sort();
    if (merged.join() !== m.archYears.join()) { m.archYears = merged; saveSoon(); }
  }

  /* ---------- Laden bei Bedarf ---------- */
  function emit() { for (const fn of listeners) try { fn(); } catch (e) { console.warn(e); } }
  function onLoad(fn) { listeners.push(fn); }
  function knownYears() { return st().archYears.slice().sort(); }
  function unloaded(ys = knownYears()) { return ys.filter((y) => { const a = years.get(y); return !(a && a.loaded); }); }
  async function ensure(ys) {
    const need = unloaded(ys);
    if (!need.length) return false;
    let any = false;
    for (const y of need) {
      const a = await restore(y);
      if (a.loaded) any = true; // vom Gerät (auch ohne Netz)
    }
    if (online()) {
      try {
        const dd = await opts.folder();
        for (const y of need) { await syncYear(dd, y); any = true; }
      } catch (e) { if (e && e.authRequired) throw e; console.warn("Archiv laden", e); }
    }
    return any;
  }
  // Ansicht reicht vor die 12 Monate zurück: betroffene Jahre im Hintergrund laden, danach neu zeichnen
  function need(from) {
    if (!from || from >= cutoff()) return true;
    const ys = knownYears().filter((y) => y >= Number(from.slice(0, 4)));
    if (!unloaded(ys).length) return true;
    if (!inflight) inflight = ensure(ys).then((any) => { if (any) emit(); }).catch((e) => console.warn("Archiv", e)).finally(() => { inflight = null; });
    return false;
  }
  async function needAsync(from) {
    if (!from || from >= cutoff()) return;
    if (inflight) await inflight;
    const ys = knownYears().filter((y) => y >= Number(from.slice(0, 4)));
    if (unloaded(ys).length && (await ensure(ys))) emit();
  }
  async function loadAll() {
    if (inflight) await inflight;
    const any = await ensure(knownYears());
    if (any) emit();
    return any;
  }
  const hasUnloaded = () => unloaded().length > 0;

  /* ---------- Archivieren (einmal am Tag, nur mit Schreibrecht) ----------
     pick(m) -> [{ kind, rec }]: Einträge der Hauptdaten, die ins Archiv gehen */
  async function archivePass(dd, pick) {
    const m = st();
    if (!opts.canEdit() || m.archDay === today()) return false;
    const cand = pick(m).filter((c) => isOld(c.kind, c.rec));
    const byYear = new Map();
    for (const c of cand) { const y = yearOf(c.kind, c.rec); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(c); }
    let moved = 0, ok = true;
    const movedList = [];
    for (const [y, list] of byYear) {
      await restore(y);
      const a = yearObj(y);
      for (const { kind, rec } of list) {
        const cur = a.data[kind][rec.id];
        if ((a.tomb[rec.id] || 0) >= (rec.updatedAt || 0)) continue; // im Archiv bereits gelöscht
        if (!cur || (cur.updatedAt || 0) < (rec.updatedAt || 0)) a.data[kind][rec.id] = rec;
      }
      a.dirty = true;
      if (!m.archDirty.includes(y)) m.archDirty.push(y);
      persist(y);
      if (!(await syncYear(dd, y))) { ok = false; continue; }
      // erst jetzt (sicher in OneDrive) aus der Hauptdatei nehmen
      const now = Date.now();
      for (const { kind, rec } of list) {
        const cur = m.data[kind][rec.id];
        const inArch = a.data[kind][rec.id];
        if (!cur) continue;
        if (inArch ? (cur.updatedAt || 0) > (inArch.updatedAt || 0) : (a.tomb[rec.id] || 0) < (cur.updatedAt || 0)) continue;
        delete m.data[kind][rec.id];
        m.tomb[rec.id] = Math.max(now, cur.updatedAt || 0);
        movedList.push({ kind, rec: cur });
        moved++;
      }
    }
    if (moved) { if (opts.afterMove) opts.afterMove(m, movedList); m.dirty = true; m.rev++; }
    if (ok) m.archDay = today();
    if (moved) emit();
    saveSoon();
    return moved > 0;
  }

  return { cutoff, isOld, yearOf, records, find, write, drop, sync, syncYear, noteFiles, need, needAsync, loadAll, hasUnloaded, knownYears, onLoad, archivePass, flush, _years: years };
}
