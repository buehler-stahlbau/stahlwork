/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Was hängt in den Modulen an einem BV? (seit 3.45)
   Archivieren: künftige Termine (Beginn nach heute) in BauTer, BauMon, BauKon entfernen – Vergangenes und
                Laufendes bleibt (Historie, Auswertung).
   Löschen:     alles zu diesem BV in BauTer (auch Auswertung), BauMon, BauKon mitlöschen – auch ältere Jahre.
   Nur Module mit Recht: lesen = aufgelistet, bearbeiten = wird geändert.
========================================================= */
import * as Ter from "./bauter.js";
import * as Ausw from "./bauter-ausw.js";
import * as Mon from "./baumon.js";
import * as Kon from "./baukon.js";
import { today } from "./plan-core.js";

const d = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.` : "");
const span = (r) => (r.von === r.bis || !r.bis ? d(r.von) : `${d(r.von)}–${d(r.bis)}`);
const safe = (fn) => { try { return fn(); } catch (e) { console.warn("BV-Module", e); return []; } };

// rr = Rechte (ter, mon, kon); je Modul: { mod, edit, items: [{ kind, rec, text }] }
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

/* ---------- Löschen ---------- */
// nur mit „bearbeiten“ in BauTer, BauMon und BauKon (sonst ist der Knopf „Löschen“ im Archiv nicht da)
export const canDelete = (rr) => !!(rr && rr.ter && rr.mon && rr.kon && Ter.canEdit() && Mon.canEdit() && Kon.canEdit());
// lädt vorher alle Archiv-Jahre (sonst blieben ältere Einträge stehen); null = nicht möglich (Grund in .error)
export async function allOf(num, rr) {
  const miss = [["BauTer", rr.ter && Ter.canEdit()], ["BauMon", rr.mon && Mon.canEdit()], ["BauKon", rr.kon && Kon.canEdit()]].filter((x) => !x[1]).map((x) => x[0]);
  if (miss.length) return { error: `Löschen geht nur mit dem Recht „bearbeiten“ in BauTer, BauMon und BauKon (es fehlt: ${miss.join(", ")}) – damit nichts zu diesem BV übrig bleibt.` };
  if (!navigator.onLine) return { error: "Löschen geht nur mit Internet (auch ältere Jahre in BauTer, BauMon und BauKon werden geprüft)." };
  try { await Promise.all([Ter.archive.loadAll(), Mon.archive.loadAll(), Kon.archive.loadAll()]); } catch (e) { console.warn(e); return { error: "Ältere Jahre konnten nicht geladen werden – bitte später noch einmal versuchen." }; }
  const groups = collect(num, rr, () => true);
  return { groups, text: groups.length ? `\n\nDazu wird mitgelöscht (auch Vergangenes):\n${groups.map((g) => `– ${g.mod}: ${g.items.length} ${g.items.length === 1 ? "Eintrag" : "Einträge"}`).join("\n")}` : "" };
}
export function removeAll(groups) {
  for (const g of groups) for (const x of g.items) x.api.remove(x.kind, x.rec.id);
}
