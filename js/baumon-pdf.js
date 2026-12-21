/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauMon – Planung als PDF (A3 quer)
   Kopf wie bei BauDoc: Anschrift links, Logo rechts, Linie mit rotem Akzent.
   Seite(n) 1: Zeitplan (Trupps × Tage). Wahlweise: Abwesenheit (sonst Zeile „Abwesend“ = Anzahl je Tag), Liste der Einsätze.
========================================================= */
import * as M from "./baumon.js";
import { pdfSafe, ensureLogo, logoRatio } from "./pdf.js";
import { formatDateTimeDE } from "./util.js";
import { schoolHoliday } from "./plan-core.js";
import { creatorName } from "./store.js";
import { userName } from "./pl.js";
import { getAccount } from "./onedrive.js";

const RED = [202, 50, 45], DARK = [40, 40, 38], GRAY = [71, 70, 66], MUTED = [125, 124, 119], LINE = [222, 222, 219];
const SOFT = [246, 246, 244], WE = [238, 238, 235], HOL = [250, 232, 231], FER = [251, 237, 200], FER_WE = [239, 227, 194]; // FER: Schulferien BW (wie in der App)
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// start = Montag der ersten Woche, weeks = Anzahl Wochen (höchstens 5, alle in einem Zeitplan)
// Besetzung inkl. tagesgenauer Abweichungen: "Koval (nicht 24.–25.11. – Urlaub)"
function crewText(e, from, to) {
  return (e.monteure || []).map((id) => {
    const p = M.get("monteure", id);
    if (!p) return "";
    const miss = [];
    // nur Tage im gewählten Zeitraum
    for (let d = e.von > from ? e.von : from; d <= (e.bis < to ? e.bis : to); d = M.addDays(d, 1)) if (!M.present(e, id, d)) miss.push(d);
    if (!miss.length) return p.name;
    const runs = [];
    for (const d of miss) { const r = runs[runs.length - 1]; if (r && M.addDays(r.to, 1) === d) r.to = d; else runs.push({ from: d, to: d }); }
    const txt = runs.map((r) => (r.from === r.to ? M.shortDate(r.from) : (r.from.slice(0, 7) === r.to.slice(0, 7) ? `${Number(r.from.slice(8))}.–${M.shortDate(r.to)}` : `${M.shortDate(r.from)}–${M.shortDate(r.to)}`))).join(", ");
    const a = M.absentRec(id, miss[0]);
    return `${p.name} (nicht ${txt}${a ? " – " + ({ krank: "krank", urlaub: "Urlaub", ausgleich: "Ausgleich", schulung: "Schulung" }[a.typ] || "abwesend") : ""})`;
  }).filter(Boolean).join(", ");
}

export async function buildPlanPdf({ colorOf, start: from, weeks = 2, withAbw = false, withList = false }) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF-Bibliothek nicht geladen");
  await M.archive.needAsync(from); // Zeitraum vor den letzten 12 Monaten: ältere Jahre dazuladen
  const logoData = await ensureLogo();
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a3", orientation: "landscape", compress: true });
  const _text = pdf.text.bind(pdf);
  pdf.text = (t, ...rest) => _text(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const ML = 36, FOOT_Y = H - 22, BOTTOM = FOOT_Y - 14;
  const color = (c) => pdf.setTextColor(c[0], c[1], c[2]);
  const fill = (c) => pdf.setFillColor(c[0], c[1], c[2]);
  const font = (style, size, c = DARK) => { pdf.setFont("helvetica", style); pdf.setFontSize(size); color(c); };
  const hair = (x1, y, x2, c = LINE, w = 0.6) => { pdf.setDrawColor(c[0], c[1], c[2]); pdf.setLineWidth(w); pdf.line(x1, y, x2, y); };
  const fit = (txt, maxW) => { // Text auf Breite kürzen
    let t = pdfSafe(txt);
    if (pdf.getTextWidth(t) <= maxW) return t;
    while (t.length > 1 && pdf.getTextWidth(t + "…") > maxW) t = t.slice(0, -1);
    return t + "…";
  };

  const start = M.mondayOf(from || M.today());
  const nW = Math.max(1, Math.min(5, weeks));
  const end = M.addDays(start, nW * 7 - 1);
  const allDays = Array.from({ length: nW * 7 }, (_, i) => M.addDays(start, i));
  const kwA = M.isoWeek(start), kwB = M.isoWeek(end);
  const title = `KW ${kwA}${kwA !== kwB ? "–" + kwB : ""} · ${M.shortDate(start)}${start.slice(0, 4) !== end.slice(0, 4) ? start.slice(0, 4) : ""}–${M.shortDate(end)}${end.slice(0, 4)}`;

  // Kopf wie bei BauDoc (Seite 1 ausführlich, Folgeseiten kompakt)
  function logo(x, top, maxLw, maxLh) {
    if (!logoData) return;
    let lw = maxLw, lh = lw / logoRatio;
    if (lh > maxLh) { lh = maxLh; lw = lh * logoRatio; }
    try { pdf.addImage(logoData, "PNG", x - lw, top, lw, lh); } catch {}
  }
  function header(first) {
    if (first) {
      font("normal", 8, MUTED);
      pdf.text(["Friedrich Bühler GmbH & Co. KG", "Daimlerstraße 7+11", "72213 Altensteig"], ML, 34, { lineHeightFactor: 1.35 });
      logo(W - ML, 22, 140, 36);
      hair(ML, 70, W - ML);
      fill(RED); pdf.rect(ML, 69, 46, 2, "F");
      font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text("MONTAGEPLANUNG", ML, 90); pdf.setCharSpace(0);
      font("bold", 15, DARK); pdf.text(title, ML, 108);
      return 124;
    }
    font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text("MONTAGEPLANUNG", ML, 30); pdf.setCharSpace(0);
    font("normal", 9, GRAY); pdf.text(title, ML, 43);
    logo(W - ML, 20, 100, 26);
    hair(ML, 54, W - ML);
    return 70;
  }

  /* ---------- Zeitplan (je höchstens 3 Wochen nebeneinander) ---------- */
  const NAME_W = 150;
  const gx = ML + NAME_W, gw = W - ML - gx;
  const trupps = M.sortedTrupps();
  const all = M.list("einsaetze").filter((e) => e.bis >= start && e.von <= end);
  // Bühnen nur einmal je BV nennen: am Balken, der im Zeitraum am weitesten rechts endet
  const siteKey = (e) => e.bvNumber ? "#" + e.bvNumber : (e.baustelle || "").trim().toLowerCase();
  const liftBar = new Map();
  for (const e of all) {
    const k = siteKey(e) + "|" + (e.truppId || ""), cur = liftBar.get(k), en = e.bis > end ? end : e.bis;
    if (!cur || en > cur.end) liftBar.set(k, { id: e.id, end: en });
  }
  const LANE = 20;
  let y = header(true);

  function chart(days) {
    const last = days.length - 1;
    // Werktage breit, Wochenende schmal
    const wts = days.map((d) => (["Sa", "So"].includes(M.wdName(d)) ? 0.45 : 1));
    const sum = wts.reduce((a, b) => a + b, 0);
    const xs = []; let acc = gx;
    for (const w of wts) { xs.push(acc); acc += (gw * w) / sum; }
    xs.push(gx + gw);
    const colX = (i) => xs[i], colW = (i) => xs[i + 1] - xs[i];
    function gridHead() {
      font("bold", 8, DARK);
      for (let w = 0; w < days.length / 7; w++) {
        const x0 = colX(w * 7), x1 = colX(w * 7 + 7);
        pdf.text(`KW ${M.isoWeek(days[w * 7])}`, (x0 + x1) / 2, y + 9, { align: "center" });
        if (w) { pdf.setDrawColor(...LINE); pdf.setLineWidth(0.8); pdf.line(x0, y, x0, y + 28); }
      }
      days.forEach((d, i) => {
        const hol = M.holiday(d), we = ["Sa", "So"].includes(M.wdName(d));
        const fer = !hol && schoolHoliday(d);
        if (hol || we || fer) { fill(hol ? HOL : fer ? (we ? FER_WE : FER) : WE); pdf.rect(colX(i), y + 13, colW(i), 15, "F"); }
        font("normal", 7.5, hol ? RED : MUTED);
        pdf.text(we ? `${Number(d.slice(8))}.` : `${M.wdName(d)} ${Number(d.slice(8))}.`, colX(i) + colW(i) / 2, y + 23, { align: "center" }); // Wochenende schmal: nur Tag
      });
      font("bold", 7.5, MUTED); pdf.text("Trupp", ML, y + 23);
      y += 28;
      hair(ML, y, W - ML, GRAY, 0.6);
    }
    gridHead();
    const inBlock = all.filter((e) => e.bis >= days[0] && e.von <= days[last]);
    const rowOf = (tr) => ({ tr, list: inBlock.filter((e) => e.truppId === tr.id) });
    const rows = trupps.filter((tr) => !M.isMalerTrupp(tr)).map(rowOf);
    const rest = inBlock.filter((e) => !e.truppId || !M.get("trupps", e.truppId));
    if (rest.length) rows.push({ tr: null, list: rest });
    const malerRows = trupps.filter((tr) => M.isMalerTrupp(tr)).map(rowOf);
    if (malerRows.length) rows.push({ sep: "MALER" }, ...malerRows);
    const abwIn = M.list("abwesenheiten").filter((a) => a.monteurId && a.bis >= days[0] && a.von <= days[last] && M.get("monteure", a.monteurId));
    const abwP = [...new Set(abwIn.map((a) => a.monteurId))].map((id) => M.get("monteure", id)).sort((x, z) => x.name.localeCompare(z.name, "de"));
    if (withAbw && abwP.length) rows.push({ sep: "ABWESENHEIT" }, ...abwP.map((p) => ({ abw: p, list: abwIn.filter((a) => a.monteurId === p.id) })));
    for (const r of rows) {
      if (r.abw) {
        const rh = LANE + 6;
        if (y + rh > BOTTOM) { pdf.addPage(); y = header(false); gridHead(); }
        days.forEach((d, i) => {
          const hol = M.holiday(d), we = ["Sa", "So"].includes(M.wdName(d));
          if (hol || we) { fill(hol ? HOL : WE); pdf.rect(colX(i), y, colW(i), rh, "F"); }
        });
        font("normal", 9, DARK); pdf.text(fit(r.abw.name, NAME_W - 6), ML, y + 15);
        for (const a of r.list) {
          const i0 = Math.max(0, days.indexOf(a.von < days[0] ? days[0] : a.von)), i1 = days.indexOf(a.bis > days[last] ? days[last] : a.bis);
          const x0 = colX(i0) + 1.5, x1 = colX(i1) + colW(i1) - 1.5;
          fill(a.typ === "krank" ? [222, 219, 213] : [240, 238, 234]);
          pdf.setDrawColor(...(a.typ === "krank" ? [185, 182, 176] : [201, 201, 201])); pdf.setLineWidth(0.6);
          pdf.roundedRect(x0, y + 5, x1 - x0, LANE - 7, 2, 2, "FD");
          font("bold", 7.5, a.typ === "krank" ? DARK : MUTED);
          pdf.text(fit(M.ABW_TYPES[a.typ] + (a.notiz ? " · " + a.notiz : ""), x1 - x0 - 6), x0 + 3, y + 5 + (LANE - 7) / 2 + 2.6);
        }
        y += rh; hair(ML, y, W - ML);
        continue;
      }
      if (r.sep) { // Maler getrennt unter den Trupps
        if (y + 16 + LANE + 6 > BOTTOM) { pdf.addPage(); y = header(false); gridHead(); }
        hair(ML, y, W - ML, GRAY, 1.2);
        font("bold", 7, MUTED); pdf.text(r.sep, ML, y + 11);
        y += 15; hair(ML, y, W - ML);
        continue;
      }
      const lanes = [];
      for (const e of r.list.slice().sort((a, b) => a.von.localeCompare(b.von))) {
        let li = lanes.findIndex((l) => l.every((x) => x.bis < e.von || x.von > e.bis));
        if (li < 0) { lanes.push([]); li = lanes.length - 1; }
        lanes[li].push(e);
      }
      const L = Math.max(1, lanes.length);
      const rowH = LANE + 6; // feste Zeilenhöhe: mehrere Baustellen teilen sich die Höhe
      if (y + rowH > BOTTOM) { pdf.addPage(); y = header(false); gridHead(); }
      days.forEach((d, i) => {
        const hol = M.holiday(d), we = ["Sa", "So"].includes(M.wdName(d));
        if (hol || we) { fill(hol ? HOL : WE); pdf.rect(colX(i), y, colW(i), rowH, "F"); }
      });
      font("bold", 9, DARK);
      pdf.text(fit(M.truppName(r.tr), NAME_W - 6), ML, y + 12);
      if (r.tr && (r.tr.fuehrerId || r.tr.name)) {
        font("normal", 7, MUTED);
        const names = r.tr.monteure.filter((id) => id !== r.tr.fuehrerId).map((id) => M.get("monteure", id)).filter(Boolean).map((m) => m.name).join(", ");
        if (names) pdf.text(fit(names, NAME_W - 6), ML, y + 21);
      }
      lanes.forEach((lane, li) => {
        for (const e of lane) {
          const i0 = Math.max(0, days.indexOf(e.von < days[0] ? days[0] : e.von));
          const i1 = days.indexOf(e.bis > days[last] ? days[last] : e.bis);
          const bh = (LANE - (L - 1)) / L;
          const x0 = colX(i0) + 1.5, x1 = colX(i1) + colW(i1) - 1.5;
          // Wechsel am selben Tag: Tag geteilt (alter Balken bis Tagesmitte, neuer ab Tagesmitte), volle Höhe.
          // Liegt ein Einsatz ganz in einem anderen: beide halb hoch übereinander.
          const ov = [];
          for (let i = i0; i <= i1; i++) ov.push(r.list.some((o) => o !== e && o.von <= days[i] && o.bis >= days[i]));
          let pl = 0; while (pl < ov.length && ov[pl]) pl++;
          let pr = 0; while (pr < ov.length - pl && ov[ov.length - 1 - pr]) pr++;
          const inner = ov.slice(pl, ov.length - pr).some(Boolean);
          const contains = r.list.some((o) => o !== e && o.von > e.von && o.bis < e.bis);
          const allOv = L > 1 && (ov.every(Boolean) || inner || contains);
          let bx0 = x0, bx1 = x1;
          // Überschneidung: Schräge über die überschneidenden Tage (Beginn unten, Ende oben)
          const ovL = !allOv && pl ? colX(i0 + pl) - colX(i0) : 0;
          const ovR = !allOv && pr ? (i1 + 1 < xs.length ? colX(i1 + 1) : colX(i1) + colW(i1)) - colX(i1 - pr + 1) : 0;
          if (ovL) bx0 = colX(i0);
          if (ovR) bx1 = colX(i1) + colW(i1);
          const by = allOv ? y + 3 + li * (bh + 1) : y + 3, th = allOv ? bh : LANE - 3;
          fill(hex(colorOf(e)));
          if (!allOv && (pl || pr)) {
            const gap = 1.5;
            const pts = [[pl ? bx0 + ovL + gap : bx0, by], [bx1, by], [pr ? bx1 - ovR : bx1, by + th], [pl ? bx0 + gap : bx0, by + th]];
            pdf.lines(pts.slice(1).map((q, i) => [q[0] - pts[i][0], q[1] - pts[i][1]]), pts[0][0], pts[0][1], [1, 1], "F", true);
          } else pdf.roundedRect(bx0, by, bx1 - bx0, th, 2, 2, "F");
          const tx0 = bx0 + ovL / 2, tx1 = bx1 - ovR / 2;
          font("bold", allOv && L > 1 ? 6.2 : 7.8, [255, 255, 255]);
          const nb = liftBar.get(siteKey(e) + "|" + (e.truppId || ""))?.id === e.id ? M.buehnenOf(e).filter((b) => !b.abgemeldetAm).length : 0;
          pdf.text(fit(M.baustelleLabel(e) + (e.abschnitt ? ` · ${e.abschnitt}` : "") + (nb ? `  [${nb} ${nb > 1 ? "Bühnen" : "Bühne"}]` : ""), tx1 - tx0 - 6), tx0 + 3, by + th / 2 + (allOv && L > 1 ? 2.2 : 2.8));
        }
      });
      y += rowH;
      hair(ML, y, W - ML);
    }
    if (!rows.length) { font("normal", 9, MUTED); pdf.text("Keine Trupps angelegt.", ML, y + 14); y += 20; }
    // ohne Abwesenheit: Zahl der Abwesenden (eigenes Personal: krank, Urlaub, Ausgleich, Schulung) je Arbeitstag
    if (!withAbw) {
      const rh = 18;
      if (y + rh > BOTTOM) { pdf.addPage(); y = header(false); gridHead(); }
      hair(ML, y, W - ML, GRAY, 1.2);
      const people = M.sortedMonteure();
      font("bold", 8, DARK); pdf.text("Abwesend", ML, y + 12);
      days.forEach((d, i) => {
        const hol = M.holiday(d), we = ["Sa", "So"].includes(M.wdName(d));
        if (hol || we) { fill(hol ? HOL : WE); pdf.rect(colX(i), y, colW(i), rh, "F"); return; }
        const n = people.filter((p) => M.isAbsent(p.id, d)).length;
        if (!n) return; // niemand abwesend: leer
        font("bold", 8, DARK);
        pdf.text(String(n), colX(i) + colW(i) / 2, y + 12, { align: "center" });
      });
      y += rh; hair(ML, y, W - ML);
    }
  }
  chart(allDays);

  /* ---------- Liste der Einsätze ---------- */
  const list = all.slice().sort((a, b) => truppSort(a) - truppSort(b) || a.von.localeCompare(b.von));
  function truppSort(e) { const i = trupps.findIndex((t) => t.id === e.truppId); return i < 0 ? 999 : i; }
  if (withList && list.length) {
    const TW = W - 2 * ML;
    const cols = [["Trupp", 0.11], ["Baustelle", 0.2], ["Zeitraum", 0.12], ["Monteure", 0.25], ["Leiharbeiter", 0.12], ["Bühnen", 0.2]].map(([t, f]) => ({ t, w: TW * f }));
    const tableHead = () => {
      font("bold", 7, MUTED);
      let x = ML;
      for (const c of cols) { pdf.text(c.t, x, y + 9); x += c.w; }
      y += 13; hair(ML, y, W - ML, GRAY, 0.5);
    };
    y += 18;
    if (y + 40 > BOTTOM) { pdf.addPage(); y = header(false); }
    font("bold", 10, DARK); pdf.text("Einsätze", ML, y); y += 6;
    tableHead();
    for (const e of list) {
      const bs = M.buehnenOf(e).filter((b) => !b.abgemeldetAm && (b.bis || end) >= start && (b.von || start) <= end).map((b) => `${M.buehneText(b)} (${b.vermieterId ? (M.get("vermieter", b.vermieterId) || {}).firma || "" : "Bühler eigene"}${b.bis ? ", bis " + M.shortDate(b.bis) : ""})`).join("; ");
      const cells = [
        M.truppName(M.get("trupps", e.truppId)),
        M.baustelleLabel(e) + (e.abschnitt ? ` · ${e.abschnitt}` : ""),
        `${M.wdName(e.von)} ${M.shortDate(e.von)} – ${M.wdName(e.bis)} ${M.shortDate(e.bis)}`,
        crewText(e, start, end),
        [(e.leiharbeiter || []).map((x) => x.name).join(", "), e.leih, e.kran].filter(Boolean).join(" · "),
        bs,
      ];
      font("normal", 8, DARK);
      const lines = cells.map((c, i) => pdf.splitTextToSize(pdfSafe(c || "–"), cols[i].w - (i === 1 ? 50 : 6)));
      const h = Math.max(...lines.map((l) => l.length)) * 10 + 6;
      if (y + h > BOTTOM) { pdf.addPage(); y = header(false); tableHead(); }
      let x = ML;
      lines.forEach((l, i) => {
        if (i === 1) {
          // BV-Nummer in exakt der Balkenfarbe – zur Wiedererkennung
          const nr = e.bvNumber ? pdfSafe(e.bvNumber) : "";
          let tx = x;
          font("bold", 8, [255, 255, 255]);
          const cw = nr ? pdf.getTextWidth(nr) + 6 : 6;
          fill(hex(colorOf(e)));
          pdf.roundedRect(x - 1, y + 3, cw, 10, 2, 2, "F");
          if (nr) pdf.text(nr, x + 2, y + 10.5);
          tx = x + cw + 3;
          const rest = pdf.splitTextToSize(pdfSafe(nr ? (e.baustelle || "") : M.baustelleLabel(e)) || "–", cols[i].w - cw - 9);
          font("bold", 8, DARK); pdf.text(rest, tx, y + 10.5);
        } else { font("normal", 8, DARK); pdf.text(l, x, y + 10); }
        x += cols[i].w;
      });
      y += h;
      hair(ML, y, W - ML);
    }
  }

  /* ---------- Fußzeile ---------- */
  const total = pdf.getNumberOfPages();
  const created = formatDateTimeDE(new Date());
  const by = userName((getAccount() || {}).username) || creatorName(getAccount());
  for (let n = 1; n <= total; n++) {
    pdf.setPage(n);
    hair(ML, FOOT_Y - 9, W - ML);
    font("normal", 7, MUTED);
    pdf.text(`Stand ${created}${by ? " · erstellt von " + pdfSafe(by) : ""}`, ML, FOOT_Y);
    pdf.text(`Seite ${n} von ${total}`, W - ML, FOOT_Y, { align: "right" });
  }
  const blob = pdf.output("blob");
  return { blob, filename: `${M.today()} Montageplanung KW${kwA}${kwA !== kwB ? "-" + kwB : ""} ${start.slice(0, 4)}${end.slice(0, 4) !== start.slice(0, 4) ? "-" + end.slice(0, 4) : ""}.pdf` }; // über den Jahreswechsel: „2026-2027“
}
