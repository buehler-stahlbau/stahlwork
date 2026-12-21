/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Bautagesbericht als PDF (DIN A4 hoch)
   Seite 1: Übersicht aller Berichte im Zeitraum (entfallene Tage als kurze Zeile ohne Nummer),
   danach je Bericht eine Seite mit Wetter, Mitarbeitern, Geräten, Arbeiten, Vorkommnissen und Unterschrift Montage.
========================================================= */
import { isoWeek, shortDate, longDate, wdName, today } from "./plan-core.js";
import { pdfSafe, ensureLogo, logoRatio } from "./pdf.js";
import { formatDateTimeDE, sanitizeName, personName } from "./util.js";
import { creatorName } from "./store.js";
import { getAccount } from "./onedrive.js";
import { userName, nameKnown } from "./pl.js";
import { WX, truppText } from "./bautag.js";
const TRUPP_RE = /^Trupps? /;

const RED = [202, 50, 45], DARK = [40, 40, 38], GRAY = [71, 70, 66], MUTED = [125, 124, 119], LINE = [222, 222, 219];

export async function buildTagPdf({ site, reps, labels, from, to, gesamt = false, place = "" }) {
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("PDF-Bibliothek nicht geladen");
  const logoData = await ensureLogo();
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "pt", format: "a4", orientation: "portrait", compress: true });
  const _text = pdf.text.bind(pdf);
  pdf.text = (t, ...rest) => _text(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const ML = 42, MR = W - 42, FOOT_Y = H - 24, BOTTOM = FOOT_Y - 24;
  const color = (c) => pdf.setTextColor(c[0], c[1], c[2]);
  const fill = (c) => pdf.setFillColor(c[0], c[1], c[2]);
  const draw = (c) => pdf.setDrawColor(c[0], c[1], c[2]);
  const font = (style, size, c = DARK) => { pdf.setFont("helvetica", style); pdf.setFontSize(size); color(c); };
  const hair = (x1, y, x2, c = LINE, w = 0.6) => { draw(c); pdf.setLineWidth(w); pdf.line(x1, y, x2, y); };
  const fit = (txt, maxW) => {
    let t = pdfSafe(txt);
    if (pdf.getTextWidth(t) <= maxW) return t;
    while (t.length > 1 && pdf.getTextWidth(t + "…") > maxW) t = t.slice(0, -1);
    return t.length > 1 ? t + "…" : "";
  };
  const wrap = (txt, maxW) => pdf.splitTextToSize(pdfSafe(txt), maxW);
  const siteName = [site.bv, site.n].filter(Boolean).join(" ") || "Baustelle";
  const kwA = isoWeek(from), kwB = isoWeek(to);
  const span = gesamt ? `Gesamt · ${shortDate(reps[0] ? reps[0].day : from)}${(reps[0] ? reps[0].day : from).slice(0, 4)}–${shortDate(reps.length ? reps[reps.length - 1].day : to)}${(reps.length ? reps[reps.length - 1].day : to).slice(0, 4)}`
    : `KW ${kwA}${kwA !== kwB ? "–" + kwB : ""} · ${shortDate(from)}${from.slice(0, 4) !== to.slice(0, 4) ? from.slice(0, 4) : ""}–${shortDate(to)}${to.slice(0, 4)}`;
  const wxT = (w) => (w && w.w ? `${WX[w.w]}${w.t !== null && w.t !== undefined ? ` ${w.t} °C` : ""}${w.wind ? ", Wind" : ""}${w.frost ? ", Frost" : ""}` : "–");

  function logo(x, top, maxLw, maxLh) {
    if (!logoData) return;
    let lw = maxLw, lh = lw / logoRatio;
    if (lh > maxLh) { lh = maxLh; lw = lh * logoRatio; }
    try { pdf.addImage(logoData, "PNG", x - lw, top, lw, lh); } catch {}
  }
  function header(first, title) {
    if (first) {
      font("normal", 8, MUTED);
      pdf.text(["Friedrich Bühler GmbH & Co. KG", "Daimlerstraße 7+11", "72213 Altensteig"], ML, 36, { lineHeightFactor: 1.35 });
      logo(MR, 24, 130, 34);
      hair(ML, 72, MR);
      fill(RED); pdf.rect(ML, 71, 46, 2, "F");
      font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text("BAUTAGESBERICHTE", ML, 92); pdf.setCharSpace(0);
      font("bold", 15, DARK); pdf.text(fit(siteName, MR - ML), ML, 111);
      font("normal", 9, GRAY); pdf.text(fit([place, span].filter(Boolean).join(" · "), MR - ML), ML, 125);
      return 146;
    }
    font("bold", 7.5, RED); pdf.setCharSpace(1); pdf.text("BAUTAGESBERICHT", ML, 34); pdf.setCharSpace(0);
    font("normal", 8.5, GRAY); pdf.text(fit(siteName, MR - ML - 120), ML, 47);
    logo(MR, 22, 90, 24);
    hair(ML, 56, MR);
    font("bold", 14, DARK); pdf.text(fit(title, MR - ML), ML, 80);
    return 98;
  }

  /* ---------- Übersicht ---------- */
  let y = header(true);
  const cols = [{ t: "Nr.", w: 34 }, { t: "Datum", w: 62 }, { t: "Verfasser", w: 96 }, { t: "Pers.", w: 32 }, { t: "Wetter (vorm. / nachm.)", w: 120 }, { t: "Ausgeführte Arbeiten", w: 0 }];
  cols[5].w = MR - ML - cols.slice(0, 5).reduce((s, c) => s + c.w, 0);
  const th = () => {
    font("bold", 7.5, MUTED);
    let x = ML; for (const c of cols) { pdf.text(c.t, x + 2, y); x += c.w; }
    y += 5; hair(ML, y, MR, LINE, 0.8); y += 12;
  };
  th();
  const who = (r) => (r.by && (nameKnown(r.by) || !r.byName) ? userName(r.by) : personName(r.byName || "")) || "";
  for (const r of reps) {
    if (y > BOTTOM) { pdf.addPage(); y = header(false, "Übersicht (Fortsetzung)"); th(); }
    let x = ML;
    const cell = (txt, i, st = "normal", c = DARK) => { font(st, 8.5, c); pdf.text(fit(txt, cols[i].w - 4), x + 2, y); x += cols[i].w; };
    if (r.entfallen) {
      cell("", 0); cell(`${wdName(r.day)} ${shortDate(r.day)}`, 1, "italic", MUTED); cell(who(r), 2, "italic", MUTED); cell("", 3); cell("", 4);
      cell(`Tag entfallen: ${r.entfallen}${r.entText ? " – " + r.entText : ""}`, 5, "italic", MUTED);
    } else {
      cell(labels[r.id] || r.nr || "", 0, "bold"); cell(`${wdName(r.day)} ${shortDate(r.day)}`, 1); cell(who(r), 2); cell(String(r.pers || ""), 3);
      cell(`${r.vm && r.vm.w ? WX[r.vm.w] : "–"} / ${r.nm && r.nm.w ? WX[r.nm.w] : "–"}`, 4); cell(r.arbeiten.replace(/\s+/g, " "), 5);
    }
    y += 6; hair(ML, y, MR); y += 12;
  }
  if (!reps.length) { font("normal", 9, MUTED); pdf.text("Keine Berichte im Zeitraum.", ML, y); }

  /* ---------- je Bericht eine Seite ---------- */
  for (const r of reps.filter((x) => !x.entfallen)) {
    pdf.addPage();
    y = header(false, `Bericht Nr. ${labels[r.id] || r.nr || "–"} · ${longDate(r.day)}`);
    const block = (label, lines, opt = {}) => {
      font("bold", 7.5, MUTED); pdf.text(label.toUpperCase(), ML, y); y += 12;
      font("normal", 10, DARK);
      for (const ln of lines) {
        if (y > BOTTOM - (opt.reserve || 0)) { pdf.addPage(); y = header(false, `Bericht Nr. ${labels[r.id] || r.nr || "–"} · ${longDate(r.day)} (Fortsetzung)`); font("normal", 10, DARK); }
        pdf.text(ln, ML, y); y += 13.5;
      }
      y += 8;
    };
    const half = (MR - ML) / 2;
    // Kopf: Richtmeister des Tages (alle; ältere Berichte aus der Planung), sonst Trupp; Mitarbeiter, Wetter. Verfasser steht bei der Unterschrift
    const rn = r.rmNames || ((site.slots || []).find((s) => s.d === r.day) || {}).rn || "";
    font("bold", 7.5, MUTED); pdf.text(rn ? "RICHTMEISTER" : "TRUPP", ML, y); pdf.text("ANZAHL MITARBEITER", ML + half, y); y += 12;
    font("normal", 10, DARK); pdf.text(fit(rn || truppText(r.truppName).replace(TRUPP_RE, "") || "–", half - 10), ML, y); pdf.text(String(r.pers || 0), ML + half, y); y += 22;
    font("bold", 7.5, MUTED); pdf.text("WETTER VORMITTAG", ML, y); pdf.text("WETTER NACHMITTAG", ML + half, y); y += 12;
    font("normal", 10, DARK); pdf.text(fit(wxT(r.vm), half - 10), ML, y); pdf.text(fit(wxT(r.nm), half - 10), ML + half, y); y += 22;
    block("Arbeitsgeräte", wrap([...(r.geraete || []), r.geraeteText].filter(Boolean).join(", ") || "–", MR - ML));
    block("Ausgeführte Arbeiten", wrap(r.arbeiten || "–", MR - ML));
    block("Besondere Vorkommnisse", wrap(r.vorkommnisse || "–", MR - ML));
    // Unterschriften
    if (y > BOTTOM - 90) { pdf.addPage(); y = header(false, `Bericht Nr. ${labels[r.id] || r.nr || "–"} · ${longDate(r.day)} (Fortsetzung)`); }
    const sy = Math.max(y + 10, BOTTOM - 80);
    if (r.sig) {
      try { const p = pdf.getImageProperties(r.sig); const sw = Math.min(170, 50 * p.width / p.height), sh = sw * p.height / p.width; pdf.addImage(r.sig, "PNG", ML, sy + 46 - sh, sw, sh); } catch {}
    }
    hair(ML, sy + 50, ML + half - 20, GRAY, 0.6);
    font("normal", 8, MUTED);
    pdf.text(fit(`Unterschrift Montage${who(r) ? " · " + who(r) : ""}`, half - 24), ML, sy + 62);
  }

  /* ---------- Fußzeile ---------- */
  const total = pdf.getNumberOfPages();
  const created = formatDateTimeDE(new Date());
  const by = userName((getAccount() || {}).username) || creatorName(getAccount());
  for (let n = 1; n <= total; n++) {
    pdf.setPage(n);
    hair(ML, FOOT_Y - 9, MR);
    font("normal", 7, MUTED);
    pdf.text(`Stand ${created}${by ? " · erstellt von " + pdfSafe(by) : ""}`, ML, FOOT_Y);
    pdf.text(`Seite ${n} von ${total}`, MR, FOOT_Y, { align: "right" });
  }
  const blob = pdf.output("blob");
  const range = gesamt ? "gesamt" : `KW${kwA}${kwA !== kwB ? "-" + kwB : ""} ${from.slice(0, 4)}`;
  return { blob, filename: sanitizeName(`${site.bv || site.n || "Baustelle"} Bautagesbericht ${range}`) + ".pdf", today: today() };
}
