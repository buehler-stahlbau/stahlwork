/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauTer – Terminplan als PDF (DIN A0 quer, wird geplottet)
   Links die Tabelle: BV-Nr. | (EXC | DV) | Kürzel | Auftrag (Bauherr, Ort) | (Farbe) | (PL) | Tonnage,
   rechts der Plan wie in der App: oben blau Fertigung, unten rot Montage, Wochenzahlen in den Sa/So-Zellen,
   unten die Summen je Woche und je Monat. Die Zeilen füllen die Seite (feste Schriftgrößen).
========================================================= */
import * as K from "./bauter.js";
import { addDays, mondayOf, isoWeek, wdName, shortDate, holiday, today, schoolHoliday } from "./plan-core.js";
import { pdfSafe, ensureLogo, logoRatio } from "./pdf.js";
import { formatDateTimeDE } from "./util.js";
import { creatorName } from "./store.js";
import { getAccount } from "./onedrive.js";
import { plShort } from "./pl.js";

const RED = [202, 50, 45], DARK = [40, 40, 38], GRAY = [71, 70, 66], MUTED = [110, 109, 104], LINE = [222, 222, 219], WEEK = [143, 141, 135];
// gleiche Farben wie in der App (index.html, .tp)
const FERT = [47, 143, 216], MONT = [203, 49, 48], LIEF = [240, 205, 204], FREMD = [205, 226, 244], NUM = [23, 50, 79];
const FER = [246, 231, 189], HOL = [143, 179, 220], HOL_COL = [214, 227, 242], WE = [236, 235, 232], WE_COL = [243, 242, 239], BU = [214, 212, 207], SEP = [150, 147, 141];
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const nf = (n) => Math.round(Number(n) || 0).toLocaleString("de-DE");

export async function buildTerPdf({ start: from, weeks = 25, farbe = false, pl = true, klasse = true, info, rows }) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF-Bibliothek nicht geladen");
  await K.archive.needAsync(from); // Zeitraum vor den letzten 12 Monaten: ältere Jahre dazuladen
  const logoData = await ensureLogo();
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a0", orientation: "landscape", compress: true });
  const _text = pdf.text.bind(pdf);
  pdf.text = (t, ...rest) => _text(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const ML = 34, FOOT_Y = H - 22;
  const color = (c) => pdf.setTextColor(c[0], c[1], c[2]);
  const fill = (c) => pdf.setFillColor(c[0], c[1], c[2]);
  const draw = (c) => pdf.setDrawColor(c[0], c[1], c[2]);
  const font = (style, size, c = DARK) => { pdf.setFont("helvetica", style); pdf.setFontSize(size); color(c); };
  const line = (x1, y1, x2, y2, c = LINE, w = 0.6) => { draw(c); pdf.setLineWidth(w); pdf.line(x1, y1, x2, y2); };
  const tw = (t) => pdf.getTextWidth(pdfSafe(t));
  const fit = (txt, maxW) => {
    let t = pdfSafe(txt);
    if (maxW <= 4) return "";
    if (pdf.getTextWidth(t) <= maxW) return t;
    while (t.length > 1 && pdf.getTextWidth(t + "…") > maxW) t = t.slice(0, -1);
    return t.length > 1 ? t + "…" : "";
  };
  // schraffiert (45°), auf das Rechteck beschnitten
  const hatch = (x, y, w, hh, c, step = 6, lw = 0.7) => {
    draw(c); pdf.setLineWidth(lw);
    for (let k = -hh; k < w; k += step) {
      let x1 = x + k, y1 = y + hh, x2 = x + k + hh, y2 = y;
      if (x1 < x) { y1 -= x - x1; x1 = x; }
      if (x2 > x + w) { y2 += x2 - (x + w); x2 = x + w; }
      if (x2 > x1) pdf.line(x1, y1, x2, y2);
    }
  };

  const start = mondayOf(from || today());
  const nW = Math.max(4, Math.min(32, weeks));
  const days = Array.from({ length: nW * 7 }, (_, i) => addDays(start, i));
  const last = days.length - 1, end = days[last];
  const kwA = isoWeek(start), kwB = isoWeek(end);
  const title = `KW ${kwA}–${kwB} · ${shortDate(start)}${start.slice(0, 4)}–${shortDate(end)}${end.slice(0, 4)}`;
  const bvs = rows(days);
  const hols = days.map((d) => holiday(d)), bus = days.map((d) => K.isBU(d));

  /* ---------- Tabelle links: Spaltenbreiten nach Inhalt ---------- */
  const FS = 15; // Tabelle
  const recs = bvs.map((bv) => {
    const i = info(bv), plan = i.plan || {};
    const fs = K.sectionsOf(bv);
    return { bv, exc: (plan.exc || []).slice().sort(), dv: plan.dv || "", kz: plan.kz || "", auftrag: [i.client, i.place].filter(Boolean).join(", ") || i.label || "",
      pl: plShort(i.p), t: fs.reduce((a, f) => a + (f.t || 0), 0), parts: fs.map((f) => f.t || 0), leer: K.waitsForDates(bv) || (!fs.length && !K.montagenOf(bv).length), neu: !!fs.length || !!K.montagenOf(bv).length };
  });
  font("bold", FS);
  const colW = (vals, min, max, bold = false) => { font(bold ? "bold" : "normal", FS); return Math.min(max, Math.max(min, ...vals.map((v) => tw(v)))) + 14; };
  const cols = [
    { key: "nr", head: ["BV-Nr."], w: colW(recs.map((r) => r.bv), 44, 80, true) },
    ...(klasse ? [{ key: "exc", head: ["EXC"], w: colW(recs.map((r) => (r.exc.length ? "EXC " + r.exc.join("+") : "")), 40, 120) },
      { key: "dv", head: ["DV"], w: colW(recs.map((r) => r.dv), 26, 50) }] : []),
    { key: "kz", head: ["Kürzel"], w: colW(recs.map((r) => r.kz), 40, 60, true) },
    { key: "au", head: ["Auftrag"], w: colW(recs.map((r) => r.auftrag), 160, 420) },
    ...(farbe ? [{ key: "farbe", head: ["Farbe"], w: 70 }] : []),
    ...(pl ? [{ key: "pl", head: ["PL"], w: colW(recs.map((r) => r.pl), 50, 170) }] : []),
    { key: "t", head: ["Tonnage"], w: colW(recs.map((r) => nf(r.t)), 52, 90, true) },
  ];
  let cx = ML;
  for (const c of cols) { c.x = cx; cx += c.w; }
  const tableR = cx;
  const gx = tableR + 10, gw = W - ML - gx, cw = gw / days.length;
  const colX = (i) => gx + i * cw;

  function logo(x, top, maxLw, maxLh) {
    if (!logoData) return;
    let lw = maxLw, lh = lw / logoRatio;
    if (lh > maxLh) { lh = maxLh; lw = lh * logoRatio; }
    try { pdf.addImage(logoData, "PNG", x - lw, top, lw, lh); } catch {}
  }
  function header(first) {
    if (first) {
      font("normal", 13, MUTED);
      pdf.text(["Friedrich Bühler GmbH & Co. KG", "Daimlerstraße 7+11", "72213 Altensteig"], ML, 40, { lineHeightFactor: 1.3 });
      logo(W - ML, 26, 220, 50);
      line(ML, 96, W - ML, 96, LINE, 0.8);
      fill(RED); pdf.rect(ML, 95, 70, 2.5, "F");
      font("bold", 13, RED); pdf.setCharSpace(1.5); pdf.text("TERMINPLANUNG", ML, 122); pdf.setCharSpace(0);
      font("bold", 28, DARK); pdf.text(title, ML, 154);
      return 172;
    }
    font("bold", 13, RED); pdf.setCharSpace(1.5); pdf.text("TERMINPLANUNG", ML, 40); pdf.setCharSpace(0);
    font("normal", 16, GRAY); pdf.text(title, ML, 62);
    logo(W - ML, 24, 160, 36);
    line(ML, 76, W - ML, 76, LINE, 0.8);
    return 92;
  }

  /* ---------- Seitenaufteilung: Zeilenhöhe so, dass die Zeilen die Seite füllen ---------- */
  // Höhe je BV (RH): wie in der App 3 Rand · Fertigung 15 · 2 · Montage 15 · 3 Rand (Fertigung und Montage dicht beieinander, seit 3.45)
  const HEAD_H = 66, SUM_H = 24, LEG_H = 30, RH_MIN = 21, RH_MAX = 76;
  const availFirst = FOOT_Y - 16 - LEG_H - 2 * SUM_H - (172 + HEAD_H);
  // immer genau eine Seite (seit 3.45): Zeilen füllen die Seite; bei sehr vielen BV (mehr als ~95 auf A0) werden
  // Zeilen und Schrift der Zeilen kleiner statt einer zweiten Seite
  const pages = [recs];
  const RH = Math.min(RH_MAX, availFirst / Math.max(1, recs.length));
  const fz = Math.min(1, RH / RH_MIN); // Schriftfaktor in den BV-Zeilen
  const pad = RH * 3 / 38, bh = RH * 15 / 38, gapFM = RH * 2 / 38, rad = Math.min(3, bh / 2);

  const WT = K.weekTotals([...new Set(K.list("fertigung").map((f) => f.bvNumber).filter(Boolean))]);
  const MT = K.monthTotals();
  const mStarts = days.map((d, i) => (i === 0 || d.slice(8) === "01" ? i : -1)).filter((i) => i >= 0);
  const mEnd = (k) => (k + 1 < mStarts.length ? mStarts[k + 1] : days.length);

  pages.forEach((page, pi) => {
    if (pi) pdf.addPage();
    let y = header(pi === 0);
    const top = y;
    /* Kopf des Plans: Monate, KW, Tage */
    mStarts.forEach((i, k) => {
      const x0 = colX(i), x1 = colX(mEnd(k));
      font("bold", 15, DARK);
      pdf.text(fit(`${MONTHS[Number(days[i].slice(5, 7)) - 1]} ${days[i].slice(0, 4)}`, x1 - x0 - 8), x0 + 4, y + 15);
    });
    y += 20;
    for (let w = 0; w < nW; w++) {
      const mo = days[w * 7], x0 = colX(w * 7);
      font("bold", 12.5, DARK); pdf.text(`KW ${isoWeek(mo)}`, x0 + 3, y + 13);
      const kwW = tw(`KW ${isoWeek(mo)}`) + 6;
      font("normal", 10.5, MUTED); pdf.text(fit(`${shortDate(mo)}–${shortDate(days[w * 7 + 6])}`, 7 * cw - kwW - 6), x0 + 3 + kwW, y + 13);
    }
    y += 18;
    days.forEach((d, i) => {
      const x = colX(i), we = i % 7 >= 5, fer = schoolHoliday(d);
      if (hols[i]) { fill(HOL); pdf.rect(x, y, cw, 28, "F"); }
      else if (fer) { fill(FER); pdf.rect(x, y, cw, 28, "F"); }
      else if (we) { fill(WE); pdf.rect(x, y, cw, 28, "F"); }
      font("normal", 9.5, hols[i] ? [23, 50, 79] : MUTED); pdf.text(wdName(d).charAt(0), x + cw / 2, y + 11, { align: "center" });
      font("bold", 11, hols[i] ? [23, 50, 79] : DARK); pdf.text(String(Number(d.slice(8))), x + cw / 2, y + 24, { align: "center" });
    });
    y += 28;
    line(gx, y, W - ML, y, SEP, 0.8);
    // Tabellenkopf (unten bündig)
    font("bold", 11, MUTED);
    for (const c of cols) pdf.text(c.head, c.x + 6, y - 6 - (c.head.length - 1) * 13, { lineHeightFactor: 1.15 });
    line(ML, y, tableR, y, DARK, 0.8);

    /* Hintergrund der Tage über alle Zeilen */
    const bodyTop = y, bodyH = Math.max(1, page.length) * RH;
    days.forEach((d, i) => {
      const x = colX(i);
      if (hols[i]) { fill(HOL_COL); pdf.rect(x, bodyTop, cw, bodyH, "F"); }
      else if (bus[i]) hatch(x, bodyTop, cw, bodyH, [226, 224, 219], 6, 0.7);
      else if (i % 7 >= 5) { fill(WE_COL); pdf.rect(x, bodyTop, cw, bodyH, "F"); }
    });
    for (let i = 1; i < days.length; i++) if (i % 7) line(colX(i), bodyTop, colX(i), bodyTop + bodyH, [236, 235, 232], 0.4);

    /* Zeilen */
    const onTop = []; // Stunden auf roten Balken: erst nach den Wochenlinien zeichnen
    page.forEach((r, k) => {
      const ry = bodyTop + k * RH, rh = RH;
      const yF = ry + pad, yM = ry + pad + bh + gapFM; // Fertigung / Montage
      // Tabelle
      draw(GRAY); pdf.setLineWidth(0.8);
      for (const c of cols) pdf.rect(c.x, ry, c.w, rh, "S");
      const mid = ry + rh / 2 + FS * fz * 0.35;
      font("bold", FS * fz, DARK); pdf.text(r.bv, cols[0].x + 6, mid);
      const cE = cols.find((c) => c.key === "exc");
      if (cE && r.exc.length) { // „EXC 2+3“: Zusatzklassen rot
        font("normal", FS * fz, DARK);
        const parts = [{ t: "EXC " + r.exc[0], c: DARK }, ...r.exc.slice(1).map((n) => ({ t: "+" + n, c: RED }))];
        let x = cE.x + (cE.w - parts.reduce((a, p) => a + tw(p.t), 0)) / 2;
        for (const p of parts) { color(p.c); pdf.text(p.t, x, mid); x += tw(p.t); }
      }
      const cD = cols.find((c) => c.key === "dv");
      font("normal", FS * fz, DARK); if (cD && r.dv) pdf.text(r.dv, cD.x + cD.w / 2, mid, { align: "center" });
      const cK = cols.find((c) => c.key === "kz");
      font("bold", FS * fz, DARK); if (r.kz) pdf.text(r.kz, cK.x + cK.w / 2, mid, { align: "center" });
      const cA = cols.find((c) => c.key === "au");
      font("normal", FS * fz, DARK); pdf.text(fit(r.auftrag, cA.w - 12), cA.x + 6, mid);
      const cP = cols.find((c) => c.key === "pl");
      if (cP) pdf.text(fit(r.pl, cP.w - 12), cP.x + 6, mid);
      const cT = cols.find((c) => c.key === "t");
      if (r.parts.length > 1 && rh >= 30) {
        font("bold", FS * fz, DARK); pdf.text(nf(r.t), cT.x + cT.w - 6, ry + rh / 2 - 2, { align: "right" });
        font("normal", 11 * fz, MUTED); pdf.text(fit(r.parts.map(nf).join(" + "), cT.w - 10), cT.x + cT.w - 6, ry + rh / 2 + 12, { align: "right" });
      } else if (r.t || r.parts.length) { font("bold", FS * fz, DARK); pdf.text(nf(r.t), cT.x + cT.w - 6, mid, { align: "right" }); }
      // Plan: Trennlinie zwischen den BV
      if (k) line(gx, ry, W - ML, ry, SEP, 1.2);
      if (r.leer) { font("italic", 11 * fz, MUTED); pdf.text(r.neu ? "noch ohne neue Termine" : "noch ohne Termine", gx + 6, ry + rh / 2 + 4); }
      const fs = K.sectionsOf(r.bv), ms = K.montagenOf(r.bv);
      // Fertigung (gleichzeitige Abschnitte: zwei schmale Spuren an den gemeinsamen Tagen)
      fs.forEach((f, fi) => {
        if (f.bis < days[0] || f.von > end) return;
        const others = fs.filter((x, xi) => xi !== fi);
        const parOn = (d) => others.some((x) => x.von <= d && d <= x.bis);
        const lane = fs.slice(0, fi).some((x) => x.von <= f.bis && f.von <= x.bis) ? 1 : 0;
        let labeled = false;
        for (const pm of [false, true]) for (const [a, b] of segs(f.von, f.bis, (d) => K.isWorkday(d) && parOn(d) === pm, days)) {
          const x0 = colX(a) + 0.8, x1 = colX(b + 1) - 0.8;
          const hh = pm ? (bh - 1.5) / 2 : bh, yy = yF + (pm && lane ? hh + 1.5 : 0);
          if (f.fremd) { fill(FREMD); pdf.rect(x0, yy, x1 - x0, hh, "F"); hatch(x0, yy, x1 - x0, hh, FERT, 4, 0.9); draw(FERT); pdf.setLineWidth(1); pdf.setLineDashPattern([3, 2], 0); pdf.rect(x0, yy, x1 - x0, hh, "S"); pdf.setLineDashPattern([], 0); }
          else { fill(FERT); pdf.roundedRect(x0, yy, x1 - x0, hh, Math.min(rad, hh / 2), Math.min(rad, hh / 2), "F"); }
          if (f.txt && !pm && !labeled && b - a >= 2) {
            labeled = true;
            if (f.fremd) { // schraffiert: Beschriftung auf weißem Feld (wie Lieferung)
              font("bold", 10.5 * fz, NUM); const t = fit(f.txt, x1 - x0 - 10);
              if (t) { const tw = pdf.getTextWidth(t); fill([255, 255, 255]); pdf.rect(x0 + 2.5, yy + 2, tw + 5, hh - 4, "F"); font("bold", 10.5 * fz, NUM); pdf.text(t, x0 + 5, yy + hh / 2 + 3.6); }
            } else { font("bold", 10.5 * fz, [255, 255, 255]); pdf.text(fit(f.txt, x1 - x0 - 6), x0 + 3, yy + hh / 2 + 3.6); }
          }
        }
      });
      // Montage / Lieferung
      // belegte Tage: Beschriftung neben kurzen Balken nur bis zum nächsten Balken
      const occ = new Set();
      for (const m of ms) if (!(m.bis < days[0] || m.von > end)) for (const [a, b] of segs(m.von, m.bis, (d) => K.isMontageDay(m, d), days)) for (let k = a; k <= b; k++) occ.add(k);
      for (const m of ms) {
        if (m.bis < days[0] || m.von > end) continue;
        segs(m.von, m.bis, (d) => K.isMontageDay(m, d), days).forEach(([a, b], i) => {
          const x0 = colX(a) + 0.8, x1 = colX(b + 1) - 0.8, yy = yM;
          if (m.lief) {
            fill(LIEF); pdf.rect(x0, yy, x1 - x0, bh, "F");
            hatch(x0, yy, x1 - x0, bh, MONT, 4, 0.9);
            draw(MONT); pdf.setLineWidth(1); pdf.setLineDashPattern([3, 2], 0); pdf.rect(x0, yy, x1 - x0, bh, "S"); pdf.setLineDashPattern([], 0);
            // Beschriftung (seit 3.45.13): im Balken auf weißem Feld, bei kurzen Balken daneben (wie Montage)
            if (m.txt && i === 0) {
              let e = b; while (e < Math.min(last, b + 4) && !occ.has(e + 1)) e++;
              if (b - a >= 2 || e === b) { font("bold", 10.5 * fz, MONT); const t = fit(m.txt, x1 - x0 - 10); if (t) { const tw = pdf.getTextWidth(t); fill([255, 255, 255]); pdf.rect(x0 + 2.5, yy + 2, tw + 5, bh - 4, "F"); font("bold", 10.5 * fz, MONT); pdf.text(t, x0 + 5, yy + bh / 2 + 3.6); } }
              else { font("bold", 10.5 * fz, MONT); pdf.text(fit(m.txt, colX(e + 1) - x1 - 4), x1 + 3, yy + bh / 2 + 3.6); }
            }
            return;
          }
          fill(MONT); pdf.roundedRect(x0, yy, x1 - x0, bh, rad, rad, "F");
          if (m.txt && i === 0) {
            let e = b; while (e < Math.min(last, b + 4) && !occ.has(e + 1)) e++;
            if (b - a >= 2 || e === b) { font("bold", 10.5 * fz, [255, 255, 255]); pdf.text(fit(m.txt, x1 - x0 - 6), x0 + 3, yy + bh / 2 + 3.6); } // kein Platz daneben: im Balken
            else { font("bold", 10.5 * fz, MONT); pdf.text(fit(m.txt, colX(e + 1) - x1 - 4), x1 + 3, yy + bh / 2 + 3.6); }
          }
        });
      }
      // Wochenzahlen in den Sa/So-Zellen
      const wt = K.weekTotalsOf(r.bv);
      for (let w = 0; w < nW; w++) {
        const v = wt[days[w * 7]];
        if (!v || (!v.t && !v.h)) continue;
        const xm = colX(w * 7 + 6);
        // Montage am Wochenende (Zusatztag): Stunden weiß auf dem roten Balken
        const red = (d) => !!d && ms.some((m) => !m.lief && K.isMontageDay(m, d));
        const sa = red(days[w * 7 + 5]), so = red(days[w * 7 + 6]);
        // nur Sa: rechtsbündig am Balkenende, nur So: linksbündig am Balkenanfang (Text bleibt auf dem Balken)
        const [xh, al] = sa === so ? [xm, "center"] : sa ? [xm - 3, "right"] : [xm + 3, "left"];
        font("bold", 12.5 * fz, NUM); pdf.text(nf(v.t), xm, yF + bh / 2 + 4.4, { align: "center" });
        const yh = yM + bh / 2 + 4;
        if (sa || so) onTop.push(() => { font("normal", 11.5 * fz, [255, 255, 255]); pdf.text(nf(v.h), xh, yh, { align: al }); });
        else { font("normal", 11.5 * fz, GRAY); pdf.text(nf(v.h), xh, yh, { align: al }); }
      }
    });
    y = bodyTop + bodyH;
    line(ML, y - 0.7, W - ML, y - 0.7, DARK, 1.4); // ganz über der Wochenzeile – beide Summenzeilen gleich hoch

    /* Summen: je Woche und je Monat */
    font("normal", 11, MUTED);
    pdf.text("Fertigung je Woche (t / h)", tableR - 6, y + SUM_H / 2 + 4, { align: "right" });
    pdf.text("je Monat (ganzer Monat)", tableR - 6, y + SUM_H + SUM_H / 2 + 4, { align: "right" });
    fill([251, 250, 248]); pdf.rect(gx, y, gw, SUM_H, "F");
    fill([243, 242, 239]); pdf.rect(gx, y + SUM_H, gw, SUM_H, "F");
    for (let w = 0; w < nW; w++) {
      const mo = days[w * 7], s = WT[mo] || { t: 0, h: 0 }, x1 = colX(w * 7 + 7);
      font("normal", 11, GRAY); const hT = `${nf(s.h)} h`; pdf.text(hT, x1 - 5, y + SUM_H / 2 + 4, { align: "right" });
      font("bold", 12, DARK); pdf.text(`${nf(s.t)} t`, x1 - 5 - tw(hT) - 7, y + SUM_H / 2 + 4, { align: "right" });
    }
    line(gx, y + SUM_H, W - ML, y + SUM_H, LINE, 0.6);
    mStarts.forEach((i, k) => {
      const e = mEnd(k), key = days[i].slice(0, 7), v = MT[key] || { t: 0, h: 0 }, x0 = colX(i), x1 = colX(e), yy = y + SUM_H + SUM_H / 2 + 4;
      font("normal", 11, GRAY); const hT = `${nf(v.h)} h`;
      const showH = x1 - x0 > 110;
      if (showH) pdf.text(hT, x1 - 5, yy, { align: "right" });
      font("bold", 12, DARK); pdf.text(`${nf(v.t)} t`, x1 - 5 - (showH ? tw(hT) + 7 : 0), yy, { align: "right" });
      if (x1 - x0 > 260) { font("normal", 10, MUTED); pdf.text(`${MONTHS[Number(key.slice(5)) - 1]} gesamt`, x0 + 5, yy); }
      if (i) line(x0, y + SUM_H, x0, y + 2 * SUM_H, WEEK, 1.6);
    });
    const yEnd = y + 2 * SUM_H;
    line(gx, yEnd + 0.3, W - ML, yEnd + 0.3, LINE, 0.6);
    // Wochenlinien (Montag) über Kopf, Zeilen und Wochensummen
    for (let w = 0; w <= nW; w++) line(colX(w * 7), top + 20, colX(w * 7), y + SUM_H, WEEK, 1.6);
    mStarts.forEach((i) => { if (i) line(colX(i), top, colX(i), top + 20, WEEK, 1.6); });
    onTop.forEach((f) => f());

    /* Legende */
    let lx = ML;
    const ly = yEnd + 22;
    const leg = (paint, t) => { paint(lx, ly - 9, 22, 11); font("normal", 12, GRAY); pdf.text(t, lx + 28, ly); lx += 28 + tw(t) + 22; };
    leg((x, yy, w, hh) => { fill(FERT); pdf.roundedRect(x, yy, w, hh, 2, 2, "F"); }, "Fertigung");
    if (K.list("fertigung").some((f) => f.fremd && f.bis >= days[0] && f.von <= end)) leg((x, yy, w, hh) => { fill(FREMD); pdf.rect(x, yy, w, hh, "F"); hatch(x, yy, w, hh, FERT, 4, 0.9); draw(FERT); pdf.setLineWidth(1); pdf.setLineDashPattern([3, 2], 0); pdf.rect(x, yy, w, hh, "S"); pdf.setLineDashPattern([], 0); }, "Fremdfertigung");
    leg((x, yy, w, hh) => { fill(MONT); pdf.roundedRect(x, yy, w, hh, 2, 2, "F"); }, "Montage");
    leg((x, yy, w, hh) => { fill(LIEF); pdf.rect(x, yy, w, hh, "F"); hatch(x, yy, w, hh, MONT, 4, 0.9); draw(MONT); pdf.setLineWidth(1); pdf.setLineDashPattern([3, 2], 0); pdf.rect(x, yy, w, hh, "S"); pdf.setLineDashPattern([], 0); }, "Lieferung");
    leg((x, yy, w, hh) => { fill(FER); pdf.rect(x, yy, w, hh, "F"); }, "Schulferien BW");
    leg((x, yy, w, hh) => { fill(HOL); pdf.rect(x, yy, w, hh, "F"); }, "Feiertag BW");
    leg((x, yy, w, hh) => { fill([243, 242, 239]); pdf.rect(x, yy, w, hh, "F"); hatch(x, yy, w, hh, BU, 4, 0.8); }, "Betriebsurlaub");
    font("normal", 12, GRAY); pdf.text("Zahlen in den Wochenend-Spalten: Fertigung der Woche in t (fett) und h", lx + 10, ly);
  });

  /* ---------- Fußzeile ---------- */
  const total = pdf.getNumberOfPages();
  const created = formatDateTimeDE(new Date());
  const by = creatorName(getAccount());
  for (let n = 1; n <= total; n++) {
    pdf.setPage(n);
    line(ML, FOOT_Y - 12, W - ML, FOOT_Y - 12, LINE, 0.6);
    font("normal", 11, MUTED);
    pdf.text(`Stand ${created}${by ? " · erstellt von " + pdfSafe(by) : ""}`, ML, FOOT_Y);
    pdf.text(`Seite ${n} von ${total}`, W - ML, FOOT_Y, { align: "right" });
  }
  const blob = pdf.output("blob");
  return { blob, filename: `${today()} Terminplanung KW${kwA}-${kwB} ${start.slice(0, 4)}${end.slice(0, 4) !== start.slice(0, 4) ? "-" + end.slice(0, 4) : ""}.pdf` };
}

// zusammenhängende Tage (Index von–bis) im Zeitraum, an denen ok(d) gilt
function segs(von, bis, ok, days) {
  const out = [];
  let cur = null;
  days.forEach((d, i) => {
    const on = d >= von && d <= bis && ok(d);
    if (on) { if (cur) cur[1] = i; else cur = [i, i]; }
    else if (cur) { out.push(cur); cur = null; }
  });
  if (cur) out.push(cur);
  return out;
}
