// Picks the H.264 backend for the current environment.

import { WebCodecsEngine } from "./webcodecs-engine.js";
import { WasmEngine } from "./wasm-h264-engine.js";

export const hasWebCodecs =
  typeof window !== "undefined" &&
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof VideoFrame !== "undefined";

export const hasCamera =
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function createMoshEngine(options, preferred = "auto") {
  if (preferred === "wasm") return new WasmEngine(options);
  if (preferred === "webcodecs") return new WebCodecsEngine(options);
  return hasWebCodecs ? new WebCodecsEngine(options) : new WasmEngine(options);
}

export { WebCodecsEngine, WasmEngine };
