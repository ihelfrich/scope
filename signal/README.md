# Signal

Live app: https://ihelfrich.github.io/scope/signal/

Signal is a two-device ambient surface. Both devices open the same room URL. A color change or freehand stroke is encrypted in the browser, published to retained MQTT topics on public relays, and mirrored by the other device over WebSockets.

## Room URLs

Open Signal once and it creates a room link with a `#room=...` fragment. Use that exact link on both devices:

```
https://ihelfrich.github.io/scope/signal/#room=YOUR_ROOM_SECRET
```

The room secret stays in the URL fragment, so GitHub Pages never receives it. The relay topic is derived from that secret, and the state payload is encrypted with AES-GCM before it leaves the browser.

Anyone with the full room URL can control the room. Make a new room from `Room -> New Room` if the link leaks.

## Private color legend

Use `Room -> Private Legend` to set each swatch's color and local meaning. Those labels are saved only in that device's `localStorage`; they are not sent to relays and are not in this repository.

For a shared private legend, agree out of band on the meanings and set the same swatch colors on both devices. Keep the sensitive meaning text out of commits, screenshots, and public issue/PR comments.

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

Signal publishes the latest state as a retained MQTT message to multiple public brokers:

- `broker.hivemq.com`
- `broker.emqx.io`
- `test.mosquitto.org`

Using several relays gives fast live propagation and a retained latest state without running a backend. The tradeoff is that these are public best-effort brokers, not private infrastructure with an SLA. The relays see the derived room topic and encrypted bytes, not the room secret or plaintext legend/state.
