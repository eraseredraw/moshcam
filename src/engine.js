// Engine selection: true WebCodecs datamosh where available, universal
// Canvas 2D macroblock engine everywhere else (Firefox for Android, etc.).

import { DatamoshEngine as WebCodecsEngine } from "./webcodecs-engine.js";
import { CanvasDatamoshEngine } from "./canvas-engine.js";

export const WEBCODECS_SUPPORTED =
  typeof window !== "undefined" &&
  typeof VideoEncoder !== "undefined" &&
  typeof VideoDecoder !== "undefined" &&
  typeof VideoFrame !== "undefined";

export const SUPPORTED =
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function createEngine(options, preferredMode = "auto") {
  if (preferredMode === "canvas") return new CanvasDatamoshEngine(options);
  if (preferredMode === "webcodecs") return new WebCodecsEngine(options);
  return WEBCODECS_SUPPORTED
    ? new WebCodecsEngine(options)
    : new CanvasDatamoshEngine(options);
}

export { WebCodecsEngine, CanvasDatamoshEngine };
