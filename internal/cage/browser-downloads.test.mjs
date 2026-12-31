import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadManager } from "./browser-downloads.mjs";

function fixture(t, save) {
  const directory = mkdtempSync(join(tmpdir(), "cage-download-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { directory, save };
  const manager = new DownloadManager(options);
  const begin = (name = "report.txt") => {
    const id = randomUUID();
    manager.begin(id, name);
    writeFileSync(join(directory, "Downloads", id), "complete source");
    return id;
  };
  return { directory, options, manager, begin };
}

function completed(manager, id) {
  manager.progress({ guid: id, state: "completed", receivedBytes: 15, totalBytes: 15 });
  return manager.queue;
}

test("failed saves persist and can be retried after controller restart", async t => {
  let attempts = 0;
  const f = fixture(t, async (id, name) => {
    if (++attempts === 1) throw new Error("共享连接暂时不可用");
    unlinkSync(join(f.directory, "Downloads", id));
    return { ok: true, path: `/shared/Downloads/${name}`, name, bytes: 15 };
  });
  const id = f.begin();
  await completed(f.manager, id);
  assert.equal(f.manager.snapshot()[0].state, "failed");
  assert.equal(f.manager.snapshot()[0].retryable, true);
  assert.equal(statSync(join(f.directory, "download-state.json")).mode & 0o777, 0o600);
  const reopened = new DownloadManager(f.options);
  assert.equal(reopened.snapshot()[0].id, id);
  assert.equal(reopened.snapshot()[0].retryable, true);
  assert.deepEqual(reopened.retry(id), { ok: true });
  assert.deepEqual(reopened.retry(id), { ok: true }, "duplicate retry should not enqueue another copy");
  await reopened.queue;
  assert.equal(attempts, 2);
  assert.equal(reopened.snapshot()[0].state, "saved");
  assert.equal(reopened.snapshot()[0].path, "/shared/Downloads/report.txt");
  assert.equal(new DownloadManager(f.options).snapshot()[0].state, "saved");
});

test("a temporary lookup failure on restart preserves a completed download for retry", async t => {
  let attempts = 0;
  const f = fixture(t, async (id, name) => {
    if (++attempts === 1) throw new Error("共享连接暂时不可用");
    assert.equal(readFileSync(join(f.directory, "Downloads", id), "utf8"), "complete source");
    return { ok: true, path: "/shared/Downloads/" + name };
  });
  const id = f.begin();
  await completed(f.manager, id);
  const lstat = fs.lstatSync;
  const lookup = t.mock.method(fs, "lstatSync", (path, ...args) => {
    if (path !== join(f.directory, "Downloads", id)) return lstat(path, ...args);
    throw Object.assign(new Error("access denied"), { code: "EACCES" });
  });
  syncBuiltinESMExports();
  try {
    const unavailable = new DownloadManager(f.options);
    assert.equal(unavailable.snapshot()[0].retryable, true);
    assert.throws(() => unavailable.sourceFile(id), /源文件/);
    assert.throws(() => unavailable.retry(id), /暂时无法读取/);
    assert.throws(() => unavailable.discard(id), /暂时无法读取/);
    await unavailable.queue;
    assert.equal(attempts, 1);
  } finally { lookup.mock.restore(); syncBuiltinESMExports(); }
  const reopened = new DownloadManager(f.options);
  assert.equal(reopened.snapshot()[0].retryable, true);
  assert.equal(reopened.sourceFile(id), join(f.directory, "Downloads", id));
  reopened.retry(id);
  reopened.retry(id);
  await reopened.queue;
  assert.equal(attempts, 2);
  assert.equal(reopened.snapshot()[0].state, "saved");
});

test("interrupted copies are retryable only with a complete source, interrupted downloads are not", async t => {
  let release;
  const f = fixture(t, () => new Promise(resolve => { release = resolve; }));
  const saving = f.begin();
  completed(f.manager, saving);
  await Promise.resolve();
  const downloading = f.begin("partial.txt");
  const reopened = new DownloadManager(f.options);
  const records = reopened.snapshot();
  assert.equal(records.find(r => r.id === saving).retryable, true);
  assert.equal(records.find(r => r.id === downloading).retryable, false);
  assert.ok(records.every(r => r.state === "failed"));
  unlinkSync(join(f.directory, "Downloads", saving));
  assert.throws(() => reopened.retry(saving), /源文件/);
  release({ ok: false, error: "interrupted" });
  await f.manager.queue;
});

test("finished download history stays bounded without losing current transfers", async t => {
  const f = fixture(t, async (_id, name) => ({ ok: true, path: `/shared/Downloads/${name}`, name }));
  const active = f.begin("still-downloading.txt");
  for (let i = 0; i < 60; i++) await completed(f.manager, f.begin(`${i}.txt`));
  const records = f.manager.snapshot();
  assert.equal(records.filter(r => r.state === "saved").length, 50);
  assert.ok(records.some(r => r.id === active && r.state === "downloading"));
  assert.equal(JSON.parse(readFileSync(join(f.directory, "download-state.json"))).length, 51);
  assert.ok(records.every(r => !("sourceReady" in r) && !("url" in r)));
});

test("recoverable failed downloads survive ordinary history pruning and restart until saved or discarded", async t => {
  let failFirst = true;
  const f = fixture(t, async (id, name) => {
    if (name === "precious.zip" && failFirst) throw new Error("共享目录暂时不可写");
    unlinkSync(join(f.directory, "Downloads", id));
    return { ok: true, path: `/shared/Downloads/${name}`, name, bytes: 15 };
  });
  const failedId = f.begin("precious.zip");
  await completed(f.manager, failedId);
  assert.equal(f.manager.snapshot()[0].retryable, true);

  // Save 60 newer downloads (exceeding the 50-item ordinary history limit).
  for (let i = 0; i < 60; i++) await completed(f.manager, f.begin(`other-${i}.txt`));

  // Recoverable failed download remains visible, retryable, and accessible across restarts.
  const reopened = new DownloadManager(f.options);
  const retained = reopened.snapshot().find(r => r.id === failedId);
  assert.ok(retained, "recoverable failed download was pruned out of history");
  assert.equal(retained.state, "failed");
  assert.equal(retained.retryable, true);
  assert.equal(reopened.sourceFile(failedId), join(f.directory, "Downloads", failedId));
  assert.equal(reopened.snapshot().filter(r => r.state === "saved").length, 50);

  // Once retried and saved, it enters ordinary history and can be pruned after 50 newer saves.
  failFirst = false;
  assert.deepEqual(reopened.retry(failedId), { ok: true });
  await reopened.queue;
  assert.equal(reopened.snapshot().find(r => r.id === failedId).state, "saved");
  for (let i = 0; i < 55; i++) {
    const id = randomUUID();
    reopened.begin(id, `after-${i}.txt`);
    writeFileSync(join(f.directory, "Downloads", id), "complete source");
    await completed(reopened, id);
  }
  assert.equal(reopened.snapshot().find(r => r.id === failedId), undefined);
});

test("discarding a recoverable failed download removes its staged file and returns it to normal history", async t => {
  const f = fixture(t, async () => { throw new Error("共享目录暂时不可写"); });
  const id = f.begin("stale.bin");
  await completed(f.manager, id);
  const staged = join(f.directory, "Downloads", id);
  assert.equal(f.manager.sourceFile(id), staged);
  assert.deepEqual(f.manager.discard(id), { ok: true });
  assert.throws(() => statSync(staged), { code: "ENOENT" });
  const record = f.manager.snapshot().find(r => r.id === id);
  assert.equal(record.state, "canceled");
  assert.equal(record.retryable, false);
  assert.throws(() => f.manager.retry(id), /源文件/);
  assert.throws(() => f.manager.sourceFile(id), /源文件/);
  assert.throws(() => f.manager.discard(id), /仅支持丢弃/);
});

test("recoverable failed download capacity rejects new downloads without discarding existing files", async t => {
  const canceled = [];
  const f = fixture(t, async () => { throw new Error("共享目录暂时不可写"); });
  f.manager.cancel = id => canceled.push(id);
  const ids = [];
  for (let i = 0; i < 50; i++) {
    const id = f.begin(`pending-${i}.bin`);
    ids.push(id);
    await completed(f.manager, id);
  }
  const extra = randomUUID();
  f.manager.begin(extra, "overflow.bin");
  assert.deepEqual(canceled, [extra]);
  const overflow = f.manager.snapshot().find(r => r.id === extra);
  assert.equal(overflow.state, "canceled");
  assert.match(overflow.error, /失败下载过多/);
  // All 50 previously received recoverable files remain intact after restart.
  const reopened = new DownloadManager(f.options);
  assert.equal(reopened.snapshot().filter(r => r.retryable).length, 50);
  for (const id of ids) {
    assert.equal(reopened.sourceFile(id), join(f.directory, "Downloads", id));
  }
});

test("an unreadable manifest survives new downloads until both histories can be merged", async t => {
  const f = fixture(t, async (id, name) => {
    if (name === "first.txt") throw new Error("not saved");
    unlinkSync(join(f.directory, "Downloads", id));
    return { ok: true, path: `/shared/Downloads/${name}`, name };
  });
  const first = f.begin("first.txt");
  await completed(f.manager, first);
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const original = readFileSync(primary);
  const open = fs.openSync;
  const fault = t.mock.method(fs, "openSync", (path, ...args) => {
    if (path === primary) throw Object.assign(new Error("unavailable"), { code: "EACCES" });
    return open(path, ...args);
  });
  const next = randomUUID();
  syncBuiltinESMExports();
  try {
    const degraded = new DownloadManager(f.options);
    degraded.begin(next, "next.txt");
    writeFileSync(join(f.directory, "Downloads", next), "complete source");
    await completed(degraded, next);
    assert.equal(statSync(pending).mode & 0o777, 0o600);
    const reopened = new DownloadManager(f.options);
    assert.equal(reopened.snapshot()[0].state, "saved");
  } finally { fault.mock.restore(); syncBuiltinESMExports(); }
  assert.deepEqual(readFileSync(primary), original);
  for (let i = 0; i < 2; i++) {
    const restored = new DownloadManager(f.options);
    assert.deepEqual(restored.snapshot().map(item => item.id), [next, first]);
    assert.equal(restored.snapshot()[1].retryable, true);
    assert.equal(restored.sourceFile(first), join(f.directory, "Downloads", first));
    assert.equal(fs.existsSync(pending), false);
  }
});

test("a failed merge leaves both manifests intact and can be retried on restart", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const old = { id: randomUUID(), name: "old.txt", state: "saved" };
  const recent = { id: randomUUID(), name: "new.txt", state: "saved" };
  writeFileSync(primary, JSON.stringify([old]));
  writeFileSync(pending, JSON.stringify([recent]));
  const rename = t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  });
  syncBuiltinESMExports();
  try {
    const manager = new DownloadManager(f.options);
    assert.equal(manager.snapshot().length, 2);
    assert.deepEqual(JSON.parse(readFileSync(primary)), [old]);
    assert.deepEqual(JSON.parse(readFileSync(pending)), [recent]);
    assert.ok(!fs.readdirSync(f.directory).some(item => item.endsWith(".tmp")));
  } finally { rename.mock.restore(); syncBuiltinESMExports(); }
  const recovered = new DownloadManager(f.options);
  assert.deepEqual(recovered.snapshot().map(item => item.id), [recent.id, old.id]);
  assert.equal(fs.existsSync(pending), false);
});

test("a stale pending copy cannot replace a newer record after an interrupted merge", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const latest = { id: randomUUID(), name: "first.txt", state: "saved", updatedAt: "2025-02-01T00:00:00.000Z" };
  writeFileSync(primary, JSON.stringify([latest]));
  writeFileSync(pending, JSON.stringify([{ ...latest, updatedAt: "2025-01-01T00:00:00.000Z", state: "failed", sourceReady: true }]));
  const restored = new DownloadManager(f.options);
  assert.deepEqual(restored.snapshot().map(item => item.state), ["saved"]);
  assert.equal(fs.existsSync(pending), false);
});

test("a malformed primary is preserved even if the pending file is also unreadable", async t => {
  const save = t.mock.fn();
  const f = fixture(t, save);
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const damaged = Buffer.from('[{"id":"invalid"},null]');
  writeFileSync(primary, damaged);
  writeFileSync(pending, "{");
  const manager = new DownloadManager(f.options);
  const id = randomUUID();
  manager.begin(id, "a.txt");
  writeFileSync(join(f.directory, "Downloads", id), "complete source");
  await completed(manager, id);
  assert.equal(manager.snapshot()[0].state, "failed");
  assert.equal(manager.snapshot()[0].retryable, true);
  assert.equal(save.mock.callCount(), 0);
  assert.deepEqual(readFileSync(primary), damaged);
  assert.equal(readFileSync(pending, "utf8"), "{");
  assert.equal(readFileSync(manager.sourceFile(id), "utf8"), "complete source");
});

test("older pending history cannot evict newer primary entries after delayed recovery", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const rows = month => Array.from({ length: 50 }, (_, index) => ({
    id: randomUUID(), name: `file-${index}.txt`, state: "saved",
    updatedAt: new Date(Date.UTC(2025, month, 1, 0, index)).toISOString(),
  }));
  const newer = rows(2);
  writeFileSync(primary, JSON.stringify(newer));
  writeFileSync(pending, JSON.stringify(rows(1)));
  const restored = new DownloadManager(f.options);
  assert.deepEqual(restored.snapshot().map(item => item.id), newer.map(item => item.id).reverse());
  assert.equal(fs.existsSync(pending), false);
});

test("an oversized merge preserves the pending file without locking the main history", async t => {
  const f = fixture(t, async (id, name) => {
    unlinkSync(join(f.directory, "Downloads", id));
    return { ok: true, name, path: `/shared/Downloads/${name}` };
  });
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const records = count => Array.from({ length: count }, () => {
    const id = randomUUID();
    writeFileSync(join(f.directory, "Downloads", id), "complete source");
    return { id, name: "test.txt", state: "failed", sourceReady: true };
  });
  const old = records(76), recent = records(75);
  writeFileSync(primary, JSON.stringify(old));
  writeFileSync(pending, JSON.stringify(recent));
  const manager = new DownloadManager(f.options);
  assert.deepEqual(manager.retry(old[0].id), { ok: true });
  await manager.queue;
  assert.equal(manager.snapshot().find(record => record.id === old[0].id).state, "saved");
  assert.deepEqual(JSON.parse(readFileSync(pending)), recent);
  // A later restart can finish the merge after expired sources have been pruned.
  for (const record of old.slice(1, 52)) unlinkSync(join(f.directory, "Downloads", record.id));
  const restored = new DownloadManager(f.options);
  const saved = restored.snapshot().find(record => record.id === old[0].id);
  assert.equal(saved.state, "saved");
  assert.equal(saved.path, "/shared/Downloads/test.txt");
  assert.equal(restored.snapshot().filter(item => item.retryable).length, 99);
  assert.equal(fs.existsSync(pending), false);
});

test("malformed UTF-8 cannot turn a stored name into a different valid name", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const file = join(f.directory, "download-state.json");
  const item = { id: randomUUID(), name: "original.txt", state: "saved" };
  const damage = Buffer.from(JSON.stringify([item]));
  damage[damage.indexOf(item.name)] = 0xff;
  writeFileSync(file, damage);
  const reopened = new DownloadManager(f.options);
  assert.deepEqual(reopened.snapshot(), []);
  reopened.begin(randomUUID(), "next.txt");
  assert.deepEqual(readFileSync(file), damage);
  item.name = "\uFFFD.txt";
  writeFileSync(file, JSON.stringify([item]));
  const restored = new DownloadManager(f.options);
  assert.equal(restored.snapshot().find(record => record.id === item.id).name, item.name);
});

test("restarting after a failed cleanup does not replay discarded files", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const pending = join(f.directory, "download-state.pending.json");
  const record = { id: randomUUID(), name: "first.txt", state: "failed", sourceReady: true,
    updatedAt: "2025-01-01T00:00:00.000Z" };
  writeFileSync(join(f.directory, "Downloads", record.id), "complete source");
  writeFileSync(pending, JSON.stringify([record]));
  const unlink = fs.unlinkSync;
  const fault = t.mock.method(fs, "unlinkSync", path => {
    if (path === pending) throw Object.assign(new Error("not allowed"), { code: "EACCES" });
    unlink(path);
  });
  syncBuiltinESMExports();
  try {
    const manager = new DownloadManager(f.options);
    assert.equal(manager.snapshot()[0].retryable, true);
    manager.discard(record.id);
    assert.equal(fs.existsSync(pending), true);
  } finally { fault.mock.restore(); syncBuiltinESMExports(); }
  const recovered = new DownloadManager(f.options);
  assert.deepEqual(recovered.snapshot().map(item => item.state), ["canceled"]);
  assert.equal(fs.existsSync(pending), false);
});

test("a retry in the pending history wins over an older failed primary entry", async t => {
  const f = fixture(t, async (id, name) => {
    unlinkSync(join(f.directory, "Downloads", id));
    return { ok: true, name, path: `/shared/Downloads/${name}` };
  });
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const record = { id: randomUUID(), name: "retry.txt", state: "failed", sourceReady: true,
    updatedAt: "2020-01-01T00:00:00.000Z" };
  writeFileSync(join(f.directory, "Downloads", record.id), "complete source");
  writeFileSync(primary, "{");
  writeFileSync(pending, JSON.stringify([record]));
  const degraded = new DownloadManager(f.options);
  degraded.retry(record.id);
  await degraded.queue;
  assert.equal(degraded.snapshot()[0].state, "saved");
  writeFileSync(primary, JSON.stringify([record]));
  const merged = new DownloadManager(f.options);
  assert.equal(merged.snapshot().length, 1);
  assert.equal(merged.snapshot()[0].path, "/shared/Downloads/retry.txt");
  assert.equal(merged.snapshot()[0].state, "saved");
  assert.equal(fs.existsSync(pending), false);
});

test("disagreeing records with the same timestamp do not destroy either history", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const common = { id: randomUUID(), name: "same.txt", state: "saved",
    updatedAt: "2020-01-01T00:00:00.000Z" };
  const old = JSON.stringify([{...common, path: "/first/same.txt"}]);
  const recent = JSON.stringify([{...common, path: "/second/same.txt"}]);
  writeFileSync(primary, old);
  writeFileSync(pending, recent);
  const reopened = new DownloadManager(f.options);
  assert.equal(reopened.snapshot().length, 1);
  assert.equal(readFileSync(primary, "utf8"), old);
  assert.equal(readFileSync(pending, "utf8"), recent);
});

test("history limits count encoded bytes and never replace a readable file with oversized JSON", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const rows = () => Array.from({ length: 25 }, () => ({
    id: randomUUID(), name: "test.txt", state: "saved", path: "文".repeat(7800),
  }));
  const mainRows = rows(), pendingRows = rows();
  const data = JSON.stringify([...mainRows, ...pendingRows]);
  assert.ok(data.length < 1 << 20 && Buffer.byteLength(data) > 1 << 20);
  writeFileSync(primary, JSON.stringify(mainRows));
  writeFileSync(pending, JSON.stringify(pendingRows));
  const manager = new DownloadManager(f.options);
  assert.equal(manager.snapshot().length, mainRows.length);
  assert.deepEqual(JSON.parse(readFileSync(primary)), mainRows);
  assert.deepEqual(JSON.parse(readFileSync(pending)), pendingRows);
});

test("two different completed destinations are a conflict even when timestamps differ", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const item = { id: randomUUID(), name: "a.txt", state: "saved" };
  const original = JSON.stringify([{ ...item, path: "/original/a.txt", updatedAt: "2025-01-01T00:00:00.000Z" }]);
  const other = JSON.stringify([{ ...item, path: "/other/a.txt", updatedAt: "2025-01-02T00:00:00.000Z" }]);
  writeFileSync(primary, original);
  writeFileSync(pending, other);
  const reopened = new DownloadManager(f.options);
  assert.equal(reopened.snapshot()[0].path, "/original/a.txt");
  assert.equal(readFileSync(primary, "utf8"), original);
  assert.equal(readFileSync(pending, "utf8"), other);
});

test("a temporarily missing link target does not let the next download replace the history link", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  try { fs.symlinkSync("offline.json", primary); }
  catch (error) {
    if (error.code === "EPERM") return t.skip("Creating symbolic links requires permission on this host");
    throw error;
  }
  const offline = new DownloadManager(f.options);
  const id = randomUUID();
  offline.begin(id, "new.txt");
  assert.equal(fs.readlinkSync(primary), "offline.json");
  assert.equal(JSON.parse(readFileSync(pending))[0].id, id);
});

test("a mistyped saved location or retry flag must not be silently dropped on restart", t => {
  for (const fields of [{ state: "saved", path: { name: "a.txt" } }, { state: "failed", sourceReady: "true" }]) {
    const f = fixture(t, async () => assert.fail("unexpected save"));
    const primary = join(f.directory, "download-state.json");
    const id = randomUUID();
    const original = JSON.stringify([{ id, name: "a.txt", ...fields }]);
    writeFileSync(primary, original);
    writeFileSync(join(f.directory, "Downloads", id), "complete source");
    const restarted = new DownloadManager(f.options);
    const next = randomUUID();
    restarted.begin(next, "new.txt");
    assert.equal(readFileSync(primary, "utf8"), original);
    assert.deepEqual(restarted.snapshot().map(item => item.id), [next]);
    assert.equal(readFileSync(join(f.directory, "Downloads", id), "utf8"), "complete source");
  }
});

test("a normalized invalid date cannot settle a conflict between two histories", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const item = { id: randomUUID(), name: "a.txt" };
  const old = JSON.stringify([{ ...item, state: "failed", updatedAt: "2026-03-01T00:00:00.000Z" }]);
  const other = JSON.stringify([{ ...item, state: "saved", updatedAt: "2026-02-30T00:00:00.000Z" }]);
  writeFileSync(primary, old);
  writeFileSync(pending, other);
  new DownloadManager(f.options);
  assert.equal(readFileSync(primary, "utf8"), old);
  assert.equal(readFileSync(pending, "utf8"), other);
});

test("a close error after writing keeps both histories and cleans up the temporary file", t => {
  const f = fixture(t, async () => assert.fail("unexpected save"));
  const primary = join(f.directory, "download-state.json");
  const pending = join(f.directory, "download-state.pending.json");
  const first = JSON.stringify([{id: randomUUID(), name: "previous", state: "saved"}]);
  const next = JSON.stringify([{id: randomUUID(), name: "recent", state: "saved"}]);
  writeFileSync(primary, first);
  writeFileSync(pending, next);
  const open = fs.openSync, close = fs.closeSync;
  let writing;
  t.mock.method(fs, "openSync", (path, ...args) => {
    const fd = open(path, ...args);
    if (path.endsWith(".tmp")) writing = fd;
    return fd;
  });
  t.mock.method(fs, "closeSync", fd => {
    close(fd);
    if (fd === writing) throw Object.assign(new Error("write failed on close"), { code: "EIO" });
  });
  syncBuiltinESMExports();
  try {
    new DownloadManager(f.options);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.equal(readFileSync(primary, "utf8"), first);
  assert.equal(readFileSync(pending, "utf8"), next);
  assert.ok(!fs.readdirSync(f.directory).some(item => item.endsWith(".tmp")));
  assert.equal(new DownloadManager(f.options).snapshot().length, 2);
});
