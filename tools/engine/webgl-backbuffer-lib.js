// Linked into the Boxedwine engine with --js-library (see tools/build-site.sh).
// Replaces Emscripten's eglSwapBuffers (which SDL calls when the game swaps
// buffers) so the finished frame is copied from the hidden back buffer to the
// canvas. See webgl-backbuffer-pre.js.
addToLibrary({
  eglSwapBuffers__deps: ['$GLctx', '$EGL'],
  eglSwapBuffers__proxy: 'sync',
  eglSwapBuffers: (dpy, surface) => {
    if (!EGL.defaultDisplayInitialized) {
      EGL.setErrorCode(0x3001 /* EGL_NOT_INITIALIZED */);
    } else if (!GLctx) {
      EGL.setErrorCode(0x3002 /* EGL_BAD_ACCESS */);
    } else if (GLctx.isContextLost()) {
      EGL.setErrorCode(0x300E /* EGL_CONTEXT_LOST */);
    } else {
      if (GLctx.drtcPresent) GLctx.drtcPresent();
      EGL.setErrorCode(0x3000 /* EGL_SUCCESS */);
      return 1 /* EGL_TRUE */;
    }
    return 0 /* EGL_FALSE */;
  },
});
