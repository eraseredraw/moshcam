// Real-time H.264 / VP8 datamosh engine built on WebCodecs.
//
// The trick: encode the camera with an intra-only-start baseline stream,
// then manipulate which EncodedVideoChunks reach the VideoDecoder.
// Dropping chunks leaves the decoder's reference frame frozen ("break"),
// repeating the same delta chunk compounds its motion vectors ("stretch"),
// and re-decoding an older chunk freezes the picture while motion accumulates
// ("glide"). A forced key frame snaps everything back to clean ("clean").

const CODEC_PRIORITY = [
  "avc1.42E01E", // H.264 Constrained Baseline L3.0 (480p)
  "avc1.42E01F", // H.264 Constrained Baseline L3.1 (720p)
  "avc1.42E028", // H.264 Constrained Baseline L4.0 (1080p)
  "vp8",         // Fallback: Chrome/Linux/Android where H.264 encoder is absent
  "vp09.00.10.08",
];

export const SUPPORTED =
  typeof window !== "undefined" &&
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof VideoFrame !== "undefined" &&
  !!navigator.mediaDevices?.getUserMedia;

async function negotiateConfig(width, height, fps, resolution) {
  // Prefer baseline H.264 for the strongest datamosh, then step down codec
  // and resolution until the browser accepts an encoder config.
  const baseline = resolution >= 1080 ? "avc1.42E028" : resolution >= 720 ? "avc1.42E01F" : "avc1.42E01E";
  const codecs = [baseline, ...CODEC_PRIORITY.filter((c) => c !== baseline)];
  const sizes = [
    [width, height],
    [Math.round((width * 0.75) / 2) * 2, Math.round((height * 0.75) / 2) * 2],
    [Math.round((width * 0.5) / 2) * 2, Math.round((height * 0.5) / 2) * 2],
  ];
  const bitrateBase = resolution >= 1080 ? 6_000_000 : resolution >= 720 ? 3_500_000 : 2_000_000;

  for (const [w, h] of sizes) {
    if (w < 160 || h < 120) continue;
    const bitrate = Math.round((bitrateBase * w * h) / (width * height));
    for (const codec of codecs) {
      for (const latencyMode of ["realtime", undefined]) {
        const config = { codec, width: w, height: h, framerate: fps, bitrate };
        if (latencyMode) config.latencyMode = latencyMode;
        try {
          const result = await VideoEncoder.isConfigSupported(config);
          if (result.supported) return result.config || config;
        } catch {}
      }
    }
  }
  return null;
}

export class DatamoshEngine {
  mode = "webcodecs";

  constructor({ canvas, onStats, onError, onStatus }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.onStats = onStats || (() => {});
    this.onError = onError || console.error;
    this.onStatus = onStatus || (() => {});

    // Hidden camera source. playsInline + muted are required for iOS Safari.
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("webkit-playsinline", "");

    this.stream = null;
    this.encoder = null;
    this.decoder = null;
    this.raf = 0;
    this.running = false;
    this.lastFrameTs = 0;
    this.lastEncodeAt = 0;

    // Effect state (held / latched combined in main.js)
    this.effects = { stretch: false, glide: false, break: false };
    this.stretchFactor = 4;
    this.mirror = true;
    this.autoClean = 0; // seconds, 0 = off
    this.lastCleanAt = 0;
    this.audioReactive = false;
    this.analyser = null;
    this.audioBuf = null;
    this.audioLevel = 0;
    this.needsKeyFrame = true;

    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width: 0,
      height: 0,
      codec: "",
      bitrate: 0,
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
    if (typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined") {
      throw new Error("WebCodecs is not available in this browser — select Auto or Canvas 2D in Settings.");
    }
    if (this.running) await this.stop();
    this.onStatus("requesting");

    const videoConstraints = deviceId
      ? { deviceId: { exact: deviceId } }
      : { facingMode: { ideal: facingMode } };
    videoConstraints.width = { ideal: resolution >= 1080 ? 1920 : 1280 };
    videoConstraints.height = { ideal: resolution >= 1080 ? 1080 : 720 };
    videoConstraints.frameRate = { ideal: fps, max: 60 };

    // Audio is optional: powers the reactive meter & recording.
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

    const encoderConfig = await negotiateConfig(width, height, fps, resolution);
    if (!encoderConfig) {
      throw new Error("No supported WebCodecs encoder found for this camera");
    }
    width = encoderConfig.width;
    height = encoderConfig.height;

    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = "high";
    this.mirror = mirror;

    // Drawing the camera into a regular canvas first bakes in the browser's
    // display orientation (fixes rotated coded buffers on mobile / iOS).
    const copyCanvas = document.createElement("canvas");
    copyCanvas.width = width;
    copyCanvas.height = height;
    const copyCtx = copyCanvas.getContext("2d", { alpha: false });

    let decoderConfigured = false;
    let needsKeyFrame = true;
    let lastChunk = null;
    this.needsKeyFrame = true;
    this.running = true;
    this.lastCleanAt = performance.now();
    this.lastFrameTs = 0;
    this.lastEncodeAt = 0;
    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width,
      height,
      codec: encoderConfig.codec,
      bitrate: encoderConfig.bitrate || 0,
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

    const encoder = new VideoEncoder({
      error: (err) => this.onError(err),
      output: (chunk, metadata) => {
        if (!decoderConfigured) {
          const cfg = metadata?.decoderConfig || {
            codec: encoderConfig.codec,
            width,
            height,
          };
          try {
            decoder.configure(cfg);
            decoderConfigured = true;
            needsKeyFrame = true;
            this.needsKeyFrame = true;
          } catch (err) {
            this.onError(err);
            return;
          }
        }
        if (needsKeyFrame) {
          if (chunk.type !== "key") return;
          needsKeyFrame = false;
          this.needsKeyFrame = false;
        }

        if (this.effects.break || (this.audioReactive && this.audioLevel > 0.58)) {
          // Drop the chunk. Decoder keeps its previous reference frame.
          this.stats.dropped++;
          this.stats.activeEffect = "break";
          return;
        }
        if (this.effects.glide && lastChunk) {
          // Replay the last chunk instead of the new one.
          this.stats.activeEffect = "glide";
          if (decoder.decodeQueueSize < 12) decoder.decode(lastChunk);
          return;
        }

        let factor = this.effects.stretch ? this.stretchFactor : 1;
        if (this.audioReactive && this.audioLevel > 0.2) {
          factor = Math.max(factor, Math.round(2 + this.audioLevel * 20));
        }
        if (decoder.decodeQueueSize < 12) {
          for (let i = 0; i < factor; i++) decoder.decode(chunk);
        }

        lastChunk = chunk;
        this.stats.activeEffect = factor > 1 ? "stretch" : "clean";
        this.stats.multiplier = factor;
      },
    });
    this.encoder = encoder;
    encoder.configure(encoderConfig);

    const frameInterval = 1000 / fps;
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);

      const now = performance.now();
      if (now - this.lastEncodeAt < frameInterval) return;
      if (encoder.encodeQueueSize > 4) return;
      if (decoder.decodeQueueSize > 16) return;

      this.lastEncodeAt = now;
      this._sampleAudio();

      let forceKey = false;
      if (this.autoClean > 0 && now - this.lastCleanAt >= this.autoClean * 1000) {
        forceKey = true;
        this.lastCleanAt = now;
      }
      if (this.needsKeyFrame) forceKey = true;

      copyCtx.drawImage(this.video, 0, 0, width, height);
      const ts = Math.max(Math.round(now * 1000), this.lastFrameTs + 1);
      this.lastFrameTs = ts;
      const frame = new VideoFrame(copyCanvas, { timestamp: ts });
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
    return { width, height, codec: encoderConfig.codec, stream: this.stream };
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
    this.needsKeyFrame = true;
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
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}
