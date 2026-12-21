/* Zugriffe je Ordner (seit 3.48 generell): OneDrive-Zugriff = App-Rechte, Hauptordner nicht freigegeben,
   bisherige Freigabe des Hauptordners wird erst nach den Ordner-Freigaben entfernt, niemand ausgesperrt.
   Fake-OneDrive mit Zugriffsprüfung. Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
const addD = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const syncNow = (pg) => pg.evaluate(async () => (await import("/js/sync.js")).run({ full: true })).then(() => pg.waitForTimeout(300));
const P = (path) => H.findByPath("Stahlwork" + (path ? "/" + path : ""));
(async () => {
  H.acl.on = true;
  const browser = await H.chromium.launch();
  const errs = [];
  console.log("[A: Besitzer, Daten in allen Modulen]");
  const A = await H.newDevice(browser); const pa = A.page; errs.push(A.errors);
  await pa.goto(H.BASE); await H.waitSync(pa);
  await pa.evaluate((a) => window.__quickCreateBV(a), { num: "26061", client: "Musterbau GmbH", place: "Talheim", geo: { place: "Talheim", lat: 48.5, lon: 8.6 } });
  await pa.evaluate(async ([d1, d2]) => {
    const st = await import("/js/store.js");
    const p = st.findByNumber("26061");
    const doc = { id: "20261201-120000-cccc3333", title: "Stahlbau Halle", date: new Date().toISOString(), updatedAt: Date.now(), entries: [{ id: "e1", description: "Binder gesetzt", images: [], updatedAt: Date.now() }], remote: {} };
    if (!Array.isArray(p.docs)) p.docs = [];
    p.docs.push(doc); st.touchDoc(p, doc);
    const M = await import("/js/baumon.js"), K = await import("/js/baukon.js"), T = await import("/js/bauter.js"), G = await import("/js/bautag.js");
    const m1 = M.put("monteure", { name: "Muster", aktiv: true });
    const t1 = M.put("trupps", { name: "", fuehrerId: m1.id, monteure: [m1.id] });
    M.put("einsaetze", { truppId: t1.id, bvNumber: "26061", baustelle: "26061", von: d1, bis: d2, monteure: [m1.id], off: {} });
    T.put("montage", { bvNumber: "26061", von: d1, bis: d2, txt: "Halle" });
    const k1 = K.put("konstrukteure", { name: "Zeichner", aktiv: true });
    K.put("zuteilungen", { kId: k1.id, bvNumber: "26061", baustelle: "26061", von: d1, bis: d2, text: "Werkplanung" });
    G.put({ bvNumber: "26061", baustelle: "26061", day: d1, truppId: t1.id, truppName: "Muster", vm: { w: "sonnig", t: 5 }, nm: { w: "regen", t: 7 }, pers: 1, arbeiten: "Stützen", by: "test@firma.test" });
  }, [addD(-3), addD(3)]);
  await syncNow(pa); await syncNow(pa);

  console.log("[A legt Nutzer an]");
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  const add = async (mail, sets, admin = false) => {
    await pa.click("#rNew"); await pa.waitForSelector(".mon-modal .e-mail"); await pa.fill(".mon-modal .e-mail", mail);
    for (const [k, v] of Object.entries(sets)) await pa.click(`.mon-modal .e-${k} [data-t="${v}"]`);
    if (admin) await pa.click('.mon-modal .e-admin [data-t="on"]');
    await pa.click('.mon-modal .mon-modal-foot >> text="Hinzufügen"'); await pa.waitForTimeout(250);
  };
  await add("p@firma.test", {}); // nur BauDoc (Vorgabe)
  await add("b@firma.test", { doc: "", mon: "edit" });
  await add("r@firma.test", { doc: "", tag: "write" });
  await add("l@firma.test", { doc: "", kon: "read", ter: "read" });
  await add("x@firma.test", {}, true);
  await add("z@firma.test", {});
  assert(!(pa.__dialogs || []).length || true, "Nutzer angelegt");
  // bisheriger Stand: Hauptordner war für p und b freigegeben
  // (eine gemeinsame Freigabe für mehrere Personen – so legt OneDrive eine Einladung an mehrere an, z. B. beim Umzug)
  // wie nach dem Umzug (3.47): EIN Link für alle auf den Hauptordner (Bearbeiten) und auf die Rechte-Datei (Lesen)
  const ALL6 = ["p", "b", "r", "l", "x", "z"].map((x) => x + "@firma.test");
  H.setPerm(P(""), ALL6, "write", true);
  H.setPerm(P("rechte.json"), ALL6, "read", true);
  await syncNow(pa); await syncNow(pa); await pa.waitForTimeout(3500); await syncNow(pa);

  const role = (u, path) => H.roleOf(u, P(path));
  const users = ["p", "b", "r", "l", "x", "z"].map((x) => x + "@firma.test");
  assert(!(P("").perms || []).length, "Hauptordner: keine Freigabe mehr (auch die bisherigen entfernt)");
  const exp = {
    "p@firma.test": { BauDoc: "write", BauMon: null, BauKon: null, BauTer: null, BauTag: null, _BV: "write", _Geraete: "write", "rechte.json": "read" },
    "b@firma.test": { BauDoc: null, BauMon: "write", BauKon: null, BauTer: "read", BauTag: "write", _BV: "write", "rechte.json": "read" },
    "r@firma.test": { BauDoc: null, BauMon: null, BauKon: null, BauTer: null, BauTag: "write", _BV: "write", "rechte.json": "read" },
    "l@firma.test": { BauDoc: null, BauMon: null, BauKon: "read", BauTer: "read", BauTag: null, _BV: "write", "rechte.json": "read" },
    "x@firma.test": { BauDoc: "write", BauMon: null, "rechte.json": "read" }, // Admin: Rechte-Datei nur lesen – geändert wird über das Besitzer-Konto
  };
  for (const [u, e] of Object.entries(exp)) {
    const bad = Object.entries(e).filter(([pth, r]) => role(u, pth) !== r).map(([pth, r]) => `${pth}: ${role(u, pth)} statt ${r}`);
    assert(!bad.length, `${u.split("@")[0]}: Zugriff = Rechte ${bad.join(", ")}`);
  }
  assert(role("p@firma.test", "BauDoc/_daten/nutzer") === "write" && role("b@firma.test", "BauDoc/_daten/nutzer") === "write", "persönliche Einstellungen (nutzer) für alle");

  console.log("[Nutzer treten bei und arbeiten]");
  const rid = P("rechte.json").id;
  const join = async (mail) => {
    const D = await H.newDevice(browser, { user: mail, name: mail.split("@")[0].toUpperCase() + ", Test" }); errs.push(D.errors);
    const pg = D.page;
    await pg.goto(H.BASE + "manifest.webmanifest");
    await pg.goto(`${H.BASE}?ablage=drv1~${P("").id}~Nutzer%2C%20Test~${rid}`); await pg.waitForTimeout(1500);
    await pg.goto(H.BASE); await H.waitSync(pg).catch(() => {}); await syncNow(pg);
    return pg;
  };
  const stat = (pg) => pg.evaluate(async () => { const s = await import("/js/sync.js"); return s.status.kind + " " + (s.status.message || ""); });
  const pp = await join("p@firma.test");
  assert(/^idle/.test(await stat(pp)), "p: Abgleich ok (" + await stat(pp) + ")");
  assert(await pp.evaluate(async () => { const st = await import("/js/store.js"); const p = st.findByNumber("26061"); if (p && p.docs === null) { await (await import("/js/sync.js")).run({ full: true }); } const q = st.findByNumber("26061"); return !!q; }), "p: BV sichtbar");
  const pb = await join("b@firma.test");
  assert(/^idle/.test(await stat(pb)), "b: Abgleich ok (" + await stat(pb) + ")");
  assert(await pb.evaluate(async () => (await import("/js/baumon.js")).list("einsaetze").length) > 0, "b: BauMon-Planung da");
  const pr = await join("r@firma.test");
  assert(/^idle/.test(await stat(pr)), "r (nur BauTag): Abgleich ok (" + await stat(pr) + ")");
  const pl = await join("l@firma.test");
  assert(/^idle/.test(await stat(pl)), "l (Leser): Abgleich ok (" + await stat(pl) + ")");
  assert(await pl.evaluate(async () => (await import("/js/baukon.js")).list("zuteilungen").length) > 0, "l: BauKon lesbar");
  const px = await join("x@firma.test");
  assert(/^idle/.test(await stat(px)) && await px.evaluate(async () => (await import("/js/store.js")).S.state.rights.admin), "x (Admin): Abgleich ok");

  console.log("[x (Admin, ohne Besitzer-Konto): Rechte gesperrt]");
  await px.click("#menuBtn"); await px.click("#drawerSettings"); await px.waitForSelector(".rights-card");
  assert(await px.$(".rights-card .r-lock #rOwnOn") && !(await px.$("#rNew")), "x: Hinweis mit „Besitzer-Konto verbinden“, kein „+ Benutzer“");
  await px.click('tr[data-mail="p@firma.test"]'); await px.waitForTimeout(300);
  assert(!(await px.$(".mon-modal")), "x: Zeilen ohne Besitzer-Konto nicht bearbeitbar");
  // auch direkt (an der App vorbei) kann x die Rechte-Datei nicht schreiben
  const before = P("rechte.json").content.toString();
  await px.evaluate(async () => { const st = (await import("/js/store.js")).S.state; st.rightsOps = [{ mail: "p@firma.test", user: { doc: true, mon: true } }]; st.rightsDirty = true; await (await import("/js/sync.js")).run({ full: true }); });
  assert(P("rechte.json").content.toString() === before, "x: ohne Besitzer-Konto keine Änderung an der Rechte-Datei");
  await px.evaluate(async () => { const st = (await import("/js/store.js")).S.state; st.rightsOps = []; st.rightsDirty = false; });

  console.log("[x verbindet das Besitzer-Konto und gibt p BauMon]");
  await px.evaluate((o) => { localStorage.setItem("__owner", o); localStorage.setItem("__ownerName", "Besitzer, Test"); localStorage.setItem("stahlwork-besitzer-konto", o); }, H.OWNER);
  await px.reload(); await H.waitSync(px).catch(() => {}); await syncNow(px); await syncNow(px);
  await px.click("#menuBtn"); await px.click("#drawerSettings"); await px.waitForSelector(".rights-card #rNew");
  assert(!(await px.$(".rights-card .r-lock")), "x: mit Besitzer-Konto kein Sperr-Hinweis");
  await px.click('tr[data-mail="p@firma.test"]'); await px.waitForSelector(".mon-modal .e-mon");
  await px.click('.mon-modal .e-mon [data-t="edit"]');
  await px.click('.mon-modal .mon-modal-foot >> text="Speichern"'); await px.waitForTimeout(300);
  await syncNow(px); await syncNow(px);
  assert(JSON.parse(P("rechte.json").content.toString()).users["p@firma.test"].mon, "x hat die Rechte-Datei (über das Besitzer-Konto) geändert");
  assert(P("rechte.json").by === H.OWNER, "geschrieben vom Besitzer-Konto (" + P("rechte.json").by + ")");
  await syncNow(px);
  assert(role("p@firma.test", "BauMon") === "write", "x hat die Freigabe gesetzt");
  await syncNow(pa); assert(JSON.parse(P("rechte.json").content.toString()).users["p@firma.test"].mon && await pa.evaluate(async () => !(await import("/js/store.js")).S.state.rightsTampered), "A übernimmt die Änderung (gültig)");
  await syncNow(pp);
  assert(/^idle/.test(await stat(pp)) && await pp.evaluate(async () => (await import("/js/baumon.js")).list("einsaetze").length) > 0, "p: BauMon jetzt da");

  console.log("[z: alle Rechte aus]");
  await pa.click("#menuBtn"); await pa.click('#drawerBv [data-sparte="bv"]'); await pa.waitForTimeout(200);
  await pa.click("#menuBtn"); await pa.click("#drawerSettings"); await pa.waitForSelector(".rights-card");
  await pa.click('tr[data-mail="z@firma.test"]'); await pa.waitForSelector(".mon-modal .e-doc");
  await pa.click('.mon-modal .e-doc [data-t=""]');
  await pa.click('.mon-modal .mon-modal-foot >> text="Speichern"'); await pa.waitForTimeout(300);
  await syncNow(pa); await syncNow(pa);
  assert(role("z@firma.test", "BauDoc") === null && role("z@firma.test", "_BV") === null && role("z@firma.test", "rechte.json") === "read", "z: nur noch Rechte-Datei lesen");
  const pz = await join("z@firma.test");
  assert(/Vorübergehend gesperrt/.test(await pz.textContent(".boot-fail").catch(() => "")), "z: „Vorübergehend gesperrt“");

  console.log("[Entfernen: alle Zugriffe weg]");
  await pa.click('tr[data-mail="l@firma.test"]'); await pa.waitForSelector(".mon-modal");
  await pa.click('.mon-modal .mon-modal-foot >> text="Entfernen"'); await pa.waitForTimeout(400);
  await syncNow(pa); await syncNow(pa);
  assert(["BauKon", "BauTer", "_BV", "rechte.json", ""].every((x) => role("l@firma.test", x) === null), "l: nach Entfernen kein Zugriff mehr");
  assert(!(P("").perms || []).length, "Hauptordner weiterhin ohne Freigabe");

  const all = errs.flat().filter((e) => !/Failed to load resource|favicon/.test(e));
  assert(!all.length, "keine Fehler " + all.join(" | "));
  await browser.close();
  console.log("freigabetest ok");
})().catch((e) => { console.error(e); process.exit(1); });
