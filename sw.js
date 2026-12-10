/*
 * Service worker for the Death Road to Canada web loader.
 *
 * It does three jobs:
 *  1. Adds Cross-Origin-Opener-Policy / Cross-Origin-Embedder-Policy headers to
 *     every same-origin response. GitHub Pages can't send custom headers, and
 *     without them the browser won't give the page SharedArrayBuffer, which the
 *     multi-threaded engine and Boxedwine's audio worklet need.
 *  2. Serves the game files the user uploaded (kept in IndexedDB) at
 *     ./userfiles/<name>, so the Boxedwine shell can fetch them like any URL.
 *  3. Keeps the large Wine filesystem zip in Cache Storage so it only
 *     downloads once.
 */
const SW_VERSION = "drtc-sw-1";
const ROOTFS_CACHE = "drtc-rootfs-v1";
const DB_NAME = "drtc-webloader";
const DB_STORE = "files";

const scopeUrl = new URL(self.registration.scope);
const userFilesPrefix = scopeUrl.pathname + "userfiles/";
const rootfsPrefix = scopeUrl.pathname + "engine/rootfs/";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.startsWith("drtc-rootfs-") && k !== ROOTFS_CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "version") {
    event.source && event.source.postMessage({ version: SW_VERSION });
  }
});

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

async function readUserFile(name) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).get("blob:" + name);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

function withIsolationHeaders(response) {
  // Opaque or error responses can't be rewrapped.
  if (!response || response.status === 0 || response.type === "opaqueredirect") {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveUserFile(url) {
  const name = decodeURIComponent(url.pathname.substring(userFilesPrefix.length));
  const blob = await readUserFile(name);
  if (!blob) {
    return withIsolationHeaders(new Response("Game files not found. Go back to the loader and upload them again.", {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    }));
  }
  return withIsolationHeaders(new Response(blob, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(blob.size),
      "Cache-Control": "no-store",
    },
  }));
}

async function serveRootfs(request) {
  const cache = await caches.open(ROOTFS_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) {
    return withIsolationHeaders(cached);
  }
  const response = await fetch(request);
  if (response.ok) {
    try {
      await cache.put(request, response.clone());
    } catch (e) {
      // Quota errors just mean it downloads again next time.
      console.warn("Could not cache the Wine filesystem:", e);
    }
  }
  return withIsolationHeaders(response);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return; // leave cross-origin requests alone
  }
  if (url.pathname.startsWith(userFilesPrefix)) {
    event.respondWith(serveUserFile(url));
    return;
  }
  if (url.pathname.startsWith(rootfsPrefix) && url.pathname.endsWith(".zip")) {
    event.respondWith(serveRootfs(request));
    return;
  }
  event.respondWith(fetch(request).then(withIsolationHeaders));
});
