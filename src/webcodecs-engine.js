// WebCodecs H.264 datamosh engine — exact chunk routing of Supermosh Live.

import { createDatamoshCore } from "./datamosh-core.js";

const CODEC = "avc1.42E01F"; // constrained baseline H.264

export const SUPPORTED =
  typeof window !== "undefined" &&
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof VideoFrame !== "undefined" &&
  !!navigator.mediaDevices?.getUserMedia;

export class DatamoshEngine {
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
    this.core = null;
    this.raf = 0;
    this.running = false;

    this.effects = { stretch: false, glide: false, break: false };
    this.stretchFactor = 4;
    this.mirror = true;
    this.autoClean = 0;
    this.lastCleanAt = 0;
    this.forceKey = true;
    this.audioReactive = false;
    this.analyser = null;
    this.audioBuf = null;
    this.audioLevel = 0;

    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width: 0,
      height: 0,
      codec: CODEC,
    };
    this._fpsWindow = 0;
    this._fpsFrames = 0;
  }

  async start({
    resolution = 720,
    facingMode = "user",
    deviceId = null,
    fps = 30,
    mirror = true,
  } = {}) {
    if (this.running) await this.stop();
    this.onStatus("requesting");

    const videoConstraints = deviceId
      ? { deviceId: { exact: deviceId } }
      : { facingMode: { ideal: facingMode } };
    videoConstraints.width = { ideal: resolution >= 1080 ? 1920 : 1280 };
    videoConstraints.height = { ideal: resolution >= 1080 ? 1080 : 720 };
    videoConstraints.frameRate = { ideal: fps, max: 60 };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: { echoCancellation: false, noiseSuppression: false },
      });
    } catch {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
    }

    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise((resolve) => {
        this.video.addEventListener("loadedmetadata", resolve, { once: true });
        setTimeout(resolve, 2000);
      });
    }
    if (!this.video.videoWidth) {
      throw new Error("Camera did not provide a video track");
    }

    const aspect = this.video.videoWidth / this.video.videoHeight;
    let width = Math.round((resolution * aspect) / 2) * 2;
    let height = Math.round(resolution / 2) * 2;
    const maxWidth = resolution >= 1080 ? 1920 : 1280;
    if (width > maxWidth) {
      width = maxWidth;
      height = Math.round((width / aspect) / 2) * 2;
    }

    const support = await VideoEncoder.isConfigSupported({
      codec: CODEC,
      width,
      height,
    });
    if (!support.supported) {
      throw new Error("WEBCODECS_CONFIG_UNSUPPORTED");
    }

    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = "high";
    this.mirror = mirror;
    this.forceKey = true;

    // Drawing the camera into a canvas first bakes in display orientation.
    // new VideoFrame(video) can return raw un-rotated coded dims on mobile.
    const camCopyCanvas = document.createElement("canvas");
    camCopyCanvas.width = width;
    camCopyCanvas.height = height;
    const camCopyCtx = camCopyCanvas.getContext("2d", { alpha: false });

    this.running = true;
    this.lastCleanAt = performance.now();
    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width,
      height,
      codec: CODEC,
    };
    this._fpsWindow = performance.now();
    this._fpsFrames = 0;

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

    this.core = createDatamoshCore({
      configureDecoder: (config) => decoder.configure(config),
      decode: (chunk) => {
        if (decoder.decodeQueueSize < 12) decoder.decode(chunk);
      },
      getEffects: () => ({
        ...this.effects,
        audioReactive: this.audioReactive,
        audioLevel: this.audioLevel,
      }),
      onEvent: (kind, _chunk, factor) => {
        if (kind === "break") {
          this.stats.dropped++;
          this.stats.activeEffect = "break";
          this.stats.multiplier = 1;
        } else if (kind === "glide") {
          this.stats.activeEffect = "glide";
          this.stats.multiplier = 1;
        } else if (kind === "stretch") {
          this.stats.activeEffect = "stretch";
          this.stats.multiplier = factor;
        } else if (kind === "decoded") {
          this.stats.activeEffect = factor > 1 ? "stretch" : "clean";
          this.stats.multiplier = factor;
        }
      },
    });
    this.core.setStretchFactor(this.stretchFactor);

    const encoder = new VideoEncoder({
      error: (err) => this.onError(err),
      output: (chunk, metadata) => this.core.onChunk(chunk, metadata),
    });
    this.encoder = encoder;
    encoder.configure({ codec: CODEC, width, height });

    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);

      const now = performance.now();
      if (encoder.encodeQueueSize > 4) return;
      if (decoder.decodeQueueSize > 16) return;

      this._sampleAudio();

      let forceKey = this.forceKey || this.core.needsKeyFrame;
      this.forceKey = false;
      if (this.autoClean > 0 && now - this.lastCleanAt >= this.autoClean * 1000) {
        forceKey = true;
        this.lastCleanAt = now;
      }

      camCopyCtx.drawImage(this.video, 0, 0, width, height);
      const frame = new VideoFrame(camCopyCanvas, {
        timestamp: now * 1000,
      });
      encoder.encode(frame, { keyFrame: forceKey });
      frame.close();
      this.stats.encoded++;

      this._fpsFrames++;
      if (now - this._fpsWindow >= 500) {
        this.stats.fps = Math.round(
          (this._fpsFrames * 1000) / (now - this._fpsWindow),
        );
        this._fpsWindow = now;
        this._fpsFrames = 0;
        this.onStats({ ...this.stats, audioLevel: this.audioLevel });
      }
    };

    this.onStatus("active");
    loop();
    return { width, height, codec: CODEC, stream: this.stream };
  }

  _sampleAudio() {
    if (!this.analyser || !this.audioReactive) {
      this.audioLevel *= 0.8;
      return;
    }
    if (!this.audioBuf || this.audioBuf.length !== this.analyser.fftSize) {
      this.audioBuf = new Uint8Array(this.analyser.fftSize);
    }
    this.analyser.getByteTimeDomainData(this.audioBuf);
    let sum = 0;
    for (let i = 0; i < this.audioBuf.length; i++) {
      const v = (this.audioBuf[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.min(1, Math.sqrt(sum / this.audioBuf.length) * 3.2);
    this.audioLevel = this.audioLevel * 0.65 + rms * 0.35;
  }

  setEffect(name, active) {
    if (name in this.effects) this.effects[name] = !!active;
  }

  setStretchFactor(n) {
    this.stretchFactor = Math.max(1, Math.min(16, Math.round(n)));
    this.core?.setStretchFactor(this.stretchFactor);
  }

  setAutoClean(seconds) {
    this.autoClean = Math.max(0, Number(seconds) || 0);
    this.lastCleanAt = performance.now();
  }

  setMirror(enabled) {
    this.mirror = !!enabled;
  }

  setAudioAnalyser(analyser) {
    this.analyser = analyser || null;
    this.audioBuf = analyser ? new Uint8Array(analyser.fftSize) : null;
  }

  setAudioReactive(enabled) {
    this.audioReactive = !!enabled;
  }

  clean() {
    this.forceKey = true;
    this.core?.clean();
    this.lastCleanAt = performance.now();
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
    this.core = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}
