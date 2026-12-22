/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauKon – Einteilung der Konstrukteure (Oberfläche)
   Reiter: Planung (Kalender Mo–Fr, eine Zeile je Konstrukteur) · Personal
   Ein BV-Balken hat zwei Zeilen: oben BV-Nummer + Name (+ Freitext), darunter je Tag ein Kürzel.
   Ohne Kürzel ist der Balken ein weißer Platzhalter; mit Kürzeln grau (Stahlbau) bzw. braunrot (Rohbau),
   der Ton wechselt von BV zu BV. Abwesenheiten liegen farbig über beiden Zeilen.
========================================================= */
import * as K from "./baukon.js";
import { addDays, mondayOf, isoWeek, wdName, shortDate, longDate, holiday, parseDay, HOL_SHORT, schoolHoliday } from "./plan-core.js";
import { escapeHtml as h, toast, stickyHead } from "./util.js";
import { modal, siteField } from "./baumon-ui.js";
import { buildKonPdf } from "./baukon-pdf.js";
import { abwListHtml, wireAbwList, ABW_DAYS } from "./abw-list.js";
import { plName, userName } from "./pl.js";

let U = null; // Hilfsfunktionen aus app.js
export function initKonUI(helpers) { U = helpers; }

const editable = () => K.canEdit();
const changed = () => { keepScroll(); U.schedule(); U.render(); };
const WEEKS = 7; // Standard: 7 Wochen
let weekOffset = 0;
let keep = null; // Scrollposition nach Änderungen behalten
function keepScroll() { const sc = document.querySelector(".kon-plan-card .g-scroll"); keep = { x: sc ? sc.scrollLeft : 0, y: window.scrollY }; }
let konAbwAll = false; // Personal → Abwesenheit: alle statt der nächsten 14 Tage
let flashBv = null; // nach dem Öffnen aus Suche/Karte: Balken dieses BV kurz hervorheben

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const ABW_LABEL = { ...K.ABW_TYPES, feiertag: "Feiertag", frei: "frei (Teilzeit)" };
// Legende oben in der Planung (wie BauTer)
const KON_LEGEND = [["#d6d5d1", "Stahlbau"], ["#ecc0ba", "Rohbau"], ["#a9d4b4", "Urlaub"], ["#f3a632", "Krank"], ["#d3e8b8", "Ausgleich"], ["#f5e6a0", "Schule"], ["#c4aae8", "Schulung"], ["#cfe3f3", "Teilzeit"], ["#8fb3dc", "Feiertag"], ["var(--ter-fer)", "Ferien"]]
  .map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join("");
const ABW_ONE = { ...K.ABW_SHORT, feiertag: "FT", frei: "T" }; // T = Teilzeit-frei

/* =========================================================
   Übersicht: tagesaktuell – wer an welchem BV arbeitet, wer abwesend ist
========================================================= */
export function renderKonStart(app) {
  const t = K.today();
  // Wochenende: nächster Werktag
  const day = K.nextWeekday(t);
  app.appendChild(U.el(`<div class="page-head"><h1>BauKon</h1>${editable() ? `<button class="primary" id="konNew" type="button">+ Zuteilung</button>` : `<span class="ro-hint">nur Leserecht</span>`}</div>`));
  const nb = U.$("#konNew");
  if (nb) nb.onclick = () => openZut(null, { von: day });
  const people = K.sortedKonstrukteure();
  newBvCard(app, day);
  if (!people.length) {
    const empty = U.el(`<div class="card mon-empty-card"><h3>Los geht's</h3>
      <p class="muted">Zuerst die Konstrukteure anlegen – danach in der Planung die Bauvorhaben zuteilen.</p>
      <div class="row wrap"><button class="primary" type="button" id="konToPers">Konstrukteure anlegen</button></div></div>`);
    app.appendChild(empty);
    empty.querySelector("#konToPers").onclick = () => U.go({ view: "konpersonal" });
    return;
  }
  const hol = holiday(day);
  const title = day === t ? `Heute · ${longDate(day)}` : `${longDate(day)} (nächster Werktag)`;
  // abwesend (inkl. Schule, Teilzeit-frei)
  const abw = people.map((k) => ({ k, info: K.dayInfo(k, day) })).filter((x) => x.info && x.info.typ !== "feiertag");
  if (abw.length) {
    const until = (x) => (x.info.rec ? ` bis ${wdName(x.info.rec.bis)} ${shortDate(x.info.rec.bis)}` : x.info.pattern ? " (regelmäßig)" : "");
    const ac = U.el(`<div class="card"><h3 class="section-title">${day === t ? "Heute" : "Am " + shortDate(day)} abwesend</h3><div class="mon-abw-list">${abw.map((x) => `<button type="button" class="mon-abw-chip kon-abw ${x.info.typ}${editable() ? "" : " no-click"}" data-kid="${h(x.k.id)}" ${x.info.rec ? `data-aid="${h(x.info.rec.id)}"` : ""}${editable() ? "" : ' tabindex="-1"'}><b>${h(x.k.name)}</b> · ${h(ABW_LABEL[x.info.typ])}${h(until(x))}</button>`).join("")}</div></div>`);
    // einzelne Abwesenheit: ihr Fenster; regelmäßige Schul-/Teilzeit-Tage: Fenster des Konstrukteurs (dort festgelegt); nur lesen: nicht anklickbar
    if (editable()) U.$$("[data-kid]", ac).forEach((b) => { b.onclick = () => { if (b.dataset.aid) openAbw(K.get("abwesenheiten", b.dataset.aid)); else { const k = K.get("konstrukteure", b.dataset.kid); if (k) editPerson(k); } }; });
    app.appendChild(ac);
  }
  const card = U.el(`<div class="card"><h3 class="section-title">${h(title)}${hol ? ` <span class="badge hol-badge">${h(hol)}</span>` : ""}</h3><div class="mon-today kon-today"></div></div>`);
  const box = card.querySelector(".kon-today");
  for (const k of people) {
    const info = K.dayInfo(k, day);
    const zs = K.list("zuteilungen").filter((z) => z.kId === k.id && z.von <= day && z.bis >= day);
    const tones = toneMap(k.id);
    const off = info && info.typ !== "feiertag";
    const row = U.el(`<div class="mon-today-row ${zs.length && !off ? "" : "free"}">
      <div class="mon-today-trupp">${h(k.name)}${k.azubi ? ' <span class="p-badge">A</span>' : ""}${k.teilzeit ? ' <span class="p-badge">T</span>' : ""}</div>
      <div class="mon-today-sites">${zs.map((z) => {
        const c = (z.codes || {})[day];
        const next = K.list("zuteilungen").filter((o) => o.kId === k.id && o.von > z.bis).sort((a, b) => a.von.localeCompare(b.von))[0];
        return `<button type="button" class="mon-site kon-site ${toneCls(z, tones.get(z.id) || 0)}" data-zid="${h(z.id)}"><span class="mon-site-txt">
          <span class="mon-site-name">${h(K.bvLabel(z))}${z.text ? ` <small class="muted">· ${h(z.text)}</small>` : ""}</span>
          <span class="muted">${c ? `${h(c)} – ${h(K.CODE_NAMES[c])}` : "noch ohne Kürzel"} · bis ${h(wdName(z.bis))} ${h(shortDate(z.bis))}${next ? ` · danach ${h(K.bvLabel(next))}` : ""}</span></span>${c ? `<span class="kon-code-big">${h(c)}</span>` : ""}</button>`;
      }).join("")}${!zs.length ? `<span class="muted">${off ? h(ABW_LABEL[info.typ]) : "nicht eingeteilt"}</span>` : off ? `<span class="muted">heute ${h(ABW_LABEL[info.typ])}</span>` : ""}</div></div>`);
    box.appendChild(row);
  }
  U.$$("[data-zid]", card).forEach((b) => { b.onclick = () => openZut(K.get("zuteilungen", b.dataset.zid)); });
  app.appendChild(card);
}

/* ---------- Neue Bauvorhaben (wie „Demnächst laut Terminplanung“ in BauMon) ----------
   BV, die in den letzten 4 Wochen angelegt wurden (Bauvorhaben, BauDoc, BauTer, BauMon, BauKon) und in BauKon
   noch keine Zuteilung haben. „Ausblenden“ gilt für alle (BauKon-Daten, Art „ausgeblendet“); nach 4 Wochen vergessen. */
const NEW_DAYS = 28, DAY_MS = 86400000;
const hidOf = (bv) => K.list("ausgeblendet").find((x) => x.bvNumber === bv);
const hidRecent = () => K.list("ausgeblendet").filter((x) => Date.now() - (x.updatedAt || 0) < NEW_DAYS * DAY_MS).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
function hidCleanup() {
  if (!editable()) return;
  for (const x of K.list("ausgeblendet")) if (Date.now() - (x.updatedAt || 0) >= NEW_DAYS * DAY_MS) K.remove("ausgeblendet", x.id);
}
function newBvList() {
  if (!U || !U.projects) return null;
  const old = Date.now() - NEW_DAYS * DAY_MS;
  const zs = new Set(K.list("zuteilungen").map((z) => z.bvNumber));
  const ps = U.projects().filter((p) => (Number(p.createdAt) || 0) > old && p.number && !zs.has(p.number)).sort((a, b) => b.createdAt - a.createdAt);
  const nIgn = ps.filter((p) => hidOf(p.number)).length;
  return { ps: ps.filter((p) => !hidOf(p.number)), nIgn };
}
export function konNoticeCount() { const x = newBvList(); return x ? x.ps.length : 0; }
const dayOf = (ms) => { const d = new Date(ms || 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function openHidden() {
  const list = hidRecent();
  const row = (x) => {
    const hit = U.findBV ? U.findBV(x.bvNumber) : null, p = hit ? hit.p : null;
    return `<div class="ter-up-row"><span class="ter-up-bar k"></span><div class="grow"><b><span class="bv-num">${h(x.bvNumber)}</span> ${h(p ? p.client || p.title : "")}</b>
      <div class="muted">${p && p.createdAt ? `angelegt am ${h(shortDate(dayOf(p.createdAt)))} · ` : ""}ausgeblendet${x.by ? " von " + h(userName(x.by)) : ""} am ${h(shortDate(dayOf(x.updatedAt)))}</div></div>
      ${editable() ? `<button type="button" class="link-btn ter-up-ign" data-show="${h(x.id)}">wieder zeigen</button>` : ""}</div>`;
  };
  const body = U.el(`<div class="mon-form ter-up">${list.length ? list.map(row).join("") : `<p class="muted">In den letzten 4 Wochen wurde nichts ausgeblendet.</p>`}</div>`);
  U.$$("[data-show]", body).forEach((b) => { b.onclick = () => { K.remove("ausgeblendet", b.dataset.show); b.closest(".ter-up-row").remove(); U.schedule(); U.render(); }; });
  modal("Ausgeblendet · letzte 4 Wochen", body, [{ label: "Schließen", fn: () => {} }]);
}
function newBvCard(app, day) {
  hidCleanup();
  const x = newBvList();
  if (!x) return;
  const { ps, nIgn } = x; // Karte immer zeigen (auch leer) – wie BauMon „Demnächst laut Terminplanung“
  const row = (p) => `<div class="ter-up-row"><span class="ter-up-bar k"></span><div class="grow"><b><span class="bv-num">${h(p.number)}</span> ${h(p.client || p.title)}</b>${p.place ? ` <span class="muted">· ${h(p.place)}</span>` : ""}${p.pl ? ` <span class="muted">· PL ${h(plName(p))}</span>` : ""}
      <div class="muted">angelegt am ${h(wdName(dayOf(p.createdAt)))} ${h(shortDate(dayOf(p.createdAt)))}${p.createdBy ? " von " + h(userName(p.createdBy)) : ""}</div></div>
      ${editable() ? `<button type="button" class="secondary small" data-bv="${h(p.number)}">Zuteilung anlegen</button>` : ""}
      ${editable() ? `<button type="button" class="link-btn ter-up-ign" data-ign="${h(p.number)}" title="BV ausblenden">ausblenden</button>` : ""}</div>`;
  const card = U.el(`<div class="card ter-up"><h3 class="section-title">Neue Bauvorhaben</h3>
    <div class="muted ter-up-sub">angelegt in den letzten 4 Wochen · nur BV ohne Zuteilung</div>${ps.map(row).join("")}
    ${ps.length ? "" : `<p class="muted ter-up-none">Alle neuen Bauvorhaben sind zugeteilt.</p>`}
    <div class="muted ter-up-foot">${nIgn} ausgeblendet · <button type="button" class="link-btn" data-ign-list>Ausgeblendete der letzten 4 Wochen</button></div></div>`);
  U.$$("[data-ign]", card).forEach((b) => {
    b.onclick = () => {
      K.put("ausgeblendet", { bvNumber: b.dataset.ign, by: String(((U.account && U.account()) || {}).username || "").toLowerCase() });
      U.schedule(); U.render();
    };
  });
  card.querySelector("[data-ign-list]").onclick = openHidden;
  U.$$("[data-bv]", card).forEach((b) => {
    b.onclick = () => { const hit = U.findBV(b.dataset.bv); openZut(null, { bvNumber: b.dataset.bv, baustelle: hit ? hit.p.title : "", von: day }); };
  });
  app.appendChild(card);
}

// Einmal-Link zum Anlegen der Konstrukteure: …/stahlwork/#kon-import=<Base64 von {"k":[{"n":"Name","az":Rhythmus,"tz":Rhythmus}]}>
export function checkKonImportLink() {
  const m = location.hash.match(/^#kon-import=([A-Za-z0-9_-]+={0,2})$/);
  if (!m) return;
  try { history.replaceState(history.state, "", location.pathname + location.search); } catch {}
  let data;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    data = JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch { toast("Import-Link ist ungültig.", "error"); return; }
  const list = (Array.isArray(data && data.k) ? data.k : []).filter((x) => x && typeof x.n === "string" && x.n.trim()).slice(0, 200);
  if (!list.length) return;
  if (!editable()) { toast("Keine Berechtigung zum Bearbeiten von BauKon.", "warn"); return; }
  const have = new Set(K.list("konstrukteure").map((k) => k.name.toLowerCase()));
  const neu = list.filter((x) => !have.has(x.n.trim().toLowerCase()));
  const tag = (x) => [x.az ? "Azubi" : "", x.tz ? "Teilzeit" : ""].filter(Boolean).join(", ");
  if (!neu.length) { toast("Alle Konstrukteure aus dem Link sind schon angelegt.", "info", 4000); return; }
  if (!confirm(`BauKon: ${neu.length} Konstrukteure anlegen?\n\n${neu.map((x) => x.n.trim() + (tag(x) ? ` (${tag(x)})` : "")).join(", ")}\n\nBereits vorhandene Namen werden nicht doppelt angelegt.`)) return;
  const r = (v) => (v && typeof v === "object" ? { w2: v.w2 === true, a: Array.isArray(v.a) ? v.a : [], b: Array.isArray(v.b) ? v.b : [], ref: typeof v.ref === "string" ? v.ref : "" } : null);
  for (const x of neu) K.put("konstrukteure", { name: x.n.trim().slice(0, 80), aktiv: true, azubi: !!x.az, schule: r(x.az), teilzeit: !!x.tz, frei: r(x.tz) });
  toast(`${neu.length} Konstrukteure angelegt.`, "info", 4000);
  U.go({ sparte: "kon", view: "konpersonal", selectedProjectId: null, selectedDocId: null });
  U.schedule();
}

/* =========================================================
   Planung
========================================================= */
// BV über freie Tage unterbrochen: Beschriftung läuft fortlaufend weiter – „21075 Bö…“ | frei | „…hme, Ort“
let flowCtx = null;
function flowLabels(g) {
  if (!g || !g.isConnected) return;
  flowCtx = flowCtx || document.createElement("canvas").getContext("2d");
  const groups = new Map();
  for (const b of g.querySelectorAll(".k-bar[data-flow]")) {
    if (!groups.has(b.dataset.zid)) groups.set(b.dataset.zid, []);
    groups.get(b.dataset.zid).push(b);
  }
  for (const segs of groups.values()) {
    segs.sort((a, b) => Number(a.dataset.flow) - Number(b.dataset.flow));
    let rest = segs[0].dataset.full || "";
    segs.forEach((b, i) => {
      const t = b.querySelector(".k-bar-t");
      if (!t) return;
      const cs = getComputedStyle(t);
      flowCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const bs = getComputedStyle(b);
      const avail = b.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight) - 2;
      const one = b.classList.contains("one"); // ein Tag: zu schmal für „…“
      const pre = i && !one ? "…" : "";
      const last = i === segs.length - 1;
      if (last) { t.textContent = rest ? pre + rest : ""; return; }
      const post = one ? "" : "…";
      let n = rest.length;
      while (n > 0 && flowCtx.measureText(pre + rest.slice(0, n) + post).width > avail) n--;
      t.textContent = n ? pre + rest.slice(0, n) + (n < rest.length ? post : "") : "";
      rest = rest.slice(n).replace(/^\s+/, "");
    });
  }
}
let flowResize = null;
window.addEventListener("resize", () => { clearTimeout(flowResize); flowResize = setTimeout(() => flowLabels(document.querySelector(".gantt.kon")), 150); });
function viewDays() {
  const start = addDays(mondayOf(K.today()), weekOffset * 7);
  const days = [];
  for (let w = 0; w < WEEKS; w++) for (let i = 0; i < 5; i++) days.push(addDays(start, w * 7 + i));
  return days;
}
// Ton je Balken: wechselt von BV zu BV in der Zeile einer Person (nach Beginn sortiert)
const toneMap = (kId) => K.toneMap(kId);
const toneCls = (z, t) => { const a = K.artOf(z); return a ? `${a} t${t}` : "ph"; };

export function renderKonPlan(app) {
  const days = viewDays();
  K.archive.need(days[0]); // weiter als 12 Monate zurück: ältere Jahre im Hintergrund laden
  const last = days.length - 1;
  const t = K.today();
  app.appendChild(U.el(`<div class="page-head"><h1>Planung</h1>${editable() ? `<div class="row ter-head-btns"><button class="secondary" id="konPlanBU" type="button" title="Betriebsurlaub"><span class="pc-l">Betriebsurlaub</span><span class="ph-l">BU</span></button><button class="primary" id="konNew" type="button">+ Zuteilung</button></div>` : `<span class="ro-hint">nur Leserecht</span>`}</div>`));
  const pbu = U.$("#konPlanBU"); if (pbu) pbu.onclick = () => openBetriebsurlaub();
  const nb = U.$("#konNew");
  if (nb) nb.onclick = () => openZut(null, { von: K.nextWeekday(t) });
  const people = K.sortedKonstrukteure();
  if (!people.length) {
    const empty = U.el(`<div class="card mon-empty-card"><h3>Noch keine Konstrukteure</h3>
      <p class="muted">Für die Planung zuerst die Konstrukteure anlegen.</p>
      <div class="row wrap"><button class="primary" type="button" id="konToPers">Konstrukteure anlegen</button></div></div>`);
    app.appendChild(empty);
    empty.querySelector("#konToPers").onclick = () => U.go({ view: "konpersonal" });
    return;
  }
  const card = U.el(`<div class="card mon-plan-card kon-plan-card">
    <div class="g-tools"><div class="g-nav"><button type="button" class="icon-btn" id="kwPrev" aria-label="Eine Woche früher" title="Eine Woche früher"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
      <span class="g-range">KW ${isoWeek(days[0])}–${isoWeek(days[last])}</span>
      <button type="button" class="icon-btn" id="kwNext" aria-label="Eine Woche später" title="Eine Woche später"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
      ${weekOffset ? `<button type="button" class="secondary small" id="kwNow">Heute</button>` : ""}</div>
      <span class="grow"></span><div class="tp-legend">${KON_LEGEND}</div><button type="button" class="secondary small g-pdf" id="konPdf">PDF</button></div>
    <div class="g-scroll"><div class="gantt kon" style="--days:${days.length}"></div></div></div>`);
  card.querySelector("#kwPrev").onclick = () => { weekOffset--; U.render(); };
  card.querySelector("#kwNext").onclick = () => { weekOffset++; U.render(); };
  const now = card.querySelector("#kwNow"); if (now) now.onclick = () => { weekOffset = 0; U.render(); };
  card.querySelector("#konPdf").onclick = () => openKonPdf();
  const g = card.querySelector(".gantt");

  // Kopf: Wochen + Tage (Mo–Fr), dicker Strich zwischen den Wochen
  let html = `<div class="g-corner" style="grid-row:1 / span 3">Konstrukteur</div>`;
  // Monate über den Kalenderwochen
  for (let i = 0; i < days.length;) {
    let j = i; while (j + 1 < days.length && days[j + 1].slice(0, 7) === days[i].slice(0, 7)) j++;
    const m = parseDay(days[i]);
    html += `<div class="g-month ${i ? "mstart" : ""}" style="grid-column:${2 + i} / ${3 + j}"><span>${MONTHS[m.getMonth()]} ${m.getFullYear()}</span></div>`;
    i = j + 1;
  }
  for (let w = 0; w < WEEKS; w++) {
    const d0 = days[w * 5];
    html += `<div class="g-week wk ${mondayOf(t) === d0 ? "cur" : ""}" style="grid-column:${2 + w * 5} / span 5;grid-row:2">KW ${isoWeek(d0)} <span>${shortDate(d0)}–${shortDate(days[w * 5 + 4])}</span></div>`;
  }
  days.forEach((d, i) => {
    const hol = holiday(d);
    const fer = schoolHoliday(d);
    html += `<div class="g-day ${i % 5 === 0 ? "wk" : ""} ${hol ? "hol" : ""} ${fer ? "fer" : ""} ${d === t ? "today" : ""}" data-day="${d}" style="grid-column:${2 + i};grid-row:3" ${hol || fer ? `title="${h([hol, fer ? fer + " (Schulferien BW)" : ""].filter(Boolean).join(" · "))}"` : ""}>${wdName(d)}<b>${Number(d.slice(8))}</b><i class="g-hol">${hol ? h(HOL_SHORT[hol] || hol) : "&nbsp;"}</i></div>`;
  });
  g.style.gridTemplateRows = "auto auto auto " + people.map(() => "var(--k1) var(--k2)").join(" ");
  const col = (d, dir) => { // Spalte eines Tages (Wochenende -> nächster/vorheriger Werktag)
    let x = dir > 0 ? K.nextWeekday(d) : K.prevWeekday(d);
    if (x < days[0]) x = days[0];
    if (x > days[last]) x = days[last];
    return days.indexOf(x);
  };
  people.forEach((k, n) => {
    const r = 4 + n * 2;
    html += `<div class="g-trupp k-name" style="grid-row:${r} / span 2" data-kid="${h(k.id)}" title="${h(k.name)}${k.azubi ? " · Azubi" : ""}${k.teilzeit ? " · Teilzeit" : ""}"><b>${h(k.name)}</b>${k.azubi || k.teilzeit ? `<span class="k-bdg">${k.azubi ? '<span class="p-badge" title="Azubi">A</span>' : ""}${k.teilzeit ? '<span class="p-badge" title="Teilzeit">T</span>' : ""}</span>` : ""}</div>`;
    days.forEach((d, i) => {
      html += `<div class="k-bg ${i % 5 === 0 ? "wk" : ""} ${holiday(d) ? "hol" : ""} ${d === t ? "today" : ""}" data-kid="${h(k.id)}" data-day="${d}" style="grid-column:${2 + i};grid-row:${r} / span 2"></div>`;
    });
    // BV-Balken (Zeile 1) + Kürzel je Tag (Zeile 2)
    const tones = toneMap(k.id);
    for (const z of K.list("zuteilungen").filter((z) => z.kId === k.id && z.bis >= days[0] && z.von <= days[last])) {
      const s = col(z.von < days[0] ? days[0] : z.von, 1), e = col(z.bis > days[last] ? days[last] : z.bis, -1);
      if (s < 0 || e < s) continue;
      const tc = toneCls(z, tones.get(z.id) || 0);
      const cutL = z.von < days[0], cutR = z.bis > days[last];
      // an freien Tagen (Abwesenheit, Schule, Feiertag, Teilzeit-frei) wird der Balken unterbrochen:
      // „26083 Dürr…“ | frei | „…26083 Dürr“
      const segs = [];
      for (let i = s; i <= e; i++) {
        if (K.dayInfo(k, days[i])) continue;
        const L = segs[segs.length - 1];
        if (L && L[1] === i - 1) L[1] = i; else segs.push([i, i]);
      }
      if (!segs.length) segs.push([s, e]);
      const short3 = `<span class="g-num">${h(z.bvNumber ? z.bvNumber.slice(-3) : (z.baustelle || "?").slice(0, 3))}</span>`;
      const full = z.bvNumber ? `<span class="g-num">${h(z.bvNumber)}</span> ${h(z.baustelle || "")}` : h(z.baustelle || "Bauvorhaben");
      segs.forEach(([a, b], si) => {
        const first = si === 0, lastSeg = si === segs.length - 1;
        const one = a === b; // nur ein Tag breit: kurz die letzten 3 Ziffern der BV-Nummer (wie in BauMon)
        const cl = first && cutL, cr = lastSeg && cutR;
        const txt = one ? short3 : `${first ? "" : "…"}${full}${z.text ? ` <small>· ${h(z.text)}</small>` : ""}${lastSeg ? "" : "…"}`;
        const flow = segs.length > 1 ? ` data-flow="${si}" data-full="${h([z.bvNumber, z.baustelle].filter(Boolean).join(" ") + (z.text ? " · " + z.text : "") || "Bauvorhaben")}"` : "";
        html += `<button type="button" class="k-bar ${tc} ${one ? "one" : ""} ${a % 5 === 0 ? "wk" : ""} ${cl ? "cut-l" : ""} ${cr ? "cut-r" : ""} ${flashBv && z.bvNumber === flashBv ? "flash-bar" : ""}" data-zid="${h(z.id)}" data-s="${s}" data-e="${e}"${flow} style="grid-column:${2 + a} / ${3 + b};grid-row:${r}"
          title="${h(K.bvLabel(z))}${z.text ? " · " + h(z.text) : ""}: ${h(longDate(z.von))} – ${h(longDate(z.bis))}">${editable() && first && !cl ? '<span class="g-h l" data-h="start" aria-hidden="true"></span>' : ""}<span class="k-bar-t">${txt}</span>${editable() && lastSeg && !cr ? '<span class="g-h r" data-h="end" aria-hidden="true"></span>' : ""}</button>`;
      });
      for (let i = s; i <= e; i++) {
        if (!segs.some(([a, b]) => i >= a && i <= b)) continue;
        const d = days[i], c = (z.codes || {})[d] || "";
        html += `<div class="k-code ${tc} ${i % 5 === 0 ? "wk" : ""}" data-zid="${h(z.id)}" data-day="${d}" style="grid-column:${2 + i};grid-row:${r + 1}" title="${c ? h(c + " – " + K.CODE_NAMES[c]) : "Kürzel eintragen"}">${h(c)}</div>`;
      }
    }
    // Abwesenheit, Schule, Teilzeit-frei, Feiertag: farbig über beiden Zeilen (zusammenhängende Tage als ein Block)
    let run = null;
    const flush = () => {
      if (!run) return;
      const one = run.e === run.s;
      const rec = run.aid ? K.get("abwesenheiten", run.aid) : null;
      const pat = run.pat && editable() ? run.typ : "";
      const hl = pat || rec && editable() && rec.von >= days[0], hr = pat || rec && editable() && rec.bis <= days[last];
      html += `<button type="button" class="k-st ${run.typ} ${one ? "one" : ""} ${run.s % 5 === 0 ? "wk" : ""}" data-kid="${h(k.id)}" data-day="${days[run.s]}" data-end="${days[run.e]}" ${run.aid ? `data-aid="${h(run.aid)}"` : ""} ${pat ? `data-pat="${pat}"` : ""} style="grid-column:${2 + run.s} / ${3 + run.e};grid-row:${r} / span 2" title="${h(k.name)}: ${h(run.title)}">${hl ? '<span class="g-h l" data-h="start" aria-hidden="true"></span>' : ""}<span class="s">${h(ABW_ONE[run.typ] || "")}</span>${hr ? '<span class="g-h r" data-h="end" aria-hidden="true"></span>' : ""}</button>`;
      run = null;
    };
    days.forEach((d, i) => {
      const info = K.dayInfo(k, d);
      const key = info ? (info.rec ? "a:" + info.rec.id : info.typ) : null;
      if (run && (key !== run.key || i % 5 === 0 && run.typ === "feiertag")) flush();
      if (!info) return;
      if (!run) run = { key, typ: info.typ, s: i, e: i, aid: info.rec ? info.rec.id : "", pat: info.pattern && ["schule", "frei"].includes(info.typ), title: info.rec ? `${ABW_LABEL[info.typ]} ${shortDate(info.rec.von)}–${shortDate(info.rec.bis)}${info.rec.notiz ? " · " + info.rec.notiz : ""}` : info.typ === "feiertag" ? info.name : ABW_LABEL[info.typ] + (info.pattern ? " (regelmäßig)" : "") };
      else run.e = i;
    });
    flush();
  });
  g.innerHTML = html;
  app.appendChild(card);
  flashBv = null;
  flowLabels(g);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => flowLabels(g));

  // Klicks
  // wie BauMon: Linksklick auf ein freies Feld = neue Zuteilung, Rechtsklick (Handy: lange halten) = Krank/Urlaub …
  U.$$(".k-bg", g).forEach((c) => { c.onclick = () => { if (dragJustEnded || menuJustClosed()) return; if (editable()) openZut(null, { kId: c.dataset.kid, von: c.dataset.day, bis: c.dataset.day }); }; }); // nur der angeklickte Tag
  if (editable()) g.addEventListener("contextmenu", (ev) => {
    if (rselJust || rselActive()) { ev.preventDefault(); return; } // Maus: Menü öffnet beim Loslassen (siehe enableRightSelect)
    const el = ev.target.closest(".k-bg, .k-bar, .k-code, .k-st");
    if (!el) return;
    ev.preventDefault();
    let kId = el.dataset.kid, day = el.dataset.day;
    if (el.dataset.zid) { const z = K.get("zuteilungen", el.dataset.zid); kId = z && z.kId; }
    if (el.classList.contains("k-bar") || el.classList.contains("k-st")) day = dayAt(el, ev.clientX, days);
    if (kId && day) dayMenu(ev.clientX, ev.clientY, kId, day);
  });
  U.$$(".k-bar", g).forEach((b) => { b.onclick = () => { if (dragJustEnded || menuJustClosed()) return; openZut(K.get("zuteilungen", b.dataset.zid)); }; });
  U.$$(".k-code", g).forEach((c) => { c.onclick = (ev) => { if (dragJustEnded || menuJustClosed()) return; if (editable()) codeMenu(ev.clientX, ev.clientY, c.dataset.zid, [c.dataset.day]); }; });
  U.$$(".k-st", g).forEach((b) => {
    b.onclick = (ev) => {
      if (dragJustEnded || menuJustClosed()) return;
      if (b.classList.contains("feiertag")) { toast(`${shortDate(b.dataset.day)}: ${holiday(b.dataset.day)}`, "info", 2500); return; }
      if (b.dataset.aid) { openAbw(K.get("abwesenheiten", b.dataset.aid)); return; }
      if (b.dataset.pat) { openAbw(null, { kId: b.dataset.kid, typ: b.dataset.pat, von: b.dataset.day, bis: b.dataset.end, pat: true }); return; }
      if (editable()) dayMenu(ev.clientX, ev.clientY, b.dataset.kid, dayAt(b, ev.clientX, days));
    };
  });
  if (editable()) { enableDrag(g, days); enableRightSelect(g, days); }

  // Scrollposition wiederherstellen (nach einer Änderung) bzw. zum heutigen Tag
  const sc = card.querySelector(".g-scroll");
  stickyHead(g, ".g-corner, .g-month, .g-week, .g-day");
  if (keep) { const k0 = keep; keep = null; requestAnimationFrame(() => { sc.scrollLeft = k0.x; window.scrollTo(0, k0.y); }); }
}
// Tag unter dem Zeiger innerhalb eines mehrtägigen Blocks
function dayAt(el, x, days) {
  const cols = [...document.querySelectorAll(".gantt.kon .g-day")];
  const i = cols.findIndex((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right; });
  return i >= 0 ? days[i] : el.dataset.day;
}

/* ---------- Rechts gedrückt halten und über mehrere Tage ziehen: Abwesenheit für diesen Zeitraum ----------
   (ein Tag: normales Rechtsklick-Menü) */
let rselJust = false, rselActive = () => false;
function enableRightSelect(g, days) {
  let rs = null;
  rselActive = () => !!rs;
  const colAt = (x, cs) => { if (x < cs[0].left) return 0; for (let i = 0; i < cs.length; i++) if (x < cs[i].right) return i; return cs.length - 1; };
  const kidOf = (el) => { if (el.dataset.kid) return el.dataset.kid; const z = el.dataset.zid && K.get("zuteilungen", el.dataset.zid); return z ? z.kId : null; };
  const reset = () => { if (rs && rs.ov) rs.ov.remove(); rs = null; };
  g.addEventListener("pointerdown", (ev) => {
    reset();
    if (ev.pointerType !== "mouse" || ev.button !== 2) return;
    const el = ev.target.closest(".k-bg, .k-bar, .k-code, .k-st");
    const kid = el && kidOf(el);
    const nameEl = kid && g.querySelector(`.k-name[data-kid="${CSS.escape(kid)}"]`);
    if (!nameEl) return;
    const cs = [...g.querySelectorAll(".g-day")].map((c) => c.getBoundingClientRect());
    const a = colAt(ev.clientX, cs);
    rs = { kid, cs, a, b: a, r: parseInt(nameEl.style.gridRowStart, 10), ov: null };
  });
  g.addEventListener("pointermove", (ev) => {
    if (!rs) return;
    const b = colAt(ev.clientX, rs.cs);
    if (b === rs.b) return;
    rs.b = b;
    if (!rs.ov) { rs.ov = U.el(`<div class="k-rsel" aria-hidden="true"></div>`); g.appendChild(rs.ov); }
    const [x, y] = rs.a <= rs.b ? [rs.a, rs.b] : [rs.b, rs.a];
    rs.ov.style.gridColumn = `${2 + x} / ${3 + y}`;
    rs.ov.style.gridRow = `${rs.r} / span 2`;
  });
  g.addEventListener("pointerup", (ev) => {
    if (!rs || ev.button !== 2) return;
    const s = rs; reset();
    // Menü erst beim Loslassen (manche Systeme öffnen das Kontextmenü schon beim Drücken – dann ginge Ziehen nicht)
    rselJust = true; setTimeout(() => { rselJust = false; }, 400);
    if (s.a === s.b) { dayMenu(ev.clientX, ev.clientY, s.kid, days[s.a]); return; } // ein Tag: wie bisher
    const [x, y] = s.a <= s.b ? [s.a, s.b] : [s.b, s.a];
    rangeMenu(ev.clientX, ev.clientY, s.kid, days[x], days[y]);
  });
}
function rangeMenu(x, y, kId, von, bis) {
  const k = K.get("konstrukteure", kId);
  if (!k) return;
  const n = K.weekdays(von, bis).length;
  const types = Object.entries(K.ABW_TYPES).filter(([t]) => (t !== "schule" || k.azubi) && (t !== "frei" || k.teilzeit));
  showMenu(x, y, `<div class="qm-head">${h(k.name)} · ${h(wdName(von))} ${h(shortDate(von))} – ${h(wdName(bis))} ${h(shortDate(bis))} (${n} Tage)</div>
    ${types.map(([t, l]) => `<button type="button" data-q="${t}">${h(l)} – diese Tage</button>`).join("")}
    <button type="button" data-q="range">Abwesenheit mit Zeitraum …</button>`, (q) => {
    if (q === "range") return openAbw(null, { kId, von, bis });
    const ov = K.list("abwesenheiten").find((a) => a.kId === kId && a.typ !== "arbeit" && a.von <= bis && a.bis >= von && !([q, a.typ].includes("krank") && [q, a.typ].includes("urlaub")));
    if (ov) { toast(`Überschneidet sich mit ${K.ABW_TYPES[ov.typ]} ${shortDate(ov.von)}–${shortDate(ov.bis)} – bitte über „Abwesenheit mit Zeitraum …“ anpassen.`, "warn", 5000); return; }
    absChange([kId], () => K.put("abwesenheiten", { kId, typ: q, von, bis, notiz: "" }));
    toast(`${k.name}: ${K.ABW_TYPES[q]} ${shortDate(von)}–${shortDate(bis)}`, "info", 2500);
    changed();
  });
}

/* ---------- Schnellmenüs ---------- */
// Klick, mit dem ein offenes Menü geschlossen wurde, öffnet nicht gleich etwas Neues
let swallow = false, swallowTimer = 0;
const menuJustClosed = () => { if (!swallow) return false; swallow = false; return true; };
function showMenu(x, y, html, onPick) {
  document.querySelector(".quick-menu")?.remove();
  const menu = U.el(`<div class="quick-menu kon-menu" role="menu">${html}</div>`);
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
  const close = () => {
    menu.remove(); document.removeEventListener("pointerdown", outside, true); window.removeEventListener("scroll", close, true);
    // Menü zu (auch abgebrochen) -> markierte Tage nicht mehr hervorheben
    document.querySelectorAll(".k-code.sel, .k-bg.sel").forEach((c) => c.classList.remove("sel"));
  };
  // Klick/Tippen daneben schließt nur das Menü – es öffnet nicht gleich das nächste
  const outside = (ev) => {
    if (!menu.isConnected) { close(); return; } // schon anders geschlossen (z. B. Esc): nur aufräumen
    if (!menu.contains(ev.target)) { swallow = true; clearTimeout(swallowTimer); swallowTimer = setTimeout(() => { swallow = false; }, 700); close(); }
  };
  setTimeout(() => { document.addEventListener("pointerdown", outside, true); window.addEventListener("scroll", close, true); }, 0);
  U.$$("[data-q]", menu).forEach((b) => { b.onclick = () => { close(); onPick(b.dataset.q); }; });
}
// Abwesenheit ändern und die BV der betroffenen Personen anpassen (Dauer in Arbeitstagen bleibt)
function absChange(kIds, fn) {
  const ids = [...new Set(kIds.filter(Boolean))];
  const snaps = ids.map((id) => [id, K.snapshot(id)]);
  const r = fn();
  K.settle();
  let n = 0;
  for (const [id, sn] of snaps) n += K.reflow(id, sn);
  if (n) { K.settle(); toast(`${n} BV angepasst (Dauer in Arbeitstagen bleibt).`, "info", 3000); }
  return r;
}
// Abwesenheit für einen Tag: an einen direkt angrenzenden Eintrag gleicher Art anhängen, sonst neu
function setDayAbsence(k, day, typ) { absChange([k.id], () => setDayAbsence0(k, day, typ)); changed(); }
function setDayAbsence0(k, day, typ) {
  const isAbs = (a) => a && a.typ === typ;
  const prev = K.absRec(k.id, K.shiftWeekdays(day, -1)), next = K.absRec(k.id, K.shiftWeekdays(day, 1));
  if (isAbs(prev) && isAbs(next) && prev.id !== next.id) { K.put("abwesenheiten", { ...prev, bis: next.bis }); K.remove("abwesenheiten", next.id); }
  else if (isAbs(prev)) K.put("abwesenheiten", { ...prev, bis: day });
  else if (isAbs(next)) K.put("abwesenheiten", { ...next, von: day });
  else K.put("abwesenheiten", { kId: k.id, typ, von: day, bis: day, notiz: "" });
  toast(`${k.name}: ${K.ABW_TYPES[typ]} am ${longDate(day)}`, "info", 2500);
}
// Abwesenheit löschen; bei Schule bleiben die regelmäßigen Schultage in diesem Zeitraum ebenfalls frei
function delAbw(a) {
  const k = K.get("konstrukteure", a.kId);
  absChange([a.kId], () => { K.remove("abwesenheiten", a.id); K.keepPatternFree(k, a.typ, a.von, a.bis); });
}
function absenceItems(k, day) {
  const info = K.dayInfo(k, day);
  const arb = K.arbeitRec(k.id, day);
  if (info && info.rec) return `<button type="button" data-q="edit">${K.ABW_TYPES[info.typ]} ${h(shortDate(info.rec.von))}–${h(shortDate(info.rec.bis))} bearbeiten …</button>
    <button type="button" data-q="del" class="qm-danger">${K.ABW_TYPES[info.typ]} löschen</button>
    ${info.typ === "urlaub" ? `<button type="button" data-q="krank">Krank – dieser Tag (statt Urlaub)</button>` : ""}`;
  return `${info && info.pattern ? `<button type="button" data-q="arbeit">Arbeitstag (Ausnahme)</button>` : ""}
    ${arb ? `<button type="button" data-q="arbeit-weg">Ausnahme „Arbeitstag“ entfernen</button>` : ""}
    <button type="button" data-q="krank">Krank – dieser Tag</button>
    <button type="button" data-q="urlaub">Urlaub – dieser Tag</button>
    <button type="button" data-q="ausgleich">Ausgleich – dieser Tag</button>
    <button type="button" data-q="schulung">Schulung – dieser Tag</button>
    ${k.azubi ? `<button type="button" data-q="schule">Schule – dieser Tag</button>` : ""}
    ${k.teilzeit ? `<button type="button" data-q="frei">Frei (Teilzeit) – dieser Tag</button>` : ""}
    <button type="button" data-q="range">Abwesenheit mit Zeitraum …</button>`;
}
function absencePick(q, k, day) {
  const info = K.dayInfo(k, day);
  if (q === "edit") return openAbw(info.rec);
  if (q === "del") { if (!confirm(`${K.ABW_TYPES[info.typ]} von ${k.name} (${shortDate(info.rec.von)}–${shortDate(info.rec.bis)}) löschen?`)) return; delAbw(info.rec); changed(); return; }
  if (q === "range") return openAbw(null, { kId: k.id, von: day, bis: day });
  if (q === "arbeit") { absChange([k.id], () => K.put("abwesenheiten", { kId: k.id, typ: "arbeit", von: day, bis: day, notiz: "" })); changed(); return; }
  if (q === "arbeit-weg") { const a = K.arbeitRec(k.id, day); if (a) absChange([k.id], () => K.remove("abwesenheiten", a.id)); changed(); return; }
  if (K.ABW_TYPES[q]) setDayAbsence(k, day, q);
}
function dayMenu(x, y, kId, day) {
  const k = K.get("konstrukteure", kId);
  if (!k || !day) return;
  const info = K.dayInfo(k, day);
  if (info && info.typ === "feiertag") { toast(`${shortDate(day)}: ${info.name}`, "info", 2500); return; }
  showMenu(x, y, `<div class="qm-head">${h(k.name)} · ${h(wdName(day))} ${h(shortDate(day))}</div>
    ${absenceItems(k, day)}`, (q) => {
    absencePick(q, k, day);
  });
}
// Kürzel für einen oder mehrere Tage eines Balkens
function codeMenu(x, y, zid, ds) {
  const z = K.get("zuteilungen", zid);
  if (!z) return;
  const k = K.get("konstrukteure", z.kId);
  const sets = K.artOf(z) === "stahl" ? [["", K.STAHL]] : K.artOf(z) === "roh" ? [["", K.ROH]] : [["Stahlbau", K.STAHL], ["Rohbau", K.ROH]];
  const cur = ds.length === 1 ? (z.codes || {})[ds[0]] || "" : "";
  const when = ds.length === 1 ? `${wdName(ds[0])} ${shortDate(ds[0])}` : `${shortDate(ds[0])}–${shortDate(ds[ds.length - 1])} (${ds.length} Tage)`;
  const any = ds.some((d) => (z.codes || {})[d]);
  showMenu(x, y, `<div class="qm-head">${h(K.bvLabel(z))} · ${h(when)}</div>
    ${sets.map(([title, cs]) => `${title ? `<div class="qm-sub">${title}</div>` : ""}<div class="qm-codes">${cs.map((c) => `<button type="button" data-q="c:${c}" class="${c === cur ? "on" : ""}" title="${h(K.CODE_NAMES[c])}">${c}</button>`).join("")}</div>`).join("")}
    ${any ? `<button type="button" data-q="clear">Kürzel entfernen</button>` : ""}
    <button type="button" data-q="zedit">Zuteilung bearbeiten …</button>`, (q) => { // Krank, Urlaub … per Rechtsklick (wie BauMon)
    if (q === "zedit") return openZut(z);
    if (q === "clear" || q.startsWith("c:")) {
      const codes = { ...(z.codes || {}) };
      for (const d of ds) { if (q === "clear") delete codes[d]; else codes[d] = q.slice(2); }
      K.put("zuteilungen", { ...z, codes });
      changed();
      return;
    }
    absencePick(q, k, ds[0]);
  });
}

/* ---------- Ziehen ----------
   Balken: verschieben bzw. an den Griffen Beginn/Ende ändern (Werktage). Kürzel: über mehrere Tage
   ziehen -> Kürzel für alle auf einmal. Freie Tage einer Person: über mehrere Tage ziehen -> neue Zuteilung
   für diesen Zeitraum. Maus: sofort (ab 4 px); Finger: kurz halten (0,35 s), dann ziehen. */
let dragJustEnded = false;
function enableDrag(g, days) {
  let st = null;
  const colAt = (x) => {
    const cols = st.cols;
    if (x < cols[0].left) return 0;
    for (let i = 0; i < cols.length; i++) if (x < cols[i].right) return i;
    return cols.length - 1;
  };
  const markCodes = () => {
    U.$$(".k-code.sel", g).forEach((c) => c.classList.remove("sel"));
    if (st.kind !== "codes") return;
    const [a, b] = st.a <= st.b ? [st.a, st.b] : [st.b, st.a];
    U.$$(`.k-code[data-zid="${CSS.escape(st.zid)}"]`, g).forEach((c) => { const i = days.indexOf(c.dataset.day); if (i >= a && i <= b) c.classList.add("sel"); });
  };
  // neue Zuteilung: markierte Tage in der Zeile der Person
  const markNew = () => {
    U.$$(".k-bg.sel", g).forEach((c) => c.classList.remove("sel"));
    if (!st || st.kind !== "new") return;
    const [a, b] = st.a <= st.b ? [st.a, st.b] : [st.b, st.a];
    U.$$(`.k-bg[data-kid="${CSS.escape(st.kid)}"]`, g).forEach((c) => { const i = days.indexOf(c.dataset.day); if (i >= a && i <= b) c.classList.add("sel"); });
  };
  const begin = (ev) => {
    st.active = true;
    document.body.classList.add("dragging");
    if (st.touch && navigator.vibrate) { try { navigator.vibrate(15); } catch {} }
    if (st.kind === "codes") markCodes(); else if (st.kind === "new") markNew();
    else {
      st.bar.classList.add("drag");
      if (st.zid) U.$$(`.k-bar[data-zid="${CSS.escape(st.zid)}"]`, g).forEach((x) => { if (x !== st.bar) x.style.visibility = "hidden"; });
    }
  };
  const move = (ev) => {
    if (!st || ev.pointerId !== st.pid) return;
    const dx = ev.clientX - st.x0, dy = ev.clientY - st.y0;
    if (!st.active) {
      if (st.touch) { if (Math.abs(dx) > 8 || Math.abs(dy) > 8) cancel(); return; }
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      begin(ev);
    }
    ev.preventDefault();
    const c = colAt(ev.clientX);
    if (st.kind === "new") { st.b = c; markNew(); return; }
    if (st.kind === "codes") {
      st.b = Math.max(st.s, Math.min(st.e, c));
      markCodes();
      return;
    }
    const delta = c - st.c0;
    let s = st.s, e = st.e;
    if (st.kind === "move") { s += delta; e += delta; }
    else if (st.kind === "start") s = Math.min(st.e, st.s + delta);
    else e = Math.max(st.s, st.e + delta);
    st.delta = delta;
    st.bar.style.gridColumn = `${2 + Math.max(0, s)} / ${3 + Math.min(days.length - 1, e)}`;
    // BV-Balken auch hoch/runter zu einem anderen Konstrukteur
    if (st.kind === "move" && st.rows) {
      const row = st.rows.find((x) => ev.clientY >= x.top && ev.clientY < x.bottom);
      if (row) { st.kid = row.kid; st.bar.style.gridRow = String(row.r); }
    }
    U.$$(`.k-code[data-zid="${CSS.escape(st.zid)}"]`, g).forEach((x) => x.classList.add("ghost"));
  };
  const cancel = () => {
    if (!st) return;
    clearTimeout(st.timer);
    st = null;
    document.body.classList.remove("dragging");
  };
  const end = (ev) => {
    if (!st || ev.pointerId !== st.pid) return;
    const s0 = st;
    clearTimeout(s0.timer);
    st = null;
    document.body.classList.remove("dragging");
    if (!s0.active) return;
    dragJustEnded = true; setTimeout(() => { dragJustEnded = false; }, 50);
    if (s0.kind === "new") {
      U.$$(".k-bg.sel", g).forEach((c) => c.classList.remove("sel"));
      const [a, b] = s0.a <= s0.b ? [s0.a, s0.b] : [s0.b, s0.a];
      if (a === b && s0.touch) dayMenu(ev.clientX, ev.clientY, s0.kid, days[a]); // Finger: lange halten ohne Ziehen = Krank/Urlaub-Menü (wie Rechtsklick)
      else openZut(null, { kId: s0.kid, von: days[a], bis: days[b] }); // Maus: Linksklick (auch lang/leicht verwackelt) = neue Zuteilung
      return;
    }
    if (s0.abw) {
      const a = s0.pat ? { id: null, kId: s0.kid, typ: s0.pat, von: s0.day, bis: s0.end, notiz: "" } : K.get("abwesenheiten", s0.aid);
      const delta = s0.delta || 0;
      if (!a || !delta) { U.render(); return; }
      let von = a.von, bis = a.bis;
      if (s0.kind === "move") { von = K.shiftWeekdays(K.nextWeekday(a.von), delta); bis = K.shiftWeekdays(K.prevWeekday(a.bis), delta); }
      else if (s0.kind === "start") { von = K.shiftWeekdays(K.nextWeekday(a.von), delta); if (von > a.bis) von = K.prevWeekday(a.bis); }
      else { bis = K.shiftWeekdays(K.prevWeekday(a.bis), delta); if (bis < a.von) bis = K.nextWeekday(a.von); }
      const ov = K.list("abwesenheiten").find((x) => x.id !== a.id && x.kId === a.kId && x.typ !== "arbeit" && x.von <= bis && x.bis >= von && !([a.typ, x.typ].includes("krank") && [a.typ, x.typ].includes("urlaub")));
      if (ov) { toast(`Überschneidet sich mit ${K.ABW_TYPES[ov.typ]} ${shortDate(ov.von)}–${shortDate(ov.bis)}.`, "warn", 4000); U.render(); return; }
      const k = K.get("konstrukteure", a.kId);
      absChange([a.kId], () => {
        const { id, ...rest } = a;
        K.put("abwesenheiten", id ? { ...a, von, bis } : { ...rest, von, bis });
        K.keepPatternFree(k, a.typ, a.von, a.bis, von, bis); // alter regelmäßiger Tag (Schule/frei) entfällt
      });
      changed();
      return;
    }
    const z = K.get("zuteilungen", s0.zid);
    if (!z) return;
    if (s0.kind === "codes") {
      const [a, b] = s0.a <= s0.b ? [s0.a, s0.b] : [s0.b, s0.a];
      const k = K.get("konstrukteure", z.kId);
      const ds = days.slice(a, b + 1).filter((d) => !k || !K.dayInfo(k, d));
      if (!ds.length) { U.$$(".k-code.sel", g).forEach((c) => c.classList.remove("sel")); return; }
      codeMenu(ev.clientX, ev.clientY, z.id, ds);
      return;
    }
    const delta = s0.delta || 0;
    const moveTo = s0.kind === "move" && s0.kid && s0.kid !== z.kId ? s0.kid : null;
    if (!delta && !moveTo) { U.render(); return; }
    let next;
    const kOld = K.get("konstrukteure", z.kId), kNew = K.get("konstrukteure", moveTo || z.kId);
    if (s0.kind === "move" && !moveTo) {
      const res = K.planMove(z.id, delta);
      if (res.err) { toast(res.err, "warn", 5000); U.render(); return; }
      if (!res.recs.length) { U.render(); return; }
      for (const r of res.recs) K.put("zuteilungen", r);
      K.settle();
      if (res.recs.length > 1) toast(`${res.recs.length - 1} weitere${res.recs.length > 2 ? "" : "s"} BV mitgeschoben.`, "info", 3000);
      changed();
      return;
    }
    if (s0.kind === "move" && z.von < K.today()) { toast("Dieses BV hat schon begonnen – Verschieben würde die vergangene Planung ändern.", "warn", 5000); U.render(); return; }
    if (s0.kind === "move") {
      const n = Math.max(1, K.workDays(kOld, z.von, z.bis).length);
      const nd = K.layoutDays(kNew, K.shiftWeekdays(z.von, delta), n);
      next = { ...z, kId: kNew ? kNew.id : z.kId, von: nd[0], bis: nd[nd.length - 1], codes: K.remapCodes(kOld, z, nd) };
    } else if (s0.kind === "start") {
      let v = K.nextWork(kOld, K.shiftWeekdays(z.von, delta));
      if (v > z.bis) v = K.prevWork(kOld, z.bis);
      next = { ...z, von: v };
    } else {
      let b = K.prevWork(kOld, K.shiftWeekdays(z.bis, delta));
      if (b < z.von) b = K.nextWork(kOld, z.von);
      next = { ...z, bis: b };
    }
    saveZut(next, z) || U.render();
  };
  g.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    const hd = ev.target.closest(".g-h");
    const bar = ev.target.closest(".k-bar");
    const code = ev.target.closest(".k-code");
    const ab = !bar && !code && ev.target.closest(".k-st[data-aid], .k-st[data-pat]");
    if (ab) {
      const cols = [...g.querySelectorAll(".g-day")].map((c) => c.getBoundingClientRect());
      st = { pid: ev.pointerId, x0: ev.clientX, y0: ev.clientY, touch: ev.pointerType !== "mouse", active: false, abw: true, aid: ab.dataset.aid, pat: ab.dataset.pat || "", kid: ab.dataset.kid, day: ab.dataset.day, end: ab.dataset.end, bar: ab, cols,
        kind: hd ? hd.dataset.h : "move", s: days.indexOf(ab.dataset.day), e: days.indexOf(ab.dataset.end) };
      st.c0 = colAt(ev.clientX);
      if (st.touch) st.timer = setTimeout(() => { if (st && !st.active) begin(ev); }, 350);
      // Maus: auch an den Griffen erst ab 4 px Bewegung ziehen – ein Klick öffnet den Eintrag
      return;
    }
    const bg = !bar && !code && ev.target.closest(".k-bg");
    if (bg) {
      const cols = [...g.querySelectorAll(".g-day")].map((c) => c.getBoundingClientRect());
      st = { pid: ev.pointerId, x0: ev.clientX, y0: ev.clientY, touch: ev.pointerType !== "mouse", active: false, kind: "new", kid: bg.dataset.kid, cols };
      st.a = st.b = st.c0 = colAt(ev.clientX);
      if (st.touch) st.timer = setTimeout(() => { if (st && !st.active) begin(ev); }, 350);
      else ev.preventDefault(); // kein Markieren von Text beim Ziehen
      return;
    }
    if (!bar && !code) return;
    const zid = (bar || code).dataset.zid;
    const z = K.get("zuteilungen", zid);
    if (!z) return;
    const cols = [...g.querySelectorAll(".g-day")].map((c) => c.getBoundingClientRect());
    const barEl = bar || g.querySelector(`.k-bar[data-zid="${CSS.escape(zid)}"]`);
    st = { pid: ev.pointerId, x0: ev.clientX, y0: ev.clientY, touch: ev.pointerType !== "mouse", active: false, zid, bar: barEl, cols,
      kind: code ? "codes" : hd ? hd.dataset.h : "move", s: Number(barEl.dataset.s), e: Number(barEl.dataset.e) };
    if (st.kind === "move") st.rows = U.$$(".k-name", g).map((n) => { const r = n.getBoundingClientRect(); return { kid: n.dataset.kid, top: r.top, bottom: r.bottom, r: parseInt(n.style.gridRowStart, 10) }; });
    st.c0 = colAt(ev.clientX);
    st.a = st.b = st.c0;
    if (st.touch) st.timer = setTimeout(() => { if (st && !st.active) begin(ev); }, 350);
    // Maus: auch an den Griffen erst ab 4 px Bewegung ziehen – ein Klick öffnet den Eintrag
  });
  g.addEventListener("pointermove", move);
  g.addEventListener("pointerup", end);
  g.addEventListener("pointercancel", () => cancel());
  // Finger: während des Ziehens nicht scrollen
  g.addEventListener("touchmove", (ev) => { if (st && st.active) ev.preventDefault(); }, { passive: false });
  g.addEventListener("contextmenu", (ev) => { if (st) ev.preventDefault(); });
}

/* =========================================================
   Dialoge
========================================================= */
function personSelect(cur, cls = "f-k") {
  return `<select class="${cls}"><option value="">– bitte wählen –</option>${K.sortedKonstrukteure().map((k) => `<option value="${h(k.id)}" ${k.id === cur ? "selected" : ""}>${h(k.name)}${k.azubi ? " (Azubi)" : ""}</option>`).join("")}</select>`;
}
// Speichern einer Zuteilung mit Prüfung auf Überschneidung (ein BV je Person und Tag)
// Speichern einer Zuteilung:
//  - Beginn/Ende nur an Arbeitstagen der Person (Wochenende, Feiertag, Abwesenheit, Schule, Teilzeit-frei werden übersprungen)
//  - nachfolgende BV derselben Person, auf die das BV trifft, werden mitgeschoben (Kette) und behalten ihre Dauer in Arbeitstagen
//  - Überschneidung mit einem davor liegenden BV: Abfrage, das andere wird gekürzt
function saveZut(rec, orig = null) {
  const k = K.get("konstrukteure", rec.kId);
  const von = K.nextWork(k, rec.von), bis = K.prevWork(k, rec.bis);
  if (bis < von) { toast(`${k ? k.name : "Die Person"} hat in diesem Zeitraum keinen Arbeitstag.`, "warn", 4000); return false; }
  const next = { ...rec, von, bis };
  const codes = {};
  for (const [d, c] of Object.entries(next.codes || {})) if (d >= von && d <= bis && K.isWorkday(k, d)) codes[d] = c;
  next.codes = codes;
  const others = K.list("zuteilungen").filter((o) => o.kId === next.kId && o.id !== next.id).sort((a, b) => a.von.localeCompare(b.von) || a.id.localeCompare(b.id));
  // „Nachfolger“: lagen bisher hinter diesem BV (bzw. beginnen nicht vor dem neuen)
  const pivot = orig && orig.kId === next.kId ? orig.von : von;
  const followers = others.filter((o) => o.von >= pivot);
  const before = others.filter((o) => o.von < pivot && o.bis >= von && o.von <= bis);
  if (before.length && !confirm(`${k ? k.name : "Die Person"} ist an diesen Tagen schon eingeteilt:\n\n${K.overlapText(before)}\n\nTrotzdem übernehmen?\nDie andere Zuteilung wird an diesen Tagen gekürzt.`)) return false;
  K.put("zuteilungen", next);
  let end = bis, moved = 0;
  for (const o of followers) {
    if (o.von > end) break; // trifft nicht mehr auf -> Rest bleibt
    const n = Math.max(1, K.workDays(k, o.von, o.bis).length);
    const nd = K.layoutDays(k, addDays(end, 1), n);
    K.put("zuteilungen", { ...o, von: nd[0], bis: nd[nd.length - 1], codes: K.remapCodes(k, o, nd) });
    end = nd[nd.length - 1];
    moved++;
  }
  K.settle();
  if (moved) toast(`${moved} folgende${moved > 1 ? "" : "s"} BV mitgeschoben.`, "info", 3000);
  changed();
  return true;
}
export function openZut(z, preset = {}) {
  const isNew = !z;
  const t = K.today();
  const v0 = K.nextWeekday(preset.von || t);
  const cur = z ? { ...z } : { id: null, kId: preset.kId || "", bvNumber: preset.bvNumber || "", baustelle: preset.baustelle || "", von: v0, bis: preset.bis || addDays(mondayOf(v0), 4), text: "", codes: {} };
  const ro = !editable();
  const body = U.el(`<div class="mon-form">
    <label class="field-label">Konstrukteur</label>${personSelect(cur.kId)}</div>`);
  const site = siteField({ bvNumber: cur.bvNumber, baustelle: cur.baustelle }, editable());
  body.appendChild(site.box);
  // Projektleiter des BV: nur Info (geändert wird er an den Grunddaten des BV)
  const plInfo = U.el(`<div class="ter-hint kon-pl"></div>`);
  const showPl = () => {
    const s = site.value(), hit = s.bvNumber && U.findBV ? U.findBV(s.bvNumber) : null;
    plInfo.textContent = hit ? `Projektleiter: ${plName(hit.p) || "nicht hinterlegt"}` : "";
  };
  showPl();
  site.box.addEventListener("sitechange", showPl);
  site.box.querySelector(".site-in").addEventListener("blur", () => setTimeout(showPl, 200));
  site.box.appendChild(plInfo);
  body.appendChild(U.el(`<div><div class="grid2 tight"><div><label class="field-label">von</label><input type="date" class="f-von" value="${h(cur.von)}" /></div>
    <div><label class="field-label">bis</label><input type="date" class="f-bis" value="${h(cur.bis)}" /></div></div>
    <label class="field-label">Abschnitt (optional)</label><input type="text" class="f-text" maxlength="120" value="${h(cur.text || "")}" placeholder="z. B. Halle, Bühne, Carport" />
    <p class="muted small-note">${isNew ? "Der Balken ist zunächst ein weißer Platzhalter. Die Kürzel (M, U, V, D, A, W bzw. F, S, B) werden danach in der Planung je Tag eingetragen." : `Kürzel: ${Object.keys(cur.codes || {}).length ? h(Object.entries(cur.codes).sort().map(([d, c]) => `${shortDate(d)} ${c}`).join(" · ")) : "noch keine (Platzhalter)"}`}</p></div>`));
  if (ro) U.$$("input,select,textarea", body).forEach((x) => { x.disabled = true; });
  const save = () => {
    const kId = body.querySelector(".f-k").value;
    const s = site.value();
    const von = body.querySelector(".f-von").value, bis = body.querySelector(".f-bis").value;
    if (!kId) { toast("Bitte den Konstrukteur wählen.", "warn"); return false; }
    // immer ein vorhandenes BV (wie BauTer und Bühnen) – sonst fehlt die Verknüpfung (BV-Seite, Archivieren, Löschen, Export)
    const hit = s.bvNumber && U.findBV ? U.findBV(s.bvNumber) : null;
    if (!hit) { toast("Bitte das BV aus der Liste wählen oder neu anlegen – eine Zuteilung gehört immer zu einem BV.", "warn", 5000); body.querySelector(".site-in").focus(); return false; }
    if (!von || !bis || bis < von) { toast("Bitte einen gültigen Zeitraum angeben (bis ≥ von).", "warn"); return false; }
    // gleiche Person, anderes Datum: Kürzel bleiben an ihren Tagen (außerhalb entfallen sie)
    return saveZut({ ...cur, kId, bvNumber: s.bvNumber, baustelle: hit.p.title || s.baustelle, von, bis, text: body.querySelector(".f-text").value.trim() }, isNew ? null : z) !== false;
  };
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(isNew ? [] : [{ label: "Löschen", cls: "danger-outline", fn: () => { if (!confirm(`Zuteilung ${K.bvLabel(cur)} löschen?`)) return false; K.remove("zuteilungen", cur.id); changed(); } }]),
    { label: "Abbrechen", fn: () => {} },
    { label: isNew ? "Anlegen" : "Speichern", cls: "primary", fn: () => (save() ? undefined : false) },
  ];
  modal(isNew ? "Neue Zuteilung" : "Zuteilung", body, actions);
}

export function openAbw(a, preset = {}) {
  const isNew = !a;
  const t = K.today();
  const cur = a ? { ...a } : { id: null, kId: preset.kId || "", typ: preset.typ || "urlaub", von: preset.von || t, bis: preset.bis || preset.von || t, notiz: "" };
  const pat = !a && preset.pat; // regelmäßiger Schultag (aus dem Rhythmus) – wird beim Speichern ein normaler Eintrag
  const ro = !editable();
  const body = U.el(`<div class="mon-form">
    <label class="field-label">Person</label>${personSelect(cur.kId)}
    <label class="field-label">Art</label><div class="seg abw-seg" role="group"></div>
    <div class="grid2 tight"><div><label class="field-label">von</label><input type="date" class="f-von" value="${h(cur.von)}" /></div>
    <div><label class="field-label">bis</label><input type="date" class="f-bis" value="${h(cur.bis)}" /></div></div>
    <label class="field-label">Notiz</label><input type="text" class="f-notiz" value="${h(cur.notiz || "")}" placeholder="optional" /></div>`);
  const sel = body.querySelector(".f-k"), seg = body.querySelector(".abw-seg");
  let typ = cur.typ;
  const drawSeg = () => {
    const k = K.get("konstrukteure", sel.value);
    const types = Object.entries(K.ABW_TYPES).filter(([x]) => (x !== "schule" || (k && k.azubi) || typ === "schule") && (x !== "frei" || (k && k.teilzeit) || typ === "frei"));
    if (!types.some(([x]) => x === typ)) typ = "urlaub";
    seg.innerHTML = types.map(([x, l]) => `<button type="button" data-typ="${x}" class="${typ === x ? "on" : ""}" ${x === "ausgleich" ? 'title="Überstundenabbau"' : ""}>${l}</button>`).join("");
    U.$$("[data-typ]", seg).forEach((b) => { b.onclick = () => { typ = b.dataset.typ; drawSeg(); }; });
  };
  sel.onchange = drawSeg;
  drawSeg();
  if (ro) U.$$("input,select,button", body).forEach((x) => { x.disabled = true; });
  const save = () => {
    const kId = sel.value;
    const von = body.querySelector(".f-von").value, bis = body.querySelector(".f-bis").value;
    if (!kId) { toast("Bitte die Person wählen.", "warn"); return false; }
    if (!von || !bis || bis < von) { toast("Bitte einen gültigen Zeitraum angeben (bis ≥ von).", "warn"); return false; }
    const ov = K.list("abwesenheiten").find((x) => x.id !== cur.id && x.kId === kId && x.typ !== "arbeit" && x.von <= bis && x.bis >= von && !([typ, x.typ].includes("krank") && [typ, x.typ].includes("urlaub")));
    if (ov) { toast(`Überschneidet sich mit ${K.ABW_TYPES[ov.typ]} ${shortDate(ov.von)}–${shortDate(ov.bis)}.`, "warn", 5000); return false; }
    absChange([kId, cur.kId], () => {
      const { id, ...rest } = cur;
      K.put("abwesenheiten", id ? { ...cur, kId, typ, von, bis, notiz: body.querySelector(".f-notiz").value.trim() } : { ...rest, kId, typ, von, bis, notiz: body.querySelector(".f-notiz").value.trim() });
      // Schultag verschoben/verkürzt: die alten Tage werden frei (auch regelmäßige Schultage)
      if (pat || !isNew) K.keepPatternFree(K.get("konstrukteure", cur.kId), cur.typ, cur.von, cur.bis, kId === cur.kId && typ === cur.typ ? von : null, kId === cur.kId && typ === cur.typ ? bis : null);
    });
    changed();
  };
  const actions = ro ? [{ label: "Schließen", fn: () => {} }] : [
    ...(isNew && !pat ? [] : [{ label: "Löschen", cls: "danger-outline", fn: () => {
      if (!confirm(pat ? `${cur.typ === "frei" ? "Freier Tag (Teilzeit)" : "Schule"} ${shortDate(cur.von)}${cur.bis !== cur.von ? "–" + shortDate(cur.bis) : ""} entfällt?` : "Eintrag löschen?")) return false;
      if (pat) absChange([cur.kId], () => K.keepPatternFree(K.get("konstrukteure", cur.kId), cur.typ, cur.von, cur.bis)); else delAbw(cur);
      changed();
    } }]),
    { label: "Abbrechen", fn: () => {} },
    { label: isNew ? "Eintragen" : "Speichern", cls: "primary", fn: save },
  ];
  modal(pat ? (cur.typ === "frei" ? "Frei – Teilzeit (regelmäßig)" : "Schule (regelmäßig)") : isNew ? "Abwesenheit eintragen" : "Abwesenheit", body, actions);
}

// Betriebsurlaub: Zeitraum für mehrere Konstrukteure auf einmal (je Person ein normaler Urlaub)
function openBetriebsurlaub() {
  const people = K.sortedKonstrukteure();
  if (!people.length) { toast("Noch keine Konstrukteure angelegt.", "info"); return; }
  const t = K.today();
  const body = U.el(`<div class="mon-form">
    <div class="grid2 tight"><div><label class="field-label">von</label><input type="date" class="f-von" value="${h(t)}" /></div>
    <div><label class="field-label">bis</label><input type="date" class="f-bis" value="${h(t)}" /></div></div>
    <label class="field-label">Für</label>
    <div class="chips bu-chips">${people.map((k) => `<button type="button" class="chip on" data-id="${h(k.id)}">${h(k.name)}</button>`).join("")}</div>
    <p class="muted small-note">Eintragen: Je Person entsteht ein normaler Urlaub, der danach einzeln geändert werden kann. Tage, an denen schon eine Abwesenheit eingetragen ist (z. B. krank), bleiben unverändert.<br>Urlaub entfernen: Jeder Urlaub der gewählten Personen in diesem Zeitraum wird entfernt (z. B. falsch eingetragener Betriebsurlaub). Andere Abwesenheiten bleiben.</p></div>`);
  U.$$(".bu-chips .chip", body).forEach((c) => { c.onclick = () => c.classList.toggle("on"); });
  modal("Betriebsurlaub", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "Urlaub entfernen", cls: "danger-outline", fn: () => {
      const von = body.querySelector(".f-von").value, bis = body.querySelector(".f-bis").value;
      const ids = U.$$(".bu-chips .chip.on", body).map((c) => c.dataset.id);
      if (!von || !bis || bis < von) { toast("Bitte einen gültigen Zeitraum angeben (bis ≥ von).", "warn"); return false; }
      if (!ids.length) { toast("Bitte mindestens eine Person wählen.", "warn"); return false; }
      const hits = K.list("abwesenheiten").filter((a) => a.typ === "urlaub" && ids.includes(a.kId) && a.von <= bis && a.bis >= von);
      if (!hits.length) { toast(`Im Zeitraum ${shortDate(von)}–${shortDate(bis)} ist bei den gewählten Personen kein Urlaub eingetragen.`, "info", 4000); return false; }
      const np = new Set(hits.map((a) => a.kId)).size;
      if (!confirm(`Urlaub vom ${shortDate(von)} bis ${shortDate(bis)} entfernen?\n\n${np} Person(en), ${hits.length} Eintrag/Einträge.\nUrlaub außerhalb dieses Zeitraums bleibt stehen.`)) return false;
      // BV werden wie bei jeder Abwesenheits-Änderung neu gelegt (Dauer in Arbeitstagen bleibt)
      absChange([...new Set(hits.map((a) => a.kId))], () => {
        for (const a of hits) {
          if (a.von < von) K.put("abwesenheiten", { ...a, bis: addDays(von, -1) }); // Teil davor bleibt
          if (a.bis > bis) { const { id, ...rest } = a; K.put("abwesenheiten", { ...rest, von: addDays(bis, 1) }); } // Teil danach bleibt
          if (a.von >= von) K.remove("abwesenheiten", a.id);
        }
      });
      toast(`Urlaub bei ${np} Person(en) entfernt.`, "info", 3000);
      changed();
    } },
    { label: "Eintragen", cls: "primary", fn: () => {
      const von = body.querySelector(".f-von").value, bis = body.querySelector(".f-bis").value;
      const ids = U.$$(".bu-chips .chip.on", body).map((c) => c.dataset.id);
      if (!von || !bis || bis < von) { toast("Bitte einen gültigen Zeitraum angeben (bis ≥ von).", "warn"); return false; }
      if (!ids.length) { toast("Bitte mindestens eine Person wählen.", "warn"); return false; }
      // je Person nur die Tage ohne bestehende Abwesenheit
      let n = 0;
      absChange(ids, () => { for (const kId of ids) {
        let run = null;
        const flush = () => { if (run) { K.put("abwesenheiten", { kId, typ: "urlaub", von: run[0], bis: run[1], notiz: "Betriebsurlaub" }); n++; run = null; } };
        for (let d = von; d <= bis; d = addDays(d, 1)) {
          const a = K.absRec(kId, d);
          if (a && a.typ !== "arbeit") flush();
          else if (run) run[1] = d; else run = [d, d];
        }
        flush();
      } });
      toast(`Betriebsurlaub für ${ids.length} Person(en) eingetragen.`, "info", 3000);
      changed();
    } },
  ]);
}

/* ---------- Rhythmus (Schultage / Teilzeit-freie Tage) ---------- */
const WDN = ["Mo", "Di", "Mi", "Do", "Fr"];
function rhythmEditor(r0) {
  const t = K.today();
  const thisMo = mondayOf(t), nextMo = addDays(thisMo, 7);
  const r = { w2: !!(r0 && r0.w2), a: [...((r0 && r0.a) || [])], b: [...((r0 && r0.b) || [])], ref: (r0 && r0.ref) || thisMo };
  // ist diese Woche Woche A?
  const thisIsA = () => { const w = Math.round((parseDay(thisMo) - parseDay(mondayOf(r.ref))) / (7 * 86400000)); return ((w % 2) + 2) % 2 === 0; };
  const box = U.el(`<div class="rh-box"></div>`);
  const draw = () => {
    const row = (key, label) => `<div class="rh-row"><span class="rh-l">${label}</span>${WDN.map((n, i) => `<button type="button" class="chip ${r[key].includes(i + 1) ? "on" : ""}" data-w="${key}" data-d="${i + 1}">${n}</button>`).join("")}</div>`;
    box.innerHTML = `<div class="seg rh-seg" role="group"><button type="button" data-m="1" class="${!r.w2 ? "on" : ""}">jede Woche</button><button type="button" data-m="2" class="${r.w2 ? "on" : ""}">14-tägig</button></div>
      ${row("a", r.w2 ? "Woche A" : "Tage")}${r.w2 ? row("b", "Woche B") : ""}
      ${r.w2 ? `<button type="button" class="secondary small rh-swap">Woche A ⇄ Woche B tauschen</button>` : ""}
      ${r.w2 ? `<label class="field-label">Woche A ist</label><select class="rh-ref"><option value="this" ${thisIsA() ? "selected" : ""}>diese Woche (KW ${isoWeek(thisMo)})</option><option value="next" ${!thisIsA() ? "selected" : ""}>nächste Woche (KW ${isoWeek(nextMo)})</option></select>` : ""}`;
    U.$$("[data-m]", box).forEach((b) => { b.onclick = () => { r.w2 = b.dataset.m === "2"; draw(); }; });
    U.$$("[data-w]", box).forEach((b) => { b.onclick = () => { const xs = r[b.dataset.w], d = Number(b.dataset.d); const i = xs.indexOf(d); i >= 0 ? xs.splice(i, 1) : xs.push(d); draw(); }; });
    const ref = box.querySelector(".rh-ref");
    if (ref) ref.onchange = () => { r.ref = ref.value === "this" ? thisMo : nextMo; };
    const sw = box.querySelector(".rh-swap");
    if (sw) sw.onclick = () => { const x = r.a; r.a = r.b; r.b = x; draw(); };
  };
  draw();
  return { box, value: () => ({ w2: r.w2, a: r.a.slice().sort(), b: r.w2 ? r.b.slice().sort() : [], ref: r.ref }) };
}

function editPerson(k) {
  const isNew = !k;
  const cur = k ? { ...k } : { name: "", aktiv: true, azubi: false, teilzeit: false, schule: null, frei: null };
  const body = U.el(`<div class="mon-form">
    <label class="field-label">Name</label><input type="text" class="f-name" maxlength="80" value="${h(cur.name)}" autocomplete="off" />
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-azubi" ${cur.azubi ? "checked" : ""} /><span class="switch"></span><span class="t"><b>Azubi</b><small>Kennzeichen A – mit Schultagen</small></span></label>
    <div class="f-schule-box"><label class="field-label">Schultage</label></div>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-tz" ${cur.teilzeit ? "checked" : ""} /><span class="switch"></span><span class="t"><b>Teilzeit</b><small>Kennzeichen T – mit freien Tagen</small></span></label>
    <div class="f-frei-box"><label class="field-label">Freie Tage</label></div>
    ${isNew ? "" : `<div class="f-ab-box"><label class="field-label">Änderung der Schul-/freien Tage gilt ab</label><input type="date" class="f-ab" value="${h(K.today())}" />
      <p class="muted small-note">Bis zum Vortag bleibt die Planung wie bisher (z. B. wenn sich der Rhythmus nach den Ferien verschiebt).</p></div>`}
    <p class="muted small-note">Einzelne Tage lassen sich in der Planung verschieben, verlängern oder löschen – wie eingetragene Abwesenheiten.</p></div>`);
  const sch = rhythmEditor(cur.schule), fr = rhythmEditor(cur.frei);
  body.querySelector(".f-schule-box").appendChild(sch.box);
  body.querySelector(".f-frei-box").appendChild(fr.box);
  const az = body.querySelector(".f-azubi"), tz = body.querySelector(".f-tz");
  const upd = () => { body.querySelector(".f-schule-box").hidden = !az.checked; body.querySelector(".f-frei-box").hidden = !tz.checked; const ab = body.querySelector(".f-ab-box"); if (ab) ab.hidden = !az.checked && !tz.checked; };
  az.onchange = upd; tz.onchange = upd; upd();
  const nameEl = body.querySelector(".f-name");
  const save = () => {
    const name = nameEl.value.trim();
    if (!name) { toast("Bitte einen Namen eingeben.", "warn"); nameEl.focus(); return false; }
    if (K.list("konstrukteure").some((x) => x.id !== cur.id && x.name.toLowerCase() === name.toLowerCase())) { toast(`${name} gibt es schon.`, "warn"); return false; }
    const abEl = body.querySelector(".f-ab"), ab = abEl ? abEl.value : "";
    const rh = isNew ? { schule: sch.value(), frei: fr.value() } : { ...K.withRhythm(cur, "schule", sch.value(), ab), ...K.withRhythm(cur, "frei", fr.value(), ab) };
    K.put("konstrukteure", { ...cur, name, azubi: az.checked, teilzeit: tz.checked, ...rh });
    changed();
  };
  modal(isNew ? "Konstrukteur anlegen" : "Konstrukteur", body, [
    ...(isNew ? [] : [{ label: "Löschen", cls: "danger-outline", fn: () => {
      const u = K.personUsage(cur.id);
      if (!confirm(`${cur.name} löschen?${u.zut ? `\n\n${u.zut} Zuteilung(en)` : ""}${u.abw ? `\n${u.abw} Abwesenheit(en)` : ""}${u.zut || u.abw ? "\nwerden ebenfalls gelöscht." : ""}`)) return false;
      K.removePerson(cur.id); changed();
    } }]),
    { label: "Abbrechen", fn: () => {} },
    { label: isNew ? "Anlegen" : "Speichern", cls: "primary", fn: save },
  ]);
  setTimeout(() => { if (isNew) nameEl.focus(); }, 50);
}

/* =========================================================
   Personal
========================================================= */
export function renderKonPersonal(app) {
  const ro = !editable();
  const t = K.today();
  app.appendChild(U.el(`<div class="page-head"><h1>Personal</h1>${ro ? `<span class="ro-hint">nur Leserecht</span>` : `<button class="primary" id="konPNew" type="button">+ Neu</button>`}</div>`));
  const pn = U.$("#konPNew"); if (pn) pn.onclick = () => editPerson(null);
  // Abwesenheit: Standard die nächsten 14 Tage, optional alle (vergangene nie); Schule/Teilzeit-frei je Person eine Zeile
  const people = K.sortedKonstrukteure(true);
  const isReg = (k, typ) => (typ === "schule" && k.azubi) || (typ === "frei" && k.teilzeit);
  const items = K.list("abwesenheiten").filter((a) => {
    const k = K.get("konstrukteure", a.kId);
    return k && a.typ !== "arbeit" && !(["schule", "frei"].includes(a.typ) && (!konAbwAll || isReg(k, a.typ)));
  }).map((a) => ({ id: a.id, pid: a.kId, typ: a.typ, von: a.von, bis: a.bis, notiz: a.notiz }));
  const regular = [];
  const end = addDays(t, ABW_DAYS - 1);
  for (const k of people) for (const typ of ["schule", "frei"]) {
    if (konAbwAll) {
      if (!isReg(k, typ)) continue;
      const txt = K.rhythmNow(k, typ, t);
      const n = K.list("abwesenheiten").filter((a) => a.kId === k.id && a.typ === typ && a.bis >= t).length;
      if (txt || n) regular.push({ pid: k.id, typ, label: K.ABW_TYPES[typ], text: [txt || "kein Rhythmus", n ? `${n} einzeln geändert` : ""].filter(Boolean).join(" · ") });
      continue;
    }
    // die Tage in den nächsten 14 Tagen, zusammenhängende als „von–bis“
    const runs = [];
    for (let d = t; d <= end; d = addDays(d, 1)) {
      if (!K.isWeekday(d)) continue;
      const info = K.dayInfo(k, d);
      if (!info || info.typ !== typ) continue;
      const L = runs[runs.length - 1];
      if (L && K.shiftWeekdays(L[1], 1) === d) L[1] = d; else runs.push([d, d]);
    }
    if (runs.length) regular.push({ pid: k.id, typ, label: K.ABW_TYPES[typ], first: runs[0][0], text: runs.map(([a, b]) => a === b ? `${wdName(a)} ${shortDate(a)}` : `${wdName(a)} ${shortDate(a)} – ${wdName(b)} ${shortDate(b)}`).join(", ") });
  }
  const aCard = U.el(`<div class="card list-card"><div class="card-head"><h3 class="section-title">Abwesenheit</h3>${ro ? "" : `<div class="row"><button type="button" class="secondary small" id="konAbwNew">+ Abwesenheit</button></div>`}</div>
    ${abwListHtml({ items, regular, t, all: konAbwAll, nameOf: (id) => (K.get("konstrukteure", id) || {}).name || "?", label: (typ) => K.ABW_TYPES[typ] || typ })}</div>`);
  app.appendChild(aCard);
  wireAbwList(aCard, { onRange: (all) => { konAbwAll = all; U.render(); } });
  U.$$("[data-reg]", aCard).forEach((b) => {
    b.onclick = () => {
      const k = K.get("konstrukteure", b.dataset.reg);
      if (konAbwAll && k && !ro) { editPerson(k); return; }
      showWeekOf(b.dataset.first || t);
      U.go({ view: "konplan" });
    };
  });
  const an = aCard.querySelector("#konAbwNew"); if (an) an.onclick = () => openAbw(null);
  U.$$("[data-aid]", aCard).forEach((b) => { b.onclick = () => openAbw(K.get("abwesenheiten", b.dataset.aid)); });
  // Konstrukteure
  const ps = K.sortedKonstrukteure();
  const pCard = U.el(`<div class="card list-card"><div class="card-head"><h3 class="section-title">Konstrukteure (${ps.length})</h3></div>
    ${ps.map((k) => `<button type="button" class="mon-brow" data-kid="${h(k.id)}"><span class="mon-brow-main"><b>${h(k.name)}</b>${k.azubi ? ' <span class="p-badge">A</span>' : ""}${k.teilzeit ? ' <span class="p-badge">T</span>' : ""}</span>
      <span class="muted">${[k.azubi && K.rhythmNow(k, "schule", t) ? "Schule: " + K.rhythmNow(k, "schule", t) : "", k.teilzeit && K.rhythmNow(k, "frei", t) ? "frei: " + K.rhythmNow(k, "frei", t) : ""].filter(Boolean).map(h).join(" · ") || (k.azubi ? "Azubi" : k.teilzeit ? "Teilzeit" : "")}</span></button>`).join("") || `<p class="muted">Noch keine Konstrukteure.</p>`}</div>`);
  app.appendChild(pCard);
  U.$$("[data-kid]", pCard).forEach((b) => { b.onclick = () => { if (ro) return; editPerson(K.get("konstrukteure", b.dataset.kid)); }; });
}

/* =========================================================
   PDF
========================================================= */
function openKonPdf() {
  const cur = mondayOf(K.today());
  const weeks = Array.from({ length: 31 }, (_, i) => addDays(cur, (i - 10) * 7));
  const yr = cur.slice(0, 4);
  const label = (mo) => { const fr = addDays(mo, 4); return `KW ${isoWeek(mo)} · ${shortDate(mo)}–${shortDate(fr)}${fr.slice(0, 4) !== yr ? fr.slice(0, 4) : ""}${mo === cur ? " (aktuell)" : ""}`; };
  const opts = (sel) => weeks.map((mo) => `<option value="${mo}" ${mo === sel ? "selected" : ""}>${h(label(mo))}</option>`).join("");
  const body = U.el(`<div class="mon-form">
    <div class="grid2"><div><label class="field-label">von KW</label><select class="f-from">${opts(cur)}</select></div>
    <div><label class="field-label">bis KW</label><select class="f-to">${opts(addDays(cur, 28))}</select></div></div>
    <p class="muted pdf-range-info"></p></div>`);
  const from = body.querySelector(".f-from"), to = body.querySelector(".f-to"), info = body.querySelector(".pdf-range-info");
  const upd = () => {
    const minTo = addDays(from.value, 14), maxTo = addDays(from.value, 42);
    for (const o of to.options) o.disabled = o.value < minTo || o.value > maxTo;
    if (to.value < minTo) to.value = minTo;
    if (to.value > maxTo) to.value = maxTo;
    const n = Math.round((parseDay(to.value) - parseDay(from.value)) / (7 * 86400000)) + 1;
    info.textContent = `${n} Wochen · DIN A3 quer (3 bis 7 Wochen möglich).`;
    return n;
  };
  from.onchange = upd; to.onchange = upd; upd();
  modal("Planung als PDF", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "PDF erstellen", cls: "primary", fn: () => {
      const n = upd();
      (async () => {
        U.busy("PDF wird erstellt …");
        try {
          const { blob, filename } = await buildKonPdf({ start: from.value, weeks: n });
          U.busy(null);
          const stored = await U.storeKonPdf(blob, filename);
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
   Suche, Karte
========================================================= */
export function searchKon(words) {
  const hit = (s) => { const t = String(s || "").toLowerCase(); return words.every((w) => t.includes(w)); };
  const t = K.today();
  const name = (id) => (K.get("konstrukteure", id) || {}).name || "";
  const byTime = (a, b) => ((a.bis >= t) === (b.bis >= t) ? (a.bis >= t ? a.von.localeCompare(b.von) : b.von.localeCompare(a.von)) : a.bis >= t ? -1 : 1);
  const zs = K.list("zuteilungen").filter((z) => hit(`${K.bvLabel(z)} ${z.text || ""} ${name(z.kId)}`)).sort(byTime);
  return [
    { title: "Konstruktion", items: zs.map((z) => ({ label: K.bvLabel(z) + (z.text ? ` · ${z.text}` : ""), sub: `${name(z.kId)} · ${shortDate(z.von)}–${shortDate(z.bis)}`, tag: z.bis < t ? "vorbei" : z.von <= t ? "läuft" : "", kind: "kzut", id: z.id })) },
    { title: "Konstrukteure", items: K.sortedKonstrukteure().filter((k) => hit(k.name)).map((k) => ({ label: k.name, sub: [k.azubi ? "Azubi" : "", k.teilzeit ? "Teilzeit" : ""].filter(Boolean).join(" · ") || "Konstrukteur", kind: "kperson", id: k.id })) },
  ];
}
function showWeekOf(day, bv) {
  weekOffset = Math.round((parseDay(mondayOf(day)) - parseDay(mondayOf(K.today()))) / (7 * 86400000));
  flashBv = bv || null;
}
export function openKonHit(kind, id) {
  if (kind === "kzut") {
    const z = K.get("zuteilungen", id);
    if (!z) return;
    const t = K.today();
    showWeekOf(z.von <= t && z.bis >= t ? t : z.von, z.bvNumber);
    U.go({ sparte: "kon", view: "konplan", selectedProjectId: null, selectedDocId: null });
  } else if (kind === "kperson") {
    U.go({ sparte: "kon", view: "konpersonal", selectedProjectId: null, selectedDocId: null });
    const k = K.get("konstrukteure", id);
    if (k && editable()) setTimeout(() => editPerson(k), 0);
  }
}
// Karte: BV in BauKon öffnen – laufende/nächste Zuteilung zeigen, sonst neue Zuteilung anlegen
export function openBVinKon(bvNumber, title) {
  const t = K.today();
  const zs = K.list("zuteilungen").filter((z) => z.bvNumber === bvNumber);
  const pick = zs.filter((z) => z.bis >= t).sort((a, b) => a.von.localeCompare(b.von))[0] || zs.sort((a, b) => b.bis.localeCompare(a.bis))[0];
  if (pick) {
    showWeekOf(pick.von <= t ? t : pick.von, bvNumber);
    U.go({ sparte: "kon", view: "konplan", selectedProjectId: null, selectedDocId: null });
    return;
  }
  weekOffset = 0;
  U.go({ sparte: "kon", view: "konplan", selectedProjectId: null, selectedDocId: null });
  if (editable()) setTimeout(() => openZut(null, { bvNumber, baustelle: title || "", von: K.nextWeekday(t) }), 0);
  else toast("Für dieses BV ist keine Konstruktion eingeteilt.", "info", 3500);
}
export function konInfo(bvNumber) {
  const t = K.today();
  const zs = K.list("zuteilungen").filter((z) => z.bvNumber === bvNumber && z.bis >= t);
  if (!zs.length) return null;
  const names = [...new Set(zs.map((z) => (K.get("konstrukteure", z.kId) || {}).name).filter(Boolean))];
  return { text: `Konstruktion: ${names.join(", ")}` };
}
