# MOSHCAM

Live datamoshing from your webcam — right in the browser, using WebCodecs. No uploads, no server, no dependencies.

Inspired by [Supermosh Live](https://supermosh.github.io/live).

![MOSHCAM](icon.svg)

## Features

- **Real-time H.264 / VP8 datamosh** — encode camera frames, then drop or repeat compressed chunks before decoding.
- **4 effects**:
  - `Stretch` [S] — decode the same delta frame multiple times, amplifying motion vectors
  - `Glide` [G] — replay the previous chunk, freezing the picture while motion builds up
  - `Break` [B] — drop chunks so the decoder reference frame stays stuck
  - `Clean` [C] — force a key frame to snap back to a sharp image
- **Audio-reactive mode** [A] — microphone level drives stretch / break automatically.
- **Auto-clean** timer, stretch power slider, resolution / FPS / camera / mirror / scanlines / ghost feed / latch mode.
- **Record** the moshed output (MP4 or WebM, with mic audio when supported) and **save PNG** snapshots [P].
- **Mobile-ready** — touch hold buttons, front/back camera switch, orientation handling, PWA manifest, iOS Safari workarounds.
- **Dark studio UI** with live HUD (FPS, frames, dropped chunks, codec, resolution, audio meter).

## How it works

```
getUserMedia → <video> → canvas (fixes mobile rotation)
    → VideoFrame → VideoEncoder (baseline H.264 / VP8)
    → EncodedVideoChunk ──[drop / repeat / replay]──► VideoDecoder
    → <canvas> (visible output)
```

Datamoshing exploits inter-frame compression: a delta (P) frame only stores *changes* relative to the previous decoded frame. Dropping or repeating those chunks makes the decoder accumulate motion on a stale reference — classic pixel melt and smear.

## Run

Camera access requires **HTTPS or localhost**.

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

Or with Vite:

```bash
npm install
npm run dev -- --host
```

**On a phone:** open the GitHub Pages URL (HTTPS), or expose your local dev server through an HTTPS tunnel (ngrok / cloudflared). Plain `http://<lan-ip>` will not grant camera permission in mobile browsers.

### Browser support

| Browser | Notes |
| --- | --- |
| Chrome / Edge 94+ | Full support (H.264 or VP8) |
| Android Chrome | Full support |
| Safari iOS 16.4+ | WebCodecs required; VP8 fallback when H.264 encoder is unavailable |

## Controls

| Key | Action |
| --- | --- |
| `S` | Hold to stretch |
| `G` | Hold to glide |
| `B` | Hold to break |
| `C` | Force clean keyframe |
| `R` | Start / stop recording |
| `P` | Save PNG snapshot |
| `A` | Toggle audio-reactive mode |
| `F` | Fullscreen |

On touch screens, **hold** the on-screen buttons. Enable **Latch effects** in settings to toggle them by tap instead.

## Project layout

```
index.html          UI markup
styles.css          theme, layout, responsive rules
src/engine.js       WebCodecs datamosh pipeline
src/recorder.js     MediaRecorder + PNG snapshot
src/icons.js        inline SVG icons
src/main.js         UI state, input, settings
TASK_PROMPT.md      detailed task/roadmap prompt for further work
icon.svg            app icon
manifest.webmanifest
```

## License & attribution

Effect mechanism inspired by [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu). This implementation is written from scratch.
