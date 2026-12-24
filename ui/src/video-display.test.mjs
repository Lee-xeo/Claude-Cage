import assert from "node:assert/strict";
import test from "node:test";
import {
  CODEC_H264_HIGH,
  CODEC_H264_HIGH_444,
  VIDEO_FLAG_KEYFRAME,
  VIDEO_FRAME_HEADER_BYTES,
  createVideoDisplayClient,
  parseVideoFrame,
  selectWebCodecsConfig,
} from "./video-display.mjs";

function encodePacket(payload, timestampUs, keyframe) {
  const buf = new Uint8Array(VIDEO_FRAME_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint8(0, keyframe ? VIDEO_FLAG_KEYFRAME : 0);
  view.setBigUint64(1, BigInt(timestampUs), false);
  view.setUint32(9, payload.byteLength, false);
  buf.set(payload, VIDEO_FRAME_HEADER_BYTES);
  return buf.buffer;
}

test("parseVideoFrame validates header and payload bounds", () => {
  const payload = new Uint8Array([0, 0, 0, 1, 0x65, 0xaa]);
  const parsed = parseVideoFrame(encodePacket(payload, 987654, true));
  assert.equal(parsed.keyframe, true);
  assert.equal(parsed.timestampUs, 987654);
  assert.deepEqual(Array.from(parsed.payload), Array.from(payload));

  assert.throws(() => parseVideoFrame(new Uint8Array(4)), RangeError);
  assert.throws(() => parseVideoFrame(encodePacket(payload, 1, false).slice(0, -1)), RangeError);
});

test("selectWebCodecsConfig prefers 4:4:4 then falls back to High or null", async () => {
  const prefer444 = await selectWebCodecsConfig({
    VideoDecoderImpl: { isConfigSupported: async (c) => ({ supported: c.codec === CODEC_H264_HIGH_444, config: c }) },
  });
  assert.equal(prefer444?.codec, CODEC_H264_HIGH_444);

  const fallbackHigh = await selectWebCodecsConfig({
    VideoDecoderImpl: { isConfigSupported: async (c) => ({ supported: c.codec === CODEC_H264_HIGH, config: c }) },
  });
  assert.equal(fallbackHigh?.codec, CODEC_H264_HIGH);

  const unsupported = await selectWebCodecsConfig({ VideoDecoderImpl: undefined });
  assert.equal(unsupported, null);
});

test("createVideoDisplayClient gates on keyframe, closes VideoFrame, and falls back on close", async () => {
  const closedFrames = [];
  const drawn = [];
  const fallbacks = [];
  const listeners = {};

  class FakeSocket {
    constructor() { this.binaryType = ""; }
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); }
    close() {}
  }
  class FakeChunk {
    constructor(init) { Object.assign(this, init); }
  }
  class FakeDecoder {
    static async isConfigSupported(c) { return { supported: c.codec === CODEC_H264_HIGH_444, config: c }; }
    constructor(init) { this.output = init.output; this.error = init.error; }
    configure() {}
    decode(chunk) {
      this.output({ chunk, close: () => closedFrames.push(chunk.type) });
    }
    close() {}
  }

  const client = createVideoDisplayClient({
    canvas: { width: 640, height: 360, getContext: () => ({ drawImage: (f) => drawn.push(f.chunk.type) }) },
    url: "ws://127.0.0.1:15910",
    onFallback: (reason) => fallbacks.push(reason),
    VideoDecoderImpl: FakeDecoder,
    EncodedVideoChunkImpl: FakeChunk,
    WebSocketImpl: FakeSocket,
  });

  const started = await client.start();
  assert.equal(started, true);

  // Delta frame before first keyframe must be dropped.
  for (const fn of listeners.message) fn({ data: encodePacket(new Uint8Array([1, 2]), 10, false) });
  assert.equal(client.getStats().droppedBeforeKeyframe, 1);
  assert.equal(drawn.length, 0);

  // Keyframe then delta frame decode and close cleanly.
  for (const fn of listeners.message) fn({ data: encodePacket(new Uint8Array([3, 4]), 20, true) });
  for (const fn of listeners.message) fn({ data: encodePacket(new Uint8Array([5, 6]), 30, false) });
  assert.deepEqual(drawn, ["key", "delta"]);
  assert.deepEqual(closedFrames, ["key", "delta"]);
  assert.equal(client.getStats().framesDecoded, 2);
  assert.equal(client.getStats().keyframes, 1);

  // Close event triggers RFB fallback once.
  for (const fn of listeners.close) fn();
  for (const fn of listeners.close) fn();
  assert.deepEqual(fallbacks, ["websocket_closed"]);
});
