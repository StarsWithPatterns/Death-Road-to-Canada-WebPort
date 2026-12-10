// Linked into the Boxedwine engine with --pre-js (see tools/build-site.sh).
//
// Fixes flicker. The single-threaded engine runs the game in time slices and
// gives the browser control between them. WebGL shows whatever is in the
// canvas whenever control returns to the browser, so a frame the game had only
// half drawn (just cleared, or only the background) was sometimes shown.
//
// This gives the game's WebGL context a hidden back buffer: everything meant
// for the canvas is drawn into an offscreen framebuffer, and only when the game
// swaps buffers (eglSwapBuffers, see webgl-backbuffer-lib.js) is the finished
// frame copied to the canvas in one go.
(function () {
  if (typeof HTMLCanvasElement === "undefined" || typeof WebGL2RenderingContext === "undefined") return;
  const GL_FRAMEBUFFER = 0x8D40, GL_READ_FRAMEBUFFER = 0x8CA8, GL_DRAW_FRAMEBUFFER = 0x8CA9;
  const GL_FRAMEBUFFER_BINDING = 0x8CA6, GL_READ_FRAMEBUFFER_BINDING = 0x8CAA;
  const GL_RENDERBUFFER = 0x8D41, GL_RENDERBUFFER_BINDING = 0x8CA7;
  const GL_COLOR_ATTACHMENT0 = 0x8CE0, GL_DEPTH_STENCIL_ATTACHMENT = 0x821A;
  const GL_RGBA8 = 0x8058, GL_DEPTH24_STENCIL8 = 0x88F0;
  const GL_BACK = 0x0405, GL_SCISSOR_TEST = 0x0C11, GL_COLOR_BUFFER_BIT = 0x4000, GL_NEAREST = 0x2600;

  function install(gl) {
    const P = WebGL2RenderingContext.prototype;
    const bind = P.bindFramebuffer.bind(gl);
    const getParameter = P.getParameter.bind(gl);
    const fbo = gl.createFramebuffer();
    const color = gl.createRenderbuffer();
    const depth = gl.createRenderbuffer();
    let w = 0, h = 0;
    let drawBound = false, readBound = false;

    function resize() {
      const nw = gl.drawingBufferWidth, nh = gl.drawingBufferHeight;
      if (nw === w && nh === h) return;
      w = nw; h = nh;
      const prev = getParameter(GL_RENDERBUFFER_BINDING);
      gl.bindRenderbuffer(GL_RENDERBUFFER, color);
      gl.renderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, w, h);
      gl.bindRenderbuffer(GL_RENDERBUFFER, depth);
      gl.renderbufferStorage(GL_RENDERBUFFER, GL_DEPTH24_STENCIL8, w, h);
      gl.bindRenderbuffer(GL_RENDERBUFFER, prev);
    }

    resize();
    const prevDraw = getParameter(GL_FRAMEBUFFER_BINDING);
    bind(GL_FRAMEBUFFER, fbo);
    gl.framebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, color);
    gl.framebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, depth);
    bind(GL_FRAMEBUFFER, prevDraw);
    bind(GL_FRAMEBUFFER, fbo); // the canvas's framebuffer is now ours
    drawBound = readBound = true;

    gl.bindFramebuffer = function (target, fb) {
      const ours = !fb;
      if (ours) resize();
      if (target === GL_FRAMEBUFFER) { drawBound = readBound = ours; }
      else if (target === GL_DRAW_FRAMEBUFFER) drawBound = ours;
      else if (target === GL_READ_FRAMEBUFFER) readBound = ours;
      return bind(target, fb || fbo);
    };
    gl.getParameter = function (pname) {
      const v = getParameter(pname);
      if ((pname === GL_FRAMEBUFFER_BINDING || pname === GL_READ_FRAMEBUFFER_BINDING) && v === fbo) return null;
      return v;
    };
    // GL_BACK names the canvas's buffer; on our framebuffer it's attachment 0.
    const drawBuffers = P.drawBuffers.bind(gl);
    gl.drawBuffers = function (bufs) {
      if (drawBound) bufs = Array.from(bufs, (b) => (b === GL_BACK ? GL_COLOR_ATTACHMENT0 : b));
      return drawBuffers(bufs);
    };
    const readBuffer = P.readBuffer.bind(gl);
    gl.readBuffer = function (src) {
      return readBuffer(readBound && src === GL_BACK ? GL_COLOR_ATTACHMENT0 : src);
    };

    gl.drtcPresent = function () {
      if (gl.isContextLost()) return;
      self.drtcFrames = (self.drtcFrames || 0) + 1; // read by the page's FPS counter
      resize();
      const draw = getParameter(GL_FRAMEBUFFER_BINDING);
      const read = getParameter(GL_READ_FRAMEBUFFER_BINDING);
      const scissor = gl.isEnabled(GL_SCISSOR_TEST);
      if (scissor) gl.disable(GL_SCISSOR_TEST);
      bind(GL_READ_FRAMEBUFFER, fbo);
      bind(GL_DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
      bind(GL_READ_FRAMEBUFFER, read);
      bind(GL_DRAW_FRAMEBUFFER, draw);
      if (scissor) gl.enable(GL_SCISSOR_TEST);
    };
  }

  function wrap(getContext) {
    return function (type, attrs) {
      const wanted = this.id === "canvas" && (type === "webgl2" || type === "webgl" || type === "experimental-webgl");
      if (!wanted) return getContext.apply(this, arguments);
      // A multisampled canvas can't be the target of a blit.
      const ctx = getContext.call(this, type, Object.assign({}, attrs, { antialias: false }));
      if (ctx && ctx instanceof WebGL2RenderingContext && !ctx.drtcPresent) {
        try { install(ctx); } catch (e) { console.warn("Back buffer setup failed, frames may flicker:", e); }
      }
      return ctx;
    };
  }
  HTMLCanvasElement.prototype.getContext = wrap(HTMLCanvasElement.prototype.getContext);
  // Boxedwine's page script may already have put its own getContext on the
  // canvas (bound to the original), which would bypass the prototype.
  const canvas = typeof document !== "undefined" && document.getElementById("canvas");
  if (canvas && Object.prototype.hasOwnProperty.call(canvas, "getContext")) {
    canvas.getContext = wrap(canvas.getContext);
  }
})();
