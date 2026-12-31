// Translate each summary as a unit so the catalog controls word order and spacing.
export function diagnosticSummary(info, remote, language, tr) {
  if (!Number.isFinite(info.bytes) || !Number.isFinite(info.files)) return "";
  const size = (info.bytes / 1024 ** 2).toLocaleString(language, {
    minimumFractionDigits: 1, maximumFractionDigits: 1,
  });
  const files = info.files.toLocaleString(language);
  return remote
    ? tr("服务器日志 {0} MiB · {1} 个文件", size, files)
    : tr("本机日志 {0} MiB · {1} 个文件", size, files);
}

// Error reports deliberately omit request bodies, arguments, page URLs and DOM.
let windowStarted = 0;
let sent = 0;
const pending = [];
let sending = false;
let retryTimer;
async function flush() {
  if (sending) return;
  clearTimeout(retryTimer);
  retryTimer = undefined;
  sending = true;
  try {
    while (pending.length) {
      const response = await fetch("/api/diagnostics/events", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pending[0]),
      });
      if (!response.ok) break;
      pending.shift();
    }
  } catch { /* Retry after the local controller or session recovers. */ }
  finally {
    sending = false;
    if (pending.length) {
      retryTimer = setTimeout(flush, 5000);
      retryTimer.unref?.();
    }
  }
}
export function reportDiagnostic(source, error) {
  const now = Date.now();
  if (now - windowStarted > 60_000) { windowStarted = now; sent = 0; }
  if (sent >= 20 || pending.length >= 20) return;
  sent++;
  let message;
  if (error instanceof Error) message = `${error.name}: ${error.message}\n${error.stack || ""}`;
  else if (typeof error === "string") message = error;
  else message = "异步操作发生异常，未收集原始对象";
  // The backend redacts before persisting. Never report the report's own failure.
  pending.push({ source, level: "error", message: message.slice(0, 4096) });
  void flush();
}
export function installDiagnostics(target = window) {
  target.addEventListener("error", event => {
    if (event.error) reportDiagnostic("frontend", event.error);
    else reportDiagnostic("frontend", event.message || "界面资源加载失败");
  });
  target.addEventListener("unhandledrejection", event => reportDiagnostic("frontend", event.reason));
}
