import React, {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownToLine,
  File,
  FolderOpen,
  Save,
  X,
} from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import {
  assertConnection,
  getClientContext,
  isRemoteClient,
  runtimeURL,
} from "./client-context.mjs";
import { localizeBackendMessage } from "./backend-message.mjs";
import { translate, useTranslation } from "./interface-language.mjs";
import { nativeChooserMatches, runNativeDesktopChooser } from "./desktop-file-routing.mjs";
import { sameState } from "./workspace-state.mjs";

export function useDownloadNotifications(
  downloads = [],
  onStatus,
  uploading = false,
) {
  const previous = useRef(new Map());
  const mountedAt = useRef(Date.now());
  const observed = useRef(new Map()), queue = useRef(Promise.resolve());
  // A manual save can finish while an upload or another chooser delays the prompt.
  useDownloadSaved(copy => {
    if (copy?.path && observed.current.has(copy.id)) observed.current.set(copy.id, "saved");
  });
  useEffect(() => {
    for (const item of downloads) {
      const sharedBrowserFile = item.target !== "desktop" && item.state === "saved" &&
        item.path && !isRemoteClient();
      if (!observed.current.has(item.id) && (
        ["downloading", "saving"].includes(item.state) ||
        (item.target === "desktop" && Date.parse(item.startedAt) >= mountedAt.current)
      )) observed.current.set(item.id, "new");
      if (item.state === "failed" && previous.current.get(item.id)?.state !== "failed")
        onStatus(
          translate("“{0}”未能保存：{1}", item.name, item.error ? localizeBackendMessage(item.error, translate) : translate("请在下载列表中重试")),
        );
      if (
        (item.target === "desktop" || sharedBrowserFile) &&
        item.autoPrompt !== false &&
        observed.current.has(item.id) &&
        previous.current.get(item.id)?.state !== item.state
      ) {
        if (item.state === "downloading")
          onStatus(translate("正在下载“{0}”，可在侧栏的下载列表中查看进度", item.name));
        if (item.state === "saved")
          onStatus(translate("“{0}”已保存到下载暂存目录", item.name));
      }
      if (item.openError && previous.current.get(item.id)?.openError !== item.openError)
        onStatus(translate("“{0}”：{1}", item.name, localizeBackendMessage(item.openError, translate)), "error");
      if (
        nativeAvailable() &&
        !uploading &&
        item.autoPrompt !== false &&
        observed.current.get(item.id) === "new" &&
        ((item.state === "saved" && !sharedBrowserFile) ||
          (item.target !== "desktop" &&
            item.state === "failed" &&
            item.retryable))
      ) {
        observed.current.set(item.id, "prompted");
        queue.current = queue.current
          .then(() => observed.current.get(item.id) === "prompted" && saveDownload(item))
          .catch((error) => onStatus(error.message, "error"));
      }
    }
    previous.current = new Map(downloads.map((item) => [item.id, { state: item.state, openError: item.openError }]));
  }, [downloads, uploading]);
}

// With the Cage window hidden nobody can answer a file request, and every poll
// makes the guest inspect its application windows. Downloads still arrive.
function desktopFilesPollDelay(failures, windowVisible) {
  return Math.min((windowVisible ? 1500 : 4500) * 2 ** Math.min(failures, 4), 15000);
}

// nativeDesktops lists the desktop IDs on screen whose choosers the native
// bridge may answer (see nativeChooserDesktops); null answers none.
export function useDesktopFiles(ready, onStatus, nativeDesktops, windowVisible = true) {
  const connection = getClientContext().connection_id;
  const windowShown = useRef(windowVisible);
  windowShown.current = windowVisible;
  const wake = useRef(null);
  useEffect(() => {
    // A request raised while hidden should not wait out the slow interval.
    if (windowVisible) wake.current?.();
  }, [windowVisible]);
  const [files, setFiles] = useState({ uploads: [], downloads: [] });
  const viewDesktops = useRef(nativeDesktops);
  viewDesktops.current = nativeDesktops;
  const desktopsKey = nativeDesktops?.join(",") || "";
  useEffect(() => {
    // A chooser already pending for the desktop just shown opens at once.
    if (desktopsKey) wake.current?.();
  }, [desktopsKey]);
  const status = useRef(onStatus);
  status.current = onStatus;
  useEffect(() => {
    if (!ready) {
      setFiles({ uploads: [], downloads: [] });
      return;
    }
    let disposed = false,
      timer,
      failures = 0;
    const handled = new Map();
    let polling = false;
    const poll = async () => {
      polling = true;
      try {
        const value = await api("/input/files/desktop/requests");
        failures = 0;
        if (!disposed) {
          const next = { uploads: value.uploads || [], downloads: value.downloads || [] };
          // Pending web choosers use a fresh poll to retry a failed cancel,
          // even when the broker still lists exactly the same requests.
          setFiles(previous => !next.uploads.length && sameState(previous, next) ? previous : next);
        }
        for (const request of value.uploads || []) {
          if (disposed || !nativeAvailable()) break;
          if (request.directory || (request.kind && request.kind !== "chooser") || handled.get(request.id) === "done") continue;
          // Re-read for each request: the view may change while a chooser is open.
          if (!nativeChooserMatches(request, viewDesktops.current)) continue;
          const state = await runNativeDesktopChooser({
            request, state: handled.get(request.id), connection, assertConnection, native, api,
            onStatus: message => { if (!disposed) status.current?.(message); },
          });
          handled.set(request.id, state);
        }
        for (const request of value.opens || []) {
          if (disposed || handled.has(request.id)) continue;
          handled.set(request.id, "done");
          try {
            assertConnection(connection);
            if (!nativeAvailable()) {
              await api("/input/files/desktop/open", {
                id: request.id,
                stage: "complete",
                error: "请在 Cage 桌面应用中打开文件",
              });
              throw new Error(
                "请在 Cage 桌面应用中打开文件，或从下载列表保存文件",
              );
            }
            await native("desktopFileAction", { id: request.id });
          } catch (error) {
            if (!disposed) status.current?.(error.message, "error");
          }
        }
      } catch (error) {
        // Closing Desktop invalidates its outstanding file choosers.
        if (!disposed) {
          setFiles(previous => previous.uploads.length ? { ...previous, uploads: [] } : previous);
          if (failures === 0 && error.status !== 409)
            status.current?.(error.message);
          failures++;
        }
      }
      polling = false;
      if (!disposed) timer = setTimeout(poll, desktopFilesPollDelay(failures, windowShown.current));
    };
    wake.current = () => {
      if (disposed || polling) return;
      clearTimeout(timer);
      void poll();
    };
    void poll();
    return () => {
      disposed = true;
      wake.current = null;
      clearTimeout(timer);
    };
  }, [ready, connection]);
  return files;
}

function matchesInstance(entry) {
  const { mode, instance_id } = getClientContext();
  return mode === "remote"
    ? Boolean(instance_id) && entry.instance_id === instance_id
    : !entry.instance_id;
}

function downloadSource(id, result, state = result?.state) {
  if (result?.id !== id) return;
  const { name, path } = result;
  if (typeof name !== "string" || !name) return;
  if (state === "saved" && typeof path === "string" && path) return { id, name, path };
  // Staged content can only be copied. The controller withholds its path.
  if (!path && (state === "temporary" || (state === "failed" && result.retryable === true)))
    return { id, name };
}

// Keep native receipts private to this dispatch. A plain window event can
// request a refresh, but its detail must never supply a local file path.
const saveReceipts = new WeakMap();

function useDownloadSaved(onSaved) {
  const receive = useEffectEvent(event => {
    const receipt = saveReceipts.get(event);
    if (!receipt || receipt.connection === getClientContext().connection_id)
      onSaved(receipt?.copy);
  });
  useEffect(() => {
    const saved = event => receive(event);
    window.addEventListener("cage-download-saved", saved);
    return () => window.removeEventListener("cage-download-saved", saved);
  }, []);
}

// A manual and an automatic Save As may overlap after the picker closes
// while the native bridge is still writing the file.
const pendingSaves = new Set();

async function saveDownload(item) {
  if (!nativeAvailable()) {
    const link = document.createElement("a");
    link.href = runtimeURL(
      `/browser/files/downloads/${encodeURIComponent(item.id)}/content`,
    );
    link.download = item.name;
    link.click();
    return;
  }
  const connection = getClientContext().connection_id;
  const key = `${connection}:${item.id}`;
  if (pendingSaves.has(key)) return;
  pendingSaves.add(key);
  const result = await native("saveBrowserDownload", {
    id: item.id,
    name: item.name,
  }).finally(() => pendingSaves.delete(key));
  if (result && typeof result === "object" && !result.canceled) {
    const copy = (matchesInstance(result) && downloadSource(item.id, result, "saved")) ||
      { id: item.id, name: item.name, path: "", verifyPath: true };
    const event = new CustomEvent("cage-download-saved", { detail: result });
    saveReceipts.set(event, { connection, copy });
    window.dispatchEvent(event);
    saveReceipts.delete(event);
  }
  return result;
}

function useDownloadHistory(open, sessionOnly, downloads) {
  const [history, setHistory] = useState({ saved: [], state: "loading" });
  // Save As leaves the guest record failed, so only the saved copies can tell
  // whether a closed workbench list still needs attention.
  const readSaved = sessionOnly
    ? downloads.length > 0
    : open || downloads.some((item) => item.state === "failed");
  const reader = useRef(null);
  const remember = (copy) => {
    setHistory(previous => ({
      ...previous,
      saved: [copy, ...previous.saved.filter(item => item.id !== copy.id)],
    }));
  };
  // Keep listening when the panel closes mid-save, without scanning history.
  useDownloadSaved(copy => {
    if (copy) {
      const live = downloads.some(item => item.id === copy.id);
      if (sessionOnly && !live) return;
      if (live || history.saved.some(item => item.id === copy.id)) {
        remember({ ...copy, justSaved: true });
      }
    } else {
      // A refresh hint has no trusted target. Keep the rows, but wait for a
      // successful lookup before allowing an ID to open a different file.
      setHistory(({ saved }) => ({
        saved: saved.map(item => ({ ...item, verifyPath: true })),
        state: "loading",
      }));
    }
    reader.current?.refresh();
  });
  // Declared before the reader so opening an idle list reads only once.
  useEffect(() => {
    if (open) reader.current?.refresh();
  }, [open]);
  useEffect(() => {
    if (!readSaved) return;
    let request;
    const refresh = async () => {
      // A completed Save As supersedes the list requested on open.
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      // A selected ID can be resolved before this older list arrives.
      const checked = new Map();
      reader.current = { refresh, signal, checked };
      // Another window may have changed an ID since the previous read.
      // Only the native receipt that prompted this refresh is still current.
      setHistory(({ saved }) => ({
        state: "loading",
        saved: saved.map(({ justSaved, ...item }) => ({ ...item, stale: !justSaved })),
      }));
      try {
        const value = await api("/browser/files/saved", undefined, "GET", {}, { signal });
        if (signal.aborted) return;
        if (!Array.isArray(value)) throw new TypeError("Invalid download history");
        const saved = value.filter(entry => matchesInstance(entry) && !checked.has(entry.id));
        setHistory({ saved: [...checked.values(), ...saved], state: "ready" });
      } catch {
        // Keep live transfers and the last known copies if a refresh fails.
        if (!signal.aborted) setHistory(previous => ({ ...previous, state: "failed" }));
      }
    };
    refresh();
    return () => {
      reader.current = null;
      request.abort();
    };
  }, [readSaved]);
  // A live row may precede its receipt or outlast the bounded history.
  const verifyTarget = async (item, cloud) => {
    if (!reader.current) return false;
    const { signal, checked } = reader.current;
    const detail = await api(
      `/browser/files/downloads/${encodeURIComponent(item.id)}`, undefined, "GET", {}, { signal },
    );
    if (signal.aborted) return false;
    const source = downloadSource(item.id, detail);
    // Cloud details can suggest a name, never a local path to open.
    if (cloud && source) return { id: item.id, name: source.name };
    if (source && matchesInstance(detail)) {
      if (detail.state === item.state && source.name === item.name &&
        source.path === (item.path || undefined)) return source;
      if (source.path) {
        checked.set(source.id, source);
        remember(source);
        throw new Error(translate("操作状态已变化，请核对状态后重试。"));
      }
    }
    throw new Error(translate("下载文件不可用，请确认 Cage 已解锁且下载已完成"));
  };
  return { ...history, verifyTarget };
}

export function BrowserDownloads({
  downloads = [],
  ready,
  onStatus,
  menu = false,
  sessionOnly = false,
  anchorRef,
}) {
  const tr = useTranslation();
  const remote = isRemoteClient();
  const panelId = useId();
  const trigger = useRef(),
    panel = useRef();
  const [open, setOpen] = useState(false),
    [retrying, setRetrying] = useState(""),
    [notice, setNotice] = useState(null);
  const { saved, state: historyState, verifyTarget } = useDownloadHistory(open, sessionOnly, downloads);
  const act = async (item, operation) => {
    const save = operation === "save";
    const cloud = save && remote && item.localSaved;
    let source = cloud ? item.liveDownload : item;
    const check = !source || (!remote && (!item.localSaved || item.stale));
    setNotice(null);
    if (save || check) setRetrying(save ? `save:${item.id}` : operation);
    try {
      if (check) {
        source = await verifyTarget(item, cloud).catch(error => {
          if (error.name !== "AbortError") setNotice({ id: item.id, text: error.message });
        });
        if (!source || !panel.current) return;
      }
      if (save) await saveDownload(source);
      else await native("browserDownloadAction", { operation, id: item.id });
    } catch (error) {
      onStatus(error.message);
    } finally {
      if (save || check) setRetrying("");
    }
  };
  useLayoutEffect(() => {
    if (!open) return;
    const content = panel.current;
    if (!content) return;
    const anchor = anchorRef?.current || trigger.current;
    const restoreFocus = () => {
      setOpen(false);
      anchor?.focus();
    };
    const position = () => {
      const toolbar = anchor?.closest(".sidebar-top, .navigation-row, .hb-header");
      const bounds = toolbar?.getBoundingClientRect();
      const width = content.offsetWidth;
      const top = Math.min(
        bounds ? bounds.bottom + 8 : 56,
        Math.max(12, window.innerHeight - 160),
      );
      content.style.top = `${top}px`;
      content.style.left = `${Math.max(12, Math.min((bounds?.right || window.innerWidth) - width - 12, window.innerWidth - width - 12))}px`;
      content.style.maxHeight = `${Math.max(0, window.innerHeight - top - 12)}px`;
    };
    position();
    content.querySelector("button")?.focus();
    const dismiss = (event) => {
      if (
        !content.contains(event.target) &&
        !anchor?.contains(event.target)
      )
        setOpen(false);
    };
    const key = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      restoreFocus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", key, true);
    document.addEventListener("cage-close-modal", restoreFocus);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("cage-close-modal", restoreFocus);
      window.removeEventListener("resize", position);
    };
  }, [open, anchorRef]);
  const items = downloads.map((item) => {
    const local = saved.find((entry) => entry.id === item.id);
    return local
      ? {
          ...item,
          ...local,
          liveDownload: item,
          localSaved: true,
          state: "saved",
          retryable: false,
          error: "",
        }
      : item;
  });
  if (!sessionOnly) {
    for (const item of saved)
      if (!items.some((entry) => entry.id === item.id))
        items.push({ ...item, localSaved: true, state: "saved" });
  }
  const label = sessionOnly ? tr("浏览器下载") : tr("下载列表");
  const unsaved = items.some((item) => item.state === "temporary");
  const failed = items.some((item) => item.state === "failed" || item.openError);
  const attention = failed ? tr("有下载需要处理，点击查看") : undefined;
  const labels = {
    downloading: "正在下载",
    temporary: "临时文件，关闭浏览器前请另存为。",
    saving: remote ? "正在保存到云端" : "正在保存到本机",
    saved: remote ? "已保存到云端" : "已保存到本机",
    failed: "保存失败",
    canceled: "下载已取消",
  };
  return (
    <>
      <button
        ref={trigger}
        className={
          menu
            ? "browser-menu-item browser-download-button"
            : "icon-button browser-download-button"
        }
        role={menu ? "menuitem" : undefined}
        aria-label={label}
        aria-description={attention}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={attention || label}
        onClick={() => {
          setNotice(null);
          setOpen((value) => !value);
        }}
      >
        <ArrowDownToLine size={16} />
        {(failed || unsaved) && !menu && <span className={failed ? "browser-download-warning" : "browser-download-warning hb-unsaved"} aria-hidden="true" />}
        {menu && <span>{tr("下载")}</span>}
      </button>
      {open &&
        createPortal(
          <section
            ref={panel}
            id={panelId}
            className="browser-download-panel"
            role="dialog"
            aria-label={label}
            data-browser-dialog
          >
            <header className="browser-download-heading">
              <h2>{label}</h2>
              <button
                className="icon-button"
                aria-label={tr("关闭面板")}
                title={tr("关闭下载")}
                onClick={() => {
                  setOpen(false);
                  (anchorRef?.current || trigger.current)?.focus();
                }}
              >
                <X size={17} />
              </button>
            </header>
            <div className="browser-download-list">
              {!sessionOnly && historyState === "failed" && (
                <p className="browser-download-notice" role="status">{tr("暂时无法读取下载记录，请重新打开列表。")}</p>
              )}
              {!sessionOnly && historyState === "loading" && !items.length && (
                <p className="browser-download-notice" role="status">{tr("正在读取…")}</p>
              )}
              {!items.length && (sessionOnly || historyState === "ready") && (
                <div className="browser-download-empty">
                  <ArrowDownToLine size={28} />
                  <strong>{tr("暂无下载")}</strong>
                  <p>{tr("下载的文件会显示在这里。")}</p>
                </div>
              )}
              {items.map((item) => (
                <article key={item.id} className="browser-download-item">
                  <File
                    size={22}
                    className="browser-download-file-icon"
                    aria-hidden="true"
                  />
                  <div className="browser-download-content">
                    <strong title={item.name}>{item.name}</strong>
                    <p className="download-status">
                      <span className="download-state">
                        {item.verifyPath
                          ? tr("状态待确认")
                          : item.localSaved ? tr("已保存到本机")
                          : labels[item.state] ? tr(labels[item.state]) : tr("状态待确认")}
                        {item.state === "downloading" &&
                          item.totalBytes > 0 &&
                          ` · ${Math.min(100, Math.floor((item.receivedBytes / item.totalBytes) * 100))}%`}
                      </span>
                      {item.path && (
                        <span className="download-path" title={item.path}>
                          {remote
                            ? item.localSaved
                              ? tr("本机：")
                              : tr("云端：")
                            : ""}
                          {item.path}
                        </span>
                      )}
                    </p>
                    {item.state === "downloading" && (
                      <progress
                        aria-label={tr("{0} 下载进度", (item.name))}
                        value={
                          item.totalBytes > 0 ? item.receivedBytes : undefined
                        }
                        max={item.totalBytes > 0 ? item.totalBytes : 1}
                      />
                    )}
                    {notice?.id === item.id && <p role="status">{notice.text}</p>}
                    {item.error && <p role="status">{localizeBackendMessage(item.error, tr)}</p>}
                    {item.openError && <p role="status">{localizeBackendMessage(item.openError, tr)}</p>}
                    {(item.state === "saved" || item.state === "temporary" || item.retryable) && (
                      <div className="download-actions">
                        {(item.state === "saved" || item.target !== "desktop") &&
                          (!remote || item.liveDownload?.state !== "canceled") && (
                          <button
                            className="download-text-action"
                            disabled={Boolean(retrying) || item.verifyPath}
                            onClick={() => act(item, "save")}
                          >
                            <Save size={13} />
                            {retrying === `save:${item.id}` ? tr("正在保存…")
                              : remote && item.localSaved ? tr("从云端重新下载…") : tr("另存为…")}
                          </button>
                        )}
                        {nativeAvailable() &&
                          item.state === "saved" && item.path &&
                          (!remote || item.localSaved) &&
                          [
                            ["open", "打开文件"],
                            ["reveal", "在文件夹中显示"],
                          ].map(([operation, label]) => (
                            <button
                              className={
                                operation === "open"
                                  ? "download-text-action"
                                  : "icon-button download-reveal"
                              }
                              key={operation}
                              disabled={retrying === `save:${item.id}` || item.verifyPath ||
                                (item.stale && (remote || Boolean(retrying))) ||
                                (!item.localSaved && (historyState !== "ready" || Boolean(retrying)))}
                              aria-label={tr(label)}
                              title={tr(label)}
                              onClick={() => act(item, operation)}
                            >
                              {operation === "reveal" ? (
                                <FolderOpen size={16} />
                              ) : (
                                tr(label)
                              )}
                            </button>
                          ))}
                        {item.retryable && (
                          <button
                            className="download-text-action"
                            disabled={!ready || Boolean(retrying)}
                            onClick={async () => {
                              setRetrying(item.id);
                              try {
                                await api(
                                  item.target === "desktop"
                                    ? "/input/files/download-retry"
                                    : "/browser/download-retry",
                                  {
                                    id: item.id,
                                    ...(item.target === "desktop"
                                      ? { target: "desktop" }
                                      : {}),
                                  },
                                );
                              } catch (error) {
                                onStatus(error.message);
                              } finally {
                                setRetrying("");
                              }
                            }}
                          >
                            {retrying === item.id ? tr("正在重试…") : tr("重试保存")}
                          </button>
                        )}
                        {!sessionOnly && item.target !== "desktop" && (item.liveDownload || item).retryable && (
                          <button
                            className="download-text-action"
                            disabled={!ready || Boolean(retrying) || item.verifyPath}
                            onClick={async () => {
                              setRetrying(`discard:${item.id}`);
                              try {
                                await api("/browser/download-discard", {
                                  id: item.id,
                                });
                              } catch (error) {
                                onStatus(error.message);
                              } finally {
                                setRetrying("");
                              }
                            }}
                          >
                            {retrying === `discard:${item.id}`
                              ? tr("正在丢弃…")
                              : item.localSaved ? tr("丢弃客机暂存文件") : tr("丢弃文件")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>,
          document.body,
        )}
    </>
  );
}
