/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Markieren: Fotos und PDF-Anlagen (Vollbild-Editor)
   - Stift (4 Farben, 3 Stärken), Textfeld, Radiergummi (ganze Markierungen), Rückgängig, Alle löschen
   - Ein Finger zeichnet, zwei Finger verschieben/zoomen (PC: Mausrad zoomt, mittlere/rechte Taste verschiebt)
   - Das Original bleibt unverändert. Markierungen sind eine eigene Ebene (Vektoren),
     Koordinaten 0…10000 bezogen auf Breite/Höhe der Seite bzw. des Fotos (so wie angezeigt).
   Formen:  Strich { t:"s", c:"#rrggbb", w:Anteil der langen Seite, p:[x,y,x,y,…] }
            Text   { t:"t", c, s:Schriftgröße (Anteil der langen Seite), x, y (links oben), v:"Text" }
========================================================= */
import { loadPdfJs, loadPdfLib } from "./anlage.js";

export const COLORS = [
  { c: "#e0261b", n: "Rot" },
  { c: "#39d353", n: "Grün" },
  { c: "#111111", n: "Schwarz" },
  { c: "#ffffff", n: "Weiß" },
];
const SIZES = [{ f: 0.004, t: 0.018, n: "fein" }, { f: 0.008, t: 0.028, n: "mittel" }, { f: 0.016, t: 0.042, n: "dick" }];
const N = 10000; // Koordinaten-Raster
const MAX_DIM = 2600; // Zeichenfläche Foto (lange Seite)
const PDF_DIM = 2200; // Zeichenfläche PDF-Seite (lange Seite)
const ZMAX = 8;

// Zeichen, die die PDF-Schrift nicht kennt, gleich beim Eingeben ersetzen (Anzeige = PDF)
const SUB = { "≥": ">=", "≤": "<=", "≠": "!=", "→": "->", "←": "<-", "⌀": "Ø", "∅": "Ø", "✓": "OK", "✔": "OK", "−": "-", "″": '"', "′": "'" };
const subst = (s) => Array.from(String(s)).map((ch) => SUB[ch] || ch).join("");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isWhite = (c) => /^#?f{3}(f{3})?$/i.test(String(c || ""));
const hexRgb = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(c || "")); const n = m ? parseInt(m[1], 16) : 0xe0261b; return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };

/* ---------- Daten ---------- */
// Markierungen einer Anlage: { "0":[…], "3":[…] } (Seitenindex) – leere Seiten fallen weg
export function cleanMarks(list) {
  return (Array.isArray(list) ? list : []).filter((it) => it && ((it.t === "s" && Array.isArray(it.p) && it.p.length >= 2) || (it.t === "t" && String(it.v || "").trim())));
}
export function pageMarksOf(mk, pages) {
  const out = [];
  for (let i = 0; i < pages; i++) out.push(cleanMarks(mk && mk[String(i)]));
  return out;
}
export function packPageMarks(arr) {
  const o = {};
  arr.forEach((l, i) => { const c = cleanMarks(l); if (c.length) o[String(i)] = c; });
  return Object.keys(o).length ? o : null;
}
export function hasMarks(mk) {
  if (!mk) return false;
  if (Array.isArray(mk)) return cleanMarks(mk).length > 0;
  return Object.values(mk).some((l) => cleanMarks(l).length > 0);
}

/* ---------- Zeichnen (Canvas) ---------- */
function textLayout(ctx, it, W, H) {
  const L = Math.max(W, H);
  const fs = Math.max(6, (it.s || SIZES[1].t) * L);
  const pad = fs * 0.35, lh = fs * 1.2;
  const lines = String(it.v || "").split("\n");
  ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
  const tw = Math.max(fs * 0.5, ...lines.map((l) => ctx.measureText(l).width));
  const x = (it.x / N) * W, y = (it.y / N) * H;
  return { x, y, w: tw + 2 * pad, h: lines.length * lh + 2 * pad, fs, pad, lh, lines };
}
export function drawMarks(ctx, items, W, H) {
  const L = Math.max(W, H);
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const it of items || []) {
    if (it.t === "s") {
      const p = it.p, lw = Math.max(1.5, (it.w || SIZES[1].f) * L);
      ctx.strokeStyle = it.c; ctx.fillStyle = it.c; ctx.lineWidth = lw;
      if (p.length <= 2) { ctx.beginPath(); ctx.arc((p[0] / N) * W, (p[1] / N) * H, lw / 2, 0, Math.PI * 2); ctx.fill(); continue; }
      ctx.beginPath(); ctx.moveTo((p[0] / N) * W, (p[1] / N) * H);
      for (let k = 2; k < p.length; k += 2) ctx.lineTo((p[k] / N) * W, (p[k + 1] / N) * H);
      ctx.stroke();
    } else if (it.t === "t") {
      const b = textLayout(ctx, it, W, H), dark = isWhite(it.c);
      ctx.fillStyle = dark ? "rgba(17,17,17,.85)" : "rgba(255,255,255,.9)";
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.lineWidth = Math.max(1, b.fs * 0.08); ctx.strokeStyle = it.c;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = it.c; ctx.textBaseline = "alphabetic";
      b.lines.forEach((l, i) => ctx.fillText(l, b.x + b.pad, b.y + b.pad + b.fs * 0.9 + i * b.lh));
    }
  }
  ctx.restore();
}

// Foto + Markierungen -> JPG (volle Auflösung des Fotos)
export async function flattenPhoto(blob, items) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("Foto konnte nicht gelesen werden")); im.src = url; });
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, W, H);
    drawMarks(ctx, items, W, H);
    const out = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("JPEG konnte nicht erzeugt werden"))), "image/jpeg", 0.9));
    c.width = 0; c.height = 0;
    return out;
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- PDF: Markierungen als Vektoren auf die Seiten (Text bleibt scharf) ---------- */
export async function markPdf(bytes, mk) {
  if (!hasMarks(mk)) return bytes;
  const L = await loadPdfLib();
  const doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(L.StandardFonts.HelveticaBold);
  const okChar = new Map();
  const safe = (s) => Array.from(subst(s)).map((ch) => {
    if (!okChar.has(ch)) { try { font.encodeText(ch); okChar.set(ch, true); } catch { okChar.set(ch, false); } }
    return okChar.get(ch) ? ch : "?";
  }).join("");
  const pages = doc.getPages();
  for (const [k, list] of Object.entries(mk)) {
    const page = pages[+k];
    const items = cleanMarks(list);
    if (!page || !items.length) continue;
    const box = page.getCropBox ? page.getCropBox() : page.getMediaBox();
    const { x: x0, y: y0, width: w, height: h } = box;
    const rot = (((page.getRotation().angle || 0) % 360) + 360) % 360;
    const DW = rot === 90 || rot === 270 ? h : w, DH = rot === 90 || rot === 270 ? w : h, LL = Math.max(DW, DH);
    // Anzeige-Koordinaten (Punkte, y nach unten) -> Seitenkoordinaten
    const m = rot === 90 ? [0, 1, 1, 0, x0, y0] : rot === 180 ? [-1, 0, 0, 1, x0 + w, y0] : rot === 270 ? [0, -1, -1, 0, x0 + w, y0 + h] : [1, 0, 0, -1, x0, y0 + h];
    page.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(...m));
    for (const it of items) {
      const [r, g, b] = hexRgb(it.c);
      if (it.t === "s") {
        const p = it.p, lw = Math.max(0.3, (it.w || SIZES[1].f) * LL);
        const X = (i) => (p[i] / N) * DW, Y = (i) => (p[i + 1] / N) * DH;
        const ops = [L.pushGraphicsState(), L.setLineWidth(lw), L.setStrokingRgbColor(r, g, b), L.setLineCap(L.LineCapStyle.Round), L.setLineJoin(L.LineJoinStyle.Round), L.moveTo(X(0), Y(0))];
        if (p.length <= 2) ops.push(L.lineTo(X(0) + 0.01, Y(0)));
        for (let i = 2; i < p.length; i += 2) ops.push(L.lineTo(X(i), Y(i)));
        ops.push(L.stroke(), L.popGraphicsState());
        page.pushOperators(...ops);
      } else {
        const fs = Math.max(3, (it.s || SIZES[1].t) * LL), pad = fs * 0.35, lh = fs * 1.2;
        const lines = safe(it.v).split("\n");
        const tw = Math.max(fs * 0.5, ...lines.map((l) => font.widthOfTextAtSize(l, fs)));
        const bx = (it.x / N) * DW, by = (it.y / N) * DH, bw = tw + 2 * pad, bh = lines.length * lh + 2 * pad;
        const dark = isWhite(it.c);
        page.drawRectangle({ x: bx, y: by, width: bw, height: bh, color: dark ? L.rgb(0.07, 0.07, 0.07) : L.rgb(1, 1, 1), opacity: dark ? 0.85 : 0.9,
          borderColor: L.rgb(r, g, b), borderWidth: Math.max(0.3, fs * 0.08) });
        lines.forEach((l, i) => {
          // Text in Leserichtung: y-Achse für die Schrift wieder umdrehen
          page.pushOperators(L.pushGraphicsState(), L.concatTransformationMatrix(1, 0, 0, -1, bx + pad, by + pad + fs * 0.9 + i * lh));
          page.drawText(l, { x: 0, y: 0, size: fs, font, color: L.rgb(r, g, b) });
          page.pushOperators(L.popGraphicsState());
        });
      }
    }
    page.pushOperators(L.popGraphicsState());
  }
  return await doc.save({ useObjectStreams: true });
}

/* ---------- Editor ----------
   pages: Anzahl; loadPage(i, canvas) zeichnet Seite i in canvas (setzt Breite/Höhe)
   marks: [[…], […]] je Seite. Ergebnis: neue Markierungen je Seite oder null (abgebrochen/unverändert) */
const ICO = {
  eraser: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 20h13"/><path d="M4.5 14.5l9-9a2 2 0 0 1 2.8 0l3.2 3.2a2 2 0 0 1 0 2.8L11 20H8z"/><path d="M9 10l5.5 5.5"/></svg>',
  text: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6V4h14v2"/><path d="M12 4v16"/><path d="M9 20h6"/></svg>',
  undo: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
  trash: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/></svg>',
  fit: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

export function editMarks({ pages = 1, loadPage, marks = [] }) {
  return new Promise((resolve) => {
    const multi = pages > 1;
    const cur = []; for (let i = 0; i < pages; i++) cur.push(cleanMarks(marks[i]).map((x) => JSON.parse(JSON.stringify(x))));
    const startJson = JSON.stringify(cur);
    const undo = cur.map(() => []);
    let pg = 0, W = 1, H = 1;

    const wrap = document.createElement("div");
    wrap.className = "draw-modal" + (multi ? " has-pages" : "");
    wrap.innerHTML = `
      <div class="draw-tools">
        ${COLORS.map((x, i) => `<button type="button" class="draw-col ${i === 0 ? "on" : ""}" data-c="${x.c}" title="${x.n}" aria-label="Stift ${x.n}" style="--c:${x.c}"></button>`).join("")}
        <button type="button" class="draw-tool draw-text" title="Text (an die Stelle tippen)" aria-label="Text">${ICO.text}</button>
        <button type="button" class="draw-tool draw-eraser" title="Radiergummi (entfernt einzelne Markierungen)" aria-label="Radiergummi">${ICO.eraser}</button>
        <span class="draw-sep"></span>
        ${SIZES.map((x, i) => `<button type="button" class="draw-size ${i === 1 ? "on" : ""}" data-s="${i}" title="${x.n}" aria-label="Größe ${x.n}"><i style="--d:${4 + i * 4}px"></i></button>`).join("")}
      </div>
      <div class="draw-acts"><span class="draw-hist"><button type="button" class="draw-tool draw-undo" title="Rückgängig" aria-label="Rückgängig" disabled>${ICO.undo}</button><button type="button" class="draw-tool draw-clear" title="Alle Markierungen löschen" aria-label="Alle Markierungen löschen">${ICO.trash}</button></span><button type="button" class="secondary draw-cancel">Abbrechen</button><button type="button" class="primary draw-save">Speichern</button></div>
      <div class="draw-stage"><div class="draw-canvas"><canvas class="base"></canvas><canvas class="ink"></canvas></div>
        <button type="button" class="draw-fit" hidden title="Ganze Seite zeigen" aria-label="Ganze Seite zeigen">${ICO.fit}</button>
        <div class="draw-busy" hidden>Seite wird geladen …</div></div>
      ${multi ? `<div class="draw-pages"><button type="button" class="draw-prev" aria-label="Vorige Seite">‹</button><span class="draw-pno"></span><button type="button" class="draw-next" aria-label="Nächste Seite">›</button></div>` : ""}`;
    document.body.appendChild(wrap);
    document.body.classList.add("modal-open");
    const $ = (s) => wrap.querySelector(s);
    const base = $("canvas.base"), cv = $("canvas.ink"), ctx = cv.getContext("2d");
    const stage = $(".draw-stage"), box = $(".draw-canvas"), fitBtn = $(".draw-fit"), undoBtn = $(".draw-undo");

    /* --- Ansicht: einpassen, zoomen, verschieben --- */
    let fitW = 1, fitH = 1, z = 1, tx = 0, ty = 0;
    const apply = () => {
      const r = stage.getBoundingClientRect(), cw = fitW * z, ch = fitH * z;
      tx = cw <= r.width ? (r.width - cw) / 2 : clamp(tx, r.width - cw, 0);
      ty = ch <= r.height ? (r.height - ch) / 2 : clamp(ty, r.height - ch, 0);
      box.style.transform = `translate(${tx}px,${ty}px) scale(${z})`;
      fitBtn.hidden = z <= 1.01;
    };
    const fit = () => {
      const r = stage.getBoundingClientRect();
      const k = Math.min(r.width / W, r.height / H);
      fitW = Math.max(1, Math.floor(W * k)); fitH = Math.max(1, Math.floor(H * k));
      box.style.width = `${fitW}px`; box.style.height = `${fitH}px`;
      z = 1; apply();
    };
    const zoomAt = (cx, cy, f) => {
      const r = stage.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
      const nz = clamp(z * f, 1, ZMAX);
      tx = px - (px - tx) * (nz / z); ty = py - (py - ty) * (nz / z); z = nz; apply();
    };
    fitBtn.onclick = () => { z = 1; apply(); };
    const onResize = () => fit();
    window.addEventListener("resize", onResize);

    /* --- Werkzeuge --- */
    let color = COLORS[0].c, sizeI = 1, tool = "pen";
    const setTool = (t, btn) => { tool = t; wrap.querySelectorAll(".draw-col, .draw-text, .draw-eraser").forEach((x) => x.classList.toggle("on", x === btn)); cv.style.cursor = t === "text" ? "text" : "crosshair"; };
    wrap.querySelectorAll(".draw-col").forEach((b) => { b.onclick = () => { color = b.dataset.c; setTool("pen", b); }; });
    $(".draw-text").onclick = (e) => setTool("text", e.currentTarget);
    $(".draw-eraser").onclick = (e) => setTool("erase", e.currentTarget);
    wrap.querySelectorAll(".draw-size").forEach((b) => { b.onclick = () => { sizeI = +b.dataset.s; wrap.querySelectorAll(".draw-size").forEach((x) => x.classList.toggle("on", x === b)); }; });

    const items = () => cur[pg];
    const redraw = () => { ctx.clearRect(0, 0, W, H); drawMarks(ctx, items(), W, H); };
    const snap = () => { const u = undo[pg]; u.push(JSON.stringify(items())); if (u.length > 40) u.shift(); undoBtn.disabled = false; };
    const syncUndo = () => { undoBtn.disabled = !undo[pg].length; };
    undoBtn.onclick = () => { const s = undo[pg].pop(); if (s != null) { cur[pg] = JSON.parse(s); redraw(); } syncUndo(); };

    /* --- Seiten --- */
    let loading = 0;
    const showPage = async (i) => {
      pg = i;
      const my = ++loading;
      $(".draw-busy").hidden = false;
      try { await loadPage(i, base); } catch (e) { console.warn(e); }
      if (my !== loading) return;
      $(".draw-busy").hidden = true;
      W = base.width || 1; H = base.height || 1;
      cv.width = W; cv.height = H;
      fit(); redraw(); syncUndo();
      if (multi) {
        $(".draw-pno").textContent = `Seite ${i + 1} von ${pages}`;
        $(".draw-prev").disabled = i === 0; $(".draw-next").disabled = i === pages - 1;
      }
    };
    if (multi) {
      $(".draw-prev").onclick = () => { if (pg > 0 && $(".draw-busy").hidden) showPage(pg - 1); };
      $(".draw-next").onclick = () => { if (pg < pages - 1 && $(".draw-busy").hidden) showPage(pg + 1); };
    }

    /* --- Alle löschen --- */
    const ask = (html, buttons) => new Promise((res) => {
      const a = document.createElement("div");
      a.className = "draw-ask";
      a.innerHTML = `<div class="draw-ask-box"><p>${html}</p><div class="draw-ask-btns">${buttons.map((b, i) => `<button type="button" class="${b.cls || "secondary"}" data-i="${i}">${b.t}</button>`).join("")}</div></div>`;
      wrap.appendChild(a);
      a.onclick = (e) => { const b = e.target.closest("button[data-i]"); if (!b && e.target !== a) return; a.remove(); res(b ? buttons[+b.dataset.i].v : null); };
    });
    $(".draw-clear").onclick = async () => {
      const any = cur.some((l) => l.length);
      if (!any) return;
      let which;
      if (!multi) which = await ask("Alle Markierungen löschen?", [{ t: "Abbrechen" }, { t: "Löschen", v: "page", cls: "danger" }]);
      else which = await ask("Markierungen löschen:", [{ t: "Abbrechen" }, { t: "Diese Seite", v: "page", cls: "danger" }, { t: "Alle Seiten", v: "all", cls: "danger" }]);
      if (which === "page") { if (items().length) { snap(); cur[pg] = []; } }
      else if (which === "all") { cur.forEach((l, i) => { if (l.length) { undo[i].push(JSON.stringify(l)); cur[i] = []; } }); }
      else return;
      redraw(); syncUndo();
    };

    /* --- Text eingeben --- */
    let textOpen = false;
    const editText = (it) => new Promise((res) => {
      textOpen = true;
      const t = document.createElement("div");
      t.className = "draw-ask draw-textask";
      t.innerHTML = `<div class="draw-ask-box"><textarea rows="3" maxlength="400" placeholder="Text"></textarea><div class="draw-ask-btns">
        ${it ? '<button type="button" class="danger" data-v="del">Entfernen</button>' : ""}<button type="button" class="secondary" data-v="x">Abbrechen</button><button type="button" class="primary" data-v="ok">OK</button></div></div>`;
      wrap.appendChild(t);
      const ta = t.querySelector("textarea");
      ta.value = it ? it.v : "";
      setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 30);
      const done = (v) => { t.remove(); textOpen = false; res(v); };
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); done(ta.value); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
      });
      t.querySelectorAll("button[data-v]").forEach((b) => { b.onclick = () => done(b.dataset.v === "ok" ? ta.value : b.dataset.v === "del" ? "" : null); });
    });
    const placeText = async (it, nx, ny) => {
      const v = await editText(it);
      if (v === null) return;
      const txt = subst(v).replace(/\r/g, "").replace(/\s+$/g, "");
      if (it) {
        const idx = items().indexOf(it);
        if (idx < 0) return;
        if (!txt.trim()) { snap(); items().splice(idx, 1); }
        else if (txt !== it.v) { snap(); it.v = txt; }
      } else if (txt.trim()) {
        snap();
        items().push({ t: "t", c: color, s: SIZES[sizeI].t, x: Math.round(nx), y: Math.round(ny), v: txt });
      }
      redraw();
    };

    /* --- Treffer (Radiergummi, Text) --- */
    const hitText = (x, y, m = 0) => {
      for (let k = items().length - 1; k >= 0; k--) {
        const it = items()[k];
        if (it.t !== "t") continue;
        const b = textLayout(ctx, it, W, H);
        if (x >= b.x - m && x <= b.x + b.w + m && y >= b.y - m && y <= b.y + b.h + m) return it;
      }
      return null;
    };
    const segDist = (px, py, ax, ay, bx, by) => {
      const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
      const t = l ? clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1) : 0;
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    const hits = (it, x, y, r) => {
      if (it.t === "t") { const b = textLayout(ctx, it, W, H); return x >= b.x - r && x <= b.x + b.w + r && y >= b.y - r && y <= b.y + b.h + r; }
      const p = it.p, lw = (it.w || 0) * Math.max(W, H) / 2 + r;
      if (p.length <= 2) return Math.hypot(x - (p[0] / N) * W, y - (p[1] / N) * H) <= lw;
      for (let k = 2; k < p.length; k += 2) if (segDist(x, y, (p[k - 2] / N) * W, (p[k - 1] / N) * H, (p[k] / N) * W, (p[k + 1] / N) * H) <= lw) return true;
      return false;
    };

    /* --- Zeiger: ein Finger zeichnet, zwei Finger zoomen/verschieben --- */
    const ptrs = new Map();
    let act = null;        // laufende Aktion mit einem Finger
    let pinch = null;      // Zoom/Verschieben mit zwei Fingern
    let pan = null;        // Verschieben mit einem Zeiger (Maus mittlere/rechte Taste, oder neben der Seite)
    let blocked = false;   // nach zwei Fingern: bis alle Finger weg sind nichts zeichnen
    const pos = (ev) => { const r = cv.getBoundingClientRect(); return [(ev.clientX - r.left) * (W / r.width), (ev.clientY - r.top) * (H / r.height), r]; };
    const inside = (ev) => { const r = cv.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; };
    const cssPx = () => W / Math.max(1, cv.getBoundingClientRect().width); // Canvas-Pixel je Bildschirmpunkt

    const startPinch = () => {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, z, tx, ty };
    };
    const cancelAct = () => {
      if (!act) return;
      if (act.kind === "pen") {
        // gerade erst angesetzt (zweiter Finger kam kurz danach): Strich verwerfen
        if (performance.now() - act.t0 < 400 || act.pts.length < 8) { /* verwerfen */ }
        else finishPen();
      }
      act = null; redraw();
    };
    const finishPen = () => {
      const pts = act.pts;
      if (!pts.length) return;
      snap();
      const p = [];
      let lx = -1e9, ly = -1e9;
      const minD = Math.max(1, cssPx() * 0.8);
      pts.forEach(([x, y], i) => {
        if (i && i < pts.length - 1 && Math.hypot(x - lx, y - ly) < minD) return;
        lx = x; ly = y;
        p.push(Math.round(clamp(x / W, 0, 1) * N), Math.round(clamp(y / H, 0, 1) * N));
      });
      items().push({ t: "s", c: act.c, w: act.w, p });
    };

    stage.addEventListener("contextmenu", (e) => e.preventDefault());
    stage.addEventListener("pointerdown", (ev) => {
      if (textOpen || ev.target.closest(".draw-fit") || !$(".draw-busy").hidden) return;
      ev.preventDefault();
      try { stage.setPointerCapture(ev.pointerId); } catch {}
      ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (ev.pointerType === "mouse" && ev.button !== 0) { pan = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, tx, ty }; return; }
      if (ptrs.size === 2) { cancelAct(); pan = null; startPinch(); blocked = true; return; }
      if (ptrs.size > 2 || blocked) return;
      if (!inside(ev)) { pan = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, tx, ty }; return; }
      const [x, y] = pos(ev);
      if (tool === "pen") {
        act = { kind: "pen", id: ev.pointerId, t0: performance.now(), pts: [[x, y]], c: color, w: SIZES[sizeI].f };
        const lw = Math.max(1.5, act.w * Math.max(W, H));
        ctx.save(); ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, lw / 2, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      } else if (tool === "erase") {
        act = { kind: "erase", id: ev.pointerId, snapped: false };
        eraseAt(x, y);
      } else if (tool === "text") {
        const it = hitText(x, y, 6 * cssPx());
        act = { kind: "text", id: ev.pointerId, it, x0: ev.clientX, y0: ev.clientY, nx: (x / W) * N, ny: (y / H) * N, ox: it && it.x, oy: it && it.y, moved: false };
      }
    });
    const eraseAt = (x, y) => {
      const r = 12 * cssPx();
      const keep = items().filter((it) => !hits(it, x, y, r));
      if (keep.length === items().length) return;
      if (!act.snapped) { snap(); act.snapped = true; }
      cur[pg] = keep; redraw();
    };
    stage.addEventListener("pointermove", (ev) => {
      const p = ptrs.get(ev.pointerId);
      if (!p) return;
      ev.preventDefault();
      p.x = ev.clientX; p.y = ev.clientY;
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const r = stage.getBoundingClientRect();
        const nz = clamp(pinch.z * d / pinch.d, 1, ZMAX);
        // Punkt unter der Fingermitte bleibt unter der Fingermitte
        const bx = (pinch.mx - r.left - pinch.tx) / pinch.z, by = (pinch.my - r.top - pinch.ty) / pinch.z;
        z = nz; tx = mx - r.left - bx * nz; ty = my - r.top - by * nz; apply();
        return;
      }
      if (pan && pan.id === ev.pointerId) { tx = pan.tx + ev.clientX - pan.x; ty = pan.ty + ev.clientY - pan.y; apply(); return; }
      if (!act || act.id !== ev.pointerId) return;
      if (act.kind === "pen") {
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
        const list = evs.length ? evs : [ev];
        ctx.save(); ctx.strokeStyle = act.c; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.lineWidth = Math.max(1.5, act.w * Math.max(W, H));
        ctx.beginPath();
        const last = act.pts[act.pts.length - 1];
        ctx.moveTo(last[0], last[1]);
        for (const e2 of list) { const [x, y] = pos(e2); act.pts.push([x, y]); ctx.lineTo(x, y); }
        ctx.stroke(); ctx.restore();
      } else if (act.kind === "erase") {
        const [x, y] = pos(ev); eraseAt(x, y);
      } else if (act.kind === "text" && act.it) {
        const dx = ev.clientX - act.x0, dy = ev.clientY - act.y0;
        if (!act.moved && Math.hypot(dx, dy) < 6) return;
        if (!act.moved) { snap(); act.moved = true; }
        const k = cssPx();
        act.it.x = Math.round(clamp(act.ox + (dx * k / W) * N, 0, N - 50));
        act.it.y = Math.round(clamp(act.oy + (dy * k / H) * N, 0, N - 50));
        redraw();
      }
    });
    const up = (ev) => {
      if (!ptrs.has(ev.pointerId)) return;
      ptrs.delete(ev.pointerId);
      if (pan && pan.id === ev.pointerId) pan = null;
      if (pinch && ptrs.size < 2) pinch = null;
      if (!ptrs.size) blocked = false;
      if (!act || act.id !== ev.pointerId) return;
      const a = act; act = null;
      if (ev.type === "pointercancel") { redraw(); return; }
      if (a.kind === "pen") { act = a; finishPen(); act = null; redraw(); }
      else if (a.kind === "text" && !a.moved) placeText(a.it, a.nx, a.ny);
    };
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    stage.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const dy = ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1);
      zoomAt(ev.clientX, ev.clientY, Math.exp(-dy * (ev.ctrlKey ? 0.01 : 0.0015)));
    }, { passive: false });

    /* --- Schließen --- */
    const close = (result) => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKey, true);
      base.width = 0; cv.width = 0;
      wrap.remove();
      document.body.classList.remove("modal-open");
      resolve(result);
    };
    const changed = () => JSON.stringify(cur) !== startJson;
    const cancel = async () => {
      if (changed() && (await ask("Änderungen verwerfen?", [{ t: "Weiter markieren" }, { t: "Verwerfen", v: 1, cls: "danger" }])) !== 1) return;
      close(null);
    };
    const onKey = (e) => {
      if (textOpen || wrap.querySelector(".draw-ask")) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); cancel(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undoBtn.click(); }
      else if (multi && e.key === "PageDown") { e.preventDefault(); $(".draw-next").click(); }
      else if (multi && e.key === "PageUp") { e.preventDefault(); $(".draw-prev").click(); }
    };
    document.addEventListener("keydown", onKey, true);
    $(".draw-cancel").onclick = cancel;
    $(".draw-save").onclick = () => close(changed() ? cur.map(cleanMarks) : null);

    showPage(0);
  });
}

/* ---------- Foto markieren ---------- */
// blob: Originalfoto, items: bisherige Markierungen -> neue Markierungen ([] = alle entfernt) oder null
export function editPhotoMarks(blob, items) {
  let img = null;
  const ready = new Promise((res, rej) => {
    const url = URL.createObjectURL(blob);
    const im = new Image();
    im.onload = () => { img = im; URL.revokeObjectURL(url); res(); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Foto konnte nicht gelesen werden")); };
    im.src = url;
  });
  return ready.then(() => editMarks({
    pages: 1, marks: [items || []],
    loadPage: async (i, c) => {
      const s = Math.min(1, MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    },
  })).then((r) => (r ? r[0] : null), () => null);
}

/* ---------- PDF-Anlage markieren ---------- */
// bytes: Original-PDF, mk: { "0":[…] } -> neues mk (null = keine Markierungen) oder undefined (abgebrochen)
export async function editPdfMarks(bytes, mk) {
  const lib = await loadPdfJs();
  const src = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  try {
    const n = src.numPages;
    const r = await editMarks({
      pages: n, marks: pageMarksOf(mk, n),
      loadPage: async (i, c) => {
        const page = await src.getPage(i + 1);
        const v1 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: PDF_DIM / Math.max(v1.width, v1.height) });
        c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
        const g = c.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: g, viewport: vp }).promise;
        page.cleanup();
      },
    });
    return r ? packPageMarks(r) : undefined;
  } finally { src.destroy(); }
}
