import { createEngine, SUPPORTED } from "./engine.js";
import { ClipRecorder, downloadBlob, stamp } from "./recorder.js";
import { icon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const app = $("app");
const canvas = $("output");
const ghost = $("ghost");

const state = {
  running: false,
  starting: false,
  facingMode: "user",
  heldKey: new Set(),
  heldPointer: new Set(),
  latched: new Set(),
  audioContext: null,
  analyser: null,
  lastClip: null,
  lastErrorAt: 0,
  toastTimer: 0,
};

// Inject inline SVG icons
document.querySelectorAll(".icon-slot").forEach((slot) => {
  slot.innerHTML = icon(slot.dataset.icon, 18);
});
function setIcon(slot, name, size = 18) {
  slot.innerHTML = icon(name, size);
}

const recorder = new ClipRecorder(canvas);
let engine = null;

function buildEngine(preferredMode = $("selEngine").value) {
  return createEngine(
    {
      canvas,
      onStats: renderStats,
      onError: (err) => showError(err),
      onStatus: () => {},
    },
    preferredMode,
  );
}
engine = buildEngine();

function toast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("is-error", isError);
  el.classList.add("is-visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove("is-visible"), 3200);
}

function showError(err) {
  const now = performance.now();
  if (now - state.lastErrorAt < 2000) return;
  state.lastErrorAt = now;
  console.error(err);
  toast(`Signal error: ${err?.message || err}`, true);
}

function renderStats(s) {
  $("statFps").textContent = s.fps || "--";
  $("statFrames").textContent = s.encoded;
  $("statDropped").textContent = s.dropped;
  $("statCodec").textContent = s.codec
    ? s.codec === "CANVAS 2D"
      ? "CANVAS 2D"
      : s.codec.startsWith("vp8")
        ? "VP8"
        : s.codec.startsWith("vp09")
          ? "VP9"
          : s.codec.includes("42E028")
            ? "H264 L4.0"
            : s.codec.includes("42E01F")
              ? "H264 L3.1"
              : "H264 L3.0"
    : "--";
  $("statRes").textContent = s.width ? `${s.width}×${s.height}` : "--";
  $("audioMeterFill").style.transform = `scaleX(${Math.min(1, (s.audioLevel || 0) * 1.3)})`;
}

function syncEffects() {
  const active = {};
  for (const name of ["stretch", "glide", "break"]) {
    const on =
      state.latched.has(name) ||
      state.heldKey.has(name) ||
      state.heldPointer.has(name);
    active[name] = on;
    engine.setEffect(name, on);
    document
      .querySelector(`.fx[data-effect="${name}"]`)
      .classList.toggle("is-active", on);
  }
  const mode = ["break", "glide", "stretch"].find((n) => active[n]) || "clean";
  app.dataset.mode = mode;
  const labels = {
    clean: "CLEAN SIGNAL",
    stretch: `STRETCH ×${engine.stretchFactor}`,
    glide: "GLIDE · FROZEN DELTA",
    break: "BREAK · KEYFRAME DROPPED",
  };
  $("modeLabel").textContent = labels[mode];
}

function pressEffect(name, source, down) {
  const set = source === "key" ? state.heldKey : state.heldPointer;
  if (down) set.add(name);
  else set.delete(name);
  syncEffects();
}

function toggleLatch(name) {
  const btn = document.querySelector(`.fx[data-effect="${name}"]`);
  if (state.latched.has(name)) {
    state.latched.delete(name);
    btn.classList.remove("is-latched");
  } else {
    state.latched.add(name);
    btn.classList.add("is-latched");
  }
  syncEffects();
}

function cleanFrame() {
  engine.clean();
  const btn = $("btnClean");
  btn.classList.add("is-active");
  setTimeout(() => btn.classList.remove("is-active"), 180);
}

function ensureAudioContext() {
  if (state.audioContext) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    state.audioContext = new AudioCtx();
    // Created inside the user gesture so iOS Safari allows audio analysis.
    state.audioContext.resume?.().catch(() => {});
  } catch {}
}

async function setupAudioAnalyser() {
  engine.setAudioAnalyser(null);
  const audioTrack = engine.stream?.getAudioTracks()[0];
  if (!audioTrack) return false;
  try {
    ensureAudioContext();
    if (!state.audioContext) return false;
    if (state.audioContext.state === "suspended") {
      state.audioContext.resume?.().catch(() => {});
    }
    const source = state.audioContext.createMediaStreamSource(
      new MediaStream([audioTrack]),
    );
    state.analyser = state.audioContext.createAnalyser();
    state.analyser.fftSize = 512;
    source.connect(state.analyser);
    engine.setAudioAnalyser(state.analyser);
    return true;
  } catch (err) {
    showError(err);
    return false;
  }
}

async function closeAudio() {
  engine.setAudioAnalyser(null);
  state.analyser = null;
  if (state.audioContext) {
    try { await state.audioContext.close(); } catch {}
    state.audioContext = null;
  }
}

async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    const select = $("selCamera");
    const current = select.value;
    select.innerHTML = '<option value="">Default camera</option>';
    cams.forEach((cam, i) => {
      const opt = document.createElement("option");
      opt.value = cam.deviceId;
      opt.textContent = cam.label || `Camera ${i + 1}`;
      select.append(opt);
    });
    if (current && cams.some((c) => c.deviceId === current)) select.value = current;
  } catch {}
}

function applyVisualOptions() {
  app.classList.toggle("no-mirror", !$("chkMirror").checked);
  app.classList.toggle("ghost-on", $("chkGhost").checked);
  app.classList.toggle("no-scanlines", !$("chkScanlines").checked);
  engine.setMirror($("chkMirror").checked);
}

function applySettings() {
  engine.setStretchFactor(Number($("rngStretch").value));
  engine.setAutoClean(Number($("selAutoClean").value));
  applyVisualOptions();
  $("outStretch").textContent = `${$("rngStretch").value}×`;
  const range = $("rngStretch");
  const pct = ((range.value - range.min) / (range.max - range.min)) * 100;
  range.style.setProperty("--pct", `${pct}%`);
  syncEffects();
}

async function startCamera() {
  if (state.starting) return;
  state.starting = true;
  ensureAudioContext();
  $("btnStart").disabled = true;
  $("btnStart").querySelector("span:last-child").textContent = "STARTING...";
  $("introNote").classList.remove("is-error");

  // Stop recording first — its audio track belongs to the camera stream.
  if (recorder.active) await stopRecording();

  const preferred = $("selEngine").value;
  const launch = async (mode) => {
    engine = buildEngine(mode);
    await engine.start({
      resolution: Number($("selResolution").value),
      fps: Number($("selFps").value),
      facingMode: state.facingMode,
      deviceId: $("selCamera").value || null,
      mirror: $("chkMirror").checked,
    });
  };

  try {
    try {
      await launch(preferred);
    } catch (err) {
      // WebCodecs missing or encoder failed on this device → auto fallback.
      // Do not retry camera permission / hardware errors.
      const cameraErr = ["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError"].includes(err?.name);
      if (preferred === "auto" && engine.mode === "webcodecs" && !cameraErr) {
        toast("Codec engine unavailable — switching to Canvas 2D");
        await launch("canvas");
      } else {
        throw err;
      }
    }
    ghost.srcObject = engine.stream;
    await setupAudioAnalyser();
    engine.setAudioReactive($("btnReactive").classList.contains("is-on"));
    applySettings();

    state.running = true;
    $("intro").classList.add("is-hidden");
    $("dockWrap").hidden = false;
    $("liveBadge").textContent = "LIVE";
    $("liveBadge").classList.add("is-live");
    $("statusDot").classList.add("is-live");
    $("engineBadge").textContent = engine.mode === "webcodecs" ? "WEBCODECS" : "CANVAS 2D";
    $("engineBadge").classList.toggle("is-fallback", engine.mode !== "webcodecs");
    await listCameras();
    toast(
      engine.mode === "webcodecs"
        ? "Camera live · hold S / G / B to mosh"
        : "Camera live · Canvas 2D engine · hold S / G / B",
    );
  } catch (err) {
    $("introNote").textContent = err?.message || "Could not access camera.";
    $("introNote").classList.add("is-error");
    showError(err);
  } finally {
    state.starting = false;
    $("btnStart").disabled = false;
    $("btnStart").querySelector("span:last-child").textContent = "ENABLE CAMERA";
  }
}

async function stopCamera() {
  if (recorder.active) await stopRecording();
  state.latched.clear();
  state.heldKey.clear();
  state.heldPointer.clear();
  document.querySelectorAll(".fx").forEach((b) => b.classList.remove("is-latched", "is-active"));
  await engine?.stop();
  await closeAudio();
  ghost.srcObject = null;
  state.running = false;
  $("intro").classList.remove("is-hidden");
  $("dockWrap").hidden = true;
  $("liveBadge").textContent = "STANDBY";
  $("liveBadge").classList.remove("is-live");
  $("statusDot").classList.remove("is-live");
  $("engineBadge").textContent = engine?.mode === "webcodecs" ? "WEBCODECS" : "CANVAS 2D";
  $("engineBadge").classList.toggle("is-fallback", engine?.mode !== "webcodecs");
  renderStats({ fps: 0, encoded: 0, dropped: 0, audioLevel: 0 });
}

async function toggleRecord() {
  if (!state.running) return;
  if (recorder.active) return stopRecording();
  try {
    recorder.start(engine.stream?.getAudioTracks()[0] || null);
    app.classList.add("is-recording");
    $("btnRecord").classList.add("is-recording");
    setIcon($("btnRecord").querySelector(".icon-slot"), "stop", 16);
    $("recLabel").textContent = "STOP";
    toast("Recording…");
  } catch (err) {
    showError(err);
  }
}

async function stopRecording() {
  const clip = await recorder.stop();
  app.classList.remove("is-recording");
  $("btnRecord").classList.remove("is-recording");
  setIcon($("btnRecord").querySelector(".icon-slot"), "record", 16);
  $("recLabel").textContent = "REC";
  if (clip) {
    showClip(clip);
    toast(`Clip saved · ${(clip.size / 1024 / 1024).toFixed(1)} MB`);
  }
}

function showClip(clip) {
  if (state.lastClip) URL.revokeObjectURL(state.lastClip.url);
  state.lastClip = clip;
  $("clipPreview").src = clip.url;
  $("clipName").textContent = `${clip.ext.toUpperCase()} · ${clip.duration.toFixed(1)}s`;
  $("clipSize").textContent = `${(clip.size / 1024 / 1024).toFixed(1)} MB`;
  $("clipCard").hidden = false;
}

async function takeSnapshot() {
  if (!state.running) return;
  try {
    const { url } = await recorder.snapshot();
    downloadBlob(url, `${stamp("moshcam_frame")}.png`);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast("Frame saved as PNG");
  } catch (err) {
    showError(err);
  }
}

function toggleDrawer(force) {
  const drawer = $("drawer");
  const open = force === undefined ? !drawer.classList.contains("is-open") : force;
  drawer.classList.toggle("is-open", open);
  drawer.setAttribute("aria-hidden", String(!open));
}

function toggleReactive() {
  const btn = $("btnReactive");
  const on = !btn.classList.contains("is-on");
  if (on && !state.analyser) {
    toast("No microphone available for audio-reactive mode", true);
    return;
  }
  btn.classList.toggle("is-on", on);
  engine.setAudioReactive(on);
  toast(on ? "Audio-reactive mosh ON" : "Audio-reactive mosh OFF");
}

function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
}

async function swapCamera() {
  state.facingMode = state.facingMode === "user" ? "environment" : "user";
  $("selCamera").value = "";
  $("chkMirror").checked = state.facingMode === "user";
  if (state.running) {
    await engine.stop();
    await closeAudio();
    await startCamera();
  }
}

// ---------- Event wiring ----------
$("btnStart").addEventListener("click", startCamera);
$("btnStop").addEventListener("click", stopCamera);
$("btnRestart").addEventListener("click", () => {
  toggleDrawer(false);
  startCamera();
});
$("btnSettings").addEventListener("click", () => toggleDrawer());
$("btnCloseDrawer").addEventListener("click", () => toggleDrawer(false));
$("btnFullscreen").addEventListener("click", toggleFullscreen);
$("btnReactive").addEventListener("click", toggleReactive);
$("btnClean").addEventListener("click", cleanFrame);
$("btnRecord").addEventListener("click", toggleRecord);
$("btnSnap").addEventListener("click", takeSnapshot);
$("btnSwap").addEventListener("click", swapCamera);

$("btnDownloadClip").addEventListener("click", () => {
  if (state.lastClip) {
    downloadBlob(state.lastClip.url, `${stamp("moshcam")}.${state.lastClip.ext}`);
  }
});
$("btnCloseClip").addEventListener("click", () => {
  $("clipCard").hidden = true;
  if (state.lastClip) URL.revokeObjectURL(state.lastClip.url);
  state.lastClip = null;
  $("clipPreview").src = "";
});

$("rngStretch").addEventListener("input", applySettings);
for (const id of ["selAutoClean", "selResolution", "selFps", "selCamera", "selEngine", "chkMirror", "chkGhost", "chkScanlines"]) {
  $(id).addEventListener("change", applySettings);
}
$("selEngine").addEventListener("change", () => {
  if (!state.running) {
    engine = buildEngine();
    applySettings();
    $("engineBadge").textContent = engine.mode === "webcodecs" ? "WEBCODECS" : "CANVAS 2D";
    $("engineBadge").classList.toggle("is-fallback", engine.mode !== "webcodecs");
  }
});
$("chkLatch").addEventListener("change", () => {
  state.latched.clear();
  document.querySelectorAll(".fx").forEach((b) => b.classList.remove("is-latched"));
  syncEffects();
});

// Effect buttons: hold by default, click-to-toggle when latch mode is on
document.querySelectorAll(".fx[data-effect]").forEach((btn) => {
  const name = btn.dataset.effect;
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if ($("chkLatch").checked) return toggleLatch(name);
    btn.setPointerCapture?.(e.pointerId);
    pressEffect(name, "pointer", true);
  });
  const release = () => pressEffect(name, "pointer", false);
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
  btn.addEventListener("lostpointercapture", release);
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

const KEY_MAP = { s: "stretch", g: "glide", b: "break" };
addEventListener("keydown", (e) => {
  if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
  const key = e.key.toLowerCase();
  if (key in KEY_MAP) {
    if (e.repeat || !state.running) return;
    e.preventDefault();
    pressEffect(KEY_MAP[key], "key", true);
  } else if (key === "c" && state.running && !e.repeat) {
    cleanFrame();
  } else if (key === "r" && state.running && !e.repeat) {
    toggleRecord();
  } else if (key === "p" && state.running && !e.repeat) {
    takeSnapshot();
  } else if (key === "a" && state.running && !e.repeat) {
    toggleReactive();
  } else if (key === "f" && !e.repeat) {
    toggleFullscreen();
  } else if (key === "escape") {
    toggleDrawer(false);
  }
});
addEventListener("keyup", (e) => {
  const key = e.key.toLowerCase();
  if (key in KEY_MAP) pressEffect(KEY_MAP[key], "key", false);
});
addEventListener("blur", () => {
  state.heldKey.clear();
  state.heldPointer.clear();
  syncEffects();
});

applySettings();

// Touch / mobile adaptations
if (matchMedia("(pointer: coarse)").matches) {
  document.querySelectorAll(".fx kbd").forEach((k) => k.remove());
  $("dockHint").textContent = "HOLD BUTTONS TO MOSH · TAP CLEAN TO RECOVER · TAP REC";
}

let orientationTimer = 0;
addEventListener("orientationchange", () => {
  clearTimeout(orientationTimer);
  orientationTimer = setTimeout(() => {
    if (state.running && !state.starting) startCamera();
  }, 450);
});
addEventListener("pointerdown", () => {
  if (state.audioContext?.state === "suspended") {
    state.audioContext.resume?.().catch(() => {});
  }
}, { passive: true });

// ---------- Capability check ----------
const isTouch = matchMedia("(pointer: coarse)").matches;
$("engineBadge").textContent = engine.mode === "webcodecs" ? "WEBCODECS" : "CANVAS 2D";
$("engineBadge").classList.toggle("is-fallback", engine.mode !== "webcodecs");

// Low-end phones default to 480p for smoother frame rates.
if (
  isTouch &&
  (navigator.hardwareConcurrency <= 4 ||
    (navigator.deviceMemory && navigator.deviceMemory <= 4))
) {
  $("selResolution").value = "480";
  applySettings();
}

const secure =
  location.protocol === "https:" ||
  location.hostname === "localhost" ||
  location.hostname === "127.0.0.1";
if (!SUPPORTED || !secure) {
  $("btnStart").disabled = true;
  $("introNote").textContent = !secure
    ? "Camera access requires HTTPS or localhost. Run locally or publish to GitHub Pages."
    : "This browser has no camera API (getUserMedia). Try Chrome, Safari or Firefox.";
  $("introNote").classList.add("is-error");
} else if (engine.mode === "canvas") {
  $("introNote").textContent =
    "Compatibility engine (Canvas 2D) — works on Firefox for Android too. Camera and mic stay on your device.";
} else if (isTouch) {
  $("introNote").textContent =
    "Mobile Chrome / Safari / Samsung Internet over HTTPS. Camera and mic stay on your device.";
}
