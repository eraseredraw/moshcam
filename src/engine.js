// Both engines manipulate compressed H.264 chunks with the same routing logic.

import { DatamoshEngine as WebCodecsEngine } from "./webcodecs-engine.js";
import { WasmH264Engine } from "./wasm-h264-engine.js";

export const WEBCODECS_SUPPORTED =
  typeof window !== "undefined" &&
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof VideoFrame !== "undefined";

export const SUPPORTED =
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function createEngine(options, preferredMode = "auto") {
  if (preferredMode === "wasm") return new WasmH264Engine(options);
  if (preferredMode === "webcodecs") return new WebCodecsEngine(options);
  return WEBCODECS_SUPPORTED
    ? new WebCodecsEngine(options)
    : new WasmH264Engine(options);
}

export { WebCodecsEngine, WasmH264Engine };
