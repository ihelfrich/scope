/* Beam QR handshake — skip the copy-paste between a laptop and a phone.
 *
 * The invite/reply codes are gzipped SDP: long, but they fit in a QR most of
 * the time. We render each as a deep link (code lives in the URL *fragment*,
 * which never leaves the device — same data the paste code already carried, no
 * new exposure). The phone's built-in camera scans it and opens Beam already
 * filled in. For the reply hop back to the laptop, we use the BarcodeDetector
 * API where the browser has it, and fall back to plain paste everywhere else.
 *
 * window.BeamQR:
 *   .showInvite(code)         — draw the invite QR on the sender's screen
 *   .showReply(code)          — draw the reply QR on the receiver's screen
 *   .deepLink()               — read ?i= / ?a= from the URL on load; returns
 *                               { role:"recv", code } or null
 *   .canScan()                — is in-page camera scanning available?
 *   .scan(onCode)             — open the camera, call onCode(code) on a hit
 *   .stopScan()
 */
(function () {
  const hasQR = typeof window.qrcode === "function";

  function link(param, code) {
    // fragment, not query string: never sent to any server
    return location.origin + location.pathname + "#" + param + "=" + code;
  }

  function render(el, text) {
    if (!el) return false;
    if (!hasQR) { el.innerHTML = ""; return false; }
    try {
      const qr = window.qrcode(0, "L"); // type 0 = smallest that fits, EC level L = max capacity
      qr.addData(text);
      qr.make();
      el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      el.classList.remove("hidden");
      return true;
    } catch (_) {
      // code too long even for the largest QR — paste stays the path
      el.innerHTML = "";
      el.classList.add("hidden");
      return false;
    }
  }

  function showInto(containerId, captionId, param, code, caption) {
    const box = document.getElementById(containerId);
    const cap = captionId ? document.getElementById(captionId) : null;
    const ok = render(box, link(param, code));
    if (cap) {
      if (ok) { cap.textContent = caption; cap.classList.remove("hidden"); }
      else cap.classList.add("hidden");
    }
    return ok;
  }

  // ---- camera scanning (progressive enhancement) ----
  let stream = null, scanning = false, rafId = 0;
  const canScan = ("BarcodeDetector" in window) &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  function codeFromText(t) {
    if (!t) return null;
    // accept a raw code, or a deep link carrying #i= / #a=
    const m = t.match(/[#?&](?:i|a)=([^&\s]+)/);
    if (m) return decodeURIComponent(m[1]);
    if (/^beam-(offer|answer):/.test(t)) return t.trim();
    return null;
  }

  async function scan(videoEl, onCode) {
    if (!canScan) return false;
    try {
      const det = new window.BarcodeDetector({ formats: ["qr_code"] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      videoEl.srcObject = stream;
      videoEl.setAttribute("playsinline", "");
      await videoEl.play();
      scanning = true;
      const tick = async () => {
        if (!scanning) return;
        try {
          const found = await det.detect(videoEl);
          for (const b of found) {
            const code = codeFromText(b.rawValue);
            if (code) { stopScan(); onCode(code); return; }
          }
        } catch (_) { /* transient detect errors are fine */ }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return true;
    } catch (e) {
      stopScan();
      return false;
    }
  }

  function stopScan() {
    scanning = false;
    cancelAnimationFrame(rafId);
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  }

  function deepLink() {
    const h = location.hash || "";
    const mi = h.match(/[#&]i=([^&]+)/);
    if (mi) return { role: "recv", code: decodeURIComponent(mi[1]) };
    const ma = h.match(/[#&]a=([^&]+)/);
    if (ma) return { role: "answer", code: decodeURIComponent(ma[1]) };
    return null;
  }

  window.BeamQR = {
    available: hasQR,
    showInvite(code) {
      return showInto("offerQR", "offerQRCap", "i", code,
        "Scan with a phone camera to open Beam there, already loaded with this invite.");
    },
    showReply(code) {
      return showInto("answerQR", "answerQRCap", "a", code,
        "Show this to the other device's camera, or send the reply code back.");
    },
    deepLink,
    canScan() { return canScan; },
    scan,
    stopScan,
    clearHash() { try { history.replaceState(null, "", location.pathname + location.search); } catch (_) {} },
  };
})();
