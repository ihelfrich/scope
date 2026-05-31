/* Beam UI — wires the page to BeamPeer (transport lives in beam.js).
 * Everything here is presentation: screens, codes, progress bars, chat.
 * The transport was tested on its own (see selftest.html) before this existed. */

const $ = (s) => document.querySelector(s);
const show = (el) => el.classList.remove("hidden");
const hide = (el) => el.classList.add("hidden");

const screens = {
  role: $("#roleScreen"),
  send: $("#sendFlow"),
  recv: $("#recvFlow"),
};
function goto(name) {
  Object.values(screens).forEach(hide);
  if (screens[name]) show(screens[name]);
}

let peer = null;
const xferRows = new Map(); // id -> { el, fill, label }
const xferMeta = new Map(); // id -> { size, startT, name }
const activeXfers = new Set(); // ids still moving — drives wake lock + unload guard
let wakeLock = null;

function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(0) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
}
function fmtRate(bps) {
  if (!isFinite(bps) || bps <= 0) return "—";
  return fmtBytes(bps) + "/s";
}
function fmtEta(sec) {
  if (!isFinite(sec) || sec < 0) return "";
  if (sec < 1) return "almost done";
  if (sec < 60) return Math.ceil(sec) + "s left";
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return m + "m " + (s < 10 ? "0" : "") + s + "s left";
}

/* ---- speed meter (with overall-average fallback) ----
 * Fast transfers can finish inside one rate-sampling window and emit no "rate"
 * event at all. So we also keep each transfer's start time and, on completion,
 * flash the honest average (bytes / elapsed) before the meter fades. */
const meter = () => $("#meter");
function showMeter(rateText, etaText) {
  const m = meter();
  $("#meterRate").textContent = rateText;
  $("#meterEta").textContent = etaText ? " · " + etaText : "";
  m.classList.remove("hidden");
}
function hideMeterSoon() {
  setTimeout(() => { if (activeXfers.size === 0) meter().classList.add("hidden"); }, 2500);
}

/* ---- keep the screen + connection awake while bytes are moving ---- */
async function acquireWake() {
  if (wakeLock || !("wakeLock" in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request("screen"); }
  catch (_) { wakeLock = null; }
}
function releaseWake() {
  if (wakeLock) { try { wakeLock.release(); } catch (_) {} wakeLock = null; }
}
function xferStarted(id, size, name) {
  xferMeta.set(id, { size, startT: performance.now(), name });
  activeXfers.add(id);
  acquireWake();
}
function xferEnded(id) {
  const meta = xferMeta.get(id);
  if (meta) {
    const elapsed = (performance.now() - meta.startT) / 1000;
    if (elapsed > 0 && meta.size) showMeter("avg " + fmtRate(meta.size / elapsed), "");
  }
  activeXfers.delete(id);
  if (window.BeamBG) BeamBG.pulse(); // a flash as the file lands
  if (activeXfers.size === 0) {
    releaseWake(); hideMeterSoon();
    // settle the beam back to the connected idle glow
    if (window.BeamBG) BeamBG.setIntensity(peer && peer.dc && peer.dc.readyState === "open" ? 0.12 : 0);
    if (window.BeamMap) BeamMap.setFlow(null, 0); // back to the idle keep-alive pulse
  }
}

window.addEventListener("beforeunload", (e) => {
  if (activeXfers.size > 0) { e.preventDefault(); e.returnValue = ""; return ""; }
});
// re-grab the wake lock if the tab was hidden and comes back mid-transfer
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && activeXfers.size > 0) acquireWake();
});

/* ---- a soft, short completion chime (no asset, pure WebAudio) ---- */
let audioCtx = null;
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.08);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.08 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.08 + 0.22);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t + i * 0.08); o.stop(t + i * 0.08 + 0.24);
    });
  } catch (_) {}
}

function setStatus(text, cls) {
  $("#statusText").textContent = text;
  const dot = $("#dot");
  dot.className = "dot" + (cls ? " " + cls : "");
}

/* ---- a fresh peer, with all UI event handlers attached ---- */
function newPeer() {
  if (peer) peer.close();
  peer = new BeamPeer();

  peer.addEventListener("open", () => {
    show($("#live"));
    setStatus("Connected — direct line open", "on");
    applyPassphrase();
    if (window.BeamBG) BeamBG.setIntensity(0.12); // a calm idle glow while connected
    if (window.BeamMap) BeamMap.setConnected(true);
  });
  peer.addEventListener("state", (e) => {
    const s = e.detail;
    if (s === "connecting") setStatus("Connecting…", "connecting");
    else if (s === "failed") setStatus("Connection failed — try a different network", "off");
    else if (s === "disconnected") setStatus("Disconnected", "off");
    else if (s === "closed") setStatus("Beam ended", "off");
  });
  peer.addEventListener("close", () => { setStatus("Beam ended", "off"); releaseWake(); if (window.BeamBG) BeamBG.setIntensity(0); if (window.BeamMap) BeamMap.setConnected(false); });
  peer.addEventListener("error", (e) => addChat("⚠ " + e.detail, "sys"));

  // two real endpoints (no fabricated hops) — label the link diagram
  peer.addEventListener("endpoints", (e) => {
    peer._endpoints = e.detail;
    if (window.BeamMap) BeamMap.setEndpoints(e.detail);
  });

  // safety number — shown the instant the line opens, for an out-of-band check
  peer.addEventListener("safety", (e) => {
    $("#safetyCode").textContent = e.detail.code;
    show($("#safetyRow"));
  });

  // outgoing: create the row the instant a file is queued, so the user sees it
  // before the first byte (large files spend a beat hashing/opening on disk)
  peer.addEventListener("send-queued", (e) => {
    updateRow(e.detail.id, e.detail.name, 0, e.detail.size, "Queued");
    xferStarted(e.detail.id, e.detail.size, e.detail.name);
  });
  peer.addEventListener("send-progress", (e) => updateRow(e.detail.id, e.detail.name, e.detail.sent, e.detail.size, "Sending"));
  peer.addEventListener("send-done", (e) => { completeRow(e.detail.id, "Sent"); xferEnded(e.detail.id); chime(); });

  // incoming progress
  peer.addEventListener("recv-start", (e) => {
    updateRow(e.detail.id, e.detail.name, 0, e.detail.size, e.detail.toDisk ? "Receiving → folder" : "Receiving");
    xferStarted(e.detail.id, e.detail.size, e.detail.name);
  });
  peer.addEventListener("recv-progress", (e) => updateRow(e.detail.id, e.detail.name, e.detail.received, e.detail.size, "Receiving"));
  peer.addEventListener("recv-done", (e) => {
    completeRow(e.detail.id, "Received");
    if (e.detail.saved) markSaved(e.detail.id, e.detail.name);
    else offerDownload(e.detail);
    xferEnded(e.detail.id);
    chime();
  });

  // live throughput + ETA for whichever transfer is moving
  peer.addEventListener("rate", (e) => {
    const d = e.detail;
    const done = d.dir === "send" ? d.sent : d.received;
    const remain = (d.size && done < d.size) ? (d.size - done) / d.bytesPerSec : 0;
    showMeter(fmtRate(d.bytesPerSec), fmtEta(remain));
    // feed the background: 20 MB/s reads as a full beam, with a connected floor
    if (window.BeamBG) BeamBG.setIntensity(Math.max(0.18, Math.min(1, d.bytesPerSec / (20 * 1048576))));
    // feed the link diagram: packets flow in the real direction at real speed
    if (window.BeamMap) BeamMap.setFlow(d.dir, d.bytesPerSec);
  });

  peer.addEventListener("chat", (e) => addChat(e.detail.text, "them"));
  return peer;
}

/* ---- transfer rows ---- */
function updateRow(id, name, done, total, verb) {
  let row = xferRows.get(id);
  if (!row) {
    const li = document.createElement("li");
    li.className = "xfer";
    li.innerHTML = `<div class="top"><span class="nm"></span><span class="dir"></span></div><div class="bar"><i></i></div>`;
    $("#xfers").prepend(li);
    row = { el: li, fill: li.querySelector("i"), nm: li.querySelector(".nm"), dir: li.querySelector(".dir") };
    row.nm.textContent = name;
    xferRows.set(id, row);
  }
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  row.fill.style.width = pct + "%";
  row.dir.textContent = `${verb} · ${fmtBytes(done)} / ${fmtBytes(total)}`;
}
function completeRow(id, verb) {
  const row = xferRows.get(id);
  if (!row) return;
  row.fill.style.width = "100%";
  row.dir.textContent = verb;
}
function offerDownload(d) {
  const row = xferRows.get(d.id);
  const url = URL.createObjectURL(d.blob);
  // if it's an image, show a thumbnail on the row
  if (row && d.blob.type.startsWith("image/")) addThumb(row, url);
  const a = document.createElement("a");
  a.href = url; a.download = d.name; a.textContent = "Save " + d.name;
  a.className = "savelink";
  a.style.cssText = "display:inline-block;margin-top:.3rem;font-size:.82rem";
  if (row) row.el.appendChild(a);
  // auto-trigger; browsers may prompt
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function markSaved(id, name) {
  const row = xferRows.get(id);
  if (!row) return;
  const span = document.createElement("span");
  span.className = "saved";
  span.textContent = "✓ Saved to your folder";
  row.el.appendChild(span);
}
function addThumb(row, url) {
  if (row.el.querySelector(".thumb")) return;
  const img = document.createElement("img");
  img.className = "thumb"; img.src = url;
  row.el.querySelector(".top").prepend(img);
}

/* ---- chat ---- */
function addChat(text, who) {
  const log = $("#chatLog");
  const div = document.createElement("div");
  div.className = "msg" + (who === "me" ? " me" : "");
  if (who === "sys") { div.className = "msg"; div.style.opacity = ".7"; div.style.fontStyle = "italic"; }
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

/* ---- passphrase ---- */
function applyPassphrase() {
  if (peer) peer.setPassphrase($("#pass").value.trim());
}

/* ---------- role buttons ---------- */
$("#pickSend").addEventListener("click", async () => {
  goto("send");
  $("#offerOut").value = "";
  $("#offerOut").placeholder = "Generating…";
  newPeer();
  try {
    const code = await peer.createOffer();
    $("#offerOut").value = code;
    if (window.BeamQR) BeamQR.showInvite(code);     // a QR a phone can scan
    maybeShowScanReply();                            // offer camera-scan for the reply
    // copy it straight to the clipboard so the user can just paste and send
    try {
      await navigator.clipboard.writeText(code);
      flashCopied("#copyOffer");
    } catch (_) { /* clipboard needs a gesture on some browsers; the Copy button still works */ }
  } catch (e) {
    $("#offerOut").placeholder = "Could not start: " + e.message;
  }
});

$("#pickRecv").addEventListener("click", () => {
  goto("recv");
  $("#offerIn").value = "";
  $("#answerOut").value = "";
  newPeer();
});

$("#cancelSend").addEventListener("click", () => { if (peer) peer.close(); goto("role"); hide($("#live")); });
$("#cancelRecv").addEventListener("click", () => { if (peer) peer.close(); goto("role"); hide($("#live")); });

/* ---------- sender: paste answer ---------- */
$("#connectAnswer").addEventListener("click", async () => {
  const code = $("#answerIn").value.trim();
  if (!code) return;
  setStatus("Connecting…", "connecting");
  try { await peer.acceptAnswer(code); }
  catch (e) { setStatus("That reply code didn't work: " + e.message, "off"); }
});

/* ---------- receiver: paste offer, make answer ---------- */
$("#makeAnswer").addEventListener("click", async () => {
  const code = $("#offerIn").value.trim();
  if (!code) return;
  $("#answerOut").placeholder = "Generating…";
  try {
    const answer = await peer.acceptOffer(code);
    $("#answerOut").value = answer;
    if (window.BeamQR) BeamQR.showReply(answer);    // a QR the other device can scan back
    setStatus("Reply ready — send it back, then wait", "connecting");
  } catch (e) {
    $("#answerOut").placeholder = "That invite code didn't work: " + e.message;
  }
});

/* ---------- copy buttons ---------- */
function flashCopied(btnSel) {
  const b = $(btnSel);
  b.textContent = "Copied";
  setTimeout(() => (b.textContent = "Copy"), 1500);
}
function wireCopy(btnSel, taSel) {
  $(btnSel).addEventListener("click", async () => {
    const ta = $(taSel);
    if (!ta.value) return;
    try { await navigator.clipboard.writeText(ta.value); }
    catch (_) { ta.select(); document.execCommand("copy"); }
    flashCopied(btnSel);
  });
}
wireCopy("#copyOffer", "#offerOut");
wireCopy("#copyAnswer", "#answerOut");

/* ---------- passphrase live ---------- */
$("#pass").addEventListener("input", applyPassphrase);

/* ---------- file send (dropzone) ---------- */
const drop = $("#drop");
["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("drag"); }));
["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("drag"); }));
drop.addEventListener("drop", (ev) => {
  const files = ev.dataTransfer.files;
  if (files) for (const f of files) sendOne(f);
});
$("#file").addEventListener("change", (ev) => {
  for (const f of ev.target.files) sendOne(f);
  ev.target.value = "";
});
function sendOne(file) {
  if (!peer || !peer.dc || peer.dc.readyState !== "open") { addChat("⚠ Not connected yet.", "sys"); return; }
  const id = peer.sendFile(file);
  // outgoing image preview — attach once the queued row exists (next tick)
  if (file.type.startsWith("image/")) {
    const url = URL.createObjectURL(file);
    setTimeout(() => {
      const row = xferRows.get(id);
      if (row) addThumb(row, url);
    }, 0);
  }
}

/* ---------- chat send ---------- */
function sendChat() {
  const t = $("#chatInput").value.trim();
  if (!t || !peer) return;
  peer.sendChat(t);
  addChat(t, "me");
  $("#chatInput").value = "";
}
$("#chatSend").addEventListener("click", sendChat);
$("#chatInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendChat(); });

/* ---------- save incoming files straight to a folder ---------- */
const canDisk = "showDirectoryPicker" in window;
if (!canDisk) {
  // Safari / Firefox: no File System Access API. Hide the option, keep the RAM note.
  const btn = $("#toDisk");
  if (btn) btn.classList.add("hidden");
} else {
  $("#toDisk").addEventListener("click", async () => {
    try {
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      if (peer) peer.setReceiveDirectory(handle);
      $("#diskRow").classList.add("armed");
      $("#toDisk").textContent = "Saving to “" + handle.name + "”";
      $("#diskState").textContent = "Incoming files stream straight to that folder — no size ceiling.";
    } catch (_) { /* user dismissed the picker */ }
  });
}

/* ---------- paste a file or screenshot anywhere to send it ---------- */
document.addEventListener("paste", (ev) => {
  if (!peer || !peer.dc || peer.dc.readyState !== "open") return;
  const items = ev.clipboardData && ev.clipboardData.items;
  if (!items) return;
  let sent = false;
  for (const it of items) {
    if (it.kind === "file") {
      const f = it.getAsFile();
      if (f) { sendOne(f); sent = true; }
    }
  }
  if (sent) ev.preventDefault();
});

/* ---------- drag a file onto anywhere on the page ---------- */
let dragDepth = 0;
window.addEventListener("dragenter", (ev) => {
  if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes("Files")) {
    ev.preventDefault(); dragDepth++; document.body.classList.add("dragging");
  }
});
window.addEventListener("dragover", (ev) => {
  if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes("Files")) ev.preventDefault();
});
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
window.addEventListener("drop", (ev) => {
  dragDepth = 0; document.body.classList.remove("dragging");
  if (!ev.dataTransfer || !ev.dataTransfer.files || !ev.dataTransfer.files.length) return;
  // the dropzone has its own handler; only act when the drop landed elsewhere
  if (ev.target.closest && ev.target.closest("#drop")) return;
  ev.preventDefault();
  for (const f of ev.dataTransfer.files) sendOne(f);
});

/* ---------- QR: camera-scan the reply (sender side) ---------- */
function maybeShowScanReply() {
  const btn = $("#scanReply");
  if (btn && window.BeamQR && BeamQR.canScan()) btn.classList.remove("hidden");
}
if ($("#scanReply")) {
  $("#scanReply").addEventListener("click", async () => {
    show($("#scanWrap"));
    const ok = await BeamQR.scan($("#scanVideo"), async (code) => {
      hide($("#scanWrap"));
      $("#answerIn").value = code;
      setStatus("Connecting…", "connecting");
      try { await peer.acceptAnswer(code); }
      catch (e) { setStatus("That reply didn't work: " + e.message, "off"); }
    });
    if (!ok) { hide($("#scanWrap")); addChat("⚠ Couldn't open the camera. Paste the reply instead.", "sys"); }
  });
}
if ($("#scanCancel")) {
  $("#scanCancel").addEventListener("click", () => { if (window.BeamQR) BeamQR.stopScan(); hide($("#scanWrap")); });
}

/* ---------- QR: arrived by scanning an invite? auto-join ---------- */
(function handleDeepLink() {
  if (!window.BeamQR) return;
  const dl = BeamQR.deepLink();
  if (!dl || dl.role !== "recv") return;
  BeamQR.clearHash(); // don't leave the code sitting in the address bar
  // jump straight into the receiver flow with the invite prefilled, then
  // generate the reply so the user only has to show its QR back
  $("#pickRecv").click();
  $("#offerIn").value = dl.code;
  setTimeout(() => $("#makeAnswer").click(), 50);
})();

/* ---------- mount the link diagram once ---------- */
if (window.BeamMap && $("#beamMap")) BeamMap.mount($("#beamMap"));

/* ---------- hangup ---------- */
$("#hangup").addEventListener("click", () => {
  if (peer) peer.close();
  releaseWake();
  if (window.BeamMap) BeamMap.setConnected(false);
  hide($("#live"));
  goto("role");
});
