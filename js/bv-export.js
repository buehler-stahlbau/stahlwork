/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Export eines Bauvorhabens als ZIP (seit 3.46, nur am PC)
   Alles zu einem BV gesammelt – es liegt in der Ablage sonst verstreut (Doku-Ordner, Daten der Module
   gemischt mit anderen BV, PDFs):
     00 Übersicht.pdf        Stammdaten, angelegt/archiviert/exportiert, Inhalt je Modul
     01 BauDoc/              Doku-Ordner 1:1 (PDFs, Bilder, Anlagen)
     02 Montage.pdf          Einsätze (Trupp, Monteure), Bühnen
     03 Tagesberichte/       Gesamt-PDF (beim Export erstellt) + gespeicherte PDFs
     04 Terminplanung.pdf    Fertigung (auch Fremdfertigung) und Montage nur dieses BV
     05 Konstruktion.pdf     Zuteilungen an Konstrukteure
     daten/                  alle Rohdaten (zum späteren Wieder-Einlesen) + Liesmich.txt
   Module ohne Daten fallen weg; Module ohne Recht stehen in der Übersicht als „nicht enthalten“.
   Die Daten in der Ablage bleiben unverändert (auch die Berichtsnummern werden nicht festgeschrieben).
========================================================= */
import { CONFIG, APP_VERSION } from "./config.js";
import * as od from "./onedrive.js";
import * as Ter from "./bauter.js";
import * as Mon from "./baumon.js";
import * as Kon from "./baukon.js";
import * as Tag from "./bautag.js";
import { buildTagPdf } from "./bautag-pdf.js";
import { tagPdfsOf } from "./bv-module.js";
import { createZip } from "./zip.js";
import { pdfSafe, ensureLogo, logoRatio } from "./pdf.js";
import { sanitizeName, formatDateDE, formatDateTimeDE } from "./util.js";
import { userName, plName } from "./pl.js";
import { today } from "./plan-core.js";
import { isActive } from "./store.js";

const RED = [202, 50, 45], DARK = [40, 40, 38], GRAY = [71, 70, 66], MUTED = [125, 124, 119], LINE = [222, 222, 219];
const dDE = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : "");
const span = (a, b) => (!b || a === b ? dDE(a) : `${dDE(a)} – ${dDE(b)}`);
const byVon = (a, b) => String(a.von || a.day || "").localeCompare(String(b.von || b.day || ""));
const who = (m) => (m ? userName(m) || m : "");
const nn = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const when = (at, by) => (Number(at) > 0 ? `${formatDateDE(at)}${by ? ` von ${who(by)}` : ""}` : "–");

/* ---------- einfache Tabellen-PDF im Stil der übrigen PDFs (A4 hoch) ---------- */
async function tablePdf({ kicker, title, subtitle, blocks }) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF-Bibliothek nicht geladen");
  const logoData = await ensureLogo();
  const pdf = new window.jspdf.jsPDF({ unit: "pt", format: "a4", orientation: "portrait", compress: true });
  const _text = pdf.text.bind(pdf);
  pdf.text = (t, ...rest) => _text(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const ML = 42, MR = W - 42, BOTTOM = H - 48;
  const color = (c) => pdf.setTextColor(c[0], c[1], c[2]);
  const font = (style, size, c = DARK) => { pdf.setFont("helvetica", style); pdf.setFontSize(size); color(c); };
  const hair = (y, c = LINE, w = 0.6) => { pdf.setDrawColor(c[0], c[1], c[2]); pdf.setLineWidth(w); pdf.line(ML, y, MR, y); };
  const wrap = (t, w) => pdf.splitTextToSize(pdfSafe(t), w);
  const logo = (x, top, maxW, maxH) => {
    if (!logoData) return;
    let lw = maxW, lh = lw / logoRatio; if (lh > maxH) { lh = maxH; lw = lh * logoRatio; }
    try { pdf.addImage(logoData, "PNG", x - lw, top, lw, lh); } catch {}
  };
  let y;
  const head = (first) => {
    if (first) {
      font("normal", 8, MUTED);
      pdf.text(["Friedrich Bühler GmbH & Co. KG", "Daimlerstraße 7+11", "72213 Altensteig"], ML, 36, { lineHeightFactor: 1.35 });
      logo(MR, 24, 130, 34);
      hair(72); pdf.setFillColor(...RED); pdf.rect(ML, 71, 46, 2, "F");
      font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text(kicker.toUpperCase(), ML, 92); pdf.setCharSpace(0);
      font("bold", 15, DARK); pdf.text(wrap(title, MR - ML)[0] || "", ML, 111);
      font("normal", 9, GRAY); pdf.text(wrap(subtitle, MR - ML)[0] || "", ML, 125);
      y = 150;
    } else {
      font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text(kicker.toUpperCase(), ML, 34); pdf.setCharSpace(0);
      font("normal", 8.5, GRAY); pdf.text(wrap(title, MR - ML - 120)[0] || "", ML, 47);
      logo(MR, 22, 90, 24); hair(56);
      y = 78;
    }
  };
  const need = (h) => { if (y + h > BOTTOM) { pdf.addPage(); head(false); return true; } return false; };
  head(true);
  for (const b of blocks) {
    if (b.heading) { need(40); font("bold", 11, DARK); pdf.text(b.heading, ML, y); y += 16; }
    if (b.kv) {
      for (const [k, v] of b.kv) {
        const lines = wrap(v || "–", MR - ML - 150);
        need(lines.length * 12 + 4);
        font("normal", 8.5, MUTED); pdf.text(k, ML, y);
        font("normal", 9.5, DARK); pdf.text(lines, ML + 150, y, { lineHeightFactor: 1.25 });
        y += lines.length * 12 + 4;
      }
      y += 8;
    }
    if (b.text) { const lines = wrap(b.text, MR - ML); need(lines.length * 12); font("normal", 9, GRAY); pdf.text(lines, ML, y, { lineHeightFactor: 1.3 }); y += lines.length * 12 + 8; }
    if (b.cols) {
      const cols = b.cols.map((c) => ({ ...c }));
      const fixed = cols.reduce((s, c) => s + (c.w || 0), 0);
      const flex = cols.filter((c) => !c.w);
      for (const c of flex) c.w = (MR - ML - fixed) / flex.length;
      const th = () => {
        font("bold", 7.5, MUTED);
        let x = ML; for (const c of cols) { pdf.text(c.t, x + 2, y); x += c.w; }
        y += 5; hair(y, LINE, 0.8); y += 12;
      };
      need(40); th();
      if (!b.rows.length) { font("italic", 9, MUTED); pdf.text("keine", ML + 2, y); y += 14; }
      for (const r of b.rows) {
        font("normal", 8.5, DARK);
        const cells = r.map((v, i) => wrap(v == null || v === "" ? "–" : String(v), cols[i].w - 6));
        const h = Math.max(...cells.map((c) => c.length)) * 11 + 5;
        if (need(h + 4)) th();
        font("normal", 8.5, DARK);
        let x = ML; cells.forEach((c, i) => { pdf.text(c, x + 2, y, { lineHeightFactor: 1.2 }); x += cols[i].w; });
        y += h - 5; hair(y); y += 11;
      }
      y += 10;
    }
  }
  const n = pdf.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i);
    hair(H - 34, LINE, 0.5);
    font("normal", 7, MUTED);
    pdf.text(`Export vom ${formatDateTimeDE(new Date())} · ${title}`, ML, H - 24);
    pdf.text(`Seite ${i} von ${n}`, MR, H - 24, { align: "right" });
  }
  return pdf.output("blob");
}

/* ---------- Daten sammeln ---------- */
// rr = Rechte; liefert je Modul die Datensätze dieses BV (inkl. älterer Jahre – vorher laden)
export async function collectBv(num, rr) {
  const loads = [];
  if (rr.ter) loads.push(Ter.archive.loadAll());
  if (rr.mon) loads.push(Mon.archive.loadAll());
  if (rr.kon) loads.push(Kon.archive.loadAll());
  if (rr.tag) loads.push(Tag.archive.loadAll());
  await Promise.all(loads);
  const of = (api, kind) => api.list(kind).filter((r) => r.bvNumber === num).sort(byVon);
  const out = { missing: [] };
  if (rr.ter) out.ter = { plaene: of(Ter, "plaene"), fertigung: of(Ter, "fertigung"), montage: of(Ter, "montage") };
  else out.missing.push("BauTer");
  if (rr.mon) {
    const einsaetze = of(Mon, "einsaetze"), buehnen = of(Mon, "buehnen");
    const tIds = new Set(einsaetze.map((e) => e.truppId).filter(Boolean));
    const trupps = Mon.list("trupps").filter((t) => tIds.has(t.id));
    const pIds = new Set([...einsaetze.flatMap((e) => e.monteure || []), ...trupps.flatMap((t) => [t.fuehrerId, ...(t.monteure || [])])].filter(Boolean));
    const vIds = new Set(buehnen.map((b) => b.vermieterId).filter(Boolean));
    out.mon = { einsaetze, buehnen, ignoriert: of(Mon, "ignoriert"), trupps, monteure: Mon.list("monteure").filter((m) => pIds.has(m.id)).map(({ id, name, rm, maler }) => ({ id, name, rm, maler })), vermieter: Mon.list("vermieter").filter((v) => vIds.has(v.id)) };
  } else out.missing.push("BauMon");
  if (rr.kon) {
    const zuteilungen = of(Kon, "zuteilungen");
    const kIds = new Set(zuteilungen.map((z) => z.kId).filter(Boolean));
    out.kon = { zuteilungen, ausgeblendet: of(Kon, "ausgeblendet"), konstrukteure: Kon.list("konstrukteure").filter((k) => kIds.has(k.id)).map(({ id, name }) => ({ id, name })) };
  } else out.missing.push("BauKon");
  if (rr.tag) out.tag = { berichte: Tag.list().filter((r) => r.bvNumber === num).sort((a, b) => a.day.localeCompare(b.day)) };
  else out.missing.push("Bautagesbericht");
  if (!rr.doc) out.missing.push("BauDoc");
  return out;
}

/* ---------- Export ---------- */
// p = BV, bv = Datensatz aus der BV-Liste; progress(text) für die Anzeige
export async function exportBv(p, bv, rr, progress = () => {}) {
  if (!navigator.onLine || !od.isSignedIn()) throw new Error("Export geht nur mit Internet und Anmeldung.");
  const num = p.number;
  const name = `${num} ${p.client || p.title}${p.place ? ", " + p.place : ""}`;
  const zip = createZip();
  const stats = {};
  progress("Daten werden gesammelt …");
  const data = await collectBv(num, rr);

  // 01 BauDoc: Doku-Ordner 1:1
  let docFiles = 0, docNote = "";
  let docData = null;
  if (rr.doc) {
    const fid = p.remote && p.remote.folderId;
    if (!fid) docNote = "keine Dokus";
    else {
      const files = [];
      const walk = async (id, path) => {
        for (const it of await od.listChildren(id)) {
          if (it.folder) await walk(it.id, `${path}${sanitizeName(it.name)}/`);
          else if (it.file) files.push({ id: it.id, path: path + sanitizeName(it.name) });
        }
      };
      try { await walk(fid, "01 BauDoc/"); }
      catch (e) { if (e && e.status === 404) docNote = "Doku-Ordner nicht mehr in der Ablage (ausgelagert)"; else throw e; }
      for (let i = 0; i < files.length; i++) {
        progress(`Dokus: Datei ${i + 1} von ${files.length} …`);
        await zip.add(files[i].path, await od.downloadBlob(files[i].id));
      }
      docFiles = files.length;
      // Texte und Struktur der Dokus (BauDoc/_daten/bv-<Ordner>.json)
      try {
        const root = await od.getRootFolder();
        const dd = await od.getChild(root.id, CONFIG.dataFolder);
        const df = dd && (await od.getChild(dd.id, `bv-${String(fid).replace(/[^A-Za-z0-9_-]/g, "_")}.json`));
        if (df) docData = JSON.parse(await (await od.downloadBlob(df.id)).text());
      } catch (e) { console.warn("Export: Doku-Daten", e); }
    }
    const nd = docData && Array.isArray(docData.docs) ? docData.docs.length : null;
    stats.doc = docNote || [nd !== null ? nn(nd, "Doku", "Dokus") : "", nn(docFiles, "Datei", "Dateien")].filter(Boolean).join(", ");
  }

  // 02 Montage
  if (data.mon && (data.mon.einsaetze.length || data.mon.buehnen.length)) {
    progress("Montage …");
    const mName = (id) => (Mon.get("monteure", id) || {}).name || "";
    const vName = (id) => (Mon.get("vermieter", id) || {}).firma || "";
    const blob = await tablePdf({ kicker: "Montage", title: name, subtitle: "Einsätze und Bühnen", blocks: [
      { heading: "Einsätze", cols: [{ t: "Zeitraum", w: 120 }, { t: "Trupp", w: 90 }, { t: "Monteure" }, { t: "Kran / Abschnitt", w: 100 }],
        rows: data.mon.einsaetze.map((e) => [span(e.von, e.bis), Mon.truppName(Mon.get("trupps", e.truppId)), [...(e.monteure || []).map(mName).filter(Boolean), ...(e.leiharbeiter || []).map((l) => `${l.name} (Leiharbeiter)`)].join(", "), [e.kran, e.abschnitt].filter(Boolean).join(" · ")]) },
      { heading: "Bühnen", cols: [{ t: "Zeitraum", w: 120 }, { t: "Bühne", w: 110 }, { t: "Vermieter" }, { t: "Auftrags-Nr.", w: 80 }, { t: "abgemeldet", w: 70 }],
        rows: data.mon.buehnen.map((b) => [span(b.von, b.bis), Mon.buehneText(b), vName(b.vermieterId), b.auftragsNr, dDE(b.abgemeldetAm)]) },
    ] });
    await zip.add("02 Montage.pdf", blob);
    stats.mon = `${nn(data.mon.einsaetze.length, "Einsatz", "Einsätze")}, ${nn(data.mon.buehnen.length, "Bühne", "Bühnen")}`;
  }

  // 03 Tagesberichte
  if (data.tag && data.tag.berichte.length) {
    progress("Tagesberichte …");
    const reps = data.tag.berichte;
    const labels = Tag.nrLabels(reps);
    const g = await buildTagPdf({ site: { bv: num, n: p.client || p.title }, reps, labels, from: reps[0].day, to: reps[reps.length - 1].day, gesamt: true, place: p.place || "" });
    await zip.add(`03 Tagesberichte/${g.filename}`, g.blob);
    for (const f of await tagPdfsOf(num)) if (f.name !== g.filename) await zip.add(`03 Tagesberichte/${f.name}`, await od.downloadBlob(f.id));
    const n = reps.filter((r) => !r.entfallen).length;
    stats.tag = `${nn(n, "Bericht", "Berichte")}${reps.length > n ? `, ${nn(reps.length - n, "entfallener Tag", "entfallene Tage")}` : ""}`;
  }

  // 04 Terminplanung
  if (data.ter && (data.ter.fertigung.length || data.ter.montage.length)) {
    progress("Terminplanung …");
    const pl = data.ter.plaene[0];
    const num1 = (v) => (Number(v) ? String(Math.round(Number(v) * 10) / 10).replace(".", ",") : "");
    const blob = await tablePdf({ kicker: "Terminplanung", title: name, subtitle: "Fertigung und Montage", blocks: [
      ...(pl ? [{ kv: [["Kürzel", pl.kz], ["Ausführungsklasse", (pl.exc || []).length ? "EXC " + pl.exc.join("+") : ""], ["DV", pl.dv]] }] : []),
      { heading: "Fertigung", cols: [{ t: "Zeitraum", w: 120 }, { t: "Bezeichnung" }, { t: "Tonnen", w: 60 }, { t: "Stunden", w: 60 }, { t: "Fremdfertigung", w: 80 }],
        rows: data.ter.fertigung.map((f) => [span(f.von, f.bis), f.txt, num1(f.t), num1(f.h), f.fremd ? "ja" : ""]) },
      { heading: "Montage", cols: [{ t: "Zeitraum", w: 120 }, { t: "Bezeichnung" }, { t: "Lieferung", w: 80 }],
        rows: data.ter.montage.map((m) => [span(m.von, m.bis), m.txt, m.lief ? "ja" : ""]) },
    ] });
    await zip.add("04 Terminplanung.pdf", blob);
    stats.ter = `${nn(data.ter.fertigung.length, "Fertigungsabschnitt", "Fertigungsabschnitte")}, ${nn(data.ter.montage.length, "Montage", "Montagen")}`;
  }

  // 05 Konstruktion
  if (data.kon && data.kon.zuteilungen.length) {
    progress("Konstruktion …");
    const blob = await tablePdf({ kicker: "Konstruktion", title: name, subtitle: "Zuteilungen", blocks: [
      { heading: "Zuteilungen", cols: [{ t: "Zeitraum", w: 130 }, { t: "Konstrukteur", w: 140 }, { t: "Text" }],
        rows: data.kon.zuteilungen.map((z) => [span(z.von, z.bis), (Kon.get("konstrukteure", z.kId) || {}).name || "", z.text]) },
    ] });
    await zip.add("05 Konstruktion.pdf", blob);
    stats.kon = nn(data.kon.zuteilungen.length, "Zuteilung", "Zuteilungen");
  }

  // daten: alles roh (zum Wieder-Einlesen) + Liesmich
  const now = Date.now(), me = String((od.getAccount() || {}).username || "").toLowerCase();
  const raw = { format: "stahlwork-bv-export", version: 1, app: APP_VERSION, exportiert: new Date(now).toISOString(), exportiertVon: me,
    bv, baudoc: docData, bauter: data.ter || null, baumon: data.mon || null, baukon: data.kon || null, bautag: data.tag || null, nichtEnthalten: data.missing };
  await zip.add(`daten/${sanitizeName(num)} Daten.json`, JSON.stringify(raw, null, 1));
  await zip.add("daten/Liesmich.txt", [
    `Export Bauvorhaben ${name}`, `erstellt am ${formatDateTimeDE(new Date(now))} von ${who(me)} (Stahlwork ${APP_VERSION})`, "",
    "00 Übersicht.pdf      Stammdaten und Inhalt",
    "01 BauDoc             Doku-Ordner wie in der Ablage (PDFs, Bilder, Anlagen)",
    "02 Montage.pdf        Einsätze und Bühnen",
    "03 Tagesberichte      Bautagesberichte (Gesamt-PDF und gespeicherte PDFs)",
    "04 Terminplanung.pdf  Fertigung und Montage",
    "05 Konstruktion.pdf   Zuteilungen an Konstrukteure",
    `daten/${sanitizeName(num)} Daten.json  alle Daten des Bauvorhabens aus allen Modulen (maschinenlesbar, zum späteren Wieder-Einlesen)`, "",
    "Bereiche ohne Daten fehlen.", data.missing.length ? `Nicht enthalten (kein Recht beim Export): ${data.missing.join(", ")}` : "", "",
  ].join("\r\n"));

  // 00 Übersicht (zuletzt – kennt jetzt den Inhalt)
  progress("Übersicht …");
  const content = [["BauDoc", stats.doc], ["Montage", stats.mon], ["Tagesberichte", stats.tag], ["Terminplanung", stats.ter], ["Konstruktion", stats.kon]]
    .map(([k, v]) => [k, v || (data.missing.includes(k === "Montage" ? "BauMon" : k === "Terminplanung" ? "BauTer" : k === "Konstruktion" ? "BauKon" : k === "Tagesberichte" ? "Bautagesbericht" : k) ? "nicht enthalten (kein Recht)" : "keine Daten")]);
  const ov = await tablePdf({ kicker: "Export Bauvorhaben", title: name, subtitle: `Export vom ${formatDateDE(now)}`, blocks: [
    { heading: "Bauvorhaben", kv: [["BV-Nummer", num], ["Bauherr / Auftraggeber", p.client || p.title], ["Bauort", p.place], ["Kartenposition", p.geo && p.geo.lat ? `${p.geo.lat.toFixed(5)}, ${p.geo.lon.toFixed(5)}` : ""], ["Projektleiter", plName(p)]] },
    { heading: "Verlauf", kv: [["angelegt", when(p.createdAt, p.createdBy)], ["archiviert", p.statusAt && !isActive(p) ? when(p.statusAt, p.statusBy) : "nicht archiviert"], ["exportiert", when(now, me)]] },
    { heading: "Inhalt", kv: content },
  ] });
  await zip.add("00 Übersicht.pdf", ov);

  progress("ZIP-Datei wird erstellt …");
  return { blob: zip.finish(), filename: sanitizeName(`${name} - Export ${today()}`) + ".zip", at: now, by: me };
}
