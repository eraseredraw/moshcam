// Records the already-moshed canvas (+ optional mic audio) with MediaRecorder.
// Everything stays on the device; no upload, no server.

const MIME_CANDIDATES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01E",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function pickMime() {
  if (typeof MediaRecorder === "undefined") return null;
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) || "";
}

export class ClipRecorder {
  constructor(canvas) {
    this.canvas = canvas;
    this.recorder = null;
    this.chunks = [];
    this.startedAt = 0;
    this.mime = "";
    this.resolveStop = null;
    this.rejectStop = null;
  }

  get active() {
    return !!this.recorder && this.recorder.state === "recording";
  }

  start(audioTrack = null) {
    if (this.active) return this.mime;
    const capture = this.canvas.captureStream || this.canvas.mozCaptureStream;
    if (!capture) {
      throw new Error("canvas.captureStream() is not supported in this browser");
    }
    const mime = pickMime();
    if (mime === null) {
      throw new Error("MediaRecorder is not supported in this browser");
    }
    this.chunks = [];
    const makeVideo = () => capture.call(this.canvas, 30);
    return this._begin(makeVideo(), audioTrack, mime, makeVideo);
  }

  _begin(videoStream, audioTrack, mime, makeVideo) {
    const tracks = [...videoStream.getVideoTracks()];
    if (audioTrack && audioTrack.readyState === "live") {
      tracks.push(audioTrack);
    }
    const stream = new MediaStream(tracks);
    const options = mime ? { mimeType: mime, videoBitsPerSecond: 3_000_000 } : {};

    let recorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch (err) {
      videoStream.getTracks().forEach((t) => t.stop());
      // Some mobile browsers reject mixed canvas+mic streams or a specific MIME.
      if (audioTrack) return this._begin(makeVideo(), audioTrack, "", makeVideo);
      throw err;
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) this.chunks.push(e.data);
    };
    recorder.onerror = (e) => {
      const err = e.error || new Error("Recording failed");
      if (this.rejectStop) this.rejectStop(err);
      this.rejectStop = null;
      this.resolveStop = null;
    };
    recorder.onstop = () => {
      videoStream.getTracks().forEach((t) => t.stop());
      const type = this.mime || recorder.mimeType || "video/webm";
      const blob = new Blob(this.chunks, { type });
      this.chunks = [];
      const resolve = this.resolveStop;
      this.resolveStop = null;
      this.rejectStop = null;
      if (resolve) {
        resolve({
          blob,
          url: URL.createObjectURL(blob),
          ext: type.includes("mp4") ? "mp4" : "webm",
          mime: type,
          duration: (performance.now() - this.startedAt) / 1000,
          size: blob.size,
        });
      }
    };

    this.recorder = recorder;
    this.mime = mime;
    this.startedAt = performance.now();
    try {
      recorder.start(250);
    } catch (err) {
      videoStream.getTracks().forEach((t) => t.stop());
      if (audioTrack) return this._begin(makeVideo(), null, "", makeVideo);
      throw err;
    }
    return mime || recorder.mimeType || "default";
  }

  stop() {
    if (!this.recorder || this.recorder.state === "inactive") {
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
      this.recorder.stop();
    });
  }

  snapshot() {
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((blob) => {
        if (!blob) return reject(new Error("Could not capture frame"));
        const url = URL.createObjectURL(blob);
        resolve({ blob, url });
      }, "image/png");
    });
  }
}

export function downloadBlob(url, filename) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}

export function stamp(prefix = "moshcam") {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${prefix}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
