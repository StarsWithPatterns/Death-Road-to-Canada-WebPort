// Small zip helpers for the loader: list the entries of an uploaded zip, and
// pack a folder of files into an uncompressed ("stored") zip that Boxedwine
// can mount. No dependencies, works on Blobs so big games aren't copied around.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c;
}

async function crc32OfBlob(blob, onBytes) {
  const CHUNK = 8 * 1024 * 1024;
  let crc = 0xffffffff;
  for (let offset = 0; offset < blob.size; offset += CHUNK) {
    const part = new Uint8Array(await blob.slice(offset, offset + CHUNK).arrayBuffer());
    crc = crc32Update(crc, part);
    if (onBytes) onBytes(part.length);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !isNaN(date) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, day };
}

const MAX_ZIP32 = 0xffffffff;

/**
 * Packs files into a stored (uncompressed) zip.
 * @param {{path: string, file: Blob, lastModified?: number}[]} entries
 * @param {(done: number, total: number) => void} onProgress bytes hashed so far
 * @returns {Promise<Blob>}
 */
export async function buildStoredZip(entries, onProgress) {
  const encoder = new TextEncoder();
  const total = entries.reduce((sum, e) => sum + e.file.size, 0);
  let done = 0;
  const parts = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    const size = entry.file.size;
    if (size >= MAX_ZIP32 || offset + size + 30 + name.length >= MAX_ZIP32) {
      throw new Error("These files are larger than 4 GB, which this loader can't pack. Upload a zip of the game instead.");
    }
    const crc = await crc32OfBlob(entry.file, (n) => {
      done += n;
      if (onProgress) onProgress(done, total);
    });
    const { time, day } = dosDateTime(new Date(entry.lastModified || Date.now()));

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);        // version needed
    local.setUint16(6, 0x0800, true);    // UTF-8 names
    local.setUint16(8, 0, true);         // stored
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, entry.file);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);           // made by
    cd.setUint16(6, 20, true);           // version needed
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, day, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, size, true);
    cd.setUint32(24, size, true);
    cd.setUint16(28, name.length, true);
    cd.setUint16(30, 0, true);
    cd.setUint16(32, 0, true);
    cd.setUint16(34, 0, true);
    cd.setUint16(36, 0, true);
    cd.setUint32(38, 0, true);
    cd.setUint32(42, offset, true);
    central.push(cd.buffer, name);

    offset += 30 + name.length + size;
  }

  const centralSize = central.reduce((sum, p) => sum + p.byteLength, 0);
  if (entries.length > 0xffff) {
    throw new Error("Too many files to pack (more than 65,535). Upload a zip of the game instead.");
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  end.setUint16(20, 0, true);

  return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
}

/**
 * Lists the file names in a zip (from its central directory).
 * @param {Blob} blob
 * @returns {Promise<{name: string, size: number, directory: boolean}[]>}
 */
export async function listZipEntries(blob) {
  const tailSize = Math.min(blob.size, 65536 + 22);
  const tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That file doesn't look like a zip.");

  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);

  if (cdOffset === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
    // Zip64: find the zip64 end of central directory record via its locator.
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) {
      throw new Error("Unsupported zip format.");
    }
    const z64Offset = Number(tail.getBigUint64(loc + 8, true));
    const z64 = new DataView(await blob.slice(z64Offset, z64Offset + 56).arrayBuffer());
    if (z64.getUint32(0, true) !== 0x06064b50) throw new Error("Unsupported zip format.");
    count = Number(z64.getBigUint64(32, true));
    cdSize = Number(z64.getBigUint64(40, true));
    cdOffset = Number(z64.getBigUint64(48, true));
  }

  const cd = new DataView(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const utf8 = new TextDecoder("utf-8");
  const cp437 = new TextDecoder("ibm866"); // close enough for file names in old zips
  const entries = [];
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const flags = cd.getUint16(p + 8, true);
    const size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const nameBytes = new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen);
    const name = (flags & 0x0800 ? utf8 : cp437).decode(nameBytes).replace(/\\/g, "/");
    entries.push({ name, size, directory: name.endsWith("/") });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
