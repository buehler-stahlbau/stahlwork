/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauDoc – Oberfläche
   Läuft als App (Home-Bildschirm) und im Browser.
========================================================= */
import { CONFIG, APP_VERSION, SPARTEN } from "./config.js";
import * as db from "./db.js";
import * as od from "./onedrive.js";
import * as sync from "./sync.js";
import {
  S, load, saveNow, saveSoon, touchProject, touchDoc, onChange,
  findProject, findByNumber, newProject, moveLocal, removeProjectLocal,
  allProjects, imagesOfDoc, imagesOfProject, favoritesChanged, resetLocal, setTitleParts,
  touchEntry, touchMeta, touchAttendee, deleteEntry, deleteAttendee,
  newProtocol, CONTRACTOR_COMPANY, renumberProject,
  pdfEntries, extraEntries, extraImagesOfDoc, newExtraEntry,
  anlagenOfDoc, anlageNumbers, filesOfProject, origsOfDoc, ownProject, allOwnProjects, OWN_ID,
} from "./store.js";
import { loadPdfJs, inspectPdf, isPdfFile } from "./anlage.js";
import { captureSignature } from "./signature.js";
import { plField, setPl, loadPlNames, plName, userName } from "./pl.js";
import { captureFromWebcam, hasWebcam, isMobileDevice } from "./camera.js";
import { contentCode, sigValid, validSignatures, normalizeCode, isSafeSig } from "./integrity.js";
import { searchPlaces, geoValid, loadLeaflet, TILE_URL, TILE_ATTRIBUTION } from "./geo.js";
import { processFile, makeThumb, exifDate } from "./images.js";
import { buildPdf, PDF_MAX_BYTES, sourceBlob, anlageBlob } from "./pdf.js";
import { makeZip } from "./zip.js";
import { editPhotoMarks, editPdfMarks, flattenPhoto, markPdf, hasMarks } from "./draw.js";
import { escapeHtml as h, formatDateDE, formatDateTimeDE, newId, idDate, toast, sanitizeName, FOLD_ICO, foldToggle, personName } from "./util.js";
import { initMonUI, monNoticeCount, checkImportLink, renderMonStart, renderMonPlan, renderMonBuehnen, renderMonPersonal, searchMon, openSearchHit, monInfo, montageLaeuft, openBVinMon, modal as monModal } from "./baumon-ui.js";
import { dueBuehnen, orderDueBuehnen, autoSignature, canEdit as monCanEdit, archive as monArchive } from "./baumon.js";
import { archive as konArchive } from "./baukon.js";
import { initKonUI, konNoticeCount, renderKonStart, renderKonPlan, renderKonPersonal, searchKon, openKonHit, openBVinKon, konInfo, checkKonImportLink } from "./baukon-ui.js";
import { canEdit as konCanEdit } from "./baukon.js";
import { archive as terArchive, canEdit as terCanEdit } from "./bauter.js";
import { initTerUI, renderTerPlan, openBVinTer, terInfo } from "./bauter-ui.js";
import { initAuswUI, renderTerAusw } from "./bauter-ausw-ui.js";
import { renderTag, initTagUI, tagNoticeCount } from "./bautag-ui.js";
import * as bvMod from "./bv-module.js";
import { exportBv } from "./bv-export.js";
import * as umzug from "./umzug.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isTouch = window.matchMedia("(pointer: coarse)").matches;
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

/* ---------- Flüchtige UI-Daten (nicht gespeichert) ---------- */
// Entwürfe "Neuer Eintrag" (noch nicht gespeichert) – werden mit dem Zustand gesichert,
// damit Text und Fotos auch beim Schließen der App nicht verloren gehen
let drafts = {};      // docId -> Text
let draftImgs = {};   // docId -> [imageId]
let draftAnl = {};    // docId -> { id, name, pages, size } (PDF-Anlage des neuen Eintrags)
let draftMk = {};     // imageId -> { orig: { id }, mk } (markierte Fotos im neuen Eintrag)
let filterText = "";
let listFilter = ""; // Suchfeld der BV-Liste / BauDoc-Startseite
let lastSparte = null;
let addOpen = false;
let justAdded = null; // frisch angelegtes BV kurz hervorheben
let pendingRender = false;
let deferredInstall = null;
const loadingProjects = new Set();

/* ---------- Fortschritt ---------- */
function setBusy(msg) {
  const b = $("#busy");
  if (!msg) { b.style.display = "none"; return; }
  b.textContent = msg;
  b.style.display = "block";
}

/* ---------- Fehler sichtbar machen ---------- */
window.addEventListener("error", (e) => {
  toast("Fehler: " + (e.message || "unbekannt"), "error", 8000);
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  toast("Fehler: " + ((r && r.message) || r || "unbekannt"), "error", 8000);
});

/* =========================================================
   Navigation (mit Zurück-Taste von Handy und Browser)
========================================================= */
function navState() {
  const st = S.state;
  return { view: st.view, pid: st.selectedProjectId, did: st.selectedDocId, sp: st.sparte, pop: !!st.bvPop };
}

// BauDoc-Listen (Bauvorhaben, Favoriten): Scrollposition merken, damit „Zurück“ aus dem BV dorthin führt, wo man war
// Die Position wird mit dem Zustand gespeichert: iOS lädt die App beim Wechsel (Kamera-App, andere App) oft neu.
let listScroll = {};
const isList = (st) => !st.selectedProjectId && ((st.sparte === "doc" && st.view === "projects") || (st.sparte === "bv" && ["bvlist", "archive"].includes(st.view)));
function rememberList() {
  if (!isList(S.state)) return;
  listScroll[S.state.sparte + ":" + S.state.view] = Math.round(window.scrollY);
  S.state.listScroll = listScroll;
}
let scrollFix = 0;
function backToList(fromProject) {
  const key = S.state.sparte + ":" + S.state.view;
  if (!fromProject || !isList(S.state) || listScroll[key] == null) return false;
  const y = listScroll[key];
  // mehrfach setzen, bis die Liste fertig aufgebaut ist (Handy: Liste kann kurz nachgeladen werden);
  // sobald man selbst scrollt, nicht mehr eingreifen
  const run = ++scrollFix;
  let stop = false;
  const off = () => { stop = true; };
  ["touchstart", "wheel", "keydown"].forEach((ev) => window.addEventListener(ev, off, { once: true, passive: true }));
  const t0 = Date.now();
  const step = () => {
    if (stop || run !== scrollFix || !isList(S.state)) return;
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 2 && Date.now() - t0 < 1500) setTimeout(step, 60);
    else if (Date.now() - t0 < 400) setTimeout(step, 100);
  };
  window.scrollTo(0, y);
  requestAnimationFrame(step);
  return true;
}
function go(changes, { replace = false, scroll = true } = {}) {
  const opening = changes.selectedProjectId && changes.selectedProjectId !== S.state.selectedProjectId;
  rememberList();
  const fromProject = !!S.state.selectedProjectId;
  if (!("bvPop" in changes)) S.state.bvPop = false; // jede andere Navigation schließt das BV-Fenster in BauDoc
  Object.assign(S.state, changes);
  if (opening) sync.schedule(100); // beim Öffnen neuesten Stand holen
  saveSoon();
  try {
    if (replace) history.replaceState(navState(), "");
    else history.pushState(navState(), "");
  } catch {}
  render();
  if (backToList(fromProject)) return;
  if (scroll) window.scrollTo(0, 0);
}

window.addEventListener("popstate", (e) => {
  const s = e.state;
  if (skipPop) { skipPop = false; return; }
  if (newEntryFor && !(s && s.ne)) newEntryFor = null; // Fenster „Neuer Eintrag“ zu, Entwurf bleibt
  if (!s) return;
  closeDrawer();
  rememberList();
  const fromProject = !!S.state.selectedProjectId;
  S.state.sparte = ["bv", "mon", "kon", "ter"].includes(s.sp) ? s.sp : "doc";
  S.state.view = s.view || START_VIEW[S.state.sparte];
  S.state.selectedProjectId = s.pid || null;
  S.state.selectedDocId = s.did || null;
  S.state.bvPop = !!s.pop;
  saveSoon();
  render();
  backToList(fromProject);
});

function ctx() {
  const st = S.state;
  const p = st.selectedProjectId ? findProject(st.selectedProjectId) : null;
  const d = p && p.docs && st.selectedDocId ? p.docs.find((x) => x.id === st.selectedDocId) || null : null;
  return { p, d };
}

/* =========================================================
   Vorschaubilder
========================================================= */
const thumbUrls = new Map();

async function thumbUrl(id, rid) {
  if (thumbUrls.has(id)) return thumbUrls.get(id);
  let rec = null;
  try { rec = await db.imgGet(id); } catch {}
  let blob = rec && rec.thumb;
  if (!blob && rec && rec.archive) {
    try {
      blob = await makeThumb(rec.archive);
      await db.imgPut({ ...rec, thumb: blob });
    } catch {}
  }
  if (!blob && rid && od.isSignedIn() && navigator.onLine) {
    try {
      const t = await od.thumbnail(rid);
      if (t.blob) {
        blob = t.blob;
        await db.imgPut({ ...(rec || { id }), thumb: blob });
      } else if (t.url) {
        thumbUrls.set(id, t.url);
        return t.url;
      }
    } catch (e) { console.warn("Vorschau", e); }
  }
  if (!blob) return null;
  const u = URL.createObjectURL(blob);
  thumbUrls.set(id, u);
  return u;
}

function hydrateThumbs(root) {
  $$("img[data-img-id]", root).forEach(async (im) => {
    const u = await thumbUrl(im.dataset.imgId, im.dataset.rid || null);
    if (u) im.src = u;
    else im.classList.add("missing");
  });
}

function thumbHtml(img, deletable = true, move = null) {
  return `
    <div class="image-wrapper">
      <img data-img-id="${h(img.id)}" data-rid="${h(img.rid || "")}" alt="Foto" />
      ${img.rid || !od.isConfigured() ? "" : `<span class="img-pending" title="Noch nicht hochgeladen">⏳</span>`}
      ${deletable ? `<button class="img-delete" data-del-img="${h(img.id)}" type="button" aria-label="Foto löschen">×</button>
      <button class="img-edit" data-edit-img="${h(img.id)}" type="button" aria-label="Foto markieren" title="Markieren (mit dem Stift ins Bild zeichnen)"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5l5 5L9 20H4v-5z"/><path d="M12.5 6.5l5 5"/></svg></button>` : ""}
      ${deletable && move ? `<button class="img-move" data-move-img="${h(img.id)}" type="button" title="${move === "in" ? "Ins PDF übernehmen (in einen Eintrag)" : "Zu „Weitere Fotos“ verschieben (nicht im PDF)"}">${move === "in" ? "ins PDF" : "→ Weitere"}</button>` : ""}
    </div>`;
}

// „+“-Kachel am Ende der Fotos: Tipp -> Auswahl „Kamera“ oder „Dateien“
// Handy: Auswahl von unten; PC: kleines Menü an der Kachel. Die Datei-Felder liegen unsichtbar neben der Kachel
// (Klassen newImg / entryImg / wfImg wie bisher), die Auswahl löst sie über <label for> aus.
// Kamera: mit Kamera in Stahlwork (Fotoserie) – sonst Handy-Kamera über das Datei-Feld mit capture.
const CAM_SVG = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg>`;
const FOLDER_SVG = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.3l2 2.2h8.7A1.5 1.5 0 0 1 21 9.7v7.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>`;
let addSeq = 0;
function addTile(cls, pdf, title) {
  const uid = "add" + (++addSeq);
  const camIn = isMobileDevice && !hasWebcam();
  return `<div class="add-tile">
      <button type="button" class="tile-add" data-add="${uid}" data-title="${h(title)}"${pdf ? ' data-pdf="1"' : ""} aria-label="${h(title)}" title="${pdf ? "Fotos oder PDF hinzufügen" : "Fotos hinzufügen"}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      <input id="${uid}-f" class="${cls} vh-input" type="file" accept="${pdf ? "image/*,application/pdf,.pdf" : "image/*"}" multiple tabindex="-1" aria-hidden="true" />
      ${camIn ? `<input id="${uid}-c" class="${cls} vh-input" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" />` : ""}
    </div>`;
}
// guard: vor dem Öffnen prüfen (z. B. Unterschriften) -> false = abbrechen
function wireAddTiles(root, onCam, guard) {
  if (!root) return;
  $$(".tile-add", root).forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      if (guard && guard() === false) return;
      openAddChooser(b, onCam);
    };
  });
}
let addChooser = null;
function closeAddChooser() {
  if (!addChooser) return;
  const c = addChooser;
  addChooser = null;
  c.el.remove();
  document.removeEventListener("pointerdown", c.outside, true);
  document.removeEventListener("keydown", c.key, true);
  window.removeEventListener("scroll", c.scroll, true);
}
function openAddChooser(btn, onCam) {
  closeAddChooser();
  const uid = btn.dataset.add;
  const fileIn = document.getElementById(uid + "-f");
  const camIn = document.getElementById(uid + "-c");
  const webcam = !camIn && hasWebcam() && !!onCam;
  if (!fileIn) return;
  if (!camIn && !webcam) { fileIn.click(); return; } // PC ohne Kamera: gleich Dateien wählen
  const sheet = window.innerWidth <= 600;
  const sub = (t) => `<small>${t}</small>`;
  const camOpt = camIn
    ? `<label class="add-opt" for="${uid}-c" data-o="cam">${CAM_SVG}<span>Kamera${sheet ? sub("Fotos aufnehmen") : ""}</span></label>`
    : `<button type="button" class="add-opt" data-o="webcam">${CAM_SVG}<span>Kamera${sheet ? sub("Fotos aufnehmen") : ""}</span></button>`;
  const fileOpt = `<label class="add-opt" for="${uid}-f" data-o="file">${FOLDER_SVG}<span>Dateien${sub(btn.dataset.pdf ? "Fotos oder eine PDF" : "Fotos")}</span></label>`;
  const elx = sheet
    ? el(`<div class="add-sheet-bg"><div class="add-sheet" role="dialog" aria-label="${h(btn.dataset.title || "Hinzufügen")}"><div class="add-sheet-t">${h(btn.dataset.title || "Hinzufügen")}</div>${camOpt}${fileOpt}<button type="button" class="add-cancel">Abbrechen</button></div></div>`)
    : el(`<div class="add-pop" role="menu">${camOpt}${fileOpt}</div>`);
  document.body.appendChild(elx);
  if (!sheet) {
    const r = btn.getBoundingClientRect();
    const w = elx.offsetWidth, hh = elx.offsetHeight;
    let top = r.bottom + 6;
    if (top + hh > window.innerHeight - 8) top = Math.max(8, r.top - hh - 6);
    elx.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
    elx.style.top = top + "px";
  }
  const c = {
    el: elx,
    uid,
    outside: (e) => { if (!elx.contains(e.target) && e.target !== btn) closeAddChooser(); },
    key: (e) => { if (e.key === "Escape") { e.stopPropagation(); closeAddChooser(); } },
    scroll: () => { if (!sheet) closeAddChooser(); },
  };
  addChooser = c;
  elx.addEventListener("click", (e) => {
    const o = e.target.closest("[data-o]");
    if (o && o.dataset.o === "webcam") { closeAddChooser(); onCam(); return; }
    // Datei-Feld öffnet sich über das Label; Auswahl danach schließen
    if (o) { setTimeout(closeAddChooser, 0); return; }
    if (e.target.closest(".add-cancel") || e.target === elx) closeAddChooser();
  });
  setTimeout(() => {
    if (addChooser !== c) return;
    document.addEventListener("pointerdown", c.outside, true);
    document.addEventListener("keydown", c.key, true);
    window.addEventListener("scroll", c.scroll, true);
  }, 0);
}

/* ---------- PDF-Anlagen ---------- */
const CLIP_SVG = `<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l8-8"/></svg>`;
const PEN_SVG = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5l5 5L9 20H4v-5z"/><path d="M12.5 6.5l5 5"/></svg>`;
function anlageHtml(a, no, deletable) {
  const meta = [a.pages ? `${a.pages} ${a.pages === 1 ? "Seite" : "Seiten"}` : "", a.size ? (a.size < 1048576 ? `${Math.max(1, Math.round(a.size / 1024))} KB` : `${(a.size / 1048576).toFixed(1).replace(".", ",")} MB`) : "", hasMarks(a.mk) ? "markiert" : ""].filter(Boolean).join(" · ");
  return `
    <div class="anl-ref">
      <button class="anl-open" type="button" data-anl-open="${h(a.id)}" title="Anlage ansehen">${CLIP_SVG}<span class="anl-t"><b>${no ? `Anlage ${no}` : "PDF-Anlage"}</b> – ${h(a.name || "PDF")}</span>${meta ? `<span class="muted anl-m">${meta}</span>` : ""}</button>
      ${a.rid || !od.isConfigured() ? "" : `<span class="img-pending" title="Noch nicht hochgeladen">⏳</span>`}
      ${deletable ? `<button class="anl-mark" type="button" data-anl-mark="${h(a.id)}" aria-label="Anlage markieren" title="Markieren (Stift, Text)">${PEN_SVG}</button>
      <button class="anl-del" type="button" data-anl-del="${h(a.id)}" aria-label="Anlage entfernen" title="Anlage entfernen">×</button>` : ""}
    </div>`;
}

// Ausgewählte Dateien aufteilen: Fotos oder genau eine PDF (nicht gemischt).
// has: was der Eintrag schon hat ({ images, anlage }). Ergebnis: { ids } oder { anl } oder null (Hinweis wurde gezeigt)
async function pickFiles(files, has = {}) {
  const pdfs = files.filter(isPdfFile);
  const imgs = files.filter((f) => !isPdfFile(f));
  if (!pdfs.length) {
    if (has.anlage) { toast("Dieser Eintrag hat schon eine PDF-Anlage. Ein Eintrag hat entweder Fotos oder eine PDF – für Fotos bitte einen eigenen Eintrag anlegen.", "warn", 7000); return null; }
    const ids = await processFiles(imgs);
    return ids.length ? { ids } : null;
  }
  if (pdfs.length > 1) { toast("Bitte nur eine PDF je Eintrag auswählen.", "warn", 6000); return null; }
  if (imgs.length) { toast("Bitte entweder Fotos oder eine PDF auswählen – ein Eintrag hat nicht beides.", "warn", 6000); return null; }
  if (has.anlage) { toast("Dieser Eintrag hat schon eine PDF-Anlage. Zum Tauschen zuerst die bisherige entfernen.", "warn", 6000); return null; }
  if (has.images) { toast("Dieser Eintrag hat schon Fotos. Für eine PDF bitte einen eigenen Eintrag anlegen.", "warn", 7000); return null; }
  const f = pdfs[0];
  setBusy("PDF wird geprüft …");
  try {
    const { pages } = await inspectPdf(f);
    const id = newId() + "-a";
    const blob = new Blob([await f.arrayBuffer()], { type: "application/pdf" });
    await db.imgPut({ id, archive: blob });
    const name = String(f.name || "Anlage.pdf").replace(/[\u0000-\u001f]/g, "").slice(0, 120) || "Anlage.pdf";
    return { anl: { id, name: /\.pdf$/i.test(name) ? name : name + ".pdf", pages, size: blob.size } };
  } catch (e) {
    console.warn(e);
    toast(`„${f.name}“: ${e.message || e}`, "error", 9000);
    return null;
  } finally { setBusy(null); }
}

// Anlage ansehen (vom Gerät oder aus OneDrive)
async function openAnlage(a) {
  let rec = null;
  try { rec = await db.imgGet(a.id); } catch {}
  if (!(rec && rec.archive) && !(a.rid && od.isSignedIn() && navigator.onLine)) {
    toast("Die Anlage liegt online – zum Ansehen wird Netz gebraucht.", "warn", 6000);
    return;
  }
  setBusy("Anlage wird geladen …");
  let blob = null;
  try { blob = await anlageBlob(a); } finally { setBusy(null); }
  if (!blob) { toast("Anlage konnte nicht geladen werden.", "error", 6000); return; }
  if (hasMarks(a.mk)) {
    setBusy("Markierungen werden eingefügt …");
    try { blob = new Blob([await markPdf(new Uint8Array(await blob.arrayBuffer()), a.mk)], { type: "application/pdf" }); }
    catch (e) { console.warn(e); toast("Markierungen konnten nicht angezeigt werden.", "warn", 5000); }
    finally { setBusy(null); }
  }
  openPdfPreview(blob, a.name || "Anlage.pdf", "", false);
}

// PDF-Anlage markieren -> { mk, mkf } (mk/mkf null = keine Markierungen) oder undefined (abgebrochen/nicht möglich)
// mkf: neue markierte Fassung als eigene Datei (für OneDrive „… markiert.pdf“)
async function markAnlage(a) {
  let rec = null;
  try { rec = await db.imgGet(a.id); } catch {}
  if (!(rec && rec.archive) && !(a.rid && od.isSignedIn() && navigator.onLine)) {
    toast("Die Anlage liegt online – zum Markieren wird Netz gebraucht.", "warn", 6000);
    return undefined;
  }
  setBusy("Anlage wird geladen …");
  let blob = null;
  try { blob = await anlageBlob(a); } finally { setBusy(null); }
  if (!blob) { toast("Anlage konnte nicht geladen werden.", "error", 6000); return undefined; }
  let mk;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try { mk = await editPdfMarks(bytes, a.mk || null); }
  catch (e) { console.warn(e); toast("Die Anlage kann nicht angezeigt werden: " + (e.message || e), "error", 7000); return undefined; }
  if (mk === undefined) return undefined;
  if (!mk) return { mk: null, mkf: null };
  setBusy("Markierte PDF wird erstellt …");
  try {
    const out = await markPdf(bytes, mk);
    const mkf = { id: newId() + "-m" };
    await db.imgPut({ id: mkf.id, archive: new Blob([out], { type: "application/pdf" }) });
    return { mk, mkf };
  } catch (e) {
    console.warn(e);
    toast("Markierte PDF konnte nicht erstellt werden – Markierungen sind gespeichert und erscheinen im Doku-PDF.", "warn", 7000);
    return { mk, mkf: null };
  } finally { setBusy(null); }
}

// Markierungen einer Anlage übernehmen; die bisherige markierte Fassung wird entfernt.
// Gibt es eine neue, hat sie denselben Dateinamen: OneDrive überschreibt die alte Datei beim Hochladen
// (gleiche OneDrive-Kennung) – sie darf dann NICHT zusätzlich gelöscht werden.
function applyAnlMarks(p, d, a, r) {
  if (a.mkf) dropAnlFile(r.mkf ? null : p, d, a.mkf);
  if (r.mk) a.mk = r.mk; else delete a.mk;
  if (r.mkf) a.mkf = r.mkf; else delete a.mkf;
}
function dropAnlFile(p, d, f) {
  if (!f || !f.id) return;
  if (f.rid && p) p.pendingDeletes.push({ id: f.rid, parent: (d.remote || {}).anlagenId || null });
  db.imgDelete(f.id).catch(() => {});
}

/* ---------- Großansicht ---------- */
async function openViewer(id, rid) {
  const modal = $("#imgModal");
  const im = $("#imgModalImg");
  im.src = (await thumbUrl(id, rid)) || "";
  modal.style.display = "flex";
  const close = () => { modal.style.display = "none"; im.src = ""; document.removeEventListener("keydown", onEsc, true); };
  const onEsc = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener("keydown", onEsc, true);
  modal.onclick = close;
  try {
    const rec = await db.imgGet(id);
    let blob = rec && rec.archive;
    if (!blob && rid && od.isSignedIn() && navigator.onLine) blob = await od.downloadBlob(rid);
    if (!blob && rid && !navigator.onLine) toast("Ohne Netz nur die Vorschau – das volle Foto liegt online.", "info", 3500);
    if (blob && modal.style.display !== "none") {
      const u = URL.createObjectURL(blob);
      im.onload = () => setTimeout(() => URL.revokeObjectURL(u), 1000);
      im.src = u;
    }
  } catch (e) { console.warn(e); }
}

/* =========================================================
   Render
========================================================= */
// Nicht neu zeichnen, während jemand im Inhalt tippt
function requestRender() {
  const a = document.activeElement;
  if (a && a.closest && a.closest("#app") && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && a.type !== "file"))) {
    pendingRender = true;
    return;
  }
  render();
}
document.addEventListener("focusout", () => {
  if (!pendingRender) return;
  setTimeout(() => {
    if (!pendingRender) return;
    pendingRender = false;
    requestRender();
  }, 400);
});

// Nach bewusster Aktion (z. B. Fotos gewählt): sofort neu zeichnen.
// Eingetippte Texte sind bereits gespeichert, es geht nichts verloren.
function renderNow() {
  const a = document.activeElement;
  if (a && a.blur && a !== document.body && !a.closest(".appbar")) a.blur();
  render();
}

// Anmeldepflicht: BauDoc ist nur nach Anmeldung mit einem Bühler-Konto nutzbar.
// Nach der ersten Anmeldung bleibt das Konto auf dem Gerät gespeichert -> auch offline nutzbar.
// Anmeldung abgelaufen: ebenfalls gesperrt (nichts bearbeitbar), bis neu angemeldet.
// Bereits gespeicherte, noch nicht hochgeladene Änderungen bleiben auf dem Gerät und gehen danach hoch.
function isLocked() {
  return od.isConfigured() && (!od.getAccount() || authExpired());
}

let loginError = "";

/* ---------- Gemeinsame Ablage: Rechte ----------
   Eigenes OneDrive = alles. Gemeinsame Ablage = Rechte aus rechte.json (beim Abgleich geladen). */
function currentRights() {
  // eigenes OneDrive: Besitzer – Module nach eigenen Häkchen (beim Abgleich geladen), vorher alle
  if (!od.isConfigured() || !od.getAblage()) return (od.isConfigured() && S.state.rights && S.state.rights.owner) ? S.state.rights : { doc: true, mon: true, monEdit: true, kon: true, konEdit: true, ter: true, terEdit: true, tag: true, tagWrite: true, tagAdmin: true, admin: true, owner: true };
  return S.state.rights || null;
}
function renderAccessPage(app, kind) {
  const ab = od.getAblage() || {};
  const ae = od.getAuthError();
  const owner = ab.owner ? h(ab.owner) : "dem Verwalter";
  const consent = ae && /consent|admin|90094|65001|access_denied/i.test(ae.code + " " + ae.msg);
  // in der Liste eingetragen, aber alle Module aus: vorübergehend gesperrt (Ablage nicht verlassen – lokale Eingaben bleiben)
  const meM = String((od.getAccount() || {}).username || "").toLowerCase();
  const listed = !consent && kind === "none" && !ae && !!S.state.rights && !!((S.state.rightsData || {}).users || {})[meM];
  const paused = listed && !S.state.rights.noShare;
  const setup = listed && !!S.state.rights.noShare; // eingetragen, aber (noch) kein Zugriff auf die Ablage: Zugriffe werden angepasst
  // Admin ohne Zugriff: Besitzer-Konto (neu) verbinden – darüber liest die App die Rechte und setzt die Zugriffe selbst
  const isAdm = listed && ((S.state.rightsData || {}).admins || []).map((x) => String(x).toLowerCase()).includes(meM);
  const ownA = od.ownerAccount();
  const ownBtn = setup && isAdm ? (ownA && !S.state.ownerAuthErr ? "" : `<button class="primary" type="button" id="accOwner">${ownA ? "Besitzer-Konto neu verbinden" : "Besitzer-Konto verbinden"}</button>`) : "";
  const diag = listed ? `<p class="muted small-note acc-diag">Stahlwork ${h(APP_VERSION)} · ${setup ? "kein Zugriff auf die Rechte-Datei" : "Rechte gelesen"} · Besitzer-Konto: ${ownA ? (S.state.ownerAuthErr ? "Anmeldung abgelaufen" : "verbunden (" + h(ownA.username || "") + ")") : "nicht verbunden"}${S.state.accessDiag ? " · " + h(S.state.accessDiag) : ""}${sync.status.message ? " · " + h(String(sync.status.message).slice(0, 160)) : ""}</p>` : "";
  const html = consent
    ? `<h3>Freigabe durch die IT nötig</h3><p>Für die gemeinsame Ablage braucht Stahlwork die Berechtigung „Files.ReadWrite.All“. Diese muss ein Administrator einmal für die Firma erteilen.</p><p class="muted small-note">${h(ae.code)} ${h(ae.msg.split("\n")[0].slice(0, 160))}</p>`
    : kind === "checking"
      ? `<h3>Zugriff wird geprüft …</h3><p class="muted">Stahlwork lädt die gemeinsame Ablage von ${owner}.${navigator.onLine ? "" : " Dafür wird einmal eine Internetverbindung benötigt."}</p>`
      : setup
        ? `<h3>Zugang wird eingerichtet</h3><p>Der Zugriff auf die gemeinsame Ablage wird gerade angepasst.</p><p class="muted">${isAdm ? (ownA && !S.state.ownerAuthErr ? "Dieses Gerät richtet den Zugriff über das Besitzer-Konto ein – bitte „Erneut prüfen“." : ownA ? "Die Anmeldung des Besitzer-Kontos ist abgelaufen. Nach dem neuen Verbinden richtet dieses Gerät den Zugriff selbst ein." : "Mit dem Besitzer-Konto verbinden – dann richtet dieses Gerät den Zugriff selbst ein.") : "Das erledigt das Gerät eines Admins mit verbundenem Besitzer-Konto beim nächsten Abgleich."} Eingaben auf diesem Gerät bleiben erhalten.</p>`
      : paused
        ? `<h3>Vorübergehend gesperrt</h3><p>Derzeit sind keine Module freigeschaltet.</p><p class="muted">Eingaben, die noch auf diesem Gerät liegen, bleiben erhalten und werden danach übertragen. Nach der Freischaltung hier „Erneut prüfen“ tippen.</p>`
        : `<h3>Kein Zugriff</h3><p>Für die gemeinsame Ablage von ${owner} (noch) nicht freigeschaltet.</p><p class="muted">Bitte an ${owner} wenden. Nach der Freischaltung hier „Erneut prüfen“ tippen.</p>`;
  const card = el(`<div class="card boot-fail">${html}
    <div class="row wrap">${ownBtn}${consent ? `<button class="primary" type="button" id="accRelogin">Erneut anmelden</button>` : `<button class="${ownBtn ? "secondary" : "primary"}" type="button" id="accRetry">Erneut prüfen</button>`}
    ${listed ? "" : `<button class="secondary" type="button" id="accLeave">Gemeinsame Ablage verlassen</button>`}</div>${diag}</div>`);
  app.appendChild(card);
  const ob = $("#accOwner", card); if (ob) ob.onclick = () => od.connectOwner();
  const rr = $("#accRetry", card);
  if (rr) rr.onclick = () => recheckAccess(rr);
  if (!consent) startAccessAutoRetry();
  const rl = $("#accRelogin", card); if (rl) rl.onclick = () => od.relogin();
  const lv = $("#accLeave", card); if (lv) lv.onclick = () => leaveAblage({ block: false }); // ohne Zugriff kann nicht abgeglichen werden: nur deutlich warnen
}
// Zugriff neu prüfen: laufenden Abgleich abwarten, frische Anmeldedaten holen, dann neu abgleichen.
// (Neue Freigaben/Berechtigungen übernimmt Microsoft manchmal erst nach einigen Minuten.)
let accessChecking = false;
async function recheckAccess(btn) {
  if (accessChecking) return;
  accessChecking = true;
  if (btn) { btn.disabled = true; btn.textContent = "Wird geprüft …"; }
  try {
    await sync.whenIdle();
    await od.refreshToken();
    await sync.run({ full: true });
  } catch (e) { console.warn("Zugriff prüfen", e); }
  finally { accessChecking = false; }
  const r = S.state.rights;
  if (r && (sync.anyModule(r) || r.admin)) { render(); return; }
  if (btn) {
    btn.disabled = false; btn.textContent = "Erneut prüfen";
    const why = sync.status.kind === "error" && sync.status.message ? ` (${sync.status.message})` : "";
    toast(`Noch kein Zugriff${why}. Stahlwork prüft weiter von selbst – nach einer neuen Freigabe kann das einige Minuten dauern.`, "warn", 8000);
  }
  render();
}
// Solange „Kein Zugriff“ / „Zugriff wird geprüft …“ angezeigt wird: alle 30 s von selbst erneut prüfen (höchstens 10 Minuten)
let accessRetryTimer = null, accessRetryUntil = 0;
function startAccessAutoRetry() {
  if (accessRetryTimer) return;
  if (!accessRetryUntil || Date.now() > accessRetryUntil + 60000) accessRetryUntil = Date.now() + 10 * 60000;
  const tick = async () => {
    accessRetryTimer = null;
    if (!document.querySelector(".boot-fail #accRetry") || Date.now() > accessRetryUntil) return;
    if (navigator.onLine) await recheckAccess(null);
    if (!accessRetryTimer && document.querySelector(".boot-fail #accRetry") && Date.now() <= accessRetryUntil) accessRetryTimer = setTimeout(tick, 30000);
  };
  accessRetryTimer = setTimeout(tick, 30000);
}
// Vor dem Wechsel der Ablage (Verlassen / Beitreten): Die lokale Kopie wird dabei gelöscht.
// Erst abgleichen; bleibt etwas offen, abbrechen (block) bzw. deutlich nachfragen.
async function guardSwitch(what, { block = true } = {}) {
  let n = await sync.pendingNow();
  if (n && od.isSignedIn() && navigator.onLine) {
    try { await sync.whenIdle(); await sync.run({ full: false }); } catch (e) { console.warn("Abgleich vor Wechsel", e); }
    n = await sync.pendingNow();
  }
  if (!n) return true;
  if (block) {
    toast(`Erst abgleichen: ${n} Änderung${n > 1 ? "en" : ""} auf diesem Gerät ${n > 1 ? "sind" : "ist"} noch nicht gespeichert. Bitte online gehen und „Jetzt synchronisieren“ – danach ${what}.`, "warn", 10000);
    return false;
  }
  return confirm(`Achtung: ${n} Änderung${n > 1 ? "en" : ""} auf diesem Gerät ${n > 1 ? "sind" : "ist"} noch nicht gespeichert und ${n > 1 ? "gehen" : "geht"} dabei verloren.\n\nTrotzdem fortfahren?`);
}
async function leaveAblage({ block = true } = {}) {
  if (!(await guardSwitch("die gemeinsame Ablage verlassen", { block }))) return;
  if (!confirm("Gemeinsame Ablage verlassen?\n\nStahlwork nutzt danach wieder die eigene Ablage. Die Daten auf diesem Gerät werden dafür neu geladen.")) return;
  try { await od.deleteAblagePointer(); } catch (e) { console.warn("Merkzettel", e); }
  od.setAblage(null);
  try { localStorage.setItem("stahlwork-ablage-check", String(Date.now())); } catch {}
  await resetLocal();
  location.replace(location.pathname);
}
// Einladung (Link …?ablage=<driveId>~<itemId>~<Name>[~<Kennung der Rechte-Datei>]) annehmen – aus dem Link oder von Hand eingefügt
async function joinAblage(v, { fromLink = false } = {}) {
  const [driveId, itemId, owner, rightsId] = String(v || "").split("~").map((x) => decodeURIComponent(x || ""));
  const cur = od.getAblage();
  if (!driveId || !itemId) { if (!fromLink) toast("Das ist kein gültiger Einladungslink.", "warn"); return false; }
  if (cur && cur.driveId === driveId && cur.itemId === itemId) { if (!fromLink) toast("Diese gemeinsame Ablage wird bereits genutzt.", "info"); return false; }
  // eigener Einladungslink (Besitzer öffnet ihn selbst): nichts umstellen
  if (!cur && od.isSignedIn()) {
    let own = false;
    try { const app = await od.getByPath(CONFIG.appFolder); own = !!app && app.id === itemId && (!app.parentReference || !app.parentReference.driveId || app.parentReference.driveId === driveId); } catch {}
    if (own) { toast("Das ist der eigene Ordner – den Link brauchen nur die eingeladenen Kollegen.", "info", 7000); return false; }
  }
  if (!(await guardSwitch("die neue Ablage übernehmen"))) return false;
  if (!confirm(`Gemeinsame Ablage von ${owner || "einem Kollegen"} verwenden?\n\nStahlwork arbeitet dann mit diesen Daten – auf allen eigenen Geräten. Was auf diesem Gerät noch nicht hochgeladen ist, wird verworfen (die eigene Ablage bleibt unverändert).`)) return false;
  const ab = { driveId, itemId, owner: owner || "", ...(rightsId ? { rightsId } : {}) };
  // im eigenen OneDrive merken -> Home-Bildschirm-App, andere Geräte finden die Ablage von selbst
  if (od.isSignedIn()) { try { await od.writeAblagePointer(ab); } catch (e) { console.warn("Merkzettel", e); } }
  od.setAblage(ab);
  await resetLocal();
  if (od.isSignedIn()) { await od.relogin(); return true; } // Zustimmung zur zusätzlichen Berechtigung einholen
  // noch nicht angemeldet (z. B. Link auf einem frisch eingerichteten Handy geöffnet): neu laden -> Anmeldung
  location.replace(location.pathname);
  return true;
}
async function checkAblageLink() {
  const q = new URLSearchParams(location.search);
  const v = q.get("ablage");
  if (!v) return false;
  try { history.replaceState(history.state, "", location.pathname); } catch {}
  return joinAblage(v.split("~").map(encodeURIComponent).join("~"), { fromLink: true });
}
// Start ohne gemeinsame Ablage: steht im eigenen OneDrive ein Merkzettel? (höchstens alle 12 Stunden prüfen)
async function checkAblagePointer() {
  if (!od.isConfigured() || !od.isSignedIn() || od.getAblage() || !navigator.onLine) return false;
  let last = 0; try { last = Number(localStorage.getItem("stahlwork-ablage-check") || 0); } catch {}
  if (Date.now() - last < 12 * 3600e3) return false;
  try { localStorage.setItem("stahlwork-ablage-check", String(Date.now())); } catch {}
  let p = null;
  try { p = await Promise.race([od.readAblagePointer(), new Promise((r) => setTimeout(() => r(null), 6000))]); } catch (e) { console.warn("Merkzettel", e); }
  if (!p) return false;
  od.setAblage(p);
  await resetLocal();
  toast(`Gemeinsame Ablage von ${p.owner || "einem Kollegen"} wird geladen …`, "info", 4000);
  location.replace(location.pathname);
  return true;
}

function renderLogin(app) {
  const offline = !navigator.onLine;
  const expired = authExpired();
  // offene Dialoge/Menüs schließen – im gesperrten Zustand darf nichts bearbeitet werden
  document.querySelectorAll(".mon-modal, .quick-menu").forEach((x) => x.remove());
  document.body.classList.remove("modal-open");
  if (!$("#drawer").hidden) closeDrawer();
  app.appendChild(el(`
    <div class="login-wrap">
      <div class="card login-card">
        <img class="login-logo" src="logo.png" alt="Bühler Stahlbau" />
        <h1>Stahlwork</h1>
        <p class="muted">Anwendung der Friedrich Bühler GmbH &amp; Co. KG</p>
        ${expired ? `<p><strong>Anmeldung abgelaufen.</strong> Bitte neu anmelden, um weiterzuarbeiten.</p>${sync.status.pending ? `<p class="muted">${sync.status.pending} Änderung(en) sind auf diesem Gerät gespeichert und werden nach dem Anmelden hochgeladen.</p>` : ""}`
          : `<p>Bitte mit dem <strong>Bühler-Firmenkonto</strong> anmelden.</p>`}
        <button class="primary block" id="loginGate" type="button" ${offline ? "disabled" : ""}>${expired ? "Neu anmelden" : "Mit Microsoft anmelden"}</button>
        ${offline ? `<p class="muted">Für die erste Anmeldung wird eine Internetverbindung benötigt.</p>` : ""}
        ${loginError ? `<p class="error-text">${h(loginError)}</p>` : ""}
        <p class="muted login-hint">Nach der Anmeldung funktioniert Stahlwork auf diesem Gerät auch ohne Netz.</p>
      </div>
    </div>`));
  const b = $("#loginGate");
  if (b) b.onclick = async () => { if (expired) { await saveNow(); od.relogin(); } else od.login(); };
}

function render() {
  try { renderInner(); afterRender(); }
  catch (e) {
    console.error("Anzeige", e);
    const app = $("#app");
    if (app) {
      app.innerHTML = `<div class="card boot-fail"><h3>Anzeige fehlgeschlagen</h3><p class="muted">Die Daten bleiben erhalten.</p>
        <button class="primary" type="button" id="renderRepair">Neu laden</button><p class="muted" style="margin-top:10px;font-size:.75rem">${h(e && e.message || e)}</p></div>`;
      $("#renderRepair").onclick = () => (window.__bootRepair ? window.__bootRepair() : location.reload());
    }
  }
}

function afterRender() {
  if (addChooser && !document.getElementById(addChooser.uid + "-f")) closeAddChooser();
  document.body.classList.toggle("ne-open", !!document.getElementById("neModal"));
  updateToTop();
}
// Pfeil nach oben (BauDoc): erscheint, sobald man etwas nach unten gescrollt hat
const toTopBtn = el(`<button type="button" class="to-top" id="toTop" aria-label="Zum Seitenanfang" title="Zum Seitenanfang" hidden><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>`);
document.body.appendChild(toTopBtn);
toTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });
let toTopRaf = 0;
function updateToTop() {
  toTopRaf = 0;
  const st = S.state;
  toTopBtn.hidden = !(st && st.sparte === "doc" && st.view === "projects" && window.scrollY > 250);
}
window.addEventListener("scroll", () => { if (!toTopRaf) toTopRaf = requestAnimationFrame(updateToTop); }, { passive: true });

const MON_VIEWS_UI = ["mon", "monplan", "monbuehnen", "monpersonal", "montag"];
// Sparte erlaubt? BauMon auch mit BauTag allein (nur Reiter Bautagesbericht)
const spAllowed = (r, sp) => !!(r && (r[sp] || (sp === "mon" && r.tag)));
const KON_VIEWS_UI = ["konplan", "kon", "konpersonal"];
const TER_VIEWS_UI = ["terplan", "terausw"]; // BauTer: Planung, Auswertung (nur mit „bearbeiten“)
// Modul öffnet mit dem ersten Reiter (Planung)
// „Bauvorhaben“ (bv) ist der gemeinsame Bereich aller Module: Liste, Karte, Archiv – jeder darf ihn nutzen
const START_VIEW = { bv: "bvlist", doc: "projects", mon: "monplan", kon: "konplan", ter: "terplan" };
const VIEWS_OF = { bv: ["bvlist", "map", "archive"], doc: ["projects"], mon: MON_VIEWS_UI, kon: KON_VIEWS_UI, ter: TER_VIEWS_UI };
function renderInner() {
  pendingRender = false;
  if (S.state.view !== "archive" || S.state.selectedProjectId) filterText = "";
  if (S.state.sparte !== lastSparte) { listFilter = ""; lastSparte = S.state.sparte; }
  const prevView = currentRenderedView;
  currentRenderedView = S.state.view;
  lastRenderedView = prevView;
  const locked = isLocked();
  document.body.classList.toggle("locked", locked);
  const app = $("#app");
  app.innerHTML = "";
  // gemeinsame Ablage, aber Microsoft verweigert die nötige Berechtigung -> klarer Hinweis statt Anmeldeschleife
  if (od.isConfigured() && od.getAblage() && od.getAuthError() && od.getAccount()) { document.body.classList.add("locked"); renderAccessPage(app, "none"); return; }
  if (locked) { renderLogin(app); return; }
  // gemeinsame Ablage: erst Zugriff prüfen
  const rights = currentRights();
  // ohne Modul: kein Zugriff – außer Besitzer/Admin (Bauvorhaben und Einstellungen bleiben erreichbar)
  if (!rights || (!sync.anyModule(rights) && !rights.admin) || (od.getAblage() && od.getAuthError())) {
    document.body.classList.add("locked");
    renderAccessPage(app, !rights && !od.getAuthError() ? "checking" : "none");
    return;
  }
  // Sparte ohne Recht -> auf die erste erlaubte wechseln
  if (S.state.sparte !== "bv" && !spAllowed(rights, S.state.sparte)) {
    const sp = sync.RIGHT_KEYS.find((x) => spAllowed(rights, x)) || "bv";
    S.state.sparte = sp;
    if (S.state.view !== "settings") S.state.view = START_VIEW[sp];
  }
  // Ansicht passt nicht zum Modul (z. B. nach dem Wechsel) -> Startansicht des Moduls
  if (S.state.view !== "settings" && !VIEWS_OF[S.state.sparte].includes(S.state.view)) S.state.view = START_VIEW[S.state.sparte];
  // nur Bautagesbericht (ohne BauMon): nur dieser Reiter; ohne BauTag kein Bautagesbericht
  if (S.state.sparte === "mon" && !rights.mon && S.state.view !== "settings") S.state.view = "montag";
  if (S.state.view === "montag" && !rights.tag) S.state.view = START_VIEW.mon;
  if (S.state.view === "terausw" && !terCanEdit()) S.state.view = "terplan"; // Auswertung nur mit „BauTer bearbeiten“
  updateHeader();
  const st = S.state;

  if (st.view === "settings") renderSettings(app);
  else if (st.sparte === "bv") {
    const p = st.selectedProjectId ? findProject(st.selectedProjectId) : null;
    if (st.view === "map") renderMap(app);
    else if (st.view === "archive") renderArchive(app);
    else { renderBvList(app); if (p && !p.own) renderBvDetail(app, p); } // BV als Fenster über der Liste
  }
  else if (st.sparte === "mon") {
    if (st.view === "monplan") renderMonPlan(app);
    else if (st.view === "monbuehnen") renderMonBuehnen(app);
    else if (st.view === "monpersonal") renderMonPersonal(app);
    else if (st.view === "montag") renderTag(app);
    else renderMonStart(app);
  }
  else if (st.sparte === "kon") {
    if (st.view === "konpersonal") renderKonPersonal(app);
    else if (st.view === "kon") renderKonStart(app);
    else renderKonPlan(app);
  }
  else if (st.sparte === "ter") { if (st.view === "terausw") renderTerAusw(app); else renderTerPlan(app); }
  else {
    const { p, d } = ctx();
    if (p) { renderProjectDetail(app, p, d); if (st.bvPop && !p.own) renderBvDetail(app, p); } // „BV-Daten“: Fenster über den Dokus
    else renderDocHome(app);
  }
  hydrateThumbs(app);
}

/* =========================================================
   Kopfzeile: BV · Fav · Archiv · Einstellungen · Logo + Suche
========================================================= */
function updateHeader() {
  const st = S.state;
  const tabs = {
    tabProjects: "bvlist",
    tabBvMap: "map",
    tabArchive: "archive",
    tabMon: "mon",
    tabMonPlan: "monplan",
    tabMonBuehnen: "monbuehnen",
    tabMonPersonal: "monpersonal",
    tabMonTag: "montag",
    tabKonPlan: "konplan",
    tabKon: "kon",
    tabKonPersonal: "konpersonal",
    tabTerPlan: "terplan",
    tabTerAusw: "terausw",
  };
  const inSettings = st.view === "settings"; // spartenübergreifend: Stahlwork-Logo, keine Reiter
  document.body.classList.toggle("sparte-bv", st.sparte === "bv" && !inSettings);
  document.body.classList.toggle("sparte-doc", st.sparte === "doc" && !inSettings);
  document.body.classList.toggle("sparte-mon", st.sparte === "mon");
  const rh = currentRights() || {};
  document.body.classList.toggle("mon-tag", !!rh.tag); // Reiter Bautagesbericht
  document.body.classList.toggle("mon-only-tag", !rh.mon && !!rh.tag); // nur Bautagesbericht: übrige BauMon-Reiter aus
  document.body.classList.toggle("sparte-kon", st.sparte === "kon");
  document.body.classList.toggle("sparte-ter", st.sparte === "ter");
  document.body.classList.toggle("ter-edit", st.sparte === "ter" && terCanEdit());
  document.body.classList.toggle("view-settings", inSettings); // Einstellungen gehören zu keiner Sparte
  // oben rechts: Logo der aktuellen Sparte, in den Einstellungen das Stahlwork-Logo
  const sp = SPARTEN.find((x) => x.id === st.sparte) || SPARTEN[0];
  const logo = inSettings ? { icon: "app-logo.svg", name: "Stahlwork" } : st.sparte === "bv" ? { icon: "sparte-bauvorhaben.svg", name: "Bauvorhaben" } : sp;
  const li = $("#sparteLogoImg");
  if (li.getAttribute("src") !== logo.icon) li.setAttribute("src", logo.icon);
  li.alt = logo.name;
  $("#sparteLogo").title = logo.name + " – Menü öffnen";
  for (const [id, view] of Object.entries(tabs)) {
    const b = $("#" + id);
    b.classList.toggle("active", st.view === view);
    b.onclick = () => {
      if (st.view === view && !st.selectedProjectId) { window.scrollTo(0, 0); return; }
      go({ view, selectedProjectId: null, selectedDocId: null });
    };
  }
  // Zähler an den Reitern: 0 nicht anzeigen, ab 3 Stellen kleinere Schrift, ab 1000 „999+“
  const setCnt = (id, n) => { const e = $("#" + id); const t = n ? (n > 999 ? "999+" : String(n)) : ""; e.textContent = t; e.classList.toggle("c3", t.length >= 3); };
  setCnt("cntProjects", st.projects.length);
  setCnt("cntArchive", st.archivedProjects.length);
  setCnt("cntMonB", new Set([...dueBuehnen(), ...orderDueBuehnen()].map((b) => b.id)).size); // Bühnen zum Abmelden oder Bestellen
  // Übersicht: Meldungen (BauMon: anstehende Montagen ohne Einsatz, BauKon: neue BV ohne Zuteilung) – ohne ausgeblendete
  setCnt("cntMon", st.sparte === "mon" ? monNoticeCount() : 0);
  setCnt("cntKon", st.sparte === "kon" ? konNoticeCount() : 0);
  setCnt("cntMonT", st.sparte === "mon" ? tagNoticeCount() : 0); // fehlende Bautagesberichte

  updateSyncChip();
}

/* =========================================================
   Burgermenü: Sparte wechseln (BauDoc, BauMon …) + Einstellungen
========================================================= */
const SPARTE_ICONS = {
  doc: `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v2h6V3M8.5 10h7M8.5 14h7M8.5 18h4"/></svg>`,
  mon: `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.6 17.4a2 2 0 0 0 2.8 2.8l5.7-5.7a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.3-.5-.5-2.3z"/></svg>`,
};

const CHECK_ICO = '<svg class="ico d-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function openDrawer() {
  const st = S.state;
  const rr = currentRights() || {};
  const item = (sp) => {
    const on = st.sparte === sp.id && st.view !== "settings";
    const allowed = spAllowed(rr, sp.id);
    return `<button type="button" class="drawer-item ${on ? "active" : ""} ${allowed ? "" : "disabled"}" data-sparte="${sp.id}" aria-current="${on ? "true" : "false"}" ${allowed ? "" : 'aria-disabled="true"'}>
      <span class="d-ico${sp.icon ? " img" : ""}">${sp.icon ? `<img src="${h(sp.icon)}" alt="">` : SPARTE_ICONS[sp.id] || ""}</span>
      <span class="d-text"><b>${h(sp.name)}</b><small>${allowed ? h(sp.desc) : "keine Berechtigung"}</small></span>
      ${on ? CHECK_ICO : ""}
    </button>`;
  };
  // ganz oben: Bauvorhaben (Grundlage aller Module, für jeden)
  const bvOn = st.sparte === "bv" && st.view !== "settings";
  $("#drawerBv").innerHTML = `<button type="button" class="drawer-item ${bvOn ? "active" : ""}" data-sparte="bv" aria-current="${bvOn ? "true" : "false"}">
      <span class="d-ico img"><img src="sparte-bauvorhaben.svg" alt=""></span><span class="d-text"><b>Bauvorhaben</b><small>Liste, Karte, Archiv</small></span>${bvOn ? CHECK_ICO : ""}</button><div class="drawer-sep"></div>`;
  $("#drawerSparten").innerHTML = SPARTEN.filter((sp) => spAllowed(rr, sp.id)).map(item).join("");
  const off = SPARTEN.filter((sp) => !spAllowed(rr, sp.id));
  $("#drawerInactive").innerHTML = off.length ? `<div class="drawer-sep"></div><div class="drawer-title">Nicht freigeschaltet</div>${off.map(item).join("")}` : "";
  $$("#drawer [data-sparte]").forEach((b) => {
    b.onclick = () => {
      const sp = b.dataset.sparte;
      if (sp !== "bv" && !spAllowed(currentRights() || {}, sp)) { toast("Keine Berechtigung für dieses Modul.", "warn", 3500); return; }
      closeDrawer();
      if (sp === st.sparte && st.view !== "settings" && !st.selectedProjectId) { window.scrollTo(0, 0); return; }
      go({ sparte: sp, view: START_VIEW[sp], selectedProjectId: null, selectedDocId: null });
    };
  });
  const ds = $("#drawerSettings");
  ds.classList.toggle("active", st.view === "settings");
  ds.querySelector(".d-check")?.remove();
  if (st.view === "settings") ds.insertAdjacentHTML("beforeend", CHECK_ICO);
  $("#drawerVer").textContent = "Stahlwork " + APP_VERSION;
  const gs = $("#gSearch"); if (gs && gs.value) { gs.value = ""; renderSearch(); }
  $("#drawer").hidden = false;
  document.body.classList.add("drawer-open");
  $("#menuBtn").setAttribute("aria-expanded", "true");
}

function closeDrawer() {
  const d = $("#drawer");
  if (!d || d.hidden) return;
  d.hidden = true;
  document.body.classList.remove("drawer-open");
  $("#menuBtn").setAttribute("aria-expanded", "false");
}

function setupDrawer() {
  $("#menuBtn").onclick = () => ($("#drawer").hidden ? openDrawer() : closeDrawer());
  $("#sparteLogo").onclick = () => ($("#drawer").hidden ? openDrawer() : closeDrawer());
  $$("#drawer [data-close]").forEach((b) => (b.onclick = closeDrawer));
  $("#drawerSettings").onclick = () => {
    closeDrawer();
    if (S.state.view === "settings") return;
    go({ view: "settings", selectedProjectId: null, selectedDocId: null });
  };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
}

/* ---------- Suche (ganze App) im Menü ----------
   BauDoc: Bauvorhaben, Dokumentationen, Archiv, PDF-Prüfcode · BauMon: Einsätze, Bühnen, Personal, Trupps, Vermieter, Krank/Urlaub */
let searchHits = [];
function buildSearch(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (s) => { const t = String(s || "").toLowerCase(); return words.every((w) => t.includes(w)); };
  const groups = [];
  const st = S.state;
  const rr = currentRights() || {};
  const pText = (p) => [p.number, p.title, p.client, p.place].filter(Boolean).join(" ");
  const pLabel = (p) => `${p.number} ${p.client || p.title}`;
  const pSub = (p) => [p.place, p.client && p.title !== p.client ? p.title : ""].filter(Boolean).join(" · ");
  const sorted = (a) => a.slice().sort((x, y) => x.number.localeCompare(y.number));
  // Bauvorhaben: in BauDoc direkt zu den Dokus, sonst zur BV-Seite (von dort in jedes Modul)
  const toDocs = st.sparte === "doc" && rr.doc;
  // Begriffe getrennt: „Bauvorhaben“ = BV-Seite, „BauDoc“ = Dokumentationen des BV
  groups.push({ title: toDocs ? "BauDoc" : "Bauvorhaben", items: sorted(st.projects.filter((p) => hit(pText(p)))).map((p) => ({ label: pLabel(p), sub: pSub(p), tag: p.fav ? "★" : "",
    act: () => go(toDocs ? { sparte: "doc", view: "projects", selectedProjectId: p.id, selectedDocId: null } : { sparte: "bv", view: "bvlist", selectedProjectId: p.id, selectedDocId: null }) })) });
  const docs = [];
  for (const p of st.projects) for (const d of p.docs || []) if (hit(`${d.title} ${pText(p)}`) && !hit(pText(p))) docs.push({ p, d });
  docs.sort((a, b) => (b.d.date || "").localeCompare(a.d.date || ""));
  const ownP = rr.doc ? ownProject() : null;
  if (ownP) {
    const od2 = (ownP.docs || []).filter((d) => hit(`${d.title} Eigene Dokus`)).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    if (od2.length) groups.push({ title: "Eigene Dokus", items: od2.map((d) => ({ label: d.title, sub: `Eigene Dokus · ${formatDateDE(d.date)}`, act: () => go({ sparte: "doc", view: "projects", selectedProjectId: OWN_ID, selectedDocId: d.id }) })) });
  }
  if (rr.doc) groups.push({ title: "Dokumentationen", items: docs.map(({ p, d }) => ({ label: d.title, sub: `${pLabel(p)} · ${formatDateDE(d.date)}`, act: () => go({ sparte: "doc", view: "projects", selectedProjectId: p.id, selectedDocId: d.id }) })) });
  groups.push({ title: "Bauvorhaben im Archiv", items: sorted(st.archivedProjects.filter((p) => hit(pText(p)))).map((p) => ({ label: pLabel(p), sub: pSub(p), tag: "Archiv", act: () => { go({ sparte: "bv", view: "archive", selectedProjectId: null, selectedDocId: null }); filterText = p.number; render(); } })) });
  if (rr.mon) for (const g of searchMon(words)) groups.push({ title: g.title, items: g.items.map((x) => ({ ...x, act: () => openSearchHit(x.kind, x.id) })) });
  if (rr.kon) for (const g of searchKon(words)) groups.push({ title: g.title, items: g.items.map((x) => ({ ...x, act: () => openKonHit(x.kind, x.id) })) });
  return groups.filter((g) => g.items.length);
}
function renderSearch() {
  const inp = $("#gSearch"), res = $("#drawerResults");
  const q = inp.value.trim();
  const on = !!q;
  $("#drawer").classList.toggle("searching", on);
  $("#gSearchClear").hidden = !on;
  res.hidden = !on;
  $("#drawerMain").hidden = on;
  $("#drawerBottom").hidden = on;
  searchHits = [];
  if (!on) { res.innerHTML = ""; return; }
  let html = "";
  // PDF-Prüfcode (z. B. 7F3A-91C2)
  if (/^[0-9a-f]{4}[\s-]?[0-9a-f]{4}$/i.test(q)) {
    const r = checkCode(normalizeCode(q));
    html += `<div class="sr-group"><div class="sr-title">PDF-Prüfcode</div><div class="card sr-code"><div class="check-result ${r.cls}">${r.html}</div></div></div>`;
  }
  const groups = q.length >= 2 || /^\d$/.test(q) ? buildSearch(q) : [];
  const MAX = 8;
  for (const g of groups) {
    html += `<div class="sr-group"><div class="sr-title">${h(g.title)} (${g.items.length})</div>`;
    for (const x of g.items.slice(0, MAX)) {
      searchHits.push(x);
      html += `<button type="button" class="sr-item" data-hit="${searchHits.length - 1}"><b>${h(x.label)}${x.tag ? `<span class="sr-tag">${h(x.tag)}</span>` : ""}</b>${x.sub ? `<small>${h(x.sub)}</small>` : ""}</button>`;
    }
    if (g.items.length > MAX) html += `<div class="sr-more">+ ${g.items.length - MAX} weitere – Suche genauer eingeben</div>`;
    html += `</div>`;
  }
  if (!html) html = `<div class="sr-empty">${q.length < 2 ? "Weiter tippen …" : `Nichts gefunden für „${h(q)}“.`}</div>`;
  // Planung: Einträge, die seit mehr als 12 Monaten vorbei sind, liegen je Jahr im Archiv – nur auf Wunsch durchsuchen
  const rr = currentRights() || {};
  const older = q.length >= 2 && ((rr.mon && monArchive.hasUnloaded()) || (rr.kon && konArchive.hasUnloaded()));
  if (older) html += `<button type="button" class="secondary small sr-older" id="srOlder">In älteren Jahren suchen</button>`;
  res.innerHTML = html;
  const ob = $("#srOlder", res);
  if (ob) ob.onclick = async () => {
    if (!navigator.onLine || !od.isSignedIn()) { toast("Ältere Jahre brauchen Netz – sie liegen online.", "warn", 4000); }
    ob.disabled = true; ob.textContent = "Lade ältere Jahre …";
    try { await Promise.all([rr.mon && monArchive.loadAll(), rr.kon && konArchive.loadAll()]); } catch (e) { console.warn(e); }
    renderSearch();
  };
  res.scrollTop = 0;
  $$("[data-hit]", res).forEach((b) => { b.onclick = () => openHit(searchHits[Number(b.dataset.hit)]); });
  $$("[data-open-pid]", res).forEach((b) => { b.onclick = () => openHit({ act: () => go({ sparte: "doc", view: "projects", selectedProjectId: b.dataset.openPid, selectedDocId: b.dataset.openDid }) }); });
}
function openHit(x) {
  if (!x) return;
  $("#gSearch").value = "";
  renderSearch();
  closeDrawer();
  x.act();
}
function setupGlobalSearch() {
  const inp = $("#gSearch");
  let t = null;
  inp.addEventListener("input", () => { clearTimeout(t); t = setTimeout(renderSearch, 120); });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); clearTimeout(t); renderSearch(); if (searchHits.length) openHit(searchHits[0]); }
    if (e.key === "Escape" && inp.value) { e.preventDefault(); e.stopPropagation(); inp.value = ""; renderSearch(); }
  });
  $("#gSearchClear").onclick = () => { inp.value = ""; renderSearch(); inp.focus(); };
  // PC: Strg+K (oder /) öffnet die Suche
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "") || (document.activeElement || {}).isContentEditable;
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
      if (isLocked()) return;
      e.preventDefault();
      if ($("#drawer").hidden) openDrawer();
      inp.focus(); inp.select();
    }
  });
}

// BauMon (Montage): Bereich in Vorbereitung
/* ---------- Anmeldung abgelaufen ----------
   Konto ist bekannt, aber Microsoft verlangt eine neue Anmeldung: Hinweis mit Knopf. */
function authExpired() { return od.isConfigured() && od.isSignedIn() && sync.status.kind === "signedout"; }
// Kein automatisches Neuanmelden (am iPhone konnte das in eine Weiterleitungs-Schleife laufen):
// die App sperrt sich und zeigt die Anmeldeseite mit Knopf „Neu anmelden“.
let wasExpired = false;
function updateAuthBar() {
  const ex = authExpired();
  if (ex === wasExpired) return;
  wasExpired = ex;
  render();
}

/* ---------- Prüfcode über die Suche ----------
   Ein 8-stelliger Code (z. B. 7F3A-91C2) in der Suche wird als Prüfcode eines PDFs geprüft. */
function searchCode() {
  const q = filterText.trim();
  return /^[0-9a-f]{4}[\s-]?[0-9a-f]{4}$/i.test(q) ? normalizeCode(q) : null;
}

function checkCode(code) {
  const st = S.state;
  const current = [], older = [];
  let notLoaded = 0;
  const seen = new Set();
  const consider = (x) => {
    if (x.cur === code) current.push(x);
    else if ((x.pdf || []).some((v) => v.code === code)) older.push(x);
  };
  const ownP = ownProject();
  for (const p of ownP ? [...allProjects(), ownP] : allProjects()) {
    const fid = p.remote && p.remote.folderId;
    if (!p.docs) { if (!(fid && st.codeIndex[fid])) notLoaded++; continue; }
    if (fid) seen.add(fid);
    const arch = st.archivedProjects.includes(p);
    for (const d of p.docs) {
      consider({ number: p.number, name: p.client || p.title, title: d.title, date: d.date, cur: contentCode(p, d), pdf: d.pdfCodes || [],
        tag: arch ? "Archiv" : "", pid: arch ? null : p.id, did: d.id });
    }
  }
  // archivierte BV, die hier nicht geladen sind oder schon ausgelagert wurden
  for (const [fid, e] of Object.entries(st.codeIndex || {})) {
    if (seen.has(fid) || !e || !Array.isArray(e.docs)) continue;
    for (const d of e.docs) {
      consider({ number: e.number, name: e.client || e.title, title: d.title, date: d.date, cur: d.cur, pdf: d.pdf || [],
        tag: e.gone ? `ausgelagert am ${formatDateDE(e.gone)}` : "Archiv", pid: null, did: null });
    }
  }
  const link = (x) => {
    const txt = `BV ${h(x.number)} ${h(x.name)} – „${h(x.title)}“ vom ${formatDateDE(x.date)}${x.tag ? ` (${h(x.tag)})` : ""}`;
    return x.pid ? `<button type="button" class="link-btn" data-open-pid="${h(x.pid)}" data-open-did="${h(x.did)}">${txt}</button>` : txt;
  };
  // alle PDF-Stände der Doku: Version, Datum, Code; gesuchter und aktueller Stand markiert
  const versions = (x) => {
    const cur = x.cur;
    const list = (x.pdf || []).map((v, i) => ({ ...v, n: i + 1 }));
    if (!list.length) return "";
    return `<ol class="pdf-versions">${list.slice().reverse().map((v) =>
      `<li class="${v.code === code ? "hit" : ""}"><span>Stand ${v.n}</span><span>${formatDateTimeDE(v.at)}</span><code>${v.code}</code>${v.code === cur ? '<em class="cur">aktuell</em>' : ""}${v.code === code ? '<em class="you">gesucht</em>' : ""}</li>`).join("")}</ol>` +
      (list[list.length - 1].code !== cur ? `<div class="muted small-note">Seit dem letzten PDF wurde die Doku geändert – für den aktuellen Stand ein neues PDF erstellen.</div>` : "");
  };
  if (current.length) return { cls: "ok", html: `✓ Prüfcode <strong>${code}</strong> entspricht dem <strong>aktuellen Stand</strong>:<br>${current.map((x) => link(x) + versions(x)).join("")}` };
  if (older.length) return { cls: "warn", html: `⚠ Prüfcode <strong>${code}</strong> gehört zu einem <strong>älteren Stand</strong> – die Dokumentation wurde danach geändert:<br>${older.map((x) => link(x) + versions(x)).join("")}` };
  return { cls: "bad", html: `✗ Zu Prüfcode <strong>${code}</strong> wurde keine Dokumentation gefunden.` +
    (notLoaded ? ` Hinweis: ${notLoaded} Bauvorhaben sind auf diesem Gerät nicht geladen – dort einmal öffnen und erneut prüfen.` : "") };
}

// Karte mit dem Prüfergebnis (nur wenn die Suche ein Prüfcode ist)
function renderCodeCheck(app) {
  const code = searchCode();
  if (!code) return false;
  const r = checkCode(code);
  const card = el(`<div class="card code-card"><h3 class="section-title">PDF-Prüfcode</h3><div id="chkResult" class="check-result ${r.cls}">${r.html}</div></div>`);
  $$("[data-open-pid]", card).forEach((b) => {
    b.onclick = () => {
      filterText = "";
      go({ sparte: "doc", view: "projects", selectedProjectId: b.dataset.openPid, selectedDocId: b.dataset.openDid });
    };
  });
  app.appendChild(card);
  return true;
}

function matches(p) {
  const q = filterText.trim().toLowerCase();
  if (!q) return true;
  const hay = (p.number + " " + p.title).toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

const SYNC_ICONS = {
  idle: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/></svg>',
  syncing: '<svg class="ico spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3"/><path d="M18 3v4h-4M6 21v-4h4"/></svg>',
  pending: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A4 4 0 0 1 17 18"/><path d="M12 12v8M9 15l3-3 3 3"/></svg>',
  offline: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A4 4 0 0 1 17 18H7z"/><path d="M4 4l16 16"/></svg>',
  error: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.01"/></svg>',
  signedout: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  off: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="2"/><path d="M11 18h2"/></svg>',
};

function updateSyncChip() {
  const chip = $("#syncChip");
  if (!chip) return;
  const s = sync.status;
  const titles = {
    off: "Daten liegen nur auf diesem Gerät",
    signedout: "Nicht angemeldet – klicken zum Anmelden",
    syncing: "Synchronisierung läuft …",
    idle: "Alles synchronisiert",
    pending: `${s.pending} Änderung(en) warten auf Upload – klicken zum Synchronisieren`,
    offline: "Keine Internetverbindung – Änderungen werden später hochgeladen",
    error: "Fehler beim Synchronisieren: " + (s.message || ""),
  };
  chip.innerHTML = SYNC_ICONS[s.kind] || "";
  if (s.kind === "pending" && s.pending) chip.insertAdjacentHTML("beforeend", `<span class="sync-cnt">${s.pending > 99 ? "99+" : s.pending}</span>`);
  chip.className = "sync-chip " + s.kind;
  chip.title = titles[s.kind] || "";
  chip.setAttribute("aria-label", titles[s.kind] || "Synchronisierung");
  const mdot = $("#menuDot");
  if (mdot) mdot.className = "sync-dot " + s.kind;
  const dsync = $("#drawerSync");
  if (dsync) dsync.textContent = titles[s.kind] ? titles[s.kind].replace(/ – klicken.*$/, "") : "Anmeldung, Synchronisierung";
  chip.onclick = () => {
    if (s.kind === "signedout") { od.login(); return; }
    if (s.kind === "error") { toast(s.message || "Unbekannter Fehler", "error", 8000); sync.run({ full: true }); return; }
    if (s.kind === "pending" || s.kind === "idle") { sync.run({ full: true }); return; }
    go({ view: "settings", selectedProjectId: null, selectedDocId: null });
  };
}

/* =========================================================
   Bauvorhaben (Modul für alle): Liste mit Suchfeld, „+ Neu“
========================================================= */
const FILTER_ICO = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
function listMatch(p, q) {
  q = (q || "").trim().toLowerCase();
  if (!q) return true;
  const hay = (p.number + " " + p.title + " " + (p.client || "") + " " + (p.place || "")).toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}
// Suchfeld über der Liste: tippt live, ohne die Seite neu aufzubauen (Fokus bleibt)
function listFilterBox(app, placeholder, onInput) {
  const box = el(`<label class="list-filter">${FILTER_ICO}<input id="listFilter" type="search" placeholder="${h(placeholder)}" autocomplete="off" enterkeyhint="search" aria-label="${h(placeholder)}" value="${h(listFilter)}" /></label>`);
  app.appendChild(box);
  const inp = $("input", box);
  inp.addEventListener("input", () => { listFilter = inp.value; onInput(); });
  return inp;
}

// kleines Auswahlmenü an einer Stelle (rechtsbündig an x), schließt bei Klick daneben
function listMenu(x, y, html, onPick) {
  document.querySelector(".quick-menu")?.remove();
  const menu = el(`<div class="quick-menu" role="menu">${html}</div>`);
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x - r.width, innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  menu.style.maxHeight = `${innerHeight - 16}px`; menu.style.overflowY = "auto";
  const close = () => { menu.remove(); document.removeEventListener("pointerdown", outside, true); window.removeEventListener("scroll", onScroll, true); };
  // Klick daneben schließt nur das Menü – der Klick löst nichts weiter aus (z. B. kein BV öffnen)
  const eat = (e) => { e.preventDefault(); e.stopPropagation(); };
  const outside = (ev) => {
    if (menu.contains(ev.target)) return;
    close();
    document.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", eat, true), 700);
  };
  const onScroll = (ev) => { if (!menu.contains(ev.target)) close(); };
  setTimeout(() => { document.addEventListener("pointerdown", outside, true); window.addEventListener("scroll", onScroll, true); }, 0);
  $$("[data-q]", menu).forEach((b) => { b.onclick = () => { close(); onPick(b.dataset.q); }; });
}
function renderBvList(app) {
  const st = S.state;
  const rr = currentRights() || {};
  const sorted = st.projects.slice().sort((a, b) => a.number.localeCompare(b.number) || a.title.localeCompare(b.title));

  app.appendChild(el(`
    <div class="page-head">
      <h1>Bauvorhaben</h1>
      <button class="${addOpen ? "secondary" : "primary"}" id="toggleAdd" type="button">${addOpen ? "Abbrechen" : "+ Neu"}</button>
    </div>`));

  if (addOpen) {
    const form = el(`
      <div class="card add-card">
        <label class="field-label" for="newNum">Neues Bauvorhaben</label>
        <div class="add-row">
          <input id="newNum" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" placeholder="BV-Nr." autocomplete="off" enterkeyhint="next" />
          <input id="newClient" type="text" placeholder="Bauherr / Auftraggeber" autocomplete="off" enterkeyhint="next" />
          <div class="place-field">
            <input id="newPlace" type="text" placeholder="Bauort" autocomplete="off" enterkeyhint="done" />
            <div class="place-list" id="newPlaceList"></div>
          </div>
          <div id="newPlBox"></div>
        </div>
        <div class="num-exists" id="numExists" hidden></div>
        <button class="primary block" id="addP" type="button">Bauvorhaben anlegen</button>
      </div>`);
    app.appendChild(form);
    const numEl = $("#newNum");
    numEl.addEventListener("input", () => {
      numEl.value = numEl.value.replace(/\D/g, "").slice(0, 5);
      // Nummer schon vergeben? -> sofort anzeigen
      const ex = numEl.value.length === 5 ? findByNumber(numEl.value) : null;
      const box = $("#numExists");
      numEl.classList.toggle("invalid", !!ex);
      box.hidden = !ex;
      box.textContent = ex ? `BV ${ex.number} gibt es schon${S.state.archivedProjects.includes(ex) ? " (im Archiv)" : ""}: ${ex.client || ex.title}${ex.place ? ", " + ex.place : ""}` : "";
    });
    // Kein automatisches Weiterspringen (Tab-Gewohnheit); Enter = nächstes Feld
    numEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#newClient").focus(); } });
    $("#addP").onclick = () => addProject();
    // Projektleiter (optional): nur Nutzer der App
    newPl = plField({ id: "newPl", placeholder: "Projektleiter (optional)" }, null);
    $("#newPlBox").appendChild(newPl);
    loadPlNames(sync.listDevices);
    newGeo = null;
    newPlaceSuggest = attachPlaceSuggest($("#newPlace"), $("#newPlaceList"), (g) => {
      newGeo = g;
      if (pickToAdd) { pickToAdd = false; addProject(); } // Auswahl nach Hinweis -> gleich anlegen
    });
    $("#newClient").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#newPlace").focus(); });
    $("#newPlace").addEventListener("keydown", (e) => { if (e.key === "Enter") addProject(); });
    // Cursor ins Nummernfeld – nur wenn noch kein Feld des Formulars aktiv ist
    setTimeout(() => { if (!form.contains(document.activeElement)) numEl.focus(); }, 50);
  }
  const t = $("#toggleAdd");
  if (t) t.onclick = () => { addOpen = !addOpen; pickToAdd = false; newGeo = null; render(); };

  const isCode = renderCodeCheck(app);
  if (isCode && !sorted.some(matches)) return;
  // Filter nach Projektleiter (Knopf rechts neben der Suche; Auswahl bleibt auf dem Gerät gemerkt)
  const plKey = (p) => (p.plMail ? "m:" + String(p.plMail).toLowerCase() : p.pl ? "n:" + p.pl : "-");
  const pls = new Map();
  for (const p of sorted) { const k = plKey(p); if (!pls.has(k)) pls.set(k, { k, name: k === "-" ? "ohne Projektleiter" : plName(p), n: 0 }); pls.get(k).n++; }
  if (st.bvPl && !pls.has(st.bvPl)) st.bvPl = null;
  const plOpts = [...pls.values()].filter((x) => x.k !== "-").sort((a, b) => a.name.localeCompare(b.name, "de", { sensitivity: "base" }));
  if (pls.has("-")) plOpts.push(pls.get("-"));
  if (sorted.length) {
    const row = el(`<div class="lf-row"></div>`);
    app.appendChild(row);
    listFilterBox(row, "BV-Nr., Bauherr oder Ort", () => fill());
    const cur = st.bvPl ? pls.get(st.bvPl) : null;
    const fb = el(`<button type="button" class="lf-btn${cur ? " on" : ""}" id="bvPlBtn" title="Nach Projektleiter filtern" aria-haspopup="menu"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/></svg><span>${cur ? h(cur.name) : "PL"}</span></button>`);
    row.appendChild(fb);
    fb.onclick = () => {
      const html = `<div class="qm-head">Projektleiter</div><button type="button" data-q=""${!st.bvPl ? ' class="qm-on"' : ""}>Alle</button>` + plOpts.map((x) => `<button type="button" data-q="${h(x.k)}"${st.bvPl === x.k ? ' class="qm-on"' : ""}>${h(x.name)} <span class="muted">(${x.n})</span></button>`).join("");
      const r = fb.getBoundingClientRect();
      listMenu(r.right, r.bottom + 4, html, (q) => { st.bvPl = q || null; saveSoon(); render(); });
    };
  }
  const list = el(`<div class="card list-card"></div>`);
  app.appendChild(list);
  const fill = () => {
    list.innerHTML = "";
    if (filterText.trim()) {
      const info = el(`<div class="muted list-info">Prüfcode: „${h(filterText.trim())}“ <button type="button" class="link-btn" id="clearFilter">Alle zeigen</button></div>`);
      info.querySelector("#clearFilter").onclick = () => { filterText = ""; render(); };
      list.appendChild(info);
    }
    const shown = sorted.filter((p) => matches(p) && listMatch(p, listFilter) && (!st.bvPl || plKey(p) === st.bvPl));
    if (!sorted.length) {
      list.appendChild(el(`<div class="empty"><div class="empty-icon">▦</div><p><strong>Noch keine Bauvorhaben.</strong></p>
         <p class="muted">Mit „+ Neu“ das erste Bauvorhaben anlegen.</p></div>`));
    } else if (!shown.length) list.appendChild(el(`<p class="muted">Keine Treffer.</p>`));
    shown.forEach((p) => list.appendChild(projectRow(p, { star: !!rr.doc, meta: rr.doc ? docsMeta(p) : "", side: bvRowSide(p, rr), fixed: true,
      open: () => go({ sparte: "bv", view: "bvlist", selectedProjectId: p.id, selectedDocId: null }, { scroll: false }) })));
  };
  fill();
}

// Kurzinfo je BV in der Bauvorhaben-Liste: was in den Modulen los ist (breit: rechte Spalte)
function bvRowSide(p, rr) {
  const parts = [];
  const mon = rr.mon && p.number ? monInfo(p.number) : null;
  const kon = rr.kon && p.number ? konInfo(p.number) : null;
  const ter = rr.ter && p.number ? terInfo(p.number) : null;
  // Projektleiter (Grunddaten, für alle), dann wie im Menü: Terminplan, Konstruktion, Montage
  if (p.pl) parts.push(`<span class="muted">Projektleiter: ${h(plName(p))}</span>`);
  if (ter) parts.push(`<span class="muted">${h(ter.text)}</span>`);
  if (kon) parts.push(`<span class="muted">${h(kon.text)}</span>`);
  if (mon) parts.push(`<span class="muted">${h(mon.text)}</span>`);
  return parts.join("");
}

/* =========================================================
   BauDoc: Startseite = Favoriten (+ Suche in allen BV)
========================================================= */
// Hinweis: als Projektleiter neu zugewiesene BV wurden zu den Favoriten hinzugefügt (siehe pl.js)
function renderPlHint(app) {
  const st = S.state;
  const xs = (Array.isArray(st.plHint) ? st.plHint : []).filter((x) => x && findProject(x.id));
  if (!xs.length) { if (st.plHint && st.plHint.length) { st.plHint = []; saveSoon(); } return; }
  for (const x of xs) {
    const p = findProject(x.id);
    const c = el(`<div class="card hint-pl"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.9 6.2.7-4.6 4.3 1.2 6.1L12 17l-5.6 3 1.2-6.1L3 9.6l6.2-.7z"/></svg>
      <div class="grow"><b>Neues BV als Projektleiter zugewiesen:</b> <span class="bv-num">${h(p.number)}</span> ${h(p.title)}<div class="muted small-note">Zu den Favoriten hinzugefügt – lässt sich wie gewohnt wieder entfernen.</div></div>
      <button type="button" class="secondary small" data-open>Öffnen</button><button type="button" class="icon-btn" data-x aria-label="Hinweis schließen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`);
    const drop = () => { st.plHint = (st.plHint || []).filter((y) => y.id !== x.id); saveSoon(); };
    $("[data-open]", c).onclick = () => { drop(); go({ sparte: "doc", view: "projects", selectedProjectId: p.id, selectedDocId: null }); };
    $("[data-x]", c).onclick = () => { drop(); c.remove(); };
    app.appendChild(c);
  }
}
function renderDocHome(app) {
  const st = S.state;
  const sorted = st.projects.slice().sort((a, b) => a.number.localeCompare(b.number) || a.title.localeCompare(b.title));
  const favs = sorted.filter((p) => p.fav);
  app.appendChild(el(`<div class="page-head"><h1>Meine Bauvorhaben</h1></div>`));
  renderPlHint(app);
  const isCode = renderCodeCheck(app);
  if (isCode && !sorted.some(matches)) return;
  if (!favs.length && !listFilter.trim() && !filterText.trim()) {
    const box = el(`<div class="card"><div class="empty"><div class="empty-icon">☆</div><p><strong>Noch keine Favoriten.</strong></p>
      <p class="muted">Unter „Bauvorhaben“ die eigenen Bauvorhaben mit dem Stern markieren – sie erscheinen dann hier. Favoriten sind auch ohne Netz verfügbar.</p>
      <p><button class="primary" type="button" id="toBv">Zu den Bauvorhaben</button></p>
      <p class="muted">Oder ein anderes Bauvorhaben suchen:</p></div></div>`);
    app.appendChild(box);
    $("#toBv").onclick = () => go({ sparte: "bv", view: "bvlist", selectedProjectId: null, selectedDocId: null });
  }
  listFilterBox(app, "BV-Nr. oder Name suchen", () => fill());
  const list = el(`<div class="card list-card"></div>`);
  const more = el(`<div class="card list-card"></div>`);
  app.appendChild(list);
  app.appendChild(more);
  const fill = () => {
    list.innerHTML = ""; more.innerHTML = "";
    if (filterText.trim()) {
      const info = el(`<div class="muted list-info">Prüfcode: „${h(filterText.trim())}“ <button type="button" class="link-btn" id="clearFilter">Alle zeigen</button></div>`);
      info.querySelector("#clearFilter").onclick = () => { filterText = ""; render(); };
      list.appendChild(info);
    }
    const q = listFilter.trim();
    const shown = favs.filter((p) => matches(p) && listMatch(p, q));
    // andere BV erst ab einer Eingabe (sonst wäre es wieder die ganze Liste)
    const others = q || filterText.trim() ? sorted.filter((p) => !p.fav && matches(p) && listMatch(p, q)) : [];
    // archivierte BV auch finden (nur Hinweis + Weg ins Archiv; Dokus dort nur ansehen/wiederherstellen)
    const arch = q ? st.archivedProjects.filter((p) => listMatch(p, q)).sort((a, b) => a.number.localeCompare(b.number)) : [];
    if (favs.length && !shown.length) list.appendChild(el(`<p class="muted">Keine Treffer in den Favoriten.</p>`));
    shown.forEach((p) => list.appendChild(projectRow(p)));
    list.hidden = !favs.length && !filterText.trim();
    more.hidden = !q && !filterText.trim();
    if (!more.hidden) {
      more.appendChild(el(`<h3 class="section-title">Weitere Bauvorhaben</h3>`));
      if (!others.length && !arch.length) more.appendChild(el(`<p class="muted">Keine weiteren Treffer.</p>`));
      others.slice(0, 50).forEach((p) => more.appendChild(projectRow(p)));
      arch.slice(0, 20).forEach((p) => more.appendChild(projectRow(p, { star: false,
        meta: `<span class="muted"><span class="arch-tag">Archiv</span> im Archiv – zum Ansehen oder Wiederherstellen öffnen</span>`,
        open: () => { go({ sparte: "bv", view: "archive", selectedProjectId: null, selectedDocId: null }); filterText = p.number; render(); } })));
      if (others.length > 50) more.appendChild(el(`<p class="muted">… und ${others.length - 50} weitere – bitte genauer suchen.</p>`));
    }
  };
  fill();
  // eigene Dokus ohne BV (nur für den angemeldeten Nutzer)
  const own = ownProject(true);
  if (own) {
    const card = el(`<div class="card list-card own-card"><h3 class="section-title">Eigene Dokus</h3></div>`);
    const known = (Array.isArray(own.docs) && own.docs.length) || (own.summary && own.summary.docs);
    const row = el(`
      <div class="project-item own-item" data-own="1">
        <span class="own-ico" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24"><path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12" r="2.2"/><path d="M8.5 17c.6-1.7 2-2.6 3.5-2.6s2.9.9 3.5 2.6"/></svg></span>
        <div class="p-info">
          <div class="p-title">Eigene Dokus</div>
          <div class="p-meta">${known ? docsMeta(own) : `<span class="muted">Dokus ohne Bauvorhaben – nur in der eigenen App sichtbar</span>`}</div>
        </div>
        <span class="chevron" aria-hidden="true">›</span>
      </div>`);
    row.onclick = () => go({ sparte: "doc", view: "projects", selectedProjectId: OWN_ID, selectedDocId: null });
    card.appendChild(row);
    app.appendChild(card);
  }
}

// "3 Dokumentationen · zuletzt 19.11.2026" – auch für BV, deren Inhalt noch nicht geladen ist
function docsMeta(p) {
  let n = null, last = 0;
  if (Array.isArray(p.docs)) {
    n = p.docs.length;
    last = p.docs.reduce((mx, d) => Math.max(mx, Date.parse(d.date) || 0), 0);
  } else if (p.summary) {
    n = p.summary.docs;
    last = Date.parse(p.summary.last) || 0;
  }
  const cloud = p.docs === null ? `<span class="cloud-wrap" title="Inhalt liegt online und wird beim Öffnen geladen"><svg class="ico cloud-hint" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A4 4 0 0 1 17 18H7z"/></svg></span>` : "";
  if (n === null) return `<span class="meta-line">${cloud}<span class="muted">Wird beim Öffnen geladen</span></span>`;
  return `<span class="meta-line">${cloud}<span class="muted">${n} ${n === 1 ? "Doku" : "Dokus"}${last ? " · zuletzt " + formatDateDE(last) : ""}</span></span>`;
}

function projectRow(p, opt = {}) {
  const meta = opt.meta != null ? opt.meta : docsMeta(p);
  const star = opt.star !== false;
  // Noch nicht hochgeladen: Sanduhr rechts neben dem Pfeil (ändert die Zeilenhöhe nicht)
  const pending = p.dirty && od.isConfigured();
  const pend = pending ? `<span class="p-pend" title="Noch nicht hochgeladen" aria-label="Noch nicht hochgeladen">⏳</span>` : "";
  const row = el(`
    <div class="project-item ${opt.fixed ? "p-fixed" : ""} ${pending ? "has-pend" : ""} ${justAdded === p.id ? "flash" : ""}" data-pid="${h(p.id)}">
      ${star ? `<button class="fav-btn ${p.fav ? "is-fav" : ""}" type="button" data-a="fav" aria-label="Favorit umschalten"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.9 6.2.7-4.6 4.3 1.2 6.1L12 17l-5.6 3 1.2-6.1L3 9.6l6.2-.7z"/></svg></button>` : ""}
      <div class="p-info">
        <div class="p-title"><span class="bv-num">${h(p.number)}</span> ${h(p.client || p.title)}</div>
        ${p.place || opt.fixed ? `<div class="p-place">${h(p.place || "") || "&nbsp;"}</div>` : ""}
        ${meta || !opt.fixed ? `<div class="p-meta">${meta}</div>` : ""}
      </div>
      ${opt.side != null ? `<div class="p-side">${opt.side}</div>` : ""}
      ${pend}<span class="chevron" aria-hidden="true">›</span>
    </div>`);
  row.onclick = (e) => {
    const a = e.target.closest("[data-a]");
    if (a) { e.stopPropagation(); toggleFav(p); return; }
    if (opt.open) opt.open();
    else go({ sparte: "doc", view: "projects", selectedProjectId: p.id, selectedDocId: null });
  };
  return row;
}

let newPlaceSuggest = null;
let newPl = null; // PL-Feld im Formular „Neues Bauvorhaben“
let pickToAdd = false;
let adding = false;

async function addProject() {
  if (adding) return;
  const num = $("#newNum").value.trim();
  const client = $("#newClient").value.trim();
  const place = $("#newPlace").value.trim();
  if (!/^\d{5}$/.test(num)) {
    toast("Bitte eine 5-stellige Bauvorhaben-Nummer eingeben (nur Ziffern).", "warn");
    $("#newNum").focus();
    return;
  }
  if (!client) {
    toast("Bitte Bauherr / Auftraggeber eingeben.", "warn");
    $("#newClient").focus();
    return;
  }
  if (!place) {
    toast("Bitte den Bauort eingeben.", "warn");
    $("#newPlace").focus();
    return;
  }
  const ex = findByNumber(num);
  if (ex) {
    const where = S.state.archivedProjects.includes(ex) ? " (im Archiv)" : "";
    toast(`Bauvorhaben ${num} existiert bereits${where}: ${ex.number} ${ex.title}`, "warn", 6000);
    return;
  }
  // Bauort immer aus der Vorschlagsliste (damit das BV auf der Karte erscheint):
  // eindeutiger Vorschlag -> automatisch übernehmen, mehrere -> auswählen lassen
  let geo = newGeo && newGeo.place === place ? newGeo : null;
  if (!geo) {
    if (!navigator.onLine) {
      toast("Offline: BV wird ohne Kartenposition angelegt. Den Ort später im BV aus der Liste wählen.", "warn", 7000);
    } else {
      let res = null;
      adding = true;
      try { res = await searchPlaces(place); } catch (e) { console.warn("Ortssuche", e); } finally { adding = false; }
      if (!$("#newPlace")) return; // Formular inzwischen geschlossen
      if (res === null) {
        toast("Ortssuche nicht erreichbar – BV wird ohne Kartenposition angelegt.", "warn", 7000);
      } else if (res.length === 1) {
        geo = placeToGeo(res[0]);
        $("#newPlace").value = geo.place;
      } else if (!res.length) {
        toast(`Ort „${place}“ nicht gefunden – bitte Schreibweise prüfen.`, "warn", 6000);
        $("#newPlace").focus();
        return;
      } else {
        toast("Mehrere Orte passen – bitte den Ort aus der Liste wählen.", "warn", 6000);
        $("#newPlace").focus();
        pickToAdd = true;
        if (newPlaceSuggest) newPlaceSuggest.show(res);
        return;
      }
    }
  }
  const p = pushNewProject(num, client, place, geo, newPl && newPl.value());
  addOpen = false;
  justAdded = p.id;
  render();
  toast(`BV ${p.number} angelegt.`, "info", 2500);
  const row = $(`.project-item[data-pid="${CSS.escape(p.id)}"]`);
  if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
  setTimeout(() => { justAdded = null; }, 2500);
}

// mailto öffnen, ohne die "Seite verlassen?"-Rückfrage auszulösen
let mailOpening = false;
function openMail(url) {
  mailOpening = true;
  setTimeout(() => { mailOpening = false; }, 1500);
  location.href = url;
}

// BV schnell anlegen (z. B. aus BauMon): gleiche Regeln wie in BauDoc.
// Ergebnis: { p } | { error, field } | { pick: [Orte] } (mehrere Orte passen -> auswählen lassen)
// neues BV in die Liste: mit „angelegt am/von“ (Hinweis „Neue Bauvorhaben“ in BauKon) und optional dem PL
function pushNewProject(num, client, place, geo, pl) {
  const p = newProject(num, client, geo ? geo.place : place);
  if (geo) { p.geo = geo; S.state.mapDirty = true; }
  p.createdAt = Date.now();
  p.createdBy = String((od.getAccount() || {}).username || "").toLowerCase();
  if (pl && pl.name && pl.mail) setPl(p, pl.name, pl.mail);
  S.state.projects.push(p);
  touchProject(p);
  favoritesChanged();
  return p;
}
async function quickCreateBV({ num, client, place, geo, pl }) {
  num = String(num || "").trim(); client = String(client || "").trim(); place = String(place || "").trim();
  if (!/^\d{5}$/.test(num)) return { error: "Bitte eine 5-stellige Bauvorhaben-Nummer eingeben (nur Ziffern).", field: "num" };
  if (!client) return { error: "Bitte Bauherr / Auftraggeber eingeben.", field: "client" };
  if (!place) return { error: "Bitte den Bauort eingeben.", field: "place" };
  const ex = findByNumber(num);
  if (ex) return { error: `Bauvorhaben ${num} existiert bereits${S.state.archivedProjects.includes(ex) ? " (im Archiv)" : ""}: ${ex.number} ${ex.title}`, field: "num" };
  if (!(geo && geo.place === place)) {
    geo = null;
    if (navigator.onLine) {
      let res = null;
      try { res = await searchPlaces(place); } catch (e) { console.warn("Ortssuche", e); }
      if (res && res.length === 1) geo = placeToGeo(res[0]);
      else if (res && !res.length) return { error: `Ort „${place}“ nicht gefunden – bitte Schreibweise prüfen.`, field: "place" };
      else if (res && res.length > 1) return { pick: res };
      else toast("Ortssuche nicht erreichbar – BV wird ohne Kartenposition angelegt.", "warn", 6000);
    } else toast("Offline: BV wird ohne Kartenposition angelegt.", "warn", 6000);
  }
  const p = pushNewProject(num, client, place, geo, pl);
  sync.schedule(1500);
  return { p };
}

function toggleFav(p) {
  p.fav = !p.fav;
  favoritesChanged();
  render();
  toast(p.fav ? `${p.number} ist jetzt Favorit – wird auf diesem Gerät gespeichert.` : `${p.number} ist kein Favorit mehr.`, "info", 2500);
  sync.refreshStatus();
  if (p.fav) sync.schedule(300, { full: true });
  else { sync.freeLocal(p).catch((e) => console.warn(e)); sync.schedule(1500); }
}

/* =========================================================
   Ortsvorschläge (Bauort)
========================================================= */
let newGeo = null;
const PIN_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

function showPlaceGeo(p) {
  const box = $("#placeGeo");
  if (!box || !p) return;
  const typed = ($("#projPlace") || {}).value;
  const valid = geoValid(p) && (typed === undefined || typed.trim() === p.place);
  box.className = "place-geo" + (valid ? " ok" : "");
  box.innerHTML = valid
    ? `${PIN_ICON} Auf der Karte: ${h(p.geo.label || p.geo.place)}`
    : `${PIN_ICON} Ort aus den Vorschlägen wählen, damit das BV auf der Karte erscheint`;
}

// Ortsvorschlag -> Kartenposition
function placeToGeo(r) {
  return { lat: r.lat, lon: r.lon, place: r.name, label: r.ctx ? `${r.name}, ${r.ctx}` : r.name };
}

function attachPlaceSuggest(input, list, onPick) {
  let timer = null;
  let seq = 0;
  const close = () => { list.innerHTML = ""; };
  const show = (res) => {
    list.innerHTML = res.map((r, i) => `<button type="button" class="place-opt" data-i="${i}">${h(r.name)}${r.ctx ? `<span>${h(r.ctx)}</span>` : ""}</button>`).join("");
    $$(".place-opt", list).forEach((b) => {
      // pointerdown statt click: Auswahl vor dem Verlassen des Feldes
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const g = placeToGeo(res[Number(b.dataset.i)]);
        input.value = g.place;
        close();
        onPick(g);
      });
    });
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { close(); return; }
    timer = setTimeout(async () => {
      if (!navigator.onLine) { list.innerHTML = `<div class="place-msg">Ortsvorschläge nur mit Internet</div>`; return; }
      const my = ++seq;
      list.innerHTML = `<div class="place-msg">Suche …</div>`;
      try {
        const res = await searchPlaces(q);
        if (my !== seq || document.activeElement !== input) { if (my === seq) close(); return; }
        if (!res.length) { list.innerHTML = `<div class="place-msg">Kein Ort gefunden</div>`; return; }
        show(res);
      } catch (e) {
        if (my === seq) list.innerHTML = `<div class="place-msg">${h(e.message)}</div>`;
      }
    }, 450);
  });
  input.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== input) close(); }, 150));
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  return { show, close };
}

/* =========================================================
   Karte
========================================================= */
let mapInstance = null;
let mapView = null; // zuletzt gezeigter Ausschnitt

// Farben der Pins: gold = Favoriten, grau = weitere, weiß = Archiv (gleicher Umriss)
// Pins und angehängte Kreise einheitlich: ganz grau, ganz gold bzw. ganz weiß (Zahl direkt darauf)
const PIN_STYLE = {
  fav: { fill: "#d6a21c", stroke: "#fff", text: "#fff" },
  other: { fill: "#8d8c87", stroke: "#fff", text: "#fff" },
  archive: { fill: "#fff", stroke: "#8d8c87", text: "#5f5e59" },
  montage: { fill: "#cb3130", stroke: "#fff", text: "#fff" }, // laufende Montage: Bühler-Rot
};

// Pin mit Anzahl im Kopf; optional goldenes Abzeichen oben rechts (Anzahl Favoriten)
// schlanke Form (24 x 34 px), damit viele Pins wenig von der Karte verdecken
// Grundfarbe: grau, wenn aktive BV (ohne Montage/Favorit) da sind; sonst rot (nur laufende Montagen),
// gold (nur Favoriten) bzw. weiß (nur Archiv). Jede Zahl zählt nur ihre eigene Art.
// Weitere Arten am selben Ort als Abzeichen: rot = laufende Montagen, gold = Favoriten, weiß = Archiv.
function pinIcon(L, counts, cluster = false) {
  const kind = counts.other ? "other" : counts.montage ? "montage" : counts.fav ? "fav" : "archive";
  const st = PIN_STYLE[kind];
  const count = counts[kind];
  const num = (v) => (v > 99 ? "99+" : String(v));
  // Sammel-Pin (mehrere Orte): zweiter, leicht versetzter Umriss dahinter ("Stapel")
  const stack = cluster ? `<path transform="translate(2.6 -1.6)" d="M12 33s9.5-10.2 9.5-20.3A9.5 9.5 0 0 0 2.5 12.7C2.5 22.8 12 33 12 33z" fill="${st.fill}" stroke="${st.stroke}" stroke-width="1.6" opacity=".55"/>` : "";
  const n = num(count);
  const size = n.length >= 3 ? 7.2 : n.length === 2 ? 9.4 : 10.8;
  const body = `${stack}
      <path d="M12 33s9.5-10.2 9.5-20.3A9.5 9.5 0 0 0 2.5 12.7C2.5 22.8 12 33 12 33z" fill="${st.fill}" stroke="${st.stroke}" stroke-width="1.6"/>
      <text x="12" y="12.6" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-weight="700" font-size="${size}" fill="${st.text}">${n}</text>`;
  const badges = [];
  if (kind !== "montage" && counts.montage) badges.push({ v: counts.montage, ...PIN_STYLE.montage, k: "mon" });
  if (kind !== "fav" && counts.fav) badges.push({ v: counts.fav, ...PIN_STYLE.fav, k: "fav" });
  if (kind !== "archive" && counts.archive) badges.push({ v: counts.archive, ...PIN_STYLE.archive, k: "arch" });
  const data = `data-kind="${kind}" data-count="${n}" data-fav="${badges.find((b) => b.k === "fav")?.v || ""}" data-arch="${badges.find((b) => b.k === "arch")?.v || ""}" data-mon="${badges.find((b) => b.k === "mon")?.v || ""}" data-cluster="${cluster ? 1 : ""}"`;
  if (!badges.length) {
    if (cluster) {
      return L.divIcon({ className: "", html: `<div class="pin" ${data}><svg viewBox="0 -2 28 36" width="28" height="36" aria-hidden="true">${body}</svg></div>`,
        iconSize: [28, 36], iconAnchor: [12, 35], popupAnchor: [0, -30] });
    }
    return L.divIcon({ className: "", html: `<div class="pin" ${data}><svg viewBox="0 0 24 34" width="24" height="34" aria-hidden="true">${body}</svg></div>`,
      iconSize: [24, 34], iconAnchor: [12, 33], popupAnchor: [0, -30] });
  }
  // Abzeichen rechts am Pin untereinander (rot, gold, weiß)
  const H = 28 + 8 * badges.length; // 1 → 36, 2 → 44, 3 → 52
  const marks = badges.map((b, i) => {
    const t = num(b.v);
    const fs = t.length >= 3 ? 5.6 : t.length === 2 ? 7.2 : 8.2;
    const r = t.length >= 2 ? 7.5 : 6.8;
    const cx = 34 - r - 1.2, cy = 8.7 + i * 16;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${b.fill}" stroke="${b.stroke}" stroke-width="1.6"/>
      <text x="${cx}" y="${cy + 0.2}" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-weight="700" font-size="${fs}" fill="${b.text}">${t}</text>`;
  }).join("");
  const dy = H - 34;
  return L.divIcon({ className: "", html: `<div class="pin mixed" ${data}><svg viewBox="0 0 34 ${H}" width="34" height="${H}" aria-hidden="true">
      <g transform="translate(0 ${dy})">${body}</g>${marks}
    </svg></div>`, iconSize: [34, H], iconAnchor: [12, H - 1], popupAnchor: [0, -(H - 5)] });
}

// Startausschnitt: Altensteig in der Mitte, ca. 65 km Umkreis (Karlsruhe, Stuttgart, Straßburg)
const MAP_HOME = { lat: 48.5866, lon: 8.6046, radiusKm: 65 };
function homeBounds() {
  const dLat = MAP_HOME.radiusKm / 111.32;
  const dLon = MAP_HOME.radiusKm / (111.32 * Math.cos((MAP_HOME.lat * Math.PI) / 180));
  return [[MAP_HOME.lat - dLat, MAP_HOME.lon - dLon], [MAP_HOME.lat + dLat, MAP_HOME.lon + dLon]];
}
let updating = false; // "Jetzt aktualisieren" gedrückt
let lastRenderedView = null;
let currentRenderedView = null;

function renderMap(app) {
  // Karte neu geöffnet -> Startausschnitt; nur innerhalb der Karte (z. B. nach Abgleich) Ausschnitt behalten
  const stay = lastRenderedView === "map";
  if (mapInstance) {
    try { if (stay) mapView = { c: mapInstance.getCenter(), z: mapInstance.getZoom() }; mapInstance.remove(); } catch {}
    mapInstance = null;
  }
  if (!stay) mapView = null;
  const st = S.state;
  const rr = currentRights() || {};
  // Welche Arten werden angezeigt? (wird gemerkt)
  if (!st.mapFilter || typeof st.mapFilter !== "object") st.mapFilter = { fav: true, other: true, archive: false };
  const f = st.mapFilter;
  // ohne BauDoc-Recht gibt es keine Favoriten -> wie „Bauvorhaben“ behandeln
  // laufende Montage (heute) = eigene Art mit roten Pins; ohne BauDoc-Recht gibt es keine Favoriten
  if (f.montage === undefined) f.montage = true;
  // Farbe: laufende Montage (rot) vor Favorit (gold) – nur wenn der jeweilige Knopf an ist
  const kindOf = (p) => (st.archivedProjects.includes(p) ? "archive" : rr.mon && f.montage && montageLaeuft(p.number) ? "montage" : rr.doc && f.fav && p.fav ? "fav" : "other");
  // „Bauvorhaben“ = alle aktiven BV (inkl. Favoriten und laufender Montagen);
  // „Favoriten“/„Montagen“ färben diese ein – ist „Bauvorhaben“ aus, nur diese zeigen
  const visible = (p) => { const k = kindOf(p); return k === "archive" ? f.archive : f.other || k !== "other"; };
  const list = [...st.projects, ...st.archivedProjects].filter((p) => visible(p) && matches(p));
  const onMap = list.filter(geoValid);
  const missing = list.filter((p) => !geoValid(p));

  // am Handy Kurzform (BV, Fav, Mon, Arc)
  const chip = (key, label, cls, short) => `<button type="button" class="map-chip ${cls} ${f[key] ? "on" : ""}" data-filter="${key}" aria-pressed="${f[key] ? "true" : "false"}" title="${h(label)}"><span class="map-dot"></span><span class="lg">${h(label)}</span><span class="sm">${h(short)}</span></button>`;
  app.appendChild(el(`
    <div class="page-head map-head"><h1>Karte</h1>
      <div class="map-filter" role="group" aria-label="Anzeigen">
        ${chip("other", "Bauvorhaben", "c-other", "BV")}${rr.doc ? chip("fav", "Favoriten", "c-fav", "Fav") : ""}${rr.mon ? chip("montage", "Laufende Montagen", "c-mont", "Mon") : ""}${chip("archive", "Archiv", "c-arch", "Arc")}
      </div>
    </div>`));
  $$(".map-chip").forEach((b) => {
    b.onclick = () => {
      f[b.dataset.filter] = !f[b.dataset.filter];
      saveSoon();
      render(); // Ausschnitt bleibt erhalten
    };
  });
  const card = el(`
    <div class="card map-card">
      <div id="map"></div>
      ${missing.length ? `<div class="map-info"><button class="map-missing" id="mapMissing" type="button">${missing.length} BV ohne Kartenposition</button></div>` : ""}
    </div>`);
  app.appendChild(card);

  const mm = $("#mapMissing");
  if (mm) mm.onclick = () => {
    const names = missing.slice(0, 12).map((p) => `${p.number} ${p.client || p.title}${p.place ? " (" + p.place + ")" : ""}`).join("\n");
    alert(`Ohne Kartenposition:\n\n${names}${missing.length > 12 ? "\n…" : ""}\n\nIm BV beim Bauort einen Ort aus den Vorschlägen wählen.`);
  };

  if (!navigator.onLine) {
    $("#map").innerHTML = `<div class="empty"><p class="muted">Die Karte braucht eine Internetverbindung.</p></div>`;
    return;
  }

  loadLeaflet().then((L) => {
    const box = $("#map");
    if (!box || S.state.view !== "map") return;
    const map = L.map(box, { zoomControl: true, attributionControl: true, zoomSnap: 0.25, zoomDelta: 1 });
    mapInstance = map;
    if (navigator.webdriver) window.__bdMap = map; // nur für automatische Tests
    L.tileLayer(TILE_URL, { maxZoom: 18, attribution: TILE_ATTRIBUTION, referrerPolicy: "strict-origin-when-cross-origin" }).addTo(map);

    // je Ort gruppieren; Favoriten (gold) und weitere (grau) als zwei Pins nebeneinander
    const groups = new Map();
    for (const p of onMap) {
      const k = p.geo.lat.toFixed(4) + "," + p.geo.lon.toFixed(4);
      if (!groups.has(k)) groups.set(k, { lat: p.geo.lat, lon: p.geo.lon, place: p.geo.place, montage: [], fav: [], other: [], archive: [] });
      groups.get(k)[kindOf(p)].push(p);
    }
    const byNum = (a, b) => a.number.localeCompare(b.number);
    // nahe beieinander liegende Orte automatisch zu einem Sammel-Pin zusammenfassen
    const clusters = L.markerClusterGroup({
      maxClusterRadius: 42,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: true,
      disableClusteringAtZoom: 14,
      iconCreateFunction: (c) => {
        const sum = { montage: 0, fav: 0, other: 0, archive: 0 };
        for (const mk of c.getAllChildMarkers()) for (const k in sum) sum[k] += mk.options.counts[k];
        return pinIcon(L, sum, true);
      },
    });
    for (const g of groups.values()) {
      const total = g.montage.length + g.fav.length + g.other.length + g.archive.length;
      // ein Pin je Ort, gleicher Umriss: Farbe nach der "wichtigsten" Art,
      // Favoriten als goldenes Abzeichen, wenn noch andere Arten am selben Ort sind
      const counts = { montage: g.montage.length, fav: g.fav.length, other: g.other.length, archive: g.archive.length };
      const icon = pinIcon(L, counts);
      const m = L.marker([g.lat, g.lon], { icon, title: `${g.place}: ${total} BV${g.montage.length ? " · Montage läuft" : ""}`, counts });
      clusters.addLayer(m);
      const sorted = [...g.montage.sort(byNum), ...g.fav.sort(byNum), ...g.other.sort(byNum), ...g.archive.sort(byNum)];
      m.bindPopup(`<div class="map-pop"><h4>${h(g.place)} · ${total} BV</h4>${sorted.map((p) => {
        const arch = st.archivedProjects.includes(p);
        const mon = rr.mon ? monInfo(p.number) : null;
        const monBtn = rr.mon && p.number;
        const kon = rr.kon && p.number ? konInfo(p.number) : null;
        const ter = rr.ter && p.number ? terInfo(p.number) : null;
        return `<div class="mp-row"><div class="mp-name">${p.fav && !arch ? '<span class="star">★</span>' : ""}<span class="bv-num">${h(p.number)}</span> ${h(p.client || p.title)}${arch ? ' <span class="arch-tag">Archiv</span>' : ""}</div>
          ${mon ? `<div class="mp-sub">${h(mon.text)}</div>` : ""}${kon ? `<div class="mp-sub">${h(kon.text)}</div>` : ""}${ter ? `<div class="mp-sub">${h(ter.text)}</div>` : ""}
          <div class="mp-acts">${rr.doc ? `<button type="button" data-pid="${h(p.id)}" data-arch="${arch ? 1 : ""}">BauDoc</button>` : ""}${monBtn ? `<button type="button" data-monbv="${h(p.number)}" data-montitle="${h(p.title)}">BauMon</button>` : ""}${rr.kon && p.number ? `<button type="button" data-konbv="${h(p.number)}" data-kontitle="${h(p.title)}">BauKon</button>` : ""}${rr.ter && p.number ? `<button type="button" data-terbv="${h(p.number)}" data-tertitle="${h(p.title)}">BauTer</button>` : ""}</div></div>`;
      }).join("")}</div>`);
    }
    map.addLayer(clusters);
    map.on("popupopen", (e) => {
      $$("[data-monbv]", e.popup.getElement()).forEach((b) => { b.onclick = () => openBVinMon(b.dataset.monbv, b.dataset.montitle); });
      $$("[data-konbv]", e.popup.getElement()).forEach((b) => { b.onclick = () => openBVinKon(b.dataset.konbv, b.dataset.kontitle); });
      $$("[data-terbv]", e.popup.getElement()).forEach((b) => { b.onclick = () => openBVinTer(b.dataset.terbv, b.dataset.tertitle); });
      $$("[data-pid]", e.popup.getElement()).forEach((b) => {
        b.onclick = () => {
          if (b.dataset.arch) {
            // archiviertes BV: im Archiv zeigen
            const ap = S.state.archivedProjects.find((x) => x.id === b.dataset.pid);
            go({ sparte: "bv", view: "archive", selectedProjectId: null, selectedDocId: null });
            filterText = ap ? ap.number : "";
            render();
          } else {
            go({ sparte: "doc", view: "projects", selectedProjectId: b.dataset.pid, selectedDocId: null });
          }
        };
      });
    });
    if (mapView) map.setView(mapView.c, mapView.z);
    else map.setView([MAP_HOME.lat, MAP_HOME.lon], map.getBoundsZoom(homeBounds(), false)); // Altensteig genau in der Mitte
  }).catch((e) => {
    const box = $("#map");
    if (box) box.innerHTML = `<div class="empty"><p class="muted">${h(e.message)}</p></div>`;
  });
}

/* =========================================================
   Archiv
========================================================= */
function renderArchive(app) {
  const rr = currentRights() || {};
  app.appendChild(el(`
    <div class="page-head">
      <h1>Archiv</h1>
    </div>`));
  // Sprung aus Suche/Karte (BV-Nr.) -> ins Suchfeld übernehmen (dort sichtbar und löschbar)
  if (filterText.trim() && !searchCode()) { listFilter = filterText.trim(); filterText = ""; }
  if (renderCodeCheck(app) && !S.state.archivedProjects.some(matches)) return;
  const all = S.state.archivedProjects.slice().sort((a, b) => a.number.localeCompare(b.number));
  const canDel = bvMod.canDelete(rr);
  // Aufbewahrungsfrist (5 Jahre) abgelaufen: oben als Erinnerung – nur für die, die löschen dürfen
  const oldBox = el(`<div></div>`);
  app.appendChild(oldBox);
  if (all.length) listFilterBox(app, "BV-Nr., Bauherr oder Ort", () => fill());
  const list = el(`<div class="card list-card"></div>`);
  app.appendChild(list);
  const archLine = (p) => {
    const est = bvMod.estArchived(p);
    const a = Number(p.statusAt) > 0 ? `archiviert am ${formatDateDE(p.statusAt)}${p.statusBy ? ` von ${h(userName(p.statusBy))}` : ""}` : `archiviert am: unbekannt${est ? ` <span title="Geschätzt aus der BV-Nr. (Jahr, laufende Nummer) plus 1,5 Jahre Bauzeit">· geschätzt ${formatDateDE(est).replace(/^\d+\./, "")}</span>` : ""}`;
    const x = Number(p.expAt) > 0 ? ` · exportiert am ${formatDateDE(p.expAt)}` : "";
    return `<div class="muted p-arch">${a}${x}</div>`;
  };
  const row = (p) => {
    // Anzahl Dokus nur, wenn bekannt (archivierte BV sind meist nicht geladen)
    const known = Array.isArray(p.docs) || p.summary;
    const count = known ? docsMeta(p) : "";
    const can = bvMod.canArchive(rr, p);
    const r = el(`
      <div class="archive-item">
        <div class="p-info">
          <div class="p-title"><span class="bv-num">${h(p.number)}</span> ${h(p.client || p.title)}</div>
          <div class="muted p-place">${p.place ? h(p.place) : ""}${count}</div>
          ${archLine(p)}
        </div>
        <div class="row">
          ${canDel ? `<button class="danger-outline small" data-a="delete" type="button">Löschen</button>` : ""}
          ${can && bvMod.isPc() ? `<button class="secondary small" data-a="export" type="button">Export</button>` : ""}
          ${can ? `<button class="secondary small" data-a="restore" type="button">Wiederherstellen</button>` : ""}
        </div>
      </div>`);
    const rb = $('[data-a="restore"]', r);
    if (rb) rb.onclick = () => {
      moveLocal(p, "active");
      p.statusAt = Date.now();
      p.statusBy = bvMod.meMail();
      if (p.remote.folderId) p.moveTo = "active";
      // Favorit nur nach Rückfrage (nur bei diesem Nutzer; andere unverändert)
      const fav = !p.fav && rr.doc && confirm(`${p.number} wiederhergestellt.\n\nAuch als Favorit markieren?`);
      if (fav) { p.fav = true; favoritesChanged(); }
      touchProject(p);
      toast(`${p.number} wiederhergestellt${p.fav ? " – in den Favoriten" : ""}.`, "info", 3000);
      if (fav) sync.schedule(300, { full: true });
      render();
    };
    const eb = $('[data-a="export"]', r);
    if (eb) eb.onclick = () => runExport(p);
    const db = $('[data-a="delete"]', r);
    if (db) db.onclick = () => openDeleteBv(p);
    return r;
  };
  const fill = () => {
    list.innerHTML = "";
    oldBox.innerHTML = "";
    const now = Date.now();
    const q = (listFilter || "").trim();
    const old = canDel ? all.filter((p) => bvMod.isOld(p, now) && matches(p)) : [];
    if (old.length && !q) {
      const card = el(`<div class="card list-card arch-old"><h3 class="section-title">Länger als 5 Jahre im Archiv</h3>
        <p class="muted small-note">Aufbewahrungsfrist abgelaufen – nach dem Export löschen.</p></div>`);
      old.forEach((p) => card.appendChild(row(p)));
      oldBox.appendChild(card);
    }
    const arch = all.filter((p) => matches(p) && listMatch(p, listFilter) && (q || !old.includes(p)));
    if (!all.length) {
      list.appendChild(el(`<div class="empty"><div class="empty-icon">🗄</div><p><strong>Archiv ist leer.</strong></p>
        <p class="muted">Abgeschlossene Bauvorhaben lassen sich im Bauvorhaben über „Archivieren“ hierher verschieben.</p></div>`));
    } else if (!arch.length) list.appendChild(el(`<p class="muted">${old.length && !q ? "Alle archivierten Bauvorhaben stehen oben." : "Keine Treffer."}</p>`));
    arch.forEach((p) => list.appendChild(row(p)));
  };
  fill();
}

/* ---------- Export eines BV als ZIP (nur am PC) ---------- */
let exporting = false;
async function runExport(p) {
  if (exporting) return false;
  if (!bvMod.isPc()) { toast("Der Export ist nur am PC möglich.", "warn"); return false; }
  if (!od.isSignedIn() || !navigator.onLine) { toast("Der Export geht nur mit Internet und Anmeldung.", "warn"); return false; }
  exporting = true;
  setBusy("Export wird vorbereitet …");
  try {
    const res = await exportBv(p, sync.bvRecordOf(p), currentRights() || {}, (t) => setBusy(t));
    setBusy(null);
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement("a");
    a.href = url; a.download = res.filename; a.style.display = "none";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    p.expAt = res.at; p.expBy = res.by;
    saveSoon(); sync.schedule(1500);
    toast(`Export gespeichert: ${res.filename}`, "info", 6000);
    render();
    return true;
  } catch (e) {
    setBusy(null);
    console.warn("Export", e);
    toast("Export nicht möglich: " + (e.message || e), "error", 8000);
    return false;
  } finally { exporting = false; }
}

/* ---------- BV endgültig löschen (Admin mit allen Modulrechten) ---------- */
async function openDeleteBv(p) {
  const rr = currentRights() || {};
  // alles zu diesem BV in allen Modulen (auch ältere Jahre)
  setBusy("Daten werden geprüft …");
  const mods = await bvMod.allOf(p.number, rr);
  let pdfs = [];
  if (!mods.error) { try { pdfs = await bvMod.tagPdfsOf(p.number); } catch (e) { console.warn(e); mods.error = "Die gespeicherten PDFs konnten nicht geprüft werden – bitte später noch einmal versuchen."; } }
  setBusy(null);
  if (mods.error) { toast(mods.error, "warn", 8000); return; }
  const exp = Number(p.expAt) > 0 ? `Zuletzt exportiert am ${formatDateDE(p.expAt)}${p.expBy ? ` von ${h(userName(p.expBy))}` : ""}.` : "<b>Noch nie exportiert.</b>";
  const what = [p.remote.folderId ? "Doku-Ordner mit allen Dokus, Fotos und Anlagen" : "",
    ...mods.groups.map((g) => `${g.mod}: ${g.items.length} ${g.items.length === 1 ? "Eintrag" : "Einträge"}`),
    pdfs.length ? `${pdfs.length} gespeicherte PDF${pdfs.length === 1 ? "" : "s"} der Tagesberichte` : ""].filter(Boolean);
  const body = el(`<div class="bv-del">
    <p><span class="bv-num">${h(p.number)}</span> <b>${h(p.client || p.title)}</b>${p.place ? `, ${h(p.place)}` : ""}</p>
    <p>${exp} Vor dem Löschen sollten alle Daten exportiert sein.</p>
    <p class="muted">Gelöscht wird in der Ablage:</p>
    <ul class="muted">${what.length ? what.map((x) => `<li>${h(x)}</li>`).join("") : "<li>nur der Eintrag in der Bauvorhaben-Liste</li>"}</ul>
  </div>`);
  const acts = [
    { label: "Löschen", cls: "danger-outline", fn: () => { doDeleteBv(p, mods, pdfs); } },
    { label: "Abbrechen", fn: () => {} },
  ];
  if (bvMod.isPc()) acts.push({ label: "Jetzt exportieren", cls: "primary", fn: () => { runExport(p); } });
  monModal("Bauvorhaben löschen", body, acts);
}
async function doDeleteBv(p, mods, pdfs) {
  const exp = Number(p.expAt) > 0 ? `zuletzt exportiert am ${formatDateDE(p.expAt)}` : "noch nie exportiert";
  if (!confirm(`Bauvorhaben „${p.number} ${p.title}“ endgültig löschen (${exp})?\n\nAlle Daten werden in der Ablage entfernt und lassen sich in der App nicht wiederherstellen.`)) return;
  setBusy("Wird gelöscht …");
  try { for (const f of pdfs) await od.deleteItem(f.id); }
  catch (e) { setBusy(null); toast("Löschen nicht möglich: " + (e.message || e), "error", 8000); return; }
  setBusy(null);
  bvMod.removeAll(mods.groups);
  sync.tombBv(p); // für alle Geräte: BV gelöscht
  if (p.remote.folderId) {
    S.state.remote.pendingFolderDeletes.push(p.remote.folderId);
    // gelöschtes BV auch aus der Prüfcode-Übersicht und der Karte nehmen
    S.state.codeIndexPending = { ...(S.state.codeIndexPending || {}), [p.remote.folderId]: null };
    S.state.mapRemove = [...(S.state.mapRemove || []), p.remote.folderId];
  }
  await removeProjectLocal(p);
  await saveNow();
  toast(`${p.number} gelöscht.`, "info", 3000);
  render();
  sync.schedule(500);
}

/* =========================================================
   Bauvorhaben – Seite (für alle): Stammdaten + was die Module dazu haben
========================================================= */
function renderBvDetail(app, p) {
  const rr = currentRights() || {};
  // als Fenster über der Liste (Liste bleibt dahinter sichtbar)
  const wrap = el(`<div class="mon-modal bv-modal" role="dialog" aria-modal="true" aria-label="Bauvorhaben ${h(p.number)}"><div class="mon-modal-card bv-page"></div></div>`);
  app.appendChild(wrap);
  const main = $(".bv-page", wrap);
  // Esc: gemeinsame Regel für Fenster (erst Ortsvorschläge, dann Fenster) über den Knopf [data-x]
  const closeBv = () => go(S.state.sparte === "doc" ? { bvPop: false } : { selectedProjectId: null, selectedDocId: null }, { scroll: false });
  let downOut = false; // nur schließen, wenn auch das Drücken außerhalb war (Text markieren)
  wrap.addEventListener("pointerdown", (e) => { downOut = e.target === wrap; });
  wrap.addEventListener("click", (e) => { if (e.target === wrap && downOut) closeBv(); downOut = false; });
  const head = el(`
    <div class="card">
      <div class="row">
        <label class="bv-num-edit grow" title="BV-Nummer ändern">
          <span class="bv-num big">BV</span>
          <input id="projNum" class="bv-num big" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" value="${h(p.number)}" aria-label="BV-Nummer" enterkeyhint="done" />
          <svg class="ico ico-sm edit-hint" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5l3 3L8 17l-4 1 1-4z"/></svg>
        </label>
        ${rr.doc ? `<button class="fav-btn ${p.fav ? "is-fav" : ""}" id="bvFav" type="button" aria-label="Favorit umschalten"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.9 6.2.7-4.6 4.3 1.2 6.1L12 17l-5.6 3 1.2-6.1L3 9.6l6.2-.7z"/></svg></button>` : ""}
        <button id="bvClose" class="icon-btn" type="button" data-x aria-label="Schließen" title="Schließen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="bv-fields">
        <div>
          <label class="field-label" for="projClient">Bauherr / Auftraggeber</label>
          <input id="projClient" class="title-input" type="text" value="${h(p.client)}" enterkeyhint="next" />
        </div>
        <div>
          <label class="field-label" for="projPlace">Bauort</label>
          <div class="place-field">
            <input id="projPlace" type="text" value="${h(p.place)}" autocomplete="off" enterkeyhint="done" />
            <div class="place-list" id="projPlaceList"></div>
          </div>
          <div class="place-geo" id="placeGeo"></div>
        </div>
        <div>
          <label class="field-label" for="projPl">Projektleiter</label>
          <div id="projPlBox"></div>
          <div class="ter-hint">nur Nutzer der App (optional)</div>
        </div>
      </div>
      ${bvMod.canArchive(rr, p) ? `<div class="row wrap actions">
        <button class="secondary" id="archP" type="button">Archivieren</button>
      </div>` : ""}
    </div>`);
  main.appendChild(head);

  $("#bvClose").onclick = closeBv;
  if ($("#bvFav")) $("#bvFav").onclick = () => toggleFav(p);
  if ($("#archP")) $("#archP").onclick = () => {
    const noPdf = (rr.doc ? p.docs || [] : []).filter((d) => { const last = (d.pdfCodes || []).slice(-1)[0]; return !last || last.code !== contentCode(p, d); });
    const warnPdf = noPdf.length
      ? `\n\nAchtung: ${noPdf.length} Dokumentation(en) ohne aktuelles PDF:\n${noPdf.slice(0, 8).map((d) => "– " + (d.title || "Dokumentation")).join("\n")}${noPdf.length > 8 ? "\n– …" : ""}\nBitte vorher das PDF erstellen, wenn der Ordner auf den Server soll.`
      : "";
    // künftige Termine in BauTer/BauMon/BauKon werden mit entfernt (Vergangenes und Laufendes bleibt)
    const fut = bvMod.futureOf(p.number, rr);
    if (!confirm(`Bauvorhaben „${p.number} ${p.title}“ ins Archiv verschieben?\n\nDer Ordner liegt danach vollständig in der Ablage › ${CONFIG.appFolder} › ${CONFIG.rootFolder} › ${CONFIG.archiveFolder} und kann von dort auf den Server verschoben werden.${warnPdf}${fut.text}`)) return;
    bvMod.removeFuture(p.number, rr, fut.fut);
    moveLocal(p, "archive");
    p.statusAt = Date.now();
    p.statusBy = bvMod.meMail();
    if (p.remote.folderId) p.moveTo = "archive";
    touchProject(p);
    go({ selectedProjectId: null, selectedDocId: null }, { replace: true });
    // abgeschlossen: gleich alle Daten sichern (nur am PC; später jederzeit im Archiv)
    if (!bvMod.isPc()) { toast(`${p.number} archiviert. Der Export aller Daten ist am PC im Archiv möglich.`, "info", 5000); return; }
    if (confirm(`${p.number} archiviert.\n\nAlle Daten dieses Bauvorhabens jetzt als ZIP-Datei exportieren?\n(Geht auch später im Archiv.)`)) runExport(p);
    else toast(`${p.number} archiviert.`, "info", 2500);
  };

  // BV-Nummer ändern (nach Bestätigung)
  const numEl = $("#projNum");
  numEl.addEventListener("input", () => { numEl.value = numEl.value.replace(/\D/g, "").slice(0, 5); });
  numEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") numEl.blur();
    if (e.key === "Escape") { numEl.value = p.number; numEl.blur(); }
  });
  numEl.addEventListener("change", () => {
    const cur = findProject(p.id);
    if (!cur) return;
    const v = numEl.value.trim();
    if (v === cur.number) return;
    if (!/^\d{5}$/.test(v)) {
      toast("Die BV-Nummer muss 5-stellig sein (nur Ziffern).", "warn");
      numEl.value = cur.number;
      return;
    }
    const extra = cur.remote && cur.remote.folderId ? "\nDer Ordner in der Ablage wird automatisch umbenannt." : "";
    if (!confirm(`BV-Nummer von ${cur.number} auf ${v} ändern?${extra}`)) { numEl.value = cur.number; return; }
    const err = renumberProject(cur, v);
    if (err) { toast(err, "warn", 6000); numEl.value = cur.number; return; }
    favoritesChanged(); // Favoriten auf anderen Geräten richtig zuordnen
    toast(`BV-Nummer geändert: ${v}`, "info", 2500);
    renderNow();
  });

  const clientEl = $("#projClient");
  const placeEl = $("#projPlace");
  const onTitle = () => {
    const c = clientEl.value.trim();
    if (!c) return; // Bauherr ist Pflicht
    const cur = findProject(p.id);
    if (!cur) return;
    const before = cur.title;
    setTitleParts(cur, c, placeEl.value);
    if (cur.title !== before) touchProject(cur);
  };
  clientEl.addEventListener("input", onTitle);
  placeEl.addEventListener("input", onTitle);
  clientEl.addEventListener("change", () => { if (!clientEl.value.trim()) clientEl.value = p.client; });
  clientEl.addEventListener("keydown", (e) => { if (e.key === "Enter") placeEl.focus(); });
  placeEl.addEventListener("keydown", (e) => { if (e.key === "Enter") placeEl.blur(); });
  placeEl.addEventListener("input", () => showPlaceGeo(findProject(p.id)));
  attachPlaceSuggest(placeEl, $("#projPlaceList"), (g) => {
    const cur = findProject(p.id);
    if (!cur) return;
    setTitleParts(cur, clientEl.value.trim() || cur.client, g.place);
    cur.geo = g;
    S.state.mapDirty = true;
    touchProject(cur);
    showPlaceGeo(cur);
  });
  showPlaceGeo(p);
  // Projektleiter: Nutzer der App (für alle änderbar, wie Bauherr und Ort)
  $("#projPlBox", head).appendChild(plField({ id: "projPl", value: plName(p), mail: p.plMail || "", placeholder: "Name" }, (name, mail) => {
    const cur = findProject(p.id);
    if (cur && setPl(cur, name, mail)) sync.schedule(1500);
  }));
  loadPlNames(sync.listDevices);

  const mods = [];
  if (rr.doc) mods.push({ id: "doc", name: "BauDoc", icon: "sparte-baudoc.svg", info: docsMeta(p), btn: "Dokus öffnen" });
  if (rr.ter && p.number) { const x = terInfo(p.number); mods.push({ id: "ter", name: "BauTer", icon: "sparte-bauter.svg", info: `<span class="muted">${h(x ? x.text : "Nicht in der Terminplanung")}</span>`, btn: "In BauTer" }); }
  if (rr.kon) { const k = p.number ? konInfo(p.number) : null; mods.push({ id: "kon", name: "BauKon", icon: "sparte-baukon.svg", info: `<span class="muted">${h(k ? k.text : "Keine Konstruktion geplant")}</span>`, btn: "In BauKon" }); }
  if (rr.mon) { const m = p.number ? monInfo(p.number) : null; mods.push({ id: "mon", name: "BauMon", icon: "sparte-baumon.svg", info: `<span class="muted">${h(m ? m.text : "Keine Montage geplant")}</span>`, btn: "In BauMon" }); }
  if (mods.length) {
    const card = el(`<div class="card list-card bv-mods"><h3 class="section-title">Module</h3>${mods.map((m) => `
      <div class="bv-mod" data-mod="${m.id}">
        <img class="bv-mod-ico" src="${m.icon}" alt="" />
        <div class="grow"><div class="p-title">${m.name}</div><div class="p-meta">${m.info}</div></div>
        <button class="secondary small" type="button">${m.btn}</button>
      </div>`).join("")}</div>`);
    $$(".bv-mod", card).forEach((r) => {
      r.onclick = () => {
        const id = r.dataset.mod;
        if (id === "doc") go({ sparte: "doc", view: "projects", selectedProjectId: p.id, selectedDocId: null });
        else if (id === "mon") openBVinMon(p.number, p.title);
        else if (id === "ter") openBVinTer(p.number, p.title);
        else openBVinKon(p.number, p.title);
      };
    });
    main.appendChild(card);
  }
}

/* =========================================================
   Bauvorhaben – Detail
   Handy: untereinander · Breiter Bildschirm: Liste links, Bearbeiten rechts
========================================================= */
function renderProjectDetail(app, p, d) {
  const wrap = el(`<div class="detail ${d ? "has-doc" : ""}"><div class="detail-main"></div><div class="detail-side"></div></div>`);
  app.appendChild(wrap);
  const main = $(".detail-main", wrap);
  const side = $(".detail-side", wrap);

  const head = el(`
    <div class="card doc-bvhead">
      <div class="row">
        <button id="back" class="icon-btn" type="button" aria-label="Zurück"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
        ${p.own
          ? `<div class="grow doc-bvtitle"><div><span class="doc-bvname">Eigene Dokus</span></div><div class="p-place">ohne Bauvorhaben – nur in der eigenen App sichtbar</div></div>`
          : `<div class="grow doc-bvtitle"><div><span class="bv-num big">${h(p.number)}</span> <span class="doc-bvname">${h(p.client || p.title)}</span></div>${p.place ? `<div class="p-place">${h(p.place)}</div>` : ""}</div>
        <button class="fav-btn ${p.fav ? "is-fav" : ""}" id="favD" type="button" aria-label="Favorit umschalten"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.9 6.2.7-4.6 4.3 1.2 6.1L12 17l-5.6 3 1.2-6.1L3 9.6l6.2-.7z"/></svg></button>`}
      </div>
      <div class="row wrap actions">
        ${p.own ? "" : `<button class="secondary" id="bvData" type="button">BV-Daten</button>`}
        <button class="primary" id="newD" type="button"><span class="long">+ Neue Dokumentation</span><span class="short">+ Neue Doku</span></button>
      </div>
    </div>`);
  main.appendChild(head);
  $("#back").onclick = () => go({ selectedProjectId: null, selectedDocId: null });
  if (!p.own) {
    $("#favD").onclick = () => toggleFav(p);
    $("#bvData").onclick = () => go({ bvPop: true }, { scroll: false });
  }

  // Inhalt liegt nur online
  if (p.docs === null) {
    $("#newD").disabled = true;
    const c = el(`<div class="card"><p class="muted" id="loadMsg">Inhalt wird geladen …</p></div>`);
    main.appendChild(c);
    if (!od.isSignedIn() || !navigator.onLine) {
      $("#loadMsg").textContent = "Der Inhalt liegt nur online. Bitte anmelden bzw. Internetverbindung herstellen.";
    } else if (!loadingProjects.has(p.id)) {
      loadingProjects.add(p.id);
      sync.loadProject(p).finally(() => {
        loadingProjects.delete(p.id);
        const cur = findProject(p.id);
        if (cur && cur.docs === null) {
          const m = $("#loadMsg");
          if (m) m.textContent = "Laden fehlgeschlagen. " + (sync.status.message || "");
        } else requestRender();
      });
    }
    return;
  }

  $("#newD").onclick = () => {
    const now = new Date();
    const doc = {
      id: newId(),
      title: "Dokumentation",
      date: now.toISOString(),
      updatedAt: Date.now(),
      entries: [],
      remote: {},
    };
    p.docs.push(doc);
    touchDoc(p, doc);
    go({ selectedDocId: doc.id }, { scroll: window.innerWidth < 1000 });
    const t = $("#docTitle");
    if (t) { t.focus(); t.select(); }
  };

  // ---- Dokumentationen (neueste oben) ----
  const list = el(`<div class="card list-card"><h3 class="section-title">Dokumentationen</h3></div>`);
  if (!p.docs.length) {
    list.appendChild(el(`<div class="empty small"><p class="muted">Noch keine Dokumentationen. Mit „+ Neue Dokumentation“ die erste anlegen.</p></div>`));
  }
  p.docs.slice().sort((a, b) => new Date(b.date) - new Date(a.date)).forEach((doc) => {
    const n = imagesOfDoc(doc).length;
    const na = anlageNumbers(doc).size;
    const r = el(`
      <div class="doc-item ${d && d.id === doc.id ? "selected" : ""}" data-doc-id="${h(doc.id)}">
        <div class="grow">
          <div class="doc-title">${h(doc.title)}${doc.protocol && doc.protocol.enabled ? ` <span class="badge-abn">Abnahme</span>` : ""}</div>
          <div class="muted doc-meta">${formatDateDE(doc.date)} · ${pdfEntries(doc).length} ${pdfEntries(doc).length === 1 ? "Eintrag" : "Einträge"} · ${n} ${n === 1 ? "Foto" : "Fotos"}${na ? ` · ${na} ${na === 1 ? "Anlage" : "Anlagen"}` : ""}</div>
        </div>
        <button class="doc-img-btn" data-a="img" type="button" ${n ? `title="Bilder speichern (${n})"` : 'title="Keine Fotos in dieser Doku" disabled'} aria-label="Bilder speichern"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg><span class="lbl">Bilder</span></button>
        <button class="secondary small" data-a="pdf" type="button">PDF</button>
      </div>`);
    r.onclick = (e) => {
      const a = e.target.closest("[data-a]");
      if (a) { e.stopPropagation(); if (a.disabled) return; if (a.dataset.a === "img") exportImages(p.id, doc.id); else exportPdf(p.id, doc.id); return; }
      if (d && d.id === doc.id) {
        go({ selectedDocId: null }, { scroll: false });
      } else {
        go({ selectedDocId: doc.id }, { replace: !!d, scroll: window.innerWidth < 1000 });
      }
    };
    list.appendChild(r);
  });
  main.appendChild(list);

  if (d) renderDocEditor(side, p, d);
  else side.appendChild(el(`<div class="card side-hint"><p class="muted">Dokumentation auswählen oder neu anlegen.</p></div>`));
}

async function deleteDoc(pid, did) {
  const p = findProject(pid);
  const d = p && p.docs.find((x) => x.id === did);
  if (!d) return;
  const extra = d.remote && d.remote.folderId ? "\n\nDer Ordner in der Ablage (inkl. Fotos und PDF) wird ebenfalls gelöscht (Papierkorb)." : "";
  if (!confirm(`Dokumentation „${d.title}“ wirklich löschen?${extra}`)) return;
  p.docs = p.docs.filter((x) => x.id !== did);
  p.deletedDocs.push({ id: did, at: Date.now() });
  if (d.remote && d.remote.folderId) p.pendingDeletes.push({ id: d.remote.folderId, parent: p.remote.folderId });
  for (const img of imagesOfDoc(d)) { try { await db.imgDelete(img.id); } catch {} }
  try { await db.outboxDelete(`pdf:${pid}:${did}`); } catch {}
  for (const id of draftImgs[did] || []) dropDraftImage(id);
  for (const o of origsOfDoc(d)) { try { await db.imgDelete(o.id); } catch {} }
  for (const a of anlagenOfDoc(d)) { try { await db.imgDelete(a.id); } catch {} if (a.mkf) dropAnlFile(null, d, a.mkf); }
  if (draftAnl[did]) { try { await db.imgDelete(draftAnl[did].id); } catch {} if (draftAnl[did].mkf) dropAnlFile(null, d, draftAnl[did].mkf); }
  delete draftImgs[did];
  delete draftAnl[did];
  delete drafts[did];
  touchProject(p);
  go({ selectedDocId: null }, { replace: true, scroll: false });
}

/* =========================================================
   Dokumentation bearbeiten
========================================================= */
function toDateInput(iso) {
  const dt = new Date(iso);
  if (isNaN(dt)) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

// Fenster „Neuer Eintrag“: offen für diese Doku-ID. Text/Fotos bleiben als Entwurf erhalten, bis gespeichert
// oder bewusst verworfen wird (auch wenn sich das Fenster ungewollt schließt, z. B. Anruf, App beendet).
let newEntryFor = null;
let scrollToEntry = null;   // nach dem Speichern: neuen Eintrag ins Bild holen
const protoOpen = {};       // docId -> Abnahmeprotokoll aufgeklappt
function openNewEntry(d) {
  newEntryFor = d.id;
  try { history.pushState({ ...navState(), ne: 1 }, ""); } catch {}
  renderNow();
  if (!isTouch) { const t = $("#eText"); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
}
let skipPop = false;         // eigenes history.back() beim Schließen: nicht noch einmal zeichnen
function closeNewEntry() {
  if (!newEntryFor) return;
  newEntryFor = null;
  renderNow();
  if (history.state && history.state.ne) { skipPop = true; history.back(); }
}
function hasDraft(did) {
  return !!((drafts[did] || "").trim() || (draftImgs[did] || []).length || draftAnl[did]);
}
async function cancelNewEntry(d) {
  if (hasDraft(d.id)) {
    if (!confirm("Text und Fotos verwerfen?")) return;
    drafts[d.id] = "";
    for (const id of draftImgs[d.id] || []) dropDraftImage(id);
    draftImgs[d.id] = [];
    const a = draftAnl[d.id];
    delete draftAnl[d.id];
    if (a) { try { await db.imgDelete(a.id); } catch {} if (a.mkf) dropAnlFile(null, d, a.mkf); }
    saveSoon();
  }
  closeNewEntry();
}

function protoSumHtml(p, d) {
  const named = d.protocol.attendees.filter((a) => (a.name || "").trim());
  const signed = validSignatures(d, contentCode(p, d)).length;
  const all = named.length > 0 && signed >= named.length;
  return `${named.length} ${named.length === 1 ? "Anwesender" : "Anwesende"} · <span class="pill ${all ? "ok" : "warn"}">${signed} von ${named.length} unterschrieben</span>`;
}
function wireProtoCard(card, p, d) {
  const pc = $(".proto-card", card);
  const toggleOpen = () => {
    const open = !pc.classList.contains("open");
    pc.classList.toggle("open", open);
    protoOpen[d.id] = open;
  };
  $("#protoSum", card).onclick = () => {
    const { d: cd } = ctx();
    if (!(cd && cd.protocol && cd.protocol.enabled)) { $("#protoToggle").click(); return; }
    toggleOpen();
  };
  const ch = $("#protoChev", card);
  if (ch) ch.onclick = toggleOpen;
  $("#protoToggle").addEventListener("change", (e) => {
    const { p: cp, d: cd } = ctx();
    if (!cd) return;
    if (e.target.checked) {
      if (!cd.protocol) cd.protocol = newProtocol(cp);
      cd.protocol.enabled = true;
      protoOpen[cd.id] = true;
    } else if (cd.protocol) {
      cd.protocol.enabled = false; // Angaben bleiben erhalten, falls wieder eingeschaltet wird
    }
    touchMeta(cp, cd);
    renderNow();
  });
}

function renderDocEditor(container, p, d) {
  if (newEntryFor && newEntryFor !== d.id) newEntryFor = null;
  const pend = draftImgs[d.id] || [];
  const dAnl = draftAnl[d.id] || null;
  const extras = extraImagesOfDoc(d);
  const ents = pdfEntries(d);
  const nImg = ents.reduce((n, e) => n + (e.images || []).length, 0);
  const nAnl = anlageNumbers(d).size;
  const pr = d.protocol && d.protocol.enabled ? d.protocol : null;
  const open = pr ? (protoOpen[d.id] ?? !pr.attendees.some((a) => (a.name || "").trim())) : false;
  const pl = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  const sum = `${pl(ents.length, "Eintrag", "Einträge")} · ${pl(nImg, "Foto", "Fotos")}${nAnl ? ` · ${pl(nAnl, "Anlage", "Anlagen")}` : ""}${extras.length ? `<br>${pl(extras.length, "weiteres Foto", "weitere Fotos")}` : ""}`;
  const card = el(`
    <div id="docEditor">
      <div class="card doc-head">
        <div class="row space-between doc-head-wide">
          <h3 class="section-title">Dokumentation</h3>
          <button class="icon-btn" id="closeDoc" type="button" aria-label="Schließen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        </div>
        <div class="row doc-head-narrow">
          <button class="icon-btn" id="backDoc" type="button" aria-label="Zurück zu allen Dokus"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <div class="grow doc-crumb"><div class="muted">Alle Dokus · ${p.own ? "Eigene Dokus" : `<span class="bv-num">${h(p.number)}</span> ${h(p.client || p.title)}`}</div><h3 class="section-title">Dokumentation</h3></div>
        </div>
        <div class="doc-fields">
          <div class="grow">
            <label class="field-label" for="docTitle">Titel</label>
            <input id="docTitle" type="text" value="${h(d.title)}" enterkeyhint="done" />
          </div>
          <div>
            <label class="field-label" for="docDate">Datum</label>
            <input id="docDate" type="date" value="${toDateInput(d.date)}" />
          </div>
        </div>
        <div class="doc-sum"><span class="muted">${sum}</span><button type="button" class="primary" id="newE">+ Neuer Eintrag</button></div>
      </div>

      <div class="card proto-card${open ? " open" : ""}">
        <div class="proto-head">
          <label class="switch-lbl" title="Abnahmeprotokoll ein/aus"><input type="checkbox" id="protoToggle" ${pr ? "checked" : ""} aria-label="Abnahmeprotokoll" /><span class="switch" aria-hidden="true"></span></label>
          <button type="button" class="proto-sum" id="protoSum"${pr ? ` aria-expanded="${open}"` : ""}><strong>Abnahmeprotokoll</strong><span class="muted" id="protoSumTxt">${pr ? protoSumHtml(p, d) : "mit Anwesenden und Unterschriften"}</span></button>
          ${pr ? `<button type="button" class="proto-chev" id="protoChev" aria-label="Auf-/Zuklappen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>` : ""}
        </div>
        <div id="protoBox"></div>
      </div>

      <div class="sec-label">Einträge <span class="n">${ents.length}</span><span class="sec-tag">im PDF</span></div>
      <div id="elist"></div>
      <button type="button" class="add-entry" id="addEntryBtn"><span class="entry-no new">${ents.length + 1}</span> + Neuer Eintrag</button>

      <div class="sec-label">Weitere Fotos <span class="n">${extras.length}</span><span class="sec-tag">nicht im PDF</span></div>
      <div class="card wf-box">
        <div class="images" id="wfImages">${extras.map((img) => thumbHtml(img, true, "in")).join("")}${addTile("wfImg", false, "Weitere Fotos hinzufügen")}</div>
      </div>

      <div class="doc-footer">
        <button class="danger-outline" id="delDoc" type="button">Doku löschen</button>
      </div>
    </div>`);
  container.appendChild(card);
  // Fenster liegt direkt in #app (nicht in der Seitenspalte): immer ganz vorne
  const ne = newEntryFor === d.id ? el(`
    <div class="mon-modal ne-modal" id="neModal" role="dialog" aria-modal="true" aria-label="Neuer Eintrag">
      <div class="mon-modal-card">
        <div class="mon-modal-head"><div class="row"><span class="entry-no new">${ents.length + 1}</span><h3>Neuer Eintrag</h3></div>
          <button type="button" class="icon-btn" id="neX" aria-label="Schließen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
        <div class="mon-modal-body">
          <textarea id="eText" placeholder="Was wurde gemacht / festgestellt?">${h(drafts[d.id] || "")}</textarea>
          <div class="images" id="draftImages">${pend.map((id) => thumbHtml({ id }, true)).join("")}${dAnl ? "" : addTile("newImg", true, "Zum neuen Eintrag hinzufügen")}</div>
          ${dAnl ? `<div id="draftAnl">${anlageHtml(dAnl, 0, true)}</div>` : ""}
        </div>
        <div class="mon-modal-foot">
          <button type="button" class="secondary" id="neCancel">Abbrechen</button>
          <button type="button" class="primary" id="addE">Speichern</button>
        </div>
      </div>
    </div>`) : null;
  if (ne) $("#app").appendChild(ne);

  $("#closeDoc").onclick = () => go({ selectedDocId: null }, { scroll: false });
  $("#backDoc").onclick = () => go({ selectedDocId: null });
  $("#delDoc").onclick = () => deleteDoc(p.id, d.id);

  const titleEl = $("#docTitle");
  guardTyping(titleEl);
  titleEl.addEventListener("input", () => {
    const v = titleEl.value.trim().replace(/\s+/g, " ");
    if (!v) return;
    const { p: cp, d: cd } = ctx();
    if (!cd || cd.id !== d.id || cd.title === v) return;
    cd.title = v;
    touchMeta(cp, cd);
    updateProtoStatus();
    const rowTitle = $(`[data-doc-id="${CSS.escape(d.id)}"] .doc-title`);
    if (rowTitle) rowTitle.textContent = v;
  });
  titleEl.addEventListener("change", () => { if (!titleEl.value.trim()) titleEl.value = d.title; });
  titleEl.addEventListener("keydown", (e) => { if (e.key === "Enter") titleEl.blur(); });

  $("#docDate").addEventListener("change", (e) => {
    const v = e.target.value;
    if (guardContentEdit() === false) { e.target.value = toDateInput(d.date); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    const { p: cp, d: cd } = ctx();
    if (!cd) return;
    cd.date = new Date(v + "T12:00:00").toISOString();
    touchMeta(cp, cd);
    renderNow();
  });

  $("#newE").onclick = () => openNewEntry(d);
  $("#addEntryBtn").onclick = () => openNewEntry(d);
  wireExtraPhotos(card);
  wireProtoCard(card, p, d);
  if (d.protocol && d.protocol.enabled) renderProtocol($("#protoBox"), p, d);
  renderEntries($("#elist"), p, d);
  if (scrollToEntry) {
    const id = scrollToEntry;
    scrollToEntry = null;
    requestAnimationFrame(() => { const e = $(`[data-entry-id="${CSS.escape(id)}"]`); if (e) e.scrollIntoView({ behavior: "smooth", block: "center" }); });
  }
  if (newEntryFor !== d.id) return;

  // ---- Fenster „Neuer Eintrag“ ----
  const tEl = $("#eText");
  tEl.addEventListener("input", () => { drafts[d.id] = tEl.value; saveSoon(); });
  $("#neX").onclick = () => cancelNewEntry(d);
  $("#neCancel").onclick = () => cancelNewEntry(d);
  ne.addEventListener("keydown", (e) => { if (e.key === "Escape" && !addChooser) { e.preventDefault(); cancelNewEntry(d); } });
  wireAddTiles(ne, async () => {
    const files = await captureFromWebcam();
    if (!files.length) return;
    const ids = await processFiles(files);
    draftImgs[d.id] = (draftImgs[d.id] || []).concat(ids);
    saveNow();
    renderNow();
  });

  $$("input.newImg", ne).forEach((inp) => inp.addEventListener("change", async (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = "";
    if (!files.length) return;
    const r = await pickFiles(files, { images: (draftImgs[d.id] || []).length > 0, anlage: !!draftAnl[d.id] });
    if (!r) return;
    if (r.anl) draftAnl[d.id] = r.anl;
    else draftImgs[d.id] = (draftImgs[d.id] || []).concat(r.ids);
    saveNow();
    renderNow();
  }));
  const dA = $("#draftAnl");
  if (dA) {
    $("[data-anl-open]", dA).onclick = () => openAnlage(draftAnl[d.id]);
    $("[data-anl-mark]", dA).onclick = async () => {
      const a = draftAnl[d.id];
      if (!a) return;
      const r = await markAnlage(a);
      if (r === undefined) return;
      if (draftAnl[d.id] !== a) { if (r.mkf) dropAnlFile(null, d, r.mkf); return; }
      applyAnlMarks(null, d, a, r);
      saveSoon();
      renderNow();
    };
    $("[data-anl-del]", dA).onclick = async () => {
      if (!confirm("PDF-Anlage entfernen?")) return;
      const a = draftAnl[d.id];
      delete draftAnl[d.id];
      saveSoon();
      if (a) { try { await db.imgDelete(a.id); } catch {} if (a.mkf) dropAnlFile(null, d, a.mkf); }
      renderNow();
    };
  }

  $$("[data-edit-img]", $("#draftImages")).forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      const id = b.dataset.editImg;
      const res = await markImage({ id, ...(draftMk[id] || {}) });
      if (!res) return;
      const nid = res.img.id;
      draftImgs[d.id] = (draftImgs[d.id] || []).map((x) => (x === id ? nid : x));
      delete draftMk[id];
      if (res.img.orig) draftMk[nid] = { orig: res.img.orig, mk: res.img.mk };
      for (const x of res.drop) db.imgDelete(x.f.id).catch(() => {});
      saveSoon();
      renderNow();
    };
  });
  $$("[data-del-img]", $("#draftImages")).forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      const id = b.dataset.delImg;
      draftImgs[d.id] = (draftImgs[d.id] || []).filter((x) => x !== id);
      dropDraftImage(id);
      saveSoon();
      render();
    };
  });

  $("#addE").onclick = () => addEntry();

}

/* ---------- Abnahmeprotokoll: Anwesende + Unterschriften ---------- */
function sigCell(a, code, key) {
  if (a.sig && sigValid(a, code) && isSafeSig(a.sig)) {
    return `<button class="sig-thumb" data-sign="${h(key)}" type="button" title="Unterschrift ändern">
         <img src="${h(a.sig)}" alt="Unterschrift" /><span class="muted">${a.sigAt ? formatDateDE(a.sigAt) : ""}</span>
       </button>`;
  }
  if (a.sig) {
    return `<button class="secondary small sign-btn sig-invalid" data-sign="${h(key)}" type="button" title="Inhalt wurde nach der Unterschrift geändert"><svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21c3-1 5-4 7-4s1 3 4 3 4-3 7-3"/><path d="M14.5 4.5l3 3L9 16l-4 1 1-4z"/></svg> Ungültig – neu unterschreiben</button>`;
  }
  return `<button class="secondary small sign-btn" data-sign="${h(key)}" type="button"><svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21c3-1 5-4 7-4s1 3 4 3 4-3 7-3"/><path d="M14.5 4.5l3 3L9 16l-4 1 1-4z"/></svg> Unterschreiben</button>`;
}

// Status über den Anwesenden: Prüfcode + Anzahl Unterschriften
function protoStatusHtml(p, d) {
  const code = contentCode(p, d);
  const named = d.protocol.attendees.filter((a) => a.name.trim());
  const signed = validSignatures(d, code).length;
  return `Prüfcode <strong>${code}</strong> · ${signed} von ${named.length} unterschrieben`;
}
function updateProtoStatus() {
  const { p, d } = ctx();
  const elS = $("#protoStatus");
  if (elS && p && d && d.protocol && d.protocol.enabled) elS.innerHTML = protoStatusHtml(p, d);
  const elT = $("#protoSumTxt");
  if (elT && p && d && d.protocol && d.protocol.enabled) elT.innerHTML = protoSumHtml(p, d);
}

/* Inhalt ändern, obwohl schon unterschrieben wurde?
   Rückgabe: false = abgebrochen, "ok" = keine Unterschriften betroffen,
   "cleared" = bestätigt, Unterschriften wurden entfernt */
function guardContentEdit() {
  const { p, d } = ctx();
  if (!p || !d || !d.protocol || !d.protocol.enabled) return "ok";
  const valid = validSignatures(d, contentCode(p, d));
  if (!valid.length) return "ok";
  const names = valid.map((a) => a.name).filter(Boolean).join(", ");
  const ok = confirm(
    `Dieses Protokoll wurde bereits unterschrieben (${valid.length}${names ? ": " + names : ""}).\n\n` +
    `Wird der Inhalt geändert, werden diese Unterschriften ungültig und müssen neu geleistet werden.\n\n` +
    `Trotzdem ändern?`
  );
  if (!ok) return false;
  const now = Date.now();
  for (const a of d.protocol.attendees) { a.sig = null; a.sigAt = null; a.sigCode = null; a.updatedAt = now; }
  for (const k of ["contractor", "client"]) if (d.protocol[k]) { d.protocol[k].sig = null; d.protocol[k].sigAt = null; d.protocol[k].sigCode = null; d.protocol[k].updatedAt = now; }
  touchDoc(p, d);
  const box = $("#protoBox");
  if (box) { box.innerHTML = ""; renderProtocol(box, p, d); }
  toast("Unterschriften entfernt – bitte nach der Änderung neu unterschreiben lassen.", "warn", 5000);
  return "cleared";
}

// Tippen in ein Inhaltsfeld: vorher prüfen
function guardTyping(field) {
  field.addEventListener("beforeinput", (e) => {
    if (guardContentEdit() === false) e.preventDefault();
  });
}

function renderProtocol(box, p, d) {
  const pr = d.protocol;
  box.appendChild(el(`
    <div class="proto">
      <h4>Anwesende</h4>
      <div class="proto-status" id="protoStatus">${protoStatusHtml(p, d)}</div>
      <div id="attList">
        ${pr.attendees.map((a) => `
          <div class="att-row" data-att="${h(a.id)}">
            <input class="att-name" type="text" placeholder="Name" value="${h(a.name)}" autocomplete="off" />
            <input class="att-company" type="text" placeholder="Firma" value="${h(a.company)}" autocomplete="off" />
            <div class="att-sig">${sigCell(a, contentCode(p, d), "att:" + a.id)}</div>
            <button class="icon-btn att-del" data-del-att="${h(a.id)}" type="button" aria-label="Person entfernen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          </div>`).join("")}
      </div>
      <button class="secondary small" id="attAdd" type="button">+ Person hinzufügen</button>
      <p class="proto-hint">Ohne Unterschrift bleibt das Feld im PDF frei (z. B. für Papier).</p>
    </div>`));

  const cur = () => {
    const { p: cp, d: cd } = ctx();
    return cd && cd.protocol ? { cp, cd, pr: cd.protocol } : null;
  };

  $$(".att-row", box).forEach((row) => {
    const id = row.dataset.att;
    const upd = () => {
      const c = cur(); if (!c) return;
      const a = c.pr.attendees.find((x) => x.id === id); if (!a) return;
      a.name = $(".att-name", row).value;
      a.company = $(".att-company", row).value;
      touchAttendee(c.cp, c.cd, a);
    };
    $(".att-name", row).addEventListener("input", upd);
    $(".att-company", row).addEventListener("input", upd);
  });
  $$("[data-del-att]", box).forEach((b) => {
    b.onclick = () => {
      const c = cur(); if (!c) return;
      const a = c.pr.attendees.find((x) => x.id === b.dataset.delAtt);
      if (a && a.sig && !confirm(`${a.name || "Person"} hat bereits unterschrieben. Trotzdem entfernen?`)) return;
      deleteAttendee(c.cp, c.cd, b.dataset.delAtt);
      renderNow();
    };
  });
  $("#attAdd").onclick = () => {
    const c = cur(); if (!c) return;
    const id = newId();
    c.pr.attendees.push({ id, name: "", company: "", sig: null, sigAt: null, updatedAt: Date.now() });
    touchDoc(c.cp, c.cd);
    renderNow();
    const inp = $(`[data-att="${CSS.escape(id)}"] .att-name`);
    if (inp) inp.focus();
  };

  $$("[data-sign]", box).forEach((b) => {
    b.onclick = async () => {
      const c = cur(); if (!c) return;
      const [kind, key] = b.dataset.sign.split(":");
      let target, title, subtitle;
      if (kind === "att") {
        target = c.pr.attendees.find((x) => x.id === key);
        if (!target) return;
        if (!target.name.trim()) {
          toast("Bitte zuerst den Namen eintragen.", "warn");
          const nameEl = $(`[data-att="${CSS.escape(key)}"] .att-name`);
          if (nameEl) nameEl.focus();
          return;
        }
        title = `Unterschrift ${target.name}`;
        subtitle = target.company;
      } else {
        target = c.pr[key];
        title = `Unterschrift ${key === "contractor" ? "Auftragnehmer" : "Auftraggeber"}${target.name ? " – " + target.name : ""}`;
        subtitle = key === "contractor" ? CONTRACTOR_COMPANY : (c.cp.client || "");
      }
      const res = await captureSignature({ title, subtitle, canRemove: !!target.sig });
      if (res === undefined) return;
      target.sig = res;
      target.sigAt = res ? Date.now() : null;
      target.sigCode = res ? contentCode(c.cp, c.cd) : null; // Unterschrift gilt für genau diesen Stand
      touchAttendee(c.cp, c.cd, target);
      renderNow();
    };
  });
}

// Volles Foto (nicht das Vorschaubild): auf dem Gerät oder aus OneDrive
async function fullPhoto(img) {
  let rec = null;
  try { rec = await db.imgGet(img.id); } catch {}
  if (rec && rec.archive) return rec.archive;
  if (img.rid && od.isSignedIn() && navigator.onLine) {
    try { return await od.downloadBlob(img.rid); } catch (e) { console.warn("Foto-Download", e); }
  }
  return null;
}

// Foto markieren. Das Original bleibt erhalten (img.orig), die Markierungen (img.mk) bleiben änderbar.
// Ergebnis: { img: neues Foto-Objekt, drop: [{ f, kind: "img"|"orig" }] (Dateien, die weg können) } oder null (unverändert)
async function markImage(img) {
  const src = img.orig && img.orig.id ? img.orig : img;
  setBusy("Foto wird geladen …");
  let blob = null;
  try { blob = await fullPhoto(src); } finally { setBusy(null); }
  if (!blob) { toast("Das Foto liegt online – zum Markieren wird Netz gebraucht.", "warn", 6000); return null; }
  const items = await editPhotoMarks(blob, src === img ? [] : img.mk || []);
  if (!items) return null;
  const when = idDate(src.id) || undefined; // markiertes Foto behält den Aufnahmezeitpunkt
  setBusy("Foto wird gespeichert …");
  try {
    if (!items.length) {
      if (src === img) return null; // war nie markiert
      // alle Markierungen entfernt: wieder das Originalfoto
      const id = newId(when);
      await db.imgPut({ id, archive: blob, thumb: await makeThumb(blob) });
      return { img: { id }, drop: [{ f: img, kind: "img" }, { f: img.orig, kind: "orig" }] };
    }
    const r = await processFile(await flattenPhoto(blob, items));
    const id = newId(when);
    await db.imgPut({ id, archive: r.archive, thumb: r.thumb });
    let orig = img.orig;
    if (src === img) { // erstes Markieren: Original als eigene Datei sichern
      orig = { id: newId(when) };
      await db.imgPut({ id: orig.id, archive: blob });
    }
    return { img: { id, orig: { id: orig.id, ...(orig.rid ? { rid: orig.rid } : {}) }, mk: items }, drop: [{ f: img, kind: "img" }] };
  } catch (e) {
    toast("Speichern fehlgeschlagen: " + (e.message || e), "error", 7000);
    return null;
  } finally { setBusy(null); }
}

// Datei(en) eines Fotos entfernen: auf dem Gerät löschen, in OneDrive in den Papierkorb (Fotos und Originale liegen in „Bilder“)
function dropFile(p, d, f) {
  if (!f || !f.id) return;
  if (f.rid) p.pendingDeletes.push({ id: f.rid, parent: (d.remote || {}).bilderId || null });
  db.imgDelete(f.id).catch(() => {});
}
function dropImage(p, d, img) {
  dropFile(p, d, img);
  if (img && img.orig) dropFile(p, d, img.orig);
}
function dropDraftImage(id) {
  const m = draftMk[id];
  delete draftMk[id];
  db.imgDelete(id).catch(() => {});
  if (m && m.orig && m.orig.id) db.imgDelete(m.orig.id).catch(() => {});
}

async function processFiles(files) {
  const ids = [];
  try {
    for (let i = 0; i < files.length; i++) {
      setBusy(files.length > 1 ? `Foto ${i + 1}/${files.length} wird verarbeitet …` : "Foto wird verarbeitet …");
      try {
        const taken = await exifDate(files[i]); // Aufnahmezeitpunkt – vor dem Verkleinern lesen
        const r = await processFile(files[i]);
        const id = newId(taken || undefined);
        await db.imgPut({ id, archive: r.archive, thumb: r.thumb });
        ids.push(id);
      } catch (e) {
        console.warn(e);
        toast(`Foto „${files[i].name}“: ${e.message}`, "error", 7000);
      }
    }
  } finally {
    setBusy(null);
  }
  return ids;
}

async function addEntry() {
  const { p, d } = ctx();
  if (!d) return;
  const text = (drafts[d.id] || "").trim();
  const imgs = draftImgs[d.id] || [];
  const anl = draftAnl[d.id] || null;
  if (!text && !imgs.length && !anl) {
    toast("Bitte Beschreibung eingeben oder Dateien hinzufügen.", "warn");
    return;
  }
  if (guardContentEdit() === false) return;
  const ne = { id: newId(), description: text, images: anl ? [] : imgs.map((id) => ({ id, ...(draftMk[id] ? { orig: { ...draftMk[id].orig }, mk: draftMk[id].mk } : {}) })), updatedAt: Date.now() };
  for (const id of imgs) delete draftMk[id];
  if (anl) ne.anlage = { ...anl };
  d.entries.push(ne);
  drafts[d.id] = "";
  draftImgs[d.id] = [];
  delete draftAnl[d.id];
  touchDoc(p, d);
  scrollToEntry = ne.id;
  // Fenster sofort schließen (Eintrag steht schon im Zustand), dann speichern
  if (newEntryFor === d.id) closeNewEntry();
  else renderNow();
  await saveNow();
  toast("Eintrag gespeichert.", "info", 1800);
}

function renderEntries(container, p, d) {
  const ents = pdfEntries(d); // „Weitere Fotos“ stehen in einem eigenen Bereich
  const anlNo = anlageNumbers(d);
  ents.forEach((en, i) => {
    const c = el(`
      <div class="card entry" data-entry-id="${h(en.id)}">
        <div class="entry-head">
          <span class="entry-no">${i + 1}</span>
          <button class="entry-del" data-a="del-entry" type="button" aria-label="Eintrag ${i + 1} löschen" title="Eintrag löschen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
        </div>
        <textarea class="entryText" placeholder="Beschreibung">${h(en.description)}</textarea>
        <div class="images">${en.images.map((img) => thumbHtml(img, true, "out")).join("")}${en.anlage ? "" : addTile("entryImg", true, `Zu Eintrag ${i + 1} hinzufügen`)}</div>
        ${en.anlage ? anlageHtml(en.anlage, anlNo.get(en.id), true) : ""}
      </div>`);

    const findEntry = () => {
      const { p: cp, d: cd } = ctx();
      const ce = cd && cd.entries.find((x) => x.id === en.id);
      return ce ? { cp, cd, ce } : null;
    };

    const ta = $(".entryText", c);
    guardTyping(ta);
    ta.addEventListener("input", () => {
      const f = findEntry();
      if (!f) return;
      f.ce.description = ta.value;
      touchEntry(f.cp, f.cd, f.ce);
      updateProtoStatus();
    });

    $('[data-a="del-entry"]', c).onclick = async () => {
      const g = guardContentEdit();
      if (g === false) return;
      if (g === "ok" && !confirm(`Eintrag ${i + 1} wirklich löschen?`)) return;
      const f = findEntry();
      if (!f) return;
      for (const img of f.ce.images) dropImage(f.cp, f.cd, img);
      if (f.ce.anlage) dropAnlage(f.cp, f.cd, f.ce.anlage);
      deleteEntry(f.cp, f.cd, en.id);
      renderNow();
    };

    $$("[data-edit-img]", c).forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const g = guardContentEdit();
        if (g === false) return;
        const f0 = findEntry();
        const img0 = f0 && f0.ce.images.find((x) => x.id === b.dataset.editImg);
        if (!img0) return;
        const res = await markImage(img0);
        if (!res) return;
        const f = findEntry();
        if (!f) return;
        const i = f.ce.images.findIndex((x) => x.id === img0.id);
        if (i < 0) return;
        // markiertes Foto ersetzt das alte (gleiche Stelle); das alte wird in OneDrive entfernt
        f.ce.images[i] = res.img;
        for (const x of res.drop) dropFile(f.cp, f.cd, x.f);
        touchEntry(f.cp, f.cd, f.ce);
        renderNow();
      };
    });

    $$("[data-del-img]", c).forEach((b) => {
      b.onclick = async (e) => {
        e.stopPropagation();
        const g = guardContentEdit();
        if (g === false) return;
        if (g === "ok" && !confirm("Foto löschen?")) return;
        const f = findEntry();
        if (!f) return;
        const img = f.ce.images.find((x) => x.id === b.dataset.delImg);
        if (!img) return;
        f.ce.images = f.ce.images.filter((x) => x !== img);
        dropImage(f.cp, f.cd, img);
        touchEntry(f.cp, f.cd, f.ce);
        renderNow();
      };
    });

    // Foto aus dem Eintrag zu „Weitere Fotos“ (nicht mehr im PDF)
    $$("[data-move-img]", c).forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        if (guardContentEdit() === false) return;
        const f = findEntry();
        const img = f && f.ce.images.find((x) => x.id === b.dataset.moveImg);
        if (!img) return;
        f.ce.images = f.ce.images.filter((x) => x !== img);
        f.cd.entries.push(newExtraEntry([{ ...img }]));
        if (!f.ce.images.length && !(f.ce.description || "").trim()) deleteEntry(f.cp, f.cd, f.ce.id);
        else touchEntry(f.cp, f.cd, f.ce);
        touchDoc(f.cp, f.cd);
        renderNow();
        toast("Foto zu „Weitere Fotos“ verschoben (nicht mehr im PDF).", "info", 2500);
      };
    });

    $$("input.entryImg", c).forEach((inp) => inp.addEventListener("change", async (ev) => {
      const files = Array.from(ev.target.files || []);
      ev.target.value = "";
      if (!files.length) return;
      const f0 = findEntry();
      const r = await pickFiles(files, { images: !!(f0 && f0.ce.images.length), anlage: !!(f0 && f0.ce.anlage) });
      if (!r) return;
      const f = findEntry();
      if (!f) { if (r.anl) { try { await db.imgDelete(r.anl.id); } catch {} } return; }
      if (r.anl) {
        if (f.ce.anlage || f.ce.images.length) { try { await db.imgDelete(r.anl.id); } catch {} return; }
        f.ce.anlage = r.anl;
      } else f.ce.images.push(...r.ids.map((id) => ({ id })));
      touchEntry(f.cp, f.cd, f.ce);
      renderNow();
    }));

    const ao = $("[data-anl-open]", c);
    if (ao) ao.onclick = () => { const f = findEntry(); if (f && f.ce.anlage) openAnlage(f.ce.anlage); };
    const am = $("[data-anl-mark]", c);
    if (am) am.onclick = async () => {
      const g = guardContentEdit();
      if (g === false) return;
      const f0 = findEntry();
      if (!f0 || !f0.ce.anlage) return;
      const aid = f0.ce.anlage.id;
      const r = await markAnlage(f0.ce.anlage);
      if (r === undefined) return;
      const f = findEntry();
      if (!f || !f.ce.anlage || f.ce.anlage.id !== aid) { if (r.mkf) dropAnlFile(null, f0.cd, r.mkf); return; }
      applyAnlMarks(f.cp, f.cd, f.ce.anlage, r);
      touchEntry(f.cp, f.cd, f.ce);
      renderNow();
    };
    const ad = $("[data-anl-del]", c);
    if (ad) ad.onclick = async () => {
      const g = guardContentEdit();
      if (g === false) return;
      if (g === "ok" && !confirm(`Anlage ${anlNo.get(en.id) || ""} aus diesem Eintrag entfernen?`)) return;
      const f = findEntry();
      if (!f || !f.ce.anlage) return;
      dropAnlage(f.cp, f.cd, f.ce.anlage);
      delete f.ce.anlage;
      if (!(f.ce.description || "").trim() && !f.ce.images.length) deleteEntry(f.cp, f.cd, f.ce.id);
      else touchEntry(f.cp, f.cd, f.ce);
      renderNow();
    };

    // Fotos zu einem Eintrag hinzufügen ändert den Inhalt -> vor der Auswahl prüfen (Unterschriften)
    wireAddTiles(c, async () => {
      const files = await captureFromWebcam();
      if (!files.length) return;
      const ids = await processFiles(files);
      const f = findEntry();
      if (!f) return;
      f.ce.images.push(...ids.map((id) => ({ id })));
      touchEntry(f.cp, f.cd, f.ce);
      renderNow();
    }, guardContentEdit);

    container.appendChild(c);
  });
}

// Anlage eines Eintrags entfernen: Datei auf dem Gerät löschen, in OneDrive in den Papierkorb
function dropAnlage(p, d, a) {
  if (a.rid) p.pendingDeletes.push({ id: a.rid, parent: (d.remote || {}).anlagenId || null });
  db.imgDelete(a.id).catch(() => {});
  if (a.mkf) dropAnlFile(p, d, a.mkf);
}

// Browser-Rechtsklickmenü: in der App nicht gebraucht (Zurück, Neu laden, Drucken …) – nur in Eingabefeldern
// (Einfügen, Rechtschreibung) und auf markiertem Text (Kopieren). Auch nötig für die Schnellmenüs der Planung:
// Windows meldet den Rechtsklick erst nach dem Loslassen – dann kann er schon das gerade geöffnete Menü treffen.
document.addEventListener("contextmenu", (e) => {
  const t = e.target;
  if (t && t.closest && t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed && String(sel).trim()) return;
  e.preventDefault();
}, true);

// Tippen auf ein Vorschaubild -> Großansicht
document.addEventListener("click", (e) => {
  const im = e.target.closest && e.target.closest("#app img[data-img-id]");
  if (im) openViewer(im.dataset.imgId, im.dataset.rid || null);
});

/* =========================================================
   PDF
========================================================= */
let lastPdf = { blob: null, url: null, name: "dokumentation.pdf" };

/* ---------- „Weitere Fotos“ einer Doku (nicht im PDF) ----------
   Jeder Schwung Fotos ist ein eigener (unsichtbarer) Eintrag – so überschreiben sich zwei Handys nie gegenseitig.
   Diese Fotos ändern weder PDF noch Prüfcode noch Unterschriften. */
function wireExtraPhotos(card) {
  const box = $("#wfImages");
  if (!box) return;
  const addExtra = async (files) => {
    const ids = await processFiles(files);
    if (!ids.length) return;
    const { p: cp, d: cd } = ctx();
    if (!cd) return;
    cd.entries.push(newExtraEntry(ids.map((id) => ({ id }))));
    touchDoc(cp, cd);
    await saveNow();
    renderNow();
    toast(`${ids.length} ${ids.length === 1 ? "Foto" : "Fotos"} unter „Weitere Fotos“ abgelegt.`, "info", 1800);
  };
  $$("input.wfImg", card).forEach((inp) => inp.addEventListener("change", async (ev) => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = "";
    if (files.length) await addExtra(files);
  }));
  wireAddTiles(box, async () => { const files = await captureFromWebcam(); if (files.length) await addExtra(files); });
  const findExtra = (imgId) => {
    const { p: cp, d: cd } = ctx();
    if (!cd) return null;
    for (const ce of extraEntries(cd)) { const img = (ce.images || []).find((x) => x.id === imgId); if (img) return { cp, cd, ce, img }; }
    return null;
  };
  const dropImg = (f) => {
    f.ce.images = f.ce.images.filter((x) => x !== f.img);
    if (!f.ce.images.length) deleteEntry(f.cp, f.cd, f.ce.id);
    else touchEntry(f.cp, f.cd, f.ce);
  };
  $$("[data-del-img]", box).forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm("Foto löschen?")) return;
      const f = findExtra(b.dataset.delImg);
      if (!f) return;
      dropImage(f.cp, f.cd, f.img);
      dropImg(f);
      renderNow();
    };
  });
  $$("[data-edit-img]", box).forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      const f0 = findExtra(b.dataset.editImg);
      if (!f0) return;
      const res = await markImage(f0.img);
      if (!res) return;
      const f = findExtra(f0.img.id);
      if (!f) return;
      const i = f.ce.images.indexOf(f.img);
      f.ce.images[i] = res.img;
      for (const x of res.drop) dropFile(f.cp, f.cd, x.f);
      touchEntry(f.cp, f.cd, f.ce);
      renderNow();
    };
  });
  $$("[data-move-img]", box).forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      const { d: cd0 } = ctx();
      if (!cd0) return;
      const target = await chooseEntry(cd0);
      if (!target) return;
      if (guardContentEdit() === false) return;
      const f = findExtra(b.dataset.moveImg);
      if (!f) return;
      const moved = { ...f.img };
      dropImg(f);
      let no;
      if (target === "new") {
        f.cd.entries.push({ id: newId(), description: "", images: [moved], updatedAt: Date.now() });
        no = pdfEntries(f.cd).length;
      } else {
        const te = f.cd.entries.find((x) => x.id === target);
        if (!te) return;
        te.images.push(moved);
        touchEntry(f.cp, f.cd, te);
        no = pdfEntries(f.cd).indexOf(te) + 1;
      }
      touchDoc(f.cp, f.cd);
      renderNow();
      toast(`Foto ins PDF übernommen (Eintrag ${no}).`, "info", 2500);
    };
  });
}
// Auswahl: in welchen Eintrag (im PDF) soll das Foto? -> Eintrags-ID, "new" oder null
function chooseEntry(d) {
  return new Promise((resolve) => {
    const ents = pdfEntries(d);
    const body = el(`<div class="mon-form"><p class="muted">In welchen Eintrag soll das Foto? Es erscheint dann im PDF.</p>
      <div class="choose-list">${ents.map((e, i) => `<button type="button" class="secondary choose-item" data-t="${h(e.id)}"><b>${i + 1}.</b> ${h((e.description || "").trim().replace(/\s+/g, " ").slice(0, 60) || "(ohne Text)")}${(e.images || []).length ? ` <span class="muted">· ${(e.images || []).length} Foto${(e.images || []).length > 1 ? "s" : ""}</span>` : ""}</button>`).join("")}
      <button type="button" class="secondary choose-item" data-t="new">+ Neuer Eintrag</button></div></div>`);
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    const dlg = monModal("Ins PDF übernehmen", body, [{ label: "Abbrechen", fn: () => fin(null) }]);
    $$("[data-t]", body).forEach((b) => { b.onclick = () => { fin(b.dataset.t); dlg.close(); }; });
    const obs = new MutationObserver(() => { if (!document.body.contains(dlg.wrap)) { obs.disconnect(); fin(null); } });
    obs.observe(document.body, { childList: true });
  });
}

/* ---------- Bilder einer Doku speichern (PC und Handy) ----------
   Eine ZIP-Datei „JJJJ-MM-TT BV-Nr Titel.zip“ mit ALLEN Fotos der Doku – die im PDF und die weiteren.
   Dateiname = Aufnahmezeitpunkt (sortiert damit chronologisch), bei PDF-Fotos dazu die Bildnummer wie im PDF:
   „2026-11-18 14-35-12 Bild 1.2.jpg“, weitere Fotos: „2026-11-18 14-36-40.jpg“. Die Fotos bleiben in OneDrive. */
async function exportImages(pid, did) {
  const p = findProject(pid);
  const d = p && (p.docs || []).find((x) => x.id === did);
  if (!d) return;
  const list = [];
  pdfEntries(d).forEach((e, i) => (e.images || []).forEach((img, k) => list.push({ img, label: `Bild ${i + 1}.${k + 1}` })));
  for (const img of extraImagesOfDoc(d)) list.push({ img, label: "" });
  // markierte Fotos: auch das Original (gleicher Name ohne „markiert“, wie in OneDrive)
  for (const x of [...list]) if (x.img.orig && x.img.orig.id) list.push({ img: x.img.orig, label: x.label, orig: true });
  if (!list.length) { toast("Diese Doku hat keine Fotos.", "info"); return; }
  if (await originalsOffline(list.map((x) => x.img))) { toast("„Bilder speichern“ braucht Netz – die Fotos liegen in voller Qualität online.", "warn", 6000); return; }
  const docDay = new Date(d.date || Date.now());
  for (const x of list) x.at = idDate(x.img.id) || docDay;
  list.sort((a, b) => a.at - b.at || a.label.localeCompare(b.label, "de", { numeric: true }) || (b.orig ? 1 : 0) - (a.orig ? 1 : 0));
  const two = (n) => String(n).padStart(2, "0");
  const ymd = (t) => `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`;
  const used = new Map();
  const nameOf = (x) => {
    const base = `${ymd(x.at)} ${two(x.at.getHours())}-${two(x.at.getMinutes())}-${two(x.at.getSeconds())}${x.label ? " " + x.label : ""}${x.img.orig ? " markiert" : ""}`;
    const n = (used.get(base) || 0) + 1;
    used.set(base, n);
    return `${base}${n > 1 ? ` (${n})` : ""}.jpg`;
  };
  const zipName = sanitizeName([ymd(docDay), p.number, d.title || "Dokumentation"].filter(Boolean).join(" ")) + ".zip";
  const files = [];
  let missing = 0;
  let zip;
  try {
    for (let i = 0; i < list.length; i++) {
      setBusy(`Bild ${i + 1}/${list.length} wird geladen …`);
      const blob = await sourceBlob(list[i].img);
      if (!blob) { missing++; continue; }
      files.push({ name: nameOf(list[i]), blob, date: list[i].at });
    }
    if (!files.length) { toast("Keine Fotos verfügbar (offline?).", "warn", 6000); return; }
    zip = await makeZip(files, (i, n) => setBusy(`ZIP wird erstellt: ${i + 1}/${n} …`));
  } catch (e) {
    toast("Bilder speichern fehlgeschlagen: " + (e.message || e), "error", 8000);
    return;
  } finally { setBusy(null); }
  const hint = `${files.length} Bild(er)${missing ? `, ${missing} nicht verfügbar (offline?)` : ""}`;
  const download = () => {
    const url = URL.createObjectURL(zip);
    const a = document.createElement("a"); a.href = url; a.download = zipName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  if (!isMobileDevice) {
    download();
    toast(`${hint} gespeichert (ZIP-Datei im Download-Ordner).`, missing ? "warn" : "info", 6000);
    return;
  }
  // Handy: eigener Knopfdruck zum Teilen/Speichern (Teilen braucht einen frischen Tipp, die Vorbereitung dauert)
  const file = new File([zip], zipName, { type: "application/zip" });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  monModal("Bilder als ZIP", el(`<div class="mon-form"><p><b>${h(zipName)}</b></p><p class="muted">${h(hint)} · ${(zip.size / 1048576).toFixed(1)} MB</p>
    <p class="muted small-note">${canShare ? "„Teilen“ öffnet das Teilen-Menü – dort z. B. „In Dateien sichern“ oder per Mail/Teams weitergeben." : "Die ZIP-Datei wird im Download-Ordner gespeichert."}</p></div>`), [
    { label: "Abbrechen", fn: () => {} },
    { label: canShare ? "Teilen / Speichern" : "Speichern", cls: "primary", fn: () => {
      if (!canShare) { download(); return; }
      navigator.share({ files: [file], title: zipName }).catch((err) => { if (!err || err.name !== "AbortError") download(); });
    } },
  ]);
}

// Fotos, deren Original nur in OneDrive liegt (auf dem Gerät nur die Vorschau) – ohne Netz nicht in voller Qualität
async function originalsOffline(imgs) {
  if (navigator.onLine && od.isSignedIn()) return 0;
  let n = 0;
  for (const img of imgs) {
    if (!img.rid) continue;
    let rec = null;
    try { rec = await db.imgGet(img.id); } catch {}
    if (!(rec && rec.archive)) n++;
  }
  return n;
}
// PDF-Anlagen, die ohne Netz nicht verfügbar sind (nur in OneDrive)
async function anlagenOffline(d) {
  if (navigator.onLine && od.isSignedIn()) return 0;
  let n = 0;
  for (const e of pdfEntries(d)) {
    if (!e.anlage) continue;
    let rec = null;
    try { rec = await db.imgGet(e.anlage.id); } catch {}
    if (!(rec && rec.archive)) n++;
  }
  return n;
}
async function exportPdf(pid, did) {
  const p = findProject(pid);
  const d = p && p.docs && p.docs.find((x) => x.id === did);
  if (!d) return;
  const off = await originalsOffline(pdfEntries(d).flatMap((e) => e.images || []));
  if (off && !confirm(`Ohne Netz ${off === 1 ? "ist 1 Foto" : `sind ${off} Fotos`} nur als Vorschau auf dem Gerät – im PDF ${off === 1 ? "wäre es" : "wären sie"} unscharf.\n\nBesser mit Netz erstellen. Trotzdem jetzt erstellen?`)) return;
  const anlOff = await anlagenOffline(d);
  if (anlOff && !confirm(`Ohne Netz ${anlOff === 1 ? "fehlt 1 PDF-Anlage" : `fehlen ${anlOff} PDF-Anlagen`} (${anlOff === 1 ? "liegt" : "liegen"} nur online) – im PDF stünde nur der Verweis.\n\nBesser mit Netz erstellen. Trotzdem jetzt erstellen?`)) return;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  await saveNow();
  setBusy("PDF wird erstellt …");
  try {
    const { blob, filename, missing, code, anlMissing, shrunk, tooBig } = await buildPdf(p, d, (m) => setBusy(m));
    // erzeugte Prüfcodes merken (für "Prüfcode prüfen")
    if (!Array.isArray(d.pdfCodes)) d.pdfCodes = [];
    const last = d.pdfCodes[d.pdfCodes.length - 1];
    if (!last || last.code !== code) {
      d.pdfCodes.push({ code, at: Date.now() });
      if (d.pdfCodes.length > 30) d.pdfCodes.splice(0, d.pdfCodes.length - 30);
      p.rev = (p.rev || 0) + 1;
      p.dirty = true;
      saveSoon();
    }
    openPdfPreview(blob, filename);
    if (missing) toast(`${missing} Foto(s) konnten nicht geladen werden (offline?).`, "warn", 7000);
    if (anlMissing && anlMissing.length) toast(`${anlMissing.length === 1 ? "Anlage" : "Anlagen"} ${anlMissing.join(", ")} nicht verfügbar (offline?) – im PDF steht nur der Verweis.`, "warn", 8000);
    if (shrunk && shrunk.length) toast(`${shrunk.length === 1 ? "Anlage" : "Anlagen"} ${shrunk.join(", ")} wurde${shrunk.length === 1 ? "" : "n"} verkleinert (Seiten als Bild), damit das PDF unter 15 MB bleibt.`, "info", 8000);
    if (blob.size > PDF_MAX_BYTES) toast(`PDF ist ${(blob.size / 1048576).toFixed(1)} MB groß (über 15 MB)${tooBig ? " – die Anlagen ließen sich nicht weiter verkleinern" : ""}.`, "warn", 8000);
    if (od.isConfigured()) {
      await db.outboxPut({ id: `pdf:${p.id}:${d.id}`, projectId: p.id, docId: d.id, name: filename, blob });
      await sync.updateOutboxCount();
      sync.schedule(800);
    }
  } catch (e) {
    console.error(e);
    toast("PDF konnte nicht erstellt werden: " + e.message, "error", 8000);
  } finally {
    setBusy(null);
  }
}

function openPdfPreview(blob, filename, shareText = "", stored = od.isConfigured()) {
  if (lastPdf.url) { try { URL.revokeObjectURL(lastPdf.url); } catch {} }
  lastPdf = { blob, url: URL.createObjectURL(blob), name: filename };

  const modal = $("#pdfModal");
  const frame = $("#pdfFrame");
  const pages = $("#pdfPages");
  $("#pdfName").textContent = filename;
  $("#pdfSize").textContent = `${(blob.size / 1048576).toFixed(1)} MB` +
    (stored ? " · wird in der Ablage gespeichert" : "");
  modal.style.display = "block";
  document.body.style.overflow = "hidden";
  if (isTouch) {
    // Handy/Tablet: Seiten direkt in der App anzeigen (Browser können PDFs dort oft nicht öffnen)
    pages.innerHTML = `<p class="muted center">PDF wird angezeigt …</p>`;
    renderPdfPages(blob, pages).catch((e) => {
      console.warn(e);
      pages.innerHTML = `<p class="muted center">Vorschau nicht möglich – bitte „Teilen“ verwenden.</p>`;
    });
  } else {
    // jedes Mal ein frischer Rahmen: Laden einer Adresse in einen vorhandenen Rahmen legt einen eigenen
    // Verlaufseintrag an – dann bräuchte „Schließen“ zwei Klicks
    const nf = frame.cloneNode(false);
    nf.src = lastPdf.url + "#view=Fit"; // immer ganze Seite ins Fenster einpassen (sonst merkt sich der Betrachter z. B. die Größe des A0-Plans)
    frame.replaceWith(nf);
  }
  try { history.pushState({ ...navState(), pdf: true }, ""); } catch {}

  const close = () => {
    modal.style.display = "none";
    const cur = $("#pdfFrame");
    if (cur && cur.getAttribute("src")) { const nf = cur.cloneNode(false); nf.removeAttribute("src"); cur.replaceWith(nf); }
    pages.innerHTML = "";
    document.body.style.overflow = "";
    document.removeEventListener("keydown", onPdfEsc, true);
  };
  $("#pdfClose").onclick = () => { if (history.state && history.state.pdf) history.back(); else close(); };
  const onPdfEsc = (e) => { if (e.key === "Escape" && modal.style.display !== "none") { e.preventDefault(); e.stopImmediatePropagation(); document.removeEventListener("keydown", onPdfEsc, true); $("#pdfClose").click(); } };
  document.addEventListener("keydown", onPdfEsc, true);
  window.addEventListener("popstate", close, { once: true });

  $("#pdfOpenTab").onclick = () => window.open(lastPdf.url, "_blank");
  $("#pdfDownload").onclick = () => {
    const a = document.createElement("a");
    a.href = lastPdf.url;
    a.download = lastPdf.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  $("#pdfOpenTab").style.display = isTouch ? "none" : "";
  // iPhone: „Speichern“ steckt im Teilen-Menü („In Dateien sichern“)
  $("#pdfDownload").style.display = isIOS && navigator.share ? "none" : "";
  const shareBtn = $("#pdfShare");
  shareBtn.style.display = navigator.share ? "" : "none";
  shareBtn.onclick = async () => {
    try {
      const file = new File([lastPdf.blob], lastPdf.name, { type: "application/pdf" });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        toast("Dieses Gerät kann PDFs nicht direkt teilen – bitte „Speichern“ verwenden.", "warn", 6000);
        return;
      }
      // Titel = Dateiname ohne .pdf (manche Mail-Apps nehmen ihn als Betreff); Text nur, wenn sinnvoll – Outlook hängt ihn unten an die Mail
      await navigator.share({ files: [file], title: lastPdf.name.replace(/\.pdf$/i, ""), ...(shareText ? { text: shareText } : {}) });
    } catch (e) {
      if (!e || e.name !== "AbortError") toast("Teilen nicht möglich – bitte „Öffnen“ oder „Speichern“ verwenden.", "warn");
    }
  };
}

async function renderPdfPages(blob, container) {
  const lib = await loadPdfJs();
  const data = new Uint8Array(await blob.arrayBuffer());
  const doc = await lib.getDocument({ data, isEvalSupported: false }).promise;
  container.innerHTML = "";
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const maxW = container.clientWidth - 16;
  for (let n = 1; n <= doc.numPages; n++) {
    if (!container.isConnected || $("#pdfModal").style.display === "none") return;
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    // Hochformat: höchstens 900 px breit; Querformat (Planung, Einteilung): so groß, dass die Seite ganz ins Fenster passt
    const fitH = (container.clientHeight - 16) * (base.width / base.height);
    const cssW = Math.round(base.width > base.height ? Math.min(maxW, Math.max(900, fitH)) : Math.min(maxW, 900));
    const scale = (cssW / base.width) * dpr;
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    canvas.style.width = cssW + "px";
    canvas.className = "pdf-page";
    container.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
  }
  doc.destroy();
}

/* =========================================================
   Einstellungen
========================================================= */
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (S.state.view === "settings") requestRender();
});


/* ---------- Geräte und App-Versionen (nur Verwalter): kleine Zeilen je Gerät unter dem Nutzer in „Benutzer und Rechte“ ---------- */
let devList = null, devAt = 0, devLoading = false;
function loadDevices(force) {
  if (devLoading) return;
  if (!force && devList && lastRenderedView === "settings" && devAt >= (sync.status.lastSync || 0)) return; // beim Öffnen und nach jedem Abgleich frisch
  devLoading = true; devAt = Date.now();
  sync.listDevices().then((l) => { devList = l; }).catch((e) => { console.warn("Geräte", e); if (!devList) devList = []; }) // erst nach dem nächsten Abgleich erneut versuchen
    .finally(() => { devLoading = false; if (S.state.view === "settings") requestRender(); });
}
// Geräte eines Benutzers (neueste zuerst); seit 30 Tagen nicht gemeldet: ausgeblendet
const DEV_MAX_AGE = 30 * 86400e3;
function devsOf(mail) {
  const now = Date.now();
  return (devList || []).filter((d) => String(d.user || "").toLowerCase() === mail && (!d.at || now - d.at < DEV_MAX_AGE)).sort((a, b) => (b.at || 0) - (a.at || 0));
}
const devOld = (d, minV) => sync.verCmp(d.app, minV && sync.verCmp(minV, APP_VERSION) > 0 ? minV : APP_VERSION) < 0;
function devText(d, minV) {
  const dt = d.at ? new Date(d.at) : null;
  return `${h(String(d.app || "").replace(/-.*/, ""))}${devOld(d, minV) ? " veraltet" : ""} · ${h(d.device || "Gerät")}${dt ? " · " + h(formatDateDE(dt) + " " + String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0")) : ""}`;
}
// in der Tabelle immer genau eine Zeile: zuletzt aktives Gerät, dazu Anzahl weiterer (und veralteter) Geräte
function devLines(mail, minV) {
  if (!devList) return `<span class="r-dev">&nbsp;</span>`;
  const ds = devsOf(mail);
  if (!ds.length) return `<span class="r-dev muted">kein Gerät gemeldet</span>`;
  const nOld = ds.filter((d) => devOld(d, minV)).length;
  const more = ds.length - 1;
  return `<span class="r-dev"><span class="${devOld(ds[0], minV) ? "old" : ""}">${devText(ds[0], minV)}</span>${more ? ` · +${more} Gerät${more > 1 ? "e" : ""}` : ""}${nOld && (nOld > 1 || !devOld(ds[0], minV)) ? `<span class="old">, ${nOld} veraltet</span>` : ""}</span>`;
}

// Module mit eigenem Recht (neue Module hier ergänzen – Tabelle und Fenster passen sich an)
const RIGHT_MODS = [["doc", "BauDoc"], ["ter", "BauTer"], ["kon", "BauKon"], ["mon", "BauMon"], ["tag", "BauTag"]];
const RIGHT_KEYS_UI = RIGHT_MODS.map(([k]) => k);
const MOD_SUB = { doc: "Baudokumentation", ter: "Terminplanung", kon: "Konstruktionsplanung", mon: "Montageplanung", tag: "Bautagesbericht" };
const ICO_EYE = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICO_PEN = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 4.5l3 3L8 17l-4 1 1-4z"/></svg>`;
const ICO_OK = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
// Text der eigenen Rechte (z. B. „BauDoc, BauTer (lesen)“)
function rightsText(r) {
  const rw = (k) => k === "ter" ? r.terEdit : k === "mon" ? (r.monEdit !== undefined ? r.monEdit : r.mon) : r.konEdit !== undefined ? r.konEdit : r.kon;
  const tagT = () => (r.tagAdmin ? "verwalten" : r.tagWrite ? "schreiben" : "lesen");
  return RIGHT_MODS.filter(([k]) => r[k]).map(([k, l]) => (k === "ter" || k === "kon" || k === "mon" ? `${l} (${rw(k) ? "bearbeiten" : "lesen"})` : k === "tag" ? `${l} (${tagT()})` : l)).join(", ");
}

/* ---------- Einstellungen: Benutzer und Rechte (nur Besitzer und Admins) ---------- */
function renderRightsCard(app) {
  const r = currentRights() || {};
  const ab = od.getAblage();
  if (ab && !r.admin) {
    const c = el(`<div class="card"><h3 class="section-title">Gemeinsame Ablage</h3>
      <p>Diese App arbeitet in der gemeinsamen Ablage von <b>${h(ab.owner || "Kollege")}</b>.</p>
      <p class="muted">Eigene Rechte: ${h(rightsText(r)) || "keine"}</p>
      <button class="secondary" type="button" id="leaveAb">Gemeinsame Ablage verlassen</button></div>`);
    app.appendChild(c);
    $("#leaveAb", c).onclick = () => leaveAblage({ block: true });
    return;
  }
  if (!r.admin) return;
  const st = S.state;
  const data = sync.applyRightsOps(st.rightsData || { format: "stahlwork-rechte", version: 1, admins: [], users: {} }, st.rightsDirty ? st.rightsOps : []); // inkl. noch nicht gespeicherter Änderungen
  const me = String((od.getAccount() || {}).username || "").toLowerCase();
  const admins = (data.admins || []).map((x) => String(x).toLowerCase());
  // Name „Nachname, V.“ (vom Gerät, sonst aus der Mail); die Mail steht erst im Fenster
  const nameOf = (mail) => userName(mail);
  const users = Object.entries(data.users || {}).filter(([mail]) => mail !== me).sort((a, b) => nameOf(a[0]).localeCompare(nameOf(b[0]), "de", { sensitivity: "base" })); // eigene Zeile steht oben
  const ROLES = [["GL", "Geschäftsleitung"], ["PL", "Projektleiter"], ["ML", "Montageleiter"], ["RM", "Richtmeister"]];
  // Kennzeichen (Rollen) als eigene Spalte vor dem Namen – gleich breit für alle, damit die Namen untereinander stehen
  const roleMax = Math.max(0, ...[me, ...Object.keys(data.users || {})].map((m) => sync.rolesOf(data, m).length));
  const roleTags = (mail) => sync.rolesOf(data, mail).map((k) => `<span class="role-tag role-${k.toLowerCase()}" title="${h(ROLES.find((x) => x[0] === k)[1])}">${k}</span>`).join("");
  // Rechte einer Zeile – wie sie gelten (Besitzer/Admin ohne eigene Häkchen: alle Module)
  const rowRights = (mail) => sync.rightsFor(data, mail, !ab && mail === me);
  // eingetragenes BauTag-Recht (ohne das „verwalten“ aus BauMon): "write" | "read" | ""
  const rawTag = (mail) => { const u = !ab && mail === me ? data.ownerRights : (data.users || {})[mail]; return u && u.tag ? "write" : u && u.tagRead ? "read" : ""; };
  const tam = st.rightsTampered;
  // gemeinsame Ablage: Admin-Rechte erst ausüben, wenn auf diesem Gerät das Besitzer-Konto verbunden und geprüft ist
  const mayEdit = !ab || sync.ownerLinked();
  const ownA = od.ownerAccount();
  const lockMsg = mayEdit ? "" : !ownA ? "Benutzer und Rechte lassen sich erst ändern, wenn auf diesem Gerät das Besitzer-Konto verbunden ist."
    : st.ownerAuthErr ? "Die Anmeldung des Besitzer-Kontos ist abgelaufen – bis zum neuen Verbinden lassen sich Benutzer und Rechte nicht ändern."
    : st.shareErr && st.shareErr._owner ? "Das verbundene Konto passt nicht zur Ablage – Benutzer und Rechte lassen sich erst mit dem richtigen Besitzer-Konto ändern."
    : "Besitzer-Konto verbunden – wird beim Abgleich geprüft. Danach lassen sich Benutzer und Rechte ändern.";
  loadDevices();
  const minV = data.minVersion || "";
  const cell = (rw, k) => {
    if (k === "ter" || k === "kon" || k === "mon") { const ed = k === "ter" ? rw.terEdit : k === "mon" ? rw.monEdit : rw.konEdit; return ed ? `<td class="r-on" title="bearbeiten">${ICO_PEN}</td>` : rw[k] ? `<td class="r-on" title="lesen">${ICO_EYE}</td>` : `<td class="r-off">–</td>`; }
    if (k === "tag") return rw.tagAdmin ? `<td class="r-on" title="verwalten (mit BauMon)">${ICO_OK}</td>` : rw.tagWrite ? `<td class="r-on" title="schreiben">${ICO_PEN}</td>` : rw.tag ? `<td class="r-on" title="lesen">${ICO_EYE}</td>` : `<td class="r-off">–</td>`;
    return rw[k] ? `<td class="r-on">${ICO_OK}</td>` : `<td class="r-off">–</td>`;
  };
  const row = (mail, own) => {
    const rw = rowRights(mail);
    // „Besitzer“: Besitzer der Ablage bzw. Admin, der auf einem Gerät das Besitzer-Konto verbunden hat (Admin selbst: Häkchen rechts)
    const badge = (own ? !ab || sync.ownerLinked() : admins.includes(mail) && devsOf(mail).some((d) => d.owner)) ? "Besitzer" : "";
    const sErr = !own && st.shareErr && st.shareErr[mail];
    const pend = !own && (sErr || sync.sharePending(data, mail)) ? ` <span class="r-pend" title="${h(sErr ? "Freigabe fehlgeschlagen: " + sErr : "Der Zugriff auf die Daten wird beim nächsten Abgleich auf dem Gerät des Besitzers bzw. eines Admins mit verbundenem Besitzer-Konto angepasst.")}">${sErr ? "Freigabe fehlgeschlagen" : "Freigabe ausstehend"}</span>` : "";
    return `<tr data-mail="${h(mail)}"${own ? ' data-me="1"' : ""}${mayEdit ? ' tabindex="0" title="Bearbeiten"' : ' class="r-ro"'}><td class="r-user"><div class="r-u"><span class="r-rc">${roleTags(mail)}</span><div class="r-ut"><span class="r-mail">${h(nameOf(mail))}</span>${badge ? ` <span class="p-badge" title="${ab ? "Besitzer-Konto verbunden – setzt die Zugriffe passend zu den Rechten" : "Besitzer der Ablage"}">${badge}</span>` : ""}${pend}${devLines(mail, minV)}</div></div></td>
      ${RIGHT_MODS.map(([k]) => cell(rw, k)).join("")}${rw.admin ? `<td class="r-on">${ICO_OK}</td>` : `<td class="r-off">–</td>`}</tr>`;
  };
  const card = el(`<div class="card rights-card"><div class="r-head"><h3 class="section-title">Benutzer und Rechte</h3>${mayEdit ? `<button type="button" class="secondary small" id="rNew">+ Benutzer</button>` : ""}</div>
    <p class="muted">${ab ? `Gemeinsame Ablage von ${h(ab.owner || "")}.` : "Die Daten liegen in der eigenen Ablage. Hier wird festgelegt, wer sie mit Stahlwork nutzen darf."} Wer hier nicht steht, hat keinen Zugriff.</p>
    ${lockMsg ? `<div class="r-lock"><p class="small-note">${h(lockMsg)}</p>${!ownA ? `<button type="button" class="primary small" id="rOwnOn">Besitzer-Konto verbinden</button>` : st.ownerAuthErr || (st.shareErr && st.shareErr._owner) ? `<button type="button" class="primary small" id="rOwnOn">Besitzer-Konto neu verbinden</button>` : ""}</div>` : ""}
    ${tam ? `<div class="r-tamper"><p class="error-text small-note">Die Rechte-Datei wurde außerhalb der App geändert${tam.by ? ` (von ${h(tam.by)})` : ""}${tam.at ? `, ${h(formatDateTimeDE(new Date(tam.at)))}` : ""}. Diese Änderung gilt nicht – es gilt weiter die letzte Fassung des Besitzers bzw. eines Admins${tam.restored ? "; sie wurde wiederhergestellt" : ""}.</p><button type="button" class="secondary small" id="rTamOk">OK</button></div>` : ""}
    <div class="r-scroll" style="--rcn:${roleMax}"><table class="r-table"><thead><tr><th>Benutzer</th>${RIGHT_MODS.map(([, l]) => `<th>${l}</th>`).join("")}<th>Admin</th></tr></thead>
      <tbody>${row(me, true)}${users.map(([mail]) => row(mail, false)).join("")}</tbody></table></div>
    <div class="r-invite"><p class="muted">Einladen: Person mit „+ Benutzer“ eintragen, dann diesen Link schicken. Sie öffnet ihn einmal und meldet sich an.</p>
      <button type="button" class="secondary" id="rLink">Einladungslink kopieren</button></div>
    <p class="muted small-note">Admins dürfen Benutzer und Rechte verwalten${ab ? " – auf dem eigenen Gerät erst mit verbundenem Besitzer-Konto" : ""}; ihre Module bekommen sie wie alle anderen über die Schalter. Die Rechte-Datei können nur der Besitzer der Ablage und Admins ändern – Änderungen von anderen (z. B. außerhalb der App) werden nicht übernommen.</p>
    ${!ab ? `<details class="r-join"><summary>Einladung von einem Kollegen erhalten?</summary>
        <p class="muted">Einladungslink hier einfügen – z. B. in der App auf dem Home-Bildschirm, wenn sich der Link dort nicht öffnen lässt.</p>
        <div class="row"><input type="url" id="rJoin" placeholder="https://…?ablage=…" autocomplete="off"><button type="button" class="primary small" id="rJoinBtn">Beitreten</button></div></details>` : ""}
    ${st.rightsDirty ? `<p class="muted small-note">Änderungen werden beim nächsten Abgleich gespeichert.</p>` : ""}
    <p class="muted small-note r-minv">Mindestversion: ${minV ? h(minV.replace(/-.*/, "")) : "keine"}${mayEdit && sync.verCmp(APP_VERSION, minV) > 0 ? ` · <button type="button" class="link-btn" id="devMin">auf ${h(APP_VERSION.replace(/-.*/, ""))} setzen</button>` : ""} <span title="Ältere Apps gleichen dann nicht mehr ab (sie schreiben nichts) und zeigen „Bitte aktualisieren“; Eingaben bleiben auf dem Gerät.">ⓘ</span></p>
    ${ab && ownA ? `<p class="muted small-note r-owner">Rechte und Zugriffe werden über das Besitzer-Konto ${h(ownA.username)} gespeichert · <button type="button" class="link-btn" id="rOwnOff">trennen</button> <span title="Damit die Zugriffe auf die Daten automatisch zu den Rechten passen, einmal zusätzlich mit dem Konto des Besitzers der Ablage anmelden. Gearbeitet wird weiter mit dem eigenen Konto.">ⓘ</span></p>` : ""}
    ${st.shareErr && st.shareErr._owner ? `<p class="error-text small-note">${h(st.shareErr._owner)}</p>` : ""}</div>`);
  app.appendChild(card);
  const mb = $("#devMin", card);
  if (mb) mb.onclick = () => {
    const v = APP_VERSION.replace(/-.*/, "");
    const n = (devList || []).filter((d) => sync.verCmp(d.app, APP_VERSION) < 0).length;
    if (!confirm(`Mindestversion auf ${v} setzen?\n\nÄltere Apps gleichen dann nicht mehr ab (sie schreiben nichts) und zeigen „Bitte aktualisieren“. Ihre Eingaben bleiben auf dem Gerät.${devList ? `\n\nDerzeit ${n} ${n === 1 ? "Gerät" : "Geräte"} mit älterer Version.` : ""}`)) return;
    st.rightsOps = [...(st.rightsDirty ? st.rightsOps || [] : []), { minVersion: APP_VERSION }];
    st.rightsDirty = true; saveSoon(); sync.schedule(300); render();
  };
  const oOn = $("#rOwnOn", card);
  if (oOn) oOn.onclick = () => { if (confirm("Besitzer-Konto verbinden?\n\nEs folgt die Anmeldung mit dem Konto des Besitzers der Ablage. Gearbeitet wird danach weiter mit dem eigenen Konto.")) od.connectOwner(); };
  const oOff = $("#rOwnOff", card);
  if (oOff) oOff.onclick = () => { if (!confirm("Besitzer-Konto trennen?\n\nBenutzer und Rechte lassen sich dann auf diesem Gerät nicht mehr ändern, Zugriffe werden nicht mehr angepasst.")) return; od.disconnectOwner(); st.shareErr = null; saveSoon(); render(); };
  const tok = $("#rTamOk", card); if (tok) tok.onclick = () => { st.rightsTampered = null; saveSoon(); render(); };
  // Änderung als Schritt merken; beim Abgleich auf den aktuellen Stand der Rechte-Datei angewendet
  const save = (...ops) => { st.rightsOps = [...(st.rightsDirty ? st.rightsOps || [] : []), ...ops]; st.rightsDirty = true; saveSoon(); sync.schedule(500); render(); };
  const remove = async (mail) => {
    if (!confirm(`${mail} entfernen?\n\nDie Person hat danach keinen Zugriff mehr auf Stahlwork-Daten.`)) return false;
    save({ mail, del: true }); // die Zugriffe entfernt der nächste Abgleich (Gerät des Besitzers bzw. mit verbundenem Besitzer-Konto)
  };
  // Fenster zum Anlegen (mail = null) und Bearbeiten – eigene Zeile: nur die Module
  const editWin = (mail) => {
    const isNew = !mail, self = mail === me;
    const rw = isNew ? { doc: true } : rowRights(mail);
    const adm0 = !isNew && admins.includes(mail);
    // je Modul ein Schalter: aus / an (BauTer, BauKon, BauMon: aus / lesen / bearbeiten), Admin ebenso
    const val = { ...Object.fromEntries(RIGHT_MODS.map(([k]) => [k, rw[k] ? "on" : ""])), ter: rw.terEdit ? "edit" : rw.ter ? "read" : "", kon: rw.konEdit ? "edit" : rw.kon ? "read" : "", mon: rw.monEdit ? "edit" : rw.mon ? "read" : "", tag: rawTag(mail), admin: adm0 ? "on" : "" };
    const segRow = (k, label, opts, sub = "") => `<div class="r-row"><span class="r-l">${label}${sub ? `<small>${sub}</small>` : ""}</span><div class="seg e-${k}" role="group" aria-label="${h(label)}">${opts.map(([v, t]) => `<button type="button" data-t="${v}">${t}</button>`).join("")}</div></div>`;
    const ON = [["", "aus"], ["on", "an"]];
    const ds = isNew ? [] : devsOf(mail);
    const body = el(`<div class="mon-form r-form">
        ${isNew ? `<label class="field-label" for="eMail">E-Mail (Anmeldename)</label><input type="email" id="eMail" class="e-mail" placeholder="${h((CONFIG.orgDomains || [])[0] ? "name@" + CONFIG.orgDomains[0] : "vorname.nachname@…")}" autocomplete="off">` : `<p class="r-who"><b>${h(nameOf(mail))}${self && (!ab || sync.ownerLinked()) ? ` <span class="p-badge">Besitzer</span>` : ""}</b><span class="muted">${h(mail)}</span></p>`}
        <label class="field-label">Rolle <span class="muted">(nur Kennzeichnung, ändert keine Rechte)</span></label>
        <div class="chips r-roles">${ROLES.map(([k, t]) => `<button type="button" class="chip role-chip role-${k.toLowerCase()} ${!isNew && sync.rolesOf(data, mail).includes(k) ? "on" : ""}" data-r="${k}"><b>${k}</b> ${t}</button>`).join("")}</div>
        <label class="field-label">Module</label>
        <div class="r-rows">${RIGHT_MODS.map(([k, l]) => k === "ter" || k === "kon" || k === "mon" ? segRow(k, l, [["", "aus"], ["read", "lesen"], ["edit", "bearbeiten"]], MOD_SUB[k]) : k === "tag" ? segRow(k, l, [["", "aus"], ["read", "lesen"], ["write", "schreiben"]], MOD_SUB[k]) : segRow(k, l, ON, MOD_SUB[k])).join("")}</div>
        ${self ? "" : `<label class="field-label">Verwaltung</label><div class="r-rows">${segRow("admin", "Admin", ON, "darf Benutzer und Rechte verwalten")}</div>
          <p class="muted small-note r-adm-note">Ein Admin kann Benutzer und Rechte erst ändern, wenn auf dem eigenen Gerät unter „Benutzer und Rechte“ das Besitzer-Konto verbunden ist.</p>`}
        ${ds.length ? `<label class="field-label">Geräte</label><div class="r-devs">${ds.map((d, i) => `<div class="r-devrow"><span class="${devOld(d, minV) ? "old" : ""}">${devText(d, minV)}</span><button type="button" class="icon-btn r-devdel" data-i="${i}" title="Gerät aus der Liste entfernen" aria-label="Gerät entfernen"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join("")}</div>
          <p class="muted small-note">Entfernen nur aus dieser Liste – meldet sich das Gerät wieder, erscheint es neu. Geräte ohne Meldung seit 30 Tagen werden ausgeblendet.</p>` : ""}</div>`);
    // BauTag: mit BauMon bearbeiten immer „verwalten“ (Schalter gesperrt); mit BauMon lesen mindestens „lesen“ („aus“ gesperrt)
    const draw = () => {
      const lock = val.mon === "edit", minRead = val.mon === "read";
      const tagShown = minRead && !val.tag ? "read" : val.tag;
      $$(".seg[class*='e-']", body).forEach((sg) => { const k = [...sg.classList].find((c) => c.startsWith("e-")).slice(2); $$("[data-t]", sg).forEach((b) => b.classList.toggle("on", k === "tag" ? !lock && b.dataset.t === tagShown : b.dataset.t === val[k])); });
      const tg = $(".seg.e-tag", body); if (tg) { tg.classList.toggle("r-locked", lock); $$("[data-t]", tg).forEach((b) => { b.disabled = lock || (minRead && b.dataset.t === ""); }); }
    };
    $$(".seg[class*='e-'] [data-t]", body).forEach((b) => { b.onclick = () => { const k = [...b.parentElement.classList].find((c) => c.startsWith("e-")).slice(2); val[k] = b.dataset.t; draw(); }; });
    draw();
    $$(".role-chip", body).forEach((b) => { b.onclick = () => b.classList.toggle("on"); });
    const roles = () => $$(".role-chip.on", body).map((b) => b.dataset.r);
    $$(".r-devdel", body).forEach((b) => { b.onclick = async () => {
      const d = ds[Number(b.dataset.i)];
      if (!d || !confirm(`Gerät aus der Liste entfernen?\n\n${d.device || "Gerät"} · ${String(d.app || "").replace(/-.*/, "")}`)) return;
      try { await sync.removeDevice(d); devList = (devList || []).filter((x) => x !== d); b.closest(".r-devrow").remove(); requestRender(); }
      catch (e) { toast("Entfernen nicht möglich: " + (e.message || e), "warn", 6000); }
    }; });
    const acts = [];
    if (!isNew && !self) acts.push({ label: "Entfernen", cls: "danger-outline", fn: () => { remove(mail); } });
    acts.push({ label: "Abbrechen", fn: () => {} });
    acts.push({ label: isNew ? "Hinzufügen" : "Speichern", cls: "primary", fn: () => {
      const mods = { doc: val.doc === "on", mon: val.mon === "edit", monRead: val.mon === "read", kon: val.kon === "edit", konRead: val.kon === "read", ter: !!val.ter, terEdit: val.ter === "edit", tag: val.tag === "write", tagRead: val.tag === "read" };
      const adm = self ? true : val.admin === "on";
      const any = RIGHT_KEYS_UI.some((k) => mods[k]) || mods.konRead || mods.monRead || mods.tagRead;
      if (!any && !adm && isNew) { toast("Bitte mindestens ein Modul wählen.", "warn"); return false; }
      // alle Module aus (z. B. vorübergehend während einer Umstellung): Person bleibt in der Liste, kann aber nichts eingeben
      if (!any && !adm && rowRights(mail) && sync.anyModule(rowRights(mail)) && !confirm(`Alle Rechte von ${nameOf(mail)} ausschalten?\n\nDie Person bleibt in der Liste, kann Stahlwork aber nicht mehr nutzen, bis wieder ein Modul eingeschaltet ist. Eingaben, die noch auf dem Gerät liegen, bleiben dort erhalten.`)) return false;
      if (self) { save(ab ? { mail, user: { ...mods, own: true } } : { ownerRights: mods }, { mail, roles: roles() }); return; }
      if (isNew) {
        const m = $(".e-mail", body).value.trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(m)) { toast("Bitte eine gültige E-Mail-Adresse (Anmeldename) eingeben.", "warn"); return false; }
        const doms = (CONFIG.orgDomains || []).map((d) => String(d).toLowerCase());
        if (doms.length && !doms.includes(m.split("@")[1])) { toast(`Nur Firmenadressen möglich (@${doms.join(", @")}).`, "warn", 6000); return false; }
        if (m === me || (data.users || {})[m]) { toast("Diese Person steht schon in der Liste.", "warn"); return false; }
        if (adm && !confirm(`${m} zum Admin machen?\n\nAdmins dürfen Benutzer und Rechte verwalten (auch weitere Admins ernennen).`)) return false;
        // Zugriffe je Ordner setzt der nächste Abgleich (Gerät des Besitzers bzw. mit verbundenem Besitzer-Konto)
        toast(`${m} eingetragen. Jetzt den Einladungslink schicken – der Zugriff wird beim nächsten Abgleich gesetzt.`, "info", 7000);
        save({ mail: m, user: { ...mods, own: true }, ...(adm ? { admin: true } : {}) }, { mail: m, roles: roles() });
        return;
      }
      if (adm && !adm0 && !confirm(`${mail} zum Admin machen?\n\nAdmins dürfen Benutzer und Rechte verwalten (auch weitere Admins ernennen).`)) return false;
      save({ mail, user: { ...mods, own: true }, admin: adm }, { mail, roles: roles() });
    } });
    monModal(isNew ? "Benutzer hinzufügen" : self ? "Eigene Rechte" : "Rechte bearbeiten", body, acts);
    if (isNew) setTimeout(() => { const i = $(".e-mail", body); if (i) i.focus(); }, 50);
  };
  for (const tr of mayEdit ? $$("tr[data-mail]", card) : []) {
    tr.onclick = (e) => { if (e.target.closest("a, button")) return; editWin(tr.dataset.mail); };
    tr.onkeydown = (e) => { if (e.key === "Enter") editWin(tr.dataset.mail); };
  }
  const nb = $("#rNew", card); if (nb) nb.onclick = () => editWin(null);
  const jb = $("#rJoinBtn", card);
  if (jb) jb.onclick = () => { const t = $("#rJoin", card).value.trim(); const m = t.match(/[?&]ablage=([^&#\s]+)/); joinAblage(m ? m[1] : t); };
  const lk = $("#rLink", card);
  if (lk) lk.onclick = async () => {
    try {
      const info = await sync.inviteInfo();
      const url = `${od.redirectUri()}?ablage=${encodeURIComponent(info.driveId)}~${encodeURIComponent(info.itemId)}~${encodeURIComponent((ab && ab.owner) || (od.getAccount() || {}).name || "")}${info.rightsId ? "~" + encodeURIComponent(info.rightsId) : ""}`; // Name des Besitzers der Ablage, Kennung der Rechte-Datei
      try { await navigator.clipboard.writeText(url); toast("Einladungslink kopiert – per E-Mail oder Teams schicken.", "info", 5000); }
      catch { prompt("Einladungslink (kopieren):", url); }
    } catch (e) { toast("Link nicht möglich: " + (e.message || e), "error", 7000); }
  };
}

/* ---------- Umzug in eine neue Ablage (nur Besitzer der bisherigen Ablage, am PC) – Ablauf in js/umzug.js ---------- */
let umzugRunning = false, umzugOpen = false;
function renderUmzugCard(app) {
  const st = S.state;
  // nur in der eigenen Ablage (Besitzer); in einer gemeinsamen Ablage nur, solange ein Umzug unterbrochen ist (Abbrechen)
  if (!bvMod.isPc() || (od.getAblage() && !(st.umzug === "sperre" && st.rights && st.rights.admin))) return;
  const t = od.target.account();
  const gesperrt = st.umzug === "sperre";
  const open = gesperrt || umzugOpen;
  const card = el(`<div class="card umzug-card fold${open ? " open" : ""}"><button type="button" class="fold-head" aria-expanded="${open}">${FOLD_ICO}<h3>Umzug in eine neue Ablage</h3></button><div class="fold-body">
    ${gesperrt ? `<p class="error-text">Ein Umzug wurde begonnen und nicht abgeschlossen. Die bisherige Ablage ist gesperrt – niemand kann speichern, Eingaben bleiben auf den Geräten.</p>`
      : `<p class="muted">Alle Daten werden in die Ablage eines anderen Kontos kopiert. Danach wechseln alle Geräte beim nächsten Abgleich von selbst dorthin, Eingaben auf den Geräten werden übernommen. Die bisherige Ablage bleibt unverändert als Sicherung. Während des Umzugs kann niemand speichern.</p>`}
    <p>${t ? `${od.getAblage() ? "Verbundenes Konto" : "Konto der neuen Ablage"}: <b>${h(t.name || t.username)}</b> <span class="muted">${h(t.username)}</span> · <button type="button" class="link-btn" id="uzOff">trennen</button>` : `<button type="button" class="secondary" id="uzOn">Konto der neuen Ablage verbinden</button>`}</p>
    <div class="row wrap">${t ? `<button type="button" class="primary" id="uzGo">${gesperrt ? "Umzug fortsetzen" : "Umzug starten"}</button>` : ""}${gesperrt ? `<button type="button" class="danger-outline" id="uzStop">Umzug abbrechen</button>` : ""}</div></div></div>`);
  app.appendChild(card);
  foldToggle(card, (o) => { umzugOpen = o; });
  const on = $("#uzOn", card);
  if (on) on.onclick = () => { if (confirm("Konto der neuen Ablage verbinden?\n\nEs folgt die Anmeldung mit diesem Konto. Gearbeitet wird danach weiter mit dem eigenen Konto.")) od.connectOwner(); };
  const off = $("#uzOff", card);
  if (off) off.onclick = () => { if (!confirm("Konto der neuen Ablage trennen?")) return; od.disconnectOwner(); render(); };
  const stop = $("#uzStop", card);
  if (stop) stop.onclick = async () => {
    if (umzugRunning || !confirm("Umzug abbrechen?\n\nDie Sperre wird aufgehoben, die bisherige Ablage gilt weiter. Eine unvollständige Kopie in der neuen Ablage bleibt liegen und wird beim nächsten Versuch ersetzt.")) return;
    try { await umzug.cancel(); toast("Umzug abgebrochen – die bisherige Ablage gilt weiter.", "info", 6000); sync.schedule(500); }
    catch (e) { toast("Abbrechen nicht möglich: " + (e.message || e), "error", 8000); }
    render();
  };
  const go = $("#uzGo", card);
  if (go) go.onclick = () => startUmzug(gesperrt);
}
async function startUmzug(gesperrt, replace = false) {
  if (umzugRunning) return;
  const why = umzug.blocker();
  if (why) { toast(why, "warn", 6000); return; }
  if (!navigator.onLine) { toast("Der Umzug geht nur mit Internet.", "warn"); return; }
  if (!replace && !confirm(`${gesperrt ? "Umzug fortsetzen" : "Umzug jetzt starten"}?\n\nDie bisherige Ablage wird gesperrt, dann werden alle Daten kopiert und geprüft. Das Fenster bis zum Ende geöffnet lassen.\n\nTipp: vorher alle anderen Nutzer auf „alle Rechte aus“ stellen.`)) return;
  umzugRunning = true;
  const stay = (e) => { e.preventDefault(); e.returnValue = ""; };
  window.addEventListener("beforeunload", stay);
  setBusy("Umzug wird vorbereitet …");
  try {
    const res = await umzug.run((txt) => setBusy("Umzug: " + txt), { replace });
    setBusy("Umzug: Wechsel zur neuen Ablage …");
    await sync.whenIdle(); await sync.run({ full: true });
    setBusy(null);
    alert(`Umzug abgeschlossen.\n\n${res.files} Dateien kopiert und geprüft. Alle Geräte wechseln beim nächsten Abgleich zur neuen Ablage.${res.warn.length ? "\n\nHinweise:\n" + res.warn.join("\n") : ""}\n\nDanach die Rechte wieder einschalten.`);
  } catch (e) {
    setBusy(null);
    console.warn("Umzug", e);
    if (e && e.exists && !replace) {
      umzugRunning = false;
      window.removeEventListener("beforeunload", stay);
      if (confirm(`${e.message}\n\nZ. B. von einem abgebrochenen Versuch. In den Papierkorb verschieben und neu kopieren?`)) return await startUmzug(gesperrt, true);
      return;
    }
    alert("Umzug nicht abgeschlossen: " + (e.message || e) + (S.state.umzug === "sperre" ? "\n\nDie bisherige Ablage bleibt gesperrt, bis der Umzug fortgesetzt oder abgebrochen wird." : ""));
  } finally {
    umzugRunning = false;
    window.removeEventListener("beforeunload", stay);
    render();
  }
}

function renderSettings(app) {
  const s = sync.status;
  let odHtml;
  if (!od.isConfigured()) {
    odHtml = `
      <p><strong>Noch nicht eingerichtet.</strong> Stahlwork speichert derzeit nur auf diesem Gerät.</p>
      <p class="muted">Für die Anmeldung muss die App bei Microsoft registriert und die Anwendungs-ID in <code>js/config.js</code> eingetragen werden (siehe README).</p>`;
  } else if (!od.isSignedIn()) {
    odHtml = `
      <p>Nicht angemeldet.${s.message ? ` <span class="muted">(${h(s.message)})</span>` : ""}</p>
      <p class="muted">Mit dem Firmenkonto anmelden. Danach sind Bauvorhaben und Favoriten auf allen eigenen Geräten gleich.</p>
      <button class="primary" id="login" type="button">Mit Microsoft anmelden</button>`;
  } else {
    const acc = od.getAccount();
    odHtml = `
      <p>Angemeldet als <strong>${h(userName(acc.username) || personName(acc.name) || acc.username)}</strong><br><span class="muted">${h(acc.username || "")}</span></p>
      ${s.kind === "signedout" ? `<div class="auth-expired"><p><strong>Anmeldung abgelaufen.</strong> Es wird gerade nicht synchronisiert – Änderungen bleiben auf dem Gerät und werden nach dem Anmelden hochgeladen.</p>
        <button class="primary" id="relogin" type="button">Neu anmelden</button></div>` : ""}
      <p class="muted">Ablage: ${od.getAblage() ? `gemeinsame Ablage von ${h(od.getAblage().owner || "Kollege")} › ${h(CONFIG.appFolder)}` : `eigene Ablage › ${h(CONFIG.appFolder)}`}<br>
        Zuletzt synchronisiert: ${s.lastSync ? formatDateTimeDE(s.lastSync) : "–"}<br>
        Ausstehend: ${s.pending}${s.kind === "error" ? `<br><span class="error-text">Fehler: ${h(s.message)}</span>` : ""}</p>
      <div class="row wrap">
        <button class="secondary" id="logout" type="button">Abmelden</button>
        <button class="primary" id="syncNow" type="button">Jetzt synchronisieren</button>
      </div>
      <p class="muted" style="margin:14px 0 6px">Gerät weitergeben, fremder oder gemeinsam genutzter PC?</p>
      <button class="danger-outline" id="wipe" type="button">Abmelden und Daten von diesem Gerät löschen</button>`;
  }

  app.appendChild(el(`<div class="page-head"><h1>Einstellungen</h1></div>`));
  app.appendChild(el(`<div class="card"><h3 class="section-title">Konto &amp; Ablage</h3>${odHtml}</div>`));
  if (od.isConfigured() && od.isSignedIn()) { renderRightsCard(app); renderUmzugCard(app); }
  // E-Mail-Signatur für Mails aus der App (z. B. Bühnen abmelden) – je Konto, auf allen Geräten
  // Das Feld zeigt immer die Signatur, die verwendet wird: automatisch (aus dem Microsoft-Profil) oder die selbst geänderte.
  const auto = autoSignature();
  const showSig = !!(currentRights() || {}).mon && monCanEdit(); // nur BauMon (bearbeiten) schreibt E-Mails (Bühnen abmelden)
  const prof = S.state.prefs.profile || {};
  const noPhone = auto && !prof.phone && !prof.mobile && !/\bTel\b/i.test(S.state.prefs.mailSignature || "");
  const sigCard = el(`<div class="card"><h3 class="section-title">E-Mail-Signatur</h3>
    <div class="row"><p class="muted small-note grow" id="sigShort"></p><button type="button" class="secondary small" id="sigToggle">Anzeigen und bearbeiten</button></div>
    <div class="sig-body" hidden>
    <p class="muted">Steht unter E-Mails, die BauMon vorbereitet (Bühne abmelden). Sie wird automatisch aus dem Microsoft-Profil (Name, Telefon, E-Mail) und dem Bühler-Firmenblock erstellt und lässt sich direkt im Feld ändern.</p>
    ${noPhone ? `<p class="warn-note">Im Microsoft-Profil ist keine Telefonnummer hinterlegt. Bitte unten im Feld eintragen (z. B. „Tel. +49 (0) 7453 9398-0 · Fax -33“).</p>` : ""}
    <textarea id="mailSig" rows="${auto ? 14 : 6}" placeholder="Max Mustermann&#10;Montageleitung&#10;Friedrich Bühler GmbH &amp; Co. KG&#10;Tel. …"></textarea>
    <div class="row"><p class="muted small-note grow" id="sigState"></p><button type="button" class="secondary small" id="sigReset" hidden>Automatische wiederherstellen</button></div></div></div>`);
  if (showSig) app.appendChild(sigCard);
  const sigEl = $("#mailSig", sigCard), sigState = $("#sigState", sigCard), sigReset = $("#sigReset", sigCard);
  // erst auf Knopfdruck anzeigen/bearbeiten
  const sigBody = $(".sig-body", sigCard), sigToggle = $("#sigToggle", sigCard), sigShort = $("#sigShort", sigCard);
  sigToggle.onclick = () => { sigBody.hidden = !sigBody.hidden; sigToggle.textContent = sigBody.hidden ? "Anzeigen und bearbeiten" : "Schließen"; if (!sigBody.hidden) sigEl.focus(); };
  const own = () => (S.state.prefs.mailSignature || "").trim();
  const showState = () => {
    const o = own();
    sigState.textContent = !auto ? "Wird automatisch gespeichert und gilt für dieses Konto auf allen Geräten."
      : o ? "Selbst geändert – gilt für dieses Konto auf allen Geräten." : "Automatisch – passt sich an, wenn sich das Microsoft-Profil ändert.";
    sigReset.hidden = !(auto && o);
    sigShort.textContent = (o ? "Selbst geändert" : auto ? "Automatisch aus dem Microsoft-Profil" : "Noch keine Signatur") + (noPhone ? " · Telefonnummer fehlt" : "");
  };
  sigEl.value = own() || auto;
  showState();
  const store = (v) => {
    const pr = S.state.prefs;
    // unverändert = automatisch (dann wird nichts Eigenes gespeichert)
    pr.mailSignature = v.trim() === auto.trim() ? "" : v.slice(0, 2000);
    pr.sigUpdatedAt = Date.now(); pr.rev = (pr.rev || 0) + 1; pr.dirty = true;
    saveSoon();
    showState();
  };
  sigEl.addEventListener("input", () => store(sigEl.value));
  sigReset.onclick = () => { sigEl.value = auto; store(auto); };
  app.appendChild(el(`
    <div class="card">
      <h3 class="section-title">Speicher auf diesem Gerät</h3>
      <p class="muted" id="storageInfo">wird ermittelt …</p>
    </div>`));
  app.appendChild(el(`<p class="muted center">Stahlwork ${h(APP_VERSION)}</p>`));

  const reBtn = $("#relogin");
  if (reBtn) reBtn.onclick = async () => { await saveNow(); od.relogin(); };
  const loginBtn = $("#login");
  if (loginBtn) loginBtn.onclick = () => od.login();
  const syncBtn = $("#syncNow");
  if (syncBtn) syncBtn.onclick = async () => { await sync.run({ full: true }); render(); };
  const wipeBtn = $("#wipe");
  if (wipeBtn) wipeBtn.onclick = async () => {
    const pending = sync.status.pending;
    const warn = pending
      ? `\n\nACHTUNG: ${pending} Änderung(en) sind noch NICHT hochgeladen und gehen dabei verloren!`
      : "\n\nIn der Ablage bleibt alles erhalten.";
    if (!confirm(`Alle App-Daten von diesem Gerät löschen und abmelden?${warn}`)) return;
    await resetLocal();
    try { const dbs = await caches.keys(); await Promise.all(dbs.filter((k) => k.startsWith("baudoc-") || k.startsWith("stahlwork-")).map((k) => caches.delete(k))); } catch {}
    od.logout();
  };
  const logoutBtn = $("#logout");
  if (logoutBtn) logoutBtn.onclick = () => {
    if (confirm("Abmelden?\n\nDie Daten bleiben auf diesem Gerät gespeichert, sind aber erst nach erneuter Anmeldung wieder zugänglich.")) od.logout();
  };


  (async () => {
    const info = $("#storageInfo");
    try {
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
      const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
      const mb = (n) => (n / 1048576).toFixed(1) + " MB";
      if (info) {
        info.innerHTML =
          (est ? `Belegt: ${mb(est.usage || 0)}<br>` : "") +
          (persisted || isStandalone()
            ? "Daten sind vor automatischem Löschen geschützt ✓"
            : "Daten sind <strong>nicht</strong> vor automatischem Löschen durch den Browser geschützt. Tipp: Stahlwork installieren (siehe oben).");
      }
    } catch {
      if (info) info.textContent = "Keine Angaben verfügbar.";
    }
  })();
}

/* =========================================================
   Start
========================================================= */
async function cleanupOrphanImages() {
  try {
    const used = new Set();
    for (const p of [...allProjects(), ...allOwnProjects()]) for (const img of filesOfProject(p)) used.add(img.id);
    for (const ids of Object.values(draftImgs)) ids.forEach((id) => used.add(id));
    for (const a of Object.values(draftAnl)) { if (a && a.id) used.add(a.id); if (a && a.mkf && a.mkf.id) used.add(a.mkf.id); }
    for (const m of Object.values(draftMk)) if (m && m.orig && m.orig.id) used.add(m.orig.id);
    const keys = await db.imgKeys();
    for (const k of keys) if (!used.has(k)) await db.imgDelete(k);
  } catch (e) { console.warn("Aufräumen", e); }
}

// Anderes Konto als zuletzt? Dann nicht die Daten zweier Nutzer vermischen.
async function checkAccount() {
  const acc = od.getAccount();
  if (!acc) return;
  const st = S.state;
  const id = acc.homeAccountId || acc.username;
  if (st.accountId && st.accountId !== id && allProjects().length) {
    const ok = confirm(
      `Angemeldet als ${acc.username}.\n\nAuf diesem Gerät liegen noch Daten eines anderen Kontos. ` +
      `Sollen diese lokalen Daten entfernt werden? (In der Ablage bleibt alles erhalten.)\n\n` +
      `Abbrechen = Daten behalten`
    );
    if (ok) await resetLocal();
  }
  st.accountId = id;
  await saveNow();
}

function setupServiceWorker() {
  // Offline-Speicher: auf der echten Seite (https); lokal nur zum Testen mit ?sw
  if ("serviceWorker" in navigator && (location.protocol === "https:" || (location.hostname === "localhost" && location.search.includes("sw")))) {
    // Erste Installation übernimmt still; jede weitere Übernahme = neue Version -> Hinweis
    let swReady = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then((reg) => {
        // beim Zurückkehren in die App nach neuer Version schauen
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
      })
      .catch((e) => console.warn("Service Worker", e));
    // neue Version übernommen -> automatisch neu laden, sobald es niemanden stört:
    // beim Start (noch nichts getippt), wenn die App in den Hintergrund geht, oder nach 20 s ohne Eingabe
    // ohne offenes Fenster/Kamera/Markieren/Eingabefeld. Bis dahin Hinweis mit Knopf.
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!swReady) { swReady = true; return; }
      updatePending = true;
      if (document.hidden || (!userTouched && autoReloadSafe())) { reloadForUpdate(); return; }
      showUpdateBar();
    });
    const tryAuto = () => { if (updatePending && !updating && (document.hidden || (Date.now() - lastUserInput > 20000 && autoReloadSafe()))) reloadForUpdate(); };
    document.addEventListener("visibilitychange", tryAuto);
    setInterval(tryAuto, 5000);
    for (const ev of ["pointerdown", "keydown", "input", "wheel", "touchstart"]) document.addEventListener(ev, () => { lastUserInput = Date.now(); userTouched = true; }, { capture: true, passive: true });
  }
}
let updatePending = false, lastUserInput = Date.now(), userTouched = false;
// Mindestversion nicht erreicht: neue Version holen (lädt dann automatisch neu, siehe oben) + Hinweis mit Knopf
let outdatedAsked = 0;
function showOutdated() {
  if (Date.now() - outdatedAsked > 60000 && "serviceWorker" in navigator) {
    outdatedAsked = Date.now();
    navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
  }
  let bar = $("#updateBar");
  if (!bar) { showUpdateBar(); bar = $("#updateBar"); }
  if (bar && !updating) {
    bar.querySelector("span").textContent = "Diese Version ist veraltet – bitte aktualisieren";
    // erst die neue Version holen, dann neu laden
    bar.querySelector("button").onclick = () => {
      const b = bar.querySelector("button"); b.disabled = true; b.textContent = "Wird aktualisiert …";
      const go2 = () => setTimeout(reloadForUpdate, 3000);
      if ("serviceWorker" in navigator) navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}).finally(go2); else go2();
    };
  }
}
// Neu laden gefährdet nichts: kein Fenster, keine Kamera, kein Markieren/Unterschreiben, kein Eingabefeld aktiv
// (Texte und Fotos neuer Einträge liegen ohnehin im Gerätespeicher)
function autoReloadSafe() {
  if (document.querySelector(".cam-modal, .draw-modal, .sig-modal, .mon-modal:not(.bv-modal), .add-sheet-bg, .add-pop, dialog[open]")) return false;
  for (const id of ["pdfModal", "imgModal"]) { const m = document.getElementById(id); if (m && getComputedStyle(m).display !== "none") return false; }
  const a = document.activeElement;
  if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return false;
  return true;
}
async function reloadForUpdate() {
  if (updating) return;
  updating = true;
  const btn = $("#updateBar button");
  if (btn) { btn.disabled = true; btn.textContent = "Wird aktualisiert …"; }
  // Zustand sichern (höchstens 2 s warten), dann neu laden
  await Promise.race([saveNow().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  location.reload();
  setTimeout(() => { location.href = location.pathname; }, 2500); // falls der Browser das Neuladen verweigert
}
function showUpdateBar() {
  if ($("#updateBar")) return;
  const bar = el(`<div id="updateBar" class="update-bar"><span>Neue Version von Stahlwork verfügbar</span><button class="primary small" type="button">Jetzt aktualisieren</button></div>`);
  bar.querySelector("button").onclick = () => reloadForUpdate();
  document.body.appendChild(bar);
}

/* ---------- Gerätespeicher öffnet nicht (Safari) ----------
   Prüfen, ob ein neuer Speicher funktioniert, und dann anbieten, damit zu starten.
   Daten kommen aus OneDrive; der alte Speicher bleibt unangetastet (dort liegen ggf.
   noch nicht hochgeladene Änderungen). */
async function storageRescue(err) {
  window.__appReady = true; // Startwächter: wir zeigen selbst einen Hinweis
  const app = $("#app");
  const msg = (err && err.message) || String(err);
  if (/^Zurücksetzen nicht möglich/.test(msg)) { await offerNewDb(msg); return; } // Zurücksetzen hat nicht geklappt -> neuer Speicher
  // 1. Wahl: nur den gespeicherten App-Stand entfernen (Speicher selbst funktioniert meist,
  //    nur dieser eine Eintrag ist unlesbar). Daten kommen danach aus OneDrive.
  app.innerHTML = `<div class="card boot-fail"><h3>Gerätespeicher antwortet nicht</h3>
    <p>Safari öffnet gerade den Speicher dieser App nicht (${h(msg)}). Das liegt an Safari, nicht an den Daten.</p>
    <p class="muted">Am besten: App ganz schließen (vom unteren Rand hochwischen und Stahlwork wegschieben) und neu öffnen – oder das iPhone neu starten.</p>
    <p class="muted">Oder sofort weiterarbeiten: „Ohne Gerätespeicher starten“ lädt die Daten nach dem Anmelden aus der Ablage. Es wird <strong>nichts gelöscht</strong> – der bisherige Stand bleibt auf dem Gerät erhalten.</p>
    <div class="row wrap"><button class="primary" type="button" id="freshStart">Ohne Gerätespeicher starten</button>
    <button class="secondary" type="button" id="retryDb">Nochmal versuchen</button></div>
    <details class="muted" style="margin-top:12px"><summary>Weitere Möglichkeit</summary>
    <p>„Zurücksetzen“ entfernt den gespeicherten Stand. Was noch nicht hochgeladen war, geht dabei verloren.</p>
    <button class="secondary small" type="button" id="resetState">Gespeicherten Stand zurücksetzen</button></details>
    <p class="muted" id="resetInfo"></p></div>`;
  $("#retryDb").onclick = () => location.replace(location.pathname + location.search);
  $("#freshStart").onclick = () => { try { localStorage.setItem("stahlwork-fresh", "1"); } catch {} location.replace(location.pathname + location.search); };
  $("#resetState").onclick = async () => {
    const b = $("#resetState"); b.disabled = true; b.textContent = "Wird zurückgesetzt …";
    // Löschen beim nächsten Start, BEVOR gelesen wird (der hängende Lesevorgang dieser Seite würde es blockieren)
    try { localStorage.setItem("stahlwork-reset-state", "1"); } catch {
      $("#resetInfo").textContent = "Zurücksetzen nicht möglich – es wird ein neuer Speicher geprüft …";
      await offerNewDb(msg);
      return;
    }
    location.replace(location.pathname + location.search);
  };
}

// Gerätespeicher hängt, App läuft mit der Sicherung: Hinweis + im Hintergrund erneut versuchen
let degradedShown = false;
function storageDegradedNotice() {
  degradedShown = true;
  setTimeout(() => toast("Gerätespeicher gerade nicht erreichbar – die Daten sind sicher (Sicherung). Es wird im Hintergrund weiter versucht.", "warn", 9000), 800);
  db.startRecovery();
}
// Gerätespeicher wieder erreichbar (nach Hänger, z. B. iPhone nach App-Wechsel): Stand sichern, Reserve-Fotos übernehmen
let reserveHint = 0;
function setupStorageRecovery() {
  db.onRecover(async () => {
    S.storageDegraded = null;
    await saveNow(); // Stand wieder in den Gerätespeicher schreiben
    let n = 0;
    try { n = await db.flushReserve(); } catch (e) { console.warn(e); }
    try { await db.flushPdfReserve(); } catch (e) { console.warn(e); }
    // Meldung nur, wenn vorher ein Hinweis kam oder Fotos übernommen wurden (sonst still im Hintergrund)
    if (n || degradedShown) toast(n ? `Gerätespeicher wieder verfügbar – ${n} Foto${n > 1 ? "s" : ""} übernommen.` : "Gerätespeicher wieder verfügbar.", "info", 4000);
    degradedShown = false;
    if (n) render();
  });
  db.onReserve(() => {
    if (Date.now() - reserveHint < 60000) return;
    reserveHint = Date.now();
    toast("Gerätespeicher hängt gerade – Foto ist vorläufig gesichert und wird automatisch übernommen.", "warn", 7000);
  });
}

async function offerNewDb(msg) {
  const app = $("#app");
  const alt = db.dbName === "baudoc_db_v1" ? "stahlwork_db_2" : "stahlwork_db_" + Date.now();
  const probe = await db.probeDb(alt + "_probe");
  if (probe.ok) {
    app.innerHTML = `<div class="card boot-fail"><h3>Gerätespeicher öffnet nicht</h3>
      <p>Safari öffnet den bisherigen Speicher dieser Seite nicht mehr (${h(msg)}). Ein neuer Speicher funktioniert.</p>
      <p class="muted">Mit dem neuen Speicher startet Stahlwork leer und lädt die Bauvorhaben nach dem Anmelden aus der Ablage.
      Der alte Speicher wird <strong>nicht gelöscht</strong> – Änderungen, die dort noch nicht hochgeladen sind, bleiben erhalten.</p>
      <div class="row wrap"><button class="primary" type="button" id="useNewDb">Mit neuem Speicher starten</button>
      <button class="secondary" type="button" id="retryDb">Nochmal versuchen</button></div></div>`;
    $("#useNewDb").onclick = () => { try { localStorage.setItem("stahlwork-db", alt); } catch {} location.replace(location.pathname + location.search); };
  } else {
    app.innerHTML = `<div class="card boot-fail"><h3>Gerätespeicher nicht verfügbar</h3>
      <p>Safari erlaubt dieser Seite gerade gar keinen Gerätespeicher (${h(msg)}; Test: ${h(probe.why || "")}).</p>
      <p class="muted">Abhilfe: iPhone neu starten. Hilft das nicht: Einstellungen › Apps › Safari › Erweitert › Website-Daten › „github.io“ löschen
      (danach lädt Stahlwork alles aus der Ablage; nur noch nicht Hochgeladenes geht verloren).</p>
      <button class="secondary" type="button" id="retryDb">Nochmal versuchen</button></div>`;
  }
  $("#retryDb").onclick = () => location.replace(location.pathname + location.search);
}

// Passen Startseite (index.html) und Programm (js) zusammen? Sonst Offline-Speicher erneuern.
function versionMismatch() {
  const m = document.querySelector('meta[name="app-version"]');
  const page = m ? m.content : "(alt)";
  if (page === APP_VERSION) return false;
  console.warn("Versionen passen nicht zusammen", page, APP_VERSION);
  let last = 0;
  try { last = Number(localStorage.getItem("stahlwork-repair") || 0); } catch {}
  if (Date.now() - last > 10 * 60 * 1000 && window.__bootRepair) {
    // einmal automatisch reparieren (höchstens alle 10 Minuten, keine Schleife)
    try { localStorage.setItem("stahlwork-repair", String(Date.now())); } catch {}
    window.__bootRepair();
  } else if (window.__bootShow) {
    window.__bootShow(`Startseite ${page}, Programm ${APP_VERSION}`);
  }
  return true;
}

let slowInit = false;
(async function init() {
  // im versteckten Anmeldefenster von Microsoft (iframe) nie die App starten – sonst startet sie dort ein zweites Mal
  if (window.self !== window.top) { window.__appReady = true; return; }
  if (versionMismatch()) return;
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch {}
  // zuerst: Offline-Speicher/Updates – damit ein Update auch dann ankommt, wenn der Start hängt
  try { setupServiceWorker(); } catch (e) { console.warn("Service Worker", e); }

  window.__bootStep = "Gerätespeicher lesen";
  try {
    await load();
  } catch (e) {
    await storageRescue(e);
    return;
  }
  setupStorageRecovery();
  if (S.storageDegraded) storageDegradedNotice();
  else db.flushPdfReserve().catch(() => 0).then(() => db.flushReserve()).then((n) => { if (n) { toast(`${n} vorläufig gesicherte${n > 1 ? "" : "s"} Foto${n > 1 ? "s" : ""} übernommen.`, "info", 4000); render(); } }).catch(() => {});
  if (!S.state.drafts || typeof S.state.drafts !== "object") S.state.drafts = {};
  if (!S.state.draftImgs || typeof S.state.draftImgs !== "object") S.state.draftImgs = {};
  if (!S.state.draftAnl || typeof S.state.draftAnl !== "object") S.state.draftAnl = {};
  if (!S.state.draftMk || typeof S.state.draftMk !== "object") S.state.draftMk = {};
  if (S.state.listScroll && typeof S.state.listScroll === "object") listScroll = S.state.listScroll;
  drafts = S.state.drafts;
  draftImgs = S.state.draftImgs;
  draftAnl = S.state.draftAnl;
  draftMk = S.state.draftMk;

  // Browser schließen, während noch hochgeladen wird -> nachfragen (PC)
  window.addEventListener("beforeunload", (e) => {
    if (updating || mailOpening) return; // "Jetzt aktualisieren" / E-Mail öffnen: nicht nachfragen (Daten liegen sicher im Gerätespeicher)
    if (od.isSignedIn() && navigator.onLine && (sync.status.kind === "syncing" || sync.status.pending > 0)) {
      saveNow();
      e.preventDefault();
      e.returnValue = "";
    }
  });
  // Beim Neuladen auf dem zuletzt geöffneten Reiter bleiben (Ansicht wurde beim Laden geprüft);
  // ein geöffnetes BV/Doku wird geschlossen -> Liste des Reiters
  S.state.selectedProjectId = null;
  S.state.selectedDocId = null;

  try {
    window.__bootStep = "Anmeldung vorbereiten";
    // Anmeldung vorbereiten – höchstens 10 s warten, damit die App nie an dieser Stelle hängen bleibt
    const ip = od.init();
    // langsames Netz nach der Anmeldung: kommt die Antwort von Microsoft später doch noch, mit Konto neu starten
    ip.then((acc) => { if (acc && slowInit) location.replace(location.pathname + location.search); }, () => {});
    await Promise.race([ip, new Promise((_, rej) => setTimeout(() => { slowInit = true; rej(new Error("Zeitüberschreitung")); }, 10000))]);
  } catch (e) {
    console.warn("Anmeldung", e);
    loginError = "Anmeldung fehlgeschlagen: " + (e.message || e);
    toast(loginError, "error", 10000);
  }
  window.__bootStep = "Konto prüfen";
  if (await checkAblageLink()) return; // Weiterleitung zur Anmeldung (Zustimmung)
  if (await checkAblagePointer()) return; // gemeinsame Ablage aus dem eigenen OneDrive übernommen -> neu laden
  await checkAccount();

  window.__bootStep = "Anzeige aufbauen";
  setupGlobalSearch();
  setupDrawer();
  initMonUI({ el, $, $$, go, render, busy: setBusy, openPdf: openPdfPreview, storeMonPdf: async (blob, name) => {
    // Montageplanung in OneDrive ablegen (BauMon/Montageplanung); nur wer BauMon bearbeiten darf
    if (!od.isConfigured() || !od.getAccount() || !monCanEdit()) return false;
    try { await db.outboxPut({ id: "monpdf:" + name, mon: true, name, blob }); } catch { return false; }
    await sync.updateOutboxCount(); sync.schedule(800); return true;
  }, schedule: () => sync.schedule(2000), account: () => od.getAccount(), createBV: quickCreateBV, openMail, findBV: (n) => { const p = findByNumber(n); return p ? { p, archived: S.state.archivedProjects.includes(p) } : null; }, placeSuggest: (input, list, cb) => attachPlaceSuggest(input, list, cb), projects: () => S.state.projects.slice().sort((a, b) => a.number.localeCompare(b.number)) });
  initKonUI({ el, $, $$, go, render, busy: setBusy, openPdf: openPdfPreview, storeKonPdf: async (blob, name) => {
    // Einteilung in OneDrive ablegen (BauKon/Einteilung); nur wer BauKon bearbeiten darf
    if (!od.isConfigured() || !od.getAccount() || !konCanEdit()) return false;
    try { await db.outboxPut({ id: "konpdf:" + name, kon: true, name, blob }); } catch { return false; }
    await sync.updateOutboxCount(); sync.schedule(800); return true;
  }, schedule: () => sync.schedule(2000), account: () => od.getAccount(), createBV: quickCreateBV, openMail, findBV: (n) => { const p = findByNumber(n); return p ? { p, archived: S.state.archivedProjects.includes(p) } : null; }, placeSuggest: (input, list, cb) => attachPlaceSuggest(input, list, cb), projects: () => S.state.projects.slice().sort((a, b) => a.number.localeCompare(b.number)) });
  initAuswUI({ el, $, $$, go, render, busy: setBusy, openPdf: openPdfPreview, schedule: () => sync.schedule(2000) });
  initTagUI({ el, $, $$, go, render, busy: setBusy, openPdf: openPdfPreview, storeTagPdf: async (blob, name) => {
    // Bautagesbericht-PDF in OneDrive ablegen (BauTag/PDF); verwalten und lesen
    if (!od.isConfigured() || !od.getAccount() || !(currentRights() || {}).tag) return false;
    try { await db.outboxPut({ id: "tagpdf:" + name, tag: true, name, blob }); } catch { return false; }
    await sync.updateOutboxCount(); sync.schedule(800); return true;
  }, schedule: () => sync.schedule(2000) });
  initTerUI({ el, $, $$, go, render, busy: setBusy, openPdf: openPdfPreview, storeTerPdf: async (blob, name) => {
    // Terminplan in OneDrive ablegen (BauTer/Terminplan); nur wer BauTer bearbeiten darf
    if (!od.isConfigured() || !od.getAccount() || !terCanEdit()) return false;
    try { await db.outboxPut({ id: "terpdf:" + name, ter: true, name, blob }); } catch { return false; }
    await sync.updateOutboxCount(); sync.schedule(800); return true;
  }, schedule: () => sync.schedule(2000), listDevices: sync.listDevices, findBV: (n) => { const p = findByNumber(n); return p ? { p, archived: S.state.archivedProjects.includes(p) } : null; } });
  const rkey = () => JSON.stringify([S.state.rights, S.state.rightsTampered, S.state.view === "settings" ? S.state.rightsData : 0]); // auch Hinweis und geänderte Rechte-Liste sofort zeigen
  let rightsKey = rkey();
  sync.onStatus(() => {
    updateSyncChip(); updateAuthBar(); if (sync.status.outdated) showOutdated();
    // Einstellungen offen (Admin): Geräteliste nach dem Abgleich frisch laden (eigenes Gerät meldet sich dabei)
    if (S.state.view === "settings" && sync.status.kind !== "syncing" && (currentRights() || {}).admin && devAt < (sync.status.lastSync || 0)) loadDevices();
    const k = rkey();
    if (k !== rightsKey) { rightsKey = k; render(); }
  });
  sync.onData(() => requestRender());
  // ältere Jahre der Planung geladen: Ansicht (und ggf. Suche) neu zeichnen
  for (const A of [monArchive, konArchive, terArchive]) A.onLoad(() => { requestRender(); if (!$("#drawer").hidden && $("#gSearch").value.trim()) renderSearch(); });
  onChange((kind) => {
    if (kind === "data") { sync.refreshStatus(); sync.schedule(4000); }
  });

  try { history.replaceState(navState(), ""); } catch {}
  render();
  backToList(true); // nach Neustart (iOS lädt die App oft neu): wieder an der zuletzt gesehenen Stelle der Liste
  window.__appReady = true; // Startwächter (boot.js) Bescheid geben
  if (navigator.webdriver) window.__quickCreateBV = quickCreateBV; // nur für automatische Tests
  try { checkImportLink(); } catch (e) { console.warn("Import", e); }
  try { checkKonImportLink(); } catch (e) { console.warn("Import BauKon", e); }
  await sync.updateOutboxCount();
  cleanupOrphanImages();
  sync.run({ full: true });

  window.addEventListener("online", () => { if (isLocked()) render(); sync.run({ full: true }); });
  window.addEventListener("offline", () => { if (isLocked()) render(); sync.refreshStatus(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveNow();
    else { db.resetDb(); sync.schedule(500, { full: true }); } // iPhone: nach App-Wechsel Verbindung zum Gerätespeicher neu aufbauen
  });
  window.addEventListener("pagehide", () => { saveNow(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) db.resetDb(); });
  setInterval(() => { if (document.visibilityState === "visible") sync.schedule(0, { full: true }); }, 5 * 60 * 1000);

})();
