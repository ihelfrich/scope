# Signal

Live app: https://ihelfrich.github.io/scope/signal/

Signal is a two-device ambient surface. Both devices open the same room URL. A color change, freehand stroke, shared physics object, seen pulse, or play pulse is encrypted in the browser, published to public relays, and mirrored by the other device over WebSockets.

## Room URLs

Open Signal once and it creates a room link with a `#room=...` fragment. Use that exact link on both devices:

```
https://ihelfrich.github.io/scope/signal/#room=YOUR_ROOM_SECRET
```

The room secret stays in the URL fragment, so GitHub Pages never receives it. The relay topic is derived from that secret, and the state payload is encrypted with AES-GCM before it leaves the browser.

Anyone with the full room URL can control the room. Make a new room from `Room -> New Room` if the link leaks.

## Protocols

Use `Room -> Private Legend` to turn each swatch into a private protocol:

- color
- local meaning label
- freshness window, in minutes
- optional expiry, in minutes

Those labels and timing rules are saved only in that device's `localStorage`; they are not sent to relays and are not in this repository. For a shared private legend, agree out of band on the meanings and set the same swatch colors and timing rules on both devices. Keep sensitive meaning text out of commits, screenshots, and public issue/PR comments.

The surface uses protocol timing to show freshness and staleness without revealing private meaning to the transport.

## Ambient Interaction

- `Seen` sends a small acknowledgement ripple without changing the color.
- `Physics` opens a shared Matter.js sandbox. Draw blobs, boxes, or circles with material presets, then use the hand tool to drag and throw them.
- Materials change how objects behave: rubber bounces, stone is heavy, glass is slippery, feather falls slowly, and steel is dense.
- Gravity, hardness, and weight sliders affect newly drawn objects and the live room gravity.
- `Stick` drops a constrained ragdoll-like figure for collaborative play, building, knocking over, or dragging around.
- `Play` nudges the shared physics world on both screens.
- `Shelf` dims the controls, applies subtle anti-burn-in drift, and lets the surface behave more like an object than an app.
- The ambient memory list is local-only. It keeps a small private timeline of colors, ink, seen pulses, and play pulses on that device.

Physics state is part of the encrypted retained state. A freshly opened client rebuilds the current world before it starts simulating locally.

## Pinning Full-Screen

iOS Safari:

1. Plug the phone into power.
2. Turn off Low Power Mode.
3. Go to Settings -> Display & Brightness -> Auto-Lock -> Never.
4. Open the room URL in Safari.
5. Tap Share, then Add to Home Screen.
6. Launch Signal from the Home Screen icon for the full-screen web app shell.
7. Tap Awake in Signal. If it says a device setting is required, the iPhone settings above are the thing keeping the screen on.
8. Optional shelf mode: turn on Guided Access, start it after opening Signal, and set Guided Access Display Auto-Lock to Never.

Android:

1. Open the room URL in Chrome or the kiosk browser.
2. Use Install app or Add to Home screen when available.
3. Tap Awake in Signal.
4. For kiosk use, set the browser or device policy to reopen that exact room URL after wake/reboot.

Where supported, Signal requests the Screen Wake Lock API and shows whether the browser reports an active lock. Older iPhones and locked-down browsers still need device-level Auto-Lock or Guided Access settings for a reliable always-on display.

## Transport Notes

Signal publishes the latest state as a retained MQTT message to multiple public brokers, and publishes transient encrypted events for presence, seen pulses, and play pulses:

- `broker.hivemq.com`
- `broker.emqx.io`
- `test.mosquitto.org`

Using several relays gives fast live propagation and a retained latest state without running a backend. The tradeoff is that these are public best-effort brokers, not private infrastructure with an SLA. The relays see the derived room topic and encrypted bytes, not the room secret, plaintext state, protocol labels, or local memory.
