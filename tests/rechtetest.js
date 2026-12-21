/* Rechte: alle Module einer Person aus (vorübergehend gesperrt) – Person bleibt in der Liste, kein Zugriff,
   kein „Ablage verlassen“, nach dem Einschalten sofort wieder Zugriff. Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
(async () => {
  const browser = await H.chromium.launch();
  const syncNow = async (pg) => { await pg.evaluate(async () => (await import("/js/sync.js")).run({ full: true })); await pg.waitForTimeout(300); };
  const A = await H.newDevice(browser); const pa = A.page;
  await pa.goto(H.BASE); await H.waitSync(pa);
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  await pa.click("#rNew"); await pa.waitForSelector(".mon-modal .e-mail"); await pa.fill(".mon-modal .e-mail", "p@firma.test");
  await pa.click('.mon-modal .mon-modal-foot >> text="Hinzufügen"'); await pa.waitForTimeout(400);
  await syncNow(pa);

  const P = await H.newDevice(browser, { user: "p@firma.test", name: "Planer, Paul" }); const pp = P.page;
  await pp.goto(H.BASE + "manifest.webmanifest");
  await pp.goto(`${H.BASE}?ablage=drv1~${H.findByPath("Stahlwork").id}~Nutzer%2C%20Test`); await pp.waitForTimeout(1500);
  await pp.goto(H.BASE); await H.waitSync(pp);
  assert(!(await pp.$(".boot-fail")), "P: Zugriff (BauDoc)");

  console.log("[A schaltet alle Rechte von P aus]");
  await pa.click('tr[data-mail="p@firma.test"]'); await pa.waitForSelector(".mon-modal .e-doc");
  await pa.click('.mon-modal .e-doc [data-t=""]');
  await pa.click('.mon-modal .mon-modal-foot >> text="Speichern"'); await pa.waitForTimeout(400);
  assert((pa.__dialogs || []).some((m) => /Alle Rechte von .* ausschalten/.test(m)), "Rückfrage vor „alle aus“");
  await syncNow(pa);
  const rj = JSON.parse(H.findByPath("Stahlwork/rechte.json").content.toString());
  const u = rj.users["p@firma.test"];
  assert(u && !u.doc && !u.mon && !u.kon && !u.ter && !u.tag, "P bleibt in rechte.json, alle Module aus");
  assert(await pa.locator('tr[data-mail="p@firma.test"]').count() === 1, "P steht weiter in der Liste");

  await syncNow(pp); await pp.waitForTimeout(300);
  await pp.waitForSelector(".boot-fail");
  assert(/Vorübergehend gesperrt/.test(await pp.textContent(".boot-fail")), "P: „Vorübergehend gesperrt“");
  assert(!(await pp.$("#accLeave")), "P: kein „Gemeinsame Ablage verlassen“");
  await pp.screenshot({ path: H.OUT + "/rechte-gesperrt.png" });
  const share = await pa.evaluate(async () => { const s = await import("/js/sync.js"); const S = (await import("/js/store.js")).S; return s.shareSig(S.state.rightsData, "p@firma.test", "x"); });
  assert(/^rechte:r#/.test(share), "Freigabe: nur Rechte-Datei lesen (" + share + ")");

  console.log("[A schaltet BauMon wieder ein]");
  await pa.click('tr[data-mail="p@firma.test"]'); await pa.waitForSelector(".mon-modal .e-mon");
  await pa.click('.mon-modal .e-mon [data-t="edit"]');
  await pa.click('.mon-modal .mon-modal-foot >> text="Speichern"'); await pa.waitForTimeout(400);
  await syncNow(pa);
  await pp.click("#accRetry"); await pp.waitForTimeout(1500);
  assert(!(await pp.$(".boot-fail")), "P: wieder Zugriff");
  const rp = await pp.evaluate(async () => (await import("/js/store.js")).S.state.rights);
  assert(rp.mon && rp.monEdit && !rp.doc, "P: BauMon an");

  console.log("[BauMon nur lesen – Fenster springt beim Umschalten nicht]");
  await pa.click('tr[data-mail="p@firma.test"]'); await pa.waitForSelector(".mon-modal .e-mon");
  const hgt = () => pa.$eval(".mon-modal .r-form", (f) => f.getBoundingClientRect().height);
  const h0 = await hgt();
  await pa.click('.mon-modal .e-mon [data-t="read"]'); const h1 = await hgt();
  await pa.click('.mon-modal .e-mon [data-t="edit"]'); const h2 = await hgt();
  await pa.click('.mon-modal .e-mon [data-t="read"]');
  assert(h0 === h1 && h1 === h2, `Fensterhöhe bleibt gleich (${h0}/${h1}/${h2})`);
  const tagB = await pa.$$eval(".mon-modal .e-tag button", (bs) => bs.map((b) => (b.disabled ? "x" : "") + (b.classList.contains("on") ? "*" : "") + b.dataset.t).join(","));
  assert(tagB === "x,*read,write", "BauMon lesen: BauTag mindestens lesen, schreiben wählbar (" + tagB + ")");
  await pa.click('.mon-modal .mon-modal-foot >> text="Speichern"'); await pa.waitForTimeout(400);
  await syncNow(pa);
  assert(await pa.$eval('tr[data-mail="p@firma.test"]', (tr) => /lesen/.test(tr.innerHTML)), "Liste: BauMon lesen (Auge)");
  const share2 = await pa.evaluate(async () => { const s = await import("/js/sync.js"); const S = (await import("/js/store.js")).S; return s.shareSig(S.state.rightsData, "p@firma.test", "x"); });
  assert(/mon:r/.test(share2) && !/mon:w/.test(share2), "Freigabe: BauMon lesen (" + share2 + ")");
  await syncNow(pp); await syncNow(pp);
  const rp2 = await pp.evaluate(async () => { const S = (await import("/js/store.js")).S; const M = await import("/js/baumon.js"); return { r: S.state.rights, ed: M.canEdit() }; });
  assert(rp2.r.mon && !rp2.r.monEdit && !rp2.ed && !rp2.r.tagAdmin, "P: BauMon nur lesen (nicht bearbeiten, BauTag nicht verwalten)");
  await pp.click("#menuBtn"); await pp.click('#drawerSparten [data-sparte="mon"]'); await pp.waitForTimeout(500);
  assert(!(await pp.$("#monNew")) && /nur Leserecht/.test(await pp.textContent(".page-head")), "P: kein „+ Einsatz“, „nur Leserecht“");

  console.log("[neue Person ohne Modul geht weiterhin nicht]");
  await pa.click("#rNew"); await pa.waitForSelector(".mon-modal .e-mail"); await pa.fill(".mon-modal .e-mail", "q@firma.test");
  await pa.click('.mon-modal .e-doc [data-t=""]');
  await pa.click('.mon-modal .mon-modal-foot >> text="Hinzufügen"'); await pa.waitForTimeout(300);
  assert(await pa.$(".mon-modal .e-mail"), "Neu ohne Modul: Fenster bleibt offen");

  const errs = [...A.errors, ...P.errors].filter((e) => !/Failed to load resource|favicon/.test(e));
  assert(!errs.length, "keine Fehler " + errs.join(" | "));
  await browser.close();
  console.log("rechtetest ok");
})().catch((e) => { console.error(e); process.exit(1); });
