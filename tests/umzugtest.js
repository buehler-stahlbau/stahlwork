/* Umzug der Ablage: Sperre/Abbrechen, Kopie in das OneDrive eines zweiten Kontos, Kennungen umgeschrieben,
   Rechte übernommen, Geräte wechseln selbst, lokale Eingaben gehen nicht verloren. Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
const addD = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const syncNow = (pg) => pg.evaluate(async () => (await import("/js/sync.js")).run({ full: true })).then(() => pg.waitForTimeout(300));
const NEU = "neu@firma.test";
const tree = (rootId) => { const out = []; const walk = (id) => { for (const k of H.children(id)) { out.push(k); if (k.folder) walk(k.id); } }; walk(rootId); return out; };
(async () => {
  H.acl.on = true; // Zugriffsprüfung wie OneDrive
  const browser = await H.chromium.launch();
  const errs = [];
  console.log("[A: Besitzer, Daten in allen Modulen]");
  const A = await H.newDevice(browser); const pa = A.page; errs.push(A.errors);
  await pa.goto(H.BASE); await H.waitSync(pa);
  await pa.evaluate((a) => window.__quickCreateBV(a), { num: "26051", client: "Musterbau GmbH", place: "Talheim", geo: { place: "Talheim", lat: 48.5, lon: 8.6 } });
  await pa.evaluate(async ([d1, d2]) => {
    const st = await import("/js/store.js");
    const p = st.findByNumber("26051");
    const doc = { id: "20261201-120000-bbbb2222", title: "Rohbau OG", date: new Date().toISOString(), updatedAt: Date.now(), entries: [{ id: "e1", description: "Träger montiert", images: [], updatedAt: Date.now() }], remote: {} };
    if (!Array.isArray(p.docs)) p.docs = [];
    p.docs.push(doc); st.touchDoc(p, doc);
    const M = await import("/js/baumon.js"), T = await import("/js/bauter.js");
    const m1 = M.put("monteure", { name: "Muster", aktiv: true });
    const t1 = M.put("trupps", { name: "", fuehrerId: m1.id, monteure: [m1.id] });
    M.put("einsaetze", { truppId: t1.id, bvNumber: "26051", baustelle: "26051", von: d1, bis: d2, monteure: [m1.id], off: {} });
    T.put("montage", { bvNumber: "26051", von: d1, bis: d2, txt: "Halle" });
  }, [addD(-3), addD(3)]);
  await syncNow(pa); await syncNow(pa);
  const bvf = JSON.parse(H.findByPath("Stahlwork/_BV/bauvorhaben.json").content.toString());
  const key = Object.keys(bvf.bv).find((k) => bvf.bv[k].number === "26051");
  const folderOld = bvf.bv[key].folder;
  assert(folderOld && H.findByPath("Stahlwork/BauDoc/_daten/bv-" + folderOld + ".json"), "BauDoc-Ordner und Datendatei vorhanden");
  const fold = H.items.get(folderOld);
  H.putFile(H.ensurePath(H.pathOf(fold) + "/Bilder").id, "Foto 1.jpg", Buffer.alloc(5000, 7));
  H.putFile(H.ensurePath("Stahlwork/BauMon/Montageplanung").id, "Plan gross.pdf", Buffer.alloc(5 * 1024 * 1024 + 123, 3)); // > 4 MB: Upload in Teilen

  console.log("[A legt B an (BauMon), B tritt bei]");
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  assert(await pa.locator(".umzug-card:not(.open)").count() === 1, "Umzug-Karte zugeklappt");
  await pa.click(".umzug-card .fold-head");
  assert(await pa.locator(".umzug-card #uzOn").isVisible(), "Umzug-Karte: Konto der neuen Ablage verbinden");
  await pa.click("#rNew"); await pa.waitForSelector(".mon-modal .e-mail"); await pa.fill(".mon-modal .e-mail", "b@firma.test");
  await pa.click('.mon-modal .e-mon [data-t="edit"]');
  await pa.click('.mon-modal .mon-modal-foot >> text="Hinzufügen"'); await pa.waitForTimeout(400);
  await syncNow(pa);
  const B = await H.newDevice(browser, { user: "b@firma.test", name: "Bauer, Ben" }); const pb = B.page; errs.push(B.errors);
  await pb.goto(H.BASE + "manifest.webmanifest");
  await pb.goto(`${H.BASE}?ablage=drv1~${H.findByPath("Stahlwork").id}~Nutzer%2C%20Test~${H.findByPath("Stahlwork/rechte.json").id}`); await pb.waitForTimeout(1500);
  await pb.goto(H.BASE); await H.waitSync(pb);
  assert(await pb.evaluate(async () => (await import("/js/store.js")).S.state.rights.mon), "B: BauMon");

  console.log("[Sperre von außen gesetzt → Abbrechen]");
  const rFile = H.findByPath("Stahlwork/rechte.json");
  const r0 = JSON.parse(rFile.content.toString());
  H.putFile(rFile.parentId, "rechte.json", JSON.stringify({ ...r0, umzug: { state: "sperre" } }, null, 1));
  await syncNow(pa);
  await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(300);
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".umzug-card #uzStop");
  assert(/nicht abgeschlossen/.test(await pa.textContent(".umzug-card")), "Karte zeigt: begonnen, gesperrt");
  await pa.click("#uzStop"); await pa.waitForTimeout(500);
  assert(!JSON.parse(H.findByPath("Stahlwork/rechte.json").content.toString()).umzug, "Abbrechen: Sperre aufgehoben");

  console.log("[Konto der neuen Ablage verbinden, alter Rest im Ziel]");
  H.driveOf(NEU);
  H.putFile(H.ensurePath("Stahlwork/Alt", "drv-neufirmatest").id, "rest.txt", "alt");
  await pa.evaluate((n) => { localStorage.setItem("__owner", n); localStorage.setItem("__ownerName", "Ablage, Neu"); localStorage.setItem("stahlwork-besitzer-konto", n); }, NEU);
  await pa.reload(); await H.waitSync(pa);
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.click(".umzug-card .fold-head"); await pa.waitForSelector(".umzug-card #uzGo");
  assert(/Ablage, Neu/.test(await pa.textContent(".umzug-card")), "Konto der neuen Ablage angezeigt");

  // B gibt etwas ein, ohne abzugleichen (liegt nur auf dem Gerät)
  await pb.evaluate(async (d) => { const M = await import("/js/baumon.js"); M.put("abwesenheiten", { monteurId: M.list("monteure")[0].id, typ: "urlaub", von: d, bis: d }); }, addD(5));

  console.log("[Umzug]");
  await pa.evaluate(async () => { (await import("/js/umzug.js")).opts.wait = 0; });
  pa.__dialogs = [];
  await pa.click("#uzGo");
  await pa.waitForFunction(() => !document.querySelector("#busy") || document.querySelector("#busy").style.display === "none", null, { timeout: 60000 }).catch(() => {});
  for (let i = 0; i < 60 && !(pa.__dialogs || []).some((m) => /Umzug (abgeschlossen|nicht abgeschlossen)/.test(m)); i++) await pa.waitForTimeout(500);
  console.log("   Fenster:", (pa.__dialogs || []).map((m) => m.split("\n")[0]).join(" | "));
  assert((pa.__dialogs || []).some((m) => /schon einen Ordner/.test(m)), "Rückfrage: vorhandener Ordner im Ziel");
  assert((pa.__dialogs || []).some((m) => /Umzug abgeschlossen/.test(m)), "Umzug abgeschlossen");

  const oldR = JSON.parse(H.findByPath("Stahlwork/rechte.json").content.toString());
  assert(oldR.umzug && oldR.umzug.state === "fertig" && oldR.umzug.ziel.driveId === "drv-neufirmatest", "alte Ablage: umzug fertig → neues Ziel");
  const newRoot = H.findByPath("Stahlwork", "drv-neufirmatest");
  assert(newRoot.id === oldR.umzug.ziel.itemId && !H.findByPath("Stahlwork/Alt", "drv-neufirmatest"), "Ziel: neuer Ordner, alter Rest entfernt");
  const oldTree = tree(H.findByPath("Stahlwork").id).filter((x) => !(x.parentId === H.findByPath("Stahlwork").id && /^(rechte|gemeinsame-ablage)\.json$/.test(x.name)));
  const newTree = tree(newRoot.id).filter((x) => !(x.parentId === newRoot.id && x.name === "rechte.json") && x.name !== "umzug.json");
  assert(oldTree.filter((x) => !x.folder).length === newTree.filter((x) => !x.folder).length, `gleich viele Dateien (${newTree.filter((x) => !x.folder).length})`);
  const big = H.findByPath("Stahlwork/BauMon/Montageplanung/Plan gross.pdf", "drv-neufirmatest");
  assert(big && big.content.length === 5 * 1024 * 1024 + 123 && big.content[100] === 3, "große Datei vollständig (Upload in Teilen)");
  const oldIds = new Set(tree(H.findByPath("Stahlwork").id).filter((x) => x.folder).map((x) => x.id));
  const leaks = newTree.filter((x) => !x.folder && /\.json$/.test(x.name)).filter((x) => { const t = x.content.toString(); return [...oldIds].some((id) => t.includes('"' + id + '"')); });
  assert(!leaks.length, "keine alten Ordnerkennungen mehr in den Daten " + leaks.map((x) => x.name).join(", "));
  const folderNew = JSON.parse(H.findByPath("Stahlwork/_BV/bauvorhaben.json", "drv-neufirmatest").content.toString()).bv[key].folder;
  assert(folderNew && folderNew !== folderOld && H.items.get(folderNew).drive === "drv-neufirmatest", "BV zeigt auf den neuen Doku-Ordner");
  assert(H.findByPath("Stahlwork/BauDoc/_daten/bv-" + folderNew + ".json", "drv-neufirmatest"), "Datendatei umbenannt (bv-<neuer Ordner>.json)");
  const nr = JSON.parse(H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest").content.toString());
  assert(nr.admins.includes(H.OWNER) && nr.users[H.OWNER] && nr.users[H.OWNER].own && nr.users["b@firma.test"].mon && !nr.umzug && !nr.users[NEU], "neue Rechte: bisheriger Besitzer Admin, B übernommen");
  assert(newRoot.by === NEU, "neuer Hauptordner vom neuen Konto angelegt (Besitzer)");

  console.log("[A ist gewechselt]");
  const abA = await pa.evaluate(() => JSON.parse(localStorage.getItem("stahlwork-ablage") || "null"));
  assert(abA && abA.driveId === "drv-neufirmatest" && abA.itemId === newRoot.id, "A nutzt die neue Ablage");
  await syncNow(pa);
  const sa = await pa.evaluate(async () => { const S = (await import("/js/store.js")).S; const s = await import("/js/sync.js"); return { kind: s.status.kind, msg: s.status.message, admin: S.state.rights.admin, mon: S.state.rights.mon, p: (S.state.projects || []).find((x) => x.number === "26051") }; });
  assert(sa.kind === "idle" && sa.admin && sa.mon, "A: Abgleich ok, Admin, BauMon (" + sa.kind + " " + (sa.msg || "") + ")");
  assert(sa.p && sa.p.remote && sa.p.remote.folderId === folderNew && (sa.p.docs || []).some((d) => d.title === "Rohbau OG"), "A: BV mit Doku in der neuen Ablage");
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  assert(await pa.locator(".umzug-card").count() === 0, "Umzug-Karte weg (gemeinsame Ablage)");
  // Admin in einer gemeinsamen Ablage: kein Umzug, auch nicht bei Sperre (Rechte-Datei schreibt nur der Besitzer)
  const nrFile = H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest");
  const nr0 = nrFile.content.toString();
  H.putFile(nrFile.parentId, "rechte.json", JSON.stringify({ ...JSON.parse(nr0), umzug: { state: "sperre" } }, null, 1), NEU);
  await syncNow(pa);
  await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(300);
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  const blk = await pa.evaluate(async () => ({ st: (await import("/js/store.js")).S.state.umzug, why: (await import("/js/umzug.js")).blocker() }));
  assert(blk.st === "sperre" && await pa.locator(".umzug-card").count() === 0, "Admin, gemeinsame Ablage, Sperre: keine Umzug-Karte (" + blk.st + ")");
  assert(/nur der Besitzer/.test(blk.why || ""), "Admin, gemeinsame Ablage: Umzug gesperrt (" + blk.why + ")");
  H.putFile(nrFile.parentId, "rechte.json", nr0, NEU);
  await syncNow(pa);
  assert(await pa.evaluate(async () => (await import("/js/store.js")).S.state.umzug) == null, "Sperre wieder weg");

  console.log("[B wechselt beim nächsten Abgleich, lokale Eingabe kommt mit]");
  await syncNow(pb); await syncNow(pb);
  const abB = await pb.evaluate(() => JSON.parse(localStorage.getItem("stahlwork-ablage") || "null"));
  assert(abB && abB.driveId === "drv-neufirmatest", "B nutzt die neue Ablage");
  const sb = await pb.evaluate(async () => { const s = await import("/js/sync.js"); return s.status.kind + " " + (s.status.message || ""); });
  assert(/^idle/.test(sb), "B: Abgleich ok (" + sb + ")");
  const monNew = tree(H.findByPath("Stahlwork/BauMon", "drv-neufirmatest").id).filter((x) => !x.folder && /\.json$/.test(x.name)).map((x) => x.content.toString()).join("");
  assert(/"urlaub"/.test(monNew) && /"Muster"/.test(monNew), "B: Abwesenheit (nur auf dem Gerät eingegeben) jetzt in der neuen Ablage");
  const oldMon = tree(H.findByPath("Stahlwork/BauMon").id).filter((x) => !x.folder && /\.json$/.test(x.name)).map((x) => x.content.toString()).join("");
  assert(!/"urlaub"/.test(oldMon), "alte Ablage unverändert (Sicherung)");

  console.log("[A (mit Besitzer-Konto) hat selbst keinen Zugriff mehr → stellt ihn über das Besitzer-Konto wieder her]");
  const strip = (id) => { const it = H.items.get(id); if (it.perms) it.perms = it.perms.filter((p) => !p.mails.includes(H.OWNER)); for (const k of H.children(id)) strip(k.id); };
  strip(newRoot.id);
  assert(H.roleOf(H.OWNER, H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest")) === null, "A: kein Zugriff mehr (simuliert)");
  await syncNow(pa); await syncNow(pa); await pa.waitForTimeout(3500); await syncNow(pa);
  assert(H.roleOf(H.OWNER, H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest")) === "read" && H.roleOf(H.OWNER, H.findByPath("Stahlwork/BauMon", "drv-neufirmatest")) === "write", "A: Zugriffe wieder gesetzt");
  const sh = await pa.evaluate(async () => { const s = await import("/js/sync.js"); const S = (await import("/js/store.js")).S; return { k: s.status.kind, a: S.state.rights.admin }; });
  assert(sh.k === "idle" && sh.a, "A: Abgleich wieder ok, Admin");
  { // Kennzeichen „Besitzer“: Admin mit verbundenem Besitzer-Konto (eigene Zeile + Gerätemeldung)
    await syncNow(pa);
    await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(200);
    await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card"); await pa.waitForTimeout(800);
    const own = await pa.$eval("tr[data-me] .r-user", (td) => td.textContent);
    assert(/Besitzer/.test(own) && !/Admin/.test(own), "A: eigene Zeile „Besitzer“ (statt „Admin“)");
    const devs = tree(H.findByPath("Stahlwork/_Geraete", "drv-neufirmatest").id).filter((x) => !x.folder).map((x) => JSON.parse(x.content.toString()));
    assert(devs.some((d) => d.user === H.OWNER && d.owner === true), "Gerätemeldung von A: Besitzer-Konto verbunden");
    const bRow = await pa.$eval('tr[data-mail="b@firma.test"] .r-user', (td) => td.textContent);
    assert(!/Besitzer|Admin/.test(bRow), "B: kein Kennzeichen");
  }

  console.log("[Anmeldung des Besitzer-Kontos abgelaufen und kein eigener Zugriff → Hinweis + Knopf, danach wieder ok]");
  strip(newRoot.id);
  await pa.evaluate(() => localStorage.setItem("__ownerFail", "1"));
  await pa.reload(); await pa.waitForFunction(() => window.__appReady, null, { timeout: 20000 }); await syncNow(pa); await pa.waitForTimeout(500);
  await pa.waitForSelector(".boot-fail");
  const lockTxt = await pa.textContent(".boot-fail");
  console.log("   ", lockTxt.replace(/\s+/g, " ").slice(0, 300));
  assert(/Zugang wird eingerichtet/.test(lockTxt) && await pa.locator("#accOwner").count() === 1 && /Anmeldung abgelaufen/.test(lockTxt), "Admin sieht: Besitzer-Konto neu verbinden (+ Diagnose)");
  assert(await pa.locator("#accLeave").count() === 0, "kein „Ablage verlassen“");
  await pa.evaluate(() => localStorage.removeItem("__ownerFail")); // = neu verbunden
  await pa.click("#accRetry"); await pa.waitForTimeout(1500); await syncNow(pa); await pa.waitForTimeout(3500); await syncNow(pa);
  assert(!(await pa.$(".boot-fail")) && H.roleOf(H.OWNER, H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest")) === "read", "nach dem Verbinden: wieder Zugriff");
  assert(H.roleOf("b@firma.test", H.findByPath("Stahlwork/BauMon", "drv-neufirmatest")) === "write", "B: Zugriff auf BauMon");

  console.log("[kein eigener Zugriff und Kennung der Rechte-Datei veraltet → über das Besitzer-Konto per Name gefunden]");
  strip(newRoot.id);
  await pa.evaluate(() => { const k = "stahlwork-ablage"; const a = JSON.parse(localStorage.getItem(k)); a.rightsId = "veraltet123"; localStorage.setItem(k, JSON.stringify(a)); });
  await pa.reload(); await pa.waitForFunction(() => window.__appReady, null, { timeout: 20000 }); await syncNow(pa); await pa.waitForTimeout(3500); await syncNow(pa); await syncNow(pa);
  const rid = H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest").id;
  const abA2 = await pa.evaluate(() => JSON.parse(localStorage.getItem("stahlwork-ablage")));
  assert(abA2.rightsId === rid && !(await pa.$(".boot-fail")) && H.roleOf(H.OWNER, H.findByPath("Stahlwork/rechte.json", "drv-neufirmatest")) === "read", "Kennung korrigiert, wieder Zugriff");

  console.log("[Ordner „Baustelle“ (alt) wird über das Besitzer-Konto zu „BauTag“ – Kennung bleibt]");
  const tagIt = H.findByPath("Stahlwork/BauTag", "drv-neufirmatest");
  assert(tagIt, "BauTag-Ordner vorhanden");
  tagIt.name = "Baustelle";
  await pa.reload(); await pa.waitForFunction(() => window.__appReady, null, { timeout: 20000 }); await syncNow(pa);
  assert(H.findByPath("Stahlwork/BauTag", "drv-neufirmatest") === tagIt && !H.findByPath("Stahlwork/Baustelle", "drv-neufirmatest"), "umbenannt in BauTag (gleiche Kennung)");

  const all = errs.flat().filter((e) => !/Failed to load resource|favicon/.test(e));
  assert(!all.length, "keine Fehler " + all.join(" | "));
  await browser.close();
  console.log("umzugtest ok");
})().catch((e) => { console.error(e); process.exit(1); });
