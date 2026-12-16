/* =========================================================
   BauTer – Auswertung „Auslastung Fertigung“ als PDF (DIN A3 quer)
   Oben das Diagramm wie in der App (Soll-Säulen, Ist-Linie, Anfragen schraffiert, Verschiebung türkis,
   Simulation gestrichelt), darunter die Tabelle je Woche und die einbezogenen Anfragen/Verschiebungen.
========================================================= */
import * as K from "./bauter.js";
import * as A from "./bauter-ausw.js";
import { addDays, mondayOf, isoWeek, shortDate, today } from "./plan-core.js";
import { pdfSafe, ensureLogo, logoRatio } from "./pdf.js";
import { formatDateTimeDE } from "./util.js";
import { creatorName } from "./store.js";
import { getAccount } from "./onedrive.js";

const RED = [202, 50, 45], DARK = [40, 40, 38], GRAY = [71, 70, 66], MUTED = [110, 109, 104], LINE = [222, 222, 219];
// gleiche Farben wie in der App (index.html, .aw-*)
const SOLL = [214, 213, 209], ANF = [214, 162, 28], ANF_BG = [252, 238, 214], VER = [42, 140, 130], VER_TX = [31, 107, 99], OVER = [160, 35, 30], OK = [46, 125, 50];
const MON = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const nf = (n) => Math.round(Number(n) || 0).toLocaleString("de-DE");
const fk1 = (x) => Number(x || 0).toFixed(1).replace(".", ",");
const sg = (v) => (Math.round(v) ? (v > 0 ? "+" : "") + nf(v) : "–");

export async function buildAuswPdf({ start: from, weeks = 25, unit = "h", anf: withAnf = true, ver: withVer = true, bvText = (bv) => bv }) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF-Bibliothek nicht geladen");
  const logoData = await ensureLogo();
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a3", orientation: "landscape", compress: true });
  const _text = pdf.text.bind(pdf);
  pdf.text = (t, ...rest) => _text(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const ML = 34, FOOT_Y = H - 20;
  const color = (c) => pdf.setTextColor(c[0], c[1], c[2]);
  const fill = (c) => pdf.setFillColor(c[0], c[1], c[2]);
  const draw = (c) => pdf.setDrawColor(c[0], c[1], c[2]);
  const font = (style, size, c = DARK) => { pdf.setFont("helvetica", style); pdf.setFontSize(size); color(c); };
  const line = (x1, y1, x2, y2, c = LINE, w = 0.6) => { draw(c); pdf.setLineWidth(w); pdf.line(x1, y1, x2, y2); };
  const fit = (txt, maxW) => {
    let t = pdfSafe(txt);
    if (pdf.getTextWidth(t) <= maxW) return t;
    while (t.length > 1 && pdf.getTextWidth(t + "…") > maxW) t = t.slice(0, -1);
    return t + "…";
  };
  const path = (pts) => { pdf.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) pdf.lineTo(p[0], p[1]); pdf.close(); };
  const alpha = (a) => pdf.setGState(new pdf.GState({ opacity: a, "stroke-opacity": a }));
  // schraffiert (45°) innerhalb eines Vielecks
  const hatchPoly = (pts, c, step = 5, lw = 1) => {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), hh = y1 - y0;
    pdf.saveGraphicsState();
    path(pts); pdf.clip(); pdf.discardPath();
    fill(ANF_BG); pdf.rect(x0, y0, x1 - x0, hh, "F");
    draw(c); pdf.setLineWidth(lw);
    for (let k = -hh; k < x1 - x0; k += step) pdf.line(x0 + k, y1, x0 + k + hh, y0);
    pdf.restoreGraphicsState();
  };

  const startMo = mondayOf(from || today());
  const n = Math.max(4, Math.min(32, weeks));
  const all = A.series(startMo, n, { anf: withAnf, ver: withVer });
  const last = all[n - 1].mo, end = addDays(last, 6);
  const v = (o) => (unit === "t" ? o.t : o.h), sv = (s) => (unit === "t" ? s.t : s.h);
  const soll = all.map((w) => sv(w.soll)), ist = all.map((w) => v(w.ist)), anf = all.map((w) => v(w.anf)), ver = all.map((w) => v(w.ver));
  const ia = ist.map((x, i) => x + anf[i]), tot = ia.map((x, i) => x + ver[i]);
  const anfs = withAnf ? A.list("anfragen").filter((a) => a.on && a.von && a.bis).sort((a, b) => a.von.localeCompare(b.von)) : [];
  const vers = withVer ? A.list("verschiebung").filter((x) => x.on && x.wo).sort((a, b) => a.bvNumber.localeCompare(b.bvNumber)) : [];
  const sim = anf.some((x) => Math.round(x)) || ver.some((x) => Math.round(x));
  const U = unit === "t" ? "t" : "h";

  /* ---------- Kopf ---------- */
  font("normal", 10, MUTED);
  pdf.text(["Friedrich Bühler GmbH & Co. KG", "Daimlerstraße 7+11", "72213 Altensteig"], ML, 34, { lineHeightFactor: 1.3 });
  if (logoData) { let lw = 160, lh = lw / logoRatio; if (lh > 38) { lh = 38; lw = lh * logoRatio; } try { pdf.addImage(logoData, "PNG", W - ML - lw, 22, lw, lh); } catch {} }
  line(ML, 76, W - ML, 76, LINE, 0.8); fill(RED); pdf.rect(ML, 75, 56, 2, "F");
  font("bold", 10, RED); pdf.setCharSpace(1.2); pdf.text("AUSLASTUNG FERTIGUNG", ML, 96); pdf.setCharSpace(0);
  font("bold", 20, DARK); pdf.text(`KW ${isoWeek(startMo)}–${isoWeek(last)} · ${shortDate(startMo)}${startMo.slice(0, 4)}–${shortDate(end)}${end.slice(0, 4)} · ${unit === "t" ? "Tonnage" : "Stunden"}`, ML, 120);

  /* ---------- Legende ---------- */
  let lx = ML; const ly = 142;
  const leg = (sw, label) => { sw(lx, ly - 8, 16, 10); font("normal", 9, GRAY); pdf.text(label, lx + 21, ly); lx += 21 + pdf.getTextWidth(label) + 18; };
  leg((x, y, w, hh) => { fill(SOLL); pdf.rect(x, y, w, hh, "F"); }, "Soll");
  leg((x, y, w, hh) => line(x, y + hh / 2, x + w, y + hh / 2, DARK, 1.8), "Ist");
  if (withAnf) leg((x, y, w, hh) => hatchPoly([[x, y], [x + w, y], [x + w, y + hh], [x, y + hh]], ANF, 3.5, 0.9), "Anfragen");
  if (withVer) leg((x, y, w, hh) => { alpha(0.33); fill(VER); pdf.rect(x, y, w, hh, "F"); alpha(1); }, "Verschiebung");
  if (withAnf || withVer) leg((x, y, w, hh) => { draw(DARK); pdf.setLineWidth(1.3); pdf.setLineDashPattern([3.5, 2.5], 0); pdf.line(x, y + hh / 2, x + w, y + hh / 2); pdf.setLineDashPattern([], 0); }, "Simulation");
  if (unit === "t") { font("normal", 9, MUTED); pdf.text(`Soll in Tonnage: ${nf(A.sollStd() / K.FK_DEFAULT)} t je Woche (${nf(A.sollStd())} h ÷ ${fk1(K.FK_DEFAULT)}), Kürzung wie bei den Stunden`, W - ML, ly, { align: "right" }); }

  /* ---------- Diagramm ---------- */
  const LABW = 92; // Beschriftungsspalte (Tabelle) = linker Rand des Diagramms
  const gx = ML + LABW, gw = W - ML - gx, step = gw / n, cx = (i) => gx + i * step + step / 2;
  // Diagrammhöhe: füllt die Seite über Tabelle und Listen
  const RH = 15, nRows = 5 + (withAnf ? 1 : 0) + (withVer ? 1 : 0);
  const listH = withAnf || withVer ? 14 + Math.max(1, withAnf ? anfs.length : 0, withVer ? vers.length : 0) * 13 + 4 : 0;
  const CT = 166, CH = Math.max(240, Math.min(440, FOOT_Y - 24 - listH - 22 - nRows * RH - 8 - CT)), CB = CT + CH;
  const max = Math.max(1, ...soll, ...ist, ...tot);
  const st = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000].find((s) => max / s <= 7) || 10000;
  const ymax = Math.ceil((max * 1.05) / st) * st;
  const y = (x) => CB - (Math.max(0, x) / ymax) * CH;
  for (let g = 0; g <= ymax; g += st) { line(gx, y(g), W - ML, y(g), LINE, 0.5); font("normal", 8, MUTED); pdf.text(nf(g), gx - 6, y(g) + 3, { align: "right" }); }
  font("normal", 8, MUTED); pdf.text(U, gx - 6, CT - 11, { align: "right" });
  all.forEach((w, i) => {
    const bw = step * 0.62, top = y(soll[i]);
    fill(SOLL); pdf.roundedRect(gx + i * step + (step - bw) / 2, top, bw, CB - top, 1.5, 1.5, "F");
  });
  const band = (lo, hi, kind) => {
    if (!hi.some((x, i) => Math.round(x) !== Math.round(lo[i]))) return;
    const pts = [...hi.map((x, i) => [cx(i), y(x)]), ...lo.map((x, i) => [cx(i), y(x)]).reverse()];
    if (kind === "anf") hatchPoly(pts, ANF, 5, 1.1);
    else { alpha(0.33); fill(VER); path(pts); pdf.fill(); alpha(1); }
  };
  band(ist, ia, "anf"); band(ia, tot, "ver");
  const poly = (vs, dash) => {
    draw(DARK); pdf.setLineWidth(dash ? 1.4 : 1.9); pdf.setLineJoin("round");
    if (dash) pdf.setLineDashPattern([4, 3], 0);
    for (let i = 1; i < vs.length; i++) pdf.line(cx(i - 1), y(vs[i - 1]), cx(i), y(vs[i]));
    pdf.setLineDashPattern([], 0);
  };
  if (sim) poly(tot, true);
  poly(ist, false);
  fill(DARK); ist.forEach((x, i) => pdf.circle(cx(i), y(x), 1.8, "F"));
  line(gx, CB, W - ML, CB, GRAY, 0.8);

  /* ---------- Tabelle je Woche ---------- */
  let ty = CB + 8;
  const rows = [
    { l: "KW", f: (w, i) => String(isoWeek(w.mo)), b: true },
    { l: "", f: (w, i) => (!i || w.mo.slice(5, 7) !== all[i - 1].mo.slice(5, 7) ? MON[Number(w.mo.slice(5, 7)) - 1] : ""), c: MUTED, small: true },
    { l: `Soll (${U})`, f: (w, i) => nf(soll[i]) + (w.soll.hand ? "*" : "") },
    { l: `Ist (${U})`, f: (w, i) => nf(ist[i]) },
    ...(withAnf ? [{ l: "Anfragen", f: (w, i) => sg(anf[i]), c: [138, 106, 14] }] : []),
    ...(withVer ? [{ l: "Verschiebung", f: (w, i) => sg(ver[i]), c: VER_TX }] : []),
    { l: "Differenz", f: (w, i) => { const d = tot[i] - soll[i]; return (d > 0 ? "+" : "") + nf(d); }, diff: true },
  ];
  rows.forEach((r, ri) => {
    const yy = ty + ri * RH;
    if (ri >= 2) line(ML, yy - 10.5, W - ML, yy - 10.5, LINE, 0.4);
    font("bold", 8.5, r.c || GRAY); pdf.text(r.l, ML, yy);
    all.forEach((w, i) => {
      const t = r.f(w, i); if (!t) return;
      if (r.diff) { const d = tot[i] - soll[i]; font("bold", 8.5, d > 0 ? OVER : OK); }
      else font(r.b ? "bold" : "normal", r.small ? 7.5 : 8.5, r.c || DARK);
      pdf.text(t, cx(i), yy, { align: "center" });
    });
  });
  ty += rows.length * RH;
  font("normal", 8, MUTED);
  const nHand = all.filter((w) => w.soll.hand).length;
  pdf.text(`Soll automatisch: ${nf(A.sollStd())} h je Woche, Feiertag/Betriebsurlaub −20 % je Tag, Brückentag −10 %, Ferientag −3 %${nHand ? " · * von Hand festgelegt" : ""}`, ML, ty + 2);
  ty += 22;

  /* ---------- Einbezogene Anfragen / Verschiebungen ---------- */
  const colW = (W - 2 * ML - 24) / 2;
  const list = (x, title, items, sub) => {
    let yy = ty;
    font("bold", 10, DARK); pdf.text(title, x, yy); font("normal", 8.5, MUTED); pdf.text(sub, x + pdf.getTextWidth(title) + 18, yy);
    yy += 14;
    if (!items.length) { font("normal", 9, MUTED); pdf.text("keine", x, yy); return; }
    for (const [a, b] of items) {
      if (yy > FOOT_Y - 20) { font("normal", 8.5, MUTED); pdf.text("…", x, yy); return; }
      font("bold", 9, DARK); const ta = fit(a, colW * 0.42); pdf.text(ta, x, yy);
      font("normal", 9, GRAY); pdf.text(fit(b, colW * 0.56), x + colW * 0.44, yy);
      yy += 13;
    }
  };
  const kw = (a, b) => (isoWeek(a) === isoWeek(b) ? `KW ${isoWeek(a)}` : `KW ${isoWeek(a)}–${isoWeek(b)}`);
  if (withAnf) list(ML, "Anfragen", anfs.map((a) => [a.name || "Anfrage", `${nf(a.t)} t × ${fk1(a.fk)} = ${nf(a.t * a.fk)} h · ${shortDate(a.von)}–${shortDate(a.bis)}`]), "nicht beauftragt");
  if (withVer) list(withAnf ? ML + colW + 24 : ML, "Verschiebung", vers.map((x) => {
    const fs = A.sectionsFor(x);
    if (!fs.length) return [bvText(x.bvNumber), "nicht mehr in der Planung"];
    const a = fs.reduce((m, f) => (f.von < m ? f.von : m), fs[0].von), b = fs.reduce((m, f) => (f.bis > m ? f.bis : m), fs[0].bis);
    const secs = K.sectionsOf(x.bvNumber);
    const what = x.fid ? `Abschnitt ${secs.findIndex((f) => f.id === x.fid) + 1}` : secs.length > 1 ? "alle Abschnitte" : "Fertigung";
    return [bvText(x.bvNumber), `${what} · ${nf(fs.reduce((s, f) => s + f.t, 0))} t · ${kw(a, b)} → ${kw(addDays(a, x.wo * 7), addDays(b, x.wo * 7))} (${x.wo > 0 ? "+" : "−"}${Math.abs(x.wo)} Wo.)`];
  }), "nur Simulation");

  /* ---------- Fußzeile ---------- */
  const by = creatorName(getAccount());
  line(ML, FOOT_Y - 11, W - ML, FOOT_Y - 11, LINE, 0.6);
  font("normal", 8, MUTED);
  pdf.text(`Stand ${formatDateTimeDE(new Date())}${by ? " · erstellt von " + pdfSafe(by) : ""} · DIN A3 quer`, ML, FOOT_Y);
  pdf.text("Seite 1 von 1", W - ML, FOOT_Y, { align: "right" });
  const blob = pdf.output("blob");
  return { blob, filename: `${today()} Auslastung Fertigung KW${isoWeek(startMo)}-${isoWeek(last)} ${startMo.slice(0, 4)}${end.slice(0, 4) !== startMo.slice(0, 4) ? "-" + end.slice(0, 4) : ""}.pdf` };
}
