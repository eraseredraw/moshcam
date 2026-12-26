// Camera, geometry and audio helpers shared by both codec backends.

const CAMERA_ERRORS = new Set([
  "NotAllowedError",
  "NotFoundError",
  "NotReadableError",
  "OverconstrainedError",
  "SecurityError",
]);

export function isCameraPermissionError(err) {
  return CAMERA_ERRORS.has(err?.name);
}

export async function openCamera({ resolution = 720, facingMode = "user", deviceId = null, fps = 30 }) {
  const video = deviceId
    ? { deviceId: { exact: deviceId } }
    : { facingMode: { ideal: facingMode } };
  video.width = { ideal: resolution >= 1080 ? 1920 : 1280 };
  video.height = { ideal: resolution >= 1080 ? 1080 : 720 };
  video.frameRate = { ideal: fps, max: 60 };

  const constraints = { video };
  try {
    return await navigator.mediaDevices.getUserMedia({
      ...constraints,
      audio: { echoCancellation: false, noiseSuppression: false },
    });
  } catch (err) {
    if (isCameraPermissionError(err)) throw err;
    return navigator.mediaDevices.getUserMedia({ ...constraints, audio: false });
  }
}

export async function startVideoElement(videoElement, stream) {
  videoElement.srcObject = stream;
  await videoElement.play();
  if (!videoElement.videoWidth) {
    await new Promise((resolve) => {
      videoElement.addEventListener("loadedmetadata", resolve, { once: true });
      setTimeout(resolve, 2000);
    });
  }
  if (!videoElement.videoWidth) {
    throw new Error("No video track available");
  }
}

// Even dimensions for WebCodecs H.264, capped to a sane capture width.
export function fitCaptureSize(video, resolution) {
  const aspect = video.videoWidth / video.videoHeight;
  let width = Math.round((resolution * aspect) / 2) * 2;
  let height = Math.round(resolution / 2) * 2;
  const maxWidth = resolution >= 1080 ? 1920 : 1280;
  if (width > maxWidth) {
    width = maxWidth;
    height = Math.round((width / aspect) / 2) * 2;
  }
  return { width, height };
}

// H.264 macroblocks are 16x16; the short edge follows the quality setting.
export function fitBlockSize(video, resolution) {
  const aspect = video.videoWidth / video.videoHeight;
  const shortEdge = resolution >= 1080 ? 368 : resolution >= 720 ? 272 : 192;
  let width, height;
  if (aspect >= 1) {
    height = shortEdge;
    width = Math.min(640, Math.round((height * aspect) / 16) * 16);
  } else {
    width = shortEdge;
    height = Math.min(640, Math.round((width / aspect) / 16) * 16);
  }
  return {
    width: Math.max(16, Math.round(width / 16) * 16),
    height: Math.max(16, Math.round(height / 16) * 16),
  };
}

export function makeSurface(width, height, { readFrequently = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", {
    alpha: false,
    ...(readFrequently ? { willReadFrequently: true } : {}),
  });
  return { canvas, ctx };
}

export class AudioSensor {
  analyser = null;
  #samples = null;
  #level = 0;

  use(analyser) {
    this.analyser = analyser || null;
    this.#samples = analyser ? new Uint8Array(analyser.fftSize) : null;
  }

  read(active) {
    if (!active || !this.analyser) {
      this.#level *= 0.8;
      return this.#level;
    }
    if (!this.#samples || this.#samples.length !== this.analyser.fftSize) {
      this.#samples = new Uint8Array(this.analyser.fftSize);
    }
    this.analyser.getByteTimeDomainData(this.#samples);
    let energy = 0;
    for (let i = 0; i < this.#samples.length; i++) {
      const v = (this.#samples[i] - 128) / 128;
      energy += v * v;
    }
    const rms = Math.min(1, Math.sqrt(energy / this.#samples.length) * 3.2);
    this.#level = this.#level * 0.65 + rms * 0.35;
    return this.#level;
  }
}
