// H.264 chunk datamosh engine on WebAssembly (minih264 encoder + Broadway decoder).
// Same compressed-chunk manipulation as Supermosh Live, without WebCodecs.

import { createDatamoshCore } from "./datamosh-core.js";

const ENCODER_URL = new URL("./vendor/h264.wasm", import.meta.url);
const DECODER_URL = new URL("./vendor/broadway-mosh.wasm", import.meta.url);
const STREAM_SIZE = 2 * 1024 * 1024;

let encoderModulePromise;
let decoderModulePromise;

function loadModule(url) {
  return fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
      return res.arrayBuffer();
    })
    .then((bytes) => WebAssembly.compile(bytes));
}

export class WasmH264Engine {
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
    this.encoder = null;
    this.decoder = null;
    this.decoderStream = 0;
    this.core = null;
    this.raf = 0;
    this.running = false;
    this.lastEncodeAt = 0;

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
    this.imageData = null;

    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width: 0,
      height: 0,
      codec: "H264 WASM",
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

    // Coded dimensions must be multiples of 16 (H.264 macroblocks).
    // Short side scales with the resolution setting, in either orientation.
    const aspect = this.video.videoWidth / this.video.videoHeight;
    const shortSide = resolution >= 1080 ? 368 : resolution >= 720 ? 272 : 192;
    let width, height;
    if (aspect >= 1) {
      height = shortSide;
      width = Math.min(640, Math.round((height * aspect) / 16) * 16);
    } else {
      width = shortSide;
      height = Math.min(640, Math.round((width / aspect) / 16) * 16);
    }
    width = Math.max(16, Math.round(width / 16) * 16);
    height = Math.max(16, Math.round(height / 16) * 16);

    this.canvas.width = width;
    this.canvas.height = height;
    this.mirror = mirror;
    this.forceKey = true;
    this.imageData = this.ctx.createImageData(width, height);

    const camCopyCanvas = document.createElement("canvas");
    camCopyCanvas.width = width;
    camCopyCanvas.height = height;
    const camCopyCtx = camCopyCanvas.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    });

    encoderModulePromise ||= loadModule(ENCODER_URL);
    decoderModulePromise ||= loadModule(DECODER_URL);
    const [encoderModule, decoderModule] = await Promise.all([
      encoderModulePromise,
      decoderModulePromise,
    ]);

    const enc = new WebAssembly.Instance(encoderModule, {}).exports;
    enc._initialize();
    const openErr = enc.open(width, height, 1000000);
    if (openErr) throw new Error(`H.264 encoder open failed: ${openErr}`);
    const rowsPtr = enc.rows();
    const encMem = () => new Uint8Array(enc.memory.buffer);
    const rowStride = 1 + width * 4;
    const frameBytes = Math.min(24000, Math.max(3000, Math.round(width * height * 0.08)));
    this.encoder = enc;

    let dec;
    const onPicture = (ptr, w, h) => this._paintYuv(dec.memory.buffer, ptr, w, h);
    const decInstance = new WebAssembly.Instance(decoderModule, {
      env: {
        puts: () => 0,
        broadwayOnHeadersDecoded: () => {},
        broadwayOnPictureDecoded: onPicture,
      },
    });
    dec = decInstance.exports;
    this.decoder = dec;
    dec.broadwayInit();
    this.decoderStream = dec.broadwayCreateStream(STREAM_SIZE);

    this.running = true;
    this.lastCleanAt = performance.now();
    this.lastEncodeAt = 0;
    this.stats = {
      fps: 0,
      encoded: 0,
      dropped: 0,
      decoded: 0,
      activeEffect: "clean",
      width,
      height,
      codec: "H264 WASM",
    };
    this._fpsWindow = performance.now();
    this._fpsFrames = 0;

    this.core = createDatamoshCore({
      configureDecoder: () => {},
      decode: (chunk) => this._decodeChunk(chunk),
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
    this.core.configure({});

    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);

      const now = performance.now();
      if (now - this.lastEncodeAt < 1000 / fps) return;
      this.lastEncodeAt = now;
      this._sampleAudio();

      let forceKey = this.forceKey || this.core.needsKeyFrame;
      this.forceKey = false;
      if (this.autoClean > 0 && now - this.lastCleanAt >= this.autoClean * 1000) {
        forceKey = true;
        this.lastCleanAt = now;
      }

      camCopyCtx.drawImage(this.video, 0, 0, width, height);
      const rgba = camCopyCtx.getImageData(0, 0, width, height).data;
      const m = encMem();
      for (let y = 0; y < height; y++) {
        const row = rowsPtr + y * rowStride;
        m[row] = 0;
        m.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
      }
      if (enc.picture(4)) return;
      const size = enc.encode(forceKey ? 1 : 0, frameBytes, 8, 20, 46);
      if (size <= 0) return;
      const ptr = enc.data();
      const data = encMem().slice(ptr, ptr + size);
      this.core.onChunk(
        { type: forceKey ? "key" : "delta", data },
      );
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
    return { width, height, codec: "H264 WASM", stream: this.stream };
  }

  _decodeChunk(chunk) {
    if (chunk.data.length > STREAM_SIZE) return;
    new Uint8Array(this.decoder.memory.buffer, this.decoderStream, chunk.data.length).set(chunk.data);
    this.decoder.broadwayPlayStream(chunk.data.length);
  }

  _paintYuv(buffer, ptr, w, h) {
    if (w !== this.canvas.width || h !== this.canvas.height) return;
    if (!this.imageData || this.imageData.width !== w || this.imageData.height !== h) {
      this.imageData = this.ctx.createImageData(w, h);
    }
    const out = this.imageData.data;
    const ySize = w * h;
    const uvSize = ySize >> 2;
    const Y = new Uint8Array(buffer, ptr, ySize);
    const U = new Uint8Array(buffer, ptr + ySize, uvSize);
    const V = new Uint8Array(buffer, ptr + ySize + uvSize, uvSize);
    const uvRow = w >> 1;
    const mirror = this.mirror;

    for (let py = 0; py < h; py += 2) {
      const uvBase = (py >> 1) * uvRow;
      for (let x = 0; x < w; x += 2) {
        const ui = uvBase + (x >> 1);
        const u = U[ui] - 128;
        const v = V[ui] - 128;
        const rr = 409 * v;
        const gg = -100 * u - 208 * v;
        const bb = 516 * u;
        const dx = mirror ? w - 2 - x : x;
        for (let dy = 0; dy < 2; dy++) {
          const yi = (py + dy) * w + x;
          let o = ((py + dy) * w + dx) * 4;
          let c = 298 * (Y[yi] - 16) + 128;
          out[o] = (c + rr) >> 8;
          out[o + 1] = (c + gg) >> 8;
          out[o + 2] = (c + bb) >> 8;
          out[o + 3] = 255;
          c = 298 * (Y[yi + 1] - 16) + 128;
          o += 4;
          out[o] = (c + rr) >> 8;
          out[o + 1] = (c + gg) >> 8;
          out[o + 2] = (c + bb) >> 8;
          out[o + 3] = 255;
        }
      }
    }
    this.ctx.putImageData(this.imageData, 0, 0);
    this.stats.decoded++;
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
    this.encoder = null;
    this.decoder = null;
    this.decoderStream = 0;
    this.core = null;
    this.imageData = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    this.video.srcObject = null;
    this.onStatus("stopped");
  }
}
