/* Anmeldung: nie über ein verstecktes Fenster erneuern, App startet nicht im versteckten Fenster,
   hängende Anmeldung blockiert den Abgleich nicht dauerhaft. Nur erfundene Testdaten. */
const H = require("./harness.js");
const { assert } = H;
(async () => {
  const browser = await H.chromium.launch();
  const A = await H.newDevice(browser); const pa = A.page;
  await pa.goto(H.BASE); await H.waitSync(pa);
  const pol = await pa.evaluate(() => window.__silentOpts && window.__silentOpts.cacheLookupPolicy);
  assert(pol === 2, "still erneuern nur aus Speicher/Erneuerungs-Token (kein verstecktes Fenster): " + pol);

  console.log("[App im versteckten Fenster]");
  await pa.evaluate((u) => new Promise((res) => { const f = document.createElement("iframe"); f.id = "zzf"; f.src = u + "#error=interaction_required&state=x"; f.onload = () => setTimeout(res, 2500); document.body.appendChild(f); }), H.BASE);
  const fr = await (await pa.$("#zzf")).contentFrame();
  const inner = await fr.evaluate(() => ({ html: (document.getElementById("app") || {}).innerHTML || "", hash: location.hash, ready: !!window.__appReady, silent: !!window.__silentOpts }));
  assert(/^<p class="muted">Stahlwork wird geladen/.test(inner.html.trim()) && inner.ready && !inner.silent, "App startet im versteckten Fenster nicht " + JSON.stringify({ ...inner, html: inner.html.slice(0, 60) }));
  assert(/error=interaction_required/.test(inner.hash), "Antwort in der Adresse bleibt für Microsoft lesbar");

  console.log("[Anmeldung hängt]");
  await pa.evaluate(() => localStorage.setItem("__hangSilent", "1"));
  const t0 = Date.now();
  const st = await pa.evaluate(async () => { const s = await import("/js/sync.js"); await s.run({ full: true }); return s.status.kind; });
  assert(Date.now() - t0 < 90000 && st !== "syncing", "Abgleich endet trotz hängender Anmeldung (" + st + ", " + Math.round((Date.now() - t0) / 1000) + " s)");
  await pa.evaluate(() => localStorage.removeItem("__hangSilent"));
  const st2 = await pa.evaluate(async () => { const s = await import("/js/sync.js"); await s.run({ full: true }); return s.status.kind; });
  assert(/idle|pending/.test(st2), "danach wieder normaler Abgleich (" + st2 + ")");

  console.log("[Anmeldung nach 24 Stunden abgelaufen (Microsoft: invalid_grant / AADSTS700084)]");
  await pa.evaluate(() => localStorage.setItem("__grantExpired", "1"));
  const st3 = await pa.evaluate(async () => { const s = await import("/js/sync.js"); await s.run({ full: true }); return s.status.kind; });
  await pa.waitForTimeout(500);
  assert(st3 === "signedout", "abgelaufene Anmeldung = neu anmelden, kein Abgleichsfehler (" + st3 + ")");
  const gate = await pa.$("#loginGate");
  assert(gate && (await gate.textContent()).trim() === "Neu anmelden" && /Anmeldung abgelaufen/.test(await pa.textContent("#app")), "Seite „Anmeldung abgelaufen“ mit Knopf „Neu anmelden“");
  assert(!/invalid_grant|AADSTS/.test(await pa.textContent("body")), "keine Microsoft-Fehlermeldung sichtbar");
  await pa.evaluate(() => localStorage.removeItem("__grantExpired"));
  const st4 = await pa.evaluate(async () => { const s = await import("/js/sync.js"); await s.run({ full: true }); return s.status.kind; });
  assert(/idle|pending/.test(st4), "nach neuer Anmeldung wieder normaler Abgleich (" + st4 + ")");
  await browser.close();
  console.log("anmeldetest ok");
})().catch((e) => { console.error(e); process.exit(1); });
