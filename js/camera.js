/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Live-Kamera in Stahlwork (PC-Kamera und Handy)
   Mehrere Fotos hintereinander, am Ende einmal „Übernehmen“ – ohne Bestätigen je Foto.
   Am Handy lässt sich in der Ansicht auf die eingebaute Kamera-App umschalten (beste Qualität, Blitz) –
   deren Foto kommt mit in die Serie.
   captureFromWebcam() liefert ein Array von Fotos (File),
   leer wenn abgebrochen.
========================================================= */
import { toast } from "./util.js";

export const isMobileDevice =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function hasWebcam() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;
}

export function captureFromWebcam() {
  return new Promise((resolve) => {
    const shots = [];
    let stream = null;
    let devices = [];
    let deviceIdx = 0;

    const wrap = document.createElement("div");
    wrap.className = "cam-modal";
    wrap.innerHTML = `
      <div class="cam-inner ${isMobileDevice ? "cam-mobile" : ""}" role="dialog" aria-label="Kamera">
        ${isMobileDevice ? `<div class="cam-top">` : ""}
          ${isMobileDevice ? `<button class="cam-appbtn" data-a="app" type="button" title="Eingebaute Kamera-App öffnen (beste Qualität, Blitz)"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg> Kamera-App</button>
          <input class="cam-appinput" type="file" accept="image/*" capture="environment" hidden />` : ""}
          ${isMobileDevice ? `<button class="cam-switch" data-a="switch" type="button" hidden aria-label="Kamera wechseln" title="Kamera wechseln"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><path d="M9 12.5a3 3 0 0 1 5.2-1.6M15 14.5a3 3 0 0 1-5.2 1.6"/><path d="M14.5 9.5v1.6h-1.6M9.5 17.5v-1.6h1.6"/></svg></button>` : ""}
        ${isMobileDevice ? `</div>` : ""}
        <div class="cam-view">
          <video playsinline muted autoplay></video>
          <div class="cam-flash"></div>
          <div class="cam-msg">Kamera wird gestartet …</div>
        </div>
        <div class="cam-shots"></div>
        <div class="cam-actions">
          <button class="secondary" data-a="cancel" type="button">Abbrechen</button>
          ${isMobileDevice ? "" : `<button class="secondary" data-a="switch" type="button" hidden>Kamera wechseln</button>`}
          <button class="cam-shutter" data-a="shot" type="button" aria-label="Foto aufnehmen" disabled></button>
          <button class="primary" data-a="done" type="button" disabled>Übernehmen</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const video = wrap.querySelector("video");
    const msg = wrap.querySelector(".cam-msg");
    const flash = wrap.querySelector(".cam-flash");
    const strip = wrap.querySelector(".cam-shots");
    const btnShot = wrap.querySelector('[data-a="shot"]');
    const btnDone = wrap.querySelector('[data-a="done"]');
    const btnSwitch = wrap.querySelector('[data-a="switch"]');

    function stop() {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }

    async function start() {
      stop();
      btnShot.disabled = true;
      msg.style.display = "";
      msg.textContent = "Kamera wird gestartet …";
      // Handy: möglichst hohe Auflösung (Foto-Format 4:3); wird beim Speichern ohnehin verkleinert
      const video0 = isMobileDevice ? { width: { ideal: 4032 }, height: { ideal: 3024 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } };
      const constraints = devices[deviceIdx]
        ? { video: { ...video0, deviceId: { exact: devices[deviceIdx].deviceId } }, audio: false }
        : { video: { ...video0, facingMode: "environment" }, audio: false };
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        video.srcObject = stream;
        await video.play().catch(() => {});
        msg.style.display = "none";
        btnShot.disabled = false;
        if (!devices.length) {
          devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
          const cur = stream.getVideoTracks()[0]?.getSettings().deviceId;
          const i = devices.findIndex((d) => d.deviceId === cur);
          deviceIdx = i >= 0 ? i : 0;
          btnSwitch.hidden = devices.length < 2;
        }
      } catch (e) {
        console.warn("Kamera", e);
        const text = e && e.name === "NotAllowedError"
          ? (isMobileDevice ? "Kein Zugriff auf die Kamera. Bitte Zugriff erlauben – oder oben links „Kamera-App“ nutzen." : "Kein Zugriff auf die Kamera. Bitte im Browser erlauben (Schloss-Symbol links neben der Adresse).")
          : e && e.name === "NotFoundError"
            ? "Keine Kamera gefunden."
            : e && e.name === "NotReadableError"
              ? "Die Kamera wird gerade von einem anderen Programm benutzt (z. B. Teams)."
              : "Kamera konnte nicht gestartet werden.";
        msg.textContent = text;
        msg.style.display = "";
      }
    }

    function shoot() {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(video, 0, 0, w, h);
      flash.classList.remove("on");
      void flash.offsetWidth;
      flash.classList.add("on");
      c.toBlob((blob) => {
        if (!blob) return;
        addShot(new File([blob], `kamera-${Date.now()}.jpg`, { type: "image/jpeg" }));
      }, "image/jpeg", 0.92);
    }

    function addShot(file) {
        shots.push(file);
        const url = URL.createObjectURL(file);
        const item = document.createElement("div");
        item.className = "cam-shot";
        item.innerHTML = `<img src="${url}" alt="Foto" /><button type="button" aria-label="Foto verwerfen">×</button>`;
        item.querySelector("button").onclick = () => {
          const i = shots.indexOf(file);
          if (i >= 0) shots.splice(i, 1);
          URL.revokeObjectURL(url);
          item.remove();
          updateDone();
        };
        strip.appendChild(item);
        strip.scrollLeft = strip.scrollWidth;
        updateDone();
    }

    // Handy: eingebaute Kamera-App (Foto kommt in die Serie, danach läuft die Kamera in Stahlwork weiter)
    let picking = false;
    const appInput = wrap.querySelector(".cam-appinput");
    function openApp() {
      if (!appInput) return;
      picking = true;
      stop();
      msg.textContent = "Kamera-App ist geöffnet …";
      msg.style.display = "";
      btnShot.disabled = true;
      appInput.value = "";
      appInput.click();
    }
    const backFromApp = () => { if (!picking) return; picking = false; if (wrap.isConnected) start(); };
    if (appInput) {
      appInput.addEventListener("change", () => {
        for (const f of Array.from(appInput.files || [])) addShot(f);
        backFromApp();
      });
      appInput.addEventListener("cancel", backFromApp);
      // ältere Browser melden „Abbrechen“ nicht: beim Zurückkommen kurz warten, dann weiter
      window.addEventListener("focus", onFocus);
    }
    function onFocus() { setTimeout(() => { if (picking && !(appInput.files && appInput.files.length)) backFromApp(); }, 1200); }

    function updateDone() {
      btnDone.disabled = !shots.length;
      // Handy: Anzahl als kleines Zeichen an der Ecke (passt in die schmale Knopfleiste)
      if (isMobileDevice) btnDone.innerHTML = `Übernehmen${shots.length ? `<span class="cam-count">${shots.length}</span>` : ""}`;
      else btnDone.textContent = shots.length ? `Übernehmen (${shots.length})` : "Übernehmen";
    }

    // Handy: App verlassen (z. B. Anruf, App-Wechsel) -> bisherige Fotos sofort übernehmen, damit nichts verloren geht;
    // ohne Fotos: Kamera beim Zurückkommen neu starten (iOS beendet sie im Hintergrund)
    const onVis = () => {
      if (picking) return; // Kamera-App ist offen – kein App-Wechsel
      if (document.visibilityState === "hidden") { if (shots.length) close(shots.slice()); }
      else if (!stream || !stream.active || stream.getVideoTracks().some((t) => t.readyState === "ended")) start();
    };
    document.addEventListener("visibilitychange", onVis);

    function close(result) {
      stop();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      strip.querySelectorAll("img").forEach((im) => URL.revokeObjectURL(im.src));
      wrap.remove();
      resolve(result);
    }

    const onKey = (e) => {
      if (e.key === "Escape") close([]);
      if ((e.key === " " || e.key === "Enter") && !btnShot.disabled && document.activeElement === document.body) {
        e.preventDefault();
        shoot();
      }
    };
    document.addEventListener("keydown", onKey);

    wrap.addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]");
      if (!a) return;
      if (a.dataset.a === "cancel") {
        if (shots.length && !confirm(`${shots.length} aufgenommene(s) Foto(s) verwerfen?`)) return;
        close([]);
      }
      if (a.dataset.a === "shot") shoot();
      if (a.dataset.a === "app") openApp();
      if (a.dataset.a === "done") close(shots.slice());
      if (a.dataset.a === "switch" && devices.length > 1) {
        deviceIdx = (deviceIdx + 1) % devices.length;
        start();
      }
    });

    if (!hasWebcam()) {
      toast("Dieser Browser erlaubt keinen Kamerazugriff.", "warn");
      close([]);
      return;
    }
    start();
  });
}
