/* Beam — serverless peer-to-peer transfer.
 *
 * Two browsers connect directly over a WebRTC data channel. There is no
 * server in the middle: the two sides exchange one connection code each, by
 * hand (paste it into a chat, read it over the phone, whatever), and after
 * that the bytes flow straight from one machine to the other, DTLS-encrypted
 * by the browser. A public STUN server is used only to discover each side's
 * address; it never sees the data.
 *
 * The transport lives here, deliberately separate from the UI, so it can be
 * tested on its own. window.beamSelfTest() wires two peers together inside a
 * single page and checks that a transferred buffer comes out byte-identical.
 */

/* ---------- connection-code packing ----------
 * An SDP description is ~2 KB of text. We gzip it (CompressionStream, in every
 * modern browser) and base64url the result so it survives a copy-paste and a
 * double-click selection. A short tag in front says what kind of code it is. */

const STUN = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];

async function gzip(str) {
  const cs = new CompressionStream("gzip");
  const w = cs.writable.getWriter();
  w.write(new TextEncoder().encode(str));
  w.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}
async function gunzip(bytes) {
  const ds = new DecompressionStream("gzip");
  const w = ds.writable.getWriter();
  w.write(bytes);
  w.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new TextDecoder().decode(buf);
}
function b64urlEncode(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  str = str.replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function packCode(tag, sdpObj) {
  const json = JSON.stringify({ t: sdpObj.type, s: sdpObj.sdp });
  return tag + ":" + b64urlEncode(await gzip(json));
}
async function unpackCode(code) {
  const idx = code.indexOf(":");
  if (idx < 0) throw new Error("That code is missing its prefix.");
  const tag = code.slice(0, idx);
  const body = code.slice(idx + 1).trim();
  const json = JSON.parse(await gunzip(b64urlDecode(body)));
  return { tag, desc: { type: json.t, sdp: json.s } };
}

/* ---------- wire framing ----------
 * The data channel carries both control messages (JSON) and raw file chunks
 * (ArrayBuffer). We tell them apart by type: strings are control, binary is a
 * chunk of whatever file the most recent "file-start" named. */

const CHUNK = 16 * 1024;          // 16 KB payloads
const HIGH_WATER = 4 * 1024 * 1024; // pause sending above 4 MB buffered
const LOW_WATER = 1 * 1024 * 1024;  // resume below 1 MB

/* ---------- optional passphrase layer ----------
 * DTLS already encrypts the channel. A passphrase adds a second lock that even
 * the browser's transport can't see through: we derive an AES-GCM key with
 * PBKDF2 and encrypt each chunk under it. Off by default; on, both sides must
 * type the same words or decryption simply fails. */

async function deriveKey(passphrase, saltB64) {
  const salt = saltB64 ? b64urlDecode(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  return { key, salt: b64urlEncode(salt) };
}
async function aesEncrypt(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ct), 12);
  return out;
}
async function aesDecrypt(key, bytes) {
  const iv = bytes.slice(0, 12);
  const ct = bytes.slice(12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return new Uint8Array(pt);
}

/* ---------- the peer ----------
 * One side calls createOffer(), hands the code to the other, who calls
 * acceptOffer() and hands the answer code back, which the first side feeds to
 * acceptAnswer(). After that 'open' fires and either side can send. */

class BeamPeer extends EventTarget {
  constructor() {
    super();
    this.pc = new RTCPeerConnection({ iceServers: STUN });
    this.dc = null;
    this.passphrase = null;
    this.key = null;
    this.saltOut = null;       // our salt, sent with the first encrypted file
    this._incoming = null;     // file being received
    this._sendQueue = Promise.resolve();

    this.pc.onconnectionstatechange = () =>
      this.emit("state", this.pc.connectionState);
    this.pc.oniceconnectionstatechange = () =>
      this.emit("ice", this.pc.iceConnectionState);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  setPassphrase(p) { this.passphrase = p && p.length ? p : null; }

  /* Wait for ICE gathering to finish so the code is self-contained
   * (non-trickle: no further candidates to exchange afterward). */
  _gatherComplete() {
    return new Promise((res) => {
      if (this.pc.iceGatheringState === "complete") return res();
      const check = () => {
        if (this.pc.iceGatheringState === "complete") {
          this.pc.removeEventListener("icegatheringstatechange", check);
          res();
        }
      };
      this.pc.addEventListener("icegatheringstatechange", check);
      // Safari sometimes never flips the state; cap the wait.
      setTimeout(res, 4000);
    });
  }

  _wireChannel(dc) {
    this.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.onopen = () => this.emit("open");
    dc.onclose = () => this.emit("close");
    dc.onmessage = (e) => this._onMessage(e.data);
  }

  async createOffer() {
    this._wireChannel(this.pc.createDataChannel("beam", { ordered: true }));
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this._gatherComplete();
    return packCode("beam-offer", this.pc.localDescription);
  }

  async acceptOffer(code) {
    const { tag, desc } = await unpackCode(code);
    if (tag !== "beam-offer") throw new Error("That is not an invite code.");
    this.pc.ondatachannel = (e) => this._wireChannel(e.channel);
    await this.pc.setRemoteDescription(desc);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await this._gatherComplete();
    return packCode("beam-answer", this.pc.localDescription);
  }

  async acceptAnswer(code) {
    const { tag, desc } = await unpackCode(code);
    if (tag !== "beam-answer") throw new Error("That is not a reply code.");
    await this.pc.setRemoteDescription(desc);
  }

  /* ----- control + chat ----- */
  sendChat(text) {
    this._send(JSON.stringify({ k: "chat", text }));
  }
  _send(obj) {
    if (this.dc && this.dc.readyState === "open") this.dc.send(obj);
  }

  /* ----- file send -----
   * Queued so two quick drops don't interleave on the wire. Backpressure via
   * bufferedAmount keeps us from blowing past the SCTP send buffer. */
  sendFile(file) {
    this._sendQueue = this._sendQueue.then(() => this._sendFileNow(file));
    return this._sendQueue;
  }

  async _sendFileNow(file) {
    const id = crypto.randomUUID();
    let encrypt = null;
    let saltField = null;
    if (this.passphrase) {
      if (!this.key) {
        const d = await deriveKey(this.passphrase);
        this.key = d.key;
        this.saltOut = d.salt;
      }
      encrypt = this.key;
      saltField = this.saltOut;
    }
    this._send(JSON.stringify({
      k: "file-start", id, name: file.name, size: file.size,
      mime: file.type || "application/octet-stream", enc: !!encrypt, salt: saltField,
    }));

    const reader = file.stream().getReader();
    let sent = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // value is a Uint8Array view; slice into wire-sized chunks.
      for (let off = 0; off < value.length; off += CHUNK) {
        let piece = value.subarray(off, off + CHUNK);
        if (encrypt) piece = await aesEncrypt(encrypt, piece);
        await this._waitForDrain();
        this.dc.send(piece);
        sent += value.subarray(off, off + CHUNK).length;
        this.emit("send-progress", { id, name: file.name, sent, size: file.size });
      }
    }
    this._send(JSON.stringify({ k: "file-end", id }));
    this.emit("send-done", { id, name: file.name, size: file.size });
  }

  _waitForDrain() {
    if (!this.dc || this.dc.bufferedAmount < HIGH_WATER) return Promise.resolve();
    return new Promise((res) => {
      this.dc.bufferedAmountLowThreshold = LOW_WATER;
      const cb = () => { this.dc.removeEventListener("bufferedamountlow", cb); res(); };
      this.dc.addEventListener("bufferedamountlow", cb);
    });
  }

  /* ----- receive -----
   * Messages are handled strictly in order through a serial queue. This
   * matters because file-start derives an AES key (slow, async) and each
   * encrypted chunk is decrypted (async): without serialization the binary
   * chunks and the trailing file-end would race past a half-finished
   * file-start and get dropped. The data channel delivers in order; the queue
   * makes us *process* in order too. */
  _onMessage(data) {
    this._recvQueue = (this._recvQueue || Promise.resolve()).then(() => this._handle(data));
  }

  async _handle(data) {
    if (typeof data === "string") {
      const m = JSON.parse(data);
      if (m.k === "chat") { this.emit("chat", { text: m.text }); return; }
      if (m.k === "file-start") {
        let key = null;
        if (m.enc) {
          if (!this.passphrase) { this.emit("error", "Sender used a passphrase; set the same one to receive."); }
          else { key = (await deriveKey(this.passphrase, m.salt)).key; }
        }
        this._incoming = { ...m, key, parts: [], received: 0 };
        this.emit("recv-start", { id: m.id, name: m.name, size: m.size });
        return;
      }
      if (m.k === "file-end") {
        const inc = this._incoming;
        if (!inc) return;
        const blob = new Blob(inc.parts, { type: inc.mime });
        this._incoming = null;
        this.emit("recv-done", { id: inc.id, name: inc.name, size: inc.size, blob });
        return;
      }
      return;
    }
    // binary chunk for the file in progress
    const inc = this._incoming;
    if (!inc) return;
    let bytes = new Uint8Array(data);
    if (inc.key) {
      try { bytes = await aesDecrypt(inc.key, bytes); }
      catch (_) { this.emit("error", "Could not decrypt a chunk — passphrases differ."); return; }
    }
    inc.parts.push(bytes);
    inc.received += bytes.length;
    this.emit("recv-progress", { id: inc.id, name: inc.name, received: inc.received, size: inc.size });
  }

  close() { try { this.dc && this.dc.close(); this.pc.close(); } catch (_) {} }
}

/* ---------- in-page self-test ----------
 * Wires two peers entirely within one document (no copy-paste, no second tab)
 * by passing the codes directly between them, then transfers a random buffer
 * and asserts the received bytes match the sent bytes exactly. Returns a
 * report object; also logs a one-line PASS/FAIL. Run from the console:
 *   await beamSelfTest()
 *   await beamSelfTest({ passphrase: "open sesame", bytes: 500000 }) */
async function beamSelfTest(opts = {}) {
  const N = opts.bytes || 256 * 1024;
  const original = crypto.getRandomValues(new Uint8Array(Math.min(N, 65536)));
  // tile up to N so large sizes don't exhaust getRandomValues' 64KB cap
  const full = new Uint8Array(N);
  for (let i = 0; i < N; i += original.length) full.set(original.subarray(0, Math.min(original.length, N - i)), i);
  const file = new File([full], "selftest.bin", { type: "application/octet-stream" });

  const a = new BeamPeer(), b = new BeamPeer();
  if (opts.passphrase) { a.setPassphrase(opts.passphrase); b.setPassphrase(opts.passphrase); }

  const opened = new Promise((res) => {
    let n = 0; const tick = () => (++n === 2 && res());
    a.addEventListener("open", tick); b.addEventListener("open", tick);
  });
  const received = new Promise((res, rej) => {
    b.addEventListener("recv-done", (e) => res(e.detail));
    b.addEventListener("error", (e) => rej(new Error(e.detail)));
    a.addEventListener("error", (e) => rej(new Error(e.detail)));
    setTimeout(() => rej(new Error("self-test timed out (no connection — STUN/NAT?)")), 20000);
  });

  const offer = await a.createOffer();
  const answer = await b.acceptOffer(offer);
  await a.acceptAnswer(answer);
  await opened;

  await a.sendFile(file);
  const got = await received;
  const back = new Uint8Array(await got.blob.arrayBuffer());

  let ok = back.length === full.length;
  if (ok) for (let i = 0; i < full.length; i++) if (back[i] !== full[i]) { ok = false; break; }

  a.close(); b.close();
  const report = { ok, sent: full.length, received: back.length, passphrase: !!opts.passphrase };
  console.log(`%cBeam self-test ${ok ? "PASS" : "FAIL"}`, `color:${ok ? "#3fb950" : "#f85149"};font-weight:700`, report);
  return report;
}

window.BeamPeer = BeamPeer;
window.beamSelfTest = beamSelfTest;
