// Universal fallback datamosh engine — works on any browser with getUserMedia
// and Canvas 2D (including Firefox for Android, where WebCodecs is absent).
//
// Instead of manipulating compressed H.264 chunks, this engine keeps a
// persistent macroblock "reference frame" (the decoder's picture) and writes
// only blocks that changed beyond a threshold. The same controls map to the
// same visual language:
//   break   -> stop committing blocks (reference freezes)
//   stretch -> overshoot the delta with gain > 1 (motion smear / color bleed)
//   glide   -> freeze + shear the reference while accumulating deltas, then
//              dump them on release
//   clean   -> full-frame keyframe copy

const BLOCK = 16;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class CanvasDatamoshEngine {
  mode = "canvas";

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
    this.raf = 0;
    this.running = false;
    this.lastTick = 0;
    this.pageVisible = true;

    this.effects = { stretch: false, glide: false, break: false };
    this.stretchFactor = 4;
    this.mirror = true;
    this.autoClean = 0;
    this.lastCleanAt = 0;
    this.audioReactive = false;
    this.analyser = null;
    this.audioBuf = null;
    this.audioLevel = 0;
    this.forceClean = true;
    this.wasGliding = false;
    this.frameCount = 0;

    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width: 0,
      height: 0,
      codec: "CANVAS 2D",
      bitrate: 0,
    };
    this._fpsWindow = 0;
    this._fpsFrames = 0;
    this._onVisibility = () => {
      this.pageVisible = !document.hidden;
      this.lastTick = performance.now();
    };
    document.addEventListener("visibilitychange", this._onVisibility);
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
    // Keep mobile camera capture modest — the macroblock processor runs at
    // even lower internal resolution, so 720p capture is plenty.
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
    let height = Math.min(resolution, 720);
    let width = Math.round((height * aspect) / 2) * 2;
    height = Math.round(height / 2) * 2;
    const maxWidth = 1280;
    if (width > maxWidth) {
      width = maxWidth;
      height = Math.round((width / aspect) / 2) * 2;
    }

    // Internal macroblock working resolution: cheap enough for mid-range phones.
    const procHeight = resolution >= 1080 ? 360 : resolution >= 720 ? 270 : 180;
    let procWidth = Math.round((procHeight * aspect) / 2) * 2;
    procWidth = Math.min(procWidth, 640);

    this.canvas.width = width;
    this.canvas.height = height;
    this.mirror = mirror;
    this.forceClean = true;
    this.wasGliding = false;
    this.frameCount = 0;

    this.srcCanvas = document.createElement("canvas");
    this.srcCanvas.width = procWidth;
    this.srcCanvas.height = procHeight;
    this.srcCtx = this.srcCanvas.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    });

    this.refCanvas = document.createElement("canvas");
    this.refCanvas.width = procWidth;
    this.refCanvas.height = procHeight;
    this.refCtx = this.refCanvas.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    });
    this.refImage = this.refCtx.createImageData(procWidth, procHeight);
    this.pending = new Float32Array(procWidth * procHeight * 4);

    this.running = true;
    document.addEventListener("visibilitychange", this._onVisibility);
    this.lastCleanAt = performance.now();
    this.lastTick = 0;
    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width,
      height,
      codec: "CANVAS 2D",
      bitrate: 0,
    };
    this._fpsWindow = performance.now();
    this._fpsFrames = 0;

    const frameInterval = 1000 / fps;
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (!this.pageVisible) return;
      const now = performance.now();
      if (now - this.lastTick < frameInterval) return;
      this.lastTick = now;
      this._sampleAudio();
      this._process(now);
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
    return { width, height, codec: "CANVAS 2D", stream: this.stream };
  }

  _process(now) {
    const w = this.srcCanvas.width;
    const h = this.srcCanvas.height;
    const srcCtx = this.srcCtx;
    const refCtx = this.refCtx;
    const out = this.ctx;

    this.srcCtx.drawImage(this.video, 0, 0, w, h);
    const src = srcCtx.getImageData(0, 0, w, h).data;
    const ref = this.refImage.data;

    let effect = "clean";
    if (this.forceClean) {
      ref.set(src);
      this.forceClean = false;
      this.wasGliding = false;
      this.pending.fill(0);
      this.lastCleanAt = now;
    } else if (this.autoClean > 0 && now - this.lastCleanAt >= this.autoClean * 1000) {
      ref.set(src);
      this.wasGliding = false;
      this.pending.fill(0);
      this.lastCleanAt = now;
    } else if (this.effects.break || (this.audioReactive && this.audioLevel > 0.58)) {
      effect = "break";
      this.stats.dropped++;
      if (this.wasGliding) {
        this.pending.fill(0);
        this.wasGliding = false;
      }
    } else if (this.effects.glide) {
      effect = "glide";
      this.wasGliding = true;
      // Accumulate changes while the reference picture is frozen.
      for (let i = 0; i < this.pending.length; i += 4) {
        this.pending[i] += (src[i] - ref[i]) * 0.22;
        this.pending[i + 1] += (src[i + 1] - ref[i + 1]) * 0.22;
        this.pending[i + 2] += (src[i + 2] - ref[i + 2]) * 0.22;
      }
      // Slow horizontal shear gives the frozen frame a liquid glide.
      if (this.frameCount % 2 === 0) {
        const shift = 1;
        for (let y = 0; y < h; y++) {
          const row = y * w * 4;
          const dir = y % 2 === 0 ? shift : -shift;
          if (dir > 0) {
            for (let x = w - 1; x > 0; x--) copyPixel(ref, row + x * 4, row + (x - 1) * 4);
          } else {
            for (let x = 0; x < w - 1; x++) copyPixel(ref, row + x * 4, row + (x + 1) * 4);
          }
        }
      }
    } else {
      if (this.wasGliding) {
        // Release accumulated motion — the picture melts at once.
        for (let i = 0; i < this.pending.length; i += 4) {
          const g = 1 + Math.min(6, this.stretchFactor * 0.6);
          ref[i] = ref[i] + this.pending[i] * g;
          ref[i + 1] = ref[i + 1] + this.pending[i + 1] * g;
          ref[i + 2] = ref[i + 2] + this.pending[i + 2] * g;
        }
        this.pending.fill(0);
        this.wasGliding = false;
      }
      const gain = this._gain();
      if (gain > 1.05) effect = "stretch";
      this._commitBlocks(src, ref, w, h, gain, effect === "stretch");
    }

    this.frameCount++;
    this.stats.activeEffect = effect;
    this.stats.encoded++;
    this.stats.decoded++;

    refCtx.putImageData(this.refImage, 0, 0);
    out.save();
    if (this.mirror) {
      out.translate(this.canvas.width, 0);
      out.scale(-1, 1);
    }
    out.imageSmoothingEnabled = false;
    out.drawImage(this.refCanvas, 0, 0, this.canvas.width, this.canvas.height);
    out.restore();
  }

  _gain() {
    let gain = this.effects.stretch ? this.stretchFactor : 1;
    if (this.audioReactive && this.audioLevel > 0.2) {
      gain = Math.max(gain, 1 + this.audioLevel * 8);
    }
    return gain;
  }

  _commitBlocks(src, ref, w, h, gain, shiftBlocks) {
    const threshold = gain > 1.05 ? 9 : 2.5;
    const shift = shiftBlocks ? Math.min(8, Math.floor(gain)) : 0;

    for (let by = 0; by < h; by += BLOCK) {
      const yEnd = Math.min(by + BLOCK, h);
      const rowShift = shiftBlocks ? (by % (BLOCK * 2) === 0 ? shift : -shift) : 0;
      for (let bx = 0; bx < w; bx += BLOCK) {
        const xEnd = Math.min(bx + BLOCK, w);
        let diff = 0;
        let samples = 0;
        for (let y = by; y < yEnd; y += 2) {
          for (let x = bx; x < xEnd; x += 2) {
            const i = (y * w + x) * 4;
            diff +=
              Math.abs(src[i] - ref[i]) +
              Math.abs(src[i + 1] - ref[i + 1]) +
              Math.abs(src[i + 2] - ref[i + 2]);
            samples += 3;
          }
        }
        if (diff / samples < threshold) continue;

        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const sx = clamp(x + rowShift, 0, w - 1);
            const i = (y * w + x) * 4;
            const si = (y * w + sx) * 4;
            ref[i] = ref[i] + gain * (src[si] - ref[i]);
            ref[i + 1] = ref[i + 1] + gain * (src[si + 1] - ref[i + 1]);
            ref[i + 2] = ref[i + 2] + gain * (src[si + 2] - ref[i + 2]);
            ref[i + 3] = 255;
          }
        }
      }
    }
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
    this.forceClean = true;
    this.lastCleanAt = performance.now();
    this.onStatus("clean");
  }

  async stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    document.removeEventListener("visibilitychange", this._onVisibility);
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}

function copyPixel(buf, dst, src) {
  buf[dst] = buf[src];
  buf[dst + 1] = buf[src + 1];
  buf[dst + 2] = buf[src + 2];
}

