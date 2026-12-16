/* =========================================================
   BauTer – Terminplanung importieren (einmalige Übernahme, z. B. aus der bisherigen Excel)

   Datei (JSON): { format: "stahlwork-bauter-import", version: 1,
     bu:  [{ von, bis, notiz }],
     bvs: [{ bv, client, place, exc: [2], dv, kz, pl, fert: [{ von, bis, t, h, fk, txt, lock, fremd }],
             mont: [{ von, bis, lief, txt, extra }] }] }
   Ablauf: Datei wählen → Vorschau (neue BV, vorhandene, übersprungene, PL-Zuordnung) → Importieren.
   BV, die in der Terminplanung schon Termine haben, bleiben unverändert. Fehlende BV werden angelegt
   (nicht als Favorit). Ein PL wird nur gesetzt, wenn das BV noch keinen hat.
========================================================= */
import * as K from "./bauter.js";
import { escapeHtml as h, toast } from "./util.js";
import { modal } from "./baumon-ui.js";
import { plCandidates, setPl } from "./pl.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nf = (n) => Math.round(Number(n) || 0).toLocaleString("de-DE");
const dmy = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// Datei prüfen und auf erlaubte Felder beschränken
export function parseImport(text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error("Die Datei ist keine gültige Import-Datei."); }
  if (!j || j.format !== "stahlwork-bauter-import" || j.version !== 1 || !Array.isArray(j.bvs)) throw new Error("Die Datei ist keine Import-Datei der Terminplanung.");
  const str = (v, n) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, n) : "");
  const int = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 ? Math.min(x, 10000000) : 0; };
  const range = (x) => x && DAY.test(x.von) && DAY.test(x.bis) && x.von <= x.bis;
  const bvs = [];
  for (const b of j.bvs.slice(0, 2000)) {
    if (!b || !/^\d{5}$/.test(String(b.bv || ""))) continue;
    const fert = (Array.isArray(b.fert) ? b.fert : []).filter(range).map((f) => {
      const lock = {};
      if (f.lock && typeof f.lock === "object") for (const [mo, v] of Object.entries(f.lock)) if (DAY.test(mo) && v && typeof v === "object") lock[mo] = { t: int(v.t), h: int(v.h) };
      const fk = K.fkRound(f.fk) || K.FK_DEFAULT;
      const t = int(f.t);
      return { von: f.von, bis: f.bis, t, fk, h: f.h != null ? int(f.h) : Math.round(t * fk), txt: str(f.txt, 60), lock, ...(f.fremd === true ? { fremd: true } : {}) };
    });
    const mont = (Array.isArray(b.mont) ? b.mont : []).filter(range).map((m) => ({ von: m.von, bis: m.bis, lief: m.lief === true, txt: m.lief === true ? "" : str(m.txt, 60),
      extra: Array.isArray(m.extra) ? [...new Set(m.extra.filter((d) => DAY.test(String(d))))].sort().slice(0, 200) : [] }));
    bvs.push({ bv: String(b.bv), client: str(b.client, 120), place: str(b.place, 80), exc: Array.isArray(b.exc) ? [...new Set(b.exc.map(Number).filter((x) => x >= 1 && x <= 4))].sort() : [],
      dv: K.DV.includes(String(b.dv)) ? String(b.dv) : "", kz: /^[A-Z]{2}$/.test(String(b.kz || "")) ? b.kz : "", pl: str(b.pl, 80), fert, mont });
  }
  const bu = (Array.isArray(j.bu) ? j.bu : []).filter(range).map((x) => ({ von: x.von, bis: x.bis, notiz: str(x.notiz, 120) }));
  if (!bvs.length) throw new Error("Die Datei enthält keine Bauvorhaben.");
  return { bvs, bu };
}

// PL aus der Datei („Muster“, „M. Muster“) einem Nutzer der App zuordnen – nur bei eindeutigem Treffer
export function matchPl(txt, cands = plCandidates()) {
  const t = String(txt || "").trim();
  // „Nachname, Vorname“ oder „V. Nachname“ oder nur „Nachname“
  const m = t.includes(",") ? [null, t.split(",").slice(1).join(",").trim(), t.split(",")[0].trim()] : t.match(/^(?:([A-Za-zÄÖÜäöü])\.?\s+)?(.+)$/);
  if (!m || !m[2]) return null;
  const first = norm(m[1] || ""), lastTxt = m[2].trim(), last = norm(lastTxt);
  // Vorname passt: leer, Anfangsbuchstabe oder ganzer Name – in beide Richtungen („t“ ↔ „tobias“)
  const firstOk = (fn) => !first || !fn || fn.startsWith(first) || first.startsWith(fn);
  const hits = cands.filter((c) => {
    const [ln, fn = ""] = c.name.split(",").map((x) => norm(x));
    if (ln === last && firstOk(fn)) return true;
    // Anmeldename: „vorname.nachname“, „v.nachname“, „vnachname“, „nachname“
    const local = norm(String(c.mail || "").split("@")[0]);
    if (!local) return false;
    const parts = local.split(/[._-]+/).filter(Boolean);
    const i = parts.indexOf(last);
    if (i >= 0) return firstOk(parts.filter((x, k) => k !== i).join(""));
    return !!first && local === first.charAt(0) + last;
  });
  if (hits.length !== 1) return null;
  const c = hits[0];
  // in der Datei steht der volle Name („Nachname, Vorname“): so eintragen (Name aus der Anmeldung ist oft nur abgeleitet)
  if (t.includes(",")) return { ...c, name: t.replace(/\s*,\s*/, ", ") };
  // Name aus der Anmeldung ohne Umlaute („Mueller“): Schreibweise aus der Datei nehmen („Müller“)
  const [ln, ...rest] = c.name.split(",");
  return ln.trim() !== lastTxt && /[äöüÄÖÜß]/.test(lastTxt) ? { ...c, name: [lastTxt, ...rest.map((x) => x.trim())].join(", ") } : c;
}
// Vergleich ohne Groß/klein und Umlaute: „Müller“ = „Mueller“
const norm = (s) => String(s || "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").trim();

const hasDates = (bv) => K.sectionsOf(bv).length > 0 || K.montagenOf(bv).length > 0;

// deps: { findBV(n) -> p|null, createBV({ bv, client, place }) -> Promise<p>, busy(text|null), done() }
export function openImport(file, deps) {
  const rd = new FileReader();
  rd.onerror = () => toast("Datei konnte nicht gelesen werden.", "error");
  rd.onload = () => {
    let data;
    try { data = parseImport(String(rd.result || "")); } catch (e) { toast(e.message, "error", 6000); return; }
    preview(data, deps);
  };
  rd.readAsText(file);
}

function preview(data, deps) {
  const cands = plCandidates();
  const skip = data.bvs.filter((b) => hasDates(b.bv));
  const todo = data.bvs.filter((b) => !hasDates(b.bv));
  const neu = todo.filter((b) => !deps.findBV(b.bv));
  const nF = todo.reduce((a, b) => a + b.fert.length, 0), nFr = todo.reduce((a, b) => a + b.fert.filter((f) => f.fremd).length, 0);
  const nM = todo.reduce((a, b) => a + b.mont.filter((m) => !m.lief).length, 0), nL = todo.reduce((a, b) => a + b.mont.filter((m) => m.lief).length, 0);
  const tSum = todo.reduce((a, b) => a + b.fert.filter((f) => !f.fremd).reduce((s, f) => s + f.t, 0), 0);
  const bus = data.bu.filter((x) => !K.list("betriebsurlaub").some((b) => b.von <= x.bis && b.bis >= x.von));
  const plTxt = [...new Set(todo.map((b) => b.pl).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const plRows = plTxt.map((t) => { const c = matchPl(t, cands); return `<tr><td>${h(t)}</td><td>${c ? `<b>${h(c.name)}</b>${c.mail ? `<br><span class="muted small">${h(c.mail)}</span>` : ""}` : `<span class="muted">freier Name</span>`}</td></tr>`; }).join("");
  const body = document.createElement("div");
  body.className = "mon-form imp-form";
  body.innerHTML = `
    ${!todo.length ? `<p><b>Nichts zu übernehmen</b> – alle Bauvorhaben der Datei haben schon Termine.</p>` : ""}
    <p><b>${nf(todo.length)} Bauvorhaben</b> übernehmen${neu.length ? ` – davon <b>${nf(neu.length)} neu anzulegen</b>` : ""}.</p>
    <ul class="imp-list">
      <li>Fertigung: ${nf(nF)} Abschnitte${nFr ? ` (davon ${nf(nFr)} Fremdfertigung)` : ""} · ${nf(tSum)} t eigene Werkstatt</li>
      <li>Montage: ${nf(nM)} · Lieferung: ${nf(nL)}</li>
      ${bus.length ? `<li>Betriebsurlaub: ${bus.map((x) => h(dmy(x.von) + "–" + dmy(x.bis))).join(", ")}</li>` : ""}
    </ul>
    ${skip.length ? `<p class="imp-warn">${skip.length === 1 ? "1 BV hat" : nf(skip.length) + " BV haben"} schon Termine und ${skip.length === 1 ? "bleibt" : "bleiben"} unverändert: ${skip.map((b) => h(b.bv)).join(", ")}</p>` : ""}
    ${plRows ? `<label class="field-label">Projektleiter</label><table class="imp-pl"><thead><tr><th>in der Datei</th><th>wird zu</th></tr></thead><tbody>${plRows}</tbody></table>
      <p class="muted small-note">Zugeordnet wird nur ein eindeutiger Nutzer der App (Nachname, ggf. Anfangsbuchstabe). Fehlt jemand: zuerst als Benutzer eintragen, dann importieren. BV mit eingetragenem PL behalten ihn.</p>` : ""}
    ${neu.length ? `<details class="imp-neu"><summary>Neu anzulegende BV (${nf(neu.length)})</summary><div>${neu.map((b) => `<div><b>${h(b.bv)}</b> ${h(b.client)}${b.place ? ", " + h(b.place) : ""}</div>`).join("")}</div></details>
      <p class="muted small-note">Neue BV werden mit Bauort angelegt; die Kartenposition wird gesucht (bei mehreren Orten gleichen Namens bleibt sie leer).</p>` : ""}`;
  modal("Terminplanung importieren", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "Importieren", cls: "primary", fn: () => { run(todo, bus, cands, deps); } },
  ]);
}

async function run(todo, bus, cands, deps) {
  const out = { bv: 0, neu: 0, f: 0, m: 0, err: [] };
  try {
    let i = 0;
    for (const b of todo) {
      i++;
      deps.busy(`Import ${i} / ${todo.length} …`);
      if (hasDates(b.bv)) continue; // inzwischen von anderswo eingeplant
      let p = deps.findBV(b.bv);
      if (!p) {
        try { p = await deps.createBV(b); out.neu++; } catch (e) { out.err.push(`${b.bv}: ${e.message || e}`); continue; }
      }
      if (!p.pl && b.pl) { const c = matchPl(b.pl, cands); setPl(p, c ? c.name : b.pl, c ? c.mail : ""); }
      const plan = K.planOf(b.bv);
      if (!plan) K.put("plaene", { bvNumber: b.bv, baustelle: p.title || b.client, exc: b.exc, dv: b.dv, kz: b.kz });
      for (const f of b.fert) { const r = { bvNumber: b.bv, ...f }; r.lock = K.cleanLocks(r); K.put("fertigung", r); out.f++; }
      for (const m of b.mont) { K.put("montage", { bvNumber: b.bv, ...m }); out.m++; }
      out.bv++;
    }
    for (const x of bus) if (!K.list("betriebsurlaub").some((b) => b.von <= x.bis && b.bis >= x.von)) K.put("betriebsurlaub", { von: x.von, bis: x.bis, notiz: x.notiz || "Betriebsurlaub" });
  } finally { deps.busy(null); }
  deps.done();
  toast(`Importiert: ${nf(out.bv)} BV (${nf(out.neu)} neu angelegt), ${nf(out.f)} Fertigungs-Abschnitte, ${nf(out.m)} Montagen/Lieferungen.${out.err.length ? " Nicht übernommen: " + out.err.join(" · ") : ""}`, out.err.length ? "warn" : "info", 9000);
}
