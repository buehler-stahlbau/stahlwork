/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   PDF-Anlagen zu Doku-Einträgen
   - Prüfen beim Auswählen (lesbar, nicht verschlüsselt, Seitenzahl)
   - Anhängen an das Doku-PDF (eine einzige Datei) mit Stempel „Anlage 1 · Seite 2/5“
   - Wird das Gesamt-PDF zu groß, werden Anlagen verkleinert (Seiten als Bild)
   Bibliotheken (liegen in /vendor, werden erst bei Bedarf geladen):
   pdf-lib (Zusammenfügen, Stempel) und pdf.js von Mozilla (Seiten als Bild, Vorschau)
========================================================= */

export const ANL_MAX_BYTES = 40 * 1024 * 1024; // größere Dateien nimmt die App nicht an

function loadScript(src, ok) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => (ok() ? resolve() : reject(new Error("Bibliothek fehlerhaft")));
    s.onerror = () => { s.remove(); reject(new Error("PDF-Werkzeug konnte nicht geladen werden")); };
    document.head.appendChild(s);
  });
}

let pdfjsPromise = null;
export function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfjsPromise) {
    pdfjsPromise = loadScript("vendor/pdf.min.js", () => !!window.pdfjsLib).then(() => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
      return window.pdfjsLib;
    }).catch((e) => { pdfjsPromise = null; throw new Error("PDF-Anzeige konnte nicht geladen werden"); });
  }
  return pdfjsPromise;
}

let pdfLibPromise = null;
export function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (!pdfLibPromise) {
    pdfLibPromise = loadScript("vendor/pdf-lib.min.js", () => !!window.PDFLib).then(() => window.PDFLib)
      .catch((e) => { pdfLibPromise = null; throw e; });
  }
  return pdfLibPromise;
}

const isPdfFile = (f) => !!f && (/pdf/i.test(f.type || "") || /\.pdf$/i.test(f.name || ""));
export { isPdfFile };

// Gewählte Datei prüfen -> { pages } oder Fehler mit verständlichem Hinweis
export async function inspectPdf(file) {
  if (!file || !file.size) throw new Error("Die Datei ist leer.");
  if (file.size > ANL_MAX_BYTES) throw new Error(`Die PDF ist zu groß (${(file.size / 1048576).toFixed(0)} MB, höchstens ${ANL_MAX_BYTES / 1048576} MB).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (!head.includes("%PDF")) throw new Error("Die Datei ist keine PDF.");
  const L = await loadPdfLib();
  let doc;
  try {
    doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (e && (e.name === "EncryptedPDFError" || /encrypt/i.test(e.message || ""))) {
      throw new Error("Die PDF ist geschützt (verschlüsselt oder mit Passwort) und kann nicht angehängt werden. Tipp: die PDF öffnen und über „Drucken → Als PDF speichern“ eine ungeschützte Fassung erzeugen.");
    }
    throw new Error("Die PDF kann nicht gelesen werden (beschädigt?).");
  }
  const pages = doc.getPageCount();
  if (!pages) throw new Error("Die PDF hat keine Seiten.");
  return { pages };
}

/* ---------- Stempel oben rechts (berücksichtigt gedrehte Seiten) ---------- */
function stamp(L, page, font, text) {
  const size = 8, pad = 3, m = 10;
  const tw = font.widthOfTextAtSize(text, size);
  const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
  const { x: x0, y: y0, width: w, height: hgt } = box;
  const rot = (((page.getRotation().angle || 0) % 360) + 360) % 360;
  // Grundlinien-Start (sx, sy) und Richtungen: ux = Schreibrichtung, uy = „oben“ – beides im Seitenkoordinatensystem
  let sx, sy, ux, uy;
  if (rot === 90) { ux = [0, 1]; uy = [-1, 0]; sx = x0 + m + size; sy = y0 + hgt - m - tw; }
  else if (rot === 180) { ux = [-1, 0]; uy = [0, -1]; sx = x0 + m + tw; sy = y0 + m + size; }
  else if (rot === 270) { ux = [0, -1]; uy = [1, 0]; sx = x0 + w - m - size; sy = y0 + m + tw; }
  else { ux = [1, 0]; uy = [0, 1]; sx = x0 + w - m - tw; sy = y0 + hgt - m - size; }
  const at = (lx, ly) => ({ x: sx + lx * ux[0] + ly * uy[0], y: sy + lx * ux[1] + ly * uy[1] });
  const r = L.degrees(rot);
  const o = at(-pad, -pad - 1.5);
  page.drawRectangle({ x: o.x, y: o.y, width: tw + 2 * pad, height: size + 2 * pad, rotate: r,
    color: L.rgb(1, 1, 1), opacity: 0.92, borderColor: L.rgb(0.79, 0.2, 0.18), borderWidth: 0.6 });
  page.drawText(text, { x: sx, y: sy, size, font, color: L.rgb(0.79, 0.2, 0.18), rotate: r });
}

/* ---------- Anlage als Bilder (verkleinert) ---------- */
const SHRINK = [[150, 0.7], [120, 0.62], [100, 0.55], [85, 0.5], [70, 0.45], [56, 0.4]];
async function rasterize(bytes, dpi, q, onPage) {
  const lib = await loadPdfJs();
  const src = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const out = [];
  try {
    for (let n = 1; n <= src.numPages; n++) {
      onPage && onPage(n, src.numPages);
      const page = await src.getPage(n);
      const base = page.getViewport({ scale: 1 });
      let scale = dpi / 72;
      const maxPx = 2600;
      if (Math.max(base.width, base.height) * scale > maxPx) scale = maxPx / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.floor(vp.width));
      c.height = Math.max(1, Math.floor(vp.height));
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Seite konnte nicht umgewandelt werden"))), "image/jpeg", q));
      c.width = 0; c.height = 0;
      out.push({ jpg: new Uint8Array(await blob.arrayBuffer()), w: base.width, h: base.height });
      page.cleanup();
    }
  } finally { src.destroy(); }
  return out;
}
const rasterBytes = (pages) => pages.reduce((s, p) => s + p.jpg.length + 600, 0);

/* ---------- Anhängen ----------
   items: [{ no, name, blob }] in Anlagen-Reihenfolge
   maxBytes: Obergrenze für das fertige PDF (15 MB) – Anlagen werden so weit wie nötig verkleinert
   Ergebnis: { blob, shrunk: [Nummern der verkleinerten Anlagen], tooBig } */
export async function appendAnlagen(mainBlob, items, { maxBytes, onProgress = () => {} } = {}) {
  if (!items.length) return { blob: mainBlob, shrunk: [], tooBig: false };
  const L = await loadPdfLib();
  onProgress("Anlagen werden angehängt …");
  const srcs = [];
  for (const it of items) srcs.push({ ...it, bytes: new Uint8Array(await it.blob.arrayBuffer()), raster: null });

  // Platz für die Anlagen: Grenze minus Doku-Teil (mit etwas Reserve für den Aufbau der Datei)
  const room = maxBytes ? maxBytes * 0.97 - mainBlob.size : Infinity;
  let sizes = srcs.map((s) => s.bytes.length);
  const sum = () => sizes.reduce((a, b) => a + b, 0);
  let tooBig = false;
  if (sum() > room) {
    // größte Anlagen zuerst verkleinern, nur so weit wie nötig
    const order = srcs.map((s, i) => i).sort((a, b) => srcs[b].bytes.length - srcs[a].bytes.length);
    let fit = false;
    for (let lv = 0; lv < SHRINK.length && !fit; lv++) {
      const [dpi, q] = SHRINK[lv];
      sizes = srcs.map((s) => s.bytes.length);
      for (const s of srcs) s.raster = null;
      for (const i of order) {
        if (sum() <= room) break;
        const s = srcs[i];
        const pages = await rasterize(s.bytes, dpi, q, (n, t) => onProgress(`Anlage ${s.no} wird verkleinert: Seite ${n}/${t} …`));
        const b = rasterBytes(pages);
        if (b < s.bytes.length) { s.raster = pages; sizes[i] = b; }
      }
      fit = sum() <= room;
    }
    tooBig = !fit;
  }

  onProgress("PDF wird zusammengefügt …");
  const out = await L.PDFDocument.load(new Uint8Array(await mainBlob.arrayBuffer()), { updateMetadata: false });
  const font = await out.embedFont(L.StandardFonts.Helvetica);
  for (const s of srcs) {
    if (s.raster) {
      const total = s.raster.length;
      for (let n = 0; n < total; n++) {
        const r = s.raster[n];
        const img = await out.embedJpg(r.jpg);
        const page = out.addPage([r.w, r.h]);
        page.drawImage(img, { x: 0, y: 0, width: r.w, height: r.h });
        stamp(L, page, font, `Anlage ${s.no} · Seite ${n + 1}/${total}`);
      }
    } else {
      const src = await L.PDFDocument.load(s.bytes, { updateMetadata: false });
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach((page, n) => {
        out.addPage(page);
        stamp(L, page, font, `Anlage ${s.no} · Seite ${n + 1}/${copied.length}`);
      });
    }
  }
  const bytes = await out.save({ useObjectStreams: true });
  return { blob: new Blob([bytes], { type: "application/pdf" }), shrunk: srcs.filter((s) => s.raster).map((s) => s.no), tooBig };
}
