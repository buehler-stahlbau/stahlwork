/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Was hängt in den Modulen an einem BV? (seit 3.45)
   Archivieren: künftige Termine (Beginn nach heute) in BauTer, BauMon, BauKon entfernen – Vergangenes und
                Laufendes bleibt (Historie, Auswertung).
   Löschen:     alles zu diesem BV in BauTer (auch Auswertung), BauMon, BauKon und Bautagesbericht (mit dessen PDFs)
                mitlöschen – auch ältere Jahre.
   Nur Module mit Recht: lesen = aufgelistet, bearbeiten = wird geändert.
   Rechte (seit 3.46): archivieren, wiederherstellen und exportieren = Admin, wer alle Modulrechte hat, oder der
   eingetragene Projektleiter des BV · löschen = Admin mit allen Modulrechten.
========================================================= */
import * as Ter from "./bauter.js";
import * as Ausw from "./bauter-ausw.js";
import * as Mon from "./baumon.js";
import * as Kon from "./baukon.js";
import * as Tag from "./bautag.js";
import * as od from "./onedrive.js";
import { sanitizeName } from "./util.js";
import { today } from "./plan-core.js";

const d = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.` : "");
const span = (r) => (r.von === r.bis || !r.bis ? d(r.von) : `${d(r.von)}–${d(r.bis)}`);
const safe = (fn) => { try { return fn(); } catch (e) { console.warn("BV-Module", e); return []; } };

// Bautagesbericht: gleiche Aufrufe wie die übrigen Module (dort: remove(id, kind))
const TAG_API = { list: (k) => Tag.list(k), remove: (k, id) => Tag.remove(id, k) };
// rr = Rechte (ter, mon, kon, tag); je Modul: { mod, edit, items: [{ kind, rec, text }] }
function collect(num, rr, filter) {
  const out = [];
  const add = (mod, edit, api, kinds) => {
    const items = [];
    for (const [kind, label] of kinds) for (const rec of safe(() => api.list(kind))) if (rec.bvNumber === num && filter(kind, rec)) items.push({ kind, rec, api, text: label(rec) });
    if (!items.length) return;
    const g = out.find((x) => x.mod === mod);
    if (g) g.items.push(...items); else out.push({ mod, edit, items });
  };
  if (rr.ter) add("BauTer", Ter.canEdit(), Ter, [["fertigung", (r) => `Fertigung ${span(r)}`], ["montage", (r) => `Montage ${span(r)}`], ["plaene", () => "Planung"]]);
  if (rr.ter && Ter.canEdit()) add("BauTer", true, Ausw, [["verschiebung", () => "Simulation (Auswertung)"]]);
  if (rr.mon) add("BauMon", Mon.canEdit(), Mon, [["einsaetze", (r) => `Einsatz ${span(r)}`], ["buehnen", (r) => `Bühne ${span(r)}`], ["ignoriert", () => "ausgeblendeter Hinweis"]]);
  if (rr.kon) add("BauKon", Kon.canEdit(), Kon, [["zuteilungen", (r) => `Zuteilung ${span(r)}`], ["ausgeblendet", () => "ausgeblendeter Hinweis"]]);
  if (rr.tag) add("Bautagesbericht", Tag.canAdmin(), TAG_API, [["berichte", (r) => (r.entfallen ? `entfallen ${d(r.day)}` : `Bericht ${d(r.day)}`)]]);
  return out;
}
const lines = (groups) => groups.map((g) => `– ${g.mod}: ${g.items.map((x) => x.text).join(", ")}${g.edit ? "" : " (bleibt – kein Bearbeitungsrecht)"}`).join("\n");

/* ---------- Archivieren ---------- */
// künftig = Beginn nach heute; laufend = begonnen, Ende heute oder später (bleibt)
export function futureOf(num, rr) {
  const t = today();
  const fut = collect(num, rr, (kind, r) => ["fertigung", "montage", "einsaetze", "buehnen", "zuteilungen"].includes(kind) && r.von > t && !(kind === "buehnen" && r.abgemeldetAm));
  const run = collect(num, rr, (kind, r) => ["fertigung", "montage", "einsaetze", "buehnen", "zuteilungen"].includes(kind) && r.von <= t && r.bis >= t && !(kind === "buehnen" && r.abgemeldetAm));
  return { fut, run, text: (fut.length ? `\n\nNoch geplant – wird beim Archivieren entfernt:\n${lines(fut)}` : "") + (run.length ? `\n\nLäuft noch – bleibt bis zum Ende:\n${lines(run)}` : "") };
}
export function removeFuture(num, rr, fut) {
  for (const g of fut) if (g.edit) for (const x of g.items) x.api.remove(x.kind, x.rec.id);
  // BauTer: Plan ohne Termine fällt weg; „wieder in die Planung geholt“ zurücknehmen (sonst bleibt die leere Zeile)
  if (rr.ter && Ter.canEdit()) {
    const p = Ter.planOf(num);
    if (p) {
      const xs = [...Ter.sectionsOf(num), ...Ter.montagenOf(num)];
      if (!xs.length) Ter.remove("plaene", p.id);
      else if (p.wieder) Ter.put("plaene", { ...p, wieder: "" });
    }
  }
}

/* ---------- Rechte ---------- */
// alle Modulrechte: BauDoc, BauTer und BauKon bearbeiten, BauMon (damit auch Bautagesbericht verwalten)
export const allRights = (rr) => !!(rr && rr.doc && rr.terEdit && rr.konEdit && (rr.monEdit !== undefined ? rr.monEdit : rr.mon));
export const meMail = () => String(((od.getAccount && od.getAccount()) || {}).username || "").toLowerCase();
export const isPl = (p) => !!(p && p.plMail && p.plMail === meMail());
export const canArchive = (rr, p) => !!(rr && (rr.admin || allRights(rr) || isPl(p)));
// Löschen: Admin mit allen Modulrechten, die Module müssen auf diesem Gerät auch bearbeitbar sein
export const canDelete = (rr) => !!(rr && rr.admin && allRights(rr) && Ter.canEdit() && Mon.canEdit() && Kon.canEdit() && Tag.canAdmin());
// Löschen anbieten: allen Admins; fehlen Modulrechte, sagt das Fenster welche (sonst bliebe in diesen Modulen etwas übrig)
export const mayOfferDelete = (rr) => !!(rr && rr.admin);
export function missingRights(rr) {
  const m = [];
  if (!(rr && rr.doc)) m.push("BauDoc");
  if (!(rr && rr.terEdit && Ter.canEdit())) m.push("BauTer bearbeiten");
  if (!(rr && rr.konEdit && Kon.canEdit())) m.push("BauKon bearbeiten");
  if (!(rr && (rr.monEdit !== undefined ? rr.monEdit : rr.mon) && Mon.canEdit() && Tag.canAdmin())) m.push("BauMon bearbeiten");
  return m;
}
// Export als ZIP nur am PC (große Datenmengen)
// PC: Windows/Mac/Linux (auch Surface und andere Geräte mit Touchscreen), kein Handy/Tablet-Betriebssystem, Fenster breit genug
export const isPc = () => {
  const ua = navigator.userAgent || "";
  const mobileOs = /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); // iPad meldet sich als Mac
  return !mobileOs && window.innerWidth >= 900;
};
export const FIVE_YEARS = 5 * 365.25 * 24 * 3600e3;
export { estArchived } from "./util.js";
export const isOld = (p, now = Date.now()) => !!(p && Number(p.statusAt) > 0 && now - Number(p.statusAt) > FIVE_YEARS);

/* ---------- Löschen ---------- */
// lädt vorher alle Archiv-Jahre (sonst blieben ältere Einträge stehen); null = nicht möglich (Grund in .error)
export async function allOf(num, rr) {
  if (!(rr && rr.admin)) return { error: "Löschen dürfen nur Admins." };
  if (!canDelete(rr)) { const m = missingRights(rr); return { error: `Zum Löschen fehlt noch: ${m.join(", ") || "Modulrechte"} – sonst bliebe dort etwas zu diesem BV übrig. Unter „Benutzer und Rechte“ bei sich selbst ergänzen.` }; }
  if (!navigator.onLine) return { error: "Löschen geht nur mit Internet (auch ältere Jahre aller Module werden geprüft)." };
  try { await Promise.all([Ter.archive.loadAll(), Mon.archive.loadAll(), Kon.archive.loadAll(), Tag.archive.loadAll()]); } catch (e) { console.warn(e); return { error: "Ältere Jahre konnten nicht geladen werden – bitte später noch einmal versuchen." }; }
  const groups = collect(num, rr, () => true);
  return { groups, text: groups.length ? `\n\nDazu wird mitgelöscht (auch Vergangenes):\n${groups.map((g) => `– ${g.mod}: ${g.items.length} ${g.items.length === 1 ? "Eintrag" : "Einträge"}`).join("\n")}` : "" };
}
export function removeAll(groups) {
  for (const g of groups) for (const x of g.items) x.api.remove(x.kind, x.rec.id);
}
// gespeicherte PDFs des Bautagesberichts zu diesem BV (BauTag/PDF, Name beginnt mit der BV-Nummer)
const tagPdfPrefix = (num) => sanitizeName(num) + " Bautagesbericht";
export async function tagPdfsOf(num) {
  if (!num) return [];
  try {
    const dir = await Tag.pdfDir();
    return (await od.listChildren(dir.id)).filter((f) => f.file && f.name.startsWith(tagPdfPrefix(num)));
  } catch (e) { if (e && (e.status === 403 || e.status === 404)) return []; throw e; }
}
export async function removeTagPdfs(num) {
  for (const f of await tagPdfsOf(num)) await od.deleteItem(f.id);
}
