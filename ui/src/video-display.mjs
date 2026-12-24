export const VIDEO_FRAME_HEADER_BYTES = 13;
export const VIDEO_FLAG_KEYFRAME = 0x01;
export const CODEC_H264_HIGH_444 = "avc1.f40032";
export const CODEC_H264_HIGH = "avc1.640032";

/**
 * Parse a binary video frame emitted by video-stream-bridge.
 * Header layout (big-endian, 13 bytes): [flags:1][timestamp_us:8][payload_len:4].
 */
export function parseVideoFrame(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < VIDEO_FRAME_HEADER_BYTES) {
    throw new RangeError("truncated video frame header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint8(0);
  const timestampUs = Number(view.getBigUint64(1, false));
  const payloadLen = view.getUint32(9, false);
  if (bytes.byteLength !== VIDEO_FRAME_HEADER_BYTES + payloadLen) {
    throw new RangeError("video frame payload length mismatch");
  }
  return {
    keyframe: (flags & VIDEO_FLAG_KEYFRAME) !== 0,
    timestampUs,
    payload: bytes.subarray(VIDEO_FRAME_HEADER_BYTES),
  };
}

/**
 * Negotiate WebCodecs H.264 High 4:4:4 first (crisp text), falling back to
 * standard H.264 High, or null when WebCodecs is unavailable.
 */
export async function selectWebCodecsConfig({
  width = 1920,
  height = 1080,
  VideoDecoderImpl = globalThis.VideoDecoder,
} = {}) {
  if (!VideoDecoderImpl || typeof VideoDecoderImpl.isConfigSupported !== "function") {
    return null;
  }
  for (const codec of [CODEC_H264_HIGH_444, CODEC_H264_HIGH]) {
    try {
      const candidate = { codec, codedWidth: width, codedHeight: height, optimizeForLatency: true };
      const support = await VideoDecoderImpl.isConfigSupported(candidate);
      if (support?.supported) {
        return support.config || candidate;
      }
    } catch {
      // Try next profile.
    }
  }
  return null;
}

/**
 * Create a WebCodecs-backed H.264 viewer client with automatic fallback to RFB.
 * Always closes every VideoFrame after rendering to avoid GPU memory leaks.
 */
export function createVideoDisplayClient({
  canvas,
  url,
  width = 1920,
  height = 1080,
  onFallback = () => {},
  onStats = () => {},
  VideoDecoderImpl = globalThis.VideoDecoder,
  EncodedVideoChunkImpl = globalThis.EncodedVideoChunk,
  WebSocketImpl = globalThis.WebSocket,
} = {}) {
  let disposed = false;
  let socket = null;
  let decoder = null;
  let seenKeyframe = false;
  let fellBack = false;
  let selectedCodec = "";
  const stats = { framesDecoded: 0, keyframes: 0, droppedBeforeKeyframe: 0, codec: "" };

  const triggerFallback = (reason) => {
    if (disposed || fellBack) return;
    fellBack = true;
    cleanup();
    onFallback(reason);
  };

  const cleanup = () => {
    if (socket) {
      try { socket.close(); } catch { /* ignore */ }
      socket = null;
    }
    if (decoder) {
      try { decoder.close(); } catch { /* ignore */ }
      decoder = null;
    }
  };

  const ctx = canvas?.getContext?.("2d") ?? null;

  const start = async () => {
    if (!VideoDecoderImpl || !EncodedVideoChunkImpl || !WebSocketImpl) {
      triggerFallback("webcodecs_unsupported");
      return false;
    }
    const config = await selectWebCodecsConfig({ width, height, VideoDecoderImpl });
    if (!config) {
      triggerFallback("webcodecs_unsupported");
      return false;
    }
    if (disposed) return false;
    selectedCodec = config.codec;
    stats.codec = selectedCodec;

    decoder = new VideoDecoderImpl({
      output(frame) {
        try {
          if (ctx && !disposed) {
            ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
          }
          stats.framesDecoded += 1;
          onStats({ ...stats });
        } finally {
          frame.close();
        }
      },
      error(err) {
        triggerFallback(`decoder_error:${err?.message || "unknown"}`);
      },
    });
    decoder.configure(config);

    socket = new WebSocketImpl(url);
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (disposed || !decoder) return;
      try {
        const frame = parseVideoFrame(event.data);
        if (frame.keyframe) {
          seenKeyframe = true;
          stats.keyframes += 1;
        } else if (!seenKeyframe) {
          stats.droppedBeforeKeyframe += 1;
          return;
        }
        const chunk = new EncodedVideoChunkImpl({
          type: frame.keyframe ? "key" : "delta",
          timestamp: frame.timestampUs,
          data: frame.payload,
        });
        decoder.decode(chunk);
      } catch (err) {
        triggerFallback(`stream_error:${err?.message || "invalid_frame"}`);
      }
    });
    socket.addEventListener("error", () => triggerFallback("websocket_error"));
    socket.addEventListener("close", () => triggerFallback("websocket_closed"));
    return true;
  };

  return {
    start,
    getStats: () => ({ ...stats }),
    dispose() {
      disposed = true;
      cleanup();
    },
  };
}
