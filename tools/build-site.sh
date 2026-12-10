#!/usr/bin/env bash
# Builds the static site into ./_site:
#   - the loader (index.html, js/, css/, sw.js)
#   - Boxedwine compiled to WebAssembly (single-threaded JIT build, with
#     Emscripten's fixed-function OpenGL emulation)
#   - the Wine filesystem zip Boxedwine boots from
#
# Needs: git, make, python3, curl, sha256sum, and Emscripten (emcc) on PATH.
# Used by .github/workflows/pages.yml; also works locally.
set -euo pipefail

BOXEDWINE_REPO="${BOXEDWINE_REPO:-https://github.com/danoon2/Boxedwine.git}"
# Pinned so the engine and filesystem stay compatible. Bump both together.
BOXEDWINE_COMMIT="${BOXEDWINE_COMMIT:-0fa70a84992fb5bf638f05eaf889e0b465282d90}"
ROOTFS_NAME="TinyCore15Wine11.0-web.zip"
ROOTFS_URL="${ROOTFS_URL:-https://boxedwine.org/v2/48/${ROOTFS_NAME}}"
ROOTFS_SHA256="be55b078d6937d4ad5d0fb45d152307121b193a6e51c43d7cab3ae26e001d64e"
# Only the single-threaded JIT: the multi-threaded one crashes with
# LEGACY_GL_EMULATION (below), since its canvas lives in a worker.
TARGETS="${TARGETS:-jit}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-$ROOT/.build}"
SITE="${SITE:-$ROOT/_site}"

mkdir -p "$WORK"

# 1. Boxedwine source at the pinned commit
if [ ! -d "$WORK/boxedwine/.git" ]; then
  git init -q "$WORK/boxedwine"
  git -C "$WORK/boxedwine" remote add origin "$BOXEDWINE_REPO"
fi
if [ "$(git -C "$WORK/boxedwine" rev-parse HEAD 2>/dev/null || true)" != "$BOXEDWINE_COMMIT" ]; then
  git -C "$WORK/boxedwine" fetch -q --depth 1 origin "$BOXEDWINE_COMMIT"
  git -C "$WORK/boxedwine" checkout -q --force FETCH_HEAD
fi

# Death Road to Canada draws with fixed-function OpenGL 1.x (glMatrixMode,
# glEnableClientState, client-side vertex arrays...). Boxedwine hands OpenGL
# calls straight to WebGL 2, which has no fixed-function pipeline, so the game
# showed only a black window. Emscripten's LEGACY_GL_EMULATION adds that
# pipeline on top of WebGL. It can't be combined with FULL_ES3, which Boxedwine
# uses for Direct3D games through WineD3D; this site only runs one OpenGL game.
mk="$WORK/boxedwine/project/emscripten/makefile"
if ! grep -q -- "-sLEGACY_GL_EMULATION=1" "$mk"; then
  grep -q -- " -sFULL_ES3 " "$mk" || { echo "makefile changed: no -sFULL_ES3 to replace"; exit 1; }
  sed -i 's/ -sFULL_ES3 / -sLEGACY_GL_EMULATION=1 -sMAX_WEBGL_VERSION=2 /' "$mk"
fi

# 2. Build the engine
rm -rf "$SITE"
mkdir -p "$SITE/engine/rootfs"
for target in $TARGETS; do
  case "$target" in
    jit) build_dir=Build/Jit; out=jit ;;
    multiThreadedJit) build_dir=Build/MultiThreadedJit; out=mtjit ;;
    release) build_dir=Build/Release; out=st ;;
    multiThreaded) build_dir=Build/MultiThreaded; out=mt ;;
    *) echo "unknown target $target"; exit 1 ;;
  esac
  echo "::group::make $target"
  make -C "$WORK/boxedwine/project/emscripten" "$target"
  echo "::endgroup::"
  src="$WORK/boxedwine/project/emscripten/$build_dir"
  mkdir -p "$SITE/engine/$out"
  for f in boxedwine.html boxedwine.js boxedwine.wasm boxedwine-shell.js boxedwine.css fsfs.js; do
    cp "$src/$f" "$SITE/engine/$out/"
  done
  # Back-to-loader link on the emulator page.
  python3 - "$SITE/engine/$out/boxedwine.html" <<'EOF'
import sys
p = sys.argv[1]
html = open(p, encoding="utf-8").read()
link = '<a href="../../" style="margin-right:12px">&larr; Loader</a>'
import re
html, n = re.subn(r'(<div id="?controls"? class="?emscripten"?>)', lambda m: m.group(1) + link, html, count=1)
if n != 1:
    print("warning: could not add the loader link to", p)
open(p, "w", encoding="utf-8").write(html)
EOF
done

# 3. Wine filesystem
if [ ! -f "$WORK/$ROOTFS_NAME" ] || ! echo "$ROOTFS_SHA256  $WORK/$ROOTFS_NAME" | sha256sum -c --status; then
  curl -fL --retry 4 -o "$WORK/$ROOTFS_NAME.part" "$ROOTFS_URL"
  mv "$WORK/$ROOTFS_NAME.part" "$WORK/$ROOTFS_NAME"
fi
echo "$ROOTFS_SHA256  $WORK/$ROOTFS_NAME" | sha256sum -c
cp "$WORK/$ROOTFS_NAME" "$SITE/engine/rootfs/"

# 4. Loader
cp "$ROOT/index.html" "$ROOT/sw.js" "$SITE/"
cp -r "$ROOT/js" "$ROOT/css" "$SITE/"
touch "$SITE/.nojekyll"

# GitHub Pages rejects files over 100 MB.
big="$(find "$SITE" -type f -size +100M)"
if [ -n "$big" ]; then
  echo "Files over GitHub Pages' 100 MB limit:"; echo "$big"; exit 1
fi
du -sh "$SITE"
find "$SITE" -type f -printf '%10s %p\n' | sort -n | tail -20
