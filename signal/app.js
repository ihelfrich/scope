(() => {
  "use strict";

  const BROKERS = [
    { name: "HiveMQ", url: "wss://broker.hivemq.com:8884/mqtt" },
    { name: "EMQX", url: "wss://broker.emqx.io:8084/mqtt" },
    { name: "Mosquitto", url: "wss://test.mosquitto.org:8081/mqtt" }
  ];
  const DEFAULT_BG = "#111318";
  const DEFAULT_LEGEND = [
    { color: "#ff453a", label: "" },
    { color: "#ffcc00", label: "" },
    { color: "#34c759", label: "" },
    { color: "#0a84ff", label: "" },
    { color: "#bf5af2", label: "" },
    { color: "#ff9f0a", label: "" },
    { color: "#f2f2f7", label: "" },
    { color: "#1c1c1e", label: "" }
  ];
  const MAX_STROKES = 90;
  const MAX_POINTS = 5200;
  const MAX_DELETED = 160;
  const PUBLISH_DELAY = 85;
  const HEARTBEAT_MS = 10000;
  const PRESENCE_STALE_MS = 45000;
  const MEMORY_MAX = 40;

  const $ = (selector) => document.querySelector(selector);
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const els = {
    surface: $("#surface"),
    timeGlow: $("#timeGlow"),
    freshnessAura: $("#freshnessAura"),
    nightShade: $("#nightShade"),
    canvas: $("#inkCanvas"),
    companionCanvas: $("#companionCanvas"),
    theme: $("#themeColor"),
    ambientPanel: $("#ambientPanel"),
    protocolName: $("#protocolName"),
    freshnessText: $("#freshnessText"),
    partnerText: $("#partnerText"),
    remoteTimeText: $("#remoteTimeText"),
    palette: $("#palette"),
    tray: $("#tray"),
    statusDot: $("#statusDot"),
    statusText: $("#statusText"),
    statusExtra: $("#statusExtra"),
    pulse: $("#pulse"),
    seenRipple: $("#seenRipple"),
    seenButton: $("#seenButton"),
    drawToggle: $("#drawToggle"),
    motionToggle: $("#motionToggle"),
    playButton: $("#playButton"),
    inkColor: $("#inkColor"),
    brushSize: $("#brushSize"),
    undoInk: $("#undoInk"),
    clearInk: $("#clearInk"),
    shareRoom: $("#shareRoom"),
    openSettings: $("#openSettings"),
    wakeToggle: $("#wakeToggle"),
    shelfToggle: $("#shelfToggle"),
    settingsPanel: $("#settingsPanel"),
    settingsShade: $("#settingsShade"),
    closeSettings: $("#closeSettings"),
    doneSettings: $("#doneSettings"),
    roomLink: $("#roomLink"),
    copyRoomLink: $("#copyRoomLink"),
    wakeSettingsButton: $("#wakeSettingsButton"),
    wakeState: $("#wakeState"),
    wakeHelp: $("#wakeHelp"),
    legendEditor: $("#legendEditor"),
    clearMemory: $("#clearMemory"),
    memoryList: $("#memoryList"),
    newRoom: $("#newRoom")
  };

  let ctx = null;
  let companionCtx = null;
  let roomSecret = "";
  let roomId = "";
  let stateTopic = "";
  let eventTopic = "";
  let aesKey = null;
  let bus = null;
  let connectedRelays = 0;
  let pendingLocal = false;
  let publishTimer = 0;
  let trayTimer = 0;
  let ambientTimer = 0;
  let heartbeatTimer = 0;
  let wakeLock = null;
  let wakeRetryTimer = 0;
  let wakeWanted = localStorage.getItem("scope-signal:wake") !== "off";
  let shelfMode = localStorage.getItem("scope-signal:shelf") === "on";
  let currentStroke = null;
  let mode = localStorage.getItem("scope-signal:mode") || "color";
  let motionInk = localStorage.getItem("scope-signal:motion") === "on";
  let inkColor = validHex(localStorage.getItem("scope-signal:ink")) || "#ffffff";
  let brushSize = clampInt(localStorage.getItem("scope-signal:brush"), 2, 22, 8);
  const deviceId = getOrCreateDeviceId();

  let state = {
    v: 1,
    bg: DEFAULT_BG,
    strokes: [],
    deleted: [],
    clearAt: 0,
    updatedAt: 0,
    seq: 0,
    origin: ""
  };
  let legend = DEFAULT_LEGEND.slice();
  let memory = [];
  let animationFrame = 0;
  let companionEnergy = 0.35;
  let companionMood = "calm";
  const remotePresence = new Map();
  const seenEvents = new Set();

  class SignalBus extends EventTarget {
    constructor() {
      super();
      this.clients = [];
      this.connected = new Set();
      this.lastErrors = new Map();
    }

    start() {
      BROKERS.forEach((broker, index) => this.connectBroker(broker, index));
    }

    connectBroker(broker, index) {
      if (!window.mqtt) {
        this.lastErrors.set(broker.name, "MQTT client did not load");
        this.emitStatus();
        return;
      }
      const clientId = [
        "scope_signal",
        roomId.slice(0, 8),
        deviceId.slice(0, 8),
        index,
        Math.random().toString(16).slice(2, 8)
      ].join("_");
      const client = window.mqtt.connect(broker.url, {
        clientId,
        clean: true,
        connectTimeout: 7000,
        keepalive: 25,
        reconnectPeriod: 1400,
        resubscribe: true,
        protocolVersion: 4
      });
      this.clients.push({ broker, client });

      client.on("connect", () => {
        client.subscribe([stateTopic, eventTopic], { qos: 0 }, (err) => {
          if (err) {
            this.connected.delete(broker.name);
            this.lastErrors.set(broker.name, err.message || "subscribe failed");
          } else {
            this.connected.add(broker.name);
            this.lastErrors.delete(broker.name);
          }
          this.emitStatus();
        });
      });
      client.on("message", (msgTopic, payload) => {
        const kind = msgTopic === stateTopic ? "state" : msgTopic === eventTopic ? "event" : "";
        if (!kind) return;
        this.dispatchEvent(new CustomEvent(kind, {
          detail: { broker: broker.name, payload: payload.toString(), topic: msgTopic }
        }));
      });
      client.on("close", () => {
        this.connected.delete(broker.name);
        this.emitStatus();
      });
      client.on("offline", () => {
        this.connected.delete(broker.name);
        this.emitStatus();
      });
      client.on("error", (err) => {
        this.lastErrors.set(broker.name, err && err.message ? err.message : "connection error");
        this.emitStatus();
      });
    }

    emitStatus() {
      this.dispatchEvent(new CustomEvent("status", {
        detail: {
          connected: this.connected.size,
          total: BROKERS.length,
          relays: Array.from(this.connected),
          errors: Array.from(this.lastErrors.entries())
        }
      }));
    }

    publishState(payload) {
      let sent = 0;
      this.clients.forEach(({ client }) => {
        if (!client || !client.connected) return;
        try {
          client.publish(stateTopic, payload, { qos: 0, retain: true });
          sent += 1;
        } catch (_) {}
      });
      return sent;
    }

    publishEvent(payload) {
      let sent = 0;
      this.clients.forEach(({ client }) => {
        if (!client || !client.connected) return;
        try {
          client.publish(eventTopic, payload, { qos: 0, retain: false });
          sent += 1;
        } catch (_) {}
      });
      return sent;
    }

    reconnectNow() {
      this.clients.forEach(({ client }) => {
        try {
          if (client && !client.connected && typeof client.reconnect === "function") client.reconnect();
        } catch (_) {}
      });
    }
  }

  init().catch((err) => {
    console.error(err);
    setStatus("Setup failed", "off", err && err.message ? err.message : "");
  });

  async function init() {
    roomSecret = getRoomSecret();
    const roomHash = await sha256("scope-signal-room:" + roomSecret);
    const keyHash = await sha256("scope-signal-key:" + roomSecret);
    roomId = bytesToHex(roomHash).slice(0, 32);
    stateTopic = "scope-signal/v1/" + roomId + "/state";
    eventTopic = "scope-signal/v1/" + roomId + "/event";
    aesKey = await crypto.subtle.importKey("raw", keyHash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);

    legend = loadLegend();
    memory = loadMemory();
    state = loadCachedState() || state;
    state = normalizeState(state);

    ctx = els.canvas.getContext("2d", { alpha: true });
    companionCtx = els.companionCanvas.getContext("2d", { alpha: true });
    els.inkColor.value = inkColor;
    els.brushSize.value = String(brushSize);
    els.roomLink.value = roomUrl();

    bindUi();
    setMode(mode);
    setMotionInk(motionInk);
    setShelfMode(shelfMode);
    resizeCanvas();
    applyVisualState(false);
    renderLegend();
    renderLegendEditor();
    renderMemory();
    updateAmbientUi();
    setStatus("Connecting", "partial", roomId.slice(0, 8));
    bumpTray();

    bus = new SignalBus();
    bus.addEventListener("status", onBusStatus);
    bus.addEventListener("state", onBusStateMessage);
    bus.addEventListener("event", onBusEventMessage);
    bus.start();
    startAmbientTimers();
    startVisualLoop();

    updateWakeUi("checking", "Checking screen lock");
    requestWakeLock();
    registerServiceWorker();

    window.SignalDebug = {
      roomId: () => roomId,
      state: () => structuredCloneSafe(state),
      connectedRelays: () => connectedRelays,
      relays: () => bus ? Array.from(bus.connected) : [],
      wake: () => ({ wanted: wakeWanted, active: Boolean(wakeLock), supported: wakeSupported() }),
      presence: () => Array.from(remotePresence.values()).map((item) => ({ ...item })),
      memory: () => structuredCloneSafe(memory),
      setColor: (color) => {
        setBackground(color);
        return structuredCloneSafe(state);
      },
      seen: () => sendSeenPulse(),
      play: () => sendPlayPulse(),
      shelf: (on) => {
        setShelfMode(Boolean(on));
        return shelfMode;
      },
      motion: (on) => {
        setMotionInk(Boolean(on));
        return motionInk;
      },
      drawStroke: (points, color) => {
        const stroke = makeStroke(color || inkColor, brushSize);
        stroke.p = (points || [[0.18, 0.24], [0.34, 0.38], [0.52, 0.28], [0.76, 0.62]])
          .map((pt) => [Math.round(clamp(Number(pt[0]), 0, 1) * 10000), Math.round(clamp(Number(pt[1]), 0, 1) * 10000)]);
        state.strokes.push(stroke);
        markLocalChange(true);
        return stroke.id;
      },
      clear: () => {
        clearInk();
        return structuredCloneSafe(state);
      }
    };
  }

  function bindUi() {
    window.addEventListener("resize", resizeCanvas);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", resizeCanvas);
    window.addEventListener("online", () => {
      if (bus) bus.reconnectNow();
      if (pendingLocal) schedulePublish(true);
      requestWakeLock();
      publishHeartbeat();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        requestWakeLock();
        if (bus) bus.reconnectNow();
        if (pendingLocal) schedulePublish(true);
        publishHeartbeat();
      } else {
        updateWakeUi(wakeWanted && wakeLock ? "active" : "waiting", "Hidden");
      }
    });
    document.addEventListener("pointerdown", () => {
      if (wakeWanted && !wakeLock) requestWakeLock();
    }, { capture: true });

    els.canvas.addEventListener("pointerdown", onPointerDown);
    els.canvas.addEventListener("pointermove", onPointerMove);
    els.canvas.addEventListener("pointerup", onPointerUp);
    els.canvas.addEventListener("pointercancel", onPointerUp);
    els.canvas.addEventListener("click", () => bumpTray());

    els.drawToggle.addEventListener("click", () => setMode(mode === "draw" ? "color" : "draw"));
    els.motionToggle.addEventListener("click", () => setMotionInk(!motionInk));
    els.playButton.addEventListener("click", sendPlayPulse);
    els.seenButton.addEventListener("click", sendSeenPulse);
    els.inkColor.addEventListener("input", () => {
      inkColor = els.inkColor.value;
      localStorage.setItem("scope-signal:ink", inkColor);
      bumpTray();
    });
    els.brushSize.addEventListener("input", () => {
      brushSize = clampInt(els.brushSize.value, 2, 22, 8);
      localStorage.setItem("scope-signal:brush", String(brushSize));
      bumpTray();
    });
    els.undoInk.addEventListener("click", undoInk);
    els.clearInk.addEventListener("click", clearInk);
    els.shareRoom.addEventListener("click", copyRoomLink);
    els.wakeToggle.addEventListener("click", ensureWakeLock);
    els.wakeSettingsButton.addEventListener("click", ensureWakeLock);
    els.shelfToggle.addEventListener("click", () => setShelfMode(!shelfMode));
    els.openSettings.addEventListener("click", openSettings);
    els.closeSettings.addEventListener("click", closeSettings);
    els.doneSettings.addEventListener("click", closeSettings);
    els.settingsShade.addEventListener("click", closeSettings);
    els.copyRoomLink.addEventListener("click", copyRoomLink);
    els.clearMemory.addEventListener("click", () => {
      memory = [];
      saveMemory();
      renderMemory();
    });
    els.newRoom.addEventListener("click", () => {
      const url = new URL(location.href);
      url.hash = "room=" + encodeURIComponent(randomSecret());
      location.href = url.href;
      location.reload();
    });
  }

  async function onBusStateMessage(event) {
    try {
      const incoming = normalizeState(await decryptState(event.detail.payload));
      const before = stateFingerprint(state);
      const beforeBg = state.bg;
      const beforeStrokeCount = state.strokes.length;
      const merged = mergeStates(state, incoming);
      const after = stateFingerprint(merged);
      if (before === after) return;

      const remoteOrigin = incoming.origin && incoming.origin !== deviceId;
      const shouldRepublishMerge = remoteOrigin && after !== stateFingerprint(incoming);
      state = merged;
      saveCachedState();
      applyVisualState(remoteOrigin);
      if (remoteOrigin && incoming.bg && incoming.bg !== beforeBg) {
        recordMemory("color", incoming.bg, "them");
      }
      if (remoteOrigin && incoming.strokes && incoming.strokes.length > beforeStrokeCount) {
        recordMemory("ink", state.bg, "them");
      }

      if (shouldRepublishMerge) {
        touchState();
        schedulePublish(false);
      }
    } catch (err) {
      console.warn("Dropped unreadable signal message", err);
    }
  }

  async function onBusEventMessage(event) {
    try {
      const message = await decryptEvent(event.detail.payload);
      if (!message || message.origin === deviceId || seenEvents.has(message.id)) return;
      rememberEvent(message.id);
      if (message.type === "presence") {
        remotePresence.set(message.origin, {
          origin: message.origin,
          at: Number(message.at) || Date.now(),
          receivedAt: Date.now(),
          wake: Boolean(message.wake),
          shelf: Boolean(message.shelf),
          tz: String(message.tz || ""),
          offset: Number(message.offset) || 0,
          hour: clampInt(message.hour, 0, 23, 12),
          minute: clampInt(message.minute, 0, 59, 0)
        });
        updateAmbientUi();
        return;
      }
      if (message.type === "seen") {
        showSeenRipple();
        exciteCompanion("seen");
        recordMemory("seen", state.bg, "them");
        updateAmbientUi();
      }
      if (message.type === "play") {
        exciteCompanion("play");
        recordMemory("play", state.bg, "them");
        updateAmbientUi();
      }
    } catch (err) {
      console.warn("Dropped unreadable signal event", err);
    }
  }

  function onBusStatus(event) {
    connectedRelays = event.detail.connected;
    if (connectedRelays > 1) {
      setStatus("Live", "on", connectedRelays + " relays");
    } else if (connectedRelays === 1) {
      setStatus("Live", "partial", "1 relay");
    } else if (!navigator.onLine) {
      setStatus("Offline", "off", "cached");
    } else {
      setStatus("Reconnecting", "off", roomId.slice(0, 8));
    }
    if (connectedRelays > 0 && pendingLocal) schedulePublish(true);
    if (connectedRelays > 0) publishHeartbeat();
  }

  function startAmbientTimers() {
    if (ambientTimer) clearInterval(ambientTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    ambientTimer = window.setInterval(updateAmbientUi, 10000);
    heartbeatTimer = window.setInterval(publishHeartbeat, HEARTBEAT_MS);
    updateAmbientUi();
  }

  async function publishHeartbeat() {
    if (!bus || connectedRelays <= 0) return;
    const now = new Date();
    const message = {
      type: "presence",
      id: eventId("presence"),
      at: Date.now(),
      wake: Boolean(wakeLock),
      shelf: shelfMode,
      tz: timezoneName(),
      offset: -now.getTimezoneOffset(),
      hour: now.getHours(),
      minute: now.getMinutes()
    };
    try {
      const sent = bus.publishEvent(await encryptEvent(message));
      if (sent > 0) rememberEvent(message.id);
    } catch (err) {
      console.warn("Signal presence failed", err);
    }
  }

  async function sendSeenPulse() {
    showSeenRipple();
    exciteCompanion("seen");
    recordMemory("seen", state.bg, "you");
    if (!bus || connectedRelays <= 0) return false;
    const message = {
      type: "seen",
      id: eventId("seen"),
      at: Date.now(),
      color: state.bg
    };
    try {
      const sent = bus.publishEvent(await encryptEvent(message));
      if (sent > 0) rememberEvent(message.id);
      return sent > 0;
    } catch (err) {
      console.warn("Signal seen pulse failed", err);
      return false;
    }
  }

  async function sendPlayPulse() {
    exciteCompanion("play");
    recordMemory("play", state.bg, "you");
    if (!bus || connectedRelays <= 0) return false;
    const message = {
      type: "play",
      id: eventId("play"),
      at: Date.now(),
      color: state.bg
    };
    try {
      const sent = bus.publishEvent(await encryptEvent(message));
      if (sent > 0) rememberEvent(message.id);
      return sent > 0;
    } catch (err) {
      console.warn("Signal play pulse failed", err);
      return false;
    }
  }

  function showSeenRipple() {
    els.seenRipple.classList.remove("hidden");
    els.seenRipple.style.animation = "none";
    void els.seenRipple.offsetWidth;
    els.seenRipple.style.animation = "";
    window.setTimeout(() => els.seenRipple.classList.add("hidden"), 1200);
  }

  function rememberEvent(id) {
    if (!id) return;
    seenEvents.add(id);
    if (seenEvents.size > 200) {
      const first = seenEvents.values().next().value;
      seenEvents.delete(first);
    }
  }

  function eventId(type) {
    return [type || "event", deviceId.slice(0, 8), Date.now().toString(36), Math.random().toString(16).slice(2, 8)].join("-");
  }

  function updateAmbientUi() {
    const protocol = protocolForColor(state.bg);
    const age = state.updatedAt ? Date.now() - state.updatedAt : 0;
    const staleMs = Math.max(1, Number(protocol.staleMins) || 240) * 60000;
    const expireMs = Math.max(0, Number(protocol.expireMins) || 0) * 60000;
    const freshness = state.updatedAt ? clamp(1 - (age / staleMs), 0, 1) : 0;
    const expired = expireMs > 0 && age > expireMs;
    const remote = latestRemotePresence();
    const remoteAge = remote ? Date.now() - remote.receivedAt : Infinity;
    const localHour = new Date().getHours();
    const night = shelfMode && (localHour < 7 || localHour >= 22);

    els.surface.style.setProperty("--freshness", String(freshness.toFixed(3)));
    els.surface.style.setProperty("--night-opacity", night ? ".34" : "0");
    els.surface.style.setProperty("--remote-hue", String(remote ? remoteHue(remote.hour) : 210));
    setChromeDrift();
    els.surface.classList.toggle("night-mode", night);

    els.protocolName.textContent = protocol.label || "Signal";
    els.freshnessText.textContent = expired ? "expired " + formatAge(age) : state.updatedAt ? formatAge(age) : "waiting";
    els.partnerText.textContent = remote ? partnerStatus(remote, remoteAge) : "partner waiting";
    els.remoteTimeText.textContent = remote ? "there " + formatRemoteClock(remote) : "there --:--";
  }

  function protocolForColor(color) {
    const clean = validHex(color) || DEFAULT_BG;
    return legend.find((item) => sameColor(item.color, clean)) || {
      id: "custom",
      color: clean,
      label: "",
      staleMins: 240,
      expireMins: 0,
      intensity: 1
    };
  }

  function latestRemotePresence() {
    let latest = null;
    remotePresence.forEach((item) => {
      if (!latest || item.receivedAt > latest.receivedAt) latest = item;
    });
    return latest;
  }

  function partnerStatus(remote, age) {
    if (age > PRESENCE_STALE_MS) return "quiet " + formatAge(age);
    const parts = [remote.wake ? "awake" : "online"];
    if (remote.shelf) parts.push("shelf");
    parts.push(formatAge(age));
    return parts.join(" · ");
  }

  function formatRemoteClock(remote) {
    const hour = clampInt(remote.hour, 0, 23, 12);
    const minute = clampInt(remote.minute, 0, 59, 0);
    const suffix = hour >= 12 ? "PM" : "AM";
    const twelve = hour % 12 || 12;
    return twelve + ":" + String(minute).padStart(2, "0") + " " + suffix;
  }

  function remoteHue(hour) {
    if (hour < 5) return 255;
    if (hour < 8) return 32;
    if (hour < 18) return 200;
    if (hour < 21) return 28;
    return 250;
  }

  function setChromeDrift() {
    if (!shelfMode) {
      els.surface.style.setProperty("--drift-x", "0px");
      els.surface.style.setProperty("--drift-y", "0px");
      return;
    }
    const t = Date.now() / 1000;
    els.surface.style.setProperty("--drift-x", (Math.sin(t / 83) * 5).toFixed(1) + "px");
    els.surface.style.setProperty("--drift-y", (Math.cos(t / 97) * 4).toFixed(1) + "px");
  }

  function setBackground(color) {
    const clean = validHex(color);
    if (!clean) return;
    const changed = state.bg !== clean;
    state.bg = clean;
    if (changed) recordMemory("color", clean, "you");
    markLocalChange(true);
  }

  function undoInk() {
    const stroke = state.strokes.pop();
    if (!stroke) return;
    state.deleted.push({ id: stroke.id, t: Date.now() });
    state.deleted = state.deleted.slice(-MAX_DELETED);
    markLocalChange(true);
  }

  function clearInk() {
    state.strokes = [];
    state.deleted = [];
    state.clearAt = Date.now();
    markLocalChange(true);
  }

  function onPointerDown(event) {
    bumpTray();
    if (mode !== "draw") return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    els.canvas.setPointerCapture(event.pointerId);
    currentStroke = makeStroke(inkColor, brushSize);
    state.strokes.push(currentStroke);
    addPoint(event, true);
    markLocalChange(false);
  }

  function onPointerMove(event) {
    if (!currentStroke) return;
    event.preventDefault();
    if (addPoint(event, false)) {
      renderInk();
      touchState();
      saveCachedState();
      schedulePublish(false);
    }
  }

  function onPointerUp(event) {
    if (!currentStroke) return;
    event.preventDefault();
    addPoint(event, true);
    currentStroke = null;
    pruneState(state);
    recordMemory("ink", state.bg, "you");
    markLocalChange(true);
  }

  function addPoint(event, force) {
    const rect = els.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || !currentStroke) return false;
    const x = Math.round(clamp((event.clientX - rect.left) / rect.width, 0, 1) * 10000);
    const y = Math.round(clamp((event.clientY - rect.top) / rect.height, 0, 1) * 10000);
    const points = currentStroke.p;
    const last = points[points.length - 1];
    if (!force && last) {
      const dx = x - last[0];
      const dy = y - last[1];
      if ((dx * dx + dy * dy) < 30 * 30) return false;
    }
    points.push([x, y]);
    return true;
  }

  function makeStroke(color, width) {
    return {
      id: deviceId.slice(0, 8) + "-" + Date.now().toString(36) + "-" + Math.random().toString(16).slice(2, 7),
      c: validHex(color) || "#ffffff",
      w: clampInt(width, 2, 22, 8),
      t: Date.now(),
      m: motionInk ? 1 : 0,
      p: []
    };
  }

  function markLocalChange(immediate) {
    touchState();
    pruneState(state);
    saveCachedState();
    applyVisualState(false);
    schedulePublish(immediate);
  }

  function touchState() {
    state.v = 1;
    state.origin = deviceId;
    state.updatedAt = Date.now();
    state.seq = (Number(state.seq) || 0) + 1;
  }

  function schedulePublish(immediate) {
    pendingLocal = true;
    if (publishTimer) clearTimeout(publishTimer);
    if (immediate) {
      publishTimer = 0;
      publishNow();
    } else {
      publishTimer = window.setTimeout(publishNow, PUBLISH_DELAY);
    }
  }

  async function publishNow() {
    if (publishTimer) {
      clearTimeout(publishTimer);
      publishTimer = 0;
    }
    if (!bus || connectedRelays <= 0) return;
    try {
      const payload = await encryptState(state);
      const sent = bus.publishState(payload);
      if (sent > 0) pendingLocal = false;
    } catch (err) {
      console.warn("Signal publish failed", err);
    }
  }

  async function encryptState(value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = enc.encode(JSON.stringify(compactState(value)));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, bytes));
    return JSON.stringify({
      v: 1,
      alg: "A256GCM",
      room: roomId,
      kind: "state",
      id: [value.origin || "", value.updatedAt || 0, value.seq || 0].join(":"),
      iv: b64urlEncode(iv),
      data: b64urlEncode(cipher)
    });
  }

  async function decryptState(payload) {
    const envelope = JSON.parse(payload);
    if (!envelope || envelope.v !== 1 || envelope.room !== roomId) throw new Error("wrong room");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64urlDecode(envelope.iv) },
      aesKey,
      b64urlDecode(envelope.data)
    );
    return JSON.parse(dec.decode(plain));
  }

  async function encryptEvent(value) {
    const event = {
      ...value,
      v: 1,
      id: value.id || eventId(value.type || "event"),
      origin: deviceId,
      at: value.at || Date.now()
    };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = enc.encode(JSON.stringify(event));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, bytes));
    return JSON.stringify({
      v: 1,
      alg: "A256GCM",
      room: roomId,
      kind: "event",
      id: event.id,
      iv: b64urlEncode(iv),
      data: b64urlEncode(cipher)
    });
  }

  async function decryptEvent(payload) {
    const envelope = JSON.parse(payload);
    if (!envelope || envelope.v !== 1 || envelope.room !== roomId || envelope.kind !== "event") throw new Error("wrong event");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64urlDecode(envelope.iv) },
      aesKey,
      b64urlDecode(envelope.data)
    );
    return JSON.parse(dec.decode(plain));
  }

  function normalizeState(input) {
    const out = {
      v: 1,
      bg: validHex(input && input.bg) || DEFAULT_BG,
      strokes: [],
      deleted: [],
      clearAt: Math.max(0, Number(input && input.clearAt) || 0),
      updatedAt: Math.max(0, Number(input && input.updatedAt) || 0),
      seq: Math.max(0, Number(input && input.seq) || 0),
      origin: String((input && input.origin) || "")
    };
    const deleted = Array.isArray(input && input.deleted) ? input.deleted : [];
    out.deleted = deleted
      .filter((item) => item && typeof item.id === "string")
      .map((item) => ({ id: item.id.slice(0, 80), t: Math.max(0, Number(item.t) || 0) }))
      .slice(-MAX_DELETED);

    const strokes = Array.isArray(input && input.strokes) ? input.strokes : [];
    out.strokes = strokes.map(normalizeStroke).filter(Boolean);
    pruneState(out);
    return out;
  }

  function normalizeStroke(stroke) {
    if (!stroke || typeof stroke.id !== "string" || !Array.isArray(stroke.p)) return null;
    const points = stroke.p.map((pt) => {
      if (!Array.isArray(pt) || pt.length < 2) return null;
      return [clampInt(pt[0], 0, 10000, 0), clampInt(pt[1], 0, 10000, 0)];
    }).filter(Boolean);
    if (points.length === 0) return null;
    return {
      id: stroke.id.slice(0, 80),
      c: validHex(stroke.c) || "#ffffff",
      w: clampInt(stroke.w, 2, 22, 8),
      t: Math.max(0, Number(stroke.t) || 0),
      m: stroke.m ? 1 : 0,
      p: points
    };
  }

  function compactState(value) {
    return {
      v: 1,
      bg: value.bg,
      strokes: value.strokes,
      deleted: value.deleted,
      clearAt: value.clearAt || 0,
      updatedAt: value.updatedAt || 0,
      seq: value.seq || 0,
      origin: value.origin || ""
    };
  }

  function mergeStates(local, incoming) {
    const winner = compareState(incoming, local) >= 0 ? incoming : local;
    const clearAt = Math.max(local.clearAt || 0, incoming.clearAt || 0);
    const deletedMap = new Map();
    [local.deleted || [], incoming.deleted || []].forEach((list) => {
      list.forEach((item) => {
        if (!item || !item.id) return;
        const prev = deletedMap.get(item.id) || 0;
        deletedMap.set(item.id, Math.max(prev, Number(item.t) || 0));
      });
    });

    const byId = new Map();
    [local.strokes || [], incoming.strokes || []].forEach((list) => {
      list.forEach((stroke) => {
        if (!stroke || stroke.t <= clearAt) return;
        const deletedAt = deletedMap.get(stroke.id) || 0;
        if (deletedAt >= stroke.t) return;
        const existing = byId.get(stroke.id);
        if (!existing || (stroke.p && stroke.p.length > existing.p.length)) byId.set(stroke.id, stroke);
      });
    });

    const merged = {
      v: 1,
      bg: winner.bg,
      strokes: Array.from(byId.values()).sort((a, b) => (a.t || 0) - (b.t || 0)),
      deleted: Array.from(deletedMap.entries()).map(([id, t]) => ({ id, t })).sort((a, b) => a.t - b.t).slice(-MAX_DELETED),
      clearAt,
      updatedAt: winner.updatedAt || 0,
      seq: winner.seq || 0,
      origin: winner.origin || ""
    };
    pruneState(merged);
    return merged;
  }

  function compareState(a, b) {
    const au = Number(a && a.updatedAt) || 0;
    const bu = Number(b && b.updatedAt) || 0;
    if (au !== bu) return au - bu;
    const as = Number(a && a.seq) || 0;
    const bs = Number(b && b.seq) || 0;
    if (as !== bs) return as - bs;
    return String((a && a.origin) || "").localeCompare(String((b && b.origin) || ""));
  }

  function pruneState(value) {
    value.strokes = (value.strokes || []).filter((stroke) => stroke && stroke.p && stroke.p.length > 0);
    if (value.strokes.length > MAX_STROKES) value.strokes = value.strokes.slice(value.strokes.length - MAX_STROKES);
    let points = pointCount(value.strokes);
    while (points > MAX_POINTS && value.strokes.length > 1) {
      value.strokes.shift();
      points = pointCount(value.strokes);
    }
    if (points > MAX_POINTS && value.strokes.length === 1) {
      value.strokes[0].p = decimatePoints(value.strokes[0].p, MAX_POINTS);
    }
    value.deleted = (value.deleted || []).slice(-MAX_DELETED);
  }

  function pointCount(strokes) {
    return strokes.reduce((sum, stroke) => sum + (stroke.p ? stroke.p.length : 0), 0);
  }

  function decimatePoints(points, limit) {
    if (points.length <= limit) return points;
    const step = Math.ceil(points.length / limit);
    const out = [];
    for (let i = 0; i < points.length; i += step) out.push(points[i]);
    if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
    return out;
  }

  function applyVisualState(remote) {
    const bg = validHex(state.bg) || DEFAULT_BG;
    els.surface.style.setProperty("--signal-color", bg);
    els.theme.setAttribute("content", bg);
    setUiContrast(bg);
    renderLegend();
    renderInk();
    updateAmbientUi();
    if (remote) {
      showPulse();
      exciteCompanion("seen");
    }
  }

  function setUiContrast(color) {
    const lum = luminance(color);
    const darkText = lum > 0.58;
    if (darkText) {
      els.surface.style.setProperty("--ui-ink", "#111318");
      els.surface.style.setProperty("--ui-muted", "rgba(17,19,24,.68)");
      els.surface.style.setProperty("--ui-panel", "rgba(255,255,255,.58)");
      els.surface.style.setProperty("--ui-line", "rgba(17,19,24,.22)");
      els.surface.style.setProperty("--ui-strong", "rgba(17,19,24,.92)");
      els.surface.style.setProperty("--focus", "#111318");
    } else {
      els.surface.style.setProperty("--ui-ink", "#ffffff");
      els.surface.style.setProperty("--ui-muted", "rgba(255,255,255,.72)");
      els.surface.style.setProperty("--ui-panel", "rgba(13,15,18,.62)");
      els.surface.style.setProperty("--ui-line", "rgba(255,255,255,.22)");
      els.surface.style.setProperty("--ui-strong", "rgba(255,255,255,.92)");
      els.surface.style.setProperty("--focus", "#ffffff");
    }
  }

  function renderLegend() {
    els.palette.innerHTML = "";
    legend.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch" + (sameColor(item.color, state.bg) ? " active" : "");
      btn.style.background = item.color;
      btn.title = item.label || item.color;
      btn.setAttribute("aria-label", item.label ? "Set " + item.label : "Set color " + (index + 1));
      btn.addEventListener("click", () => {
        setMode("color");
        setBackground(item.color);
        bumpTray();
      });
      els.palette.appendChild(btn);
    });
  }

  function renderLegendEditor() {
    els.legendEditor.innerHTML = "";
    legend.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "legend-row";

      const color = document.createElement("input");
      color.type = "color";
      color.value = item.color;
      color.setAttribute("aria-label", "Legend color " + (index + 1));
      color.addEventListener("input", () => {
        legend[index].color = validHex(color.value) || DEFAULT_LEGEND[index].color;
        saveLegend();
        renderLegend();
      });

      const label = document.createElement("input");
      label.type = "text";
      label.maxLength = 48;
      label.placeholder = "Meaning";
      label.value = item.label || "";
      label.setAttribute("aria-label", "Private meaning " + (index + 1));
      label.addEventListener("input", () => {
        legend[index].label = label.value.slice(0, 48);
        saveLegend();
        renderLegend();
      });

      const stale = document.createElement("input");
      stale.type = "number";
      stale.min = "1";
      stale.max = "1440";
      stale.step = "1";
      stale.value = String(item.staleMins || 240);
      stale.title = "Fresh minutes";
      stale.setAttribute("aria-label", "Fresh minutes " + (index + 1));
      stale.addEventListener("input", () => {
        legend[index].staleMins = clampInt(stale.value, 1, 1440, 240);
        saveLegend();
        updateAmbientUi();
      });

      const expire = document.createElement("input");
      expire.type = "number";
      expire.min = "0";
      expire.max = "1440";
      expire.step = "1";
      expire.value = String(item.expireMins || 0);
      expire.title = "Expire minutes, 0 means never";
      expire.setAttribute("aria-label", "Expire minutes " + (index + 1));
      expire.addEventListener("input", () => {
        legend[index].expireMins = clampInt(expire.value, 0, 1440, 0);
        saveLegend();
        updateAmbientUi();
      });

      const use = document.createElement("button");
      use.type = "button";
      use.textContent = "Use";
      use.addEventListener("click", () => {
        setBackground(legend[index].color);
        closeSettings();
      });

      row.append(color, label, stale, expire, use);
      els.legendEditor.appendChild(row);
    });
  }

  function renderInk() {
    if (!ctx) return;
    const rect = els.canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    state.strokes.forEach((stroke) => drawStroke(stroke, rect.width, rect.height));
  }

  function startVisualLoop() {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    const tick = () => {
      if (state.strokes.some((stroke) => stroke.m)) renderInk();
      renderCompanion();
      companionEnergy = Math.max(0.22, companionEnergy * 0.992);
      animationFrame = requestAnimationFrame(tick);
    };
    tick();
  }

  function renderCompanion() {
    if (!companionCtx) return;
    const rect = els.companionCanvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (!w || !h) return;
    const protocol = protocolForColor(state.bg);
    const freshness = state.updatedAt ? clamp(1 - ((Date.now() - state.updatedAt) / (Math.max(1, Number(protocol.staleMins) || 240) * 60000)), 0, 1) : 0;
    const t = performance.now() / 1000;
    const base = hexToRgb(state.bg);
    const size = Math.min(94, Math.max(54, Math.min(w, h) * 0.11)) * (0.88 + companionEnergy * 0.28);
    const x = w * (0.78 + Math.sin(t / 7) * 0.035);
    const y = h * (0.26 + Math.cos(t / 8.7) * 0.045);
    const bounce = Math.sin(t * (2.4 + companionEnergy)) * (4 + companionEnergy * 8);
    const blink = Math.sin(t * 1.7) > 0.965 ? 0.16 : 1;

    companionCtx.clearRect(0, 0, w, h);
    companionCtx.save();
    companionCtx.globalAlpha = shelfMode ? 0.32 : 0.48 + freshness * 0.25;
    companionCtx.translate(x, y + bounce);
    companionCtx.rotate(Math.sin(t / 4) * 0.08);

    const body = `rgba(${255 - base.r * 0.45},${255 - base.g * 0.35},${255 - base.b * 0.25},.92)`;
    const accent = `rgba(${Math.max(40, base.r)},${Math.max(40, base.g)},${Math.max(40, base.b)},.88)`;
    companionCtx.shadowColor = body;
    companionCtx.shadowBlur = 24 + companionEnergy * 22;
    companionCtx.fillStyle = body;
    roundRect(companionCtx, -size * 0.52, -size * 0.36, size * 1.04, size * 0.72, size * 0.32);
    companionCtx.fill();

    companionCtx.shadowBlur = 0;
    companionCtx.fillStyle = accent;
    companionCtx.beginPath();
    companionCtx.ellipse(-size * 0.28, -size * 0.34, size * 0.18, size * 0.13, -0.45, 0, Math.PI * 2);
    companionCtx.ellipse(size * 0.30, -size * 0.34, size * 0.18, size * 0.13, 0.45, 0, Math.PI * 2);
    companionCtx.fill();

    companionCtx.fillStyle = "rgba(12,14,18,.86)";
    companionCtx.beginPath();
    companionCtx.ellipse(-size * 0.18, -size * 0.04, size * 0.055, size * 0.075 * blink, 0, 0, Math.PI * 2);
    companionCtx.ellipse(size * 0.18, -size * 0.04, size * 0.055, size * 0.075 * blink, 0, 0, Math.PI * 2);
    companionCtx.fill();

    companionCtx.strokeStyle = "rgba(12,14,18,.62)";
    companionCtx.lineWidth = Math.max(2, size * 0.035);
    companionCtx.lineCap = "round";
    companionCtx.beginPath();
    const smile = companionMood === "play" ? size * 0.11 : companionMood === "seen" ? size * 0.06 : size * 0.035;
    companionCtx.moveTo(-size * 0.12, size * 0.12);
    companionCtx.quadraticCurveTo(0, size * (0.14 + companionEnergy * 0.06), size * 0.12, size * 0.12 + smile);
    companionCtx.stroke();

    companionCtx.strokeStyle = body;
    companionCtx.globalAlpha *= 0.55;
    for (let i = 0; i < 5; i += 1) {
      const a = t * 1.2 + i * 1.256;
      companionCtx.beginPath();
      companionCtx.arc(Math.cos(a) * size * 0.78, Math.sin(a) * size * 0.52, size * (0.035 + i * 0.004), 0, Math.PI * 2);
      companionCtx.stroke();
    }

    companionCtx.restore();
  }

  function exciteCompanion(reason) {
    companionMood = reason === "play" ? "play" : reason === "seen" ? "seen" : "calm";
    companionEnergy = Math.min(1.2, companionEnergy + (reason === "play" ? 0.58 : 0.34));
    window.setTimeout(() => { companionMood = "calm"; }, 1800);
  }

  function drawStroke(stroke, width, height) {
    const points = stroke.p || [];
    if (!points.length) return;
    const animated = stroke.m ? 1 : 0;
    const wave = animated ? Math.max(2, (stroke.w || 8) * 0.55) : 0;
    const now = performance.now();
    const pointAt = (point, index) => {
      const p = toCanvasPoint(point, width, height);
      if (!animated) return p;
      const phase = (now / 520) + index * 0.72 + (stroke.t || 0) / 777;
      return {
        x: p.x + Math.sin(phase) * wave,
        y: p.y + Math.cos(phase * 0.86) * wave
      };
    };
    ctx.save();
    ctx.strokeStyle = stroke.c || "#ffffff";
    ctx.lineWidth = stroke.w || 8;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = stroke.c || "#ffffff";
    ctx.shadowBlur = animated ? 10 : 0;
    ctx.beginPath();
    const first = pointAt(points[0], 0);
    ctx.moveTo(first.x, first.y);
    if (points.length === 1) {
      ctx.lineTo(first.x + 0.1, first.y + 0.1);
    } else {
      for (let i = 1; i < points.length - 1; i += 1) {
        const current = pointAt(points[i], i);
        const next = pointAt(points[i + 1], i + 1);
        ctx.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
      }
      const last = pointAt(points[points.length - 1], points.length - 1);
      ctx.lineTo(last.x, last.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function toCanvasPoint(point, width, height) {
    return { x: (point[0] / 10000) * width, y: (point[1] / 10000) * height };
  }

  function roundRect(context, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + width - r, y);
    context.quadraticCurveTo(x + width, y, x + width, y + r);
    context.lineTo(x + width, y + height - r);
    context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    context.lineTo(x + r, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
  }

  function resizeCanvas() {
    const rect = els.surface.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    els.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    els.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    els.companionCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    els.companionCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    els.canvas.style.width = rect.width + "px";
    els.canvas.style.height = rect.height + "px";
    els.companionCanvas.style.width = rect.width + "px";
    els.companionCanvas.style.height = rect.height + "px";
    ctx = els.canvas.getContext("2d", { alpha: true });
    companionCtx = els.companionCanvas.getContext("2d", { alpha: true });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    companionCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderInk();
    renderCompanion();
  }

  function openSettings() {
    els.roomLink.value = roomUrl();
    renderLegendEditor();
    els.settingsPanel.classList.remove("hidden");
    els.settingsShade.classList.remove("hidden");
    els.tray.classList.remove("idle");
  }

  function closeSettings() {
    els.settingsPanel.classList.add("hidden");
    els.settingsShade.classList.add("hidden");
    bumpTray();
  }

  async function copyRoomLink() {
    els.roomLink.value = roomUrl();
    const ok = await copyText(els.roomLink.value);
    setStatus(connectedRelays ? "Live" : "Reconnecting", connectedRelays ? (connectedRelays > 1 ? "on" : "partial") : "off", ok ? "link copied" : "copy failed");
    bumpTray();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    const tmp = document.createElement("textarea");
    tmp.value = text;
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) {}
    tmp.remove();
    return ok;
  }

  function setMode(nextMode) {
    mode = nextMode === "draw" ? "draw" : "color";
    localStorage.setItem("scope-signal:mode", mode);
    els.drawToggle.setAttribute("aria-pressed", mode === "draw" ? "true" : "false");
    els.surface.classList.toggle("draw-mode", mode === "draw");
    bumpTray();
  }

  function setMotionInk(on) {
    motionInk = Boolean(on);
    localStorage.setItem("scope-signal:motion", motionInk ? "on" : "off");
    els.motionToggle.setAttribute("aria-pressed", motionInk ? "true" : "false");
    bumpTray();
  }

  function setShelfMode(on) {
    shelfMode = Boolean(on);
    localStorage.setItem("scope-signal:shelf", shelfMode ? "on" : "off");
    els.shelfToggle.setAttribute("aria-pressed", shelfMode ? "true" : "false");
    els.surface.classList.toggle("shelf-mode", shelfMode);
    updateAmbientUi();
    publishHeartbeat();
    bumpTray();
  }

  function setStatus(text, stateName, extra) {
    els.statusText.textContent = text;
    els.statusExtra.textContent = extra ? String(extra) : "";
    els.statusDot.className = "status-dot" + (stateName === "on" ? " on" : stateName === "partial" ? " partial" : "");
  }

  function showPulse() {
    els.pulse.classList.remove("hidden");
    els.pulse.style.animation = "none";
    void els.pulse.offsetWidth;
    els.pulse.style.animation = "";
    window.setTimeout(() => els.pulse.classList.add("hidden"), 900);
  }

  function bumpTray() {
    els.tray.classList.remove("idle");
    if (trayTimer) clearTimeout(trayTimer);
    trayTimer = window.setTimeout(() => {
      if (els.settingsPanel.classList.contains("hidden")) els.tray.classList.add("idle");
    }, 9000);
  }

  async function requestWakeLock() {
    if (wakeRetryTimer) {
      clearTimeout(wakeRetryTimer);
      wakeRetryTimer = 0;
    }
    if (!wakeWanted) {
      updateWakeUi("off", "Awake off");
      return false;
    }
    if (document.visibilityState !== "visible") {
      updateWakeUi("waiting", "Hidden");
      return false;
    }
    if (!window.isSecureContext) {
      updateWakeUi("unsupported", "HTTPS required");
      return false;
    }
    if (!wakeSupported()) {
      updateWakeUi("unsupported", "Device setting required");
      return false;
    }
    try {
      if (wakeLock) {
        updateWakeUi("active", "Screen held on");
        return true;
      }
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
        updateWakeUi(wakeWanted ? "released" : "off", wakeWanted ? "Tap Awake" : "Awake off");
        if (wakeWanted && document.visibilityState === "visible") scheduleWakeRetry();
      });
      updateWakeUi("active", "Screen held on");
      return true;
    } catch (err) {
      wakeLock = null;
      updateWakeUi("blocked", wakeErrorMessage(err));
      scheduleWakeRetry();
      return false;
    }
  }

  async function ensureWakeLock() {
    wakeWanted = true;
    localStorage.setItem("scope-signal:wake", "on");
    await requestWakeLock();
    bumpTray();
  }

  function wakeSupported() {
    return "wakeLock" in navigator && navigator.wakeLock && typeof navigator.wakeLock.request === "function";
  }

  function scheduleWakeRetry() {
    if (!wakeWanted || wakeRetryTimer || document.visibilityState !== "visible" || !wakeSupported()) return;
    wakeRetryTimer = window.setTimeout(() => {
      wakeRetryTimer = 0;
      requestWakeLock();
    }, 15000);
  }

  function updateWakeUi(kind, detail) {
    const active = kind === "active";
    const warning = kind === "unsupported" || kind === "blocked" || kind === "released";
    const off = kind === "off";
    els.wakeToggle.setAttribute("aria-pressed", active ? "true" : "false");
    els.wakeToggle.classList.toggle("warn", warning);
    els.wakeToggle.classList.toggle("off", off);
    els.wakeToggle.textContent = active ? "Awake" : warning ? "Awake?" : "Awake";
    els.wakeToggle.title = wakeHelpText(kind);
    els.wakeSettingsButton.textContent = active ? "Awake" : wakeWanted ? "Retry" : "Turn On";
    els.wakeState.textContent = detail || "Checking screen lock";
    els.wakeHelp.textContent = wakeHelpText(kind);
    if (kind === "active" || kind === "released" || kind === "blocked") publishHeartbeat();
  }

  function wakeHelpText(kind) {
    if (kind === "active") return "This browser says Signal is holding the screen awake.";
    if (kind === "unsupported") return "Set the device Auto-Lock or Guided Access Display Auto-Lock to Never.";
    if (kind === "blocked") return "The browser or battery settings blocked the wake lock. Tap Retry after changing power settings.";
    if (kind === "released") return "The browser released the wake lock. Signal will retry while this page is visible.";
    if (kind === "off") return "Signal is not asking the browser to keep the screen awake.";
    return "Signal will request a screen wake lock when the browser allows it.";
  }

  function wakeErrorMessage(err) {
    if (!err || !err.name) return "Wake lock blocked";
    if (err.name === "NotAllowedError") return "Wake lock not allowed";
    if (err.name === "NotSupportedError") return "Device setting required";
    return err.name;
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || location.protocol !== "https:") return;
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  function loadCachedState() {
    try {
      const raw = localStorage.getItem(cacheKey());
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveCachedState() {
    try {
      localStorage.setItem(cacheKey(), JSON.stringify(compactState(state)));
    } catch (_) {}
  }

  function loadLegend() {
    try {
      const raw = localStorage.getItem(legendKey());
      const parsed = raw ? JSON.parse(raw) : null;
      if (!Array.isArray(parsed)) return DEFAULT_LEGEND.map((item, index) => ({ ...item, id: "p" + index, staleMins: 240, expireMins: 0, intensity: 1 }));
      return DEFAULT_LEGEND.map((fallback, index) => ({
        id: String((parsed[index] && parsed[index].id) || ("p" + index)),
        color: validHex(parsed[index] && parsed[index].color) || fallback.color,
        label: String((parsed[index] && parsed[index].label) || "").slice(0, 48),
        staleMins: clampInt(parsed[index] && parsed[index].staleMins, 1, 1440, 240),
        expireMins: clampInt(parsed[index] && parsed[index].expireMins, 0, 1440, 0),
        intensity: clamp(Number(parsed[index] && parsed[index].intensity) || 1, 0.35, 1.4)
      }));
    } catch (_) {
      return DEFAULT_LEGEND.map((item, index) => ({ ...item, id: "p" + index, staleMins: 240, expireMins: 0, intensity: 1 }));
    }
  }

  function saveLegend() {
    try {
      localStorage.setItem(legendKey(), JSON.stringify(legend));
    } catch (_) {}
  }

  function loadMemory() {
    try {
      const raw = localStorage.getItem(memoryKey());
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeMemoryItem).filter(Boolean).slice(0, MEMORY_MAX);
    } catch (_) {
      return [];
    }
  }

  function normalizeMemoryItem(item) {
    if (!item || typeof item !== "object") return null;
    return {
      type: String(item.type || "color").slice(0, 16),
      who: item.who === "them" ? "them" : "you",
      color: validHex(item.color) || DEFAULT_BG,
      label: String(item.label || "").slice(0, 48),
      at: Math.max(0, Number(item.at) || Date.now())
    };
  }

  function saveMemory() {
    try {
      localStorage.setItem(memoryKey(), JSON.stringify(memory.slice(0, MEMORY_MAX)));
    } catch (_) {}
  }

  function recordMemory(type, color, who) {
    const clean = validHex(color) || state.bg || DEFAULT_BG;
    const protocol = protocolForColor(clean);
    const item = normalizeMemoryItem({
      type,
      who,
      color: clean,
      label: protocol.label || type,
      at: Date.now()
    });
    if (!item) return;
    const prev = memory[0];
    if (prev && prev.type === item.type && prev.who === item.who && prev.color === item.color && Date.now() - prev.at < 2500) return;
    memory.unshift(item);
    memory = memory.slice(0, MEMORY_MAX);
    saveMemory();
    renderMemory();
  }

  function renderMemory() {
    els.memoryList.innerHTML = "";
    if (!memory.length) {
      const empty = document.createElement("div");
      empty.className = "memory-empty";
      empty.textContent = "No local memory yet.";
      els.memoryList.appendChild(empty);
      return;
    }
    memory.slice(0, 12).forEach((item) => {
      const row = document.createElement("div");
      row.className = "memory-item";

      const dot = document.createElement("span");
      dot.className = "memory-dot";
      dot.style.background = item.color;

      const name = document.createElement("span");
      name.className = "memory-name";
      name.textContent = memoryLabel(item);

      const when = document.createElement("span");
      when.className = "memory-when";
      when.textContent = formatAge(Date.now() - item.at);

      row.append(dot, name, when);
      els.memoryList.appendChild(row);
    });
  }

  function memoryLabel(item) {
    const who = item.who === "them" ? "Them" : "You";
    if (item.type === "seen") return who + " saw it";
    if (item.type === "play") return who + " played";
    if (item.type === "ink") return who + " drew";
    return who + " set " + (item.label || item.color);
  }

  function cacheKey() {
    return "scope-signal:state:" + roomId;
  }

  function legendKey() {
    return "scope-signal:legend:" + roomId;
  }

  function memoryKey() {
    return "scope-signal:memory:" + roomId;
  }

  function getRoomSecret() {
    const hash = location.hash.replace(/^#/, "");
    let secret = "";
    if (hash) {
      const params = new URLSearchParams(hash);
      secret = params.get("room") || params.get("r") || "";
      if (!secret && hash.indexOf("=") === -1) secret = decodeURIComponent(hash);
    }
    if (!secret) {
      secret = randomSecret();
      const url = new URL(location.href);
      url.hash = "room=" + encodeURIComponent(secret);
      history.replaceState(null, "", url.href);
    }
    return secret.trim();
  }

  function roomUrl() {
    const url = new URL(location.href);
    url.hash = "room=" + encodeURIComponent(roomSecret);
    return url.href;
  }

  function randomSecret() {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    return b64urlEncode(bytes);
  }

  function getOrCreateDeviceId() {
    const key = "scope-signal:device";
    let id = localStorage.getItem(key);
    if (!id) {
      id = randomSecret() + randomSecret().slice(0, 6);
      localStorage.setItem(key, id);
    }
    return id;
  }

  async function sha256(text) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  }

  function b64urlEncode(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function b64urlDecode(text) {
    let value = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    while (value.length % 4) value += "=";
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function validHex(value) {
    const str = String(value || "").trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(str)) return str;
    if (/^#[0-9a-f]{3}$/.test(str)) {
      return "#" + str.slice(1).split("").map((ch) => ch + ch).join("");
    }
    return "";
  }

  function hexToRgb(value) {
    const hex = validHex(value) || DEFAULT_BG;
    return {
      r: parseInt(hex.slice(1, 3), 16),
      g: parseInt(hex.slice(3, 5), 16),
      b: parseInt(hex.slice(5, 7), 16)
    };
  }

  function sameColor(a, b) {
    return validHex(a) === validHex(b);
  }

  function luminance(color) {
    const hex = validHex(color) || DEFAULT_BG;
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) =>
      v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
    );
    return (0.2126 * rgb[0]) + (0.7152 * rgb[1]) + (0.0722 * rgb[2]);
  }

  function formatAge(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 8) return "now";
    if (sec < 60) return sec + "s ago";
    const min = Math.floor(sec / 60);
    if (min < 60) return min + "m ago";
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + "h ago";
    return Math.floor(hr / 24) + "d ago";
  }

  function timezoneName() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (_) {
      return "";
    }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampInt(value, min, max, fallback) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return fallback;
    return clamp(number, min, max);
  }

  function stateFingerprint(value) {
    return JSON.stringify({
      bg: value.bg,
      clearAt: value.clearAt || 0,
      deleted: (value.deleted || []).map((item) => [item.id, item.t]),
      strokes: (value.strokes || []).map((stroke) => [stroke.id, stroke.c, stroke.w, stroke.t, stroke.m || 0, stroke.p.length])
    });
  }

  function structuredCloneSafe(value) {
    if (typeof structuredClone === "function") return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }
})();
