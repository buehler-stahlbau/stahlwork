/* =========================================================
   Planung – gemeinsame Grundlage für BauMon und BauKon
   Datum (Tage als "JJJJ-MM-TT"), Kalenderwochen, Feiertage Baden-Württemberg
========================================================= */
export function dayStr(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
export function today() { return dayStr(new Date()); }
export function parseDay(s) { const [y, mo, d] = s.split("-").map(Number); return new Date(y, mo - 1, d, 12); }
export function addDays(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return dayStr(d); }
export function mondayOf(s) { const d = parseDay(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return dayStr(d); }
export function isoWeek(s) {
  const d = parseDay(s);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4, 12);
  return 1 + Math.round(((d - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}
export const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
export function wdName(s) { return WD[parseDay(s).getDay()]; }
export function shortDate(s) { const d = parseDay(s); return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`; }
export function longDate(s) { const d = parseDay(s); return `${WD[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`; }

/* ---------- Krank geht vor Urlaub ----------
   Wer im Urlaub krank wird, bekommt den Urlaubstag zurück: Krank überschreibt Urlaub an diesen Tagen
   (unabhängig davon, was zuerst eingetragen wurde). Der Urlaub wird gekürzt bzw. geteilt, nicht verschoben.
   recs: alle Abwesenheiten (Objekt id -> Datensatz), who: Feld der Person. Gibt true zurück, wenn sich etwas geändert hat. */
export function krankVorUrlaub(recs, who, tomb) {
  const byP = new Map();
  for (const a of Object.values(recs)) {
    if (!a[who] || !a.von || !a.bis) continue;
    if (!byP.has(a[who])) byP.set(a[who], []);
    byP.get(a[who]).push(a);
  }
  let changed = false;
  const now = Date.now();
  for (const items of byP.values()) {
    const kr = items.filter((a) => a.typ === "krank");
    if (!kr.length) continue;
    for (const u of items.filter((a) => a.typ === "urlaub")) {
      let parts = [[u.von, u.bis]];
      for (const k of kr) {
        const next = [];
        for (const [v, b] of parts) {
          if (k.bis < v || k.von > b) { next.push([v, b]); continue; }
          if (v < k.von) next.push([v, addDays(k.von, -1)]);
          if (b > k.bis) next.push([addDays(k.bis, 1), b]);
        }
        parts = next;
      }
      if (parts.length === 1 && parts[0][0] === u.von && parts[0][1] === u.bis) continue;
      changed = true;
      if (!parts.length) { delete recs[u.id]; tomb[u.id] = now; continue; }
      parts.forEach(([v, b], i) => {
        const id = i === 0 ? u.id : `${u.id}-k${i}`.slice(0, 64);
        recs[id] = { ...u, id, von: v, bis: b, updatedAt: u.updatedAt || 0 };
      });
    }
  }
  return changed;
}

/* ---------- Feiertage Baden-Württemberg ---------- */
function easter(y) { // Gaußsche Osterformel (gregorianisch)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), hh = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - hh - k) % 7, m = Math.floor((a + 11 * hh + 22 * l) / 451);
  const month = Math.floor((hh + l - 7 * m + 114) / 31), day = ((hh + l - 7 * m + 114) % 31) + 1;
  return dayStr(new Date(y, month - 1, day, 12));
}
const holCache = new Map();
export function holidaysBW(y) {
  if (holCache.has(y)) return holCache.get(y);
  const o = easter(y);
  const list = {
    [`${y}-01-01`]: "Neujahr", [`${y}-01-06`]: "Heilige Drei Könige", [addDays(o, -2)]: "Karfreitag", [addDays(o, 1)]: "Ostermontag",
    [`${y}-05-01`]: "Tag der Arbeit", [addDays(o, 39)]: "Christi Himmelfahrt", [addDays(o, 50)]: "Pfingstmontag", [addDays(o, 60)]: "Fronleichnam",
    [`${y}-10-03`]: "Tag der Deutschen Einheit", [`${y}-11-01`]: "Allerheiligen", [`${y}-12-25`]: "1. Weihnachtstag", [`${y}-12-26`]: "2. Weihnachtstag",
  };
  holCache.set(y, list);
  return list;
}
export function holiday(day) { return holidaysBW(Number(day.slice(0, 4)))[day] || ""; }


/* ---------- Schulferien Baden-Württemberg ----------
   Nur zur Orientierung (dann kommen eher Urlaubsanträge): in der Planung wird die Tageszeile leicht hinterlegt.
   Termine aus öffentlichen Ferienkalendern – mit „?“ markierte Angaben weichen je Quelle ab, bitte bei Bedarf
   mit dem Kultusministerium abgleichen und hier anpassen. Faschingsferien (Woche um Rosenmontag) werden berechnet. */
const FERIEN_BW = [
  ["2025-10-27", "2025-10-31", "Herbstferien"], ["2025-12-22", "2026-01-05", "Weihnachtsferien"],
  ["2026-03-30", "2026-04-11", "Osterferien"], ["2026-05-26", "2026-06-05", "Pfingstferien"], ["2026-07-30", "2026-09-12", "Sommerferien"],
  ["2026-10-26", "2026-10-30", "Herbstferien"], ["2026-12-23", "2027-01-09", "Weihnachtsferien"],
  ["2027-03-30", "2027-04-03", "Osterferien"], ["2027-05-18", "2027-05-29", "Pfingstferien"], ["2027-07-29", "2027-09-11", "Sommerferien"],
  ["2027-11-02", "2027-11-06", "Herbstferien"], ["2027-12-23", "2028-01-08", "Weihnachtsferien"],
  ["2028-04-18", "2028-04-22", "Osterferien"], /* ? teils 13.04.–22.04. */ ["2028-06-06", "2028-06-17", "Pfingstferien"], ["2028-07-27", "2028-09-09", "Sommerferien"],
  ["2028-10-30", "2028-11-03", "Herbstferien"], /* ? */ ["2028-12-23", "2029-01-05", "Weihnachtsferien"], /* ? */
  ["2029-03-26", "2029-04-07", "Osterferien"], /* ? */ ["2029-05-22", "2029-06-01", "Pfingstferien"], /* ? */ ["2029-07-26", "2029-09-08", "Sommerferien"],
  ["2029-10-29", "2029-11-02", "Herbstferien"], /* ? */
];
export function schoolHoliday(day) {
  const y = Number(day.slice(0, 4));
  // Faschingsferien: Woche des Rosenmontags (Mo–Fr; Rosenmontag = Ostersonntag − 48 Tage)
  const rm = addDays(easter(y), -48);
  if (day >= rm && day <= addDays(rm, 4)) return "Faschingsferien";
  for (const [v, b, n] of FERIEN_BW) if (day >= v && day <= b) return n;
  return "";
}

// Kurzformen der Feiertage für die schmale Tagesspalte
export const HOL_SHORT = { "Heilige Drei Könige": "Hl. 3 Kön.", "Ostermontag": "Ostermo.", "Tag der Arbeit": "1. Mai", "Christi Himmelfahrt": "Himmelf.",
  "Pfingstmontag": "Pfingstmo.", "Fronleichnam": "Fronleichn.", "Tag der Deutschen Einheit": "Dt. Einheit", "Allerheiligen": "Allerheil.",
  "1. Weihnachtstag": "1. Weihn.", "2. Weihnachtstag": "2. Weihn.", "Karfreitag": "Karfr." };
