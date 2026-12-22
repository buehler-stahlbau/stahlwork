/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   BauDoc – Einstellungen
   ---------------------------------------------------------
   clientId:  "Anwendungs-ID (Client ID)" aus der App-Registrierung
              in Microsoft Entra. Leer = App läuft nur lokal.
   tenantId:  "Verzeichnis-ID (Tenant ID)". "organizations" geht
              auch, die echte ID ist aber sauberer.
   driveBase: Wo die Daten liegen.
              "/me/drive"               = persönliches OneDrive (Testphase)
              "/sites/{site-id}/drive"  = SharePoint-Ablage (später, für alle)
========================================================= */
export const CONFIG = {
  clientId: "9710374b-0d37-4cc6-8e93-a05c17d16b57",   // BauDoc (App-Registrierung Bühler)
  tenantId: "0f5809d8-bfb7-440e-b308-f43d58bfb884",   // Verzeichnis Friedrich Bühler GmbH & Co. KG
  driveBase: "/me/drive",
  appFolder: "Stahlwork",   // Hauptordner der App – darin je Sparte ein Ordner
  legacyAppFolders: ["BauHub", "Gscheidle", "Bühler"],     // frühere Namen des Hauptordners (werden automatisch umgezogen)
  rootFolder: "BauDoc",     // Ordner der Sparte BauDoc: <appFolder>/BauDoc/<BV>/<Doku>
  archiveFolder: "_Archiv",
  ownFolder: "_Eigene", // je Nutzer ein Unterordner mit seinen eigenen Dokus (ohne BV)
  dataFolder: "_daten",
  devicesFolder: "_Geraete", // <appFolder>/_Geraete/<Gerät>.json: App-Version je Gerät (Übersicht für Admins)
  bvFolder: "_BV",          // <appFolder>/_BV/bauvorhaben.json: Grunddaten aller BV (für alle Module)     // nur für die App: Inhalte je BV + Favoriten je Nutzer
  usersFolder: "nutzer",    // Unterordner in _daten: je Nutzer eine Datei mit seinen Favoriten
  legacyUsersFolder: "_Nutzer", // bis Version 2.8 (wird automatisch umgezogen)
  scopes: ["User.Read", "Files.ReadWrite"],
  monFolder: "BauMon",      // Ordner der Sparte BauMon: <appFolder>/BauMon/_daten/
  konFolder: "BauKon",      // Ordner der Sparte BauKon: <appFolder>/BauKon/_daten/
  tagFolder: "BauTag",      // Bautagesbericht (BauMon): <appFolder>/BauTag/_daten/ (+ PDFs in BauTag/PDF), eigene Freigabe (bis 3.48.3 „Baustelle“)
  terFolder: "BauTer",      // Ordner der Sparte BauTer: <appFolder>/BauTer/_daten/ (+ PDFs in BauTer/Terminplan)
  // BauMon bearbeiten dürfen nur diese Konten (Anmeldename, z. B. "vorname.nachname@firma.de").
  // Leer = alle (Testphase). Später: 1. und 2. Montageleiter eintragen.
  monEditors: [],
  companyName: "Friedrich Bühler GmbH & Co. KG",
  // Benutzer und Rechte: nur Adressen dieser Firma eintragbar
  orgDomains: ["buehler-stahlbau.de"],
};

// Sparten der App (später je Nutzer freischaltbar)
export const SPARTEN = [
  { id: "doc", name: "BauDoc", desc: "Doku, Abnahme", icon: "sparte-baudoc.svg" },
  { id: "ter", name: "BauTer", desc: "Terminplanung", icon: "sparte-bauter.svg" },
  { id: "kon", name: "BauKon", desc: "Konstruktion", icon: "sparte-baukon.svg" },
  { id: "mon", name: "BauMon", desc: "Montage", icon: "sparte-baumon.svg" },
];

export const APP_VERSION = "3.49.6";
