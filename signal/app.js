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
  const PHYSICS_MATERIALS = {
    rubber: { label: "Rubber", density: 0.7, restitution: 0.92, friction: 0.86, frictionAir: 0.03 },
    wood: { label: "Wood", density: 1, restitution: 0.24, friction: 0.72, frictionAir: 0.015 },
    stone: { label: "Stone", density: 1.7, restitution: 0.08, friction: 0.94, frictionAir: 0.01 },
    glass: { label: "Glass", density: 0.9, restitution: 0.16, friction: 0.42, frictionAir: 0.012 },
    feather: { label: "Feather", density: 0.18, restitution: 0.36, friction: 0.18, frictionAir: 0.08 },
    steel: { label: "Steel", density: 2.4, restitution: 0.05, friction: 0.22, frictionAir: 0.008 }
  };
  const PHYSICS_LIVE_MS = 80;       // live transform-stream cadence for moving owned bodies
  const PHYSICS_SETTLE_MS = 1100;   // low-rate retained snapshot cadence while bodies move
  const PHYSICS_MOVE_EPS = 0.12;    // speed below this counts as "at rest"
  const THROW_SCALE = 0.16;         // pixels-of-pull-back -> launch velocity
  const THROW_CAP = 28;             // max launch speed (capped to limit tunneling through thin blocks)

  const $ = (selector) => document.querySelector(selector);
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const els = {
    surface: $("#surface"),
    timeGlow: $("#timeGlow"),
    freshnessAura: $("#freshnessAura"),
    nightShade: $("#nightShade"),
    canvas: $("#inkCanvas"),
    physicsCanvas: $("#physicsCanvas"),
    theme: $("#themeColor"),
    ambientPanel: $("#ambientPanel"),
    protocolName: $("#protocolName"),
    freshnessText: $("#freshnessText"),
    partnerText: $("#partnerText"),
    remoteTimeText: $("#remoteTimeText"),
    physicsPanel: $("#physicsPanel"),
    physicsHostText: $("#physicsHostText"),
    physicsState: $("#physicsState"),
    palette: $("#palette"),
    tray: $("#tray"),
    statusDot: $("#statusDot"),
    statusText: $("#statusText"),
    statusExtra: $("#statusExtra"),
    pulse: $("#pulse"),
    seenRipple: $("#seenRipple"),
    seenButton: $("#seenButton"),
    drawToggle: $("#drawToggle"),
    physicsToggle: $("#physicsToggle"),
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
    newRoom: $("#newRoom"),
    handTool: $("#handTool"),
    throwTool: $("#throwTool"),
    blobTool: $("#blobTool"),
    boxTool: $("#boxTool"),
    circleTool: $("#circleTool"),
    stickButton: $("#stickButton"),
    castleButton: $("#castleButton"),
    resetPhysics: $("#resetPhysics"),
    physicsMaterials: $("#physicsMaterials"),
    gravitySlider: $("#gravitySlider"),
    hardnessSlider: $("#hardnessSlider"),
    weightSlider: $("#weightSlider")
  };

  let ctx = null;
  let physicsCtx = null;
  let physicsEngine = null;
  let physicsWorld = null;
  let physicsWalls = [];
  let physicsBodiesById = new Map();
  let physicsConstraintsById = new Map();
  let physicsPreview = null;
  let physicsDrag = null;
  let physicsLastFrame = performance.now();
  let physicsPublishTimer = 0;
  let physicsLastPublish = 0;
  let physicsLastLive = 0;
  let physicsLastSettle = 0;
  let physicsWasMoving = false;
  let castleCount = 0;
  let applyingRemotePhysics = false;
  let physicsViewW = 0;
  let physicsViewH = 0;
  let resizeRafId = 0;
  let resizeSettleTimer = 0;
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
  let inkColor = validHex(localStorage.getItem("scope-signal:ink")) || "#ffffff";
  let brushSize = clampInt(localStorage.getItem("scope-signal:brush"), 2, 22, 8);
  let physicsTool = localStorage.getItem("scope-signal:physics-tool") || "throw";
  let physicsMaterial = localStorage.getItem("scope-signal:physics-material") || "wood";
  let physicsGravity = numberOr(localStorage.getItem("scope-signal:physics-gravity"), 1, 0, 2);
  let physicsHardness = numberOr(localStorage.getItem("scope-signal:physics-hardness"), 0.72, 0, 1);
  let physicsWeight = numberOr(localStorage.getItem("scope-signal:physics-weight"), 1, 0.25, 3);
  let physicsPointerId = null;
  const deviceId = getOrCreateDeviceId();

  let state = {
    v: 1,
    bg: DEFAULT_BG,
    strokes: [],
    deleted: [],
    clearAt: 0,
    updatedAt: 0,
    seq: 0,
    origin: "",
    physics: defaultPhysicsState()
  };
  let legend = DEFAULT_LEGEND.slice();
  let memory = [];
  let animationFrame = 0;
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
    physicsCtx = els.physicsCanvas.getContext("2d", { alpha: true });
    els.inkColor.value = inkColor;
    els.brushSize.value = String(brushSize);
    els.roomLink.value = roomUrl();
    els.gravitySlider.value = String(physicsGravity);
    els.hardnessSlider.value = String(physicsHardness);
    els.weightSlider.value = String(physicsWeight);

    bindUi();
    setMode(mode);
    setShelfMode(shelfMode);
    resizeCanvas();
    applyVisualState(false);
    renderLegend();
    renderPhysicsMaterials();
    renderLegendEditor();
    renderMemory();
    initPhysicsWorld();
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
      physics: () => structuredCloneSafe(state.physics),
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
      physicsTool: (tool) => {
        setPhysicsTool(tool);
        return physicsTool;
      },
      drawStroke: (points, color) => {
        const stroke = makeStroke(color || inkColor, brushSize);
        stroke.p = (points || [[0.18, 0.24], [0.34, 0.38], [0.52, 0.28], [0.76, 0.62]])
          .map((pt) => [Math.round(clamp(Number(pt[0]), 0, 1) * 10000), Math.round(clamp(Number(pt[1]), 0, 1) * 10000)]);
        state.strokes.push(stroke);
        markLocalChange(true);
        return stroke.id;
      },
      spawnStick: () => {
        spawnStickFigure();
        return structuredCloneSafe(state.physics);
      },
      castle: () => {
        spawnCastle();
        return state.physics.bodies.length;
      },
      throwBall: (fromX, fromY, pullX, pullY) => {
        const rect = els.physicsCanvas.getBoundingClientRect();
        const start = { x: fromX != null ? fromX : rect.width * 0.5, y: fromY != null ? fromY : rect.height * 0.7 };
        const current = { x: start.x - (pullX != null ? pullX : 120), y: start.y - (pullY != null ? pullY : 90) };
        launchThrow({ tool: "throw", start, current });
        return state.physics.bodies.length;
      },
      clear: () => {
        clearInk();
        return structuredCloneSafe(state);
      }
    };
  }

  function bindUi() {
    window.addEventListener("resize", scheduleResize);
    window.addEventListener("orientationchange", () => scheduleResize(true));
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", scheduleResize);
      window.visualViewport.addEventListener("scroll", scheduleResize);
    }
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
    els.physicsCanvas.addEventListener("pointerdown", onPhysicsPointerDown);
    els.physicsCanvas.addEventListener("pointermove", onPhysicsPointerMove);
    els.physicsCanvas.addEventListener("pointerup", onPhysicsPointerUp);
    els.physicsCanvas.addEventListener("pointercancel", onPhysicsPointerUp);
    els.physicsCanvas.addEventListener("pointerleave", onPhysicsPointerUp);

    els.drawToggle.addEventListener("click", () => setMode(mode === "draw" ? "color" : "draw"));
    els.physicsToggle.addEventListener("click", () => setMode(mode === "physics" ? "color" : "physics"));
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
    els.handTool.addEventListener("click", () => setPhysicsTool("hand"));
    els.throwTool.addEventListener("click", () => setPhysicsTool("throw"));
    els.blobTool.addEventListener("click", () => setPhysicsTool("blob"));
    els.boxTool.addEventListener("click", () => setPhysicsTool("box"));
    els.circleTool.addEventListener("click", () => setPhysicsTool("circle"));
    els.stickButton.addEventListener("click", spawnStickFigure);
    els.castleButton.addEventListener("click", spawnCastle);
    els.resetPhysics.addEventListener("click", resetPhysicsWorld);
    els.gravitySlider.addEventListener("input", () => {
      physicsGravity = numberOr(els.gravitySlider.value, 1, 0, 2);
      localStorage.setItem("scope-signal:physics-gravity", String(physicsGravity));
      updatePhysicsGravity();
      updatePhysicsUi();
      markPhysicsChange(true);
    });
    els.hardnessSlider.addEventListener("input", () => {
      physicsHardness = numberOr(els.hardnessSlider.value, 0.72, 0, 1);
      localStorage.setItem("scope-signal:physics-hardness", String(physicsHardness));
      updatePhysicsUi();
    });
    els.weightSlider.addEventListener("input", () => {
      physicsWeight = numberOr(els.weightSlider.value, 1, 0.25, 3);
      localStorage.setItem("scope-signal:physics-weight", String(physicsWeight));
      updatePhysicsUi();
    });
  }

  async function onBusStateMessage(event) {
    try {
      const incoming = normalizeState(await decryptState(event.detail.payload));
      const before = stateFingerprint(state);
      const beforeBg = state.bg;
      const beforeStrokeCount = state.strokes.length;
      const beforePhysics = fingerprintPhysicsState(state.physics);
      const merged = mergeStates(state, incoming);
      const after = stateFingerprint(merged);
      if (before === after) return;

      const remoteOrigin = incoming.origin && incoming.origin !== deviceId;
      const shouldRepublishMerge = remoteOrigin && after !== stateFingerprint(incoming);
      state = merged;
      if (fingerprintPhysicsState(state.physics) !== beforePhysics) {
        if (state.physics.gravity !== physicsGravity) {
          physicsGravity = state.physics.gravity;
          els.gravitySlider.value = String(physicsGravity);
          updatePhysicsGravity();
        }
        reconcileRemoteBodies(state.physics.bodies);
        reconcileRemoteConstraints(state.physics.constraints);
        updatePhysicsUi();
      }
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
      if (!message || message.origin === deviceId) return;
      if (message.type === "phys") {
        applyLivePhysics(message);
        return;
      }
      if (seenEvents.has(message.id)) return;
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
        kickPhysicsWorld(0.08);
        recordMemory("seen", state.bg, "them");
        updateAmbientUi();
      }
      if (message.type === "play") {
        kickPhysicsWorld(0.18);
        recordMemory("play", state.bg, "them");
        updateAmbientUi();
      }
    } catch (err) {
      console.warn("Dropped unreadable signal event", err);
    }
  }

  function onBusStatus(event) {
    const previousRelays = connectedRelays;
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
    if (connectedRelays > previousRelays && state.updatedAt) schedulePublish(false);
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
    kickPhysicsWorld(0.08);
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
    kickPhysicsWorld(0.18);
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

  function onPhysicsPointerDown(event) {
    if (mode !== "physics") return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    physicsPointerId = event.pointerId;
    els.physicsCanvas.setPointerCapture(event.pointerId);
    const point = physicsPointFromEvent(event);
    if (!point) return;
    if (physicsTool === "hand") {
      beginPhysicsDrag(point);
      return;
    }
    physicsPreview = {
      tool: physicsTool,
      start: point,
      current: point,
      points: [point]
    };
    updatePhysicsUi();
  }

  function onPhysicsPointerMove(event) {
    if (physicsPointerId !== event.pointerId) return;
    event.preventDefault();
    const point = physicsPointFromEvent(event);
    if (!point) return;
    if (physicsDrag) {
      physicsDrag.target = point;
      Matter.Body.setPosition(physicsDrag.handle, point);
      Matter.Body.setVelocity(physicsDrag.handle, { x: 0, y: 0 });
      physicsDrag.dirty = true;
      return;
    }
    if (physicsPreview) {
      physicsPreview.current = point;
      physicsPreview.points.push(point);
      if (physicsPreview.points.length > 80) physicsPreview.points.shift();
      return;
    }
  }

  function onPhysicsPointerUp(event) {
    if (physicsPointerId !== event.pointerId) return;
    event.preventDefault();
    const point = physicsPointFromEvent(event);
    if (physicsDrag) {
      finishPhysicsDrag(point);
    } else if (physicsPreview) {
      physicsPreview.current = point || physicsPreview.current;
      if (physicsPreview.tool === "throw") launchThrow(physicsPreview);
      else commitPhysicsPreview();
    }
    try { els.physicsCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
    physicsPreview = null;
    physicsPointerId = null;
    updatePhysicsUi();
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
      m: 0,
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

  function markPhysicsChange(immediate) {
    state.physics = capturePhysicsSnapshot();
    state.physics.updatedAt = Date.now();
    state.physics.seq = (Number(state.physics.seq) || 0) + 1;
    state.physics.origin = deviceId;
    touchState();
    saveCachedState();
    applyVisualState(false);
    schedulePublish(immediate);
    physicsLastPublish = Date.now();
  }

  function schedulePhysicsPublish(immediate) {
    if (immediate) {
      if (physicsPublishTimer) clearTimeout(physicsPublishTimer);
      physicsPublishTimer = 0;
      markPhysicsChange(true);
      return;
    }
    if (physicsPublishTimer) return;
    physicsPublishTimer = window.setTimeout(() => {
      physicsPublishTimer = 0;
      markPhysicsChange(false);
    }, 220);
  }

  function initPhysicsWorld() {
    if (!window.Matter) {
      if (els.physicsState) els.physicsState.textContent = "Physics library did not load.";
      return;
    }
    physicsEngine = Matter.Engine.create({ enableSleeping: true });
    physicsWorld = physicsEngine.world;
    updatePhysicsGravity();
    resizePhysicsWorld(els.surface.clientWidth || innerWidth, els.surface.clientHeight || innerHeight);
    rebuildPhysicsWorldFromState();
  }

  function updatePhysicsGravity() {
    if (!physicsEngine) return;
    physicsEngine.gravity.x = 0;
    physicsEngine.gravity.y = physicsGravity;
    state.physics.gravity = physicsGravity;
  }

  function resizePhysicsWorld(width, height) {
    if (!physicsWorld || !window.Matter) return;
    if (physicsWalls.length) Matter.World.remove(physicsWorld, physicsWalls);
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const pad = 80;
    physicsWalls = [
      Matter.Bodies.rectangle(w / 2, h + pad / 2, w + pad * 2, pad, { isStatic: true, label: "floor" }),
      Matter.Bodies.rectangle(-pad / 2, h / 2, pad, h + pad * 2, { isStatic: true, label: "left-wall" }),
      Matter.Bodies.rectangle(w + pad / 2, h / 2, pad, h + pad * 2, { isStatic: true, label: "right-wall" }),
      Matter.Bodies.rectangle(w / 2, -pad / 2, w + pad * 2, pad, { isStatic: true, label: "ceiling" })
    ];
    physicsWalls.forEach((wall) => {
      wall.plugin = { ...wall.plugin, signalWall: true };
      wall.render.visible = false;
    });
    Matter.World.add(physicsWorld, physicsWalls);
  }

  function rebuildPhysicsWorldFromState() {
    if (!physicsWorld || !window.Matter) return;
    applyingRemotePhysics = true;
    const currentBodies = Matter.Composite.allBodies(physicsWorld).filter((body) => body.plugin && body.plugin.signalBody);
    const currentConstraints = Matter.Composite.allConstraints(physicsWorld).filter((constraint) => constraint.plugin && constraint.plugin.signalConstraint);
    if (currentConstraints.length) Matter.World.remove(physicsWorld, currentConstraints);
    if (currentBodies.length) Matter.World.remove(physicsWorld, currentBodies);
    physicsBodiesById = new Map();
    physicsConstraintsById = new Map();
    updatePhysicsGravity();
    state.physics.bodies.forEach((bodyState) => {
      const body = createMatterBody(bodyState);
      if (!body) return;
      physicsBodiesById.set(bodyState.id, body);
      Matter.World.add(physicsWorld, body);
    });
    state.physics.constraints.forEach((constraintState) => {
      const constraint = createMatterConstraint(constraintState);
      if (!constraint) return;
      physicsConstraintsById.set(constraintState.id, constraint);
      Matter.World.add(physicsWorld, constraint);
    });
    applyingRemotePhysics = false;
    updatePhysicsUi();
  }

  function createMatterBody(bodyState) {
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const x = denormX(bodyState.x, width);
    const y = denormY(bodyState.y, height);
    const options = {
      label: bodyState.label || bodyState.kind,
      angle: bodyState.angle || 0,
      density: Math.max(0.00005, Number(bodyState.density) || 0.001),
      restitution: bodyState.restitution,
      friction: bodyState.friction,
      frictionAir: bodyState.frictionAir,
      isStatic: bodyState.isStatic,
      render: { fillStyle: bodyState.color }
    };
    let body = null;
    if (bodyState.kind === "circle") {
      body = Matter.Bodies.circle(x, y, Math.max(6, denormScale(bodyState.r, width, height)), options);
    } else if (bodyState.kind === "blob" && bodyState.points.length >= 3) {
      const vertices = bodyState.points.map((pt) => ({ x: denormX(pt[0], width), y: denormY(pt[1], height) }));
      const hull = Matter.Vertices.hull(vertices);
      body = Matter.Bodies.fromVertices(x, y, [hull], options, true);
      if (!body) body = Matter.Bodies.rectangle(x, y, Math.max(10, denormX(bodyState.w, width)), Math.max(10, denormY(bodyState.h, height)), options);
    } else {
      body = Matter.Bodies.rectangle(x, y, Math.max(8, denormX(bodyState.w, width)), Math.max(8, denormY(bodyState.h, height)), options);
    }
    if (!body) return null;
    body.plugin = { ...body.plugin, signalBody: structuredCloneSafe(bodyState), signalId: bodyState.id };
    Matter.Body.setVelocity(body, { x: bodyState.vx || 0, y: bodyState.vy || 0 });
    Matter.Body.setAngularVelocity(body, bodyState.av || 0);
    return body;
  }

  function createMatterConstraint(constraintState) {
    const bodyA = physicsBodiesById.get(constraintState.bodyA);
    const bodyB = physicsBodiesById.get(constraintState.bodyB);
    if (!bodyA || !bodyB) return null;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const scale = Math.max(rect.width || 1, rect.height || 1) / 10000;
    const constraint = Matter.Constraint.create({
      bodyA,
      bodyB,
      pointA: { x: (constraintState.pointA[0] || 0) * scale, y: (constraintState.pointA[1] || 0) * scale },
      pointB: { x: (constraintState.pointB[0] || 0) * scale, y: (constraintState.pointB[1] || 0) * scale },
      length: constraintState.length * scale,
      stiffness: constraintState.stiffness,
      damping: constraintState.damping
    });
    constraint.plugin = { ...constraint.plugin, signalConstraint: structuredCloneSafe(constraintState), signalId: constraintState.id };
    return constraint;
  }

  function capturePhysicsSnapshot() {
    if (!physicsWorld || !window.Matter) return normalizePhysicsState(state.physics);
    syncPhysicsBodiesFromEngine();
    return normalizePhysicsState({
      ...state.physics,
      gravity: physicsGravity,
      bodies: Array.from(physicsBodiesById.values()).map(serializePhysicsBody).filter(Boolean),
      constraints: Array.from(physicsConstraintsById.values()).map(serializePhysicsConstraint).filter(Boolean)
    });
  }

  function syncPhysicsBodiesFromEngine() {
    if (!physicsWorld || applyingRemotePhysics) return;
    const bodies = [];
    physicsBodiesById.forEach((body) => {
      const serialized = serializePhysicsBody(body);
      if (serialized) bodies.push(serialized);
    });
    state.physics.bodies = bodies;
  }

  function serializePhysicsBody(body) {
    const meta = body.plugin && body.plugin.signalBody;
    if (!meta) return null;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    return normalizePhysicsBody({
      ...meta,
      x: normX(body.position.x, width),
      y: normY(body.position.y, height),
      angle: body.angle,
      vx: roundNumber(body.velocity.x, 3),
      vy: roundNumber(body.velocity.y, 3),
      av: roundNumber(body.angularVelocity, 4)
    });
  }

  function serializePhysicsConstraint(constraint) {
    const meta = constraint.plugin && constraint.plugin.signalConstraint;
    return meta ? normalizePhysicsConstraint(meta) : null;
  }

  function shouldPublishPhysicsSnapshot() {
    if (!physicsWorld || mode !== "physics" || !physicsBodiesById.size) return false;
    if (Date.now() - physicsLastPublish < 1200) return false;
    let active = false;
    physicsBodiesById.forEach((body) => {
      if (active) return;
      const v = Math.abs(body.velocity.x) + Math.abs(body.velocity.y) + Math.abs(body.angularVelocity * 8);
      active = v > 0.35;
    });
    return active;
  }

  function physicsPointFromEvent(event) {
    const rect = els.physicsCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clamp(event.clientX - rect.left, 0, rect.width),
      y: clamp(event.clientY - rect.top, 0, rect.height)
    };
  }

  function beginPhysicsDrag(point) {
    if (!physicsWorld || !window.Matter) return;
    const bodies = Matter.Query.point(Array.from(physicsBodiesById.values()), point);
    const body = bodies[bodies.length - 1];
    if (!body) return;
    const handle = Matter.Bodies.circle(point.x, point.y, 8, { isStatic: true, collisionFilter: { mask: 0 } });
    const constraint = Matter.Constraint.create({
      bodyA: handle,
      bodyB: body,
      pointB: { x: point.x - body.position.x, y: point.y - body.position.y },
      length: 0,
      stiffness: clamp(0.18 + physicsHardness * 0.74, 0.18, 0.92),
      damping: 0.08
    });
    physicsDrag = { body, handle, constraint, target: point, dirty: false };
    Matter.World.add(physicsWorld, [handle, constraint]);
    els.surface.classList.add("dragging");
  }

  function finishPhysicsDrag() {
    if (physicsWorld && physicsDrag) Matter.World.remove(physicsWorld, [physicsDrag.constraint, physicsDrag.handle]);
    const dirty = Boolean(physicsDrag && physicsDrag.dirty);
    physicsDrag = null;
    els.surface.classList.remove("dragging");
    if (dirty) schedulePhysicsPublish(true);
  }

  function commitPhysicsPreview() {
    if (!physicsPreview || !physicsWorld || !window.Matter) return;
    const bodyState = physicsBodyFromPreview(physicsPreview);
    if (!bodyState) return;
    const body = createMatterBody(bodyState);
    if (!body) return;
    physicsBodiesById.set(bodyState.id, body);
    Matter.World.add(physicsWorld, body);
    state.physics.bodies.push(bodyState);
    state.physics.bodies = state.physics.bodies.slice(-96);
    schedulePhysicsPublish(true);
  }

  function physicsBodyFromPreview(preview) {
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const start = preview.start;
    const current = preview.current || start;
    const bounds = {
      minX: Math.min(start.x, current.x),
      maxX: Math.max(start.x, current.x),
      minY: Math.min(start.y, current.y),
      maxY: Math.max(start.y, current.y)
    };
    const material = PHYSICS_MATERIALS[physicsMaterial] || PHYSICS_MATERIALS.wood;
    const base = {
      id: eventId("body"),
      kind: preview.tool,
      owner: deviceId,
      material: physicsMaterial,
      color: materialColor(physicsMaterial),
      x: normX((bounds.minX + bounds.maxX) / 2, width),
      y: normY((bounds.minY + bounds.maxY) / 2, height),
      angle: 0,
      density: roundNumber(0.001 * material.density * physicsWeight, 5),
      restitution: roundNumber(clamp(material.restitution + (1 - physicsHardness) * 0.22, 0, 1), 3),
      friction: material.friction,
      frictionAir: material.frictionAir,
      isStatic: false,
      group: "",
      label: material.label
    };
    if (preview.tool === "circle") {
      const radius = Math.max(14, distance(start, current) || 30);
      return normalizePhysicsBody({ ...base, kind: "circle", r: normScale(radius, width, height), w: normX(radius * 2, width), h: normY(radius * 2, height), points: [] });
    }
    if (preview.tool === "box") {
      const w = Math.max(24, bounds.maxX - bounds.minX);
      const h = Math.max(24, bounds.maxY - bounds.minY);
      return normalizePhysicsBody({ ...base, kind: "box", w: normX(w, width), h: normY(h, height), r: 0, points: [] });
    }
    const points = simplifyPreviewPoints(preview.points, width, height);
    if (points.length < 3) {
      return normalizePhysicsBody({ ...base, kind: "circle", r: normScale(28, width, height), w: normX(56, width), h: normY(56, height), points: [] });
    }
    const xs = points.map((pt) => pt[0]);
    const ys = points.map((pt) => pt[1]);
    return normalizePhysicsBody({
      ...base,
      kind: "blob",
      x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2),
      y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2),
      w: Math.max(1, Math.max(...xs) - Math.min(...xs)),
      h: Math.max(1, Math.max(...ys) - Math.min(...ys)),
      r: 0,
      points
    });
  }

  function simplifyPreviewPoints(points, width, height) {
    const normalized = (points || []).map((point) => [normX(point.x, width), normY(point.y, height)]);
    const step = Math.max(1, Math.ceil(normalized.length / 24));
    return normalized.filter((_, index) => index % step === 0).slice(0, 28);
  }

  function spawnStickFigure() {
    if (!physicsWorld || !window.Matter) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const cx = width * (0.36 + Math.random() * 0.28);
    const cy = height * 0.24;
    const group = eventId("stick");
    const parts = [
      { key: "head", kind: "circle", x: cx, y: cy - 34, r: 16, w: 32, h: 32 },
      { key: "torso", kind: "box", x: cx, y: cy, w: 18, h: 58 },
      { key: "armL", kind: "box", x: cx - 30, y: cy - 4, w: 46, h: 10, angle: -0.45 },
      { key: "armR", kind: "box", x: cx + 30, y: cy - 4, w: 46, h: 10, angle: 0.45 },
      { key: "legL", kind: "box", x: cx - 15, y: cy + 45, w: 12, h: 54, angle: 0.28 },
      { key: "legR", kind: "box", x: cx + 15, y: cy + 45, w: 12, h: 54, angle: -0.28 }
    ];
    const created = new Map();
    parts.forEach((part) => {
      const bodyState = normalizePhysicsBody({
        id: group + "-" + part.key,
        kind: part.kind,
        owner: deviceId,
        material: "rubber",
        color: part.key === "head" ? "#f8fafc" : "#c7ff46",
        x: normX(part.x, width),
        y: normY(part.y, height),
        angle: part.angle || 0,
        w: normX(part.w, width),
        h: normY(part.h, height),
        r: normScale(part.r || 8, width, height),
        density: 0.0011,
        restitution: 0.62,
        friction: 0.8,
        frictionAir: 0.02,
        group,
        label: "stick",
        points: []
      });
      const body = createMatterBody(bodyState);
      if (!body) return;
      created.set(part.key, body);
      physicsBodiesById.set(bodyState.id, body);
      state.physics.bodies.push(bodyState);
      Matter.World.add(physicsWorld, body);
    });
    [
      ["head", "torso", 28],
      ["armL", "torso", 24],
      ["armR", "torso", 24],
      ["legL", "torso", 36],
      ["legR", "torso", 36]
    ].forEach(([a, b, length]) => addPhysicsConstraint(group, created.get(a), created.get(b), length));
    state.physics.bodies = state.physics.bodies.slice(-96);
    state.physics.constraints = state.physics.constraints.slice(-128);
    schedulePhysicsPublish(true);
  }

  function addPhysicsConstraint(group, bodyA, bodyB, length) {
    if (!bodyA || !bodyB || !physicsWorld) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const scale = 10000 / Math.max(rect.width || 1, rect.height || 1);
    const constraintState = normalizePhysicsConstraint({
      id: group + "-c-" + physicsConstraintsById.size,
      owner: deviceId,
      bodyA: bodyA.plugin.signalId,
      bodyB: bodyB.plugin.signalId,
      length: length * scale,
      stiffness: clamp(0.48 + physicsHardness * 0.36, 0.35, 0.9),
      damping: 0.12,
      pointA: [0, 0],
      pointB: [0, 0]
    });
    const constraint = createMatterConstraint(constraintState);
    if (!constraint) return;
    physicsConstraintsById.set(constraintState.id, constraint);
    state.physics.constraints.push(constraintState);
    Matter.World.add(physicsWorld, constraint);
  }

  function resetPhysicsWorld() {
    state.physics = defaultPhysicsState();
    state.physics.gravity = physicsGravity;
    rebuildPhysicsWorldFromState();
    markPhysicsChange(true);
  }

  function kickPhysicsWorld(force) {
    if (!physicsWorld || !physicsBodiesById.size) return;
    physicsBodiesById.forEach((body) => {
      Matter.Body.applyForce(body, body.position, {
        x: (Math.random() - 0.5) * force,
        y: -Math.random() * force
      });
    });
    schedulePhysicsPublish(false);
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
      origin: String((input && input.origin) || ""),
      physics: normalizePhysicsState(input && input.physics)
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

  function defaultPhysicsState() {
    return {
      v: 1,
      gravity: 1,
      bodies: [],
      constraints: [],
      updatedAt: 0,
      seq: 0,
      origin: ""
    };
  }

  function normalizePhysicsState(input) {
    const out = defaultPhysicsState();
    if (!input || typeof input !== "object") return out;
    out.gravity = numberOr(input.gravity, 1, 0, 2);
    out.updatedAt = Math.max(0, Number(input.updatedAt) || 0);
    out.seq = Math.max(0, Number(input.seq) || 0);
    out.origin = String(input.origin || "");
    out.bodies = Array.isArray(input.bodies) ? input.bodies.map(normalizePhysicsBody).filter(Boolean).slice(-96) : [];
    out.constraints = Array.isArray(input.constraints) ? input.constraints.map(normalizePhysicsConstraint).filter(Boolean).slice(-128) : [];
    return out;
  }

  function normalizePhysicsBody(body) {
    if (!body || typeof body.id !== "string") return null;
    const material = validPhysicsMaterial(body.material);
    const points = normalizePhysicsPoints(body.points);
    return {
      id: body.id.slice(0, 80),
      owner: String(body.owner || "").slice(0, 80),
      kind: ["blob", "box", "circle", "stick", "wall"].includes(String(body.kind)) ? String(body.kind) : "blob",
      material,
      color: validHex(body.color) || materialColor(material),
      x: clampInt(body.x, 0, 10000, 5000),
      y: clampInt(body.y, 0, 10000, 5000),
      angle: Number.isFinite(Number(body.angle)) ? Number(body.angle) : 0,
      w: clampInt(body.w, 1, 20000, 1200),
      h: clampInt(body.h, 1, 20000, 1200),
      r: clampInt(body.r, 1, 10000, 400),
      vx: Number.isFinite(Number(body.vx)) ? Number(body.vx) : 0,
      vy: Number.isFinite(Number(body.vy)) ? Number(body.vy) : 0,
      av: Number.isFinite(Number(body.av)) ? Number(body.av) : 0,
      density: clamp(Number(body.density) || 0.001, 0.00005, 0.02),
      restitution: clamp(Number(body.restitution) || 0.2, 0, 1),
      friction: clamp(Number(body.friction) || 0.5, 0, 2),
      frictionAir: clamp(Number(body.frictionAir) || 0.01, 0, 1),
      isStatic: Boolean(body.isStatic),
      group: String(body.group || ""),
      label: String(body.label || "").slice(0, 48),
      points
    };
  }

  function normalizePhysicsConstraint(constraint) {
    if (!constraint || typeof constraint.id !== "string") return null;
    return {
      id: constraint.id.slice(0, 80),
      owner: String(constraint.owner || "").slice(0, 80),
      bodyA: String(constraint.bodyA || "").slice(0, 80),
      bodyB: String(constraint.bodyB || "").slice(0, 80),
      length: clamp(Number(constraint.length) || 0, 0, 10000),
      stiffness: clamp(Number(constraint.stiffness) || 0.7, 0, 1),
      damping: clamp(Number(constraint.damping) || 0.1, 0, 1),
      pointA: normalizePhysicsAnchor(constraint.pointA),
      pointB: normalizePhysicsAnchor(constraint.pointB)
    };
  }

  function normalizePhysicsAnchor(anchor) {
    if (!Array.isArray(anchor) || anchor.length < 2) return [0, 0];
    return [clampInt(anchor[0], -5000, 5000, 0), clampInt(anchor[1], -5000, 5000, 0)];
  }

  function normalizePhysicsPoints(points) {
    if (!Array.isArray(points)) return [];
    const out = [];
    points.forEach((pt) => {
      if (!Array.isArray(pt) || pt.length < 2) return;
      out.push([clampInt(pt[0], 0, 10000, 0), clampInt(pt[1], 0, 10000, 0)]);
    });
    return out.slice(-120);
  }

  function validPhysicsMaterial(value) {
    return PHYSICS_MATERIALS[String(value || "").toLowerCase()] ? String(value).toLowerCase() : "wood";
  }

  function materialColor(name) {
    const map = {
      rubber: "#c7ff46",
      wood: "#d4a373",
      stone: "#9ca3af",
      glass: "#89d3ff",
      feather: "#f8fafc",
      steel: "#dbe4ee"
    };
    return map[validPhysicsMaterial(name)] || "#d4a373";
  }

  function fingerprintPhysicsState(physics) {
    const value = normalizePhysicsState(physics);
    return JSON.stringify({
      g: value.gravity,
      b: value.bodies.map((body) => [
        body.id,
        body.kind,
        body.material,
        body.color,
        body.x,
        body.y,
        body.angle,
        body.w,
        body.h,
        body.r,
        body.vx,
        body.vy,
        body.av,
        body.isStatic ? 1 : 0,
        body.points.length
      ]),
      c: value.constraints.map((constraint) => [
        constraint.id,
        constraint.bodyA,
        constraint.bodyB,
        constraint.length,
        constraint.stiffness,
        constraint.damping
      ])
    });
  }

  // Ownership-aware physics merge: keep the bodies I own (I am authoritative for
  // them), adopt the bodies the partner owns. No winner-takes-all clobbering.
  function mergePhysics(localPhysics, incomingPhysics) {
    const local = normalizePhysicsState(localPhysics);
    const incoming = normalizePhysicsState(incomingPhysics);
    const newer = incoming.updatedAt >= local.updatedAt ? incoming : local;
    const mineBodies = local.bodies.filter((b) => b.owner === deviceId);
    const theirBodies = incoming.bodies.filter((b) => b.owner !== deviceId);
    const mineConstraints = local.constraints.filter((c) => c.owner === deviceId);
    const theirConstraints = incoming.constraints.filter((c) => c.owner !== deviceId);
    return normalizePhysicsState({
      v: 1,
      gravity: newer.gravity,
      bodies: mineBodies.concat(theirBodies).slice(-96),
      constraints: mineConstraints.concat(theirConstraints).slice(-128),
      updatedAt: Math.max(local.updatedAt, incoming.updatedAt),
      seq: Math.max(local.seq, incoming.seq),
      origin: newer.origin
    });
  }

  // Reconcile the live engine toward a remote snapshot WITHOUT rebuilding the
  // world. Bodies I own are never touched. Remote bodies are created, nudged, or
  // removed in place so motion stays continuous.
  function reconcileRemoteBodies(desiredBodies) {
    if (!physicsWorld || !window.Matter) return;
    applyingRemotePhysics = true;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const desired = new Map();
    (desiredBodies || []).forEach((meta) => {
      if (meta && meta.owner !== deviceId) desired.set(meta.id, meta);
    });
    Array.from(physicsBodiesById.entries()).forEach(([id, body]) => {
      const meta = body.plugin && body.plugin.signalBody;
      if (!meta || meta.owner === deviceId) return;
      if (desired.has(id)) return;
      Array.from(physicsConstraintsById.entries()).forEach(([cid, con]) => {
        if (con.bodyA === body || con.bodyB === body) {
          Matter.World.remove(physicsWorld, con);
          physicsConstraintsById.delete(cid);
        }
      });
      Matter.World.remove(physicsWorld, body);
      physicsBodiesById.delete(id);
    });
    desired.forEach((meta, id) => {
      let body = physicsBodiesById.get(id);
      if (!body) {
        body = createMatterBody(meta);
        if (!body) return;
        physicsBodiesById.set(id, body);
        Matter.World.add(physicsWorld, body);
        return;
      }
      if (body.isSleeping && (Math.abs(meta.vx) + Math.abs(meta.vy) > PHYSICS_MOVE_EPS)) Matter.Sleeping.set(body, false);
      Matter.Body.setPosition(body, { x: denormX(meta.x, width), y: denormY(meta.y, height) });
      Matter.Body.setAngle(body, meta.angle || 0);
      Matter.Body.setVelocity(body, { x: meta.vx || 0, y: meta.vy || 0 });
      Matter.Body.setAngularVelocity(body, meta.av || 0);
      const cur = body.plugin && body.plugin.signalBody;
      if (cur) {
        cur.color = meta.color;
        cur.material = meta.material;
        if (Boolean(meta.isStatic) !== Boolean(body.isStatic)) Matter.Body.setStatic(body, Boolean(meta.isStatic));
      }
    });
    applyingRemotePhysics = false;
  }

  function reconcileRemoteConstraints(desiredConstraints) {
    if (!physicsWorld || !window.Matter) return;
    const desired = new Map();
    (desiredConstraints || []).forEach((meta) => {
      if (meta && meta.owner !== deviceId) desired.set(meta.id, meta);
    });
    Array.from(physicsConstraintsById.entries()).forEach(([id, con]) => {
      const meta = con.plugin && con.plugin.signalConstraint;
      if (!meta || meta.owner === deviceId) return;
      if (desired.has(id)) return;
      Matter.World.remove(physicsWorld, con);
      physicsConstraintsById.delete(id);
    });
    desired.forEach((meta, id) => {
      if (physicsConstraintsById.has(id)) return;
      const con = createMatterConstraint(meta);
      if (!con) return;
      physicsConstraintsById.set(id, con);
      Matter.World.add(physicsWorld, con);
    });
  }

  // Called every animation frame. Streams my moving bodies' transforms over the
  // fast transient channel (~12 Hz) so the partner sees smooth motion, and drops
  // a low-rate retained snapshot so a freshly-joined client catches up.
  function streamLivePhysics(now) {
    if (!bus || connectedRelays <= 0 || !physicsWorld) {
      physicsWasMoving = false;
      return;
    }
    const moving = [];
    physicsBodiesById.forEach((body) => {
      const meta = body.plugin && body.plugin.signalBody;
      if (!meta || meta.owner !== deviceId) return;
      const speed = Math.abs(body.velocity.x) + Math.abs(body.velocity.y) + Math.abs(body.angularVelocity * 6);
      if (!body.isSleeping && speed > PHYSICS_MOVE_EPS) moving.push(body);
    });
    if (physicsDrag && physicsDrag.body) {
      const meta = physicsDrag.body.plugin && physicsDrag.body.plugin.signalBody;
      if (meta && meta.owner === deviceId && moving.indexOf(physicsDrag.body) === -1) moving.push(physicsDrag.body);
    }
    const isMoving = moving.length > 0;
    if (isMoving && now - physicsLastLive >= PHYSICS_LIVE_MS) {
      physicsLastLive = now;
      sendLivePhysics(moving);
    }
    if (isMoving && now - physicsLastSettle >= PHYSICS_SETTLE_MS) {
      physicsLastSettle = now;
      schedulePhysicsPublish(false);
    }
    if (!isMoving && physicsWasMoving) {
      physicsLastSettle = now;
      schedulePhysicsPublish(false);
    }
    physicsWasMoving = isMoving;
  }

  async function sendLivePhysics(bodies) {
    if (!bus || connectedRelays <= 0 || !bodies || !bodies.length) return;
    try {
      const payload = await encryptEvent({ type: "phys", bodies: bodies.map(compactLiveBody).filter(Boolean) });
      bus.publishEvent(payload);
    } catch (_) {}
  }

  function compactLiveBody(body) {
    const meta = body.plugin && body.plugin.signalBody;
    if (!meta) return null;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    return {
      i: meta.id,
      x: normX(body.position.x, width),
      y: normY(body.position.y, height),
      a: roundNumber(body.angle, 3),
      vx: roundNumber(body.velocity.x, 2),
      vy: roundNumber(body.velocity.y, 2),
      av: roundNumber(body.angularVelocity, 3)
    };
  }

  function applyLivePhysics(message) {
    if (!physicsWorld || !window.Matter) return;
    const list = Array.isArray(message && message.bodies) ? message.bodies : [];
    if (!list.length) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    list.forEach((b) => {
      if (!b || typeof b.i !== "string") return;
      const body = physicsBodiesById.get(b.i);
      if (!body) return;
      const meta = body.plugin && body.plugin.signalBody;
      if (!meta || meta.owner === deviceId) return;
      if (body.isSleeping) Matter.Sleeping.set(body, false);
      Matter.Body.setPosition(body, { x: denormX(b.x, width), y: denormY(b.y, height) });
      Matter.Body.setAngle(body, Number(b.a) || 0);
      Matter.Body.setVelocity(body, { x: Number(b.vx) || 0, y: Number(b.vy) || 0 });
      Matter.Body.setAngularVelocity(body, Number(b.av) || 0);
    });
  }

  // Slingshot throw: pull back from the press point, release to launch a ball.
  function launchThrow(preview) {
    if (!physicsWorld || !window.Matter) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const start = preview.start;
    const current = preview.current || start;
    let vx = (start.x - current.x) * THROW_SCALE;
    let vy = (start.y - current.y) * THROW_SCALE;
    const speed = Math.hypot(vx, vy);
    if (speed < 1.2) { vx = 0; vy = 0; }
    if (speed > THROW_CAP) { vx = (vx / speed) * THROW_CAP; vy = (vy / speed) * THROW_CAP; }
    const material = PHYSICS_MATERIALS[physicsMaterial] || PHYSICS_MATERIALS.wood;
    const radius = clamp(13 + physicsWeight * 6, 11, 30);
    const bodyState = normalizePhysicsBody({
      id: eventId("ball"),
      owner: deviceId,
      kind: "circle",
      material: physicsMaterial,
      color: materialColor(physicsMaterial),
      x: normX(start.x, width),
      y: normY(start.y, height),
      angle: 0,
      r: normScale(radius, width, height),
      w: normX(radius * 2, width),
      h: normY(radius * 2, height),
      vx: roundNumber(vx, 3),
      vy: roundNumber(vy, 3),
      av: roundNumber((Math.random() - 0.5) * 0.4, 3),
      density: roundNumber(0.001 * material.density * physicsWeight, 5),
      restitution: roundNumber(clamp(material.restitution + (1 - physicsHardness) * 0.22, 0, 1), 3),
      friction: material.friction,
      frictionAir: material.frictionAir,
      isStatic: false,
      group: "",
      label: "throw",
      points: []
    });
    const body = createMatterBody(bodyState);
    if (!body) return;
    physicsBodiesById.set(bodyState.id, body);
    Matter.World.add(physicsWorld, body);
    state.physics.bodies.push(bodyState);
    state.physics.bodies = state.physics.bodies.slice(-96);
    physicsLastLive = 0;
    if (navigator.vibrate && speed > 1.2) navigator.vibrate(Math.min(30, Math.round(8 + speed)));
    recordMemory("play", state.bg, "you");
    markPhysicsChange(true);
  }

  // Drop a little tower to knock down. Alternating sides so two presses make two
  // facing castles ("throw rocks at each other's castles").
  function spawnCastle() {
    if (!physicsWorld || !window.Matter) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    // Side is chosen from the SHARED world (count of distinct castles already
    // standing), not a local counter, so two devices land on opposite sides and
    // end up facing each other regardless of who taps first.
    const existingCastles = new Set();
    (state.physics.bodies || []).forEach((b) => {
      if (b && typeof b.group === "string" && b.group.indexOf("castle-") === 0) existingCastles.add(b.group);
    });
    const side = (existingCastles.size % 2 === 0) ? 0.26 : 0.74;
    castleCount += 1;
    const groupId = "castle-" + eventId("c");
    const cx = width * side;
    const blockW = clamp(width * 0.06, 30, 58);
    const blockH = clamp(height * 0.045, 20, 40);
    const gap = 3;
    const baseY = height - 30;
    const rowsLayout = [3, 3, 2, 1];
    rowsLayout.forEach((cols, row) => {
      for (let col = 0; col < cols; col += 1) {
        const px = cx + (col - (cols - 1) / 2) * (blockW + gap);
        const py = baseY - row * (blockH + gap) - blockH / 2;
        const materialName = row < 2 ? "stone" : "wood";
        const material = PHYSICS_MATERIALS[materialName];
        const bodyState = normalizePhysicsBody({
          id: eventId("castle"),
          owner: deviceId,
          kind: "box",
          material: materialName,
          color: materialColor(materialName),
          x: normX(px, width),
          y: normY(py, height),
          angle: 0,
          w: normX(blockW, width),
          h: normY(blockH, height),
          r: 0,
          density: roundNumber(0.001 * material.density * 1.1, 5),
          restitution: 0.04,
          friction: 0.95,
          frictionAir: material.frictionAir,
          isStatic: false,
          group: groupId,
          label: "castle",
          points: []
        });
        const body = createMatterBody(bodyState);
        if (!body) continue;
        physicsBodiesById.set(bodyState.id, body);
        Matter.World.add(physicsWorld, body);
        state.physics.bodies.push(bodyState);
      }
    });
    state.physics.bodies = state.physics.bodies.slice(-96);
    markPhysicsChange(true);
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
      origin: value.origin || "",
      physics: normalizePhysicsState(value.physics)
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
      origin: winner.origin || "",
      physics: mergePhysics(local.physics, incoming.physics)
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
    renderPhysics();
    updateAmbientUi();
    updatePhysicsUi();
    if (remote) {
      showPulse();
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
      const now = performance.now();
      const delta = clamp(now - physicsLastFrame, 8, 34);
      physicsLastFrame = now;
      if (physicsEngine) {
        Matter.Engine.update(physicsEngine, delta);
        syncPhysicsBodiesFromEngine();
        streamLivePhysics(now);
      }
      renderInk();
      renderPhysics();
      animationFrame = requestAnimationFrame(tick);
    };
    tick();
  }

  function renderPhysics() {
    if (!physicsCtx) return;
    const rect = els.physicsCanvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (!w || !h) return;
    physicsCtx.clearRect(0, 0, w, h);
    physicsCtx.save();
    physicsCtx.globalAlpha = shelfMode ? 0.62 : 0.9;

    const bodies = physicsWorld ? Matter.Composite.allBodies(physicsWorld) : [];
    const constraints = physicsWorld ? Matter.Composite.allConstraints(physicsWorld) : [];
    constraints.forEach((constraint) => drawPhysicsConstraint(constraint));
    bodies.forEach((body) => drawPhysicsBody(body));
    if (physicsPreview) drawPhysicsPreview(physicsPreview);
    if (physicsDrag) drawPhysicsDrag(physicsDrag);

    physicsCtx.restore();
  }

  function drawPhysicsConstraint(constraint) {
    if (!constraint || constraint.plugin && !constraint.plugin.signalConstraint) return;
    if (!constraint.bodyA || !constraint.bodyB) return;
    const a = constraintPoint(constraint.bodyA, constraint.pointA);
    const b = constraintPoint(constraint.bodyB, constraint.pointB);
    physicsCtx.save();
    physicsCtx.strokeStyle = "rgba(255,255,255,.46)";
    physicsCtx.lineWidth = 2;
    physicsCtx.setLineDash([5, 7]);
    physicsCtx.beginPath();
    physicsCtx.moveTo(a.x, a.y);
    physicsCtx.lineTo(b.x, b.y);
    physicsCtx.stroke();
    physicsCtx.restore();
  }

  function drawPhysicsBody(body) {
    if (!body || body.plugin && body.plugin.signalWall) return;
    const meta = body.plugin && body.plugin.signalBody;
    if (!meta) return;
    const color = meta.color || materialColor(meta.material);
    physicsCtx.save();
    physicsCtx.fillStyle = color;
    physicsCtx.strokeStyle = mixWithWhite(color, 0.48);
    physicsCtx.lineWidth = meta.kind === "stick" ? 2 : 2.5;
    physicsCtx.shadowColor = color;
    physicsCtx.shadowBlur = shelfMode ? 10 : 18;
    physicsCtx.beginPath();
    const vertices = body.vertices || [];
    if (vertices.length) {
      physicsCtx.moveTo(vertices[0].x, vertices[0].y);
      for (let i = 1; i < vertices.length; i += 1) physicsCtx.lineTo(vertices[i].x, vertices[i].y);
      physicsCtx.closePath();
    } else {
      physicsCtx.arc(body.position.x, body.position.y, 12, 0, Math.PI * 2);
    }
    physicsCtx.globalAlpha = meta.material === "glass" ? 0.54 : 0.82;
    physicsCtx.fill();
    physicsCtx.globalAlpha = 0.95;
    physicsCtx.stroke();
    physicsCtx.restore();
  }

  function drawPhysicsPreview(preview) {
    if (!preview) return;
    const material = materialColor(physicsMaterial);
    physicsCtx.save();
    physicsCtx.strokeStyle = mixWithWhite(material, 0.35);
    physicsCtx.fillStyle = hexWithAlpha(material, 0.18);
    physicsCtx.lineWidth = 2;
    if (preview.tool === "circle") {
      const radius = Math.max(10, distance(preview.start, preview.current));
      physicsCtx.beginPath();
      physicsCtx.arc(preview.start.x, preview.start.y, radius, 0, Math.PI * 2);
      physicsCtx.fill();
      physicsCtx.stroke();
    } else if (preview.tool === "box") {
      const x = Math.min(preview.start.x, preview.current.x);
      const y = Math.min(preview.start.y, preview.current.y);
      const w = Math.abs(preview.current.x - preview.start.x);
      const h = Math.abs(preview.current.y - preview.start.y);
      roundRect(physicsCtx, x, y, Math.max(16, w), Math.max(16, h), 6);
      physicsCtx.fill();
      physicsCtx.stroke();
    } else if (preview.tool === "throw") {
      const start = preview.start;
      const current = preview.current || start;
      const pullX = start.x - current.x;
      const pullY = start.y - current.y;
      const pull = Math.hypot(pullX, pullY);
      const radius = clamp(13 + physicsWeight * 6, 11, 30);
      // sling band from the pull point to the projectile
      physicsCtx.save();
      physicsCtx.setLineDash([6, 6]);
      physicsCtx.strokeStyle = "rgba(255,255,255,.45)";
      physicsCtx.beginPath();
      physicsCtx.moveTo(current.x, current.y);
      physicsCtx.lineTo(start.x, start.y);
      physicsCtx.stroke();
      physicsCtx.restore();
      // launch aim line in the direction the ball will fly
      if (pull > 6) {
        const aim = Math.min(1, pull / 220);
        physicsCtx.strokeStyle = mixWithWhite(material, 0.55);
        physicsCtx.lineWidth = 2 + aim * 3;
        physicsCtx.beginPath();
        physicsCtx.moveTo(start.x, start.y);
        physicsCtx.lineTo(start.x + pullX * 0.9, start.y + pullY * 0.9);
        physicsCtx.stroke();
      }
      // the projectile itself, resting at the press point
      physicsCtx.lineWidth = 2;
      physicsCtx.fillStyle = hexWithAlpha(material, 0.5);
      physicsCtx.strokeStyle = mixWithWhite(material, 0.4);
      physicsCtx.beginPath();
      physicsCtx.arc(start.x, start.y, radius, 0, Math.PI * 2);
      physicsCtx.fill();
      physicsCtx.stroke();
    } else {
      const points = preview.points || [];
      if (points.length) {
        physicsCtx.beginPath();
        physicsCtx.moveTo(points[0].x, points[0].y);
        points.slice(1).forEach((point) => physicsCtx.lineTo(point.x, point.y));
        physicsCtx.stroke();
      }
    }
    physicsCtx.restore();
  }

  function drawPhysicsDrag(drag) {
    if (!drag || !drag.body) return;
    physicsCtx.save();
    physicsCtx.strokeStyle = "rgba(255,255,255,.72)";
    physicsCtx.lineWidth = 2;
    physicsCtx.beginPath();
    physicsCtx.moveTo(drag.body.position.x, drag.body.position.y);
    physicsCtx.lineTo(drag.target.x, drag.target.y);
    physicsCtx.stroke();
    physicsCtx.fillStyle = "rgba(255,255,255,.85)";
    physicsCtx.beginPath();
    physicsCtx.arc(drag.target.x, drag.target.y, 6, 0, Math.PI * 2);
    physicsCtx.fill();
    physicsCtx.restore();
  }

  function constraintPoint(body, point) {
    const local = point || { x: 0, y: 0 };
    return { x: body.position.x + local.x, y: body.position.y + local.y };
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

  // Coalesce the storm of resize/scroll/orientation events into one layout pass
  // per frame, then re-fire once after the viewport settles (iOS reports the
  // final size late after a URL-bar collapse or an orientation flip).
  function scheduleResize(force) {
    if (resizeRafId) cancelAnimationFrame(resizeRafId);
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      resizeCanvas();
    });
    if (resizeSettleTimer) clearTimeout(resizeSettleTimer);
    resizeSettleTimer = window.setTimeout(() => {
      resizeSettleTimer = 0;
      resizeCanvas();
    }, force === true ? 340 : 180);
  }

  function resizeCanvas() {
    const rect = els.surface.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    els.canvas.width = Math.max(1, Math.round(width * dpr));
    els.canvas.height = Math.max(1, Math.round(height * dpr));
    els.physicsCanvas.width = Math.max(1, Math.round(width * dpr));
    els.physicsCanvas.height = Math.max(1, Math.round(height * dpr));
    els.canvas.style.width = width + "px";
    els.canvas.style.height = height + "px";
    els.physicsCanvas.style.width = width + "px";
    els.physicsCanvas.style.height = height + "px";
    ctx = els.canvas.getContext("2d", { alpha: true });
    physicsCtx = els.physicsCanvas.getContext("2d", { alpha: true });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    physicsCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    remapPhysicsToViewport(width, height);
    resizePhysicsWorld(width, height);
    physicsViewW = width;
    physicsViewH = height;
    renderInk();
    renderPhysics();
  }

  // Ink and the shared physics snapshot are stored in normalized 0-10000 space,
  // so strokes reflow for free. Live Matter bodies hold absolute pixels, though,
  // so when the surface changes size (rotate, URL-bar, desktop drag) we scale
  // every body's position into the new box. Without this a rotate leaves the
  // castle and balls stranded off-screen.
  function remapPhysicsToViewport(width, height) {
    if (!physicsWorld || !window.Matter) return;
    if (!(physicsViewW > 0 && physicsViewH > 0)) return;
    const sx = width / physicsViewW;
    const sy = height / physicsViewH;
    if (Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002) return;
    physicsBodiesById.forEach((body) => {
      Matter.Body.setPosition(body, { x: body.position.x * sx, y: body.position.y * sy });
    });
    if (physicsDrag && physicsDrag.handle && physicsDrag.target) {
      physicsDrag.target = { x: physicsDrag.target.x * sx, y: physicsDrag.target.y * sy };
      Matter.Body.setPosition(physicsDrag.handle, physicsDrag.target);
    }
    if (physicsPreview) {
      ["start", "current"].forEach((k) => {
        if (physicsPreview[k]) physicsPreview[k] = { x: physicsPreview[k].x * sx, y: physicsPreview[k].y * sy };
      });
      if (Array.isArray(physicsPreview.points)) {
        physicsPreview.points = physicsPreview.points.map((p) => ({ x: p.x * sx, y: p.y * sy }));
      }
    }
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
    mode = nextMode === "draw" ? "draw" : nextMode === "physics" ? "physics" : "color";
    localStorage.setItem("scope-signal:mode", mode);
    els.drawToggle.setAttribute("aria-pressed", mode === "draw" ? "true" : "false");
    els.physicsToggle.setAttribute("aria-pressed", mode === "physics" ? "true" : "false");
    els.surface.classList.toggle("draw-mode", mode === "draw");
    els.surface.classList.toggle("physics-mode", mode === "physics");
    els.physicsPanel.classList.toggle("hidden", mode !== "physics");
    setPhysicsTool(physicsTool, true);
    updatePhysicsUi();
    bumpTray();
  }

  function setPhysicsTool(tool, silent) {
    const next = ["hand", "throw", "box", "circle", "blob"].includes(tool) ? tool : "throw";
    physicsTool = next;
    localStorage.setItem("scope-signal:physics-tool", physicsTool);
    els.throwTool.setAttribute("aria-pressed", physicsTool === "throw" ? "true" : "false");
    els.handTool.setAttribute("aria-pressed", physicsTool === "hand" ? "true" : "false");
    els.blobTool.setAttribute("aria-pressed", physicsTool === "blob" ? "true" : "false");
    els.boxTool.setAttribute("aria-pressed", physicsTool === "box" ? "true" : "false");
    els.circleTool.setAttribute("aria-pressed", physicsTool === "circle" ? "true" : "false");
    els.surface.classList.toggle("tool-hand", physicsTool === "hand" && mode === "physics");
    if (!silent) updatePhysicsUi();
    bumpTray();
  }

  function setPhysicsMaterial(material) {
    physicsMaterial = validPhysicsMaterial(material);
    localStorage.setItem("scope-signal:physics-material", physicsMaterial);
    renderPhysicsMaterials();
    updatePhysicsUi();
    bumpTray();
  }

  function renderPhysicsMaterials() {
    if (!els.physicsMaterials) return;
    els.physicsMaterials.textContent = "";
    Object.entries(PHYSICS_MATERIALS).forEach(([key, material]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "physics-material" + (key === physicsMaterial ? " active" : "");
      button.textContent = material.label;
      button.style.setProperty("--material-color", materialColor(key));
      button.setAttribute("aria-pressed", key === physicsMaterial ? "true" : "false");
      button.addEventListener("click", () => setPhysicsMaterial(key));
      els.physicsMaterials.appendChild(button);
    });
  }

  function updatePhysicsUi() {
    if (!els.physicsState) return;
    const count = state.physics && state.physics.bodies ? state.physics.bodies.length : 0;
    const material = PHYSICS_MATERIALS[physicsMaterial] || PHYSICS_MATERIALS.wood;
    const verb = physicsTool === "hand" ? "Drag" : physicsTool === "throw" ? "Throw" : physicsTool === "box" ? "Box" : physicsTool === "circle" ? "Circle" : "Blob";
    els.physicsState.textContent = count
      ? verb + " · " + count + " bodies · " + material.label
      : physicsTool === "throw"
        ? "Pull back and release to throw. Tap Castle to build."
        : verb + " with mass, drag with a hand.";
    if (els.physicsHostText) {
      els.physicsHostText.textContent = physicsEngine ? "gravity " + physicsGravity.toFixed(2) : "loading";
    }
    renderPhysicsMaterials();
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

  function numberOr(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return clamp(number, min, max);
  }

  function clampInt(value, min, max, fallback) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return fallback;
    return clamp(number, min, max);
  }

  function normX(value, width) {
    return clampInt((value / Math.max(1, width)) * 10000, -20000, 20000, 0);
  }

  function normY(value, height) {
    return clampInt((value / Math.max(1, height)) * 10000, -20000, 20000, 0);
  }

  function denormX(value, width) {
    return (Number(value) / 10000) * Math.max(1, width);
  }

  function denormY(value, height) {
    return (Number(value) / 10000) * Math.max(1, height);
  }

  function normScale(value, width, height) {
    return clampInt((value / Math.max(1, Math.min(width, height))) * 10000, 1, 10000, 1);
  }

  function denormScale(value, width, height) {
    return (Number(value) / 10000) * Math.max(1, Math.min(width, height));
  }

  function roundNumber(value, places) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    const factor = Math.pow(10, places || 0);
    return Math.round(number * factor) / factor;
  }

  function distance(a, b) {
    if (!a || !b) return 0;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function mixWithWhite(color, amount) {
    const rgb = hexToRgb(color);
    const mix = (channel) => Math.round(channel + (255 - channel) * clamp(amount, 0, 1));
    return "rgb(" + mix(rgb.r) + "," + mix(rgb.g) + "," + mix(rgb.b) + ")";
  }

  function hexWithAlpha(color, alpha) {
    const rgb = hexToRgb(color);
    return "rgba(" + rgb.r + "," + rgb.g + "," + rgb.b + "," + clamp(alpha, 0, 1) + ")";
  }

  function stateFingerprint(value) {
    return JSON.stringify({
      bg: value.bg,
      clearAt: value.clearAt || 0,
      deleted: (value.deleted || []).map((item) => [item.id, item.t]),
      strokes: (value.strokes || []).map((stroke) => [stroke.id, stroke.c, stroke.w, stroke.t, stroke.m || 0, stroke.p.length]),
      physics: fingerprintPhysicsState(value.physics)
    });
  }

  function structuredCloneSafe(value) {
    if (typeof structuredClone === "function") return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }
})();
