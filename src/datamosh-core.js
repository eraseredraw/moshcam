// Exact chunk-routing logic of Supermosh Live (src/v3/Live.tsx).
// Compressed frames are never re-encoded: the decoder receives dropped,
// repeated or replayed chunks, so its reference frame drifts for real.

export function createDatamoshCore({ configureDecoder, decode, getEffects, onEvent }) {
  let decoderConfigured = false;
  let needsKeyFrame = true;
  let lastChunk = null;
  let stretchFactor = 4;

  const configure = (decoderConfig) => {
    configureDecoder(decoderConfig);
    decoderConfigured = true;
    needsKeyFrame = true;
    lastChunk = null;
    onEvent?.("configure", decoderConfig);
  };

  const onChunk = (chunk, metadata) => {
    if (metadata?.decoderConfig && !decoderConfigured) {
      configure(metadata.decoderConfig);
    }
    if (!decoderConfigured) {
      if (chunk.type === "delta") return;
      throw new Error("The encoder did not provide a decoder configuration for AVC.");
    }
    if (needsKeyFrame && chunk.type !== "key") return;
    needsKeyFrame = false;

    const fx = getEffects();

    // Break: drop this chunk. Decoder keeps its previous reference frame.
    if (fx.break || (fx.audioReactive && fx.audioLevel > 0.58)) {
      onEvent?.("break", chunk);
      return;
    }

    // Glide: replay the previous chunk instead of the incoming one.
    if (fx.glide && lastChunk) {
      onEvent?.("glide", lastChunk);
      decode(lastChunk);
      return;
    }

    lastChunk = chunk;

    // Stretch: decode the same delta chunk `stretchFactor` times.
    let factor = fx.stretch ? stretchFactor : 1;
    if (fx.audioReactive && fx.audioLevel > 0.2) {
      factor = Math.max(factor, Math.round(2 + fx.audioLevel * 20));
    }
    if (factor > 1) onEvent?.("stretch", chunk, factor);
    for (let i = 0; i < factor; i++) decode(chunk);
    onEvent?.("decoded", chunk, factor);
  };

  const clean = () => {
    needsKeyFrame = true;
  };

  return {
    configure,
    onChunk,
    clean,
    setStretchFactor(n) {
      stretchFactor = Math.max(1, Math.min(16, Math.round(n)));
    },
    get stretchFactor() {
      return stretchFactor;
    },
    get needsKeyFrame() {
      return needsKeyFrame;
    },
  };
}
