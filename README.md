# MOSHCAM

Live datamosh from your camera, in the browser.

Inspired by [Supermosh Live](https://supermosh.github.io/live).

## Run

```bash
python3 -m http.server 8080
# http://localhost:8080
```

Or `npm install && npm run dev -- --host`.

## Effects

| Key | Action |
| --- | --- |
| `S` | Hold to stretch |
| `G` | Hold to glide |
| `B` | Hold to break |
| `C` | Clean keyframe |
| `R` | Record |
| `P` | PNG snapshot |
| `A` | Audio-reactive |
| `F` | Fullscreen |

## How it works

Compressed H.264 frames go from encoder to decoder with the same chunk routing as Supermosh Live: drop a chunk (`break`), replay the previous chunk (`glide`), decode the same chunk several times (`stretch`), force a keyframe (`clean`). Two backends run this pipeline: WebCodecs and WASM (`minih264` + patched `Broadway`).

## Files

```
index.html          UI
styles.css          theme
src/datamosh-core.js   chunk routing
src/webcodecs-engine.js
src/wasm-h264-engine.js
src/vendor/*.wasm   H.264 encoder + decoder
src/engine.js       engine selection
src/main.js         UI state and input
src/recorder.js     clip recording + PNG
src/icons.js        inline SVG icons
TASK_PROMPT.md      task prompt
```

## Attribution

Effect mechanism: [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu).
Encoders/decoders: `minih264` (CC0), `Broadway` (BSD, `src/vendor/LICENSE.broadway.txt`).
