import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";

const manifestLimit = 1 << 20;
const historyLimit = 50;
const activeLimit = 50;
const recoverableLimit = 50;
const guidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const terminalStates = new Set(["saved", "failed", "canceled"]);
const unreadableSource = "文件已移动、删除或暂时无法读取";

export class DownloadManager {
  constructor({ directory, save, changed = () => {}, cancel = () => {} }) {
    this.directory = directory;
    this.save = save;
    this.changed = changed;
    this.cancel = cancel;
    this.queue = Promise.resolve();
    this.lastProgress = 0;
    mkdirSync(join(directory, "Downloads"), { recursive: true });
    this.restore();
  }

  sourceExists(id) {
    try {
      return guidPattern.test(id) && lstatSync(join(this.directory, "Downloads", id)).isFile();
    } catch (error) {
      // Keep completed transfers until a lookup confirms the file is gone.
      return error.code === "ENOENT" ? false : null;
    }
  }

  isRecoverable(record) {
    return record.state === "failed" && record.sourceReady && this.sourceExists(record.id) !== false;
  }

  // Missing history is empty. An unreadable history must survive new transfers.
  readHistory(path) {
    // A dangling link is an existing entry, not an empty manifest.
    try {
      if (!lstatSync(path).isFile()) return null;
    } catch (error) {
      return error.code === "ENOENT" ? new Map() : null;
    }
    try {
      const fd = openSync(path, "r");
      let data;
      try {
        const buffer = Buffer.alloc(manifestLimit + 1);
        let size = 0, n;
        while (size < buffer.length && (n = readSync(fd, buffer, size, buffer.length - size, null)) > 0) size += n;
        if (size > manifestLimit) throw new Error("Download manifest too large");
        data = buffer.subarray(0, size);
      } finally { closeSync(fd); }
      const records = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
      const restored = new Map();
      if (!Array.isArray(records) || records.length > activeLimit + recoverableLimit + historyLimit) throw new Error("Invalid download manifest");
      for (const item of records) {
        if (typeof item?.id !== "string" || !guidPattern.test(item.id) || restored.has(item.id) ||
            typeof item.name !== "string" || !item.name || item.name.length > 1024 || basename(item.name) !== item.name ||
            (item.sourceReady !== undefined && typeof item.sourceReady !== "boolean") ||
            (item.path !== undefined && (typeof item.path !== "string" || item.path.length >= 8192)) ||
            (item.updatedAt !== undefined && typeof item.updatedAt !== "string") ||
            (item.error !== undefined && typeof item.error !== "string") ||
            (item.receivedBytes !== undefined && !Number.isFinite(item.receivedBytes)) ||
            (item.totalBytes !== undefined && !Number.isFinite(item.totalBytes))) return null;
        const record = { id: item.id, name: item.name, state: item.state,
          receivedBytes: item.receivedBytes ?? 0, totalBytes: item.totalBytes ?? 0,
          updatedAt: item.updatedAt, sourceReady: item.sourceReady === true,
          ...(item.path !== undefined ? { path: item.path } : {}),
          ...(item.error !== undefined ? { error: item.error.slice(0, 300) } : {}) };
        if (record.state === "downloading") {
          record.state = "failed";
          record.sourceReady = false;
          record.error = "下载被中断，请从原网页重新下载。";
        } else if (record.state === "saving") {
          record.state = "failed";
          record.error = "保存过程被中断。源文件仍在时可以重试；否则请检查 Downloads 中的文件。";
        }
        if (!terminalStates.has(record.state)) return null;
        record.retryable = this.isRecoverable(record);
        restored.set(record.id, record);
      }
      return restored;
    } catch {
      return null;
    }
  }

  restore() {
    const primaryPath = join(this.directory, "download-state.json");
    const pendingPath = join(this.directory, "download-state.pending.json");
    const history = this.readHistory(primaryPath);
    const pending = this.readHistory(pendingPath);
    // Only write to the secondary file while the original is unreadable.
    this.manifest = history ? primaryPath : pending ? pendingPath : null;
    this.records = history ?? pending ?? new Map();
    if (!history || !pending?.size) {
      if (this.records.size) this.persist();
      return;
    }

    // Either file can be newer after a failed cleanup and a later retry.
    // Keep both files when an actual conflict cannot be ordered reliably.
    const time = item => {
      const ms = Date.parse(item.updatedAt);
      return Number.isFinite(ms) && new Date(ms).toISOString() === item.updatedAt ? ms : 0;
    };
    const merged = new Map(history);
    for (const [id, record] of pending) {
      const current = history.get(id);
      if (current) {
        if (JSON.stringify(current) === JSON.stringify(record)) continue;
        if (!time(current) || !time(record) || time(current) === time(record)) return;
        // Only a failed transfer can be retried or discarded. Two different
        // final destinations cannot be reconciled by the clock alone.
        const previous = time(current) < time(record) ? current : record;
        if (previous.state !== "failed") return;
        if (previous === record) continue;
      }
      merged.set(id, record);
    }
    this.records = new Map([...merged].sort(([, a], [, b]) => time(a) - time(b)));
    const data = this.prepareHistory();
    if (!data) {
      // Keep the primary history usable. Retry the merge on a later startup.
      this.records = history;
      return;
    }
    if (!this.writeHistory(data)) return;
    try {
      // Ensure the replacement is durable before retiring the other copy.
      const fd = openSync(this.directory, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
      unlinkSync(pendingPath);
    } catch { /* The next startup can safely repeat the merge. */ }
  }

  prune() {
    // Keep failed downloads that still have a complete staged source separate
    // from ordinary history so newer saves cannot orphan recoverable files.
    const finished = [];
    for (const record of this.records.values()) {
      if (!terminalStates.has(record.state)) continue;
      if (this.isRecoverable(record)) {
        record.retryable = true;
        continue;
      }
      if (record.state === "failed") {
        record.retryable = false;
        record.sourceReady = false;
      }
      finished.push(record);
    }
    for (const record of finished.slice(0, Math.max(0, finished.length - historyLimit))) this.records.delete(record.id);
  }

  prepareHistory() {
    this.prune();
    if (!this.manifest || this.records.size > activeLimit + recoverableLimit + historyLimit) return null;
    try {
      const data = JSON.stringify([...this.records.values()]);
      return Buffer.byteLength(data) <= manifestLimit ? data : null;
    } catch { return null; }
  }

  persist() {
    const data = this.prepareHistory();
    return data !== null && this.writeHistory(data);
  }

  writeHistory(data) {
    const temporary = this.manifest + "." + randomUUID() + ".tmp";
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, data);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      renameSync(temporary, this.manifest);
      return true;
    } catch {
      try { unlinkSync(temporary); } catch {}
      return false;
    }
  }

  publish(record, persist = true) {
    record.updatedAt = new Date().toISOString();
    const saved = !persist || this.persist();
    if (!saved) {
      record.error = "无法保存下载记录，请检查客机可用空间。";
    }
    this.changed();
    return saved;
  }

  begin(id, name) {
    if (!guidPattern.test(id) || typeof name !== "string" || !name || name.length > 1024 || basename(name) !== name) return;
    let active = 0, recoverable = 0;
    for (const item of this.records.values()) {
      if (!terminalStates.has(item.state)) active++;
      else if (this.isRecoverable(item)) recoverable++;
    }
    const record = { id, name, state: "downloading", receivedBytes: 0, totalBytes: 0, retryable: false, sourceReady: false };
    if (active >= activeLimit) {
      record.state = "canceled";
      record.error = "同时下载的文件过多，请等待部分下载完成后重试。";
      void Promise.resolve(this.cancel(id)).catch(() => {});
    } else if (recoverable >= recoverableLimit) {
      record.state = "canceled";
      record.error = "待处理的失败下载过多，请先重试、另存为或丢弃现有失败下载后再试。";
      void Promise.resolve(this.cancel(id)).catch(() => {});
    }
    this.records.set(id, record);
    this.publish(record);
  }

  progress({ guid, state, receivedBytes, totalBytes }) {
    const record = this.records.get(guid);
    if (!record || record.state !== "downloading") return;
    record.receivedBytes = Number(receivedBytes) || 0;
    record.totalBytes = Number(totalBytes) || 0;
    if (state === "completed") {
      record.sourceReady = true;
      this.enqueue(record);
    } else if (state === "canceled") {
      record.state = "canceled";
      record.error = "下载已取消，请从原网页重新下载。";
      this.publish(record);
    } else if (Date.now() - this.lastProgress >= 500) {
      this.lastProgress = Date.now();
      this.publish(record, false);
    }
  }

  retry(id) {
    const record = this.records.get(id);
    if (record?.state === "saving") return { ok: true };
    const exists = record?.state === "failed" && record.sourceReady && this.sourceExists(id);
    if (!exists) {
      const message = exists === null ? unreadableSource : "下载源文件已不可用，请从原网页重新下载。";
      if (record) {
        record.retryable = exists === null;
        record.error = message;
        this.publish(record);
      }
      throw new Error(message);
    }
    this.enqueue(record);
    return { ok: true };
  }

  touch(record) {
    this.records.delete(record.id);
    this.records.set(record.id, record);
  }

  discard(id) {
    const record = guidPattern.test(id) ? this.records.get(id) : undefined;
    if (!record) throw new Error("下载记录不存在。");
    if (record.state === "downloading" || record.state === "saving") {
      throw new Error("当前下载正在进行，暂时无法丢弃。");
    }
    if (record.state !== "failed") {
      throw new Error("仅支持丢弃保存失败的暂存下载。");
    }
    const exists = this.sourceExists(id);
    if (exists === null) throw new Error(unreadableSource);
    if (exists) {
      try { unlinkSync(join(this.directory, "Downloads", id)); } catch (error) {
        if (error?.code !== "ENOENT") throw new Error("无法移除暂存的下载文件。");
      }
    }
    record.sourceReady = false;
    record.retryable = false;
    record.state = "canceled";
    record.error = "已手动丢弃暂存的下载文件。";
    this.touch(record);
    this.publish(record);
    return { ok: true };
  }

  enqueue(record) {
    const exists = this.sourceExists(record.id);
    if (!exists) {
      record.state = "failed";
      record.retryable = exists === null;
      record.error = exists === null ? unreadableSource : "下载源文件不可用，请从原网页重新下载。";
      this.publish(record);
      return;
    }
    this.touch(record);
    record.state = "saving";
    record.retryable = false;
    delete record.error;
    if (!this.publish(record)) {
      record.state = "failed";
      record.retryable = true;
      this.changed();
      return;
    }
    this.queue = this.queue.then(async () => {
      try {
        const result = await this.save(record.id, record.name);
        if (!result?.ok || typeof result.path !== "string") throw new Error(result?.error || "保存结果无效，请检查共享目录后重试。");
        record.state = "saved";
        record.path = result.path;
        record.name = result.name || record.name;
        record.receivedBytes = result.bytes ?? record.receivedBytes;
        if (result.warning) record.error = result.warning;
      } catch (error) {
        record.state = "failed";
        record.error = String(error.message || "保存失败，请检查共享目录后重试。").slice(0, 300);
        record.retryable = this.isRecoverable(record);
      }
      this.publish(record);
    });
  }

  snapshot() {
    return [...this.records.values()].reverse().map(({ sourceReady, ...record }) => record);
  }

  sourceFile(id) {
    const record = this.records.get(id);
    if (!record?.sourceReady || record.state === "downloading" || record.state === "saving" || !this.sourceExists(id))
      throw new Error("下载源文件不可用或尚未完成");
    return join(this.directory, "Downloads", id);
  }
}
