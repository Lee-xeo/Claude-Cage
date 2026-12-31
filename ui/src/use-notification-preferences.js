import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useTranslation } from "./interface-language.mjs";
import { defaultNotificationPreferences, normalizeNotificationPreferences } from "./notifications.mjs";

// The event stream and the settings panel belong to the same desktop profile.
// A write may finish after the panel has been closed or reopened.
export function useNotificationPreferences() {
  const tr = useTranslation();
  const confirmed = useRef(defaultNotificationPreferences);
  const [prefs, setPrefs] = useState(defaultNotificationPreferences);
  const [phase, setPhase] = useState("loading");
  const [error, setError] = useState("");
  const reading = useRef(null);
  const writing = useRef(false);

  const accept = useCallback((value) => {
    const next = normalizeNotificationPreferences(value);
    confirmed.current = next;
    setPrefs(next);
    setError("");
    setPhase("ready");
    return next;
  }, []);

  const reload = useCallback(async () => {
    if (writing.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setPhase("loading");
    setError("");
    try {
      const value = await api("/client/notifications", undefined, undefined, {}, { signal: controller.signal });
      if (!controller.signal.aborted) accept(value);
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e.message || tr("无法读取通知设置，请重试。"));
      setPhase("failed");
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, [accept, tr]);

  useEffect(() => {
    const onUpdated = (event) => {
      if (event.detail === confirmed.current) return;
      reading.current?.abort();
      reading.current = null;
      accept(event.detail);
    };
    void reload();
    window.addEventListener("cage-notification-preferences", onUpdated);
    return () => {
      reading.current?.abort();
      window.removeEventListener("cage-notification-preferences", onUpdated);
    };
  }, [accept, reload]);

  const save = async (patch) => {
    if (phase !== "ready" || reading.current || writing.current) return;
    writing.current = true;
    setError("");
    setPhase("saving");
    try {
      // The endpoint merges a partial request and returns all three saved fields.
      const saved = accept(await api("/client/notifications", patch));
      window.dispatchEvent(new CustomEvent("cage-notification-preferences", { detail: saved }));
      return saved;
    } catch (e) {
      setError(e.message || tr("无法保存通知设置，请重试。"));
      setPhase("ready");
    } finally {
      writing.current = false;
    }
  };

  return { confirmed, prefs, phase, error, reload, save };
}
