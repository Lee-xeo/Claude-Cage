import test from "node:test";
import assert from "node:assert/strict";
import { openTerminalStream } from "./terminal-stream.mjs";

function fixture(t, pendingControl = () => false, ended = () => false) {
  const sockets = [],
    written = [],
    pending = [],
    restored = [];
  let readyCount = 0;
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    send(value) {
      this.sent.push(JSON.parse(value));
    }
    message(value) {
      this.onmessage?.({
        data: value instanceof Uint8Array ? value : JSON.stringify(value),
      });
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  const view = openTerminalStream({
    url: () => "ws://localhost/api/terminals/id/stream?connection=local",
    pendingControl,
    write(data, history, done) {
      written.push({ bytes: Buffer.from(data), history });
      pending.push(done);
    },
    restore(mode, done) {
      restored.push(mode);
      done();
    },
    control() {},
    connection() {},
    ended,
    ready() {
      readyCount++;
    },
  });
  return {
    view,
    sockets,
    written,
    restored,
    pending,
    readyCount: () => readyCount,
    flush() {
      while (pending.length) pending.shift()();
    },
  };
}

test("an unexpected close reconnects automatically with backoff, a completed session does not", async (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  f.sockets[0].open();
  f.sockets[0].close();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.ok(f.sockets.length >= 2, "unexpected close must schedule a reconnect");
  f.view.close();
  const afterClose = f.sockets.length;
  f.sockets[afterClose - 1].close();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(f.sockets.length, afterClose, "an explicit close must not reconnect");
});

test("a visible terminal recovers from a stalled renderer without a tab switch", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.view.setVisible(true);
  const first = f.sockets[0];
  first.open();
  first.message({ type: "replay", start: 0, end: 0, generation: "g", lease: "one" });
  first.message(Buffer.from("ok"));
  const burst = Buffer.alloc(1 << 20, 65);
  for (let i = 0; i < 11; i++) first.message(burst);
  assert.deepEqual(first.sent.at(-1), { type: "pause", position: 2 });
  f.flush();
  t.mock.timers.tick(1100);
  assert.equal(f.sockets.length, 2);
  const next = f.sockets[1];
  assert.equal(next.url.searchParams.get("after"), "2");
  assert.equal(next.url.searchParams.get("lease"), "one");
  next.open();
  next.message({ type: "replay", start: 2, end: 6, generation: "g", lease: "two" });
  next.message(Buffer.from("more"));
  f.flush();
  assert.equal(Buffer.concat(f.written.map(x => x.bytes)).toString(), "okmore");
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.close();
});

test("a hidden pane opens no socket and resumes only bytes its xterm hasn't consumed", (t) => {
  const f = fixture(t);
  f.view.setVisible(false);
  assert.equal(f.sockets.length, 0);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  const data = Buffer.alloc(49000, 65);
  one.message({
    type: "replay",
    start: 0,
    end: data.length,
    generation: "current",
    lease: "one",
  });
  one.message(data);
  const accepted = f.written[0].bytes.length;
  assert.equal(
    f.view.readyState,
    WebSocket.CLOSED,
    "input must wait for history parsing",
  );
  assert.ok(accepted > 0 && accepted < data.length);
  f.view.setVisible(false);
  assert.deepEqual(one.sent.at(-1), { type: "pause", position: accepted });
  one.message(Buffer.from("stale"));
  assert.equal(f.written.length, 1);
  f.view.setVisible(true);
  const two = f.sockets[1];
  assert.equal(two.url.searchParams.get("connection"), "local");
  assert.equal(two.url.searchParams.get("after"), String(accepted));
  assert.equal(two.url.searchParams.get("lease"), "one");
  two.open();
  two.message({
    type: "replay",
    start: accepted,
    end: data.length,
    generation: "current",
    lease: "two",
  });
  two.message(data.subarray(accepted));
  two.message(Buffer.from("live"));
  f.flush();
  assert.deepEqual(
    Buffer.concat(f.written.filter((x) => x.history).map((x) => x.bytes)),
    data,
  );
  assert.equal(
    Buffer.concat(
      f.written.filter((x) => !x.history).map((x) => x.bytes),
    ).toString(),
    "live",
  );
  assert.deepEqual(two.sent, [{ type: "caught-up" }]);
  assert.equal(f.view.readyState, WebSocket.OPEN);
  assert.deepEqual(f.restored, []);
  f.view.close();
});

test("failed authorization cannot reveal a cached screen, and a new unlock resets it", (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  one.message({
    type: "replay",
    start: 0,
    end: 0,
    generation: "before-lock",
    lease: "first",
  });
  one.message(Buffer.from("private"));
  f.flush();
  f.view.setVisible(false);
  const shown = f.readyCount();
  f.view.setVisible(true);
  f.sockets[1].close(); // server rejected the HTTP upgrade
  assert.equal(f.readyCount(), shown);
  f.view.reconnect();
  const latest = f.sockets[2];
  latest.open();
  assert.equal(f.readyCount(), shown);
  latest.message({
    type: "replay",
    start: 99,
    end: 103,
    generation: "after-unlock",
    lease: "next",
    reset: true,
  });
  assert.deepEqual(f.restored, ["reset"]);
  assert.equal(f.view.readyState, WebSocket.CLOSED);
  latest.message(Buffer.from("tail"));
  f.flush();
  assert.ok(f.readyCount() > shown);
  assert.equal(f.view.readyState, WebSocket.OPEN);
  f.view.close();
});

test("a partial historical control keeps its guard until new live controls, including a split UTF-8 C1", (t) => {
  const f = fixture(t, () => true);
  f.view.setVisible(true);
  const socket = f.sockets[0];
  socket.open();
  socket.message({ type: "history" });
  socket.message(Buffer.from("\x1b]52;c;c3RhbGU="));
  socket.message(Buffer.from([7, 0xc2]));
  socket.message(Buffer.from([0x9b, 0x63])); // fresh C1 CSI followed by DA
  f.flush();
  assert.deepEqual(
    f.written
      .map(({ bytes, history }) => [Array.from(bytes), history])
      .slice(1),
    [
      [[7, 0xc2], true],
      [[0x9b], true],
      [[0x63], false],
    ],
  );
  f.view.close();
});

test("an overflow marks the gap, while an older server's replay is treated as fresh history", (t) => {
  const f = fixture(t);
  f.view.setVisible(true);
  const one = f.sockets[0];
  one.open();
  one.message({
    type: "replay",
    start: 0,
    end: 0,
    generation: "current",
    lease: "one",
  });
  f.view.setVisible(false);
  f.view.setVisible(true);
  const two = f.sockets[1];
  two.open();
  two.message({
    type: "replay",
    start: 45,
    end: 49,
    generation: "current",
    lease: "two",
    gap: true,
  });
  two.message(Buffer.from("tail"));
  two.message(Buffer.from("now"));
  f.flush();
  assert.deepEqual(f.restored, ["gap"]);
  f.view.setVisible(false);
  f.view.setVisible(true);
  const legacy = f.sockets[2];
  legacy.open();
  legacy.message({ type: "history" });
  legacy.message(Buffer.from("old"));
  legacy.message(Buffer.from("new"));
  f.flush();
  assert.deepEqual(f.restored, ["gap", "reset"]);
  assert.deepEqual(
    f.written.map((x) => [x.bytes.toString(), x.history]),
    [
      ["tail", true],
      ["now", false],
      ["old", true],
      ["new", false],
    ],
  );
  f.view.close();
});

for (const mode of ["gap", "reset"]) {
  test(`a pending ${mode} survives another hide before xterm can paint it`, (t) => {
    const f = fixture(t);
    try {
      f.view.setVisible(true);
      const first = f.sockets.at(-1);
      first.open();
      first.message({
        type: "replay",
        start: 0,
        end: 0,
        generation: "g",
        lease: "one",
      });
      first.message(Buffer.from("old output"));
      assert.equal(f.pending.length, 1, "xterm write still in flight");
      f.view.setVisible(false);
      f.view.setVisible(true);
      const gap = f.sockets.at(-1);
      gap.open();
      gap.message({
        type: "replay",
        start: 100,
        end: 104,
        generation: "g",
        lease: "two",
        [mode]: true,
      });
      assert.deepEqual(
        f.restored,
        [],
        "queued restoration cannot paint while old xterm write is pending",
      );
      f.view.setVisible(false);
      assert.deepEqual(gap.sent.at(-1), { type: "pause", position: 100 });
      f.flush();
      f.view.setVisible(true);
      const resumed = f.sockets.at(-1);
      resumed.open();
      resumed.message({
        type: "replay",
        start: 100,
        end: 104,
        generation: "g",
        lease: "three",
      });
      resumed.message(Buffer.from("tail"));
      f.flush();
      assert.deepEqual(
        f.restored,
        [mode],
        "restore the screen before resumed output",
      );
      assert.equal(
        Buffer.concat(f.written.map((x) => x.bytes)).toString(),
        "old outputtail",
      );
    } finally {
      f.view.close();
    }
  });
}

test("a modern stream fetches missing final output after the terminal catalog reports exit", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = false;
  const f = fixture(t, () => false, () => ended);
  try {
    f.view.setVisible(true);
    const first = f.sockets[0];
    first.open();
    first.message({ type: "replay", start: 0, end: 0, generation: "g", lease: "one" });
    first.message(Buffer.from("before"));
    // A separate catalog poll can observe process exit before the final
    // WebSocket output or terminal-end message arrives.
    ended = true;
    first.close();
    f.flush();
    t.mock.timers.tick(1100);
    assert.equal(f.sockets.length, 2, "the end frame was not received; recover the remaining output");
    const next = f.sockets[1];
    assert.equal(next.url.searchParams.get("after"), "6");
    next.open();
    next.message({ type: "replay", start: 6, end: 11, generation: "g", lease: "one" });
    next.message(Buffer.from("final"));
    next.message({ type: "terminal-end" });
    next.close();
    f.flush();
    assert.equal(Buffer.concat(f.written.map(x => x.bytes)).toString(), "beforefinal");
    t.mock.timers.tick(30000);
    assert.equal(f.sockets.length, 2, "a confirmed complete stream must not reconnect");
  } finally {
    f.view.close();
  }
});

function exitedModernStream(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = false;
  const f = fixture(t, () => false, () => ended);
  f.view.setVisible(true);
  const first = f.sockets[0];
  first.open();
  first.message({ type: "replay", start: 0, end: 0, generation: "g", lease: "one" });
  first.message(Buffer.from("before"));
  f.flush();
  ended = true;
  first.close();
  return f;
}

test("an exited modern stream still fetches its tail after a reconnect fails before the handshake", (t) => {
  const f = exitedModernStream(t);
  try {
    t.mock.timers.tick(1000);
    assert.equal(f.sockets.length, 2);
    f.sockets[1].close(); // rejected before open, so no replay message
    t.mock.timers.tick(1999);
    assert.equal(f.sockets.length, 2, "backoff still applies");
    t.mock.timers.tick(1);
    assert.equal(f.sockets.length, 3, "one failed handshake must not abandon the tail");
    const next = f.sockets[2];
    assert.equal(next.url.searchParams.get("after"), "6");
    assert.equal(next.url.searchParams.get("generation"), "g");
    assert.equal(next.url.searchParams.get("lease"), "one");
    next.open();
    next.message({ type: "replay", start: 6, end: 11, generation: "g", lease: "one" });
    next.message(Buffer.from("final"));
    next.message({ type: "terminal-end" });
    next.close();
    f.flush();
    assert.equal(Buffer.concat(f.written.map(x => x.bytes)).toString(), "beforefinal");
    assert.deepEqual(f.restored, []);
    t.mock.timers.tick(60000);
    assert.equal(f.sockets.length, 3, "a confirmed complete stream must not reconnect");
  } finally {
    f.view.close();
  }
});

test("a dismissed modern session stops retrying, but can be reconnected explicitly", (t) => {
  const f = exitedModernStream(t);
  try {
    t.mock.timers.tick(1000);
    for (const delay of [2000, 4000, 8000, 15000, 15000, 15000]) {
      const count = f.sockets.length;
      f.sockets.at(-1).close();
      t.mock.timers.tick(delay - 1);
      assert.equal(f.sockets.length, count);
      t.mock.timers.tick(1);
      assert.equal(f.sockets.length, count + 1);
    }
    f.sockets.at(-1).close();
    t.mock.timers.tick(60000);
    assert.equal(f.sockets.length, 8, "a missing session must not be retried forever");

    f.view.reconnect();
    assert.equal(f.sockets.length, 9);
    assert.equal(f.sockets[8].url.searchParams.get("after"), "6");
    f.sockets[8].close();
    t.mock.timers.tick(1000);
    assert.equal(f.sockets.length, 10, "an explicit reconnect gets a fresh retry budget");
    f.sockets[9].close();
    f.view.close();
    t.mock.timers.tick(60000);
    assert.equal(f.sockets.length, 10, "destroying the view cancels its pending retry");
  } finally {
    f.view.close();
  }
});

test("a service downgraded to legacy does not inherit modern exit retries", (t) => {
  const f = exitedModernStream(t);
  try {
    t.mock.timers.tick(1000);
    const legacy = f.sockets[1];
    legacy.open();
    legacy.message({ type: "history" });
    legacy.message(Buffer.from("done"));
    legacy.close();
    f.flush();
    t.mock.timers.tick(60000);
    assert.equal(f.sockets.length, 2);
  } finally {
    f.view.close();
  }
});

test("a legacy closed terminal does not retry without a terminal-end control", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, () => false, () => true);
  try {
    f.view.setVisible(true);
    f.sockets[0].open();
    f.sockets[0].message({ type: "history" });
    f.sockets[0].message(Buffer.from("done"));
    f.sockets[0].close();
    f.flush();
    t.mock.timers.tick(30000);
    assert.equal(f.sockets.length, 1);
  } finally {
    f.view.close();
  }
});

test("renderer overflow still recovers modern output when the catalog says exited", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = false;
  const f = fixture(t, () => false, () => ended);
  try {
    f.view.setVisible(true);
    const first = f.sockets[0];
    first.open();
    first.message({ type: "replay", start: 0, end: 0, generation: "g", lease: "one" });
    first.message(Buffer.from("ok"));
    ended = true;
    const burst = Buffer.alloc(1 << 20, 65);
    for (let i = 0; i < 10; i++) first.message(burst);
    const final = Buffer.from(burst);
    final.write("last", final.length - 4);
    first.message(final);
    assert.deepEqual(first.sent.at(-1), { type: "pause", position: 2 });
    f.flush();
    t.mock.timers.tick(1100);
    assert.equal(f.sockets.length, 2, "catalog exit must not suppress overflow recovery");
    const next = f.sockets[1];
    assert.equal(next.url.searchParams.get("after"), "2");
    next.open();
    const end = 2 + 11 * burst.length;
    const retained = final.subarray(final.length - (512 << 10));
    next.message({ type: "replay", start: end - retained.length, end, generation: "g", lease: "one", gap: true });
    next.message(retained);
    next.message({ type: "terminal-end" });
    next.close();
    f.flush();
    assert.deepEqual(f.restored, ["gap"]);
    assert.deepEqual(Buffer.concat(f.written.map(x => x.bytes)), Buffer.concat([Buffer.from("ok"), retained]));
  } finally {
    f.view.close();
  }
});
