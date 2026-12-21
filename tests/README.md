# Tests

Automatische Tests im Browser (Playwright, Chromium) gegen die App in diesem Repo.
OneDrive und die Microsoft-Anmeldung sind nachgebildet (`harness.js`): eine Ablage im Speicher, mehrere
Geräte/Nutzer (Domäne `firma.test`). **Nur erfundene Testdaten** – keine echten Namen, Kunden oder BV-Nummern.

```
./tests/run.sh                 # alle
./tests/run.sh archivtest      # einzelne
```

Voraussetzung: Node mit `playwright` und Chromium, Python 3 (kleiner Webserver auf Port 8123).
Ausgaben (Logs, Screenshots, erzeugte ZIP/PDF) landen in `tests/out/` (nicht im Repo).

| Test | prüft |
|---|---|
| `archivtest.js` | Archivieren mit Export (ZIP-Inhalt, Prüfsummen), Rechte PL/Admin, 5-Jahres-Karte, Löschen aller Daten |
| `tagtest.js` | Bautagesbericht: Rechte, Richtmeister, Wetter, Unterschrift, Tag entfallen, Nummern, PDFs, Leser |
