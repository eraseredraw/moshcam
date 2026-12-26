# MOSHCAM

Live datamoshing from your webcam — right in the browser, using WebCodecs. No uploads, no server, no dependencies.

Inspired by [Supermosh Live](https://supermosh.github.io/live).

![MOSHCAM](icon.svg)

## Features

- **Two engines, automatic selection**:
  - `WebCodecs` — true compressed-chunk datamosh (H.264 Constrained Baseline / VP8 / VP9) on Chrome, Edge, Samsung Internet, Safari 16.4+, Firefox desktop.
  - `Canvas 2D` — universal macroblock reference-frame engine for browsers without WebCodecs, **including Firefox for Android**. Same four effects, same UI, same recording. Can be forced in Settings → *Mosh engine*.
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
WebCodecs path:
getUserMedia → <video> → canvas (fixes mobile rotation)
    → VideoFrame → VideoEncoder (baseline H.264 / VP8)
    → EncodedVideoChunk ──[drop / repeat / replay]──► VideoDecoder
    → <canvas> (visible output)

Canvas 2D path (Firefox for Android, etc.):
getUserMedia → <video> → small working canvas
    → macroblock diff against persistent reference frame
    → [freeze / gain > 1 / shear + delta accumulation] → <canvas>
```

Datamoshing exploits inter-frame compression: a delta (P) frame only stores *changes* relative to the previous decoded frame. Dropping or repeating those chunks makes the decoder accumulate motion on a stale reference — classic pixel melt and smear. The Canvas 2D engine reproduces the same visual language by committing only changed 16×16 macroblocks to a persistent reference buffer (with overshoot gain for stretch, frozen/sheared reference for glide, and no commits for break).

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
| Chrome / Edge 94+ | WebCodecs (H.264 or VP8) |
| Android Chrome | WebCodecs |
| Samsung Internet 17+ | WebCodecs |
| Safari iOS 16.4+ | WebCodecs; VP8 fallback when H.264 encoder unavailable |
| Firefox desktop 130+ | WebCodecs |
| Firefox for Android | Canvas 2D compatibility engine (Mozilla has not shipped WebCodecs on Android) |

If WebCodecs is present but no encoder config works on a device, the app automatically falls back to the Canvas 2D engine.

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
src/engine.js       engine factory (auto WebCodecs / Canvas 2D)
src/webcodecs-engine.js  WebCodecs chunk-level datamosh pipeline
src/canvas-engine.js     universal Canvas 2D macroblock fallback
src/recorder.js     MediaRecorder + PNG snapshot
src/icons.js        inline SVG icons
src/main.js         UI state, input, settings
TASK_PROMPT.md      detailed task/roadmap prompt for further work
icon.svg            app icon
manifest.webmanifest
```

## License & attribution

Effect mechanism inspired by [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu). This implementation is written from scratch.
