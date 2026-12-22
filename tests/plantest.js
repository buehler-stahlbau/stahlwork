/* Planungen am PC: Zeitleiste bleibt beim Herunterscrollen stehen (BauMon, BauKon, BauTer);
   BauMon Kompakt: Abwesenheit per Pfeil ein-/ausklappbar. Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
(async () => {
  const browser = await H.chromium.launch();
  const D = await H.newDevice(browser, { viewport: { width: 1400, height: 600 } });
  const pg = D.page;
  await pg.goto(H.BASE); await H.waitSync(pg);
  await pg.evaluate(async () => {
    const M = await import("/js/baumon.js"), K = await import("/js/baukon.js"), T = await import("/js/bauter.js");
    const today = M.today();
    for (let i = 0; i < 18; i++) {
      const m = M.put("monteure", { name: "Monteur " + String(i).padStart(2, "0"), aktiv: true });
      const t = M.put("trupps", { name: "", fuehrerId: m.id, monteure: [m.id] });
      M.put("einsaetze", { truppId: t.id, bvNumber: "990" + String(i).padStart(2, "0"), baustelle: "Muster " + i, von: today, bis: today, monteure: [m.id], off: {} });
      if (i < 3) M.put("abwesenheiten", { monteurId: m.id, typ: "urlaub", von: today, bis: today });
      K.put("konstrukteure", { name: "Konstrukteur " + i, aktiv: true });
      T.put("plaene", { bvNumber: "880" + String(i).padStart(2, "0"), baustelle: "Beispiel " + i });
    }
  });
  const open = async (sp, tab) => { await pg.click("#menuBtn"); await pg.click(`#drawerSparten [data-sparte="${sp}"]`); await pg.waitForTimeout(300); await pg.click(tab); await pg.waitForTimeout(500); };
  // Kopf sichtbar direkt unter der Kopfleiste, nach Scrollen
  const check = async (label, gridSel, headSel) => {
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(150);
    const gTop = await pg.$eval(gridSel, (g) => g.getBoundingClientRect().top + window.scrollY);
    await pg.evaluate((y) => window.scrollTo(0, y), gTop + 250); await pg.waitForTimeout(200);
    const r = await pg.evaluate(([gs, hs]) => {
      const bar = document.querySelector(".appbar").getBoundingClientRect().bottom;
      const c = document.querySelector(gs).querySelector(hs).getBoundingClientRect();
      const g = document.querySelector(gs).getBoundingClientRect();
      return { bar, top: c.top, gTop: g.top, gBot: g.bottom, bottom: c.bottom };
    }, [gridSel, headSel]);
    assert(r.gTop < r.bar && Math.abs(r.top - r.bar) <= 2 && r.bottom <= r.gBot + 1, `${label}: Zeitleiste bleibt oben stehen (${Math.round(r.top)} ≈ ${Math.round(r.bar)})`);
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(200);
    const y0 = await pg.$eval(gridSel, (g) => getComputedStyle(g).getPropertyValue("--sy").trim());
    assert(y0 === "0px", `${label}: oben wieder an ursprünglicher Stelle`);
  };

  await open("mon", "#tabMonPlan");
  await pg.click('[data-zoom="kompakt"]'); await pg.waitForTimeout(300);
  const abwRows = () => pg.$$eval(".gantt .g-abw", (x) => x.length);
  assert(await pg.$("#abwFold") && (await abwRows()) > 0, "Kompakt: Pfeil an Abwesenheit, Zeilen sichtbar");
  await pg.screenshot({ path: H.OUT + "/plan-mon-offen.png" });
  await pg.click("#abwFold"); await pg.waitForTimeout(300);
  assert((await abwRows()) === 0 && (await pg.$eval("#abwFold", (b) => b.getAttribute("aria-expanded"))) === "false", "Kompakt: Abwesenheit eingeklappt");
  assert(await pg.$("#abwAdd"), "+ Abwesenheit bleibt sichtbar");
  await pg.click('[data-zoom="personal"]'); await pg.waitForTimeout(300);
  assert(!(await pg.$("#abwFold")) && (await abwRows()) > 0, "Personal: kein Pfeil, Abwesenheit sichtbar");
  await pg.click('[data-zoom="kompakt"]'); await pg.waitForTimeout(300);
  assert((await abwRows()) === 0, "Kompakt: eingeklappt bleibt gemerkt");
  await pg.click("#abwFold"); await pg.waitForTimeout(300);
  assert((await abwRows()) > 0, "Kompakt: wieder ausgeklappt");
  await check("BauMon Kompakt", ".gantt", ".g-week");
  await pg.click('[data-zoom="personal"]'); await pg.waitForTimeout(300);
  await check("BauMon Personal", ".gantt", ".g-week");
  { // seitlich scrollen: Kopf bleibt stehen
    await pg.$eval(".g-scroll", (s) => { s.scrollLeft = 200; });
    const gTop = await pg.$eval(".gantt", (g) => g.getBoundingClientRect().top + window.scrollY);
    await pg.evaluate((y) => window.scrollTo(0, y), gTop + 300); await pg.waitForTimeout(200);
    await pg.screenshot({ path: H.OUT + "/plan-mon-scroll.png" });
    const ok = await pg.evaluate(() => { const bar = document.querySelector(".appbar").getBoundingClientRect().bottom; const el = document.elementFromPoint(400, bar + 15); return !!(el && el.closest(".g-week, .g-day")); });
    assert(ok, "BauMon: Zeitleiste liegt über den Balken");
  }
  await open("kon", "#tabKonPlan");
  await check("BauKon", ".gantt.kon", ".g-month");
  await pg.screenshot({ path: H.OUT + "/plan-kon.png" });
  { // Zuteilung nur mit vorhandenem BV (kein Freitext)
    await pg.evaluate((a) => window.__quickCreateBV(a), { num: "26071", client: "Musterbau GmbH", place: "Talheim", geo: { place: "Talheim", lat: 48.5, lon: 8.6 } });
    const n0 = await pg.evaluate(async () => (await import("/js/baukon.js")).list("zuteilungen").length);
    await pg.click("#konNew"); await pg.waitForSelector(".mon-modal .site-in");
    await pg.selectOption(".mon-modal .f-k", { index: 1 });
    await pg.fill(".mon-modal .site-in", "Freitextbau");
    await pg.click('.mon-modal .mon-modal-foot >> text="Anlegen"'); await pg.waitForTimeout(300);
    const n1 = await pg.evaluate(async () => (await import("/js/baukon.js")).list("zuteilungen").length);
    assert(n1 === n0 && await pg.locator(".mon-modal .site-in").count() === 1, "BauKon: Freitext ohne BV wird nicht angelegt, Fenster bleibt offen");
    assert(/aus der Liste wählen/.test(await pg.textContent("body")), "BauKon: Hinweis BV wählen");
    await pg.fill(".mon-modal .site-in", "26071"); await pg.waitForTimeout(200);
    await pg.click('.mon-modal .site-list .place-opt[data-n="26071"]');
    await pg.click('.mon-modal .mon-modal-foot >> text="Anlegen"'); await pg.waitForTimeout(300);
    const z = await pg.evaluate(async () => (await import("/js/baukon.js")).list("zuteilungen").find((x) => x.bvNumber === "26071"));
    assert(z && /Musterbau/.test(z.baustelle || ""), "BauKon: Zuteilung mit BV angelegt (" + (z && z.baustelle) + ")");
  }
  await open("ter", "#tabTerPlan");
  await check("BauTer", ".tp", ".mon");
  { const gTop = await pg.$eval(".tp", (g) => g.getBoundingClientRect().top + window.scrollY); await pg.evaluate((y) => window.scrollTo(0, y), gTop + 200); await pg.waitForTimeout(200); await pg.screenshot({ path: H.OUT + "/plan-ter.png" }); }

  // Handy: kein Mitführen
  await pg.setViewportSize({ width: 390, height: 700 }); await pg.waitForTimeout(300);
  await open("mon", "#tabMonPlan");
  const gTop = await pg.$eval(".gantt", (g) => g.getBoundingClientRect().top + window.scrollY);
  await pg.evaluate((y) => window.scrollTo(0, y), gTop + 250); await pg.waitForTimeout(200);
  assert((await pg.$eval(".gantt", (g) => getComputedStyle(g).getPropertyValue("--sy").trim() || "0px")) === "0px", "Handy: Zeitleiste scrollt normal mit");

  const errs = D.errors.filter((e) => !/Failed to load resource|favicon/.test(e));
  assert(!errs.length, "keine Fehler " + errs.join(" | "));
  await browser.close();
  console.log("plantest ok");
})().catch((e) => { console.error(e); process.exit(1); });
