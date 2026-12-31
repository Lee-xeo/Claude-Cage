import { mobileLocale, mobileText } from "./language.mjs";
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, Globe2, History, RefreshCw, Search, Trash2 } from "lucide-react";
import { InlineSelect } from "./inline-select";
import { accessDenied, browserRequest } from "./transport.mjs";
import { cleanDisplayURL, isAddressEntry } from "../browser-omnibox.mjs";

function formatTime(timestamp) {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(mobileLocale === "ru" ? mobileLocale : undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

export function PhoneHistory({ navigate, onClose, onChanged }) {
  const [items, setItems] = useState(null);
  const [list, setList] = useState({ query: "" });
  const [pending, setPending] = useState("list");
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  const [range, setRange] = useState("hour");
  const back = useRef(null);
  const mutation = useRef(null);
  const busy = Boolean(pending);
  const { query } = list;

  useEffect(() => {
    back.current?.focus({ preventScroll: true });
    return () => mutation.current?.abort();
  }, []);

  // A new filter supersedes only a list read, never a delete or clear.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const body = { mode: "list", query: list.query.trim(), limit: 120 };
        const next = await browserRequest("/history", { body, signal });
        if (signal.aborted) return;
        if (!Array.isArray(next?.items) || !next.items.every(isAddressEntry)) {
          throw new Error(mobileText("电脑返回的浏览历史格式无效，请更新电脑端 Cage。"));
        }
        setItems(next.items);
      } catch (e) {
        if (signal.aborted) return;
        if (!list.after || accessDenied(e)) setError(e.message);
        else setError(list.after === "delete"
          ? mobileText("已删除历史记录，但未能重新读取列表。请刷新浏览历史。")
          : mobileText("已清除浏览历史，但未能重新读取列表。请刷新浏览历史。"));
      } finally {
        if (!signal.aborted) setPending("");
      }
    };
    const timer = setTimeout(load, list.delay || 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [list]);

  const reload = (value, delay = 0, after = "") => {
    setError("");
    setClearing(false);
    setItems(null);
    setPending("list");
    setList({ query: value, delay, after });
  };

  const change = async body => {
    if (busy || mutation.current) return;
    const controller = new AbortController();
    const unconfirmed = body.mode === "delete"
      ? mobileText("删除结果尚未确认，请刷新浏览历史。")
      : mobileText("清除结果尚未确认，请刷新浏览历史。");
    mutation.current = controller;
    setPending(body.mode);
    setError("");
    setClearing(false);
    try {
      const result = await browserRequest("/history", { body, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (result?.ok !== true) throw new Error(unconfirmed);
      reload(query, 0, body.mode);
    } catch (e) {
      if (controller.signal.aborted) return;
      setItems(null);
      setPending("");
      // The host also returns 502 if a completed write lost its acknowledgement.
      setError(e.status >= 400 && e.status < 500 ? e.message : unconfirmed);
    } finally {
      mutation.current = null;
      // The write may have reached the guest even if we lost its reply.
      onChanged();
    }
  };

  const open = async url => {
    if (busy) return;
    setPending("open");
    setError("");
    try {
      if (await navigate(url)) onClose();
      else setError(mobileText("网页暂未打开，请查看远程连接。"));
    } catch (e) {
      setError(e.message);
    } finally {
      setPending("");
    }
  };

  return (
    <section className="phone-favorites phone-history" aria-label={mobileText("浏览历史")}>
      <div className="bookmark-heading">
        <button className="icon-button" type="button" ref={back} aria-label={mobileText("返回网页")} onClick={onClose}>
          <ArrowLeft size={18} />
        </button>
        <h2>{mobileText("浏览历史")}</h2>
        <button
          className="icon-button"
          type="button"
          disabled={busy || !items?.length}
          aria-label={mobileText("清除浏览历史")}
          onClick={() => setClearing(value => !value)}
        >
          <Trash2 size={17} />
        </button>
        <button
          className="icon-button"
          type="button"
          disabled={busy}
          aria-label={mobileText("刷新浏览历史")}
          onClick={() => reload(query)}
        >
          <RefreshCw size={18} />
        </button>
      </div>
      <label className="phone-history-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label={mobileText("搜索浏览历史")}
          placeholder={mobileText("搜索网址或标题")}
          value={query}
          readOnly={busy && pending !== "list"}
          onChange={event => reload(event.target.value, event.target.value ? 160 : 0)}
        />
      </label>
      {clearing && (
        <div className="phone-history-clear">
          <InlineSelect
            label={mobileText("清除范围")}
            value={range}
            disabled={busy}
            onChange={setRange}
            options={[
              { value: "hour", label: mobileText("最近 1 小时") },
              { value: "day", label: mobileText("最近 24 小时") },
              { value: "week", label: mobileText("最近 7 天") },
              { value: "all", label: mobileText("全部历史") },
            ]}
          />
          {query.trim() && <p className="nav-note">{mobileText("将清除所选时段的所有浏览历史，包括不符合搜索条件的记录。")}</p>}
          <div className="bookmark-save-actions">
            <button className="action" type="button" disabled={busy} onClick={() => setClearing(false)}>{mobileText("取消")}</button>
            <button className="action danger" type="button" disabled={busy} onClick={() => change({ mode: "clear", range })}>{mobileText("清除")}</button>
          </div>
        </div>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
      {items === null && !error && <p className="nav-note" role="status">{mobileText("正在读取浏览历史…")}</p>}
      {items && items.length === 0 && !error && (
        <p className="nav-note">{query.trim() ? mobileText("没有匹配的历史记录。") : mobileText("还没有浏览历史。")}</p>
      )}
      {items && items.length > 0 && (
        <ul className="phone-bookmarks">
          {items.map((item) => (
            <li key={`${item.id}-${item.url}`}>
              <button className="bookmark-open" type="button" disabled={busy} onClick={() => open(item.url)}>
                <Globe2 size={16} />
                <span>
                  <strong>{item.title || cleanDisplayURL(item.url)}</strong>
                  <small>{cleanDisplayURL(item.url)}{item.lastVisitTime ? ` · ${formatTime(item.lastVisitTime)}` : ""}</small>
                </span>
              </button>
              <button
                className="icon-button"
                type="button"
                disabled={busy}
                aria-label={mobileText("删除历史 {0}", item.title || item.url)}
                onClick={() => change({ mode: "delete", url: item.url })}
              >
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
