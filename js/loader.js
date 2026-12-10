import { buildStoredZip, listZipEntries } from "./zip.js";
import { saveGame, loadMeta, updateMeta, deleteGame, deleteEmulatorData } from "./store.js";

// The uploaded game is always stored under this name. Boxedwine keys its save
// storage on the app zip's name, so keeping it fixed means saves survive a
// re-upload of the game files.
const APP_ZIP = "drtc.zip";
const ROOTFS_ZIP = "TinyCore15Wine11.0-web.zip";
// Only the single-threaded engine is built: the game draws with old
// fixed-function OpenGL, which needs Emscripten's GL emulation (see
// tools/build-site.sh), and that emulation crashes in the multi-threaded
// engine, where the canvas lives in a worker.
const MODES = {
  jit: { label: "Single-threaded JIT", dir: "engine/jit/", needsIsolation: false },
};

const $ = (id) => document.getElementById(id);
const els = {
  status: $("status"),
  engineNote: $("engine-note"),
  drop: $("drop"),
  folderInput: $("folder-input"),
  zipInput: $("zip-input"),
  progress: $("progress"),
  progressBar: $("progress-bar"),
  progressText: $("progress-text"),
  game: $("game"),
  gameName: $("game-name"),
  gameInfo: $("game-info"),
  exeSelect: $("exe-select"),
  modeSelect: $("mode-select"),
  soundCheck: $("sound-check"),
  extraParams: $("extra-params"),
  playBtn: $("play-btn"),
  replaceBtn: $("replace-btn"),
  forgetBtn: $("forget-btn"),
  resetBtn: $("reset-btn"),
  upload: $("upload"),
  error: $("error"),
};

function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

function showError(message) {
  els.error.textContent = message || "";
  els.error.hidden = !message;
}

function setProgress(label, fraction) {
  els.progress.hidden = fraction == null;
  if (fraction != null) {
    els.progressBar.style.width = Math.round(fraction * 100) + "%";
    els.progressText.textContent = label;
  }
}

// ---------------------------------------------------------------------------
// Service worker: needed for COOP/COEP (SharedArrayBuffer) and to serve the
// uploaded zip to the emulator.
async function ensureServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    throw new Error("This browser doesn't support service workers, which the loader needs. Try a current Chrome, Edge or Firefox, and don't use a private window in Firefox.");
  }
  const reg = await navigator.serviceWorker.register("sw.js", { scope: "./" });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller || !crossOriginIsolated) {
    // First visit: the page loaded before the worker existed. Reload once so
    // the worker controls this page and adds the isolation headers.
    if (!sessionStorage.getItem("drtc-sw-reloaded")) {
      sessionStorage.setItem("drtc-sw-reloaded", "1");
      location.reload();
      return new Promise(() => {});
    }
  }
  sessionStorage.removeItem("drtc-sw-reloaded");
  return reg;
}

async function checkEngine() {
  const found = {};
  await Promise.all(Object.entries(MODES).map(async ([key, mode]) => {
    try {
      const r = await fetch(mode.dir + "boxedwine.wasm", { method: "HEAD", cache: "no-store" });
      found[key] = r.ok;
    } catch {
      found[key] = false;
    }
  }));
  let rootfs = false;
  try {
    const r = await fetch("engine/rootfs/" + ROOTFS_ZIP, { method: "HEAD", cache: "no-store" });
    rootfs = r.ok;
  } catch { /* ignore */ }
  return { found, rootfs };
}

// ---------------------------------------------------------------------------
// Picking the executable

const EXE_BAD = /(unins|setup|install|crash|redist|vcredist|vc_redist|dxsetup|dxwebsetup|directx|dotnet|launcher_helper|ue4prereq)/i;
const EXE_GOOD = /(death|road|canada|dr2c|drtc|prog)/i;

function scoreExe(path, size) {
  const name = path.split("/").pop();
  let score = 0;
  if (EXE_GOOD.test(name)) score += 50;
  if (EXE_BAD.test(name)) score -= 100;
  score -= (path.split("/").length - 1) * 5;  // prefer shallow
  score += Math.min(20, size / (1024 * 1024)); // prefer bigger
  return score;
}

function rankExes(entries) {
  return entries
    .filter((e) => !e.directory && e.name.toLowerCase().endsWith(".exe"))
    .map((e) => ({ path: e.name, size: e.size, score: scoreExe(e.name, e.size) }))
    .sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Turning an upload into a stored zip

// Strip a single top-level folder that every file shares, so the game sits
// directly at C:\files.
function stripCommonRoot(items) {
  if (items.length === 0) return items;
  const first = items[0].path.split("/");
  if (first.length < 2) return items;
  const root = first[0] + "/";
  if (!items.every((it) => it.path.startsWith(root))) return items;
  return items.map((it) => ({ ...it, path: it.path.substring(root.length) }));
}

async function packFiles(items, sourceLabel) {
  items = stripCommonRoot(items.filter((it) => it.path && !it.path.endsWith("/")));
  if (items.length === 0) throw new Error("That folder is empty.");
  const zipped = items.filter((it) => it.path.toLowerCase().endsWith(".zip"));
  if (items.length === 1 && zipped.length === 1) {
    return useZip(items[0].file);
  }
  items.sort((a, b) => a.path.localeCompare(b.path));
  const exes = rankExes(items.map((it) => ({ name: it.path, size: it.file.size })));
  if (exes.length === 0) {
    throw new Error("No .exe file was found in that folder. Pick the folder that has the game's .exe in it (the Windows version of the game).");
  }
  setProgress("Packing files…", 0);
  const blob = await buildStoredZip(items, (done, total) => {
    setProgress(`Packing files… ${formatBytes(done)} of ${formatBytes(total)}`, total ? done / total : 1);
  });
  await store(blob, exes, sourceLabel, items.length);
}

async function useZip(file) {
  setProgress("Reading zip…", 0.05);
  const entries = await listZipEntries(file);
  const exes = rankExes(entries);
  if (exes.length === 0) {
    throw new Error("No .exe file was found in that zip. Make sure it's the Windows version of the game.");
  }
  await store(file, exes, file.name, entries.filter((e) => !e.directory).length);
}

async function store(blob, exes, sourceLabel, fileCount) {
  setProgress(`Saving ${formatBytes(blob.size)} to browser storage…`, 0.98);
  if (navigator.storage && navigator.storage.persist) {
    try { await navigator.storage.persist(); } catch { /* optional */ }
  }
  await saveGame(APP_ZIP, blob, {
    source: sourceLabel,
    fileCount,
    exes: exes.slice(0, 30).map((e) => e.path),
    exe: exes[0].path,
  });
  setProgress(null, null);
  await refresh();
}

// Walk a dropped folder (DataTransferItem.webkitGetAsEntry)
async function readEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push({ path: prefix + entry.name, file, lastModified: file.lastModified });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (batch.length === 0) break;
      for (const child of batch) {
        await readEntry(child, prefix + entry.name + "/", out);
      }
    }
  }
}

async function handleUpload(task) {
  showError("");
  setBusy(true);
  try {
    await task();
  } catch (e) {
    console.error(e);
    setProgress(null, null);
    showError(e.message || String(e));
  } finally {
    setBusy(false);
  }
}

function setBusy(busy) {
  for (const b of [els.playBtn, els.replaceBtn, els.forgetBtn, els.resetBtn]) b.disabled = busy;
  els.drop.classList.toggle("busy", busy);
}

// ---------------------------------------------------------------------------
// UI

let engineState = { found: {}, rootfs: false };

async function refresh() {
  const meta = await loadMeta();
  els.game.hidden = !meta;
  els.upload.hidden = !!meta;
  if (!meta) return;

  els.gameName.textContent = meta.source || "Game files";
  els.gameInfo.textContent = `${meta.fileCount} files, ${formatBytes(meta.size)}, stored in this browser`;
  els.exeSelect.innerHTML = "";
  for (const path of meta.exes) {
    const opt = document.createElement("option");
    opt.value = path;
    opt.textContent = path;
    opt.selected = path === meta.exe;
    els.exeSelect.appendChild(opt);
  }
  els.modeSelect.value = meta.mode && MODES[meta.mode] ? meta.mode : defaultMode();
  els.soundCheck.checked = meta.sound !== false;
  els.extraParams.value = meta.extra || "";
}

function defaultMode() {
  return "jit";
}

function buildLaunchUrl(meta) {
  const mode = MODES[els.modeSelect.value] || MODES.jit;
  const exePath = els.exeSelect.value || meta.exe;
  const slash = exePath.lastIndexOf("/");
  const dir = slash >= 0 ? exePath.substring(0, slash) : "";
  const exe = exePath.substring(slash + 1);
  const params = [
    ["root", ROOTFS_ZIP],
    ["rootBase", "../rootfs/"],
    ["app", APP_ZIP],
    ["appBase", "../../userfiles/"],
    ["p", exe],
    ["w", "c:/files" + (dir ? "/" + dir : "")],
  ];
  if (!els.soundCheck.checked) params.push(["sound", "false"]);
  let query = params.map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&");
  const extra = els.extraParams.value.trim().replace(/^[?&]+/, "");
  if (extra) query += "&" + extra;
  return mode.dir + "boxedwine.html?" + query;
}

async function play() {
  const meta = await loadMeta();
  if (!meta) return;
  const modeKey = els.modeSelect.value;
  const mode = MODES[modeKey];
  if (!engineState.found[modeKey]) {
    showError(`The ${mode.label} engine isn't on this site. Run the "Deploy to GitHub Pages" workflow (see README).`);
    return;
  }
  if (mode.needsIsolation && !crossOriginIsolated) {
    showError("Multi-threaded mode needs SharedArrayBuffer, which isn't available on this page. Reload the page once, or use Single-threaded JIT.");
    return;
  }
  await updateMeta({
    exe: els.exeSelect.value,
    mode: modeKey,
    sound: els.soundCheck.checked,
    extra: els.extraParams.value.trim(),
  });
  location.href = buildLaunchUrl(meta);
}

function wireUi() {
  els.folderInput.addEventListener("change", () => {
    const files = [...els.folderInput.files];
    els.folderInput.value = "";
    if (files.length === 0) return;
    const label = (files[0].webkitRelativePath || files[0].name).split("/")[0];
    handleUpload(() => packFiles(files.map((f) => ({
      path: f.webkitRelativePath || f.name, file: f, lastModified: f.lastModified,
    })), label));
  });
  els.zipInput.addEventListener("change", () => {
    const file = els.zipInput.files[0];
    els.zipInput.value = "";
    if (file) handleUpload(() => useZip(file));
  });

  els.drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.drop.classList.add("over");
  });
  els.drop.addEventListener("dragleave", () => els.drop.classList.remove("over"));
  els.drop.addEventListener("drop", (e) => {
    e.preventDefault();
    els.drop.classList.remove("over");
    const items = [...(e.dataTransfer.items || [])];
    const entries = items.map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    handleUpload(async () => {
      if (entries.length === 1 && entries[0].isFile && entries[0].name.toLowerCase().endsWith(".zip")) {
        const file = await new Promise((res, rej) => entries[0].file(res, rej));
        return useZip(file);
      }
      if (entries.length === 0) throw new Error("Drop the game folder or a zip of it.");
      setProgress("Reading folder…", 0.01);
      const out = [];
      for (const entry of entries) await readEntry(entry, "", out);
      const label = entries.length === 1 ? entries[0].name : "Game files";
      return packFiles(out, label);
    });
  });

  els.playBtn.addEventListener("click", play);
  els.replaceBtn.addEventListener("click", () => {
    els.upload.hidden = false;
    els.upload.scrollIntoView({ behavior: "smooth" });
  });
  els.forgetBtn.addEventListener("click", async () => {
    if (!confirm("Delete the game files stored in this browser? Your saves are kept.")) return;
    await deleteGame();
    await refresh();
  });
  els.resetBtn.addEventListener("click", async () => {
    if (!confirm("Delete your save games and the Wine setup stored in this browser? This can't be undone.")) return;
    els.resetBtn.disabled = true;
    const ok = await deleteEmulatorData();
    els.resetBtn.disabled = false;
    showError(ok ? "" : "This browser can't list its databases. Clear this site's data in the browser settings instead.");
    els.status.textContent = ok ? "Wine settings and save games were deleted." : els.status.textContent;
  });
}

async function main() {
  wireUi();
  try {
    await ensureServiceWorker();
  } catch (e) {
    showError(e.message);
  }
  engineState = await checkEngine();
  const anyEngine = Object.values(engineState.found).some(Boolean);
  if (!anyEngine || !engineState.rootfs) {
    els.engineNote.hidden = false;
  }
  for (const [key, mode] of Object.entries(MODES)) {
    const opt = els.modeSelect.querySelector(`option[value="${key}"]`);
    if (!opt) continue;
    opt.disabled = !engineState.found[key] || (mode.needsIsolation && !crossOriginIsolated);
  }
  els.status.textContent = crossOriginIsolated
    ? "Ready."
    : "Ready. (Cross-origin isolation is off, so sound may not work. Reload the page once.)";
  await refresh();
}

main();
