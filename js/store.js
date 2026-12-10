// IndexedDB storage for the uploaded game. The service worker reads the same
// database (see sw.js) to serve the zip to the emulator.
const DB_NAME = "drtc-webloader";
const DB_STORE = "files";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      let result;
      Promise.resolve(fn(tx.objectStore(DB_STORE))).then((r) => { result = r; });
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Storage was refused (the browser may be out of space)."));
    });
  } finally {
    db.close();
  }
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function saveGame(name, blob, meta) {
  await run("readwrite", (store) => {
    store.put(blob, "blob:" + name);
    store.put({ ...meta, name, size: blob.size, savedAt: Date.now() }, "meta");
  });
}

export async function loadMeta() {
  return run("readonly", (store) => req(store.get("meta")));
}

export async function updateMeta(changes) {
  const meta = await loadMeta();
  if (!meta) return;
  await run("readwrite", (store) => { store.put({ ...meta, ...changes }, "meta"); });
}

export async function deleteGame() {
  await run("readwrite", (store) => { store.clear(); });
}

/** Deletes Boxedwine's own IndexedDB stores (Wine prefix + save games). */
export async function deleteEmulatorData() {
  if (!indexedDB.databases) return false;
  const dbs = await indexedDB.databases();
  await Promise.all(dbs
    .filter((d) => d.name && d.name !== DB_NAME && (d.name.startsWith("/root") || d.name.startsWith("/d_drive")))
    .map((d) => new Promise((resolve) => {
      const r = indexedDB.deleteDatabase(d.name);
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    })));
  return true;
}
