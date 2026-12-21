/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Umzug der Ablage (seit 3.47) – Besitzer der bisherigen Ablage oder Admin, am PC.
   Ziel: eigenes OneDrive eines zweiten, auf diesem Gerät verbundenen Kontos (od.target).
   Ablauf:
   1. Abgleich, dann Sperre in rechte.json der bisherigen Ablage (umzug: { state: "sperre" }) – niemand schreibt mehr
   2. Ordnerbaum vollständig auflisten, dann alles in den neuen Ordner „Stahlwork“ kopieren
      (über dieses Gerät: herunterladen + hochladen). Danach erneut auflisten: inzwischen Geändertes noch einmal kopieren
   3. Alte -> neue Kennungen in allen .json-Dateien ersetzen (sync.remapIds), Dateinamen mit Ordnerkennung
      (BauDoc/_daten/bv-<Ordner>.json) umbenennen
   4. Rechte-Datei übernehmen (bisheriger Besitzer = Admin mit seinen Modulen, Freigaben neu), Zuordnung
      alt -> neu als _BV/umzug.json, Zugriffe setzen
   5. Vergleich Anzahl/Größe der Dateien, dann umzug: { state: "fertig", ziel } – jedes Gerät wechselt beim
      nächsten Abgleich selbst (sync.js switchAblage). Die bisherige Ablage bleibt unverändert als Sicherung.
   Abbruch jederzeit: Sperre aufheben (cancel). Ein unvollständiger Zielordner wird beim nächsten Versuch
   nach Rückfrage in den Papierkorb verschoben.
========================================================= */
import { CONFIG } from "./config.js";
import * as od from "./onedrive.js";
import * as sync from "./sync.js";
import { S } from "./store.js";
import { sleep } from "./util.js";

const RIGHTS = "rechte.json";
const MAP_FILE = "umzug.json";
const SKIP_ROOT = new Set([RIGHTS, "gemeinsame-ablage.json"]); // Rechte-Datei wird eigens übernommen, Merkzettel gehört zum Konto
const ALL_MODS = { doc: true, mon: true, monRead: false, kon: true, konRead: false, ter: true, terEdit: true, tag: true, tagRead: false };
export const opts = { wait: 15000 }; // Wartezeit nach dem Sperren (laufende Abgleiche anderer Geräte)

const me = () => String((od.getAccount() || {}).username || "").toLowerCase();
const lc = (x) => String(x || "").toLowerCase();

// Darf / kann dieses Gerät umziehen? -> null oder Grund
export function blocker() {
  if (od.getAblage() && !(S.state.rights && S.state.rights.admin)) return "Umziehen können nur der Besitzer der bisherigen Ablage und Admins.";
  const t = od.target.account();
  if (!t) return "Erst das Konto der neuen Ablage verbinden.";
  if (lc(t.username) === me()) return "Das Konto der neuen Ablage muss ein anderes sein.";
  return null;
}

async function setUmzug(app, umzug) {
  for (let i = 0; i < 4; i++) {
    const f = await od.getJson(app.id, RIGHTS);
    if (!f || !f.data || f.data.format !== "stahlwork-rechte") throw new Error("Rechte-Datei nicht lesbar");
    const next = { ...f.data, changedAt: Date.now(), changedBy: me() };
    if (umzug) next.umzug = umzug; else delete next.umzug;
    const res = await od.putJson(app.id, RIGHTS, next, f.eTag);
    if (!res.conflict) { S.state.rightsOwnETag = res.eTag; S.state.umzug = umzug ? umzug.state : null; return next; }
  }
  throw new Error("Rechte-Datei wird gerade geändert – bitte erneut versuchen");
}

// Sperre aufheben (Umzug abbrechen) – die bisherige Ablage gilt weiter
export async function cancel() {
  const app = await od.getAppFolder({ fresh: true });
  await setUmzug(app, null);
}

// gesamter Ordnerbaum: [{ id, eTag, size, name, path, folder, parentId }]
async function listAll(rootId) {
  const out = [];
  const walk = async (id, path) => {
    for (const k of await od.listTree(id)) {
      if (!path && SKIP_ROOT.has(lc(k.name))) continue;
      const e = { id: k.id, eTag: k.eTag, size: k.size || 0, name: k.name, path: path + k.name, folder: !!k.folder, parentId: id };
      out.push(e);
      if (e.folder) await walk(k.id, e.path + "/");
    }
  };
  await walk(rootId, "");
  return out;
}
async function pool(list, n, fn) {
  let i = 0;
  const worker = async () => { while (i < list.length) { const x = list[i++]; await fn(x); } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}
// Kennungen in Dateinamen (bv-<Ordnerkennung>.json)
const renameIds = (name, map) => name.replace(/[^-_. ()]+/g, (t) => (Object.prototype.hasOwnProperty.call(map, t) ? map[t] : t));

/* progress(text) für die Anzeige; replace: vorhandenen Zielordner (abgebrochener Versuch) in den Papierkorb */
export async function run(progress = () => {}, { replace = false } = {}) {
  const why = blocker();
  if (why) throw new Error(why);
  const tAcc = od.target.account();
  const warn = [];
  progress("Ablagen werden geprüft …");
  const app = await od.getAppFolder({ fresh: true });
  const srcDrive = app.parentReference && app.parentReference.driveId;
  const tgtDrive = await od.target.driveId();
  if (!srcDrive || srcDrive === tgtDrive) throw new Error("Die neue Ablage ist dieselbe wie die bisherige.");
  const exists = await od.target.byPath(CONFIG.appFolder);
  if (exists && !replace) { const e = new Error("In der neuen Ablage gibt es schon einen Ordner „" + CONFIG.appFolder + "“."); e.exists = true; throw e; }

  // 1) letzter Abgleich (nur solange nicht gesperrt), dann sperren
  const f0 = await od.getJson(app.id, RIGHTS);
  const locked = f0 && f0.data && f0.data.umzug && f0.data.umzug.state === "sperre";
  if (!locked) {
    progress("Letzter Abgleich …");
    await sync.whenIdle(); await sync.run({ full: true }); await sync.whenIdle();
    if (sync.status.kind !== "idle") throw new Error("Abgleich nicht abgeschlossen" + (sync.status.message ? ": " + sync.status.message : "") + " – Umzug nicht gestartet.");
  }
  progress("Bisherige Ablage wird gesperrt …");
  await setUmzug(app, { state: "sperre", at: Date.now(), by: me() });
  if (!locked && opts.wait) { progress("Laufende Abgleiche anderer Geräte werden abgewartet …"); await sleep(opts.wait); }
  if (exists) { progress("Unvollständige Kopie wird in den Papierkorb verschoben …"); await od.target.remove(exists.id); }

  // 2) kopieren
  progress("Inhalt wird aufgelistet …");
  let snap = await listAll(app.id);
  const root = await od.target.createFolder(null, CONFIG.appFolder);
  const map = { [app.id]: root.id, [srcDrive]: tgtDrive };
  const jsonText = new Map(); // alte Kennung -> Text (.json, zum Umschreiben)
  const copied = new Map(); // alte Kennung -> eTag beim Kopieren
  const dst = new Map(); // alte Kennung -> { id, parent, name }
  const copyFolders = async (list) => { for (const e of list.filter((x) => x.folder && !map[x.id])) { const nf = await od.target.createFolder(map[e.parentId], e.name); map[e.id] = nf.id; } };
  const copyFiles = async (list, label) => {
    const files = list.filter((x) => !x.folder);
    const total = files.reduce((s, x) => s + x.size, 0);
    let n = 0, bytes = 0;
    await pool(files, 4, async (e) => {
      const blob = await od.downloadBlob(e.id);
      const up = await od.target.upload(map[e.parentId], e.name, blob);
      map[e.id] = up.id; copied.set(e.id, e.eTag); dst.set(e.id, { id: up.id, name: e.name });
      if (/\.json$/i.test(e.name)) jsonText.set(e.id, await blob.text());
      n++; bytes += e.size;
      progress(`${label}: ${n} von ${files.length} Dateien · ${mb(bytes)} von ${mb(total)}`);
    });
  };
  // Ordner nacheinander (Eltern zuerst – Liste ist in Baumreihenfolge), Dateien parallel
  await copyFolders(snap);
  await copyFiles(snap, "Kopieren");
  // inzwischen Geändertes (Abgleich, der beim Sperren schon lief) noch einmal kopieren
  for (let round = 0; round < 3; round++) {
    const now = await listAll(app.id);
    const changed = now.filter((x) => (x.folder ? !map[x.id] : copied.get(x.id) !== x.eTag));
    snap = now;
    if (!changed.length) break;
    progress(`${changed.length} geänderte Einträge werden nachkopiert …`);
    await copyFolders(changed);
    await copyFiles(changed, "Nachkopieren");
  }

  // 3) Kennungen in den Daten ersetzen, Dateinamen mit Ordnerkennung umbenennen
  const ids = [...jsonText.keys()];
  let k = 0;
  await pool(ids, 4, async (oldId) => {
    k++; progress(`Daten werden angepasst: ${k} von ${ids.length}`);
    let data;
    try { data = JSON.parse(jsonText.get(oldId)); } catch { return; } // kein JSON: unverändert
    const out = JSON.stringify(sync.remapIds(data, map), null, 1);
    if (out !== JSON.stringify(data, null, 1)) await od.target.putText(dst.get(oldId).id, out);
  });
  for (const e of snap.filter((x) => !x.folder)) {
    const nn = renameIds(e.name, map);
    if (nn !== e.name && map[e.id]) { progress("Dateinamen werden angepasst …"); await od.target.rename(map[e.id], nn); }
  }

  // 4) Rechte-Datei, Zuordnung, Zugriffe
  progress("Rechte werden übernommen …");
  const fr = await od.getJson(app.id, RIGHTS);
  const old = fr && fr.data && fr.data.format === "stahlwork-rechte" ? fr.data : { format: "stahlwork-rechte", version: 1, admins: [], users: {} };
  const nr = sync.remapIds({ ...old }, map);
  delete nr.umzug; delete nr.freigaben; delete nr.ownerRights;
  const tMail = lc(tAcc.username);
  // bisheriger Besitzer (eigene Ablage: ich; sonst der Ersteller des Hauptordners) wird Admin mit seinen Modulen
  const oldOwner = od.getAblage() ? od.userMail(app.createdBy) || od.userMail(app.shared && app.shared.owner) : me();
  nr.users = { ...(nr.users || {}) };
  if (oldOwner && oldOwner !== tMail) nr.users[oldOwner] = { ...(old.ownerRights && typeof old.ownerRights === "object" ? old.ownerRights : ALL_MODS), own: true };
  nr.admins = [...new Set([...(nr.admins || []).map(lc), me(), ...(oldOwner ? [oldOwner] : [])])].filter((x) => x && x !== tMail);
  delete nr.users[tMail];
  nr.changedAt = Date.now(); nr.changedBy = tMail;
  const rf = await od.target.upload(root.id, RIGHTS, new Blob([JSON.stringify(nr, null, 1)], { type: "application/json" }));
  const bvOld = snap.find((x) => x.folder && x.parentId === app.id && lc(x.name) === lc(CONFIG.bvFolder || "_BV"));
  const mapDir = bvOld ? map[bvOld.id] : root.id;
  const mf = await od.target.upload(mapDir, MAP_FILE, new Blob([JSON.stringify({ format: "stahlwork-umzug", version: 1, at: Date.now(), map }, null, 1)], { type: "application/json" }));
  const people = [...new Set([...Object.keys(nr.users), ...nr.admins].map(lc))].filter((m) => m && m !== tMail);
  progress("Zugriffe werden gesetzt …");
  const grant = async (id, role) => { for (const m of people) { try { await od.target.invite(id, [m], role); } catch (e) { warn.push("Zugriff " + m + ": " + (e.message || e)); } } }; // je Person einzeln
  // nur Rechte-Datei (lesen) und _BV (Zuordnung) – die Ordner je Recht setzt danach der Abgleich (Zugriffe je Ordner)
  await grant(rf.id, "read"); await grant(mapDir, "write");

  // 5) Vergleich
  progress("Kopie wird geprüft …");
  // umgeschriebene .json-Dateien ändern ihre Größe – verglichen werden die Anzahl und die Größe ohne .json
  const isJ = (n) => /\.json$/i.test(n);
  const cnt = { n: 0, b: 0, bin: 0 }, got = { n: 0, bin: 0 };
  for (const e of snap) if (!e.folder) { cnt.n++; cnt.b += e.size; if (!isJ(e.name)) cnt.bin += e.size; }
  const walkT = async (id, top) => {
    for (const x of await od.target.list(id)) {
      if ((top && SKIP_ROOT.has(lc(x.name))) || x.id === mf.id) continue;
      if (x.folder) await walkT(x.id, false); else { got.n++; if (!isJ(x.name)) got.bin += x.size || 0; }
    }
  };
  await walkT(root.id, true);
  if (got.n !== cnt.n || got.bin !== cnt.bin) throw new Error(`Kopie unvollständig (${got.n} von ${cnt.n} Dateien) – die bisherige Ablage bleibt gesperrt. Erneut versuchen oder Umzug abbrechen.`);

  // fertig: Geräte wechseln beim nächsten Abgleich
  progress("Umzug wird abgeschlossen …");
  await setUmzug(app, { state: "fertig", at: Date.now(), by: me(), ziel: { driveId: tgtDrive, itemId: root.id, rightsId: rf.id, mapId: mf.id, owner: String(tAcc.name || tAcc.username || "").slice(0, 120) } });
  return { files: cnt.n, bytes: cnt.b, warn };
}
const mb = (b) => (b / 1048576).toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + " MB";
