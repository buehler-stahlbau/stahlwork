/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
// Personal → Abwesenheit (BauMon und BauKon): kurze Liste
//  - Standard: nur die nächsten 14 Tage, optional „Alle“ (laufende und kommende)
//  - gleicher Zeitraum + gleiche Art bei mehreren Personen (z. B. Betriebsurlaub) = eine Zeile, aufklappbar
//  - regelmäßige Tage (Schule, Teilzeit-frei) je Person eine Zeile (14 Tage: die Daten, „Alle“: der Rhythmus)
import { addDays, wdName, shortDate } from "./plan-core.js";
import { escapeHtml as h } from "./util.js";

export const ABW_DAYS = 14;

const range = (a) => a.von === a.bis ? `${wdName(a.von)} ${shortDate(a.von)}` : `${wdName(a.von)} ${shortDate(a.von)} – ${wdName(a.bis)} ${shortDate(a.bis)}`;
const names = (xs) => xs.length <= 4 ? xs.join(", ") : `${xs.slice(0, 4).join(", ")} +${xs.length - 4}`;

/* opts:
   items:   [{ id, pid, typ, von, bis, notiz }] – eingetragene Abwesenheiten
   regular: [{ pid, typ, label, text, first }] – je Person/Art eine Zeile (optional)
   t, all, nameOf(pid), label(typ) */
export function abwListHtml({ items, regular = [], t, all, nameOf, label }) {
  const end = addDays(t, ABW_DAYS - 1);
  const vis = items.filter((a) => a.bis >= t && (all || a.von <= end)).sort((a, b) => a.von.localeCompare(b.von) || nameOf(a.pid).localeCompare(nameOf(b.pid), "de"));
  const groups = new Map();
  for (const a of vis) {
    const key = `${a.typ}|${a.von}|${a.bis}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const row = (a) => `<button type="button" class="mon-brow ${a.von <= t && a.bis >= t ? "now" : ""}" data-aid="${h(a.id)}"><span class="mon-brow-main"><b>${h(nameOf(a.pid))}</b> · <span class="abw-tag ${a.typ}">${h(label(a.typ))}</span></span>
      <span class="muted">${h(range(a))}${a.notiz ? " · " + h(a.notiz) : ""}</span></button>`;
  const out = [];
  let gi = 0;
  for (const xs of groups.values()) {
    const a = xs[0];
    if (xs.length === 1) { out.push({ von: a.von, html: row(a) }); continue; }
    const notiz = xs.every((x) => x.notiz && x.notiz === a.notiz) ? a.notiz : "";
    gi++;
    out.push({ von: a.von, html: `<button type="button" class="mon-brow abw-grp ${a.von <= t && a.bis >= t ? "now" : ""}" data-grp="${gi}" aria-expanded="false"><span class="mon-brow-main"><b>${xs.length} Personen</b> · <span class="abw-tag ${a.typ}">${h(label(a.typ))}</span><span class="abw-grp-ico" aria-hidden="true">▾</span></span>
      <span class="muted">${h(range(a))}${notiz ? " · " + h(notiz) : ""} · ${h(names(xs.map((x) => nameOf(x.pid))))}</span></button>
      <div class="abw-grp-list" data-grp-list="${gi}" hidden>${xs.map(row).join("")}</div>` });
  }
  for (const r of regular) out.push({ von: all ? "9999" : r.first || "9999", html: `<button type="button" class="mon-brow abw-reg" data-reg="${h(r.pid)}" data-regtyp="${h(r.typ)}" data-first="${h(r.first || "")}"><span class="mon-brow-main"><b>${h(nameOf(r.pid))}</b> · <span class="abw-tag ${r.typ}">${h(r.label)}</span></span>
      <span class="muted">${h(r.text)}</span></button>` });
  out.sort((a, b) => a.von.localeCompare(b.von));
  const head = `<div class="seg abw-range" role="group" aria-label="Zeitraum"><button type="button" data-r="14" class="${all ? "" : "on"}">${ABW_DAYS} Tage</button><button type="button" data-r="all" class="${all ? "on" : ""}">Alle</button></div>`;
  return head + (out.map((x) => x.html).join("") || `<p class="muted">${all ? "Niemand abwesend eingetragen." : `In den nächsten ${ABW_DAYS} Tagen ist niemand abwesend.`}</p>`);
}

// Klicks: Zeitraum umschalten, Gruppen auf-/zuklappen
export function wireAbwList(card, { onRange }) {
  card.querySelectorAll(".abw-range [data-r]").forEach((b) => { b.onclick = () => onRange(b.dataset.r === "all"); });
  card.querySelectorAll("[data-grp]").forEach((b) => {
    b.onclick = () => {
      const l = card.querySelector(`[data-grp-list="${b.dataset.grp}"]`);
      l.hidden = !l.hidden;
      b.setAttribute("aria-expanded", String(!l.hidden));
      b.classList.toggle("open", !l.hidden);
    };
  });
}
