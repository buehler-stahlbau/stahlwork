/* =========================================================
   BauTer – Reiter „Auswertung“ (nur mit „BauTer bearbeiten“)
   Säulen = Soll je Woche, Linie = Ist (Fertigung laut Planung), darauf die Simulation:
   Anfragen (schraffiert) und Verschiebungen (türkis) – die Planung selbst bleibt unverändert.
========================================================= */
import * as K from "./bauter.js";
import * as A from "./bauter-ausw.js";
import { addDays, mondayOf, isoWeek, shortDate } from "./plan-core.js";
import { escapeHtml as h, toast } from "./util.js";
import { modal } from "./baumon-ui.js";
import { bvInfo } from "./bauter-ui.js";
import { buildAuswPdf } from "./bauter-ausw-pdf.js";

let U = null;
export function initAuswUI(helpers) { U = helpers; }
const WEEKS = 25;
let offset = 0;
let unit = "h"; // "h" Stunden | "t" Tonnage
const nf = (n) => Math.round(Number(n) || 0).toLocaleString("de-DE");
const fk1 = (x) => Number(x || 0).toFixed(1).replace(".", ",");
const sg = (v) => (Math.round(v) ? (v > 0 ? "+" : "") + nf(v) : "–");
const changed = () => { U.schedule(); U.render(); };
const ICO_PREV = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;
const ICO_NEXT = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>`;
const bvText = (bv) => [bv, bvInfo(bv).client].filter(Boolean).join(" ");
const kwRange = (a, b) => { const x = isoWeek(a), y = isoWeek(b); return x === y ? `KW ${x}` : `KW ${x}–${y}`; };
// Wert der gewählten Einheit; Soll in Tonnage = Soll-Stunden ÷ Standardfaktor
const val = (o) => (unit === "t" ? o.t : o.h);
const sollVal = (s) => (unit === "t" ? s.t : s.h);

/* ---------- Diagramm ---------- */
function niceStep(max) { for (const s of [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000]) if (max / s <= 7) return s; return 10000; }
function chartSvg(ser) {
  const n = ser.length, VW = 1200, H = 300, PL = 52, PR = 8, PT = 10, cw = VW - PL - PR, step = cw / n;
  const ist = ser.map((w) => val(w.ist)), anf = ser.map((w) => val(w.anf)), ver = ser.map((w) => val(w.ver)), soll = ser.map((w) => sollVal(w.soll));
  const ia = ist.map((v, i) => v + anf[i]), tot = ia.map((v, i) => v + ver[i]);
  const max = Math.max(1, ...soll, ...ist, ...tot), st = niceStep(max), ymax = Math.ceil((max * 1.05) / st) * st;
  const y = (v) => PT + H - (Math.max(0, v) / ymax) * H, cx = (i) => PL + i * step + step / 2;
  const o = [`<svg class="aw-svg" viewBox="0 0 ${VW} ${H + PT + 40}" role="img" aria-label="Auslastung je Woche">
    <defs><pattern id="awHat" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" class="aw-hat-bg"/><line x1="0" y1="0" x2="0" y2="6" class="aw-hat-ln"/></pattern></defs>`];
  for (let v = 0; v <= ymax; v += st) o.push(`<line class="aw-grid" x1="${PL}" x2="${VW - PR}" y1="${y(v)}" y2="${y(v)}"/><text class="aw-ax" x="${PL - 6}" y="${y(v) + 4}" text-anchor="end">${nf(v)}</text>`);
  ser.forEach((w, i) => {
    const bw = step * 0.62, top = y(soll[i]);
    o.push(`<rect class="aw-soll" x="${(PL + i * step + (step - bw) / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${(PT + H - top).toFixed(1)}" rx="2"><title>KW ${isoWeek(w.mo)}: Soll ${nf(soll[i])} ${unit}</title></rect>`);
    o.push(`<text class="aw-kw" x="${cx(i).toFixed(1)}" y="${PT + H + 16}" text-anchor="middle">${isoWeek(w.mo)}</text>`);
    const prev = i ? ser[i - 1].mo : "";
    if (!i || w.mo.slice(5, 7) !== prev.slice(5, 7)) o.push(`<text class="aw-mon" x="${(PL + i * step + 2).toFixed(1)}" y="${PT + H + 32}">${["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"][Number(w.mo.slice(5, 7)) - 1]}</text>`);
  });
  const band = (lo, hi, cls) => {
    if (!hi.some((v, i) => Math.round(v) !== Math.round(lo[i]))) return "";
    const pts = [...hi.map((v, i) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`), ...lo.map((v, i) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`).reverse()];
    return `<polygon class="${cls}" points="${pts.join(" ")}"/>`;
  };
  const line = (vs, cls) => `<polyline class="${cls}" points="${vs.map((v, i) => `${cx(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>`;
  o.push(band(ist, ia, "aw-anf"), band(ia, tot, "aw-ver"));
  if (A.anyOn()) o.push(line(tot, "aw-sim"));
  o.push(line(ist, "aw-ist"));
  ist.forEach((v, i) => o.push(`<circle class="aw-dot" cx="${cx(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3"><title>KW ${isoWeek(ser[i].mo)}: Ist ${nf(v)} ${unit}${A.anyOn() ? ` · Simulation ${nf(tot[i])} ${unit}` : ""}</title></circle>`));
  o.push("</svg>");
  return o.join("");
}

/* ---------- Reiter ---------- */
export function renderTerAusw(app) {
  const start = addDays(mondayOf(K.today()), offset * 7);
  const ser = A.series(start, WEEKS);
  const last = ser[ser.length - 1].mo;
  app.appendChild(U.el(`<div class="page-head"><h1>Auslastung Fertigung</h1></div>`));
  const card = U.el(`<div class="card mon-plan-card aw-card">
    <div class="g-tools"><div class="g-nav"><button type="button" class="icon-btn" id="awPrev" aria-label="Eine Woche früher" title="Eine Woche früher">${ICO_PREV}</button>
      <span class="g-range">KW ${isoWeek(start)}–${isoWeek(last)}</span>
      <button type="button" class="icon-btn" id="awNext" aria-label="Eine Woche später" title="Eine Woche später">${ICO_NEXT}</button>
      ${offset ? `<button type="button" class="secondary small" id="awNow">Heute</button>` : ""}</div>
      <span class="grow"></span>
      <div class="aw-legend"><span><i class="aw-sw soll"></i>Soll</span><span><i class="aw-ln"></i>Ist</span><span><i class="aw-sw anf"></i>Anfragen</span><span><i class="aw-sw ver"></i>Verschiebung</span><span><i class="aw-ln sim"></i>Simulation</span></div>
      <div class="seg" role="group" aria-label="Einheit"><button type="button" data-u="h" class="${unit === "h" ? "on" : ""}">Stunden</button><button type="button" data-u="t" class="${unit === "t" ? "on" : ""}">Tonnage</button></div>
      <button type="button" class="secondary small g-pdf" id="awPdf">PDF</button></div>
    <div class="aw-chart">${chartSvg(ser)}</div>
    <p class="muted aw-note">${unit === "t" ? `Soll in Tonnage: ${nf(A.sollStd() / K.FK_DEFAULT)} t je Woche (${nf(A.sollStd())} h ÷ ${fk1(K.FK_DEFAULT)}), Kürzung wie bei den Stunden` : `Soll in Stunden: ${nf(A.sollStd())} h je Woche, gekürzt bei Feiertag, Betriebsurlaub, Brückentag und Ferien`}</p></div>`);
  card.querySelector("#awPrev").onclick = () => { offset--; U.render(); };
  card.querySelector("#awNext").onclick = () => { offset++; U.render(); };
  const nw = card.querySelector("#awNow"); if (nw) nw.onclick = () => { offset = 0; U.render(); };
  card.querySelector("#awPdf").onclick = () => openAuswPdf(start);
  U.$$(".seg [data-u]", card).forEach((b) => { b.onclick = () => { unit = b.dataset.u; U.render(); }; });
  app.appendChild(card);

  // Anfragen + Verschiebung
  const anf = A.list("anfragen").sort((a, b) => (a.von || "").localeCompare(b.von || "") || a.name.localeCompare(b.name));
  const on = anf.filter((a) => a.on);
  const sumT = on.reduce((s, a) => s + a.t, 0), sumH = on.reduce((s, a) => s + Math.round(a.t * a.fk), 0);
  const vers = A.list("verschiebung").sort((a, b) => a.bvNumber.localeCompare(b.bvNumber));
  const verSub = (v) => {
    const fs = A.sectionsFor(v);
    if (!fs.length) return "nicht mehr in der Planung";
    const a = fs.reduce((m, f) => (f.von < m ? f.von : m), fs[0].von), b = fs.reduce((m, f) => (f.bis > m ? f.bis : m), fs[0].bis);
    const what = A.secLabel(v) + (fs.length === 1 && A.fidsOf(v).length && fs[0].txt ? " · " + fs[0].txt : "");
    return `${h(what)} · ${nf(fs.reduce((s, f) => s + f.t, 0))} t · ${kwRange(a, b)} → ${kwRange(addDays(a, v.wo * 7), addDays(b, v.wo * 7))}`;
  };
  const two = U.el(`<div class="aw-two">
    <div class="card aw-list"><div class="aw-lh"><h3>Anfragen</h3><span class="muted">nicht beauftragt</span>${on.length ? `<span class="aw-sum">Angehakt: ${nf(sumT)} t · ${nf(sumH)} h</span>` : ""}</div>
      ${anf.map((a) => `<div class="aw-li ${a.on ? "on" : ""}" data-id="${h(a.id)}"><button type="button" class="aw-cb anf" aria-pressed="${a.on}" title="in der Simulation">${a.on ? "✓" : ""}</button>
        <button type="button" class="aw-lt"><b>${h(a.name || "Anfrage")}</b><span class="muted">${nf(a.t)} t × ${fk1(a.fk)} = ${nf(a.t * a.fk)} h · ${a.von ? h(shortDate(a.von) + "–" + shortDate(a.bis)) : "ohne Zeitraum"}</span></button></div>`).join("")}
      <button type="button" class="secondary small aw-add" id="awAddA">+ Anfrage</button></div>
    <div class="card aw-list"><div class="aw-lh"><h3>Verschiebung</h3><span class="muted">nur Simulation</span></div>
      ${vers.map((v) => `<div class="aw-li ${v.on ? "on" : ""}" data-id="${h(v.id)}"><button type="button" class="aw-cb ver" aria-pressed="${v.on}" title="in der Simulation">${v.on ? "✓" : ""}</button>
        <button type="button" class="aw-lt"><b>${h(bvText(v.bvNumber))}</b><span class="muted">${verSub(v)}</span></button><span class="aw-wo">${v.wo > 0 ? "+" : "−"}${Math.abs(v.wo)} Wo.</span></div>`).join("")}
      <button type="button" class="secondary small aw-add" id="awAddV">+ Verschiebung</button></div></div>`);
  U.$$(".aw-li", two).forEach((li) => {
    const kind = li.querySelector(".aw-cb.anf") ? "anfragen" : "verschiebung";
    const r = A.get(kind, li.dataset.id);
    li.querySelector(".aw-cb").onclick = () => { A.put(kind, { ...r, on: !r.on }); changed(); };
    li.querySelector(".aw-lt").onclick = () => (kind === "anfragen" ? openAnfrage(r) : openVer(r));
  });
  two.querySelector("#awAddA").onclick = () => openAnfrage(null);
  two.querySelector("#awAddV").onclick = () => openVer(null);
  app.appendChild(two);

  // Tabelle je Woche
  const u = unit === "t" ? "t" : "h";
  const nHand = ser.filter((w) => w.soll.hand).length;
  const open = weekOpen();
  const tab = U.el(`<div class="card aw-tab${open ? " open" : ""}"><button type="button" class="aw-fold" aria-expanded="${open}"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg><h3>Je Woche</h3><span class="muted">Soll, Ist und Differenz${nHand ? ` · ${nHand} von Hand` : ""}</span></button>
    <div class="aw-body"><div class="aw-lh"><label class="aw-std">Soll Standard <input type="text" inputmode="numeric" class="aw-in" id="awStd" value="${nf(A.sollStd())}" /> h</label></div>
    <div class="aw-tw"><table><thead><tr><th class="aw-cw">Woche</th><th class="aw-cs">Soll (${u})</th><th class="aw-why">Grund</th><th class="aw-cn">Ist</th><th class="aw-x aw-cn">Anfragen</th><th class="aw-x aw-cn">Verschieb.</th><th class="aw-cn">Diff.</th></tr></thead><tbody>
    ${ser.map((w) => {
      const s = sollVal(w.soll), tot = val(w.ist) + val(w.anf) + val(w.ver), d = tot - s;
      const sc = unit === "h" ? `<input type="text" inputmode="numeric" class="aw-in ${w.soll.hand ? "hand" : ""}" data-mo="${w.mo}" value="${nf(s)}" aria-label="Soll KW ${isoWeek(w.mo)}" /><button type="button" class="aw-reset" data-mo="${w.mo}" title="zurück auf automatisch (${nf(w.soll.auto)} h)" ${w.soll.hand ? "" : "hidden"}>Hand ↺</button>` : nf(s);
      return `<tr><td><b class="aw-kw">KW ${isoWeek(w.mo)}</b><span class="muted">${shortDate(w.mo)}</span></td><td><div class="aw-sc">${sc}</div></td><td class="aw-why muted" title="${h(w.soll.why || "")}">${h(w.soll.hand ? `automatisch: ${nf(unit === "t" ? w.soll.autoT : w.soll.auto)}` : w.soll.why)}</td>
        <td>${nf(val(w.ist))}</td><td class="aw-x anf">${sg(val(w.anf))}</td><td class="aw-x ver">${sg(val(w.ver))}</td><td class="${d > 0 ? "aw-over" : "aw-ok"}">${d > 0 ? "+" : ""}${nf(d)}</td></tr>`;
    }).join("")}</tbody></table></div>
    <p class="muted aw-note">Soll überschreiben: Wert eintragen · „Hand ↺“ setzt auf den automatischen Wert zurück (Feiertag/Betriebsurlaub −20 % je Tag, Brückentag −10 %, Ferientag −3 %).</p></div></div>`);
  tab.querySelector(".aw-fold").onclick = () => { const o = !tab.classList.contains("open"); tab.classList.toggle("open", o); tab.querySelector(".aw-fold").setAttribute("aria-expanded", o); weekOpen(o); };
  const parse = (s) => { const x = Number(String(s).replace(/\./g, "").replace(",", ".")); return Number.isFinite(x) && x >= 0 ? Math.round(x) : null; };
  tab.querySelector("#awStd").onchange = (e) => { const x = parse(e.target.value); if (x != null && x > 0) { A.setSollStd(x); changed(); } else e.target.value = nf(A.sollStd()); };
  U.$$("input[data-mo]", tab).forEach((inp) => {
    inp.onchange = () => {
      const x = parse(inp.value), mo = inp.dataset.mo;
      if (x == null) { U.render(); return; }
      A.setSoll(mo, x === A.sollAuto(mo).h ? null : x); // automatischer Wert eingetippt: kein Hand-Wert
      changed();
    };
  });
  U.$$(".aw-reset", tab).forEach((b) => { b.onclick = () => { A.setSoll(b.dataset.mo, null); changed(); }; });
  app.appendChild(tab);
}

// „Je Woche“ auf-/zugeklappt: je Gerät gemerkt, Standard zu
function weekOpen(v) {
  try { if (v === undefined) return localStorage.getItem("terAuswWeeks") === "1"; localStorage.setItem("terAuswWeeks", v ? "1" : "0"); } catch { /* ohne Speicher: zu */ }
  return false;
}

/* ---------- PDF: Zeitraum wie im Terminplan, Anfragen/Verschiebung wählbar ---------- */
function openAuswPdf(cur) {
  const weeks = Array.from({ length: 60 }, (_, i) => addDays(cur, (i - 12) * 7));
  const yr = cur.slice(0, 4), now = mondayOf(K.today());
  const label = (mo) => { const so = addDays(mo, 6); return `KW ${isoWeek(mo)} · ${shortDate(mo)}–${shortDate(so)}${so.slice(0, 4) !== yr ? so.slice(0, 4) : ""}${mo === now ? " (aktuell)" : ""}`; };
  const opts = (sel) => weeks.map((mo) => `<option value="${mo}" ${mo === sel ? "selected" : ""}>${h(label(mo))}</option>`).join("");
  const body = U.el(`<div class="mon-form">
    <div class="grid2"><div><label class="field-label">von KW</label><select class="f-from">${opts(cur)}</select></div>
    <div><label class="field-label">bis KW</label><select class="f-to">${opts(addDays(cur, (WEEKS - 1) * 7))}</select></div></div>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-anf" checked /><span class="switch"></span><span class="t"><b>Anfragen</b><small>angehakte Anfragen, nicht beauftragt</small></span></label>
    <label class="switch-row ter-farbe"><input type="checkbox" class="f-ver" checked /><span class="switch"></span><span class="t"><b>Verschiebung</b><small>angehakte Verschiebungen, nur Simulation</small></span></label>
    <p class="muted pdf-range-info"></p></div>`);
  const from = body.querySelector(".f-from"), to = body.querySelector(".f-to"), info = body.querySelector(".pdf-range-info");
  const upd = () => {
    const minTo = addDays(from.value, 3 * 7), maxTo = addDays(from.value, 31 * 7);
    for (const o of to.options) o.disabled = o.value < minTo || o.value > maxTo;
    if (to.value < minTo) to.value = minTo;
    if (to.value > maxTo) to.value = maxTo;
    const n = Math.round((new Date(to.value) - new Date(from.value)) / (7 * 86400000)) + 1;
    info.textContent = `${n} Wochen · ${unit === "t" ? "Tonnage" : "Stunden"} · DIN A3 quer (4 bis 32 Wochen möglich).`;
    return n;
  };
  from.onchange = upd; to.onchange = upd; upd();
  modal("Auslastung als PDF", body, [
    { label: "Abbrechen", fn: () => {} },
    { label: "PDF erstellen", cls: "primary", fn: () => {
      const n = upd();
      const anf = body.querySelector(".f-anf").checked, ver = body.querySelector(".f-ver").checked;
      (async () => {
        U.busy("PDF wird erstellt …");
        try {
          const { blob, filename } = await buildAuswPdf({ start: from.value, weeks: n, unit, anf, ver, bvText });
          U.busy(null);
          U.openPdf(blob, filename, "", false);
        } catch (e) {
          U.busy(null);
          toast("PDF konnte nicht erstellt werden: " + (e.message || e), "error", 8000);
        }
      })();
    } },
  ]);
}

/* ---------- Fenster „Anfrage“ ---------- */
function openAnfrage(a) {
  const d = a ? { ...a } : { id: null, name: "", t: 0, fk: K.FK_DEFAULT, von: "", bis: "", on: true };
  const body = U.el(`<div class="mon-form ter-form">
    <label class="field-label">Bezeichnung</label><input type="text" class="f-name" maxlength="60" value="${h(d.name)}" placeholder="z. B. Hallenneubau Musterstadt" />
    <div class="grid3 tight"><div><label class="field-label">Tonnage</label><span class="ter-unit"><input type="number" class="f-t" min="0" step="1" inputmode="numeric" value="${d.t || ""}" placeholder="0" /><span>t</span></span></div>
      <div><label class="field-label">Faktor</label><span class="ter-unit"><input type="text" class="f-fk" inputmode="decimal" maxlength="6" value="${fk1(d.fk)}" /><span>h/t</span></span></div>
      <div><label class="field-label">Stunden</label><span class="ter-unit"><input type="text" class="f-hs" readonly tabindex="-1" aria-label="Stunden (Tonnage × Faktor)" /><span>h</span></span></div></div>
    <div class="grid2 tight"><div><label class="field-label">Fertigung von</label><input type="date" class="f-von" value="${h(d.von)}" /></div>
      <div><label class="field-label">bis</label><input type="date" class="f-bis" value="${h(d.bis)}" /></div></div>
    <p class="ter-hint aw-prev"></p></div>`);
  const $ = (s) => body.querySelector(s);
  const read = () => {
    d.name = $(".f-name").value.trim().slice(0, 60);
    d.t = Math.max(0, Math.round(Number($(".f-t").value) || 0));
    d.fk = K.fkRound($(".f-fk").value) || d.fk;
    d.von = $(".f-von").value; d.bis = $(".f-bis").value;
    if (d.von && d.bis && d.bis < d.von) { d.bis = d.von; $(".f-bis").value = d.bis; }
  };
  const prev = () => {
    read();
    const ws = d.von && d.bis ? K.weeksOf(A.anfrageSection(d)).filter((w) => w.at) : [];
    $(".f-hs").value = nf(d.t * d.fk);
    $(".aw-prev").textContent = ws.map((w) => `KW ${w.kw}: ${nf(w.t)} t`).join(" · ");
  };
  body.addEventListener("input", (e) => { if (e.target.classList.contains("f-t") || e.target.classList.contains("f-fk")) { const t = Math.max(0, Math.round(Number($(".f-t").value) || 0)), fk = K.fkRound($(".f-fk").value); if (fk) $(".f-hs").value = nf(t * fk); } });
  body.addEventListener("change", (e) => { if (e.target.classList.contains("f-fk")) e.target.value = fk1(K.fkRound(e.target.value) || d.fk); prev(); });
  prev();
  const save = () => {
    read();
    if (!d.von || !d.bis) { toast("Bitte Zeitraum der Fertigung angeben.", "warn"); return false; }
    if (!d.t) { toast("Bitte Tonnage angeben.", "warn"); return false; }
    A.put("anfragen", { ...d, name: d.name || "Anfrage" });
    changed();
    return true;
  };
  modal(a ? "Anfrage" : "Neue Anfrage", body, [
    ...(a ? [{ label: "Löschen", cls: "danger-outline", fn: () => { if (!confirm(`Anfrage „${a.name}“ löschen?`)) return false; A.remove("anfragen", a.id); changed(); } }] : []),
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: save },
  ]);
  if (!a) setTimeout(() => $(".f-name").focus(), 50);
}

/* ---------- Fenster „Verschiebung“ ---------- */
function openVer(v) {
  const t = K.today();
  const bvs = [...new Set(K.list("fertigung").filter((f) => f.bis >= addDays(t, -7)).map((f) => f.bvNumber).filter(Boolean))].sort();
  if (v && v.bvNumber && !bvs.includes(v.bvNumber)) bvs.unshift(v.bvNumber);
  if (!bvs.length) { toast("Keine laufende oder kommende Fertigung in der Planung.", "info"); return; }
  const d = v ? { ...v, fids: [...A.fidsOf(v)], fid: "" } : { id: null, bvNumber: bvs[0], fids: [], fid: "", wo: 2, on: true }; // fid erst beim Speichern
  const body = U.el(`<div class="mon-form ter-form">
    <label class="field-label">Bauvorhaben</label><select class="f-bv">${bvs.map((b) => `<option value="${h(b)}" ${b === d.bvNumber ? "selected" : ""}>${h(bvText(b))}</option>`).join("")}</select>
    <label class="field-label">Abschnitte <span class="muted">(einer, mehrere oder alle)</span></label><div class="chips aw-secs"></div>
    <label class="field-label">Verschieben um</label><div class="aw-step"><button type="button" class="aw-sb" data-d="-1" aria-label="früher">−</button><b class="aw-sv"></b><button type="button" class="aw-sb" data-d="1" aria-label="später">+</button></div>
    <p class="ter-hint aw-prev"></p></div>`);
  const $ = (s) => body.querySelector(s);
  const draw = () => {
    const fs = K.sectionsOf(d.bvNumber);
    // Mehrfachauswahl: „alle“ oder ein bzw. mehrere einzelne Abschnitte
    d.fids = d.fids.filter((id) => fs.some((f) => f.id === id));
    if (d.fids.length === fs.length) d.fids = [];
    $(".aw-secs").innerHTML = [`<button type="button" class="chip ${!d.fids.length ? "on" : ""}" data-f="">alle</button>`,
      ...fs.map((f, i) => `<button type="button" class="chip ${d.fids.includes(f.id) ? "on" : ""}" data-f="${h(f.id)}">Abschnitt ${i + 1}${f.txt ? " · " + h(f.txt) : ""} · ${nf(f.t)} t · ${kwRange(f.von, f.bis)}</button>`)].join("");
    U.$$(".aw-secs .chip", body).forEach((c) => { c.onclick = () => {
      const id = c.dataset.f;
      d.fids = !id ? [] : d.fids.includes(id) ? d.fids.filter((x) => x !== id) : [...d.fids, id];
      draw();
    }; });
    $(".aw-sv").textContent = `${d.wo > 0 ? "+" : d.wo < 0 ? "−" : "±"}${Math.abs(d.wo)} Woche${Math.abs(d.wo) === 1 ? "" : "n"}`;
    const sel = A.sectionsFor(d);
    $(".aw-prev").innerHTML = sel.length ? sel.map((f) => `Abschnitt ${fs.indexOf(f) + 1}: ${kwRange(f.von, f.bis)} → <b>${kwRange(addDays(f.von, d.wo * 7), addDays(f.bis, d.wo * 7))}</b>`).join("<br>") : "";
  };
  $(".f-bv").onchange = (e) => { d.bvNumber = e.target.value; d.fids = []; draw(); };
  U.$$(".aw-sb", body).forEach((b) => { b.onclick = () => { d.wo = Math.max(-52, Math.min(52, d.wo + Number(b.dataset.d))); draw(); }; });
  draw();
  const save = () => {
    if (!d.wo) { toast("Bitte um mindestens eine Woche verschieben.", "warn"); return false; }
    // fid nur noch für ältere Versionen (kennen nur einen Abschnitt oder „alle“)
    A.put("verschiebung", { ...d, fid: d.fids.length === 1 ? d.fids[0] : "" });
    changed();
    return true;
  };
  modal("Verschiebung (Simulation)", body, [
    ...(v ? [{ label: "Löschen", cls: "danger-outline", fn: () => { if (!confirm(`Verschiebung ${bvText(v.bvNumber)} (${A.secLabel(v)}, ${v.wo > 0 ? "+" : "−"}${Math.abs(v.wo)} Wo.) löschen?`)) return false; A.remove("verschiebung", v.id); changed(); } }] : []),
    { label: "Abbrechen", fn: () => {} },
    { label: "Speichern", cls: "primary", fn: save },
  ]);
}
