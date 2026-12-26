// WebCodecs H.264 backend.

import { ChunkRouter } from "./chunk-router.js";
import { AudioSensor, fitCaptureSize, makeSurface, openCamera, startVideoElement } from "./media.js";

const PROFILE = "avc1.42E01F"; // constrained baseline

export class WebCodecsEngine {
  mode = "webcodecs";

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
    this.encoder = null;
    this.decoder = null;
    this.router = null;
    this.raf = 0;
    this.running = false;

    this.controls = { stretch: false, glide: false, break: false };
    this.gain = 4;
    this.mirror = true;
    this.autoClean = 0;
    this.lastClean = 0;
    this.forceKey = true;
    this.audioReactive = false;
    this.audio = new AudioSensor();
    this.audioLevel = 0;

    this.stats = { fps: 0, encoded: 0, dropped: 0, decoded: 0, width: 0, height: 0, codec: PROFILE };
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

    const { width, height } = fitCaptureSize(this.video, resolution);
    const support = await VideoEncoder.isConfigSupported({ codec: PROFILE, width, height });
    if (!support.supported) throw new Error("WEBCODECS_CONFIG_UNSUPPORTED");

    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = "high";
    this.mirror = mirror;
    this.forceKey = true;
    this.running = true;
    this.lastClean = performance.now();
    this.stats = { fps: 0, encoded: 0, dropped: 0, decoded: 0, width, height, codec: PROFILE };
    this.#resetClock();

    // Baking display orientation into a canvas avoids raw rotated buffers on mobile.
    const surface = makeSurface(width, height);

    const decoder = new VideoDecoder({
      error: (err) => this.onError(err),
      output: (frame) => {
        this.ctx.save();
        if (this.mirror) {
          this.ctx.translate(width, 0);
          this.ctx.scale(-1, 1);
        }
        this.ctx.drawImage(frame, 0, 0, width, height);
        this.ctx.restore();
        frame.close();
        this.stats.decoded++;
      },
    });
    this.decoder = decoder;

    this.router = new ChunkRouter({
      attachDecoder: (config) => decoder.configure(config),
      pushDecoder: (chunk) => {
        if (decoder.decodeQueueSize < 12) decoder.decode(chunk);
      },
      readControls: () => ({
        ...this.controls,
        audioReactive: this.audioReactive,
        audioLevel: this.audioLevel,
      }),
      signal: (kind, _chunk, repeats) => {
        if (kind === "tear") {
          this.stats.dropped++;
          this.stats.activeEffect = "break";
          this.stats.multiplier = 1;
        } else if (kind === "hold") {
          this.stats.activeEffect = "glide";
          this.stats.multiplier = 1;
        } else if (kind === "amplify") {
          this.stats.activeEffect = "stretch";
          this.stats.multiplier = repeats;
        } else if (kind === "emit") {
          this.stats.activeEffect = repeats > 1 ? "stretch" : "clean";
          this.stats.multiplier = repeats;
        }
      },
    });
    this.router.setGain(this.gain);

    const encoder = new VideoEncoder({
      error: (err) => this.onError(err),
      output: (chunk, metadata) => this.router.ingest(chunk, metadata),
    });
    this.encoder = encoder;
    encoder.configure({ codec: PROFILE, width, height });

    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      const now = performance.now();
      if (encoder.encodeQueueSize > 4 || decoder.decodeQueueSize > 16) return;

      this.audioLevel = this.audio.read(this.audioReactive);

      let key = this.forceKey || this.router.awaitingKey;
      this.forceKey = false;
      if (this.autoClean > 0 && now - this.lastClean >= this.autoClean * 1000) {
        key = true;
        this.lastClean = now;
      }

      surface.ctx.drawImage(this.video, 0, 0, width, height);
      const frame = new VideoFrame(surface.canvas, { timestamp: now * 1000 });
      encoder.encode(frame, { keyFrame: key });
      frame.close();
      this.stats.encoded++;

      this._frames++;
      if (now - this._window >= 500) {
        this.stats.fps = Math.round((this._frames * 1000) / (now - this._window));
        this.#resetClock();
        this.onStats({ ...this.stats, audioLevel: this.audioLevel });
      }
    };

    this.onStatus("active");
    loop();
    return { width, height, codec: PROFILE, stream: this.stream };
  }

  setEffect(name, active) {
    if (name in this.controls) this.controls[name] = !!active;
  }

  setStretchFactor(n) {
    this.gain = Math.max(1, Math.min(16, Math.round(n) || 4));
    this.router?.setGain(this.gain);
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
    this.router?.resync();
    this.lastClean = performance.now();
    this.onStatus("clean");
  }

  async stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.encoder && this.encoder.state !== "closed") {
      try { this.encoder.close(); } catch {}
    }
    if (this.decoder && this.decoder.state !== "closed") {
      try { this.decoder.close(); } catch {}
    }
    this.encoder = null;
    this.decoder = null;
    this.router = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}
