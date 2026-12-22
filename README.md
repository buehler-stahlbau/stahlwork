# Stahlwork

> © 2026 Friedrich Bühler GmbH & Co. KG – **alle Rechte vorbehalten.** Der Quellcode ist öffentlich einsehbar,
> darf aber ohne schriftliche Zustimmung weder genutzt, kopiert, verändert noch weitergegeben werden (siehe [LICENSE](LICENSE)).
> Ausgenommen sind die Bibliotheken Dritter im Ordner `vendor`.

Baustellendokumentation als App (Home-Bildschirm auf iPhone/Android) und als
Browser-Anwendung am PC – auch offline. Mit Microsoft-Anmeldung werden die Daten
über OneDrive abgeglichen, je Nutzer auf allen seinen Geräten.

Bauvorhaben (BV) = 5-stellige Nummer + Bauherr/Auftraggeber + Bauort.

## Aufbau

```
index.html            Oberfläche + Design
sw.js                 Service Worker (Offline-Betrieb)
js/boot.js            Startwächter (läuft vor der App: startet sie nicht, Hinweis „Neu laden“)
js/config.js          Einstellungen (OneDrive-Zugang, Ordnernamen)
js/app.js             Bedienung / Anzeige
js/store.js           Datenverwaltung (+ Übernahme alter Daten)
js/db.js              Gerätespeicher (IndexedDB, Ausweichspeicher)
js/sync.js            Abgleich mit OneDrive (Rechte, Freigaben, BV-Liste, BauDoc, Module)
js/onedrive.js        Microsoft-Anmeldung + Dateizugriff (Hauptkonto, Besitzer-Konto)
js/util.js            Hilfsfunktionen (IDs, Texte, Klapp-Karten, Archivdatum)
js/pdf.js             PDF-Export BauDoc
js/images.js          Bildverarbeitung
js/camera.js          Kamera
js/draw.js            Markieren (Fotos und PDF-Anlagen)
js/anlage.js          PDF-Anlagen prüfen und einbinden
js/signature.js       Unterschriftenfeld
js/integrity.js       Prüfcode (SHA-256) für Dokus und Unterschriften
js/geo.js             Ortssuche, Kartenposition
js/plan-core.js       Gemeinsames der Planungen (Tage, Feiertage, krank vor Urlaub)
js/plan-archive.js    Archivjahre der Module (<modul>-archiv-<Jahr>.json)
js/abw-list.js        Abwesenheitsliste (BauMon, BauKon)
js/baumon.js          BauMon: Daten + Abgleich (Montageplanung, Personal, Bühnen)
js/baumon-ui.js       BauMon: Planung, Personal, Bühnen, Fenster
js/baumon-pdf.js      BauMon: PDF Montageplanung
js/bauter.js          BauTer: Daten + Abgleich (Terminplanung)
js/bauter-ui.js       BauTer: Plan, Fenster
js/bauter-pdf.js      BauTer: PDF DIN A0 quer
js/bauter-ausw.js     BauTer-Auswertung: Daten (Anfragen, Verschiebung, Soll-Stunden)
js/bauter-ausw-ui.js  BauTer-Auswertung: Diagramm, Fenster
js/bauter-ausw-pdf.js BauTer-Auswertung: PDF DIN A3 quer
js/baukon.js          BauKon: Daten + Abgleich (Einteilung Konstruktion)
js/baukon-ui.js       BauKon: Planung, Fenster
js/baukon-pdf.js      BauKon: PDF Einteilung
js/bautag.js          Bautagesbericht: Daten + Abgleich + Auszug aus der Montageplanung
js/bautag-ui.js       Bautagesbericht: Liste, Richtmeister-Ansicht, Formular, Wetter, PDF-Fenster
js/bautag-pdf.js      Bautagesbericht: PDF A4 hoch
js/pl.js              Projektleiter (Vorschläge, Favorit-Automatik), Namen „Nachname, V.“
js/bv-module.js       BV archivieren/löschen: Rechte, Einträge in BauTer, BauMon, BauKon, Bautagesbericht
js/bv-export.js       Export eines BV als ZIP (Übersicht, Dokus, PDFs je Modul, Rohdaten)
js/zip.js             ZIP-Datei im Browser (ohne Komprimierung)
js/umzug.js           Umzug der Ablage in ein anderes OneDrive
js/diag.js            Diagnose-Seite (diag.html): was kann der Browser auf diesem Gerät
vendor/               jsPDF 2.5.1, MSAL Browser 2.39.0, pdf.js 3.11, Leaflet 1.9.4
tests/                Browser-Tests mit nachgebildetem OneDrive (./tests/run.sh) – nur erfundene Daten
docs/                 BauMon-Tagesmail (Power Automate), Konzept Tagesberichte
```

## Ablage in OneDrive

```
rechte.json                          Benutzer, Admins, Rechte, Rollen, Ordner-Verzeichnis, Freigaben, Mindestversion
                                     (für alle nur lesbar; geschrieben wird über das Besitzer-Konto)
_BV/
  bauvorhaben.json                   Liste aller BV (maßgeblich ab 3.38): Nummer, Bauherr, Ort, Kartenposition,
                                     Status, PL, BauDoc-Ordner; „del“ = gelöschte BV
  umzug.json                         nur nach einem Umzug: Zuordnung alte → neue Kennungen
_Geraete/<Gerät>.json                je Gerät: Nutzer, Gerät, App-Version, zuletzt aktiv
BauDoc/
  _daten/                            nur für die App – nicht anfassen
    bv-<Ordner-ID>.json              Texte + Struktur je BV
    nutzer/<anmeldename>.json        Favoriten und Mail-Signatur je Nutzer
    karte.json                       Kartenpunkte der BV mit Ordner
    pruefcodes.json                  Prüfcodes aller erstellten PDFs (Echtheitsprüfung über die Suche)
  _Archiv/                           archivierte Bauvorhaben (je BV zusätzlich Stahlwork-Daten.json)
  _Eigene/<Anmeldename>/             eigene Dokus je Nutzer (ohne BV)
  NNNNN Bauherr, Ort/
    JJJJ-MM-TT Titel/
      NNNNN JJJJ-MM-TT Titel.pdf
      Bilder/                        Fotos, je max. 1 MB
      Anlagen/                       PDF-Anlagen zu Einträgen („<Kennung> <Name>.pdf“)
BauMon/
  _daten/
    baumon.json                      Personal, Trupps, Einsätze, Abwesenheiten, Bühnen, Vermieter, Farben,
                                     ausgeblendete Hinweise
    baumon-archiv-<Jahr>.json        Einsätze, Abwesenheiten, abgemeldete Bühnen – vorbei seit mehr als 12 Monaten
    abmelden.json                    fällige Bühnen-Abmeldungen für die Tagesmail (docs/BauMon-Tagesmail.md)
  Montageplanung/                    erstellte PDFs („<Datum> Montageplanung KW…“)
BauTer/
  _daten/
    bauter.json                      Pläne, Fertigungsabschnitte, Montagen, Betriebsurlaub
    bauter-archiv-<Jahr>.json        vorbei seit mehr als 12 Monaten
    auswertung.json                  Anfragen, Verschiebungen, Soll-Stunden (eigene Datei)
  Terminplan/                        erstellte PDFs („<Datum> Terminplanung KW…“)
BauKon/
  _daten/
    baukon.json                      Konstrukteure, Zuteilungen, Abwesenheiten, ausgeblendete Hinweise
    baukon-archiv-<Jahr>.json        vorbei seit mehr als 12 Monaten
  Einteilung/                        erstellte PDFs („<Datum> Einteilung Konstruktion KW…“)
BauTag/                              Bautagesbericht (seit 3.46, bis 3.48.3 „Baustelle“), eigene Freigabe
  _daten/
    bautag.json                      Berichte und entfallene Tage
    bautag-archiv-<Jahr>.json        älter als 120 Tage
    auszug.json                      Einsätze aus BauMon je BV und Tag (Trupps, Richtmeister, Personenzahl – keine Monteur-Namen)
  PDF/                               „<BV> Bautagesbericht KW…“ bzw. „… gesamt“ (gleicher Zeitraum wird überschrieben)
```

Im eigenen OneDrive jedes Nutzers liegt nur `Stahlwork/gemeinsame-ablage.json` (Merkzettel mit den Kennungen der
gemeinsamen Ablage, damit alle eigenen Geräte sie nach der Anmeldung finden).
Modul-Dateien: `{ format, version, data: { <Art>: { <id>: Datensatz } }, tomb: { <id>: Löschzeit } }` – je Datensatz
gewinnt der neuere `updatedAt`, Löschvermerke halten 180 Tage. Auf dem Gerät: IndexedDB (ganzer Stand als `state`,
geladene Archivjahre, Fotos/Vorschaubilder, wartende PDFs) und localStorage (Konten, Kennung der Ablage, Sicherungskopie).

- **Bauvorhaben** (Menü ganz oben, für alle Nutzer): Reiter Liste, Karte, Archiv.
  Klick auf ein BV öffnet die BV-Seite (Nummer, Bauherr, Ort, Stern, Archivieren)
  mit je einer Zeile pro Modul (BauDoc/BauTer/BauKon/BauMon – nur mit dem jeweiligen Recht).
  Archivieren (seit 3.45, js/bv-module.js): künftige Termine (Beginn nach heute) in BauTer/BauMon/BauKon werden nach
  Rückfrage entfernt, Vergangenes und Laufendes bleibt; ein BauTer-Plan ohne Termine fällt weg. Archivierte BV sind
  in der App nur noch als archiviert gekennzeichnet; die Daten bleiben in der Ablage und werden erst beim Öffnen geladen.
  **Archivregeln (seit 3.46):**
  - Archivieren und Wiederherstellen: Admins, wer alle Modulrechte hat (BauDoc, BauTer/BauKon bearbeiten, BauMon)
    oder der eingetragene Projektleiter des BV. In `_BV` stehen `statusAt`/`statusBy` (archiviert am/von; ältere BV:
    Datum der letzten Statusänderung, ohne „von“).
  - Export (js/bv-export.js, nur am PC): eine ZIP-Datei mit allem zu einem BV – `00 Übersicht.pdf`, `01 BauDoc/`
    (Doku-Ordner 1:1), `02 Montage.pdf`, `03 Tagesberichte/` (Gesamt-PDF + gespeicherte PDFs), `04 Terminplanung.pdf`,
    `05 Konstruktion.pdf`, `daten/<BV> Daten.json` (alle Rohdaten, zum späteren Wieder-Einlesen) und `Liesmich.txt`.
    Module ohne Daten fallen weg, Module ohne Recht stehen als „nicht enthalten“ in der Übersicht. Beim Archivieren
    fragt die App gleich nach dem Export; im Archiv jederzeit über „Export“. `expAt`/`expBy` in `_BV` = zuletzt exportiert.
  - Löschen (im Archiv): Admins sehen „Löschen“ und die Karte „Länger als 5 Jahre im Archiv“ (seit 3.49.2); gelöscht wird
    nur mit allen Modulrechten – fehlen welche, nennt die App sie (sonst bliebe dort etwas übrig), nur online. Das Fenster zeigt den Exportstand und bietet
    „Jetzt exportieren“. Entfernt wird alles in der Ablage: Doku-Ordner (OneDrive-Papierkorb) und Datendatei, alle
    Einträge in BauTer (auch Auswertung), BauMon, BauKon und Bautagesbericht – auch ältere Jahre – und die
    gespeicherten PDFs der Tagesberichte (`BauTag/PDF/<BV> Bautagesbericht …`). PDFs mit mehreren BV (Terminplan,
    Einteilung, Montageplanung) bleiben. In `_BV` bleibt nur der Löschvermerk (400 Tage).
  - Aufbewahrung 5 Jahre: BV, die länger archiviert sind, stehen im Archiv oben in der Karte „Länger als 5 Jahre im
    Archiv“ (nur für die, die löschen dürfen).
- **Planungen am PC** (BauMon, BauKon, BauTer, ab 1051 px Breite): die Zeitleiste (Monat/KW/Tage) bleibt beim
  Herunterscrollen unter der Kopfleiste stehen (`stickyHead` in js/util.js; die Kopfzellen werden per transform
  mitgeführt, da `position: sticky` im seitlich scrollbaren Raster nicht greift). BauMon Kompakt: Abwesenheit per
  Pfeil ein-/ausklappbar, je Gerät gemerkt (`stahlwork-mon-abw-zu`).
- **BauDoc** zeigt nur die eigenen Favoriten; über das Suchfeld sind auch andere
  BV erreichbar („Weitere Bauvorhaben“).
- **_BV/bauvorhaben.json** (seit 3.34, **ab 3.38 allein maßgeblich**): Welche BV es gibt, steht nur hier;
  die BauDoc-Ordner folgen. Schlüssel = feste Kennung (ältere BV: ID ihres BauDoc-Ordners, neue: `bv-…`).
  - Neues BV entsteht zuerst hier; den BauDoc-Ordner legt die App erst mit der ersten Doku an (`folder`).
  - Abgleich je Feldgruppe, die neuere Änderung gilt: Nummer/Bauherr/Ort/Position (`changedAt`, Dreiwege),
    Status (`statusAt`), PL (`plAt`), Ordner (`folderAt`).
  - Gelöscht (in der App): Eintrag in `del` (400 Tage), damit kein Gerät das BV wieder anlegt. Liegen auf einem
    Gerät noch nicht hochgeladene Dokus/Fotos, holt es das BV zurück (nichts geht verloren).
  - BauMon/BauKon/BauTer-Nutzer ohne BauDoc lesen nur diese Datei, nicht die BauDoc-Ordner.
  - Ordner (nur Geräte mit BauDoc-Recht, beim vollständigen Abgleich): von Hand angelegte Ordner werden nicht
    übernommen (einmalig bei der Umstellung schon: `migrated`); von Hand umbenannte werden zurückbenannt; liegt ein
    Ordner nicht passend zum Status, wird er verschoben. Fehlt ein Ordner, wird direkt nachgesehen: archiviertes BV
    (auf den Server verschoben) entfällt bei allen, Prüfcodes bleiben; aktives BV bleibt, Ordner kommt mit der
    nächsten Doku neu. Findet die App gar keinen BV-Ordner, bricht sie den Abgleich ab.
  - Nach dem Live-Gang von 3.38 die Mindestversion setzen (ältere Versionen kennen nur die Ordner).
- **BV-Bezeichnung in BauMon/BauKon** folgt BauDoc – übernommen erst beim Abgleich, auf den frisch
  mit OneDrive zusammengeführten Stand (nie auf einen veralteten lokalen, sonst gingen Änderungen
  anderer Geräte verloren). Ein Fehler im BauDoc-Abgleich hält BauMon/BauKon nicht auf.
- **Hängende Verbindung** (seit 3.36.3): Lese-Anfragen und Downloads werden beim ersten Versuch nach 10 s
  abgebrochen und sofort neu gestartet (iPhone nach dem Wiederöffnen), danach mit 30 s Zeitlimit.
- **Lange nicht abgeglichene Geräte** (über 150 Tage, Löschvermerke halten 180 Tage): Einträge in
  BauMon, BauKon, BauTer und BauTag, die nur noch auf dem Gerät liegen und dort nicht geändert wurden, werden verworfen
  statt wieder hochgeladen (sonst kämen gelöschte/archivierte Einträge zurück).
- **Aktualisieren** (seit 3.36): Eine neue Version lädt die App selbst neu – beim Start, beim Wechsel in den
  Hintergrund oder nach 20 s ohne Eingabe (nicht während Fenster, Kamera, Markieren oder ein Eingabefeld offen sind).
- **Mindestversion** (`minVersion` in `rechte.json`, setzt ein Admin unten in „Benutzer und Rechte“):
  Ältere Apps gleichen nicht ab und schreiben nichts, bis sie aktualisiert sind; Eingaben bleiben auf dem Gerät.
  Wird nie gesenkt.
- **Geräte** (`<App-Ordner>/_Geraete/<Gerät>.json`): Nutzer, Gerät, App-Version, zuletzt aktiv – geschrieben bei
  Versionswechsel, sonst höchstens alle 12 Stunden. Für Admins je Gerät als kleine Zeile unter dem Nutzer in „Benutzer und Rechte“.
- **Doku bearbeiten** (BauDoc, seit 3.36.5): eigene Karten für Kopf, Abnahmeprotokoll (zuklappbar), jeden Eintrag
  (Nummer im roten Kreis wie im PDF) und „Weitere Fotos“. „Neuer Eintrag“ ist ein Fenster; Text/Fotos darin bleiben
  als Entwurf erhalten, bis gespeichert oder mit „Abbrechen“/X bewusst verworfen wird. Fotos/PDF über die „+“-Kachel
  am Ende der Fotos (Auswahl Kamera oder Dateien). Am Handy öffnet eine Doku als eigene Seite; Pfeil ↑ zum Seitenanfang.
- **Eigene Dokus** (BauDoc, jeder mit BauDoc-Recht): Dokus ohne BV, technisch ein BV ohne Nummer.
  Ordner `BauDoc/_Eigene/<Anmeldename>/` (erst bei der ersten eigenen Doku angelegt), Datendatei wie
  bei BV in `_daten`. Die App zeigt und findet nur die eigenen (in OneDrive sieht sie, wer Zugriff
  auf die Ablage hat). Nicht in BV-Liste, Karte, Archiv, `_BV`. Auf dem Gerät je Konto getrennt.
- **BauTer** (Terminplanung, seit 3.37): Reiter Planung. „+ BV einplanen“ (vorhandenes oder neues BV,
  Projektleiter, EXC, DV, Kürzel aus 2 Buchstaben – automatischer Vorschlag, doppelt nach Rückfrage möglich).
  Danach Fertigung (blau, nur Arbeitstage, Abschnitte mit Tonnage und Faktor h/t – Stunden = Tonnage × Faktor,
  Vorschlag: Faktor des letzten Abschnitts, sonst 7,0; je Woche verteilt, geänderte Wochen werden festgehalten;
  ab 10 Arbeitstagen bleibt die erste Woche ohne Tonnage (Anlauf), von Hand umverteilbar; seit 3.39) und Montage (rot, ohne Wochenenden/Feiertage/Betriebsurlaub, Zusatztage wählbar;
  „Nur Lieferung“ schraffiert, Beschriftung auch bei Lieferung möglich) – über die Knöpfe oder durch Tippen/Ziehen im Streifen. Summen je Woche
  und Monat, Feiertage BW, Ferien, Betriebsurlaub. PDF DIN A0 quer (4 bis 32 Wochen; Spalten EXC+DV, PL und leere Spalte „Farbe“ wählbar).
  Betriebsurlaub anlegen/ändern (seit 3.42): betroffene Balken je Balken verlängern/verschieben (gleich viele Arbeitstage) oder
  überschreiben; löschen/verkürzen: Balken, die vorher beginnen und danach weitergehen, je Balken zusammenrücken (vorausgewählt)
  oder bleiben; alle anderen bleiben, wo sie sind. Nur Notiz geändert: Termine bleiben unberührt.
  Ein Plan gilt als aktiv, solange er keine Termine hat oder der letzte Termin nicht älter als 12 Monate ist
  (sonst Archiv, wie BauKon). Dasselbe BV von zwei Geräten gleichzeitig eingeplant: der zuletzt gespeicherte Plan gilt.
  Reiter „Auswertung“ (seit 3.39, nur mit „BauTer bearbeiten“): Säulen = Soll-Stunden je Woche (Standard 2.100 h;
  automatisch −20 % je Feiertag/Betriebsurlaubstag, −10 % Brückentag, −3 % je Ferientag BW; je Woche von Hand
  überschreibbar), Linie = Ist laut Planung, darauf die Simulation: Anfragen (schraffiert, Tonnage × Faktor über einen
  Zeitraum) und Verschiebungen eines, mehrerer (seit 3.41) oder aller Abschnitte eines BV um ± Wochen (türkis) – jeweils anhakbar,
  die Planung selbst bleibt unverändert. Umschalter Stunden/Tonnage (Soll in t = Standard ÷ 7,0 = 300 t, gleiche Kürzung, auf 10 t gerundet).
  PDF der Auswertung (DIN A3 quer, 4–32 Wochen, Anfragen/Verschiebung abwählbar; wird nur angezeigt, nicht in der Ablage gespeichert).
  Fremdfertigung (ab 3.40): Schalter am Fertigungs-Abschnitt (Firma in der Beschriftung) – blau schraffiert, zählt beim BV mit,
  aber nicht zur Auslastung der Werkstatt (Wochen-/Monatssummen, Auswertung).
  Eigene Datei `BauTer/_daten/auswertung.json` (ältere Versionen kennen sie nicht und überschreiben sie daher nicht).
  Angezeigt werden alle BV mit Terminen ab dem ersten angezeigten Tag (auch spätere – Zeile dann leer); links die Gesamttonnage.
  Je BV immer eine Zeile: weitere Abschnitte/Montagen über „+ Abschnitt“ bzw. „+ Montage“ im Fenster oder den Streifen.
  Liegen alle Termine in der Vergangenheit, holt „+ BV einplanen“ das BV wieder in die Planung (`wieder` im Plan).
  BauMon-Übersicht: „Demnächst laut Terminplanung“ (laufende Woche + 2 Wochen, nur BV ohne Einsatz); „ausblenden“ gilt für alle
  (BauMon-Daten, Art `ignoriert`, seit 3.42), Fenster „Ausgeblendete der letzten 4 Wochen“ mit „wieder zeigen“.
  Bühnen gehören immer zu einem vorhandenen BV (seit 3.43.1): ohne BV aus der Liste kein Speichern; eine eingetippte
  BV-Nummer wird verknüpft, alte Freitext-Einträge (nur Nummer) beim Öffnen der Bühnen-Ansicht. Einsätze dürfen Freitext haben.
  BauKon-Zuteilungen gehören ebenso immer zu einem vorhandenen BV (seit 3.49.6, wie BauTer): ohne BV aus der Liste (oder neu
  angelegt) kein Speichern. Ältere Freitext-Zuteilungen bleiben sichtbar und verschiebbar; im Fenster gespeichert werden sie erst mit BV.
  Bühnen-Reiter (seit 3.45.7): „Im Einsatz“ (Mietbeginn erreicht), „Geplant“ (späterer Mietbeginn, mit Mietbeginn in der Zeile)
  und „Abgemeldet (letzte 14 Tage)“ als Klapp-Karten, standardmäßig zu. Klapp-Karten sind app-weit einheitlich
  (`.fold`/`.fold-head`/`.fold-body`, `FOLD_ICO`/`foldToggle` in util.js; z. B. auch BauTer-Auswertung „Je Woche“).
- **Kennzeichen „Besitzer“** (seit 3.49.1): in der Benutzerliste beim Besitzer der Ablage bzw. bei Admins, die auf einem Gerät das
  Besitzer-Konto verbunden haben (Gerätemeldung `owner: true`). Admin selbst: nur Häkchen in der Spalte „Admin“.
- **Archivdatum nachempfunden** (seit 3.49.2): BV, die vor der Aufzeichnung archiviert wurden (Archivdatum fehlt), bekommen beim
  Abgleich ein Archivdatum aus der BV-Nr. und es wird in `_BV/bauvorhaben.json` gespeichert: Ziffern 1–2 = Jahr, Ziffern 3–5 =
  laufende Nummer (ca. 115 BV je Jahr, gleichmäßig übers Jahr), plus 1,5 Jahre Bauzeit. Danach normale Anzeige „archiviert am …“
  und 5-Jahres-Filter. Läge das Ergebnis in der Zukunft, gilt heute.
- **Tägliche Anmeldung** (seit 3.49.1): Anmeldedaten werden still nur aus dem Speicher bzw. über das Erneuerungs-Token erneuert,
  nie über ein verstecktes Anmeldefenster (Microsoft lud dort die ganze App erneut → Handy lud nach der täglichen Anmeldung endlos).
  Im versteckten Fenster startet die App nicht; eine hängende Erneuerung bricht nach 20 s ab; kommt die Antwort von Microsoft nach dem
  Anmelden verspätet (> 10 s), startet die App von selbst mit Konto neu; abgebrochene Anmeldungen blockieren „Neu anmelden“ nicht mehr.
  Seit 3.49.4: Das Erneuerungs-Token einer Web-App gilt bei Microsoft fest 24 Stunden; danach meldet Microsoft „invalid_grant“
  (AADSTS700084). Das gilt als „Anmeldung abgelaufen“ (Seite mit „Neu anmelden“), nicht als Fehler im Abgleich.
- **Admin erst mit Besitzer-Konto** (seit 3.49.1): In der gemeinsamen Ablage kann ein Admin Benutzer, Rechte und Mindestversion erst
  ändern, wenn auf seinem Gerät das Besitzer-Konto verbunden und geprüft ist (sonst Hinweis mit „Besitzer-Konto verbinden“, Liste nur
  zur Ansicht). Die Rechte-Datei wird nur noch über das Besitzer-Konto geschrieben; alle Konten (auch Admins) haben auf `rechte.json`
  in OneDrive nur Lesezugriff – ohne die Anmeldung des Besitzer-Kontos ist eine Änderung also auch außerhalb der App nicht möglich.
- **Neue BV in der Terminplanung** (seit 3.49): Ein neu angelegtes BV steht von selbst oben „noch ohne Termine“ (Eintrag `auto-<BV>`,
  angelegt vom nächsten Gerät mit BauTer-Bearbeiten-Recht, nur BV der letzten 60 Tage). Herausgenommen bleibt herausgenommen.
- **Namen** (seit 3.49): Nutzer der App erscheinen überall als „Nachname, V.“ (Listen, Auswahl, „von …“, PDFs; `userName` in pl.js).
  Gleicher Nachname: so viele Buchstaben des Vornamens wie nötig („Müller, Ma.“ / „Müller, Mo.“). Monteure, Maler,
  Konstrukteure, Leiharbeiter bleiben freier Text; mit einem Konto verknüpfte Richtmeister heißen wie das Konto.
  Die E-Mail-Signatur behält den vollen Namen.
- **Projektleiter** (seit 3.37): Grunddatum des BV in `_BV/bauvorhaben.json` (`pl`, `plMail`, `plAt` mit eigenem
  Zeitpunkt), änderbar im BV-Fenster und in BauTer. Wer als PL eingetragen wird, bekommt das BV als Favorit und einen Hinweis.
  Seit 3.44: nur Nutzer der App (keine freien Namen; alte freie Einträge bleiben, bis sie geändert werden); bei jedem Anlegen
  eines BV (Bauvorhaben-Liste, Fenster „Neues Bauvorhaben“ in BauMon/BauKon/BauTer) wählbar, keine Pflicht.
  PL als Info (seit 3.45.12): in der Bauvorhaben-Liste (rechte Spalte, für alle) und im BauKon-Fenster „Zuteilung“ als Hinweis
  unter dem BV (nicht änderbar; ohne gewähltes BV leer).
- **Neue Bauvorhaben in BauKon** (seit 3.44): BV mit `createdAt`/`createdBy` (in `_BV/bauvorhaben.json`, ändert sich nicht)
  aus den letzten 4 Wochen ohne Zuteilung stehen in der BauKon-Übersicht; „ausblenden“ gilt für alle (BauKon-Daten, Art
  `ausgeblendet`), Fenster „Ausgeblendete der letzten 4 Wochen“ wie in BauMon. Zahl am Reiter „Übersicht“ (BauMon und BauKon)
  = angezeigte Meldungen ohne ausgeblendete. Ältere BV (ohne `createdAt`) erscheinen nicht.
- **Benutzer und Rechte** (nur Besitzer und Admins): Tabelle mit BauDoc, BauTer (lesen/bearbeiten), BauKon (lesen/bearbeiten, seit 3.42: `kon` = bearbeiten wie bisher, `konRead` = nur lesen), BauMon
  und Admin; „+ Benutzer“ neben der Überschrift.
  **BauTag** (Bautagesbericht, seit 3.46, Reiter in BauMon): verwalten = automatisch mit BauMon (alle BV, auch
  Abgeschicktes ändern/löschen, PDF, Nummern festschreiben); schreiben (`tag`) = Richtmeister, nur die eigenen
  eingeteilten Tage (Verknüpfung „Nutzer der App“ beim Richtmeister in BauMon → Personal), nach dem Abschicken nicht
  mehr änderbar; lesen (`tagRead`) = alle BV ansehen und PDF erstellen. Berichtsnummern laufen nach Datum und werden mit
  der ersten PDF des Montageleiters festgeschrieben; Nachträge danach: „X.k“; „a/b“ nur, falls an einem Tag doch zwei
  Berichte vorliegen (z. B. beide offline abgeschickt – der Montageleiter löscht einen).
  Ein Bericht je BV und Tag für alle auf der Baustelle (seit 3.49.3): Sind mehrere Trupps/Richtmeister an einem Tag auf
  demselben BV eingeteilt, gibt es einen gemeinsamen Tag – Personen addiert, Geräte zusammengeführt, Namen aller
  Richtmeister (`rn` in der Planung, `rmNames` im Bericht, auch in der PDF unter „Richtmeister“). Jeder dieser
  Richtmeister darf schreiben; sobald einer abgeschickt hat, ist der Tag für alle erledigt. Ein zweiter Bericht für
  denselben Tag wird nicht angelegt (Hinweis, wer schon geschrieben hat). „+ Bericht“ fragt nur noch den Tag ab.
  Wetter: vormittags/nachmittags vom Deutschen Wetterdienst (Bright Sky, Kartenposition des BV), antippen zum Ändern.
  Entwurf (seit 3.49.3): Das Formular speichert beim Schreiben laufend auf dem Gerät mit (`tagDrafts` je BV und Tag bzw.
  je Bericht beim Ändern) – übersteht versehentliches Schließen, abgelaufene Anmeldung und Neuladen; „Weiterschreiben“,
  Hinweis „Entwurf vom … wiederhergestellt · verwerfen“; Abschicken löscht ihn. Trupps ohne verknüpften Richtmeister sind
  in der Liste des Montageleiters gekennzeichnet („kein Richtmeister verknüpft“). Ist der Richtmeister laut BauMon an dem
  Tag abwesend (Abwesenheit oder nicht eingeteilt; bei mehreren Richtmeistern erst, wenn keiner da ist), steht in der Zeile „Richtmeister abwesend (Grund)“; der Tag bleibt
  beim Richtmeister unter „Fehlt noch“, bis jemand den Bericht schreibt. Im `auszug.json` steht nur `ra: "1"` ohne Grund
  (Datenschutz). PDF: nur Unterschrift Montage. Admins und Besitzer haben eigene Modul-Häkchen
  (Besitzer: `ownerRights` in `rechte.json`). Die E-Mail-Signatur sehen nur Nutzer mit BauMon.
- **Ordner-Verzeichnis** (seit 3.43): `ordner` in `rechte.json` (Kennungen von `_BV`, `_Geraete`, `BauDoc`,
  `BauDoc/_daten/nutzer`, `BauMon`, `BauKon`, `BauTer`, `BauTag`; pflegt der Besitzer bzw. ein Admin). Ist der Hauptordner nicht
  freigegeben (nur einzelne Ordner), findet die App die Ordner darüber und die Rechte-Datei über ihre Kennung
  (Einladungslink `…?ablage=<driveId>~<itemId>~<Name>~<Kennung rechte.json>`, ältere Links ohne 4. Teil gehen weiter).
  Ohne BauDoc-Recht werden dann nur die persönlichen Einstellungen (Ordner `nutzer`) abgeglichen.
- **Alle Rechte aus** (seit 3.46): Bei einer eingetragenen Person dürfen alle Module aus sein (Rückfrage), z. B. vorübergehend
  während einer Umstellung. Sie bleibt in `rechte.json`, sieht „Vorübergehend gesperrt“ (ohne „Ablage verlassen“, lokale
  Eingaben bleiben auf dem Gerät) und behält nur Lesezugriff auf die Rechte-Datei – nach dem Einschalten sofort wieder Zugriff.
  Neue Personen brauchen weiterhin mindestens ein Modul.
- **Umzug der Ablage** (seit 3.43): `umzug` in `rechte.json` der alten Ablage. `{ state: "sperre" }` – niemand
  schreibt, Eingaben bleiben auf dem Gerät. `{ state: "fertig", ziel: { driveId, itemId, rightsId, mapId, owner } }` –
  jedes Gerät wechselt selbst zur neuen Ablage, stellt die gespeicherten OneDrive-Kennungen anhand der Zuordnungsdatei
  (`mapId`, `{ format: "stahlwork-umzug", map: { alt: neu } }`) um und führt lokale Eingaben mit dem neuen Stand
  zusammen; ohne Freigabe der neuen Ablage erscheint „Zugang wird noch eingerichtet“. Die alte Ablage bleibt als Sicherung.
- **Umzugswerkzeug** (seit 3.47, js/umzug.js): Einstellungen → Karte „Umzug in eine neue Ablage“ (PC; seit 3.49.5 nur der
  Besitzer der bisherigen Ablage, mit dessen Konto angemeldet – auch Fortsetzen/Abbrechen, da nur er die Rechte-Datei schreiben kann). Konto der neuen Ablage verbinden (zweites Konto, wie das Besitzer-Konto), „Umzug starten“: Abgleich,
  Sperre, Ordnerbaum kopieren (über das Gerät), inzwischen Geändertes nachkopieren, Kennungen in allen .json ersetzen,
  `bv-<Ordner>.json` umbenennen, Rechte übernehmen (bisheriger Besitzer wird Admin mit seinen Modulen, Freigaben neu),
  Zuordnung als `_BV/umzug.json`, Zugriff auf den neuen Hauptordner (bzw. Rechte-Datei + `_BV` bei Ordner-Freigaben),
  Vergleich (Anzahl, Größe ohne .json), dann `fertig`. Bei Fehlern bleibt die Sperre: fortsetzen (unvollständige Kopie
  nach Rückfrage in den Papierkorb) oder abbrechen (Sperre weg, bisherige Ablage gilt weiter).
- **Zugriffe je Ordner** (seit 3.43): Passend zu den Rechten setzt die App die Freigaben je Ordner (Rechte-Datei
  für alle nur lesen, seit 3.49.1; `_BV`, `_Geraete`, `nutzer` bearbeiten; BauDoc mit Recht bearbeiten; BauMon bearbeiten bzw. lesen (seit 3.49); BauTer
  bearbeiten bzw. lesen mit BauTer- oder BauMon-Recht – BauMon zeigt anstehende Montagen aus BauTer; BauKon bearbeiten bzw. lesen;
  BauTag bearbeiten mit jedem BauTag-Recht – auch Leser, sie legen PDFs ab; was im Einzelnen erlaubt ist, prüft die App). Setzen kann das nur der Besitzer der
  Ablage: auf seinem Gerät automatisch, sonst auf dem Gerät eines Admins, der unter „Benutzer und Rechte“ zusätzlich das
  **Besitzer-Konto verbunden** hat (gearbeitet wird weiter mit dem eigenen Konto). Was gesetzt ist, steht je Person in
  `rechte.json` (`freigaben`); weicht es vom Soll ab, zeigt die Liste „Freigabe ausstehend“. Freigaben anderer Personen
  bleiben unberührt. **Seit 3.48 generell:** Der Hauptordner „Stahlwork“ wird niemandem freigegeben – OneDrive-Zugriff =
  App-Rechte. Bestehende Freigaben des Hauptordners entfernt der Abgleich erst, wenn alle Ordner-Freigaben der Person
  gesetzt sind (sonst bleibt sie), danach sofort eine zweite, vollständige Prüfung. Neue Nutzer und Entfernen: nur
  Rechte-Datei, die Zugriffe setzt bzw. entfernt der nächste Abgleich. Ohne Hauptordner findet die App alles über die
  Kennung der Rechte-Datei (Einladungslink mit 4. Teil) und das Ordner-Verzeichnis. Dauerhaft ohne eigenes Zutun:
  das Besitzer-Konto auf mindestens einem weiteren Admin-Gerät verbinden.
  Seit 3.48.1: je Person eine eigene Freigabe (einzeln eingeladen). Freigaben, die OneDrive für mehrere Personen
  zusammengefasst hat (z. B. vom Umzug), werden nie einzeln gelöscht; die des Hauptordners erst, wenn bei allen darin
  die Ordner-Freigaben gesetzt sind. Fehlt dem Gerät mit Besitzer-Konto selbst der Zugriff, liest es die Rechte-Datei
  über das Besitzer-Konto und prüft alle Zugriffe vollständig (kann sich nicht selbst aussperren).
  Seit 3.48.2: OneDrive legt keine Ordner-Freigabe an, solange die Person den Zugriff über den Hauptordner erbt. Daher
  in Schritten: Ordner freigeben → Hauptordner-Freigabe entfernen → fehlende Ordner-Freigaben nachholen → prüfen; fehlt
  danach noch etwas, wird der Hauptordner sofort wieder freigegeben (Liste: „Freigabe ausstehend“). Zusammengefasste
  Freigaben mehrerer Personen, die einer davon zu viel erlauben (entfernt, weniger Rechte), werden ersetzt – alle darin
  bekommen ihre eigene Freigabe (nur wenn alle in der Benutzerliste stehen). Sperrseite für Admins ohne Zugriff:
  „Besitzer-Konto (neu) verbinden“ und eine Kurzinfo (Version, Rechte-Datei, Besitzer-Konto, letzte Meldung).
  Seit 3.48.3: OneDrive meldet fehlenden Zugriff meist als „nicht gefunden“ (404) – zählt wie 403, d. h. auch dann
  liest das Gerät mit Besitzer-Konto die Rechte-Datei darüber (über die Kennung, sonst über den Namen im Hauptordner;
  die Kennung wird dabei korrigiert). Kurzinfo zeigt zusätzlich das verbundene Konto und die Antworten beider Konten.
- **Favoriten** (★) gehören zum Nutzer (auf all seinen Geräten gleich) und werden
  komplett auf dem Gerät gehalten, inkl. Fotos.
- **Andere Bauvorhaben** erscheinen nur in der Liste. Der Inhalt wird beim Öffnen
  geladen, Fotos nur als Vorschau.
- **Karte**: Position = Ortsmitte des Bauorts (Auswahl aus den Ortsvorschlägen).
  Pin-Zahl = BV dieser Art am Ort; weitere Arten als Kreise daneben (rot = laufende Montagen, gold = Favoriten, weiß = Archiv).
  Ortssuche und Kartenbilder kommen von OpenStreetMap (nur Ortsnamen werden gesendet).
  `_daten/karte.json` hält die Positionen aller BV.
- Fotos: 1 MB in OneDrive, im PDF stärker komprimiert (PDF max. 15 MB).
- PDF-Anlagen (eine je Eintrag): werden hinten an das Doku-PDF angehängt (Stempel „Anlage N · Seite x/y“), bei Bedarf als Bild verkleinert, damit das PDF ≤ 15 MB bleibt.
- Markieren (Fotos und PDF-Anlagen): Stift, Textfeld, Radiergummi, alle löschen; ein Finger zeichnet, zwei Finger zoomen. Markierungen sind eine eigene Ebene (Vektoren, im Eintrag als `mk` gespeichert), das Original bleibt unverändert. PDF-Anlagen: Markierungen werden beim Erstellen des Doku-PDFs auf die Seiten gelegt (vor dem Verkleinern); zusätzlich liegt in „Anlagen“ die markierte Fassung „<Kennung> <Name> markiert.pdf“ (wird bei Änderungen überschrieben, beim Löschen aller Markierungen entfernt). Fotos: in „Bilder“ liegen das markierte Foto („<Kennung> markiert.jpg“) und das Original („<Kennung>.jpg“) nebeneinander.

## OneDrive einrichten (einmalig, M365-Admin)

1. https://entra.microsoft.com → **App-Registrierungen → Neue Registrierung**
   - Name: `BauDoc`
   - Kontotypen: *Nur Konten in diesem Organisationsverzeichnis*
   - Umleitungs-URI: Plattform **Single-Page-Anwendung (SPA)**,
     `https://buehler-stahlbau.github.io/stahlwork/`
2. **API-Berechtigungen** (delegiert): `User.Read`, `Files.ReadWrite`
   → ggf. *Administratorzustimmung erteilen*
3. Von der Übersichtsseite **Anwendungs-ID (Client ID)** und
   **Verzeichnis-ID (Tenant ID)** in `js/config.js` eintragen.

Die Daten liegen im Ordner „Stahlwork“ eines OneDrive: im eigenen (`driveBase: "/me/drive"`) oder – wie im Betrieb –
als gemeinsame Ablage im OneDrive des Besitzer-Kontos. Dafür greift die App über `/drives/<driveId>` zu und fragt
zusätzlich `Files.ReadWrite.All` an (delegiert, bei Bedarf in den API-Berechtigungen ergänzen). Weitere Umleitungs-URIs
nur für Test-Adressen eintragen: Microsoft meldet nur an eingetragene Adressen zurück.

## Vorgemerkt

- BauTag: Größe von `Stahlwork/BauTag/_daten/bautag.json` beobachten (Berichte der letzten 120 Tage inkl. Unterschriften,
  wird bei jeder Änderung von allen Geräten ganz geladen). Ab etwa 2 MB die Unterschriften in eigene Dateien auslagern.
- Idee: Zeitstrahl je BV – Konstruktion, Fertigung, Montage, Tagesberichte und Dokus eines BV auf einer Zeitachse (z. B. auf der
  BV-Seite, für PL). Richtung passt, noch nicht beauftragt.
- Idee: QR-Code je BV für Bauschild/Container (kleine PDF zum Ausdrucken); Scannen öffnet das BV direkt in der App
  (z. B. BauTag schreiben, BauDoc Fotos). Noch nicht beauftragt.

## Neue Version veröffentlichen

1. Version an drei Stellen hochzählen: `CACHE` in `sw.js` („stahlwork-X-1“, damit installierte Apps die neuen
   Dateien laden), `<meta name="app-version">` in `index.html`, `APP_VERSION` in `js/config.js`.
2. Tests: `./tests/run.sh` (alle müssen „ok“ melden).
3. Auf den Arbeitsstand pushen; live geht es erst mit dem Zusammenführen nach `main` (GitHub Pages).
4. Wenn ältere Versionen nicht mehr abgleichen sollen: Mindestversion unter „Benutzer und Rechte“ setzen.
