/* Neues BV erscheint von selbst in der Terminplanung oben „noch ohne Termine“; herausgenommen bleibt herausgenommen.
   Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
(async () => {
  const browser = await H.chromium.launch();
  const syncNow = async (pg) => { await pg.evaluate(async () => (await import("/js/sync.js")).run({ full: false })); await pg.waitForTimeout(300); };
  const A = await H.newDevice(browser, { viewport: { width: 1300, height: 800 } }); const pa = A.page;
  await pa.goto(H.BASE); await H.waitSync(pa);
  console.log("[A legt BV 26777 an]");
  await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(300);
  await pa.click("#toggleAdd"); await pa.waitForSelector("#newNum");
  await pa.fill("#newNum", "26777"); await pa.fill("#newClient", "Muster Neubau GmbH"); await pa.fill("#newPlace", "Musterstadt");
  await pa.click("#addP"); await pa.waitForTimeout(800);
  await syncNow(pa); await syncNow(pa);
  const plan = await pa.evaluate(async () => (await import("/js/bauter.js")).list("plaene").find((p) => p.bvNumber === "26777"));
  assert(plan && plan.id === "auto-26777", "Terminplanung: BV automatisch eingeplant (" + (plan && plan.id) + ")");
  await pa.click("#menuBtn"); await pa.click('#drawerSparten [data-sparte="ter"]'); await pa.waitForTimeout(300); await pa.click("#tabTerPlan"); await pa.waitForTimeout(500);
  assert(/noch ohne Termine/.test(await pa.textContent('.tp [data-bv="26777"]')), "oben „noch ohne Termine“");
  console.log("[PL-Filter: Klick neben das Menü schließt nur das Menü]");
  await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(300);
  await pa.click("#bvPlBtn"); await pa.waitForSelector(".quick-menu");
  await pa.click(".project-item"); await pa.waitForTimeout(400);
  const selId = () => pa.evaluate(async () => (await import("/js/store.js")).S.state.selectedProjectId);
  assert(!(await pa.$(".quick-menu")) && !(await selId()), "Menü zu, BV nicht geöffnet");
  await pa.click(".project-item"); await pa.waitForTimeout(400);
  assert(!!(await selId()), "nächster Klick öffnet das BV");
  console.log("[herausnehmen bleibt herausgenommen]");
  await pa.evaluate(async () => (await import("/js/bauter.js")).removePlan("26777"));
  await syncNow(pa); await syncNow(pa);
  const again = await pa.evaluate(async () => (await import("/js/bauter.js")).list("plaene").some((p) => p.bvNumber === "26777"));
  assert(!again, "nach dem Herausnehmen nicht wieder eingeplant");
  const errs = A.errors.filter((e) => !/Failed to load resource|favicon/.test(e));
  assert(!errs.length, "keine Fehler " + errs.join(" | "));
  await browser.close();
  console.log("neubvtest ok");
})().catch((e) => { console.error(e); process.exit(1); });
