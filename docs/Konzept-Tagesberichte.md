# Konzept: Modul „Tagesberichte“ (BauMon) – noch nicht umgesetzt

Digitaler Baustellen-Tagesbericht als eigener Reiter in BauMon.
Stand: Konzept abgestimmt, noch nicht umgesetzt (braucht Schritt 3 nicht).

**Offener Knackpunkt:** Richtmeister-Konten haben keine Microsoft-365-Lizenz und damit
keinen Zugriff auf OneDrive/SharePoint. Zusätzliche Kosten sind nicht gewünscht; gemeinsames
Konto, Gastzugang mit privater E-Mail und offener Link wurden verworfen. Das Modul
ist daher insgesamt zurückgestellt.

## 1. Rollen und Rechte
- **Tagesberichte sind ein eigenes Untermodul von BauMon mit eigener Freigabe** – in der App (eigenes Recht
  in „Benutzer und Rechte“) **und** in OneDrive (eigene Ordner-Freigabe für `Baustelle`). Es wird Personen
  geben, die **nur** diese Freigabe erhalten (ohne BauMon-Planung, BauDoc, BauKon, BauTer). Die App muss für
  solche Nutzer vollständig funktionieren: nur Tagesberichte sichtbar, Abgleich nur des Ordners `Baustelle`
  (plus persönliche Einstellungen), kein Zugriff auf andere Ordner nötig.
  Für die Umstellung auf Ordner-Freigaben (OneDrive-Plan Schritt 3, `freigabeModus: "ordner"`) bedeutet das:
  `Baustelle` wird als eigener Ordner mit eigenem Recht geführt und je Person getrennt freigegeben.
- Jeder Nutzer hat eine **Rolle**: Richtmeister (orange), Montageleiter (blau), Büro (grün).
  **Besitzer** und **Admin** sind ein zusätzliches Label (grau, gleicher Ton) und dürfen Rechte vergeben.
- Rolle setzt die Rechte vor, einzeln anpassbar. Neues eigenes Recht **Tagesberichte**
  (getrennt von BauMon-Planung): Montageleiter „alle“, Büro „ansehen“, Richtmeister „eingeteilte BV“.
- Richtmeister werden mit ihrer BauMon-Person verknüpft („= Name (BauMon)“).
- Richtmeister nutzen die App **nur am Handy** und sehen **nur** Tagesberichte
  (später zusätzlich Reiter „Rapporte“). Kein BauDoc, keine Planung, kein BauKon.

## 2. Ablage OneDrive
- Eigener Ordner **`Baustelle`**, nur an Richtmeister freigegeben (Rapporte später ebenfalls dort).
- Inhalt: je BV eine Berichtsdatei, Fotos (Original max. 1 MB), je Richtmeister ein Planungs-Auszug
  (BV-Nr., Name, Ort/Koordinaten, Datum, Anzahl Mitarbeiter, Bühne/Kran – **keine Namen**).
- Auszug wird von Montageleiter-Geräten bei **jeder Planungsänderung** geschrieben – unabhängig davon,
  ob später jemand die App öffnet. Enthält alle Tage; zukünftige Tage verschleiert, App zeigt nur heute
  und Vergangenes (Richtmeister soll künftige Einsätze nicht sehen).
- In OneDrive darf jeder Richtmeister alle Tagesberichte sehen (bewusst einfach, keine Trennung je BV).
- **Gesamt-PDF** im Ordner **BauMon** (für Richtmeister unsichtbar); ältere PDFs werden gelöscht.

## 3. Wann ist ein Bericht fällig?
- Ein Bericht je BV und Tag, wenn laut Planung mindestens eine Person anwesend ist
  (Urlaub/Krank/Ausgleich/Schulung/freigestellt zählen nicht).
- Zwei Trupps am selben Tag/BV → zwei Berichte (a/b).
- Zuständig: Richtmeister des Trupps; Trupp ohne Richtmeister → **Montageleiter**.
- „**Tag entfallen (z. B. Schlechtwetter …)**“ mit Grund → kein Bericht nötig, erscheint in der PDF
  als kurze Zeile ohne Nummer.
- **Status je BV:** orange „offen“ = BV läuft, für vergangene Tage fehlen Berichte;
  rot = BV laut Planung beendet und Berichte fehlen; grün = vollständig.
- Maßgeblich ist immer die aktuelle Planung. Geschriebene Berichte bleiben immer erhalten
  (kein Hinweis „ohne Planung“).

## 4. Richtmeister
- Sieht ein BV ab dem ersten eigenen Einsatztag (nie zukünftige).
- Darf **alle** Berichte seiner eingeteilten BVs schreiben und ändern (auch die von Kollegen),
  auch nachträglich. **Kein** freier Bericht. Löschen nur Montageleiter.
- Vertretung: Montageleiter trägt den Vertreter in der Planung ein oder schreibt selbst.
- Liste schlank: nur Nr., Datum, Verfasser. Keine PDF-Hinweise.

## 5. Bericht (Felder)
- **Wetter** Vormittag/Nachmittag automatisch (DWD-Daten, Bauort-Koordinaten + Datum, auch rückwirkend),
  kein Handy-Standort. Von Hand änderbar; Markierung nur in der App, **nicht** in der PDF.
- **Anzahl Mitarbeiter** (keine Namen), aus Planung vorbelegt, mit −/+ korrigierbar.
- **Arbeitsgeräte**: Hebebühne/Kran aus BauMon-Planung als an-/abwählbare Häkchen, plus Freitext.
- **Ausgeführte Arbeiten**, **Besondere Vorkommnisse** (mit Diktat).
- **Foto** und **Papierbericht fotografieren** (z. B. wenn ein Monteur ohne App auf Papier schrieb).
- **Unterschrift Montage**. Bauleitung: nur leere Zeile in der PDF (vor Ort nicht möglich).

## 6. Nummerierung
- Laufend je BV nach Datum. Vor der ersten PDF rücken Nummern bei Nachträgen nach.
- Nach einer PDF bleiben Nummern fest; Nachtrag dazwischen = **X.1, X.2**.
- Zwei Trupps an einem Tag = **Xa / Xb**.

## 7. Montageleiter (PC)
- Links BV-Liste mit Status-Punkt, rechts Tabelle: Nr., Datum, Verfasser, Pers., Wetter, Arbeiten, Fotos, Status.
- Hinweise „**neu seit PDF**“ (steht in keiner PDF) und „**seit PDF geändert**“ (in PDF, danach bearbeitet);
  verschwinden mit der nächsten Gesamt-PDF.
- Knöpfe: **Bilder** (Download-Symbol ohne Rahmen wie BauDoc, ZIP aller Originale) links von
  **Bericht anlegen**, dann **Gesamt-PDF erstellen**.

## 8. Gesamt-PDF
- Enthält immer **alle** Tage (ersetzt alle Vorgänger), je Bericht eine Seite.
- Fotos max. drei nebeneinander wie BauDoc; Papierbericht ganzseitig.
- Klein im Fuß: „Gesamt-PDF erstellt am … · ersetzt PDF vom …“.
- Max. 15 MB; Fotos werden bei Bedarf stufenweise stärker komprimiert.

## Stufen
Keine Teilumsetzung: Montageleiter schreiben die Berichte im Alltag praktisch nie, eine Stufe nur für
Montageleiter ist daher nicht sinnvoll. Das Modul ruht komplett, bis die Richtmeister Zugang haben (Lizenzfrage).
