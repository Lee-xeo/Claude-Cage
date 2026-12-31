import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Folder, ListFilter, RefreshCw, Search, Trash2 } from "lucide-react";
import { api } from "./api";
import { InlineSelect } from "./inline-select";
import { archiveLabels } from "./archive-labels.mjs";
import { isClientProjectPath } from "./workspace-state.mjs";
import "./cli-sessions.css";
import { activeInterfaceLanguage, translate, useTranslation } from "./interface-language.mjs";
import { archivedSessionMatchesQuery, archivedTargetsMatch, reconcileSessionSnapshot, retainArchivedSelection, startSessionPolling } from "./cli-session-state.mjs";
import { useWindowVisibility } from "./window-visibility.js";

export const desktopSessionRequest = (path, options = {}) => api("/cli" + path, options.body, undefined, {}, options);
export const sessionsChanged = () => window.dispatchEvent(new Event("cage-cli-sessions-changed"));
const archiveFilters = {all:"全部会话",pinned:"已置顶",deleting:"删除未完成"};

function ArchiveSelection({ items, selected, onToggle, disabled, label, children }) {
  const input = useRef(null);
  const count = items.filter(item => selected.has(item.id)).length;
  useEffect(() => { input.current.indeterminate = count > 0 && count < items.length; }, [count, items.length]);
  return <label className="archive-selection check-line">
    <input ref={input} type="checkbox" aria-label={label} checked={items.length > 0 && count === items.length}
      disabled={disabled} onChange={() => onToggle(items)} />
    {children && <span>{children}</span>}
  </label>;
}

export function useCLISessions(enabled, visible) {
  const [sessions, setSessions] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => { setLoading(true); setRevision(value => value + 1); };
  useEffect(() => {
    window.addEventListener("cage-cli-sessions-changed", refresh);
    return () => window.removeEventListener("cage-cli-sessions-changed", refresh);
  }, []);
  useEffect(() => {
    if (!enabled || !visible) { setLoading(false); return; }
    return startSessionPolling(signal => desktopSessionRequest("/sessions", { signal }), {
      onLoading: setLoading,
      onResult: result => {
        setSessions(previous => reconcileSessionSnapshot(previous, result.sessions || [], Boolean(result.notice)));
        setError(result.notice || "");
      },
      onError: error => setError(error.message),
    });
  }, [enabled, visible, revision]);
  const continued = view => {
    setSessions(previous => previous.map(session => session.id === view.id ? { ...session, paused: view.paused } : session));
    refresh();
  };
  return { sessions, error, loading, refresh, continued };
}

export function ArchivedSessions({ request = desktopSessionRequest, ready, onRestored, locale = activeInterfaceLanguage() }) {
  const tr = useTranslation();
  const formatCount = useMemo(() => new Intl.NumberFormat(locale).format, [locale]);
  const formatDate = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format, [locale]);
  const isVisible = useWindowVisibility();
  const [sessions, setSessions] = useState(null);
  const labels = useMemo(() => archiveLabels(sessions || [], tr, locale), [sessions, tr, locale]);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [bulkConfirm, setBulkConfirm] = useState(null);
  const [resultMessage, setResultMessage] = useState("");
  const [progress, setProgress] = useState(null);
  const onResult = useEffectEvent(result => {
    const list = result.sessions || [];
    setSessions(previous => reconcileSessionSnapshot(previous, list));
    setSelected(previous => retainArchivedSelection(previous, list));
    if (confirming && !archivedTargetsMatch([confirming], list, filter === "pinned")) {
      setConfirming(null);
      setResultMessage(translate("会话已变化，请重新核对后再决定是否删除。"));
    }
    if (bulkConfirm && !archivedTargetsMatch(bulkConfirm, list, filter === "pinned")) {
      setBulkConfirm(null);
      setResultMessage(translate("待删除会话已变化，已取消批量删除确认，请重新核对当前选择。"));
    }
    setReadError(result.notice || "");
  });
  useEffect(() => {
    if (busy || !isVisible) return;
    return startSessionPolling(signal => request("/sessions?archived=true", { signal }), {
      onResult,
      onError: error => setReadError(error.message),
    });
  }, [request, revision, busy, isVisible]);
  const change = async (items, operation) => {
    if (busy) return;
    setBusy(true); setError(""); setResultMessage("");
    setProgress({done:0, total:items.length});
    const completed = new Set(), failures = [];
    try {
      for (const session of items) {
        try {
          // Older hosts reject unknown fields. JSON omits an undefined version.
          const body = operation === "purge" ? { confirm: true, archive_version: session.archive_version } : {};
          await request("/sessions/" + session.id + "/" + operation, { body });
          completed.add(session.id);
        } catch (error) {
          if (operation === "purge" && error.status === 409) setConfirming(null);
          failures.push({session, message:error.message});
        }
        setProgress({done:completed.size + failures.length, total:items.length});
      }
      setSessions(list => list.filter(item => !completed.has(item.id)));
      setSelected(previous => new Set([...previous].filter(id => !completed.has(id))));
      if (completed.size) {
        setConfirming(null);
        setResultMessage(operation === "restore" ? translate("已取消归档 {0} 个会话。", formatCount(completed.size)) : translate("已永久删除 {0} 个会话。", formatCount(completed.size)));
        sessionsChanged();
      }
      setBulkConfirm(null);
      if (failures.length) setError(translate("{0} 个会话处理失败：{1}", formatCount(failures.length), failures.map(({session,message}) => translate("“{0}”：{1}", labels.sessions.get(session.id).description, message)).join("; ")));
      if (operation === "restore") for (const id of completed) onRestored?.(id);
    } finally { setBusy(false); setProgress(null); }
  };
  const resetSelection = (setter, value) => {
    setter(value); setSelected(new Set()); setBulkConfirm(null); setConfirming(null); setResultMessage("");
  };
  const toggleSelection = items => {
    const all = items.every(item => selected.has(item.id));
    setSelected(previous => {
      const next = new Set(previous);
      for (const item of items) { if (all) next.delete(item.id); else next.add(item.id); }
      return next;
    });
    setBulkConfirm(null); setConfirming(null); setResultMessage("");
  };
  const selectedProject = labels.projects.has(project) ? project : "";
  const groups = new Map();
  for (const session of sessions || []) {
    if (selectedProject && session.workspace !== selectedProject) continue;
    if (filter === "pinned" && !session.pinned || filter === "deleting" && !session.deleting) continue;
    if (!archivedSessionMatchesQuery(session, query)) continue;
    if (!groups.has(session.workspace)) groups.set(session.workspace, []);
    groups.get(session.workspace).push(session);
  }
  const visible = [...groups.values()].flat();
  const selectedItems = visible.filter(session => selected.has(session.id));
  const hasDeleting = selectedItems.some(session => session.deleting);
  return <section className="archived-sessions" aria-label={tr("已归档会话")}>
    <h2 className="archive-page-title">{tr("已归档会话")}</h2>
    <div className="archive-toolbar">
      <div className="archive-search"><Search size={16} aria-hidden="true" />
        <input className="archive-search-input" type="search" aria-label={tr("搜索已归档的会话")} placeholder={tr("搜索已归档的会话")} value={query} disabled={busy} onChange={event => resetSelection(setQuery, event.target.value)} />
      </div>
      <InlineSelect aria-label={tr("会话筛选")} value={filter} disabled={busy} onValueChange={value => resetSelection(setFilter, value)}
        displayLabel={<span className="archive-filter-label"><ListFilter size={17}/><span>{tr(archiveFilters[filter])}</span></span>}>
        {Object.entries(archiveFilters).map(([value,label]) => <option key={value} value={value}>{tr(label)}</option>)}
      </InlineSelect>
      <InlineSelect aria-label={tr("项目筛选")} value={selectedProject} disabled={busy} onValueChange={value => resetSelection(setProject, value)}
        displayLabel={<span className="archive-filter-label"><Folder size={17}/><span dir="auto">{selectedProject ? labels.projects.get(selectedProject) : tr("所有项目")}</span></span>}>
        <option value="">{tr("所有项目")}</option>
        {[...labels.projects].map(([path, label]) => <option key={path} value={path}>{label}</option>)}
      </InlineSelect>
    </div>
    {visible.length > 0 && <div className="archive-bulk-toolbar" role="group" aria-label={tr("批量处理会话")}>
      <ArchiveSelection items={visible} selected={selected} onToggle={toggleSelection} disabled={busy} label={tr("全选当前筛选结果")}>{tr("全选")}</ArchiveSelection>
      <span className="archive-note">{tr("已选择 {0} 个会话", formatCount(selectedItems.length))}</span>
      <div className="archived-session-actions">
        <button className="archive-button" disabled={busy || !selectedItems.length} onClick={() => resetSelection(setSelected, new Set())}>{tr("清空选择")}</button>
        <button className="archive-restore" disabled={busy || !selectedItems.length || hasDeleting} onClick={() => change(selectedItems, "restore")}>{tr("批量取消归档")}</button>
        <button className="archive-button archive-delete" disabled={busy || !ready || !selectedItems.length} onClick={() => { setConfirming(null); setResultMessage(""); setBulkConfirm(selectedItems); }}>{tr("批量删除")}</button>
      </div>
      {hasDeleting && <p className="archive-note archive-bulk-note">{tr("所选会话包含删除未完成项，请取消选择这些会话后再取消归档。")}</p>}
    </div>}
    {progress && <p role="status" className="archive-note">{tr("正在处理 {0} / {1} 个会话…", formatCount(progress.done), formatCount(progress.total))}</p>}
    {resultMessage && <p role="status" className="archive-note">{resultMessage}</p>}
    {bulkConfirm && <div className="archive-confirm" role="group" aria-label={tr("确认批量永久删除会话")}>
      <p>{tr("永久删除所选的 {0} 个会话及其 Claude Code 原始对话和子代理记录？此操作无法撤销。", formatCount(bulkConfirm.length))}</p>
      <ul className="archive-confirm-list" tabIndex={0}>
        {bulkConfirm.map(item => {
          const label = labels.sessions.get(item.id);
          return <li key={item.id}>
            <bdi>{label.title}</bdi>
            {item.worktree && <> · <bdi>{tr("工作树 {0}", item.worktree)}</bdi></>}
            {" · "}<bdi>{label.project}</bdi>
          </li>;
        })}
      </ul>
      <div className="archived-session-actions"><button className="archive-button" disabled={busy} onClick={() => setBulkConfirm(null)}>{tr("取消")}</button>
        <button className="archive-button archive-delete" disabled={busy || !ready} onClick={() => change(bulkConfirm, "purge")}>{tr("永久删除所选会话")}</button></div>
    </div>}
    {(error || readError) && <div role="alert" className="archive-error">{error || readError}
      {readError && <button className="archive-button" onClick={() => setRevision(value => value + 1)} disabled={busy}>{tr("重新读取")}</button>}
    </div>}
    {!sessions && !readError && <p role="status">{tr("正在读取…")}</p>}
    {sessions?.length === 0 && <p className="archive-note">{tr("暂无已归档会话。")}</p>}
    {Boolean(sessions?.length) && !groups.size && <p className="archive-note">{tr("没有符合筛选条件的已归档会话。")}</p>}
    {[...groups].map(([path,items]) => <section className="archive-project" key={path} aria-label={tr("{0}的已归档会话", labels.projects.get(path))}>
      <header className="archive-project-heading">
        <ArchiveSelection items={items} selected={selected} onToggle={toggleSelection} disabled={busy} label={tr("全选项目 {0} 的当前筛选结果", isClientProjectPath(path) ? labels.projects.get(path) : path)} />
        <Folder size={18}/><h3 dir="auto" title={isClientProjectPath(path) ? labels.projects.get(path) : path}>{labels.projects.get(path)}</h3><span>{tr("{0} 个会话", formatCount(items.length))}</span></header>
      <div className="archive-project-list">{items.map(session => {
        const date = new Date(session.updated_at);
        const { title, description } = labels.sessions.get(session.id);
        return <article className="archived-session" key={session.id}>
          <div className="archived-session-row">
            <ArchiveSelection items={[session]} selected={selected} onToggle={toggleSelection} disabled={busy}
              label={tr("选择会话 {0}", description)} />
            <div className="archived-session-title">
              <div className="archived-session-heading">
                <h4 dir="auto">{title}</h4>
                {session.worktree && <span className="archived-session-worktree">{tr("工作树 {0}", session.worktree)}</span>}
              </div>
              {!Number.isNaN(date.valueOf()) && <time dateTime={session.updated_at}>{formatDate(date)}</time>}
            </div>
            <div className="archived-session-actions">
              <button className="archive-icon-button" aria-label={session.deleting ? tr("重试删除") : tr("删除会话")} title={session.deleting ? tr("重试删除") : tr("删除会话")}
                disabled={busy || !ready} onClick={() => {
                  setBulkConfirm(null);
                  setResultMessage("");
                  if (session.deleting) change([session], "purge");
                  else setConfirming(session);
                }}>
                {session.deleting ? <RefreshCw size={16}/> : <Trash2 size={16}/>}</button>
              <button className="archive-restore" disabled={busy || session.deleting} onClick={() => change([session], "restore")}>{tr("取消归档")}</button>
            </div>
          </div>
          {session.deleting && <p className="archive-note">{tr("永久删除尚未完成，连接恢复后可重试。")}</p>}
          {confirming?.id === session.id && <div className="archive-confirm" role="group" aria-label={tr("确认永久删除会话")}>
            <span className="archive-note">{tr("项目 {0}", labels.projects.get(path))}</span>
            <p>{tr("永久删除“{0}”及其 Claude Code 原始对话和子代理记录？此操作无法撤销。",
              session.worktree ? tr("{0}（{1}）", title, tr("工作树 {0}", session.worktree)) : title)}</p>
            <div className="archived-session-actions"><button className="archive-button" disabled={busy} onClick={() => setConfirming(null)}>{tr("取消")}</button>
              <button className="archive-button archive-delete" disabled={busy || !ready} onClick={() => change([confirming], "purge")}>{tr("永久删除")}</button></div>
          </div>}
        </article>;
      })}</div>
    </section>)}
    {!ready && <p className="archive-note">{tr("启动主机环境后可以永久删除 Claude Code 原始记录。")}</p>}
  </section>;
}
