/* Beam background — a GPU signal field that lives behind the page and reacts
 * to how much data is actually moving. Idle, it drifts slowly. Mid-transfer,
 * the streams brighten and accelerate. Pure WebGL fragment shader on a single
 * fullscreen quad, so it costs almost nothing and scales to any resolution.
 *
 * Exposes window.BeamBG with:
 *   .setIntensity(0..1)  — drive it from real throughput
 *   .pulse()             — a brief flash (e.g. a transfer finished)
 *   .stop() / .start()   — pause when no one's looking
 *
 * Honest about its own limits: if WebGL is missing or the user asked for
 * reduced motion, it does nothing and leaves the plain CSS background in place. */
(function () {
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const VERT = `
    attribute vec2 p;
    void main() { gl_Position = vec4(p, 0.0, 1.0); }
  `;

  // Domain-warped flow field, tinted toward the suite's blue/violet, with a
  // central "beam" axis that carries brighter signal as intensity rises.
  const FRAG = `
    precision highp float;
    uniform vec2  u_res;
    uniform float u_time;
    uniform float u_intl;   // smoothed intensity 0..1
    uniform float u_pulse;  // decaying flash 0..1

    // cheap hash + value noise
    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p){
      vec2 i = floor(p), f = fract(p);
      vec2 u = f*f*(3.0-2.0*f);
      return mix(mix(hash(i+vec2(0,0)), hash(i+vec2(1,0)), u.x),
                 mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), u.x), u.y);
    }
    float fbm(vec2 p){
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 5; i++){ v += a*noise(p); p *= 2.02; a *= 0.5; }
      return v;
    }

    void main(){
      vec2 uv = gl_FragCoord.xy / u_res;
      vec2 q = uv;
      q.x *= u_res.x / u_res.y;          // aspect-correct so streams aren't squashed

      float t = u_time * (0.06 + 0.16 * u_intl);

      // domain warp: flow generally left-to-right, like signal travelling
      vec2 warp = vec2(fbm(q*2.5 + vec2(t, 0.0)), fbm(q*2.5 + vec2(0.0, t*0.7)));
      float field = fbm(q*3.0 + warp*1.4 + vec2(t*1.6, 0.0));

      // streaks aligned with the flow
      float streak = sin((q.x*8.0 - t*5.0) + field*6.2831) * 0.5 + 0.5;
      streak = pow(streak, 3.0);

      // central horizontal beam axis (strong when intensity is high)
      float axis = smoothstep(0.5, 0.0, abs(uv.y - 0.5));
      float beam = axis * (0.25 + 0.75*u_intl) * (0.5 + 0.5*streak);

      float glow = field*0.5 + streak*(0.18 + 0.5*u_intl) + beam*0.7;
      glow += u_pulse * axis * 0.8;

      // palette: deep base -> blue -> violet highlights
      vec3 base   = vec3(0.055, 0.067, 0.086);   // ~ --bg
      vec3 blue   = vec3(0.357, 0.616, 1.0);      // ~ --accent
      vec3 violet = vec3(0.545, 0.424, 1.0);      // ~ --accent2
      vec3 col = base;
      col = mix(col, blue,   clamp(glow*0.9, 0.0, 1.0));
      col = mix(col, violet, clamp(glow*glow*0.6, 0.0, 1.0));

      // gentle vignette so edges stay calm and text stays readable
      float vig = smoothstep(1.15, 0.35, length(uv - 0.5));
      col *= 0.6 + 0.4*vig;

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn("BeamBG shader:", gl.getShaderInfoLog(s)); return null;
    }
    return s;
  }

  function init() {
    const canvas = document.createElement("canvas");
    canvas.id = "beamBg";
    canvas.setAttribute("aria-hidden", "true");
    document.body.prepend(canvas);

    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) return null;

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn("BeamBG link failed"); return null; }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const U = {
      res:   gl.getUniformLocation(prog, "u_res"),
      time:  gl.getUniformLocation(prog, "u_time"),
      intl:  gl.getUniformLocation(prog, "u_intl"),
      pulse: gl.getUniformLocation(prog, "u_pulse"),
    };

    // cap device-pixel-ratio at 2 so a 5K display doesn't melt; still crisp
    const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
    function resize() {
      const w = Math.floor(window.innerWidth * DPR());
      const h = Math.floor(window.innerHeight * DPR());
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w; canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    }
    window.addEventListener("resize", resize);
    resize();

    let target = 0.0, smooth = 0.0, pulse = 0.0, running = true, raf = 0;
    const t0 = performance.now();

    function frame(now) {
      if (!running) return;
      const t = (now - t0) / 1000;
      // ease the intensity so changes feel fluid, never steppy
      smooth += (target - smooth) * 0.05;
      pulse *= 0.92;
      gl.uniform2f(U.res, canvas.width, canvas.height);
      gl.uniform1f(U.time, t);
      gl.uniform1f(U.intl, smooth);
      gl.uniform1f(U.pulse, pulse);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    // stop drawing when the tab is hidden (saves battery; nothing to see)
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { running = false; cancelAnimationFrame(raf); }
      else if (!running) { running = true; raf = requestAnimationFrame(frame); }
    });

    return {
      setIntensity(v) { target = Math.max(0, Math.min(1, v)); },
      pulse() { pulse = 1.0; },
      stop() { running = false; cancelAnimationFrame(raf); },
      start() { if (!running) { running = true; raf = requestAnimationFrame(frame); } },
    };
  }

  // no-op stub so callers never have to null-check
  const stub = { setIntensity() {}, pulse() {}, stop() {}, start() {} };

  function boot() {
    if (reduce) { window.BeamBG = stub; return; }
    const api = init();
    window.BeamBG = api || stub;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
