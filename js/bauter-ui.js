/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauTer – Terminplanung (Oberfläche)
   Ein Reiter „Planung“: je BV eine Zeile – oben blau die Fertigung (Abschnitte), unten rot die Montage.
   Wochenzahlen (t fett / h dünn) stehen in den Sa/So-Zellen, unten die Summen je Woche und je Monat.
   Ablauf: „+ BV einplanen“ → BV steht oben „noch ohne Termine“ → „+ Fertigung“ / „+ Montage“ oder im
   blauen bzw. roten Streifen auf einen Tag tippen (PC: von–bis ziehen).
========================================================= */
import * as K from "./bauter.js";
import { addDays, mondayOf, isoWeek, wdName, shortDate, longDate, holiday, schoolHoliday, parseDay } from "./plan-core.js";
import { escapeHtml as h, toast, stickyHead } from "./util.js";
import { modal, siteField } from "./baumon-ui.js";
import { plField, setPl, loadPlNames, plName } from "./pl.js";
import { buildTerPdf } from "./bauter-pdf.js";

let U = null; // Hilfsfunktionen aus app.js
export function initTerUI(helpers) { U = helpers; }

const editable = () => K.canEdit();
const changed = () => { keepScroll(); U.schedule(); U.render(); };
const WEEKS = 7; // Standard: aktuelle Woche + 6
let weekOffset = 0;
let keep = null; // Scrollposition nach Änderungen behalten
function keepScroll() { const sc = document.querySelector(".ter-card .tp-scroll"); keep = { x: sc ? sc.scrollLeft : 0, y: window.scrollY }; }
let flashBv = null; // nach dem Öffnen aus dem BV: Zeile kurz hervorheben

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const nf = (n) => Math.round(Number(n) || 0).toLocaleString("de-DE");
const range = (a, b) => (a === b ? `${wdName(a)} ${shortDate(a)}` : `${shortDate(a)}–${shortDate(b)}`);
const ICO_PREV = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;
const ICO_NEXT = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`;
const ICO_LOCK = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const ICO_OPEN = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>`;

// Angaben zum BV aus den Bauvorhaben (Bauherr, Ort, PL); ohne BV: Bezeichnung aus dem Plan
export function bvInfo(bv) {
  const plan = K.planOf(bv);
  const hit = bv && U.findBV ? U.findBV(bv) : null;
  const p = hit ? hit.p : null;
  const client = (p && (p.client || p.title)) || (plan && plan.baustelle) || "";
  return { bv, plan, p, client, place: p ? p.place || "" : "", label: (p && p.title) || (plan && plan.baustelle) || "" };
}
const bvText = (bv) => [bv, bvInfo(bv).client].filter(Boolean).join(" ");

// BV in der Ansicht: zuerst die noch ohne Termine, dann alle mit Terminen im Zeitraum (nach Nummer)
export function rowsFor(days) {
  const a = days[0], b = days[days.length - 1];
  const bvs = new Set();
  for (const p of K.list("plaene")) if (p.bvNumber) bvs.add(p.bvNumber);
  for (const k of ["fertigung", "montage"]) for (const r of K.list(k)) if (r.bvNumber) bvs.add(r.bvNumber);
  const empty = [], timed = [];
  for (const bv of bvs) {
    const xs = [...K.sectionsOf(bv), ...K.montagenOf(bv)];
    if (xs.some((x) => x.bis >= a)) timed.push(bv); // auch spätere Termine (Zeile bleibt im Zeitraum leer); ganz vorbei: ausgeblendet
    else if (K.waitsForDates(bv) || !xs.length) empty.push(bv); // auch: wieder in die Planung geholt
  }
  return [...empty.sort(), ...timed.sort()];
}
// zusammenhängende Tage (Index von–bis) im Zeitraum, an denen ok(d) gilt
export function segs(von, bis, ok, days) {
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
const fertTitle = (f) => `${f.fremd ? "Fremdfertigung" : "Fertigung"} ${longDate(f.von)} – ${longDate(f.bis)} · ${nf(f.t)} t · ${nf(f.h)} h${K.fkOf(f) ? " (Faktor " + K.fkOf(f).toFixed(1).replace(".", ",") + ")" : ""}${f.txt ? " · " + f.txt : ""}`;
const montTitle = (m) => `${m.lief ? "Lieferung" : "Montage"} ${longDate(m.von)} – ${longDate(m.bis)}${m.txt ? " · " + m.txt : ""}`;

/* =========================================================
   Planung
========================================================= */
export function renderTerPlan(app) {
  const ed = editable();
  const t = K.today();
  const start = addDays(mondayOf(t), weekOffset * 7);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDays(start, i));
  K.archive.need(days[0]); // weiter als 12 Monate zurück: ältere Jahre im Hintergrund laden
  const last = days.length - 1;
  app.appendChild(U.el(`<div class="page-head"><h1>Terminplanung</h1>${ed ? `<div class="row ter-head-btns">
    <button class="secondary" id="terBU" type="button" title="Betriebsurlaub"><span class="pc-l">Betriebsurlaub</span><span class="ph-l">BU</span></button>
    <button class="primary" id="terNew" type="button"><span class="pc-l">+ BV einplanen</span><span class="ph-l">+ BV</span></button></div>` : `<span class="ro-hint">nur Leserecht</span>`}</div>`));
  const bb = U.$("#terBU"); if (bb) bb.onclick = () => openBU(null);
  const nb = U.$("#terNew"); if (nb) nb.onclick = () => openPlan(null);

  const card = U.el(`<div class="card mon-plan-card ter-card">
    <div class="g-tools"><div class="g-nav"><button type="button" class="icon-btn" id="kwPrev" aria-label="Eine Woche früher" title="Eine Woche früher">${ICO_PREV}</button>
      <span class="g-range">KW ${isoWeek(days[0])}–${isoWeek(days[last])}</span>
      <button type="button" class="icon-btn" id="kwNext" aria-label="Eine Woche später" title="Eine Woche später">${ICO_NEXT}</button>
      ${weekOffset ? `<button type="button" class="secondary small" id="kwNow">Heute</button>` : ""}</div>
      <span class="grow"></span><div class="tp-legend">${LEGEND}</div><button type="button" class="secondary small g-pdf" id="terPdf">PDF</button></div>
    <div class="tp-scroll"></div></div>`);
  card.querySelector("#kwPrev").onclick = () => { weekOffset--; U.render(); };
  card.querySelector("#kwNext").onclick = () => { weekOffset++; U.render(); };
  const now = card.querySelector("#kwNow"); if (now) now.onclick = () => { weekOffset = 0; U.render(); };
  card.querySelector("#terPdf").onclick = () => openTerPdf();
  const bvs = rowsFor(days);
  const sc = card.querySelector(".tp-scroll");
  sc.innerHTML = gridHtml(days, bvs, ed);
  const g = sc.querySelector(".tp");
  app.appendChild(card);
  stickyHead(g, ".corner, .mon, .kw, .day");
  if (ed) app.appendChild(U.el(`<p class="muted center">${"ontouchstart" in window
    ? "Antippen: öffnen · freier Tag im blauen / roten Streifen: neu · kurz halten + ziehen: verschieben · Rand ziehen: Länge"
    : "Freier Tag im blauen / roten Streifen: neu (mit gedrückter Maus über mehrere Tage ziehen: Zeitraum) · Balken ziehen: verschieben · Rand ziehen: Länge ändern"}</p>`));
  const flashed = flashBv;
  flashBv = null;

  // Klicks
  U.$$(".bv", g).forEach((el) => { el.onclick = () => { const p = K.planOf(el.dataset.bv); openPlan(p, p ? {} : { bvNumber: el.dataset.bv, baustelle: bvInfo(el.dataset.bv).label }); }; });
  U.$$(".b.f", g).forEach((el) => { el.onclick = () => { if (performance.now() - barDragEnd > 300) openFert(K.get("fertigung", el.dataset.fid)); }; });
  U.$$(".b.m, .b.l", g).forEach((el) => { el.onclick = () => { if (performance.now() - barDragEnd > 300) openMont(K.get("montage", el.dataset.mid)); }; });
  U.$$(".day", g).forEach((el) => {
    el.onclick = () => {
      const d = days[Number(el.dataset.i)];
      const bu = K.buOf(d);
      if (bu) { openBU(bu); return; }
      const hol = holiday(d), fer = schoolHoliday(d);
      if (hol || fer) toast(`${wdName(d)} ${shortDate(d)}: ${[hol, fer ? fer + " (Schulferien BW)" : ""].filter(Boolean).join(" · ")}`, "info", 2500);
    };
  });
  if (ed) { enableLanes(g, days); enableBarDrag(g, days); }

  // Scrollposition wiederherstellen (nach einer Änderung) bzw. zum hervorgehobenen BV
  if (keep) { const k0 = keep; keep = null; requestAnimationFrame(() => { sc.scrollLeft = k0.x; window.scrollTo(0, k0.y); }); }
  else if (flashed) requestAnimationFrame(() => { const el = g.querySelector(".bv.flash"); if (el) el.scrollIntoView({ block: "center" }); });
}

const LEGEND = `<span><i class="lg-f"></i>Fertigung</span><span><i class="lg-ff"></i>Fremdfertigung</span><span><i class="lg-m"></i>Montage</span><span><i class="lg-l"></i>Lieferung</span><span><i class="lg-fer"></i>Ferien</span><span><i class="lg-hol"></i>Feiertag</span><span><i class="lg-bu"></i>Betriebsurlaub</span>`;
function nextWorkday(d) { let x = addDays(d, 1); for (let n = 0; n < 60 && !K.isWorkday(x); n++) x = addDays(x, 1); return x; }

function gridHtml(days, bvs, ed) {
  const t = K.today(), last = days.length - 1, W = days.length / 7;
  const C = (i) => 2 + i; // Spalte eines Tages
  let html = `<div class="corner lh">Bauvorhaben</div>`;
  // Monate, Kalenderwochen, Tage
  const mStarts = days.map((d, i) => (i === 0 || d.slice(8) === "01" ? i : -1)).filter((i) => i >= 0);
  const mEnd = (k) => (k + 1 < mStarts.length ? mStarts[k + 1] : days.length);
  mStarts.forEach((i, k) => { const m = parseDay(days[i]); html += `<div class="mon" style="grid-column:${C(i)} / ${C(mEnd(k))}"><span>${MONTHS[m.getMonth()]} ${m.getFullYear()}</span></div>`; });
  for (let w = 0; w < W; w++) {
    const mo = days[w * 7];
    html += `<div class="kw ${mo === mondayOf(t) ? "now" : ""}" style="grid-column:${C(w * 7)} / span 7"><b>KW ${isoWeek(mo)}</b><span class="kw-r">${shortDate(mo)}–${shortDate(days[w * 7 + 6])}</span></div>`;
  }
  const bu = days.map((d) => K.buOf(d));
  const hols = days.map((d) => holiday(d));
  days.forEach((d, i) => {
    const fer = schoolHoliday(d);
    const cls = [i % 7 >= 5 ? "we" : "", fer ? "fer" : "", bu[i] ? "bu" : "", hols[i] ? "hol" : "", i % 7 === 0 ? "wk" : "", d === t ? "today" : ""].join(" ");
    const tip = [hols[i], fer ? fer + " (Schulferien BW)" : "", bu[i] ? "Betriebsurlaub" + (bu[i].notiz ? " · " + bu[i].notiz : "") : ""].filter(Boolean).join(" · ");
    html += `<div class="day ${cls}" data-i="${i}" style="grid-column:${C(i)}"${tip ? ` title="${h(tip)}"` : ""}>${wdName(d)}<b>${Number(d.slice(8))}</b></div>`;
  });
  const r0 = 4, nRows = Math.max(1, bvs.length) * 2;
  days.forEach((d, i) => {
    const cls = [i % 7 >= 5 ? "we" : "", bu[i] ? "bu" : "", hols[i] ? "hol" : "", i % 7 === 0 ? "wk" : "", d === t ? "today" : ""].join(" ");
    html += `<div class="col ${cls}" style="grid-column:${C(i)};grid-row:${r0} / ${r0 + nRows}"></div>`;
  });
  if (!bvs.length) html += `<div class="tp-empty" style="grid-row:${r0} / span 2"><span>${K.list("plaene").length ? "In diesem Zeitraum keine Termine." : ed ? "Noch kein BV eingeplant –<br>oben „+ BV einplanen“." : "Noch kein BV eingeplant."}</span></div>`;
  // BV ohne Termine im/nach dem Zeitraum stehen oben (gleiche Regel wie rowsFor)
  const nLeer = bvs.filter((bv) => ![...K.sectionsOf(bv), ...K.montagenOf(bv)].some((x) => x.bis >= days[0])).length;
  bvs.forEach((bv, k) => {
    const r = r0 + k * 2;
    const info = bvInfo(bv);
    const fs = K.sectionsOf(bv), ms = K.montagenOf(bv);
    const leer = K.waitsForDates(bv) || (!fs.length && !ms.length);
    // BV ohne Termine: eigener Block mit leichtem Hintergrund, kräftige Linie darunter
    if (k < nLeer) html += `<div class="leer-bg" style="grid-row:${r} / span 2"></div>`;
    const neu = !fs.length && !ms.length ? "noch ohne Termine" : "noch ohne neue Termine";
    const tt = K.totalsOf(bv).t;
    html += `<div class="bv lh ${flashBv === bv ? "flash" : ""}" data-bv="${h(bv)}" style="grid-row:${r} / span 2" title="${h([bv, info.label].filter(Boolean).join(" "))}" role="button" tabindex="0"><div class="n"><span class="bv-num">${h(bv)}${tt ? `<i class="tn"> · ${nf(tt)} t</i>` : ""}</span> <span>${h(info.client)}</span></div>${leer ? `<div class="neu"><span class="nl">${neu}</span><span class="ns">ohne Termine</span></div>` : tt ? `<div class="tt">${nf(tt)} t gesamt</div>` : ""}</div>`;
    if (k) html += `<div class="rowline${nLeer && k === nLeer && nLeer < bvs.length ? " leer-end" : ""}" style="grid-row:${r}"></div>`;
    if (ed) html += `<div class="lane f" data-bv="${h(bv)}" data-k="f" style="grid-row:${r}"></div><div class="lane m" data-bv="${h(bv)}" data-k="m" style="grid-row:${r + 1}"></div>`;
    // Fertigung: nur an Arbeitstagen; gleichzeitige Abschnitte an den gemeinsamen Tagen als zwei schmale Spuren
    fs.forEach((f, fi) => {
      if (f.bis < days[0] || f.von > days[last]) return;
      const others = fs.filter((x, xi) => xi !== fi);
      const parOn = (d) => others.some((x) => x.von <= d && d <= x.bis);
      const lane = fs.slice(0, fi).some((x) => x.von <= f.bis && f.von <= x.bis) ? 1 : 0;
      let labeled = false;
      for (const pm of [false, true]) {
        for (const [a, b] of segs(f.von, f.bis, (d) => K.isWorkday(d) && parOn(d) === pm, days)) {
          const lab = !!f.txt && !pm && !labeled && b - a >= 2; // Beschriftung erst ab 3 Tagen
          if (lab) labeled = true;
          html += `<button type="button" class="b f${f.fremd ? " fremd" : ""}${pm ? " par l" + lane : ""}" data-fid="${h(f.id)}" style="grid-column:${C(a)} / ${C(b) + 1};grid-row:${r}" title="${h(fertTitle(f))}">${lab ? `<span>${h(f.txt)}</span>` : ""}</button>`;
        }
      }
    });
    // Montage: Wochenende, Feiertag, Betriebsurlaub ausgespart (einzelne Tage ergänzbar); kurze Balken: Beschriftung daneben
    // belegte Tage der Montage-Zeile: Beschriftung daneben nur bis zum nächsten Balken (nie verdeckt)
    const occ = new Set();
    for (const m of ms) if (!(m.bis < days[0] || m.von > days[last])) for (const [a, b] of segs(m.von, m.bis, (d) => K.isMontageDay(m, d), days)) for (let i = a; i <= b; i++) occ.add(i);
    for (const m of ms) {
      if (m.bis < days[0] || m.von > days[last]) continue;
      segs(m.von, m.bis, (d) => K.isMontageDay(m, d), days).forEach(([a, b], i) => {
        const txt = m.txt && i === 0 ? m.txt : "";
        let e = b; while (e < Math.min(last, b + 4) && !occ.has(e + 1)) e++;
        const inside = txt && (b - a >= 2 || e === b); // kein Platz daneben (nächster Balken direkt anschließend): im Balken, notfalls gekürzt
        html += `<button type="button" class="b ${m.lief ? "l" : "m"}${inside && b - a < 2 ? " sh" : ""}" data-mid="${h(m.id)}" style="grid-column:${C(a)} / ${C(b) + 1};grid-row:${r + 1}" title="${h(montTitle(m))}">${inside ? `<span>${h(txt)}</span>` : ""}</button>`;
        if (txt && !inside && e > b) html += `<div class="bl" style="grid-column:${C(b + 1)} / ${C(e) + 1};grid-row:${r + 1}">${h(txt)}</div>`;
      });
    }
    // Wochenzahlen je BV (Summe der Abschnitte) in den Sa/So-Zellen
    const wt = K.weekTotalsOf(bv);
    for (let w = 0; w < W; w++) {
      const v = wt[days[w * 7]];
      if (!v || (!v.t && !v.h)) continue;
      const col = `grid-column:${C(w * 7 + 5)} / span 2`;
      // Montage am Wochenende (Zusatztag): Stunden weiß auf dem roten Balken (nur Sa: rechtsbündig, nur So: linksbündig)
      const red = (d) => !!d && ms.some((m) => !m.lief && K.isMontageDay(m, d));
      const sa = red(days[w * 7 + 5]), so = red(days[w * 7 + 6]);
      const hcol = sa === so ? col : `grid-column:${C(w * 7 + (sa ? 5 : 6))} / span 1;justify-self:${sa ? "end;padding-right" : "start;padding-left"}:4px`; // Text bleibt auf dem Balken
      html += `<div class="num t" style="${col};grid-row:${r}">${nf(v.t)}</div><div class="num h${sa || so ? " on" : ""}" style="${hcol};grid-row:${r + 1}">${nf(v.h)}</div>`;
    }
  });
  // Summen: je Woche (alle BV) und je Monat (ganzer Monat, anteilig nach Arbeitstagen)
  const rs = r0 + nRows;
  const WT = K.weekTotals([...new Set(K.list("fertigung").map((f) => f.bvNumber).filter(Boolean))]);
  html += `<div class="sumh lh" style="grid-row:${rs}">Woche</div><div class="sumh mo lh" style="grid-row:${rs + 1}">Monat</div>`;
  for (let w = 0; w < W; w++) {
    const mo = days[w * 7], s = WT[mo] || { t: 0, h: 0 };
    html += `<div class="sum" style="grid-column:${C(w * 7)} / span 7;grid-row:${rs}"><span class="kwl">KW ${isoWeek(mo)}</span><b>${nf(s.t)} t</b><span>${nf(s.h)} h</span></div>`;
  }
  const MT = K.monthTotals();
  mStarts.forEach((i, k) => {
    const end = mEnd(k), key = days[i].slice(0, 7), v = MT[key] || { t: 0, h: 0 }, cols = end - i;
    html += `<div class="sum mo" style="grid-column:${C(i)} / ${C(end)};grid-row:${rs + 1}" title="${h(MONTHS[Number(key.slice(5)) - 1])} gesamt: ${nf(v.t)} t · ${nf(v.h)} h">${cols >= 9 ? `<span class="kwl">${MONTHS[Number(key.slice(5)) - 1]} gesamt</span>` : ""}<b>${nf(v.t)} t</b>${cols >= 6 ? `<span>${nf(v.h)} h</span>` : ""}</div>`;
  });
  return `<div class="tp" style="--days:${days.length};grid-template-rows:auto auto auto repeat(${nRows}, var(--sub)) 28px 28px">${html}</div>`;
}

/* ---------- Im blauen / roten Streifen tippen (PC: von–bis ziehen) → Fenster mit vorbelegtem Zeitraum ---------- */
function enableLanes(g, days) {
  let st = null, mouseUpAt = 0;
  const rects = () => [...g.querySelectorAll(".day")].map((c) => c.getBoundingClientRect());
  const colAt = (x, cs) => { for (let i = 0; i < cs.length; i++) if (x < cs[i].right) return i; return cs.length - 1; };
  const open = (k, bv, a, b) => {
    let von = days[Math.min(a, b)], bis = days[Math.max(a, b)];
    if (k === "f") { // Fertigung nur an Arbeitstagen: auf den ersten/letzten Arbeitstag im Zeitraum
      const ws = []; for (let d = von; d <= bis; d = addDays(d, 1)) if (K.isWorkday(d)) ws.push(d);
      if (ws.length) { von = ws[0]; bis = ws[ws.length - 1]; }
      else if (K.isBU(von) || K.isBU(bis)) { toast("Im Betriebsurlaub kann keine Fertigung angelegt werden.", "warn", 3500); return; }
      else { von = bis = nextWorkday(von); } // Wochenende/Feiertag: auf den nächsten Arbeitstag
      openFert(null, { bvNumber: bv, von, bis });
    } else openMont(null, { bvNumber: bv, von, bis });
  };
  // Maus: drücken, ziehen, loslassen
  g.addEventListener("pointerdown", (ev) => {
    const lane = ev.target.closest(".lane");
    if (!lane || ev.pointerType !== "mouse" || ev.button !== 0) return;
    ev.preventDefault();
    const cs = rects();
    const a = colAt(ev.clientX, cs);
    st = { lane, cs, a, b: a, ov: null };
    try { g.setPointerCapture(ev.pointerId); } catch {}
  });
  g.addEventListener("pointermove", (ev) => {
    if (!st) return;
    const b = colAt(ev.clientX, st.cs);
    if (b === st.b && st.ov) return;
    st.b = b;
    if (!st.ov) { st.ov = document.createElement("div"); st.ov.className = "sel " + st.lane.dataset.k; st.ov.style.gridRow = st.lane.style.gridRow; g.appendChild(st.ov); }
    st.ov.style.gridColumn = `${2 + Math.min(st.a, b)} / ${3 + Math.max(st.a, b)}`;
  });
  const end = (cancel) => {
    const s = st; st = null;
    if (!s) return;
    if (s.ov) s.ov.remove();
    mouseUpAt = Date.now();
    if (!cancel) setTimeout(() => open(s.lane.dataset.k, s.lane.dataset.bv, s.a, s.b), 0); // nach dem Klick-Ereignis öffnen
  };
  g.addEventListener("pointerup", () => end(false));
  g.addEventListener("pointercancel", () => end(true));
  // Finger / Stift: Tippen (Wischen scrollt)
  g.addEventListener("click", (ev) => {
    const lane = ev.target.closest(".lane");
    if (!lane || Date.now() - mouseUpAt < 500) return;
    const i = colAt(ev.clientX, rects());
    open(lane.dataset.k, lane.dataset.bv, i, i);
  });
}

/* ---------- Balken ziehen (wie BauMon): Mitte = verschieben, Rand = Länge ändern ----------
   Maus: sofort ziehen (ab 4 px). Finger: kurz halten (0,35 s), dann ziehen – normales Wischen scrollt. */
let barDragEnd = 0;
function enableBarDrag(g, days) {
  const rects = () => [...g.querySelectorAll(".day")].map((c) => c.getBoundingClientRect());
  const colAt = (x, cs) => { for (let i = 0; i < cs.length; i++) if (x < cs[i].right) return i; return cs.length - 1; };
  const ghost = U.el(`<div class="tp-drag" hidden><span></span></div>`);
  g.appendChild(ghost);
  let st = null;
  const recOf = (bar) => (bar.dataset.fid ? ["fertigung", K.get("fertigung", bar.dataset.fid)] : ["montage", K.get("montage", bar.dataset.mid)]);
  // Rand: nur am ersten / letzten sichtbaren Stück des Eintrags und nur, wenn Beginn / Ende im Zeitraum liegt
  const modeAt = (bar, kind, rec, x, grip) => {
    const sel = kind === "fertigung" ? `.b.f[data-fid="${CSS.escape(rec.id)}"]` : `.b[data-mid="${CSS.escape(rec.id)}"]`;
    const ps = [...g.querySelectorAll(sel)].map((el) => el.getBoundingClientRect()).sort((a, b) => a.left - b.left);
    const r = bar.getBoundingClientRect();
    if (ps.length && Math.abs(r.left - ps[0].left) < 1 && x - r.left <= grip && rec.von >= days[0]) return "start";
    if (ps.length && Math.abs(r.right - ps[ps.length - 1].right) < 1 && r.right - x <= grip && rec.bis <= days[days.length - 1]) return "end";
    return "move";
  };
  const start = (bar, x, y, touch, pid) => {
    const [kind, rec] = recOf(bar);
    if (!rec) return;
    const cs = rects();
    st = { bar, kind, rec, cs, mode: modeAt(bar, kind, rec, x, touch ? 14 : 7), x0: x, y0: y, i0: colAt(x, cs), von: rec.von, bis: rec.bis, di: 0, active: false, touch, pid, timer: null };
    if (touch) st.timer = setTimeout(() => { if (st) activate(); }, 350);
  };
  const activate = () => {
    st.active = true;
    st.bar.classList.add("dragging");
    if (st.touch && navigator.vibrate) try { navigator.vibrate(15); } catch {}
    if (!st.touch) try { g.setPointerCapture(st.pid); } catch {}
    update(st.x0);
  };
  // Wochenende, Feiertage, Betriebsurlaub werden beim Verschieben / Länge ändern immer ausgespart (Fertigung und Montage):
  // Verschieben behält die Zahl der Arbeitstage, ein Rand auf einem freien Tag rückt auf den nächsten Arbeitstag in Zugrichtung
  const snap = (d, dir) => { for (let n = 0; n < 60 && !K.isWorkday(d); n++) d = addDays(d, dir < 0 ? -1 : 1); return d; };
  const workdays = (a, b) => { let n = 0; for (let d = a, k = 0; d <= b && k < 800; d = addDays(d, 1), k++) if (K.isWorkday(d)) n++; return n; };
  const update = (x) => {
    const di = colAt(x, st.cs) - st.i0, r = st.rec;
    let von = r.von, bis = r.bis;
    if (di && st.mode === "move") {
      const n = workdays(r.von, r.bis);
      if (!n) { von = addDays(r.von, di); bis = addDays(r.bis, di); } // nur einzeln ergänzte freie Tage: wie gezogen
      else {
        von = snap(addDays(r.von, di), di);
        bis = von;
        for (let k = 1, c = 0; k < n && c < 800; c++) { bis = addDays(bis, 1); if (K.isWorkday(bis)) k++; }
      }
    } else if (di && st.mode === "start") { von = snap(addDays(r.von, di), di); if (von > bis) von = bis; }
    else if (di && st.mode === "end") { bis = snap(addDays(r.bis, di), di); if (bis < von) bis = von; }
    Object.assign(st, { von, bis, di });
    const gr = g.getBoundingClientRect(), br = st.bar.getBoundingClientRect(), cs = st.cs, n = days.length;
    const ia = von < days[0] ? 0 : von > days[n - 1] ? n - 1 : days.indexOf(von);
    const ib = bis < days[0] ? 0 : bis > days[n - 1] ? n - 1 : days.indexOf(bis);
    Object.assign(ghost.style, { left: `${cs[ia].left - gr.left + 1}px`, width: `${Math.max(6, cs[ib].right - cs[ia].left - 2)}px`, top: `${br.top - gr.top}px`, height: `${br.height}px` });
    ghost.className = "tp-drag " + (st.kind === "fertigung" ? "f" : "m");
    ghost.querySelector("span").textContent = `${wdName(von)} ${shortDate(von)} – ${wdName(bis)} ${shortDate(bis)}`;
    ghost.hidden = false;
  };
  const finish = (commit) => {
    if (!st) return;
    clearTimeout(st.timer);
    const s0 = st;
    st = null;
    ghost.hidden = true;
    s0.bar.classList.remove("dragging");
    if (!s0.active) return;
    barDragEnd = performance.now();
    const r = s0.rec;
    if (!commit || (s0.von === r.von && s0.bis === r.bis)) return;
    if (s0.kind === "fertigung") {
      const next = { ...r, von: s0.von, bis: s0.bis, lock: { ...(r.lock || {}) } };
      if (s0.mode === "move" && s0.von !== r.von) { // festgehaltene Wochen wandern mit
        const lk = {}, sh = Math.round((parseDay(s0.von) - parseDay(r.von)) / 86400000);
        for (const [mo, v] of Object.entries(next.lock)) lk[mondayOf(addDays(mo, sh))] = v;
        next.lock = lk;
      }
      if (!K.weeksOf({ ...next, lock: {} }).some((w) => w.at)) { toast("Im Zeitraum liegt kein Arbeitstag.", "warn"); return; }
      next.lock = K.cleanLocks(next);
      const sum = K.weeksSum(K.weeksOf(next));
      if (Object.keys(next.lock).length && (sum.t !== (next.t || 0) || sum.h !== (next.h || 0))) { next.lock = {}; toast("Festgehaltene Wochen passten nicht mehr – neu verteilt.", "info", 4000); }
      K.put("fertigung", next);
      toast(`Fertigung ${bvText(r.bvNumber)}: ${longDate(next.von)} – ${longDate(next.bis)}`, "info", 2500);
    } else {
      // einzeln ergänzte freie Tage: beim Verschieben entfallen (am neuen Ort aktiv wieder ergänzen), beim Länge ändern bleiben sie im Zeitraum
      const ex = s0.mode === "move" ? (workdays(r.von, r.bis) ? [] : (r.extra || []).map((d) => addDays(d, s0.di))) : (r.extra || []);
      const next = { ...r, von: s0.von, bis: s0.bis, extra: ex.filter((d) => d >= s0.von && d <= s0.bis) };
      let any = false;
      for (let x = next.von, n = 0; x <= next.bis && n < 400; x = addDays(x, 1), n++) if (K.isMontageDay(next, x)) { any = true; break; }
      if (!any) { toast("Im Zeitraum liegt kein Montagetag.", "warn"); return; }
      K.put("montage", next);
      toast(`${next.lief ? "Lieferung" : "Montage"} ${bvText(r.bvNumber)}: ${longDate(next.von)} – ${longDate(next.bis)}`, "info", 2500);
    }
    changed();
  };
  // Maus: Zeiger am Rand = Länge ändern
  g.addEventListener("pointermove", (ev) => {
    if (st || ev.pointerType !== "mouse") return;
    const bar = ev.target.closest(".b");
    if (!bar) return;
    const [kind, rec] = recOf(bar);
    bar.style.cursor = rec && modeAt(bar, kind, rec, ev.clientX, 7) !== "move" ? "ew-resize" : "";
  });
  g.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch" || ev.button !== 0) return;
    const bar = ev.target.closest(".b");
    if (!bar) return;
    start(bar, ev.clientX, ev.clientY, false, ev.pointerId);
    if (st) ev.preventDefault(); // Zeiger erst beim Ziehen festhalten – sonst kommt der Klick (Fenster öffnen) nicht am Balken an
  });
  g.addEventListener("pointermove", (ev) => {
    if (!st || st.touch || ev.pointerId !== st.pid) return;
    if (!st.active) { if (Math.hypot(ev.clientX - st.x0, ev.clientY - st.y0) < 4) return; activate(); }
    update(ev.clientX);
  });
  g.addEventListener("pointerup", (ev) => { if (st && !st.touch && ev.pointerId === st.pid) finish(true); });
  g.addEventListener("pointercancel", () => { if (st && !st.touch) finish(false); });
  // Finger: kurz halten, dann ziehen
  g.addEventListener("touchstart", (ev) => {
    if (ev.touches.length !== 1) { finish(false); return; }
    const bar = ev.target.closest(".b");
    if (!bar) return;
    const t = ev.touches[0];
    start(bar, t.clientX, t.clientY, true, "touch");
  }, { passive: true });
  g.addEventListener("touchmove", (ev) => {
    if (!st || !st.touch) return;
    const t = ev.touches[0];
    if (!st.active) { if (Math.hypot(t.clientX - st.x0, t.clientY - st.y0) > 8) { clearTimeout(st.timer); st = null; } return; } // Wischen = Scrollen
    ev.preventDefault();
    update(t.clientX);
  }, { passive: false });
  g.addEventListener("touchend", () => { if (st && st.touch) finish(true); });
  g.addEventListener("touchcancel", () => { if (st && st.touch) finish(false); });
  g.addEventListener("contextmenu", (ev) => { if (st) ev.preventDefault(); });
}

/* =========================================================
   Fenster „BV einplanen“
========================================================= */
export function openPlan(plan, preset = {}) {
  const ro = !editable();
  const cur = plan ? { ...plan, exc: [...(plan.exc || [])] } : { id: null, bvNumber: preset.bvNumber || "", baustelle: preset.baustelle || "", exc: [], dv: "", kz: "" };
  const projOf = (bv) => { const x = bv && U.findBV ? U.findBV(bv) : null; return x ? x.p : null; };
  const body = U.el(`<div class="mon-form ter-form"></div>`);
  // Bauvorhaben: vorhandenes BV oder neu anlegen (wie im Modul Bauvorhaben)
  const site = siteField({ bvNumber: cur.bvNumber, baustelle: cur.baustelle }, !ro);
  const lbl = site.box.querySelector(".field-label"); if (lbl) lbl.textContent = "Bauvorhaben";
  const siteIn = site.box.querySelector("input");
  if (ro) siteIn.disabled = true;
  else site.box.appendChild(U.el(`<div class="ter-hint">vorhandenes BV wählen oder neu anlegen (Nr., Bauherr, Ort)</div>`));
  body.appendChild(site.box);
  // Projektleiter (Grunddatum des BV)
  const plRow = U.el(`<div><label class="field-label">Projektleiter</label><div class="ter-pl"></div>${ro ? "" : `<div class="ter-hint">nur Nutzer der App (optional)</div>`}</div>`);
  body.appendChild(plRow);
  let plBox = null;
  const setPlBox = (p) => {
    const slot = plRow.querySelector(".ter-pl");
    slot.innerHTML = "";
    plBox = plField({ value: plName(p), mail: p ? p.plMail || "" : "", placeholder: "Name" }, null);
    if (ro) plBox.querySelector("input").disabled = true;
    slot.appendChild(plBox);
  };
  setPlBox(projOf(cur.bvNumber));
  if (U.listDevices) loadPlNames(U.listDevices);
  // Ausführungsklasse (mehrere), Deklarationsverfahren, Kürzel
  const excBox = U.el(`<div><label class="field-label">Ausführungsklasse <span class="ter-opt">(mehrere möglich)</span></label>
    <div class="chips ter-exc">${[1, 2, 3, 4].map((n) => `<button type="button" class="chip ${cur.exc.includes(n) ? "on" : ""}" data-n="${n}" ${ro ? "disabled" : ""}>EXC ${n}</button>`).join("")}</div><div class="ter-hint ter-exc-t"></div></div>`);
  body.appendChild(excBox);
  const updExc = () => { const x = K.excText(cur.exc); excBox.querySelector(".ter-exc-t").innerHTML = x ? `im Terminplan: <b>${h(x)}</b>` : ""; };
  U.$$(".ter-exc .chip", excBox).forEach((c) => {
    c.onclick = () => { const n = Number(c.dataset.n); cur.exc = cur.exc.includes(n) ? cur.exc.filter((x) => x !== n) : [...cur.exc, n].sort(); c.classList.toggle("on", cur.exc.includes(n)); updExc(); };
  });
  updExc();
  const two = U.el(`<div class="grid2 ter-two"><div><label class="field-label">Deklarationsverfahren</label>
    <div class="chips ter-dv">${K.DV.map((v) => `<button type="button" class="chip ${cur.dv === v ? "on" : ""}" data-v="${v}" ${ro ? "disabled" : ""}>${v}</button>`).join("")}</div></div>
    <div><label class="field-label">Kürzel</label><input type="text" class="f-kz" maxlength="2" autocomplete="off" autocapitalize="characters" spellcheck="false" ${ro ? "disabled" : ""} /><div class="ter-kz-hint"></div></div></div>`);
  body.appendChild(two);
  U.$$(".ter-dv .chip", two).forEach((c) => {
    c.onclick = () => { cur.dv = cur.dv === c.dataset.v ? "" : c.dataset.v; U.$$(".ter-dv .chip", two).forEach((x) => x.classList.toggle("on", x.dataset.v === cur.dv)); };
  });
  const kzIn = two.querySelector(".f-kz"), kzHint = two.querySelector(".ter-kz-hint");
  let kzAuto = !cur.kz; // Vorschlag nachführen, bis das Kürzel von Hand geändert wird
  const suggest = () => {
    const v = site.value();
    if (!/^\d{5}$/.test(v.bvNumber || "")) return "";
    const p = projOf(v.bvNumber);
    return K.suggestKz(p ? [p.client || p.title, p.place].filter(Boolean).join(" ") : v.baustelle, v.bvNumber); // Bauherr, dann Ort
  };
  const updKz = () => {
    const v = site.value();
    const kz = kzIn.value.trim().toUpperCase();
    const dup = kz && K.kzTaken(kz, v.bvNumber || cur.bvNumber);
    kzHint.className = "ter-hint ter-kz-hint";
    kzHint.textContent = dup ? `auch bei: ${bvText(dup.bvNumber)}` : kzAuto && kz && !ro ? "automatischer Vorschlag" : "";
  };
  kzIn.value = kzAuto && !ro ? suggest() : cur.kz;
  kzIn.addEventListener("input", () => { kzIn.value = kzIn.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2); kzAuto = false; updKz(); });
  site.box.addEventListener("sitechange", () => {
    const v = site.value();
    setPlBox(projOf(v.bvNumber));
    const other = v.bvNumber && K.planOf(v.bvNumber);
    if (other && (!plan || other.id !== plan.id)) {
      // schon eingeplant: immer dieselbe Zeile nutzen – nur vergangene Termine: wieder in die Planung holen
      if (!ro && !plan && K.onlyPast(v.bvNumber)) {
        if (confirm(`${bvText(v.bvNumber)} ist schon eingeplant – alle Termine liegen in der Vergangenheit (bis ${longDate(K.lastDate(v.bvNumber))}).\n\nWieder in die Planung holen (z. B. für einen weiteren Bauabschnitt)? EXC, DV, Kürzel und die bisherigen Termine bleiben erhalten.`)) {
          K.put("plaene", { ...other, wieder: K.today() });
          win.close();
          openBVinTer(v.bvNumber);
          return;
        }
      } else if (!plan) {
        win.close();
        openBVinTer(v.bvNumber);
        toast(`${v.bvNumber} ist schon eingeplant – weitere Abschnitte und Montagen in dieser Zeile im blauen / roten Streifen ergänzen.`, "info", 6000);
        return;
      } else toast(`${v.bvNumber} ist schon eingeplant.`, "info", 3500);
    }
    if (kzAuto) kzIn.value = suggest();
    updKz();
  });
  updKz();

  const save = () => {
    const v = site.value();
    if (!/^\d{5}$/.test(v.bvNumber || "")) { toast("Bitte ein BV wählen oder neu anlegen.", "warn"); siteIn.focus(); return false; }
    const hit = U.findBV ? U.findBV(v.bvNumber) : null;
    if (!hit) { toast(`BV ${v.bvNumber} gibt es noch nicht – bitte über „+ Neues BV anlegen“ anlegen.`, "warn", 5000); return false; }
    const other = K.planOf(v.bvNumber);
    if (other && (!plan || other.id !== plan.id)) { toast(`${v.bvNumber} ist schon eingeplant.`, "warn"); return false; }
    const kz = kzIn.value.trim().toUpperCase();
    if (kz && !/^[A-Z]{2}$/.test(kz)) { toast("Kürzel: 2 Buchstaben.", "warn"); kzIn.focus(); return false; }
    // gleiches Kürzel bei mehreren BV ist erlaubt (wird in der Fertigung so verwendet) – nur bei neuer Eingabe einmal nachfragen
    const dup = kz && kz !== ((plan && plan.kz) || "") && K.kzTaken(kz, v.bvNumber);
    if (dup && !confirm(`Kürzel ${kz} gibt es schon bei ${bvText(dup.bvNumber)}.\n\nTrotzdem verwenden?`)) { kzIn.focus(); return false; }
    K.put("plaene", { ...(plan || {}), bvNumber: v.bvNumber, baustelle: hit.p.title || v.baustelle || "", exc: cur.exc, dv: cur.dv, kz });
    // anderes BV gewählt: Fertigung und Montage ziehen mit
    if (plan && plan.bvNumber && plan.bvNumber !== v.bvNumber) {
      for (const k of ["fertigung", "montage"]) for (const x of K.list(k).filter((r) => r.bvNumber === plan.bvNumber)) K.put(k, { ...x, bvNumber: v.bvNumber });
    }
    const pv = plBox.value();
    setPl(hit.p, pv.name, pv.mail); // Projektleiter: Grunddatum des BV (Abgleich über die BV-Liste)
    changed();
    return true;
  };
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(plan ? [{ label: "Löschen", cls: "danger-outline", fn: () => {
      if (!confirm(`${bvText(plan.bvNumber)} aus der Terminplanung nehmen?\n\nFertigung und Montage dieses BV werden mit gelöscht. Das BV selbst bleibt erhalten.`)) return false;
      K.removePlan(plan.bvNumber);
      changed();
    } }] : []),
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: () => save() },
  ];
  const win = modal(plan ? `BV in der Terminplanung · ${bvText(plan.bvNumber)}` : "BV einplanen", body, actions);
  if (!plan && !cur.bvNumber && !ro) setTimeout(() => siteIn.focus(), 50);
}

/* =========================================================
   Fenster „Fertigung“ (je Abschnitt)
========================================================= */
export function openFert(f, preset = {}) {
  const ro = !editable();
  const bv = f ? f.bvNumber : preset.bvNumber || "";
  const all = K.sectionsOf(bv);
  const idx = f ? all.findIndex((x) => x.id === f.id) : all.length;
  const d = f ? { ...f, lock: { ...(f.lock || {}) } } : { id: null, bvNumber: bv, von: preset.von || "", bis: preset.bis || preset.von || "", t: 0, h: 0, txt: "", lock: {} };
  d.fk = K.fkOf(d) || K.fkSuggest(bv);
  let hCalc = !f || !(f.h > 0); // Stunden neu aus Tonnage × Faktor (ältere Abschnitte: erst wenn Tonnage/Faktor geändert)
  const calcH = () => { if (hCalc) d.h = Math.round(d.t * d.fk); };
  const fkTxt = (x) => x.toFixed(1).replace(".", ",");
  let dirty = false;
  const chip = (x, i) => `<button type="button" class="chip ${i === idx ? "on" : ""}" data-i="${i}">Abschnitt ${i + 1}${x.txt ? " · " + h(x.txt) : ""}${x.von ? " · " + h(range(x.von, x.bis)) : ""} · ${nf(x.t)} t</button>`;
  const chips = [...all.map(chip), ...(!f ? [`<button type="button" class="chip on" data-i="${idx}">Abschnitt ${idx + 1} (neu)</button>`] : [])];
  const body = U.el(`<div class="mon-form ter-form">
    ${all.length ? `<div class="chips ter-secs">${chips.join("")}${!ro && f ? `<button type="button" class="chip ter-add">+ Abschnitt</button>` : ""}</div>` : ""}
    <p class="ter-hint ter-total"></p>
    <div class="grid2 tight"><div><label class="field-label">Von</label><input type="date" class="f-von" value="${h(d.von)}" ${ro ? "disabled" : ""} /></div>
      <div><label class="field-label">Bis</label><input type="date" class="f-bis" value="${h(d.bis)}" ${ro ? "disabled" : ""} /></div></div>
    <div class="grid3 tight"><div><label class="field-label">Tonnage</label><span class="ter-unit"><input type="number" class="f-t" min="0" step="1" inputmode="numeric" value="${d.t || ""}" placeholder="0" ${ro ? "disabled" : ""} /><span>t</span></span></div>
      <div><label class="field-label">Faktor</label><span class="ter-unit"><input type="text" class="f-fk" inputmode="decimal" maxlength="6" value="${fkTxt(d.fk)}" ${ro ? "disabled" : ""} /><span>h/t</span></span></div>
      <div><label class="field-label">Stunden</label><span class="ter-unit"><input type="text" class="f-hs" readonly tabindex="-1" aria-label="Stunden (Tonnage × Faktor)" /><span>h</span></span></div></div>
    <label class="field-label">Beschriftung <span class="ter-opt">(optional)</span></label><input type="text" class="f-txt" maxlength="60" value="${h(d.txt || "")}" placeholder="z. B. Halle, Vordach, Treppe" ${ro ? "disabled" : ""} />
    <label class="switch-row ter-lief ter-fremd"><input type="checkbox" class="f-fremd" ${d.fremd ? "checked" : ""} ${ro ? "disabled" : ""} /><span class="switch"></span><span class="t"><b>Fremdfertigung</b><small>Firma in die Beschriftung · zählt nicht zur Auslastung der Werkstatt</small></span></label>
    <div class="ter-wk-head"><b>Je Woche</b><span class="ter-hint">nach Arbeitstagen verteilt · ab 10 Arbeitstagen erste Woche ohne Tonnage (Anlauf)</span></div>
    <table class="ter-wk"><colgroup><col /><col class="c-t" /><col class="c-h" /><col class="c-l" /></colgroup><thead><tr><th>Woche</th><th>Tonnage</th><th>Stunden</th><th></th></tr></thead><tbody></tbody><tfoot></tfoot></table>
    <p class="ter-err-s ter-wk-err" hidden></p></div>`);
  const $ = (s) => body.querySelector(s);
  const tbody = $("tbody"), tfoot = $("tfoot"), err = $(".ter-wk-err");
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  const updTotal = () => {
    const parts = all.map((x, i) => (i === idx ? d.t : x.t || 0));
    if (!f) parts.push(d.t);
    const sum = parts.reduce((a, b) => a + b, 0);
    $(".ter-total").innerHTML = `BV gesamt <b>${nf(sum)} t</b>${parts.length > 1 ? ` (${parts.map(nf).join(" + ")})` : ""}`;
  };
  let ws = [];
  const refresh = () => { // nur Werte: Eingaben behalten den Fokus
    ws = K.weeksOf(d);
    for (const w of ws) {
      if (!w.at) continue;
      const tr = tbody.querySelector(`tr[data-mo="${w.mo}"]`);
      if (!tr) continue;
      tr.querySelector(".w-t").value = w.t;
      tr.querySelector(".w-h").textContent = `${nf(w.h)} h`;
      const an = tr.querySelector(".ter-anl"); if (an) an.hidden = !w.ramp || w.locked;
      tr.classList.toggle("locked", w.locked);
      const lb = tr.querySelector(".ter-lock");
      // Symbol nur bei Wechsel tauschen: sonst geht ein Tipp verloren, der gerade ein Eingabefeld verlässt
      if (lb && (lb.dataset.on !== String(w.locked) || !lb.firstChild)) { lb.dataset.on = String(w.locked); lb.innerHTML = w.locked ? ICO_LOCK : ICO_OPEN; lb.classList.toggle("on", w.locked); lb.title = w.locked ? "festgehalten – antippen zum Lösen" : "festhalten"; lb.setAttribute("aria-label", lb.title); }
    }
    $(".f-hs").value = nf(d.h);
    const s = K.weeksSum(ws);
    tfoot.innerHTML = ws.some((w) => w.at) ? `<tr><td>Summe</td><td>${nf(s.t)} t</td><td>${nf(s.h)} h</td><td></td></tr>` : "";
    const off = ws.some((w) => w.at) && (s.t !== num(d.t) || s.h !== num(d.h));
    err.hidden = !off;
    if (off) err.textContent = `Die Wochen ergeben ${nf(s.t)} t / ${nf(s.h)} h, der Abschnitt ${nf(d.t)} t / ${nf(d.h)} h – ein Schloss lösen oder „Alle neu verteilen“.`;
    updTotal();
  };
  const rebuild = () => { // Aufbau der Tabelle (nach Änderung des Zeitraums)
    ws = K.weeksOf(d);
    tbody.innerHTML = ws.map((w) => w.at
      ? `<tr data-mo="${w.mo}"><td><b>KW ${w.kw}</b> <span class="ter-hint-i">${shortDate(w.mo)} · ${w.at} AT<span class="ter-anl" hidden> · Anlauf</span></span></td>
         <td><span class="ter-unit"><input type="number" class="w-t" min="0" step="1" inputmode="numeric" ${ro ? "disabled" : ""} /><span>t</span></span></td>
         <td class="w-h"></td>
         <td>${ro ? "" : `<button type="button" class="icon-btn ter-lock"></button>`}</td></tr>`
      : `<tr class="off"><td><b>KW ${w.kw}</b> <span class="ter-hint-i">${shortDate(w.mo)}</span></td><td colspan="3">keine Arbeitstage (Feiertag, Betriebsurlaub)</td></tr>`).join("")
      || `<tr class="off"><td colspan="4">Zuerst Von und Bis wählen.</td></tr>`;
    U.$$("tr[data-mo]", tbody).forEach((tr) => {
      const mo = tr.dataset.mo;
      tr.querySelector(".w-t").addEventListener("change", (e) => { // geänderte Woche: automatisch festgehalten, Stunden = Tonnage × Faktor
        const t = num(e.target.value);
        d.lock[mo] = { t, h: Math.round(t * d.fk) };
        dirty = true;
        refresh();
      });
      const lb = tr.querySelector(".ter-lock");
      if (lb) lb.onclick = () => {
        const w = ws.find((x) => x.mo === mo);
        if (d.lock[mo]) delete d.lock[mo]; else if (w) d.lock[mo] = { t: w.t, h: w.h };
        dirty = true;
        refresh();
      };
    });
    refresh();
  };
  const onRange = () => {
    d.von = $(".f-von").value; d.bis = $(".f-bis").value;
    if (d.von && d.bis && d.bis < d.von) d.bis = d.von;
    d.lock = K.cleanLocks(d);
    dirty = true;
    rebuild();
  };
  $(".f-von").addEventListener("change", onRange);
  $(".f-bis").addEventListener("change", onRange);
  const relock = () => { for (const [mo, v] of Object.entries(d.lock)) d.lock[mo] = { t: v.t, h: Math.round(v.t * d.fk) }; };
  $(".f-t").addEventListener("change", (e) => { d.t = num(e.target.value); hCalc = true; calcH(); dirty = true; refresh(); });
  $(".f-fk").addEventListener("change", (e) => {
    const x = K.fkRound(e.target.value);
    if (x) { d.fk = x; hCalc = true; calcH(); relock(); dirty = true; }
    e.target.value = fkTxt(d.fk);
    refresh();
  });
  $(".f-txt").addEventListener("input", () => { dirty = true; });
  $(".f-fremd").addEventListener("change", (e) => { d.fremd = e.target.checked; dirty = true; });
  rebuild();

  const save = () => {
    d.txt = $(".f-txt").value.trim().slice(0, 60);
    d.t = num($(".f-t").value);
    const x = K.fkRound($(".f-fk").value);
    if (x && x !== d.fk) { d.fk = x; hCalc = true; relock(); }
    calcH();
    if (!d.von || !d.bis || d.bis < d.von) { toast("Bitte Von und Bis angeben (Bis ≥ Von).", "warn"); return false; }
    const w2 = K.weeksOf(d);
    if (!w2.some((w) => w.at)) { toast("Im Zeitraum liegt kein Arbeitstag (Wochenende, Feiertag, Betriebsurlaub).", "warn", 4000); return false; }
    const s = K.weeksSum(w2);
    if (s.t !== d.t || s.h !== d.h) { toast("Die Wochen ergeben nicht die Summe des Abschnitts – ein Schloss lösen oder „Alle neu verteilen“.", "warn", 5000); return false; }
    K.put("fertigung", { ...d, lock: K.cleanLocks(d) });
    dirty = false;
    changed();
    return true;
  };
  // anderer Abschnitt: offene Änderungen vorher übernehmen (oder im Fenster bleiben)
  const switchTo = (fn) => {
    if (dirty && !ro) {
      if (!confirm("Änderungen an diesem Abschnitt übernehmen?")) return;
      if (!save()) return;
    }
    win.close();
    fn();
  };
  U.$$(".ter-secs .chip[data-i]", body).forEach((c) => {
    c.onclick = () => { const i = Number(c.dataset.i); if (i === idx || !all[i]) return; switchTo(() => openFert(all[i])); };
  });
  const add = body.querySelector(".ter-add");
  if (add) add.onclick = () => switchTo(() => {
    const lastBis = K.sectionsOf(bv).reduce((a, x) => (x.bis > a ? x.bis : a), "");
    const t0 = nextWorkday(addDays(K.today(), -1)), v = lastBis && nextWorkday(lastBis) > t0 ? nextWorkday(lastBis) : t0;
    openFert(null, { bvNumber: bv, von: v, bis: v });
  });
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(f ? [{ label: "Löschen", cls: "danger-outline", fn: () => {
      if (!confirm(`Abschnitt ${idx + 1} der Fertigung (${range(f.von, f.bis)}, ${nf(f.t)} t) löschen?`)) return false;
      K.remove("fertigung", f.id);
      changed();
    } }] : []),
    { label: "Alle neu verteilen", fn: () => { d.lock = {}; dirty = true; refresh(); return false; } },
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: () => save() },
  ];
  const win = modal(`Fertigung · ${bvText(bv)}`, body, actions);
  win.wrap.classList.add("ter-modal");
}

/* =========================================================
   Fenster „Montage“
========================================================= */
export function openMont(m, preset = {}) {
  const ro = !editable();
  const bv = m ? m.bvNumber : preset.bvNumber || "";
  const d = m ? { ...m, extra: [...(m.extra || [])] } : { id: null, bvNumber: bv, von: preset.von || "", bis: preset.bis || preset.von || "", lief: false, txt: "", extra: [] };
  // alle Montagen des BV als Auswahl (wie die Abschnitte der Fertigung), dazu „+ Montage“
  const all = K.montagenOf(bv);
  const idx = m ? all.findIndex((x) => x.id === m.id) : all.length;
  let dirty = false;
  const chip = (x, i) => `<button type="button" class="chip ${i === idx ? "on" : ""}" data-i="${i}">${x.lief ? "Lieferung" : "Montage"}${x.txt ? " · " + h(x.txt) : ""} · ${h(range(x.von, x.bis))}</button>`;
  const chips = [...all.map(chip), ...(!m ? [`<button type="button" class="chip on" data-i="${idx}">neu</button>`] : [])];
  const body = U.el(`<div class="mon-form ter-form">
    ${all.length ? `<div class="chips ter-monts">${chips.join("")}${!ro && m ? `<button type="button" class="chip ter-add">+ Montage</button>` : ""}</div>` : ""}
    <div class="grid2 tight"><div><label class="field-label">Von</label><input type="date" class="f-von" value="${h(d.von)}" ${ro ? "disabled" : ""} /></div>
      <div><label class="field-label">Bis</label><input type="date" class="f-bis" value="${h(d.bis)}" ${ro ? "disabled" : ""} /></div></div>
    <div class="ter-txt-box"><label class="field-label">Beschriftung <span class="ter-opt">(optional)</span></label><input type="text" class="f-txt" maxlength="60" value="${h(d.txt || "")}" placeholder="z. B. Halle, Stützen" ${ro ? "disabled" : ""} /></div>
    <label class="switch-row ter-lief"><input type="checkbox" class="f-lief" ${d.lief ? "checked" : ""} ${ro ? "disabled" : ""} /><span class="switch"></span><span class="t"><b>Nur Lieferung</b><small>ohne Montage</small></span></label>
    <label class="field-label">Wochenenden / Feiertage <span class="ter-opt">(ausgespart – bei Bedarf einzelne Tage ergänzen)</span></label>
    <div class="chips ter-extra"></div></div>`);
  const $ = (s) => body.querySelector(s);
  const drawExtra = () => {
    const cand = K.extraCandidates(d.von, d.bis).slice(0, 62);
    d.extra = d.extra.filter((x) => x >= d.von && x <= d.bis);
    $(".ter-extra").innerHTML = cand.map((x) => {
      const why = holiday(x) || (K.isBU(x) ? "Betriebsurlaub" : "Wochenende");
      return `<button type="button" class="chip dim ${d.extra.includes(x) ? "on" : ""}" data-d="${x}" title="${h(why)}" ${ro ? "disabled" : ""}>${wdName(x)} ${shortDate(x)}</button>`;
    }).join("") || `<span class="ter-hint">keine im Zeitraum</span>`;
    U.$$(".ter-extra .chip", body).forEach((c) => {
      c.onclick = () => { const x = c.dataset.d; d.extra = d.extra.includes(x) ? d.extra.filter((y) => y !== x) : [...d.extra, x].sort(); c.classList.toggle("on", d.extra.includes(x)); };
    });
  };
  const onRange = () => { d.von = $(".f-von").value; d.bis = $(".f-bis").value; if (d.von && d.bis && d.bis < d.von) d.bis = d.von; drawExtra(); };
  $(".f-von").addEventListener("change", onRange);
  $(".f-bis").addEventListener("change", onRange);
  drawExtra();
  const save = () => {
    d.von = $(".f-von").value; d.bis = $(".f-bis").value;
    if (!d.von || !d.bis || d.bis < d.von) { toast("Bitte Von und Bis angeben (Bis ≥ Von).", "warn"); return false; }
    d.lief = $(".f-lief").checked;
    d.txt = $(".f-txt").value.trim().slice(0, 60); // auch bei Lieferung (seit 3.45.13)
    d.extra = d.extra.filter((x) => x >= d.von && x <= d.bis);
    let any = false;
    for (let x = d.von, n = 0; x <= d.bis && n < 400; x = addDays(x, 1), n++) if (K.isMontageDay(d, x)) { any = true; break; }
    if (!any) { toast("Im Zeitraum liegt kein Montagetag – Wochenend- oder Feiertage bei Bedarf unten ergänzen.", "warn", 4500); return false; }
    K.put("montage", d);
    changed();
    return true;
  };
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(m ? [{ label: "Löschen", cls: "danger-outline", fn: () => {
      if (!confirm(`${m.lief ? "Lieferung" : "Montage"} ${range(m.von, m.bis)} löschen?`)) return false;
      K.remove("montage", m.id);
      changed();
    } }] : []),
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: () => save() },
  ];
  body.addEventListener("input", () => { dirty = true; });
  body.addEventListener("change", () => { dirty = true; });
  body.addEventListener("click", (e) => { if (e.target.closest(".ter-extra .chip")) dirty = true; });
  const switchTo = (fn) => {
    if (dirty && !ro) {
      if (!confirm("Änderungen an dieser Montage übernehmen?")) return;
      if (!save()) return;
    }
    win.close();
    fn();
  };
  U.$$(".ter-monts .chip[data-i]", body).forEach((c) => {
    c.onclick = () => { const i = Number(c.dataset.i); if (i === idx || !all[i]) return; switchTo(() => openMont(all[i])); };
  });
  const add = body.querySelector(".ter-monts .ter-add");
  if (add) add.onclick = () => switchTo(() => {
    const t0 = nextWorkday(addDays(K.today(), -1));
    openMont(null, { bvNumber: bv, von: t0, bis: t0 });
  });
  const win = modal(`Montage · ${bvText(bv)}`, body, actions);
}

/* ---------- Betriebsurlaub und bestehende Termine (Logik in bauter.js) ---------- */
// nur laufende Termine (archivierte bleiben unberührt)
const barRecs = () => [...K.listMain("fertigung").map((r) => ["fertigung", r]), ...K.listMain("montage").map((r) => ["montage", r])];
const barKey = (kind, r) => kind + ":" + r.id;
const sameBar = (a, b) => !!a && a.von === b.von && a.bis === b.bis && JSON.stringify(a.extra || []) === JSON.stringify(b.extra || []);
// speichern; Fertigung: festgehaltene Wochen nur, solange sie noch passen (true = zurückgesetzt)
function putBar(kind, r) {
  if (kind !== "fertigung") { K.put("montage", r); return false; }
  const n = { ...r, lock: K.cleanLocks(r) };
  const s = K.weeksSum(K.weeksOf(n));
  const reset = Object.keys(n.lock).length > 0 && (s.t !== (n.t || 0) || s.h !== (n.h || 0));
  if (reset) n.lock = {};
  K.put("fertigung", n);
  return reset || Object.keys(n.lock).length < Object.keys(r.lock || {}).length;
}
// nur wirklich geänderte Balken speichern; Rückgabe: [angepasst, festgehaltene Wochen zurückgesetzt]
function putBars(list) {
  let n = 0, reset = 0;
  for (const [k, r] of list) { if (sameBar(K.get(k, r.id), r)) continue; n++; if (putBar(k, r)) reset++; }
  return [n, reset];
}
const buToast = (what, n, reset) => {
  if (!n) return;
  toast(`${what} · ${n} ${n === 1 ? "Termin" : "Termine"} angepasst.${reset ? ` Festgehaltene Wochen bei ${reset} ${reset === 1 ? "Fertigung" : "Fertigungen"} neu verteilt.` : ""}`, "info", 4500);
};
const barWhat = (kind, r) => kind === "fertigung" ? `Fertigung${K.sectionsOf(r.bvNumber).length > 1 ? " Abschnitt " + (K.sectionsOf(r.bvNumber).findIndex((x) => x.id === r.id) + 1) : ""}` : r.lief ? "Lieferung" : "Montage";
// je Balken über den wegfallenden Urlaub hinweg: zusammenrücken (vorausgewählt) oder bleiben
// sh: [[kind, zusammengerückt]]; ok(gewählt: [[kind, rec]]) ; Abbrechen/X: no()
function chooseBuShrink(old, title, sh, okLabel, okCls, ok, no) {
  const pick = new Map(sh.map(([k, r]) => [barKey(k, r), true]));
  const row = ([k, r]) => {
    const o = K.get(k, r.id) || r;
    return `<div class="bu-aff" data-k="${h(barKey(k, r))}"><div class="bu-aff-t"><b>${h(bvText(r.bvNumber))}</b><span class="muted">${h(barWhat(k, o))} · ${h(range(o.von, o.bis))} · geht über den Urlaub hinweg</span></div>
      <div class="seg bu-seg" role="group"><button type="button" data-t="1">zusammenrücken → ${h(range(r.von, r.bis))}</button><button type="button" data-t="0">bleiben</button></div></div>`;
  };
  const body = U.el(`<div class="mon-form ter-form"><p class="ter-hint">Betriebsurlaub ${h(range(old.von, old.bis))} ${title === "löschen" ? "wird gelöscht" : "wird geändert"}. Diese Termine beginnen vorher und gehen danach weiter. Je Balken wählen – <b>zusammenrücken</b> (gleich viele Arbeitstage, endet früher) oder <b>bleiben</b> (Zeitraum bleibt, die Urlaubstage werden wieder Arbeitstage).</p>${sh.map(row).join("")}</div>`);
  const draw = () => U.$$(".bu-aff", body).forEach((x) => U.$$(".bu-seg [data-t]", x).forEach((b) => b.classList.toggle("on", (b.dataset.t === "1") === pick.get(x.dataset.k))));
  U.$$(".bu-seg [data-t]", body).forEach((b) => { b.onclick = () => { pick.set(b.closest(".bu-aff").dataset.k, b.dataset.t === "1"); draw(); }; });
  draw();
  modal(`Betriebsurlaub ${title} · betroffene Termine`, body, [
    { label: "Abbrechen", fn: no },
    { label: okLabel, cls: okCls, fn: () => { ok(sh.filter(([k, r]) => pick.get(barKey(k, r)))); } },
  ], { onDismiss: no });
}
// je betroffenem Balken: verschieben (gleich viele Arbeitstage) oder vom Urlaub überschreiben
function chooseBuShift(bu, aff, apply) {
  const key = (a) => barKey(a.kind, a.r);
  const pick = new Map(aff.map((a) => [key(a), true]));
  const what = (a) => barWhat(a.kind, a.r);
  const row = (a) => {
    const before = a.r.von < bu.von, lost = a.n0 - a.n1, k = key(a), o = K.get(a.kind, a.r.id) || a.r;
    return `<div class="bu-aff" data-k="${h(k)}"><div class="bu-aff-t"><b>${h(bvText(a.r.bvNumber))}</b><span class="muted">${h(what(a))} · ${h(range(o.von, o.bis))} · ${lost} ${lost === 1 ? "Tag" : "Tage"} im Urlaub</span></div>
      <div class="seg bu-seg" role="group"><button type="button" data-t="1">${before ? "verlängern" : "verschieben"} → ${h(range(a.shifted.von, a.shifted.bis))}</button><button type="button" data-t="0" ${a.n1 ? "" : "disabled"}>überschreiben</button></div>
      ${a.n1 ? "" : `<p class="ter-hint">Liegt ganz im Betriebsurlaub – wird verschoben.</p>`}</div>`;
  };
  const body = U.el(`<div class="mon-form ter-form"><p class="ter-hint">Betriebsurlaub ${h(range(bu.von, bu.bis))}: Diese Termine liegen im Zeitraum. Je Balken wählen – <b>verlängern/verschieben</b> (gleich viele Arbeitstage) oder <b>überschreiben</b> (der Urlaub nimmt die Tage weg).</p>${aff.map(row).join("")}</div>`);
  const draw = () => U.$$(".bu-aff", body).forEach((x) => U.$$(".bu-seg [data-t]", x).forEach((b) => b.classList.toggle("on", (b.dataset.t === "1") === pick.get(x.dataset.k))));
  U.$$(".bu-seg [data-t]", body).forEach((b) => { b.onclick = () => { pick.set(b.closest(".bu-aff").dataset.k, b.dataset.t === "1"); draw(); }; });
  draw();
  const no = () => toast("Betriebsurlaub nicht gespeichert.", "info", 2500);
  modal("Betriebsurlaub · betroffene Termine", body, [
    { label: "Abbrechen", fn: no },
    { label: "Speichern", cls: "primary", fn: () => { apply(new Set([...pick].filter(([, v]) => v).map(([k]) => k))); } },
  ], { onDismiss: no });
}

/* =========================================================
   Fenster „Betriebsurlaub“ (Fertigung wird dort nicht verteilt, Montage spart ihn aus)
========================================================= */
export function openBU(rec) {
  const ro = !editable();
  // nur laufende und kommende (vergangene bleiben gespeichert, z. B. für die Auswertung) – plus der geöffnete
  const t = K.today();
  const all = K.list("betriebsurlaub").filter((b) => b.bis >= t || (rec && b.id === rec.id)).sort((a, b) => a.von.localeCompare(b.von));
  const cur = rec ? { ...rec } : { id: null, von: "", bis: "", notiz: "" };
  const line = (b) => `${range(b.von, b.bis)}${b.von.slice(0, 4) !== b.bis.slice(0, 4) || b.von === b.bis ? "" : b.bis.slice(0, 4)}${b.notiz ? " · " + h(b.notiz) : ""}`;
  const body = U.el(`<div class="mon-form ter-form">
    ${all.length ? `<div class="chips ter-bus">${all.map((b) => `<button type="button" class="chip ${b.id === cur.id ? "on" : ""}" data-id="${h(b.id)}">${line(b)}</button>`).join("")}${!ro && rec ? `<button type="button" class="chip ter-add">+ Betriebsurlaub</button>` : ""}</div>` : ro ? `<p class="muted">Kein Betriebsurlaub eingetragen.</p>` : ""}
    ${ro ? "" : `<div class="grid2 tight"><div><label class="field-label">Von</label><input type="date" class="f-von" value="${h(cur.von)}" /></div>
      <div><label class="field-label">Bis</label><input type="date" class="f-bis" value="${h(cur.bis)}" /></div></div>
    <label class="field-label">Notiz <span class="ter-opt">(optional)</span></label><input type="text" class="f-notiz" maxlength="120" value="${h(cur.notiz || "")}" placeholder="z. B. Weihnachten" />
    <p class="ter-hint">Die Fertigung wird an diesen Tagen nicht verteilt; die Montage spart sie aus (einzelne Tage im Montage-Fenster ergänzbar).</p>`}</div>`);
  U.$$(".ter-bus .chip[data-id]", body).forEach((c) => { c.onclick = () => { if (c.dataset.id === cur.id) return; win.close(); openBU(K.get("betriebsurlaub", c.dataset.id)); }; });
  const add = body.querySelector(".ter-add");
  if (add) add.onclick = () => { win.close(); openBU(null); };
  const save = () => {
    const von = body.querySelector(".f-von").value, bis = body.querySelector(".f-bis").value;
    if (!von || !bis || bis < von) { toast("Bitte Von und Bis angeben (Bis ≥ Von).", "warn"); return false; }
    const clash = K.list("betriebsurlaub").find((b) => b.id !== cur.id && b.von <= bis && b.bis >= von);
    if (clash) { toast(`Überschneidet sich mit dem Betriebsurlaub ${range(clash.von, clash.bis)}.`, "warn", 4000); return false; }
    const nu = { ...cur, von, bis, notiz: body.querySelector(".f-notiz").value.trim().slice(0, 120) };
    const prev = rec ? K.get("betriebsurlaub", rec.id) : null;
    // nur Notiz geändert: Termine bleiben unberührt
    if (prev && prev.von === von && prev.bis === bis) { K.put("betriebsurlaub", nu); changed(); return true; }
    const busNow = K.list("betriebsurlaub"), busMid = busNow.filter((b) => !prev || b.id !== prev.id);
    const no = () => toast("Betriebsurlaub nicht gespeichert.", "info", 2500);
    // geänderter Urlaub: erst wie gelöscht (je Balken zusammenrücken oder bleiben), dann wie neu angelegt
    const step2 = (chosen) => {
      const work = new Map(chosen.map(([k, r]) => [barKey(k, r), [k, r]]));
      const recs = barRecs().map(([k, r]) => work.get(barKey(k, r)) || [k, r]);
      const aff = K.buAffected(nu, busMid, [...busMid, nu], recs);
      const apply = (picked) => {
        K.put("betriebsurlaub", nu);
        const out = new Map(work);
        for (const a of aff) out.set(barKey(a.kind, a.r), [a.kind, picked.has(barKey(a.kind, a.r)) ? a.shifted : a.r]);
        const [n, reset] = putBars(out.values());
        changed();
        buToast("Betriebsurlaub gespeichert", n, reset);
      };
      if (!aff.length) { apply(new Set()); return; }
      setTimeout(() => chooseBuShift(nu, aff, apply), 0);
    };
    const sh = prev ? K.buShrink(prev, busNow, busMid, barRecs()) : [];
    if (sh.length) setTimeout(() => chooseBuShrink(prev, "ändern", sh, "Weiter", "primary", step2, no), 0);
    else step2([]);
    return true;
  };
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(rec ? [{ label: "Löschen", cls: "danger-outline", fn: () => {
      if (!confirm(`Betriebsurlaub ${range(rec.von, rec.bis)} löschen?\n\nAlles, was erst danach beginnt, bleibt, wo es ist. Bei Terminen, die vorher beginnen und danach weitergehen, wird je Termin gefragt.`)) return false;
      const busNow = K.list("betriebsurlaub");
      const sh = K.buShrink(rec, busNow, busNow.filter((b) => b.id !== rec.id), barRecs());
      const del = (chosen) => {
        K.remove("betriebsurlaub", rec.id);
        const [n, reset] = putBars(chosen);
        changed();
        buToast("Betriebsurlaub gelöscht", n, reset);
      };
      if (!sh.length) { del([]); return; }
      setTimeout(() => chooseBuShrink(rec, "löschen", sh, "Löschen", "danger-outline", del, () => toast("Betriebsurlaub nicht gelöscht.", "info", 2500)), 0);
    } }] : []),
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: () => save() },
  ];
  const win = modal("Betriebsurlaub", body, actions);
}

/* =========================================================
   PDF: DIN A0 quer, 25 Wochen (wochenweise bis 32)
========================================================= */
function openTerPdf() {
  const cur = addDays(mondayOf(K.today()), weekOffset * 7);
  const weeks = Array.from({ length: 60 }, (_, i) => addDays(cur, (i - 12) * 7));
  const yr = cur.slice(0, 4);
  const label = (mo) => { const so = addDays(mo, 6); return `KW ${isoWeek(mo)} · ${shortDate(mo)}–${shortDate(so)}${so.slice(0, 4) !== yr ? so.slice(0, 4) : ""}${mo === mondayOf(K.today()) ? " (aktuell)" : ""}`; };
  const opts = (sel) => weeks.map((mo) => `<option value="${mo}" ${mo === sel ? "selected" : ""}>${h(label(mo))}</option>`).join("");
  const body = U.el(`<div class="mon-form">
    <div class="grid2"><div><label class="field-label">von KW</label><select class="f-from">${opts(cur)}</select></div>
    <div><label class="field-label">bis KW</label><select class="f-to">${opts(addDays(cur, 24 * 7))}</select></div></div>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-klasse" checked /><span class="switch"></span><span class="t"><b>Spalten „EXC“ und „DV“</b><small>Ausführungsklasse und Deklarationsverfahren</small></span></label>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-pl" checked /><span class="switch"></span><span class="t"><b>Spalte „PL“</b><small>Projektleiter</small></span></label>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-farbe" /><span class="switch"></span><span class="t"><b>Spalte „Farbe“</b><small>leer, zum Eintragen von Hand</small></span></label>
    <p class="muted pdf-range-info"></p></div>`);
  const from = body.querySelector(".f-from"), to = body.querySelector(".f-to"), info = body.querySelector(".pdf-range-info");
  const upd = () => {
    const minTo = addDays(from.value, 3 * 7), maxTo = addDays(from.value, 31 * 7);
    for (const o of to.options) o.disabled = o.value < minTo || o.value > maxTo;
    if (to.value < minTo) to.value = minTo;
    if (to.value > maxTo) to.value = maxTo;
    const n = Math.round((parseDay(to.value) - parseDay(from.value)) / (7 * 86400000)) + 1;
    info.textContent = `${n} Wochen · DIN A0 quer (4 bis 32 Wochen möglich).`;
    return n;
  };
  from.onchange = upd; to.onchange = upd; upd();
  modal("Terminplan als PDF", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "PDF erstellen", cls: "primary", fn: () => {
      const n = upd();
      const farbe = body.querySelector(".f-farbe").checked, pl = body.querySelector(".f-pl").checked, klasse = body.querySelector(".f-klasse").checked;
      (async () => {
        U.busy("PDF wird erstellt …");
        try {
          const { blob, filename } = await buildTerPdf({ start: from.value, weeks: n, farbe, pl, klasse, info: bvInfo, rows: rowsFor });
          U.busy(null);
          const stored = await U.storeTerPdf(blob, filename);
          U.openPdf(blob, filename, "", stored);
        } catch (e) {
          U.busy(null);
          toast("PDF konnte nicht erstellt werden: " + (e.message || e), "error", 8000);
        }
      })();
    } },
  ]);
}

/* =========================================================
   Aus dem BV (Module, Karte): BV in der Terminplanung zeigen bzw. einplanen
========================================================= */
export function terInfo(bv) {
  if (!bv || !K.planOf(bv)) return null;
  const t = K.today();
  const next = (xs) => xs.filter((x) => x.bis >= t).sort((a, b) => a.von.localeCompare(b.von))[0];
  const fs = K.sectionsOf(bv), ms = K.montagenOf(bv);
  if (!fs.length && !ms.length) return { text: "Terminplan: noch ohne Termine" };
  const f = next(fs), m = next(ms.filter((x) => !x.lief)) || next(ms);
  const parts = [];
  if (f) parts.push(`Fertigung ${shortDate(f.von)}–${shortDate(f.bis)}`);
  if (m) parts.push(`${m.lief ? "Lieferung" : "Montage"} ${m.von === m.bis ? shortDate(m.von) : shortDate(m.von) + "–" + shortDate(m.bis)}`);
  return parts.length ? { text: "Terminplan: " + parts.join(" · ") } : null;
}
export function openBVinTer(bv, title) {
  const t = K.today();
  const xs = [...K.sectionsOf(bv), ...K.montagenOf(bv)];
  const plan = K.planOf(bv);
  weekOffset = 0;
  if (xs.length && !K.waitsForDates(bv)) {
    const pick = xs.filter((x) => x.bis >= t).sort((a, b) => a.von.localeCompare(b.von))[0] || xs.sort((a, b) => b.bis.localeCompare(a.bis))[0];
    const day = pick.von <= t && pick.bis >= t ? t : pick.von > t ? pick.von : pick.bis;
    const w = Math.round((parseDay(mondayOf(day)) - parseDay(mondayOf(t))) / (7 * 86400000));
    if (w < 0 || w >= WEEKS) weekOffset = w;
  }
  flashBv = plan || xs.length ? bv : null;
  U.go({ sparte: "ter", view: "terplan", selectedProjectId: null, selectedDocId: null });
  if (!plan && !xs.length) {
    if (editable()) setTimeout(() => openPlan(null, { bvNumber: bv, baustelle: title || "" }), 0);
    else toast("Dieses BV ist noch nicht eingeplant.", "info", 3500);
  }
}
