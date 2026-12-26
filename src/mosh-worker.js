// Off-thread H.264 codec pipeline: minih264 encoder + patched Broadway decoder.

import { ChunkRouter } from "./chunk-router.js";

const ENCODER_URL = new URL("./vendor/h264.wasm", import.meta.url);
const DECODER_URL = new URL("./vendor/broadway-mosh.wasm", import.meta.url);
const BITSTREAM_CAP = 2 * 1024 * 1024;
const GOP_LENGTH = 1000000;

let encoderModulePromise;
let decoderModulePromise;

function compile(url) {
  return fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
      return res.arrayBuffer();
    })
    .then(WebAssembly.compile);
}

let encoder = null;
let decoder = null;
let bitstreamPtr = 0;
let rowsPtr = 0;
let rowStride = 0;
let targetBytes = 0;
let width = 0;
let height = 0;
let router = null;
let pendingFrame = null;
let controls = { stretch: false, glide: false, break: false, audioReactive: false, audioLevel: 0 };
let mirror = true;

const bufferPool = [];
const counters = { encoded: 0, dropped: 0, decoded: 0, activeEffect: "clean", multiplier: 1 };

function acquireBuffer() {
  return bufferPool.pop() || new ArrayBuffer(width * height * 4);
}

function drawYuv(memory, lumaPtr) {
  const buffer = acquireBuffer();
  const rgba = new Uint8ClampedArray(buffer);
  const yPlane = width * height;
  const uvPlane = yPlane >> 2;
  const Y = new Uint8Array(memory, lumaPtr, yPlane);
  const U = new Uint8Array(memory, lumaPtr + yPlane, uvPlane);
  const V = new Uint8Array(memory, lumaPtr + yPlane + uvPlane, uvPlane);
  const chromaCols = width >> 1;

  for (let row = 0; row < height; row += 2) {
    const chromaRow = (row >> 1) * chromaCols;
    for (let col = 0; col < width; col += 2) {
      const ci = chromaRow + (col >> 1);
      const u = U[ci] - 128;
      const v = V[ci] - 128;
      const red = 409 * v;
      const green = -100 * u - 208 * v;
      const blue = 516 * u;
      const destCol = mirror ? width - 2 - col : col;
      for (let dy = 0; dy < 2; dy++) {
        const yi = (row + dy) * width + col;
        let out = ((row + dy) * width + destCol) * 4;
        let c = 298 * (Y[yi] - 16) + 128;
        rgba[out] = (c + red) >> 8;
        rgba[out + 1] = (c + green) >> 8;
        rgba[out + 2] = (c + blue) >> 8;
        rgba[out + 3] = 255;
        c = 298 * (Y[yi + 1] - 16) + 128;
        out += 4;
        rgba[out] = (c + red) >> 8;
        rgba[out + 1] = (c + green) >> 8;
        rgba[out + 2] = (c + blue) >> 8;
        rgba[out + 3] = 255;
      }
    }
  }
  counters.decoded++;
  return buffer;
}

function feedDecoder(chunk) {
  if (chunk.data.length > BITSTREAM_CAP) return;
  new Uint8Array(decoder.memory.buffer, bitstreamPtr, chunk.data.length).set(chunk.data);
  decoder.broadwayPlayStream(chunk.data.length);
}

async function boot(msg) {
  width = msg.width;
  height = msg.height;
  targetBytes = msg.frameBytes;
  mirror = !!msg.mirror;
  bufferPool.length = 0;
  pendingFrame = null;
  Object.assign(counters, { encoded: 0, dropped: 0, decoded: 0, activeEffect: "clean", multiplier: 1 });

  encoderModulePromise ||= compile(ENCODER_URL);
  decoderModulePromise ||= compile(DECODER_URL);
  const [encoderModule, decoderModule] = await Promise.all([encoderModulePromise, decoderModulePromise]);

  encoder = new WebAssembly.Instance(encoderModule, {}).exports;
  encoder._initialize();
  const status = encoder.open(width, height, GOP_LENGTH);
  if (status) throw new Error(`H.264 encoder init failed: ${status}`);
  rowsPtr = encoder.rows();
  rowStride = 1 + width * 4;

  decoder = new WebAssembly.Instance(decoderModule, {
    env: {
      puts: () => 0,
      broadwayOnHeadersDecoded: () => {},
      broadwayOnPictureDecoded: (ptr) => {
        if (pendingFrame) bufferPool.push(pendingFrame);
        pendingFrame = drawYuv(decoder.memory.buffer, ptr);
      },
    },
  }).exports;
  decoder.broadwayInit();
  bitstreamPtr = decoder.broadwayCreateStream(BITSTREAM_CAP);

  router = new ChunkRouter({
    attachDecoder: () => {},
    pushDecoder: (chunk) => feedDecoder(chunk),
    readControls: () => controls,
    signal: (kind, _chunk, repeats) => {
      if (kind === "tear") {
        counters.dropped++;
        counters.activeEffect = "break";
        counters.multiplier = 1;
      } else if (kind === "hold") {
        counters.activeEffect = "glide";
        counters.multiplier = 1;
      } else if (kind === "amplify") {
        counters.activeEffect = "stretch";
        counters.multiplier = repeats;
      } else if (kind === "emit") {
        counters.activeEffect = repeats > 1 ? "stretch" : "clean";
        counters.multiplier = repeats;
      }
    },
  });
  router.setGain(msg.gain || 4);
  router.arm({});

  postMessage({ type: "ready", awaitingKey: router.awaitingKey });
}

function processFrame(msg) {
  if (!encoder || !router) return;
  controls = msg.controls;
  mirror = !!msg.mirror;
  router.setGain(msg.gain);

  const rgba = new Uint8Array(msg.rgba);
  const mem = new Uint8Array(encoder.memory.buffer);
  for (let y = 0; y < height; y++) {
    const row = rowsPtr + y * rowStride;
    mem[row] = 0;
    mem.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
  }

  if (encoder.picture(4)) return reply(null);
  const size = encoder.encode(msg.key ? 1 : 0, targetBytes, 8, 20, 46);
  if (size <= 0) return reply(null);
  const ptr = encoder.data();
  const payload = new Uint8Array(mem.slice(ptr, ptr + size));
  router.ingest({ type: msg.key ? "key" : "delta", data: payload });
  counters.encoded++;
  reply(pendingFrame);
}

function reply(buffer) {
  if (pendingFrame && pendingFrame !== buffer) bufferPool.push(pendingFrame);
  pendingFrame = null;
  const packet = {
    type: buffer ? "frame" : "tick",
    awaitingKey: router.awaitingKey,
    counters: { ...counters },
  };
  if (buffer) {
    packet.buffer = buffer;
    packet.width = width;
    packet.height = height;
    postMessage(packet, [buffer]);
  } else {
    postMessage(packet);
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  try {
    switch (msg.type) {
      case "boot":
        boot(msg).catch((err) => postMessage({ type: "error", message: err?.message || String(err) }));
        break;
      case "frame":
        processFrame(msg);
        break;
      case "resync":
        router?.resync();
        break;
      case "recycle":
        if (msg.buffer?.byteLength === width * height * 4 && bufferPool.length < 4) {
          bufferPool.push(msg.buffer);
        }
        break;
      case "dispose":
        encoder = null;
        decoder = null;
        router = null;
        bufferPool.length = 0;
        pendingFrame = null;
        break;
    }
  } catch (err) {
    postMessage({ type: "error", message: err?.message || String(err) });
  }
};
