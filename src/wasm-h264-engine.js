// WASM H.264 backend. Codec work runs in a module worker; main thread only
// captures camera frames and paints the returned RGBA buffers.

import { AudioSensor, fitBlockSize, makeSurface, openCamera, startVideoElement } from "./media.js";

const WORKER_URL = new URL("./mosh-worker.js", import.meta.url);

async function spawnWorker() {
  try {
    const mod = await import("./mosh-worker.js?worker");
    if (mod.default) return new mod.default();
  } catch {}
  return new Worker(WORKER_URL, { type: "module" });
}

export class WasmEngine {
  mode = "wasm";

  constructor({ canvas, onStats, onError, onStatus }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.onStats = onStats || (() => {});
    this.onError = onError || console.error;
    this.onStatus = onStatus || (() => {});

    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("webkit-playsinline", "");

    this.stream = null;
    this.worker = null;
    this.raf = 0;
    this.running = false;
    this.busy = false;
    this.awaitingKey = true;
    this.displayBuffer = null;
    this.lastCapture = 0;

    this.controls = { stretch: false, glide: false, break: false };
    this.gain = 4;
    this.mirror = true;
    this.autoClean = 0;
    this.lastClean = 0;
    this.forceKey = true;
    this.audioReactive = false;
    this.audio = new AudioSensor();
    this.audioLevel = 0;

    this.stats = { fps: 0, encoded: 0, dropped: 0, decoded: 0, width: 0, height: 0, codec: "H264 WASM" };
    this.#resetClock();
  }

  #resetClock() {
    this._window = performance.now();
    this._frames = 0;
  }

  async start({ resolution = 720, facingMode = "user", deviceId = null, fps = 30, mirror = true } = {}) {
    if (this.running) await this.stop();
    this.onStatus("requesting");

    this.stream = await openCamera({ resolution, facingMode, deviceId, fps });
    await startVideoElement(this.video, this.stream);

    const { width, height } = fitBlockSize(this.video, resolution);
    this.canvas.width = width;
    this.canvas.height = height;
    this.mirror = mirror;
    this.forceKey = true;
    this.awaitingKey = true;
    this.busy = false;
    this.displayBuffer = null;
    this.running = true;
    this.lastClean = performance.now();
    this.lastCapture = 0;
    this.stats = { fps: 0, encoded: 0, dropped: 0, decoded: 0, width, height, codec: "H264 WASM" };
    this.#resetClock();

    const surface = makeSurface(width, height, { readFrequently: true });
    const worker = await spawnWorker();
    this.worker = worker;
    worker.onmessage = (event) => this.#onWorkerMessage(event.data);
    worker.onerror = (err) => this.onError(err);
    worker.postMessage({
      type: "boot",
      width,
      height,
      frameBytes: Math.min(24000, Math.max(3000, Math.round(width * height * 0.08))),
      gain: this.gain,
      mirror: this.mirror,
    });
    await new Promise((resolve, reject) => {
      this._bootResolve = resolve;
      this._bootReject = reject;
    }).finally(() => {
      this._bootResolve = null;
      this._bootReject = null;
    });

    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      const now = performance.now();
      if (this.busy || now - this.lastCapture < 1000 / fps) return;
      this.lastCapture = now;
      this.audioLevel = this.audio.read(this.audioReactive);

      let key = this.forceKey || this.awaitingKey;
      this.forceKey = false;
      if (this.autoClean > 0 && now - this.lastClean >= this.autoClean * 1000) {
        key = true;
        this.lastClean = now;
      }

      surface.ctx.drawImage(this.video, 0, 0, width, height);
      const rgba = surface.ctx.getImageData(0, 0, width, height).data;
      this.busy = true;
      worker.postMessage(
        {
          type: "frame",
          rgba: rgba.buffer,
          key,
          gain: this.gain,
          mirror: this.mirror,
          controls: {
            ...this.controls,
            audioReactive: this.audioReactive,
            audioLevel: this.audioLevel,
          },
        },
        [rgba.buffer],
      );
    };

    this.onStatus("active");
    loop();
    return { width, height, codec: "H264 WASM", stream: this.stream };
  }

  #onWorkerMessage(msg) {
    if (msg.type === "error") {
      this.busy = false;
      this._bootReject?.(new Error(msg.message));
      this.onError(new Error(msg.message));
      return;
    }
    if (msg.type === "ready") {
      this.awaitingKey = msg.awaitingKey;
      this._bootResolve?.();
      return;
    }
    if (msg.type !== "frame" && msg.type !== "tick") return;

    this.busy = false;
    this.awaitingKey = msg.awaitingKey;
    Object.assign(this.stats, msg.counters);
    if (msg.type === "frame") {
      if (this.displayBuffer) {
        this.worker?.postMessage({ type: "recycle", buffer: this.displayBuffer }, [this.displayBuffer]);
      }
      this.displayBuffer = msg.buffer;
      this.ctx.putImageData(
        new ImageData(new Uint8ClampedArray(msg.buffer), msg.width, msg.height),
        0,
        0,
      );
      this._frames++;
      const now = performance.now();
      if (now - this._window >= 500) {
        this.stats.fps = Math.round((this._frames * 1000) / (now - this._window));
        this.#resetClock();
        this.onStats({ ...this.stats, audioLevel: this.audioLevel });
      }
    }
  }

  setEffect(name, active) {
    if (name in this.controls) this.controls[name] = !!active;
  }

  setStretchFactor(n) {
    this.gain = Math.max(1, Math.min(16, Math.round(n) || 4));
  }

  setAutoClean(seconds) {
    this.autoClean = Math.max(0, Number(seconds) || 0);
    this.lastClean = performance.now();
  }

  setMirror(enabled) {
    this.mirror = !!enabled;
  }

  setAudioAnalyser(analyser) {
    this.audio.use(analyser);
  }

  setAudioReactive(enabled) {
    this.audioReactive = !!enabled;
  }

  clean() {
    this.forceKey = true;
    this.awaitingKey = true;
    this.worker?.postMessage({ type: "resync" });
    this.lastClean = performance.now();
    this.onStatus("clean");
  }

  async stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this._bootReject?.(new Error("Stopped"));
    if (this.worker) {
      this.worker.postMessage({ type: "dispose" });
      this.worker.terminate();
      this.worker = null;
    }
    this.displayBuffer = null;
    this.busy = false;
    this.awaitingKey = true;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}
