/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Bautagesbericht – Reiter in BauMon (Recht „BauTag“)
   verwalten (mit BauMon) und lesen: links die BV-Liste, rechts die Berichte des gewählten BV.
   schreiben (Richtmeister): Heute · Fehlt noch · Meine Bauvorhaben – für das Handy gebaut.
========================================================= */
import * as T from "./bautag.js";
import { modal } from "./baumon-ui.js";
import { escapeHtml as h, toast, FOLD_ICO, foldToggle, personName } from "./util.js";
import { captureSignature } from "./signature.js";
import { userName, nameKnown } from "./pl.js";
import { today, addDays, longDate, shortDate, wdName, mondayOf, isoWeek } from "./plan-core.js";
import { findByNumber, S, saveSoon } from "./store.js";
import { geoValid } from "./geo.js";
import { buildTagPdf } from "./bautag-pdf.js";

let U = null;
export function initTagUI(helpers) { U = helpers; T.archive.onLoad(() => U.render()); }

let selKey = "";
let doneOpen = false, doneQ = "";
const yearOpen = {};
let archTried = false;

const ICO_WX = {
  sonnig: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  bewoelkt: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.5A3.3 3.3 0 0 0 7 18z"/></svg>',
  regen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14h10a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6 1.3A3 3 0 0 0 7 14z"/><path d="M9 17l-1 3M13 17l-1 3M17 17l-1 3"/></svg>',
  schnee: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/></svg>',
  leer: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.5A3.3 3.3 0 0 0 7 18z" stroke-dasharray="2 3"/></svg>',
};
const placeOf = (bv) => { const p = bv ? findByNumber(bv) : null; return p ? p.place || "" : ""; };
const bvHead = (x) => `${x.bv ? `<span class="bv-num">${h(x.bv)}</span> ` : ""}${h(x.n || (x.bv ? "" : "Baustelle"))}`;
const dayLabel = (d) => `${wdName(d)} ${shortDate(d)}`;
const nameOf = (mail) => (mail ? userName(mail) : "");
// Verfasser: Name des Kontos, sofern hier bekannt – sonst der beim Abschicken gespeicherte Name (beides „Nachname, V.“)
const byOf = (by, byName) => (by && (nameKnown(by) || !byName) ? nameOf(by) : personName(byName || ""));
/* ---------- Entwurf (nur auf diesem Gerät) ----------
   Das Formular speichert beim Schreiben laufend mit: je BV, Tag und Trupp bzw. je Bericht (Ändern). So geht nichts verloren,
   wenn das Fenster versehentlich geschlossen wird, die Anmeldung abläuft oder das Handy die App neu lädt. Abschicken löscht ihn. */
const DRAFT_AGE = 60 * 864e5, DRAFT_MAX = 30;
function drafts() { const st = S.state; if (!st.tagDrafts || typeof st.tagDrafts !== "object") st.tagDrafts = {}; return st.tagDrafts; }
const slotKey = (k, d, t) => `s:${k}|${d}|${t || ""}`;
const hasDraft = (k, d, t) => !!drafts()[slotKey(k, d, t)];
function dropDraft(key) { const ds = drafts(); if (ds[key]) { delete ds[key]; saveSoon(); } }
function pruneDrafts() {
  const ds = drafts(), now = Date.now();
  const keys = Object.keys(ds).filter((k) => !ds[k] || now - (Number(ds[k].at) || 0) > DRAFT_AGE);
  for (const k of keys) delete ds[k];
  const rest = Object.keys(ds).sort((a, b) => (ds[b].at || 0) - (ds[a].at || 0));
  for (const k of rest.slice(DRAFT_MAX)) delete ds[k];
}
const wxText = (w) => (w && w.w ? `${T.WX[w.w]}${w.t !== null && w.t !== undefined ? ` ${w.t} °C` : ""}${w.wind ? ", Wind" : ""}${w.frost ? ", Frost" : ""}` : "–");

/* ---------- Seite ---------- */
export function renderTag(app) {
  if (!T.canSee()) { app.appendChild(U.el(`<div class="card"><p class="muted">Keine Berechtigung für den Bautagesbericht.</p></div>`)); return; }
  const list = T.canAdmin() || !T.canWrite();
  // ältere Berichte (Archiv) für die vollständige Liste im Hintergrund laden
  if (list && !archTried) { archTried = true; T.archive.loadAll().catch((e) => console.warn("Bautagesbericht Archiv", e)); }
  if (list) renderList(app); else renderRm(app);
}
// Zähler am Reiter: fehlende Berichte (Richtmeister: eigene)
export function tagNoticeCount() {
  try {
    if (!T.canSee()) return 0;
    const t = today(), mine = !T.canAdmin() && T.canWrite(), m = T.me();
    let n = 0;
    for (const x of T.overview()) for (const r of x.rows) if (!r.r && r.s && r.d < t && (!mine || r.s.rm === m)) n++;
    return n;
  } catch { return 0; }
}

function statusText(x) {
  const t = today();
  if (x.status === "voll") return "vollständig";
  if (x.missing) return `${x.missing} Bericht${x.missing > 1 ? "e fehlen" : " fehlt"}`;
  if (x.rows.some((r) => !r.r && r.d === t)) return "heute offen";
  return x.first === t ? "seit heute" : "läuft";
}
const DOT = { laeuft: "o", beendet: "r", voll: "g" };
const LEGEND = `<div class="tg-legend"><span><span class="tg-dot o"></span>läuft</span><span><span class="tg-dot r"></span>beendet</span><span><span class="tg-dot g"></span>vollständig</span></div>`;
const bvRow = (x, sel) => `<button type="button" class="tg-bv ${sel ? "sel" : ""}" data-k="${h(x.k)}"><span class="tg-dot ${DOT[x.status]}"></span><span class="grow"><b>${bvHead(x)}</b><small>${h([placeOf(x.bv), statusText(x)].filter(Boolean).join(" · "))}</small></span></button>`;

/* ---------- Montageleiter / Lesen ---------- */
function renderList(app) {
  const all = T.overview();
  const act = all.filter((x) => !x.done);
  const done = all.filter((x) => x.done);
  if (!all.some((x) => x.k === selKey)) selKey = (act[0] || done[0] || {}).k || "";
  app.appendChild(U.el(`<div class="page-head"><h1>Bautagesbericht</h1></div>`));
  const grid = U.el(`<div class="tg-grid"><div class="tg-side"></div><div class="tg-main"></div></div>`);
  app.appendChild(grid);
  const side = grid.querySelector(".tg-side"), main = grid.querySelector(".tg-main");
  side.appendChild(U.el(`<div class="card tg-list"><h3 class="section-title">Bauvorhaben</h3>${act.map((x) => bvRow(x, x.k === selKey)).join("") || `<p class="muted">Keine laufenden Montagen.</p>`}${LEGEND}</div>`));
  // Abgeschlossen: vollständig und seit mehr als 7 Tagen vorbei – Suche, je Jahr
  if (done.length) {
    const q = doneQ.trim().toLowerCase();
    const hit = (x) => !q || (x.bv + " " + x.n + " " + placeOf(x.bv)).toLowerCase().includes(q);
    const ys = [...new Set(done.map((x) => x.last.slice(0, 4)))].sort().reverse();
    const cur = ys[0];
    const yearHtml = (y) => {
      const xs = done.filter((x) => x.last.slice(0, 4) === y && hit(x));
      if (!xs.length) return "";
      if (y === cur) return `<div class="tg-yr">${h(y)} · ${xs.length}</div>${xs.slice(0, q ? 200 : 20).map((x) => bvRow(x, x.k === selKey)).join("")}${!q && xs.length > 20 ? `<p class="muted small-note">… weitere ${xs.length - 20} – Suche nutzen</p>` : ""}`;
      return `<div class="card fold tg-yfold ${yearOpen[y] || q ? "open" : ""}" data-y="${h(y)}"><button type="button" class="fold-head" aria-expanded="${yearOpen[y] || q ? "true" : "false"}">${FOLD_ICO}<h3>${h(y)}</h3><span class="muted">${xs.length}</span></button><div class="fold-body">${xs.map((x) => bvRow(x, x.k === selKey)).join("")}</div></div>`;
    };
    const card = U.el(`<div class="card fold tg-done ${doneOpen ? "open" : ""}"><button type="button" class="fold-head" aria-expanded="${doneOpen}">${FOLD_ICO}<h3>Abgeschlossen</h3><span class="muted">${done.length}</span></button>
      <div class="fold-body"><input type="text" class="tg-q" placeholder="BV-Nr. oder Name suchen" value="${h(doneQ)}" autocomplete="off"><div class="tg-years">${ys.map(yearHtml).join("") || `<p class="muted">Nichts gefunden.</p>`}</div></div></div>`);
    side.appendChild(card);
    foldToggle(card, (o) => { doneOpen = o; });
    for (const yf of card.querySelectorAll(".tg-yfold")) foldToggle(yf, (o) => { yearOpen[yf.dataset.y] = o; });
    const qi = card.querySelector(".tg-q");
    qi.oninput = () => { doneQ = qi.value; const pos = qi.selectionStart; U.render(); const n = document.querySelector(".tg-q"); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch {} } };
  }
  for (const b of side.querySelectorAll("[data-k]")) b.onclick = () => {
    selKey = b.dataset.k; U.render();
    if (window.innerWidth <= 900) setTimeout(() => { const m = document.querySelector(".tg-main"); if (m) m.scrollIntoView({ behavior: "smooth", block: "start" }); }, 30);
  };
  const x = all.find((s) => s.k === selKey);
  if (x) main.appendChild(siteCard(x));
  else main.appendChild(U.el(`<div class="card"><p class="muted">Sobald in der Montageplanung Personen auf einem BV eingeteilt sind, erscheint es hier.</p></div>`));
}

// Richtmeister an dem Tag abwesend (laut BauMon); Grund nur mit BauMon-Recht, im Auszug ohne Grund
const RA_TXT = { urlaub: "Urlaub", krank: "krank", ausgleich: "Ausgleich", schulung: "Schulung", frei: "nicht eingeteilt" };
const raText = (ra) => (RA_TXT[ra] ? `Richtmeister abwesend (${RA_TXT[ra]})` : "Richtmeister abwesend");
function siteCard(x) {
  const t = today();
  const admin = T.canAdmin();
  const rows = x.rows;
  const verf = (r) => (r.r ? byOf(r.r.by, r.r.byName) : r.s ? `Trupp ${r.s.tn}` : "");
  const tr = (r, i) => {
    if (r.r && r.r.entfallen) return `<tr class="ent" data-i="${i}"><td></td><td>${h(dayLabel(r.d))}</td><td>${h(verf(r))}</td><td></td><td>Tag entfallen: ${h(r.r.entfallen)}${r.r.entText ? ` (${h(r.r.entText)})` : ""}</td><td><span class="tg-st ent">entfallen</span></td></tr>`;
    if (r.r) return `<tr data-i="${i}"><td>${h(x.labels[r.r.id] || "")}</td><td>${h(dayLabel(r.d))}</td><td>${h(verf(r))}</td><td>${r.r.pers || ""}</td><td>${h(r.r.arbeiten)}</td><td><span class="tg-st ok">vorhanden</span></td></tr>`;
    const late = r.d < t;
    // Trupp ohne verknüpften Richtmeister: niemand außer dem Montageleiter kann den Bericht schreiben
    const noRm = !!(r.s && !r.s.rm);
    const ra = r.s && r.s.ra ? ` · ${raText(r.s.ra)}` : "";
    const txt = r.s && hasDraft(x.k, r.d, r.s.t) ? "– Entwurf auf diesem Gerät –" : `– ${late ? "Bericht fehlt" : "heute offen"}${noRm ? " · kein Richtmeister verknüpft" : ra} –`;
    return `<tr class="${late ? "miss" : "open"}" data-i="${i}"><td></td><td>${h(dayLabel(r.d))}</td><td>${h(verf(r))}</td><td>${r.s ? r.s.p : ""}</td><td>${h(txt)}</td><td><span class="tg-st ${late ? "miss" : "open"}">${late ? "fehlt" : "offen"}</span></td></tr>`;
  };
  const range = x.first ? `Montage ${shortDate(x.first)}–${shortDate(x.last)}${x.last.slice(0, 4)}` : "";
  const card = U.el(`<div class="card tg-site"><div class="tg-head"><h3>${bvHead(x)}</h3><span class="grow"></span><div class="row">${admin ? `<button class="primary small" type="button" data-a="new">+ Bericht</button>` : ""}${T.canPdf() ? `<button type="button" class="secondary small g-pdf" data-a="pdf">PDF</button>` : ""}</div></div>
    <div class="muted tg-meta">${h([placeOf(x.bv), range].filter(Boolean).join(" · "))}</div>
    ${rows.length ? `<div class="tg-scroll"><table class="tg-tab"><colgroup><col class="c-nr"><col class="c-d"><col class="c-v"><col class="c-p"><col><col class="c-s"></colgroup>
    <thead><tr><th>Nr.</th><th>Datum</th><th>Verfasser</th><th>Pers.</th><th>Ausgeführte Arbeiten</th><th>Status</th></tr></thead><tbody>${rows.map(tr).join("")}</tbody></table></div>` : `<p class="muted">Noch keine Berichte.</p>`}
    <p class="muted small-note">${admin ? "Zeile antippen: Bericht ansehen, ändern oder löschen – auch abgeschickte." : "Zeile antippen: Bericht ansehen."}</p></div>`);
  for (const trEl of card.querySelectorAll("tr[data-i]")) trEl.onclick = () => {
    const r = rows[Number(trEl.dataset.i)];
    if (r.r) return r.r.entfallen && admin ? openEntfallen(x, null, r.r) : admin ? openForm(x, r.s, r.r) : openView(x, r.r);
    if (r.s && T.canWriteSlot(r.s)) openForm(x, r.s, null);
  };
  const nb = card.querySelector('[data-a="new"]'); if (nb) nb.onclick = () => openForm(x, null, null);
  const pb = card.querySelector('[data-a="pdf"]'); if (pb) pb.onclick = () => openPdfWin(x);
  return card;
}

/* ---------- Richtmeister (schreiben) ---------- */
function renderRm(app) {
  const t = today(), m = T.me();
  const all = T.overview();
  app.appendChild(U.el(`<div class="page-head"><h1>Bautagesbericht</h1></div>`));
  const mineAll = all.map((x) => ({ x, rows: x.rows.filter((r) => r.s && r.s.rm === m) })).filter((o) => o.rows.length);
  if (!mineAll.length) {
    app.appendChild(U.el(`<div class="card"><h3 class="section-title">Heute · ${h(dayLabel(t))}</h3><p class="muted">Kein Einsatz eingeteilt.</p>
      <p class="muted small-note">Erscheint hier nichts, obwohl ein Einsatz geplant ist: In BauMon unter Personal muss beim Richtmeister der Nutzer der App hinterlegt sein.</p></div>`));
    return;
  }
  const line = (o, r, btn) => `<div class="tg-row"><div class="grow"><b>${bvHead(o.x)}</b><small>${h(btn.sub)}</small></div>${btn.html}</div>`;
  // Heute
  const todays = mineAll.flatMap((o) => o.rows.filter((r) => r.d === t).map((r) => ({ o, r })));
  const tc = U.el(`<div class="card"><h3 class="section-title">Heute · ${h(dayLabel(t))}</h3>${todays.map(({ o, r }, i) => line(o, r, {
    sub: [placeOf(o.x.bv), `${r.s.p} Person${r.s.p === 1 ? "" : "en"}`, ...r.s.g].filter(Boolean).join(" · "),
    html: r.r ? `<span class="tg-st ${r.r.entfallen ? "ent" : "ok"}">${r.r.entfallen ? "entfallen" : "abgeschickt"}</span>` : `<button class="primary small" type="button" data-t="${i}">${hasDraft(o.x.k, r.d, r.s.t) ? "Weiterschreiben" : "Bericht schreiben"}</button>` })).join("") || `<p class="muted">Kein Einsatz eingeteilt.</p>`}</div>`);
  app.appendChild(tc);
  for (const b of tc.querySelectorAll("[data-t]")) b.onclick = () => { const { o, r } = todays[Number(b.dataset.t)]; openForm(o.x, r.s, null); };
  // Fehlt noch
  const miss = mineAll.flatMap((o) => o.rows.filter((r) => r.d < t && !r.r).map((r) => ({ o, r }))).sort((a, b) => b.r.d.localeCompare(a.r.d));
  if (miss.length) {
    const mc = U.el(`<div class="card"><h3 class="section-title">Fehlt noch</h3>${miss.map(({ o, r }, i) => line(o, r, { sub: `${dayLabel(r.d)} · Bericht fehlt`, html: `<button class="secondary small" type="button" data-m="${i}">${hasDraft(o.x.k, r.d, r.s.t) ? "Weiterschreiben" : "Schreiben"}</button>` })).join("")}</div>`);
    app.appendChild(mc);
    for (const b of mc.querySelectorAll("[data-m]")) b.onclick = () => { const { o, r } = miss[Number(b.dataset.m)]; openForm(o.x, r.s, null); };
  }
  // Meine Bauvorhaben: eigene Einsätze; vollständig -> noch 7 Tage sichtbar
  const lim = addDays(t, -T.DONE_DAYS);
  const mine = mineAll.filter((o) => { const last = o.rows.reduce((a, r) => (r.d > a ? r.d : a), ""); return o.rows.some((r) => !r.r) || last >= lim; });
  const cnt = (o) => o.x.reps.filter((r) => !r.entfallen).length;
  const lastRep = (o) => o.x.reps.reduce((a, r) => (r.day > a ? r.day : a), "");
  const bc = U.el(`<div class="card"><h3 class="section-title">Meine Bauvorhaben</h3>${mine.map((o, i) => `<button type="button" class="tg-row tg-rowbtn" data-b="${i}"><span class="grow"><b>${bvHead(o.x)}</b><small>${cnt(o)} Bericht${cnt(o) === 1 ? "" : "e"}${lastRep(o) ? ` · zuletzt ${h(dayLabel(lastRep(o)))}` : ""}</small></span><span class="muted">›</span></button>`).join("") || `<p class="muted">Keine.</p>`}
    <p class="muted small-note">Eigene Einsätze · vollständige BV noch ${T.DONE_DAYS} Tage sichtbar</p></div>`);
  app.appendChild(bc);
  for (const b of bc.querySelectorAll("[data-b]")) b.onclick = () => openSiteList(mine[Number(b.dataset.b)].x);
}
// Berichte eines BV (Richtmeister: ansehen; eigene offene Tage schreiben)
function openSiteList(x) {
  const t = today();
  const body = U.el(`<div class="tg-sitelist">${x.rows.slice().reverse().map((r, i) => {
    const k = x.rows.length - 1 - i;
    const st = r.r ? (r.r.entfallen ? `<span class="tg-st ent">entfallen</span>` : `<span class="tg-st ok">vorhanden</span>`) : `<span class="tg-st ${r.d < t ? "miss" : "open"}">${r.d < t ? "fehlt" : "offen"}</span>`;
    const who = r.r ? byOf(r.r.by, r.r.byName) : r.s ? `Trupp ${r.s.tn}` : "";
    return `<button type="button" class="tg-row tg-rowbtn" data-i="${k}"><span class="grow"><b>${r.r && x.labels[r.r.id] ? "Nr. " + h(x.labels[r.r.id]) + " · " : ""}${h(dayLabel(r.d))}</b><small>${h(who)}</small></span>${st}</button>`;
  }).join("") || `<p class="muted">Noch keine Berichte.</p>`}</div>`);
  const dlg = modal(T.siteLabel({ bvNumber: x.bv, baustelle: x.n }), body, [{ label: "Schließen", fn: () => {} }]);
  for (const b of body.querySelectorAll("[data-i]")) b.onclick = () => {
    const r = x.rows[Number(b.dataset.i)];
    if (r.r) { openView(x, r.r); return; }
    if (r.s && T.canWriteSlot(r.s)) { dlg.close(); openForm(x, r.s, null); }
  };
}

/* ---------- Wetter (Deutscher Wetterdienst über Bright Sky) ----------
   Ort: Kartenposition des BV, sonst (nur heute) der Standort des Handys. Vormittag 7–12 Uhr, Nachmittag 12–17 Uhr. */
const wxCache = new Map();
function coordsOf(x, day) {
  const p = x.bv ? findByNumber(x.bv) : null;
  if (p && geoValid(p)) return Promise.resolve({ lat: p.geo.lat, lon: p.geo.lon });
  if (day !== today() || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((res) => navigator.geolocation.getCurrentPosition((pos) => res({ lat: pos.coords.latitude, lon: pos.coords.longitude }), () => res(null), { timeout: 8000, maximumAge: 600000 }));
}
export function wxFromHours(hours) {
  const part = (a, b) => {
    const hs = hours.filter((x) => { const hr = Number(String(x.timestamp || "").slice(11, 13)); return hr >= a && hr < b; });
    if (!hs.length) return null;
    const temps = hs.map((x) => Number(x.temperature)).filter(Number.isFinite);
    const cond = hs.map((x) => String(x.condition || ""));
    const rain = hs.reduce((s, x) => s + (Number(x.precipitation) || 0), 0);
    const cloud = hs.map((x) => Number(x.cloud_cover)).filter(Number.isFinite);
    const gust = Math.max(0, ...hs.map((x) => Number(x.wind_gust_speed ?? x.wind_speed) || 0));
    const w = cond.some((c) => c === "snow" || c === "sleet") ? "schnee"
      : rain >= 0.5 || cond.some((c) => c === "rain" || c === "thunderstorm" || c === "hail") ? "regen"
      : (cloud.length ? cloud.reduce((s, c) => s + c, 0) / cloud.length : 0) >= 60 ? "bewoelkt" : "sonnig";
    return { w, t: temps.length ? Math.round(temps.reduce((s, v) => s + v, 0) / temps.length) : null, wind: gust >= 39, frost: temps.length ? Math.min(...temps) <= 0 : false, hand: false };
  };
  return { vm: part(7, 12), nm: part(12, 17) };
}
async function fetchWx(x, day) {
  const c = await coordsOf(x, day);
  if (!c) return null;
  const key = `${c.lat.toFixed(2)},${c.lon.toFixed(2)},${day}`;
  if (wxCache.has(key)) return wxCache.get(key);
  const url = `https://api.brightsky.dev/weather?lat=${c.lat.toFixed(3)}&lon=${c.lon.toFixed(3)}&date=${day}&last_date=${addDays(day, 1)}&tz=Europe/Berlin`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Wetterdienst " + res.status);
  const j = await res.json();
  const out = wxFromHours(Array.isArray(j.weather) ? j.weather.filter((w) => String(w.timestamp || "").startsWith(day)) : []);
  wxCache.set(key, out);
  return out;
}
const wbHtml = (label, w, state) => `<span class="tg-wl">${label}</span><span class="tg-wi">${ICO_WX[w && w.w ? w.w : "leer"]}</span><b>${w && w.w ? h(T.WX[w.w]) : state === "load" ? "wird geladen …" : "–"}</b><span class="tg-wt">${w && w.t !== null && w.t !== undefined ? `${w.t} °C` : "&nbsp;"}</span><small>${w ? [w.wind ? "Wind" : "", w.frost ? "Frost" : ""].filter(Boolean).join(" · ") || "&nbsp;" : "&nbsp;"}</small>`;
// Wetter eines Tagesabschnitts von Hand ändern
function editWx(label, w0, onOk) {
  const w = { w: "", t: null, wind: false, frost: false, ...(w0 || {}) };
  const body = U.el(`<div class="mon-form tg-wxedit"><label class="field-label">${h(label)}</label>
    <div class="chips tg-wxc">${Object.entries(T.WX).map(([k, l]) => `<button type="button" class="chip" data-w="${k}"><span class="tg-ci">${ICO_WX[k]}</span>${h(l)}</button>`).join("")}</div>
    <label class="field-label">Temperatur</label><div class="tg-cnt"><button class="secondary" type="button" data-d="-1">−</button><b class="tg-tv"></b><button class="secondary" type="button" data-d="1">+</button></div>
    <div class="chips" style="margin-top:10px"><button type="button" class="chip" data-f="wind">Wind</button><button type="button" class="chip" data-f="frost">Frost</button></div></div>`);
  const draw = () => {
    for (const b of body.querySelectorAll("[data-w]")) b.classList.toggle("on", b.dataset.w === w.w);
    for (const b of body.querySelectorAll("[data-f]")) b.classList.toggle("on", !!w[b.dataset.f]);
    body.querySelector(".tg-tv").textContent = w.t === null ? "– °C" : `${w.t} °C`;
  };
  for (const b of body.querySelectorAll("[data-w]")) b.onclick = () => { w.w = b.dataset.w; draw(); };
  for (const b of body.querySelectorAll("[data-f]")) b.onclick = () => { w[b.dataset.f] = !w[b.dataset.f]; draw(); };
  for (const b of body.querySelectorAll("[data-d]")) b.onclick = () => { w.t = Math.max(-40, Math.min(50, (w.t === null ? 10 : w.t) + Number(b.dataset.d))); draw(); };
  draw();
  modal("Wetter", body, [{ label: "Abbrechen", fn: () => {} }, { label: "Übernehmen", cls: "primary", fn: () => { onOk({ ...w, hand: true }); } }]);
}

/* ---------- Unterschrift verkleinern (Datei bleibt klein) ---------- */
function shrinkSig(dataUrl) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, 320 / img.width, 110 / img.height);
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL("image/png"));
    };
    img.onerror = () => res(dataUrl);
    img.src = dataUrl;
  });
}

/* ---------- Bericht schreiben / ändern ---------- */
function openForm(x, slot, rep) {
  const admin = T.canAdmin();
  if (rep && !admin) { openView(x, rep); return; }
  if (!rep && slot && !T.canWriteSlot(slot)) return;
  if (!rep && !slot && !admin) return;
  const t = today();
  // „+ Bericht“ (Montageleiter): Tag und Trupp wählen – vorbelegt mit dem ersten fehlenden Tag
  const free = !rep && !slot;
  const slotsOn = (d) => x.slots.filter((s) => s.d === d);
  let day = rep ? rep.day : slot ? slot.d : ((x.rows.find((r) => !r.r && r.s) || {}).d || t);
  let sl = slot || (rep ? x.slots.find((s) => s.d === rep.day && s.t === rep.truppId) || null : free ? (slotsOn(day).find((s) => !x.rows.some((r) => r.s === s && r.r)) || slotsOn(day)[0] || null) : null);
  const v = {
    vm: rep && rep.vm ? { ...rep.vm } : null, nm: rep && rep.nm ? { ...rep.nm } : null,
    pers: rep ? rep.pers : sl ? sl.p : 1,
    geraete: rep ? rep.geraete.slice() : sl ? sl.g.slice() : [],
    sig: rep ? rep.sig : "",
  };
  const gOpts = () => [...new Set([...(sl ? sl.g : []), ...v.geraete])];
  const nrPrev = () => (rep && !rep.entfallen ? x.labels[rep.id] || "" : T.previewNr(x.k, day, rep ? rep.id : ""));
  const sub = () => [longDate(day), nrPrev() ? `Bericht Nr. ${nrPrev()}` : "", sl ? `Trupp ${sl.tn}` : rep && rep.truppName ? `Trupp ${rep.truppName}` : ""].filter(Boolean).join(" · ");
  const body = U.el(`<div class="mon-form tg-form">
    <div class="tg-title"><b>${bvHead(x)}</b></div><div class="tg-sub"></div><div class="muted small-note tg-draft" hidden></div>
    ${free ? `<div class="grid2"><div><label class="field-label">Tag</label><input type="date" class="tg-day" value="${h(day)}" max="${h(t)}"></div><div><label class="field-label">Trupp</label><select class="tg-tr"></select></div></div>` : ""}
    <label class="field-label">Wetter</label>
    <div class="tg-wx2"><button type="button" class="tg-wb" data-p="vm"></button><button type="button" class="tg-wb" data-p="nm"></button></div>
    <div class="muted small-note tg-wxsrc">&nbsp;</div>
    <label class="field-label">Anzahl Mitarbeiter</label>
    <div class="tg-cnt"><button class="secondary" type="button" data-pd="-1">−</button><b class="tg-pv"></b><button class="secondary" type="button" data-pd="1">+</button><span class="muted small-note tg-pp"></span></div>
    <label class="field-label">Arbeitsgeräte</label>
    <div class="chips tg-gc"></div>
    <input type="text" class="tg-gt" placeholder="weitere (optional)" value="${h(rep ? rep.geraeteText : "")}" maxlength="300" style="margin-top:6px">
    <label class="field-label">Ausgeführte Arbeiten</label><textarea class="tg-arb" maxlength="4000">${h(rep ? rep.arbeiten : "")}</textarea>
    <label class="field-label">Besondere Vorkommnisse</label><textarea class="tg-vor" maxlength="4000" placeholder="optional">${h(rep ? rep.vorkommnisse : "")}</textarea>
    <label class="field-label">Unterschrift Montage</label><button type="button" class="tg-sig"></button>
    ${!rep ? `<button class="secondary tg-entbtn" type="button">Tag entfallen (z. B. Schlechtwetter) …</button>
    <p class="muted small-note">${admin ? "Abgeschickte Berichte bleiben für den Montageleiter änderbar." : "Nach dem Abschicken nur noch vom Montageleiter änderbar."}</p>` : ""}
    ${rep && (rep.byName || rep.by) ? `<p class="muted small-note">Abgeschickt von ${h(byOf(rep.by, rep.byName))}${rep.at ? ` am ${h(new Date(rep.at).toLocaleDateString("de-DE"))}` : ""}${rep.editAt ? ` · geändert von ${h(nameOf(rep.editBy))} am ${h(new Date(rep.editAt).toLocaleDateString("de-DE"))}` : ""}</p>` : ""}
  </div>`);
  const $ = (s) => body.querySelector(s);
  let wxState = "";
  const drawWx = () => {
    $('[data-p="vm"]').innerHTML = wbHtml("Vormittag", v.vm, wxState);
    $('[data-p="nm"]').innerHTML = wbHtml("Nachmittag", v.nm, wxState);
    const hand = (v.vm && v.vm.hand) || (v.nm && v.nm.hand);
    $(".tg-wxsrc").textContent = wxState === "load" ? "Wetterdienst wird abgefragt …" : wxState === "none" && !v.vm && !v.nm ? "Kein Wetter verfügbar – antippen zum Eintragen" : hand ? "von Hand geändert – antippen zum Ändern" : v.vm || v.nm ? "Wetterdienst – antippen zum Ändern" : "antippen zum Eintragen";
  };
  const drawP = () => { $(".tg-pv").textContent = String(v.pers); $(".tg-pp").textContent = sl ? `aus der Planung: ${sl.p}` : ""; };
  const drawG = () => {
    const gs = gOpts();
    $(".tg-gc").innerHTML = gs.map((g) => `<button type="button" class="chip ${v.geraete.includes(g) ? "on" : ""}" data-g="${h(g)}">${h(g)}</button>`).join("") || `<span class="muted small-note">laut Planung keine</span>`;
    for (const b of body.querySelectorAll("[data-g]")) b.onclick = () => { const g = b.dataset.g; v.geraete = v.geraete.includes(g) ? v.geraete.filter((y) => y !== g) : [...v.geraete, g]; drawG(); saveDraft(); };
  };
  const drawSig = () => { $(".tg-sig").innerHTML = v.sig ? `<img src="${h(v.sig)}" alt="Unterschrift">` : `<span>hier unterschreiben</span>`; };
  const drawSub = () => { $(".tg-sub").textContent = sub(); };
  const loadWx = () => {
    if ((v.vm && v.vm.hand) || (v.nm && v.nm.hand) || (rep && (rep.vm || rep.nm))) return;
    if (!navigator.onLine) { wxState = "none"; drawWx(); return; }
    wxState = "load"; drawWx();
    const d0 = day;
    fetchWx(x, day).then((w) => {
      if (d0 !== day) return;
      if (w && (w.vm || w.nm)) { if (!(v.vm && v.vm.hand)) v.vm = w.vm; if (!(v.nm && v.nm.hand)) v.nm = w.nm; wxState = ""; } else wxState = "none";
      drawWx();
    }).catch((e) => { console.warn("Wetter", e); wxState = "none"; drawWx(); });
  };
  // Entwurf: Ausgangsstand merken – gespeichert wird nur, was tatsächlich eingetragen bzw. geändert wurde
  pruneDrafts();
  const keyNow = () => (rep ? "r:" + rep.id : slotKey(x.k, day, sl ? sl.t : ""));
  let dKey = keyNow(), saved = false;
  const gKey = (gs) => gs.slice().sort().join("|");
  const init = { pers: v.pers, geraete: gKey(v.geraete), sig: v.sig, gt: rep ? rep.geraeteText : "", arb: rep ? rep.arbeiten : "", vor: rep ? rep.vorkommnisse : "", wx: JSON.stringify([rep ? rep.vm : null, rep ? rep.nm : null]) };
  const snap = () => ({ vm: v.vm, nm: v.nm, pers: v.pers, geraete: v.geraete.slice(), geraeteText: $(".tg-gt").value, arbeiten: $(".tg-arb").value, vorkommnisse: $(".tg-vor").value, sig: v.sig });
  const changed = () => !!(((v.vm && v.vm.hand) || (v.nm && v.nm.hand)) && JSON.stringify([v.vm, v.nm]) !== init.wx)
    || v.pers !== init.pers || gKey(v.geraete) !== init.geraete || v.sig !== init.sig
    || $(".tg-gt").value.trim() !== String(init.gt || "").trim() || $(".tg-arb").value.trim() !== String(init.arb || "").trim() || $(".tg-vor").value.trim() !== String(init.vor || "").trim();
  const saveDraft = () => {
    if (saved) return;
    const ds = drafts(), k = keyNow();
    if (k !== dKey) { delete ds[dKey]; dKey = k; }
    if (changed()) ds[dKey] = { ...snap(), at: Date.now(), base: rep ? Number(rep.updatedAt) || 0 : 0 };
    else delete ds[dKey];
    saveSoon();
  };
  const applyDraft = (d) => {
    v.vm = d.vm || null; v.nm = d.nm || null;
    if (Number.isFinite(d.pers)) v.pers = d.pers;
    if (Array.isArray(d.geraete)) v.geraete = d.geraete.slice();
    if (typeof d.sig === "string") v.sig = d.sig;
    $(".tg-gt").value = d.geraeteText || ""; $(".tg-arb").value = d.arbeiten || ""; $(".tg-vor").value = d.vorkommnisse || "";
  };
  body.addEventListener("input", saveDraft);
  for (const b of body.querySelectorAll(".tg-wb")) b.onclick = () => { const p = b.dataset.p; editWx(p === "vm" ? "Vormittag" : "Nachmittag", v[p], (w) => { v[p] = w; drawWx(); saveDraft(); }); };
  for (const b of body.querySelectorAll("[data-pd]")) b.onclick = () => { v.pers = Math.max(0, Math.min(99, v.pers + Number(b.dataset.pd))); drawP(); saveDraft(); };
  $(".tg-sig").onclick = async () => {
    const res = await captureSignature({ title: "Unterschrift Montage", subtitle: `${T.siteLabel({ bvNumber: x.bv, baustelle: x.n })} · ${longDate(day)}`, canRemove: !!v.sig });
    if (res === undefined) return;
    v.sig = res ? await shrinkSig(res) : "";
    drawSig(); saveDraft();
  };
  if (free) {
    const di = $(".tg-day"), ts = $(".tg-tr");
    const fillTr = () => {
      const ss = slotsOn(day);
      ts.innerHTML = ss.map((s, i) => `<option value="${i}">${h(s.tn)}</option>`).join("") + `<option value="-1">ohne Einteilung</option>`;
      const i = sl ? ss.indexOf(sl) : -1;
      ts.value = String(i);
    };
    di.onchange = () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(di.value) || di.value > t) { di.value = day; return; }
      day = di.value; const ss = slotsOn(day); sl = ss[0] || null;
      v.pers = sl ? sl.p : v.pers; v.geraete = sl ? sl.g.slice() : [];
      init.pers = v.pers; init.geraete = gKey(v.geraete); // Vorgaben des neuen Tages sind keine Eingabe
      fillTr(); drawP(); drawG(); drawSub(); v.vm = v.vm && v.vm.hand ? v.vm : null; v.nm = v.nm && v.nm.hand ? v.nm : null; loadWx(); saveDraft();
    };
    ts.onchange = () => { const i = Number(ts.value); sl = i >= 0 ? slotsOn(day)[i] : null; if (sl) { v.pers = sl.p; v.geraete = sl.g.slice(); init.pers = v.pers; init.geraete = gKey(v.geraete); } drawP(); drawG(); drawSub(); saveDraft(); };
    fillTr();
  }
  // vorhandenen Entwurf wiederherstellen (Bericht ändern: nur, wenn der Bericht seitdem nicht anderswo geändert wurde)
  const fmtAt = (at) => new Date(at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const d0 = drafts()[dKey];
  const dNote = $(".tg-draft");
  const fits = !!d0 && (!rep || d0.base === (Number(rep.updatedAt) || 0));
  if (d0) {
    if (fits) applyDraft(d0);
    dNote.hidden = false;
    dNote.innerHTML = fits ? `Entwurf vom ${h(fmtAt(d0.at))} wiederhergestellt · <button type="button" class="link-btn" data-dr="x">verwerfen</button>`
      : `Entwurf vom ${h(fmtAt(d0.at))} vorhanden – der Bericht wurde seitdem geändert · <button type="button" class="link-btn" data-dr="a">übernehmen</button> · <button type="button" class="link-btn" data-dr="x">verwerfen</button>`;
  }
  drawWx(); drawP(); drawG(); drawSig(); drawSub();
  loadWx();
  const collect = () => ({
    ...(rep || {}), bvNumber: x.bv, baustelle: x.n, day, truppId: sl ? sl.t : rep ? rep.truppId : "", truppName: sl ? sl.tn : rep ? rep.truppName : "",
    entfallen: "", entText: "", vm: v.vm, nm: v.nm, pers: v.pers, geraete: v.geraete.slice(), geraeteText: $(".tg-gt").value.trim(),
    arbeiten: $(".tg-arb").value.trim(), vorkommnisse: $(".tg-vor").value.trim(), sig: v.sig,
  });
  const save = () => {
    const r = collect();
    if (!r.arbeiten) { toast("Bitte die ausgeführten Arbeiten eintragen.", "warn"); $(".tg-arb").focus(); return false; }
    if (!rep && !r.sig) { toast("Bitte unterschreiben.", "warn"); return false; }
    const m = T.me();
    if (!rep) { r.by = m; r.byName = nameOf(m); r.at = Date.now(); } else { r.editBy = m; r.editAt = Date.now(); if (!r.by) { r.by = m; r.byName = nameOf(m); r.at = Date.now(); } }
    saved = true; dropDraft(dKey);
    T.put(r);
    toast(rep ? "Bericht gespeichert." : "Bericht abgeschickt.", "info", 2500);
    U.schedule(); U.render();
  };
  // Schließen ohne Abschicken: Entwurf bleibt auf dem Gerät
  const kept = () => { if (!saved && drafts()[dKey]) toast("Entwurf auf diesem Gerät gespeichert.", "info", 2500); };
  const acts = [];
  if (rep) acts.push({ label: "Löschen", cls: "danger-outline", fn: () => delReport(x, rep) });
  acts.push({ label: "Abbrechen", fn: kept });
  acts.push({ label: rep ? "Speichern" : "Abschicken", cls: "primary", fn: save });
  const dlg = modal("Bautagesbericht", body, acts, { onDismiss: kept });
  const eb = $(".tg-entbtn"); if (eb) eb.onclick = () => openEntfallen(x, sl, null, day, () => { saved = true; dropDraft(dKey); dlg.close(); });
  for (const b of body.querySelectorAll("[data-dr]")) b.onclick = () => {
    if (b.dataset.dr === "a") { applyDraft(d0); drawWx(); drawP(); drawG(); drawSig(); dNote.textContent = "Entwurf übernommen"; saveDraft(); return; }
    if (!confirm("Entwurf verwerfen?\n\nDas auf diesem Gerät Eingetragene wird gelöscht.")) return;
    saved = true; dropDraft(dKey); dlg.close(); openForm(x, slot, rep);
  };
}
function delReport(x, rep) {
  if (!confirm(`Bericht vom ${longDate(rep.day)} löschen?`)) return false;
  dropDraft("r:" + rep.id);
  T.remove(rep.id);
  toast("Bericht gelöscht.", "info", 2500);
  U.schedule(); U.render();
}

/* ---------- Tag entfallen ---------- */
function openEntfallen(x, slot, rep, day0, done) {
  const admin = T.canAdmin();
  const day = rep ? rep.day : day0 || (slot ? slot.d : today());
  const sl = slot || (rep ? x.slots.find((s) => s.d === rep.day && s.t === rep.truppId) || null : null);
  let grund = rep ? rep.entfallen : "";
  const body = U.el(`<div class="mon-form"><div class="tg-title"><b>${bvHead(x)}</b></div><div class="tg-sub">${h([longDate(day), sl ? `Trupp ${sl.tn}` : rep && rep.truppName ? `Trupp ${rep.truppName}` : ""].filter(Boolean).join(" · "))}</div>
    <label class="field-label">Grund</label><div class="chips tg-gr">${T.GRUENDE.map((g) => `<button type="button" class="chip" data-g="${h(g)}">${h(g)}</button>`).join("")}</div>
    <input type="text" class="tg-et" placeholder="Ergänzung (optional)" maxlength="300" value="${h(rep ? rep.entText : "")}" style="margin-top:8px">
    <p class="muted small-note">Kein Bericht nötig: keine Nummer, keine Unterschrift. In der PDF steht der Tag als kurze Zeile. ${admin ? "" : "Nach dem Speichern nur noch vom Montageleiter änderbar."}</p></div>`);
  const draw = () => { for (const b of body.querySelectorAll("[data-g]")) b.classList.toggle("on", b.dataset.g === grund); };
  for (const b of body.querySelectorAll("[data-g]")) b.onclick = () => { grund = b.dataset.g; draw(); };
  draw();
  const save = () => {
    if (!grund) { toast("Bitte einen Grund wählen.", "warn"); return false; }
    const m = T.me();
    const r = { ...(rep || {}), bvNumber: x.bv, baustelle: x.n, day, truppId: sl ? sl.t : rep ? rep.truppId : "", truppName: sl ? sl.tn : rep ? rep.truppName : "",
      entfallen: grund, entText: body.querySelector(".tg-et").value.trim(), nr: "", sig: "", arbeiten: "", vorkommnisse: "", geraete: [], geraeteText: "", pers: 0, vm: null, nm: null };
    if (!rep) { r.by = m; r.byName = nameOf(m); r.at = Date.now(); } else { r.editBy = m; r.editAt = Date.now(); }
    T.put(r);
    if (done) done();
    toast("Tag als entfallen gespeichert.", "info", 2500);
    U.schedule(); U.render();
  };
  const acts = [];
  if (rep && admin) {
    acts.push({ label: "Löschen", cls: "danger-outline", fn: () => delReport(x, rep) });
    acts.push({ label: "In Bericht umwandeln", fn: () => { setTimeout(() => openForm(x, sl, rep), 0); } });
  }
  acts.push({ label: "Abbrechen", fn: () => {} });
  acts.push({ label: "Speichern", cls: "primary", fn: save });
  modal("Tag entfallen", body, acts);
}

/* ---------- Bericht ansehen (nur lesen) ---------- */
function openView(x, r) {
  const sl = x.slots.find((s) => s.d === r.day && s.t === r.truppId);
  const tn = sl ? sl.tn : r.truppName;
  const sub = [longDate(r.day), x.labels[r.id] ? `Bericht Nr. ${x.labels[r.id]}` : "", tn ? `Trupp ${tn}` : ""].filter(Boolean).join(" · ");
  const dl = (l, v) => `<div class="tg-dl"><span class="field-label">${h(l)}</span><div>${v}</div></div>`;
  const txt = (s) => (s ? h(s).replace(/\n/g, "<br>") : `<span class="muted">–</span>`);
  const body = U.el(`<div class="mon-form tg-view"><div class="tg-title"><b>${bvHead(x)}</b></div><div class="tg-sub">${h(sub)}</div>
    ${r.entfallen ? dl("Tag entfallen", h(r.entfallen + (r.entText ? " – " + r.entText : ""))) : `
    ${dl("Wetter", `Vormittag: ${h(wxText(r.vm))}<br>Nachmittag: ${h(wxText(r.nm))}`)}
    ${dl("Anzahl Mitarbeiter", String(r.pers || 0))}
    ${dl("Arbeitsgeräte", txt([...r.geraete, r.geraeteText].filter(Boolean).join(", ")))}
    ${dl("Ausgeführte Arbeiten", txt(r.arbeiten))}
    ${dl("Besondere Vorkommnisse", txt(r.vorkommnisse))}
    ${dl("Unterschrift Montage", r.sig ? `<img class="tg-sigimg" src="${h(r.sig)}" alt="Unterschrift">` : `<span class="muted">–</span>`)}`}
    <p class="muted small-note">${r.entfallen ? "Gespeichert" : "Abgeschickt"} von ${h(byOf(r.by, r.byName) || "–")}${r.at ? ` am ${h(new Date(r.at).toLocaleDateString("de-DE"))}` : ""}${r.editAt ? ` · geändert von ${h(nameOf(r.editBy))} am ${h(new Date(r.editAt).toLocaleDateString("de-DE"))}` : ""}</p></div>`);
  modal("Bautagesbericht", body, [{ label: "Schließen", cls: "primary", fn: () => {} }]);
}

/* ---------- PDF: Wochen wählen (Standard: letzte Woche mit Berichten) oder gleich alles ---------- */
function openPdfWin(x) {
  const reps = x.reps.filter((r) => r.day <= today());
  if (!reps.length) { toast("Noch keine Berichte für eine PDF.", "warn"); return; }
  const days = reps.map((r) => r.day).sort();
  const firstW = mondayOf(days[0]), lastW = mondayOf(days[days.length - 1]);
  const weeks = [];
  for (let w = firstW; w <= lastW; w = addDays(w, 7)) weeks.push(w);
  const label = (mo) => { const so = addDays(mo, 6); return `KW ${isoWeek(mo)} · ${shortDate(mo)}–${shortDate(so)}${so.slice(0, 4)}`; };
  const opts = (sel) => weeks.slice().reverse().map((mo) => `<option value="${mo}" ${mo === sel ? "selected" : ""}>${h(label(mo))}</option>`).join("");
  const body = U.el(`<div class="mon-form"><div class="tg-title"><b>${bvHead(x)}</b></div><div class="tg-sub">Berichte ${h(shortDate(days[0]))}${days[0].slice(0, 4)}–${h(shortDate(days[days.length - 1]))}${days[days.length - 1].slice(0, 4)}</div>
    <button class="secondary tg-all" type="button">Gesamt-PDF (alle Berichte)</button>
    <div class="grid2" style="margin-top:12px"><div><label class="field-label">von KW</label><select class="f-from">${opts(lastW)}</select></div>
    <div><label class="field-label">bis KW</label><select class="f-to">${opts(lastW)}</select></div></div>
    <p class="muted tg-pinfo"></p></div>`);
  const from = body.querySelector(".f-from"), to = body.querySelector(".f-to"), info = body.querySelector(".tg-pinfo");
  const inRange = (a, b) => reps.filter((r) => r.day >= a && r.day <= addDays(b, 6));
  const upd = () => {
    if (to.value < from.value) to.value = from.value;
    const xs = inRange(from.value, to.value);
    const n = Math.round((new Date(to.value) - new Date(from.value)) / (7 * 86400000)) + 1;
    const nb = xs.filter((r) => !r.entfallen).length, ne = xs.length - nb;
    info.textContent = `${n} Woche${n > 1 ? "n" : ""} · ${nb} Bericht${nb === 1 ? "" : "e"}${ne ? `, ${ne} entfallene${ne === 1 ? "r" : ""} Tag${ne === 1 ? "" : "e"}` : ""} · wird in der Ablage gespeichert.`;
  };
  from.onchange = upd; to.onchange = upd; upd();
  const make = async (a, b, gesamt) => {
    U.busy("PDF wird erstellt …");
    try {
      // Montageleiter: Nummern bis zum Ende des Zeitraums festschreiben (rücken danach nicht mehr nach)
      if (T.fixNumbers(x.k, addDays(b, 6))) U.schedule();
      const labels = T.nrLabels(T.list().filter((r) => T.keyOf(r) === x.k));
      const xs = inRange(a, b).map((r) => T.get(r.id) || r).sort((p, q) => p.day.localeCompare(q.day) || (labels[p.id] || "").localeCompare(labels[q.id] || "", "de", { numeric: true }));
      const { blob, filename } = await buildTagPdf({ site: x, reps: xs, labels, from: a, to: addDays(b, 6), gesamt, place: placeOf(x.bv) });
      U.busy(null);
      const stored = await U.storeTagPdf(blob, filename);
      U.openPdf(blob, filename, "", stored);
    } catch (e) { U.busy(null); toast("PDF konnte nicht erstellt werden: " + (e.message || e), "error", 8000); }
  };
  const dlg = modal("Bautagesbericht als PDF", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "PDF erstellen", cls: "primary", fn: () => { const xs = inRange(from.value, to.value); if (!xs.length) { toast("In diesem Zeitraum gibt es keine Berichte.", "warn"); return false; } make(from.value, to.value, false); } },
  ]);
  body.querySelector(".tg-all").onclick = () => { dlg.close(); make(firstW, lastW, true); };
}
