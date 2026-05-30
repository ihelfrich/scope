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

function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(0) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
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
  });
  peer.addEventListener("state", (e) => {
    const s = e.detail;
    if (s === "connecting") setStatus("Connecting…", "connecting");
    else if (s === "failed") setStatus("Connection failed — try a different network", "off");
    else if (s === "disconnected") setStatus("Disconnected", "off");
    else if (s === "closed") setStatus("Beam ended", "off");
  });
  peer.addEventListener("close", () => setStatus("Beam ended", "off"));
  peer.addEventListener("error", (e) => addChat("⚠ " + e.detail, "sys"));

  // outgoing progress
  peer.addEventListener("send-progress", (e) => updateRow(e.detail.id, e.detail.name, e.detail.sent, e.detail.size, "Sending"));
  peer.addEventListener("send-done", (e) => completeRow(e.detail.id, "Sent"));

  // incoming progress
  peer.addEventListener("recv-start", (e) => updateRow(e.detail.id, e.detail.name, 0, e.detail.size, "Receiving"));
  peer.addEventListener("recv-progress", (e) => updateRow(e.detail.id, e.detail.name, e.detail.received, e.detail.size, "Receiving"));
  peer.addEventListener("recv-done", (e) => {
    completeRow(e.detail.id, "Received");
    offerDownload(e.detail);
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
  const a = document.createElement("a");
  a.href = url; a.download = d.name; a.textContent = "Save " + d.name;
  a.className = "savelink";
  a.style.cssText = "display:inline-block;margin-top:.3rem;font-size:.82rem";
  if (row) row.el.appendChild(a);
  // auto-trigger; browsers may prompt
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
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
    setStatus("Reply ready — send it back, then wait", "connecting");
  } catch (e) {
    $("#answerOut").placeholder = "That invite code didn't work: " + e.message;
  }
});

/* ---------- copy buttons ---------- */
function wireCopy(btnSel, taSel) {
  $(btnSel).addEventListener("click", async () => {
    const ta = $(taSel);
    if (!ta.value) return;
    try { await navigator.clipboard.writeText(ta.value); $(btnSel).textContent = "Copied"; }
    catch (_) { ta.select(); document.execCommand("copy"); $(btnSel).textContent = "Copied"; }
    setTimeout(() => ($(btnSel).textContent = "Copy"), 1500);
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
  peer.sendFile(file);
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

/* ---------- hangup ---------- */
$("#hangup").addEventListener("click", () => {
  if (peer) peer.close();
  hide($("#live"));
  goto("role");
});
