/* Beam link diagram — the honest "network map".
 *
 * A browser cannot run traceroute and cannot see intermediate hops, and Beam
 * deliberately has no relay in the middle, so there is no multi-hop path to
 * draw. What there genuinely IS: two endpoints and one direct line. This shows
 * exactly that — your device, the peer, and packets of light travelling the
 * direct arc between them in the real direction of transfer, at a rate tied to
 * real throughput. No geo-IP lookup (that would hand the peer's address to a
 * third party), no invented hops. The picture is the whole truth of the route.
 *
 * window.BeamMap:
 *   .mount(el)                       — attach into a container
 *   .setEndpoints({local, remote})   — label the nodes with real addresses
 *   .setConnected(bool)              — line goes live / dim
 *   .setFlow(dir, bytesPerSec)       — dir "send" | "recv" | null
 */
(function () {
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const state = {
    canvas: null, ctx: null, dpr: 1, w: 0, h: 0,
    connected: false, dir: null, bps: 0,
    local: null, remote: null,
    packets: [], spawnAcc: 0, raf: 0, running: false, last: 0,
  };

  function mount(el) {
    const canvas = document.createElement("canvas");
    canvas.className = "beam-link";
    el.appendChild(canvas);
    state.canvas = canvas;
    state.ctx = canvas.getContext("2d");
    resize();
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
      else if (state.connected) start();
    });
    draw(); // one static frame so it's never blank
  }

  function resize() {
    if (!state.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = state.canvas.getBoundingClientRect();
    const w = rect.width || state.canvas.clientWidth || 600;
    const h = 150;
    state.dpr = dpr; state.w = w; state.h = h;
    state.canvas.width = Math.floor(w * dpr);
    state.canvas.height = Math.floor(h * dpr);
    state.canvas.style.height = h + "px";
    state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!state.running) draw();
  }

  // node positions + the arc they sit on
  function geom() {
    const ax = state.w * 0.16, bx = state.w * 0.84, y = state.h * 0.6;
    const cx = (ax + bx) / 2, cy = y - state.h * 0.42; // control point bows the arc up
    return { ax, bx, y, cx, cy };
  }
  function pointOnArc(t, g) {
    const mt = 1 - t;
    const x = mt * mt * g.ax + 2 * mt * t * g.cx + t * t * g.bx;
    const y = mt * mt * g.y + 2 * mt * t * g.cy + t * t * g.y;
    return { x, y };
  }

  function spawn(g) {
    // send: You(left,0) -> Peer(right,1). recv: Peer(1) -> You(0).
    const fromRight = state.dir === "recv";
    state.packets.push({ t: 0, from: fromRight, life: 0 });
  }

  function step(dt) {
    // packet spawn rate scales with throughput: ~1/s idle pulse, up to ~24/s hot
    let rate = 0;
    if (state.dir && state.bps > 0) rate = Math.min(24, 2 + state.bps / (1.5 * 1048576));
    else if (state.connected) rate = 0.6; // gentle keep-alive pulse
    state.spawnAcc += dt * rate;
    const g = geom();
    while (state.spawnAcc >= 1) { state.spawnAcc -= 1; spawn(g); }
    // advance — faster when hotter
    const speed = 0.35 + Math.min(1.2, state.bps / (8 * 1048576));
    for (const p of state.packets) { p.t += dt * speed; p.life += dt; }
    state.packets = state.packets.filter((p) => p.t < 1);
  }

  function draw() {
    const ctx = state.ctx; if (!ctx) return;
    const g = geom();
    ctx.clearRect(0, 0, state.w, state.h);

    const live = state.connected;
    const lineCol = live ? "rgba(91,157,255,0.55)" : "rgba(139,151,167,0.28)";

    // the arc (the direct line)
    ctx.beginPath();
    ctx.moveTo(g.ax, g.y);
    ctx.quadraticCurveTo(g.cx, g.cy, g.bx, g.y);
    ctx.lineWidth = 2;
    ctx.strokeStyle = lineCol;
    ctx.stroke();

    // travelling packets
    for (const p of state.packets) {
      const tt = p.from ? 1 - p.t : p.t;
      const pos = pointOnArc(tt, g);
      const fade = Math.sin(Math.min(1, p.t) * Math.PI); // bright in the middle
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(139,108,255,${0.85 * fade})`;
      ctx.shadowColor = "rgba(139,108,255,0.9)";
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // nodes
    drawNode(g.ax, g.y, "You", state.local, live);
    drawNode(g.bx, g.y, "Peer", state.remote, live);

    ctx.restore && ctx.restore();
  }

  function drawNode(x, y, label, addr, live) {
    const ctx = state.ctx;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = live ? "#5b9dff" : "#3a4456";
    ctx.shadowColor = live ? "rgba(91,157,255,0.7)" : "transparent";
    ctx.shadowBlur = live ? 14 : 0;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#e6edf3";
    ctx.font = "600 13px -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(label, x, y + 28);
    if (addr) {
      ctx.fillStyle = "#8b97a7";
      ctx.font = "11px ui-monospace,Menlo,Consolas,monospace";
      ctx.fillText(addr, x, y + 44);
    }
  }

  function loop(now) {
    if (!state.running) return;
    const dt = Math.min(0.05, (now - state.last) / 1000 || 0);
    state.last = now;
    step(dt);
    draw();
    state.raf = requestAnimationFrame(loop);
  }
  function start() {
    if (state.running || reduce) { draw(); return; }
    state.running = true; state.last = performance.now();
    state.raf = requestAnimationFrame(loop);
  }
  function stop() {
    state.running = false;
    cancelAnimationFrame(state.raf);
  }

  window.BeamMap = {
    mount,
    setEndpoints(e) { if (e) { state.local = e.local || state.local; state.remote = e.remote || state.remote; } draw(); },
    setConnected(b) { state.connected = b; if (b) start(); else { stop(); draw(); } },
    setFlow(dir, bps) { state.dir = dir; state.bps = bps || 0; if (state.connected && !state.running) start(); },
  };
})();
