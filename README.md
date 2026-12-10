# Death Road to Canada – Web Loader

A static site for GitHub Pages that runs **your own copy** of the Windows version of
Death Road to Canada in the browser. When the site opens, it shows a loader page:
you pick the game folder (or a zip of it), the files are stored in your browser, and
the game is started in [Boxedwine](https://github.com/danoon2/Boxedwine), which is Wine
plus an x86 emulator compiled to WebAssembly.

This repository holds only the loader and the build script for the emulator.
**It contains no game files**, and nothing you load is uploaded anywhere. The files
stay in your browser's storage on your device. It's meant for personal use with a copy you own.

## Turning on GitHub Pages

1. Merge this branch into `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Open the **Actions** tab, pick **Deploy to GitHub Pages**, and click **Run workflow**
   on `main` (it also runs on every push to `main`).
   The first run takes roughly 10–20 minutes because it compiles Boxedwine; later runs reuse a cache.
5. When it finishes, the site is at
   `https://<your-username>.github.io/Death-Road-to-Canada-WebPort/`.

## Using it

1. Open the site in a current desktop browser (Chrome or Edge 137+, Firefox 131+, Safari 18.4+).
2. Click **Choose folder** and pick the folder that has the game's `.exe`
   (in Steam: right-click the game, then **Manage → Browse local files**).
   You can also choose or drop a `.zip` of that folder.
3. Click **Play**. The first launch downloads the Wine filesystem (about 97 MB, cached after
   that) and sets up a Wine prefix, which can take a minute or two.

The next time you visit, your files are still there, so you can press **Play** straight away.
Your saves are stored by Wine in `%APPDATA%\.madgarden\DR2C` inside the emulated Windows,
which lives in the browser's IndexedDB. Clearing this site's data in the browser deletes
the stored game *and* your saves.

**Launch options** (on the loader page):

- **Program**: the loader guesses the game's `.exe`. Change it here if it picked the wrong one.
- **Engine**: *Multi-threaded JIT* runs the emulator off the page's main thread and is the
  default when the browser allows it. *Single-threaded JIT* is the fallback. If the game
  misbehaves in one, try the other.
- **Extra Boxedwine URL parameters**: passed straight to Boxedwine, for example
  `resolution=1280x720`, `bpp=16`, or `skipFrameFPS=30`.

## How it works

| Part | What it does |
| --- | --- |
| `index.html`, `js/loader.js` | The loader page. Packs a chosen folder into an uncompressed zip (`js/zip.js`) or uses your zip as is, and stores it in IndexedDB (`js/store.js`). |
| `sw.js` | Service worker. Adds the `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` headers GitHub Pages can't send (needed for `SharedArrayBuffer`, threads and the audio worklet), serves your stored zip at `userfiles/drtc.zip` so Boxedwine can load it, and caches the Wine filesystem. |
| `tools/build-site.sh` | Fetches Boxedwine at a pinned commit, compiles the `jit` and `multiThreadedJit` WebAssembly builds, downloads the matching Wine 11 web filesystem (checked against its SHA-256), and assembles `_site/`. |
| `.github/workflows/pages.yml` | Runs the build with Emscripten 5.0.7 and deploys `_site/` to Pages. |

Boxedwine mounts the game zip at `C:\files`, starts `wine <your exe>` from its folder, and
keeps the Wine prefix (including saves) in IndexedDB.

Every file in the deployed site is well under GitHub Pages' 100 MB per-file limit
(the largest is the 97 MB Wine filesystem); the build fails if one goes over.

### Building locally

```sh
source ~/emsdk/emsdk_env.sh   # Emscripten 5.0.7
bash tools/build-site.sh
cd _site && python3 -m http.server 8000
```

Then open <http://localhost:8000/>. The service worker supplies the isolation headers,
so a plain static server is enough.

## Limitations

- Speed depends heavily on your computer. Boxedwine emulates an x86 CPU in WebAssembly,
  so expect it to be much slower than running the game natively.
- Needs a desktop browser with WebGL 2. Phones and tablets are unlikely to work well.
- Firefox private windows don't allow service workers, so the loader won't work there.
- The browser may evict stored data if the disk is nearly full. The loader asks for
  persistent storage to make that less likely.

## Credits and licences

- [Boxedwine](https://github.com/danoon2/Boxedwine) by James Bryant and contributors (GPL-2.0).
  The deployed engine is built unchanged from the commit pinned in `tools/build-site.sh`.
- [Wine](https://www.winehq.org/) (LGPL-2.1), packaged by the Boxedwine project.
- Death Road to Canada is © Rocketcat Games and Madgarden. This project isn't affiliated with them.
  You need your own copy of the game.
