/* © 2026 Friedrich Bühler GmbH & Co. KG – alle Rechte vorbehalten. Nutzung nur mit schriftlicher Zustimmung (siehe LICENSE). */
/* =========================================================
   Einfache ZIP-Datei (ohne Komprimierung – JPG sind bereits komprimiert)
   für Browser ohne Ordnerzugriff (z. B. Firefox)
========================================================= */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// files: [{ name, blob, date? }] -> Blob (application/zip); date = Zeitstempel der Datei (z. B. Aufnahmezeit)
export async function makeZip(files, onProgress = () => {}) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  for (let i = 0; i < files.length; i++) {
    onProgress(i, files.length);
    const fd = files[i].date instanceof Date && !isNaN(files[i].date) && files[i].date.getFullYear() >= 1980 ? files[i].date : now;
    const { time, date } = dosTime(fd);
    const data = new Uint8Array(await files[i].blob.arrayBuffer());
    const name = enc.encode(files[i].name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); // UTF-8-Dateinamen
    lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + data.length;
  }
  const csize = central.reduce((n, b) => n + (b.byteLength ?? b.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}

/* Schrittweise (Export eines BV, seit 3.46): Datei für Datei hinzufügen, der Inhalt bleibt als Blob
   (der Browser lagert große Daten selbst aus). Gleicher Name zweimal: „ (2)“ anhängen. Bis 4 GB. */
export const MAX_ZIP = 0xffffffff - 1;
export function createZip() {
  const enc = new TextEncoder();
  const parts = [], central = [], names = new Set();
  let offset = 0, count = 0;
  const { time, date } = dosTime(new Date());
  const unique = (name) => {
    let n = name, i = 2;
    while (names.has(n.toLowerCase())) { n = name.replace(/(\.[^./]+)?$/, (ext) => ` (${i})${ext || ""}`); i++; }
    names.add(n.toLowerCase());
    return n;
  };
  return {
    get size() { return offset; },
    async add(name, data) {
      const blob = data instanceof Blob ? data : new Blob([typeof data === "string" ? enc.encode(data) : data]);
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (offset + buf.length + 1000 > MAX_ZIP) throw new Error("Export größer als 4 GB");
      const nb = enc.encode(unique(name));
      const crc = crc32(buf);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, buf.length, true); lh.setUint32(22, buf.length, true); lh.setUint16(26, nb.length, true);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, buf.length, true); ch.setUint32(24, buf.length, true); ch.setUint16(28, nb.length, true); ch.setUint32(42, offset, true);
      parts.push(lh.buffer, nb, blob);
      central.push(ch.buffer, nb);
      offset += 30 + nb.length + buf.length;
      count++;
    },
    finish() {
      const csize = central.reduce((n, b) => n + (b.byteLength ?? b.length), 0);
      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true);
      end.setUint32(12, csize, true); end.setUint32(16, offset, true);
      return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
    },
  };
}
