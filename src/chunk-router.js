// Compressed-frame router. The decoder never sees the incoming stream as-is:
// frames are gated, dropped, replayed or multiplied to corrupt its reference
// state. Both codec backends feed this same state machine.

const BASE_REPEATS = 4;
const TEAR_THRESHOLD = 0.58;
const PUSH_THRESHOLD = 0.2;

export class ChunkRouter {
  #ready = false;
  #awaitingKey = true;
  #previous = null;
  #gain = BASE_REPEATS;
  #attachDecoder;
  #pushDecoder;
  #readControls;
  #signal;

  constructor({ attachDecoder, pushDecoder, readControls, signal }) {
    this.#attachDecoder = attachDecoder;
    this.#pushDecoder = pushDecoder;
    this.#readControls = readControls;
    this.#signal = signal || (() => {});
  }

  arm(decoderConfig) {
    this.#attachDecoder(decoderConfig);
    this.#ready = true;
    this.#awaitingKey = true;
    this.#previous = null;
    this.#signal("arm", decoderConfig);
  }

  ingest(chunk, metadata) {
    if (metadata?.decoderConfig && !this.#ready) {
      this.arm(metadata.decoderConfig);
    }
    if (!this.#ready) {
      if (chunk.type === "delta") return;
      throw new Error("AVC decoder configuration missing");
    }
    if (this.#awaitingKey && chunk.type !== "key") return;
    this.#awaitingKey = false;

    const controls = this.#readControls();
    const volume = controls.audioLevel || 0;
    const tearing = controls.break || (controls.audioReactive && volume > TEAR_THRESHOLD);

    if (tearing) {
      this.#signal("tear", chunk, 1);
      return;
    }

    if (controls.glide && this.#previous) {
      this.#signal("hold", this.#previous, 1);
      this.#pushDecoder(this.#previous);
      return;
    }

    this.#previous = chunk;
    let repeats = controls.stretch ? this.#gain : 1;
    if (controls.audioReactive && volume > PUSH_THRESHOLD) {
      repeats = Math.max(repeats, Math.round(2 + volume * 20));
    }
    if (repeats > 1) this.#signal("amplify", chunk, repeats);
    for (let i = 0; i < repeats; i++) this.#pushDecoder(chunk);
    this.#signal("emit", chunk, repeats);
  }

  resync() {
    this.#awaitingKey = true;
  }

  setGain(n) {
    this.#gain = Math.max(1, Math.min(16, Math.round(n) || BASE_REPEATS));
  }

  get gain() {
    return this.#gain;
  }

  get awaitingKey() {
    return this.#awaitingKey;
  }
}
