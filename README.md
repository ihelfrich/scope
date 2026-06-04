# Scope

A small suite of tools that do real work without a server. Every one of them runs entirely in the browser, on your own machine. Nothing you load is uploaded, because there is nowhere to upload it to.

**Live:** https://ihelfrich.github.io/scope

## The tools

- **Beam** — send a file straight to another device. Two browsers open a direct, encrypted WebRTC connection by trading one short code each (by text, email, or over the phone). After that, files and chat travel machine to machine. No upload, no account, no server-imposed size cap. An optional passphrase adds AES-GCM on top of the transport's built-in DTLS.
- **Signal** — a real-time ambient ritual surface for two devices. Both devices open the same room URL; encrypted retained state carries color, ink, shared physics objects, freshness, and current surface recovery, while encrypted transient events carry presence, seen pulses, and play pulses. Private protocol labels and ambient memory stay local-only.
- **Convert** (was DocScope) — drop a PDF, DOCX, EPUB, RTF, or scanned image and get clean, correctly ordered text. Born-digital extraction is instant and lossless; scans fall back to in-browser OCR. Export to text, Markdown, RTF, or searchable PDF.
- **Clean** (was MetaScope) — see what a photo or PDF is carrying (GPS, camera serial, timestamps, editing software, hidden thumbnails) and strip all of it before you share.
- **Depth** (was DepthScope) — a monocular depth model runs on your GPU and turns a flat photo into an orbitable 3D relief you can light and record.

## Why client-side

GitHub Pages is static hosting. It cannot run a server. That constraint is the whole design, not a workaround. For the file and processing tools:

- **Private by construction.** Your files never travel, so there is nothing to intercept, log, or leak.
- **Free and scalable.** No backend to pay for or to fall over under load.
- **Offline once loaded.** The page keeps working with the network off.

Signal makes a different trade: it uses public MQTT relays because persistent, wake-resilient presence needs a rendezvous and retained current state. The state is encrypted in the browser, and private color meanings are local-only. The honest trade-offs: heavy jobs (OCR, depth inference) lean on your own hardware; Beam's peer-to-peer connection can fail on the strictest corporate or carrier networks because there is deliberately no relay server in the middle; Signal's public relays are best-effort infrastructure rather than a backend you control.

## Layout

```
scope/
├── index.html        the hub
├── css/style.css     shared shell (suite strip, home, Beam)
├── beam/             Beam — WebRTC P2P transfer
│   ├── index.html
│   ├── beam.js       transport core (BeamPeer)
│   ├── ui.js         DOM wiring
│   └── selftest.html in-page byte-integrity test
├── signal/           Signal — encrypted ambient color, drawing, and physics surface
│   ├── index.html
│   ├── app.js        room setup, crypto, MQTT sync, canvas drawing
│   └── README.md     room URL, legend, and pinning notes
├── convert/          document to text (own css/js)
├── clean/            metadata reveal + scrub (own css/js)
├── depth/            photo to 3D (own css/js)
└── .nojekyll
```

Each tool stays self-contained with its own CSS and JS; the only shared chrome is the suite strip across the top. That keeps their internal logic isolated (no global collisions) while the whole thing navigates like one product.

## How Beam works, briefly

1. One side calls `createOffer()`, which produces a gzipped, base64url SDP "invite" code after ICE gathering completes (non-trickle, so the code is self-contained).
2. The other side pastes it into `acceptOffer()` and gets a "reply" code back.
3. The first side feeds that to `acceptAnswer()` and the data channel opens.
4. Files are sent in 16 KB chunks with `bufferedAmount` backpressure; the receiver reassembles them into a Blob. A serial message queue guarantees chunks and control messages are processed in order even when key derivation and decryption are async.

A public STUN server is used only to discover each side's network address. It never sees the data. There is no TURN relay.

The transport is testable on its own: open `beam/selftest.html` and run a transfer between two peers wired inside one page, which checks the received bytes are byte-identical to what was sent (plain, large/backpressure, and passphrase paths).

## License

MIT.
