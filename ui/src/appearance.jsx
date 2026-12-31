import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, native, nativeAvailable } from "./api";
import { useAccount } from "./account";
import { isMac } from "./platform.mjs";
import {
  appearanceSurface,
  defaultAppearance,
  normalizeAppearance,
  themeVariables,
} from "./appearance-state.mjs";

// The cache only supplies initial colors until the profile is read.
function cacheAppearance(value) {
  try {
    localStorage.setItem("cage-appearance", JSON.stringify(value));
  } catch {
    // A full or disabled cache does not invalidate a successful profile request.
  }
}

function activeVariant(mode, systemDark) {
  return mode === "system" ? (systemDark ? "dark" : "light") : mode;
}

const AppearanceContext = createContext(null);
export const useAppearance = () => useContext(AppearanceContext);
export function AppearanceProvider({ children }) {
  const unlocked = useAccount().account?.unlocked;
  const [appearance, setAppearance] = useState(() => {
    try {
      return normalizeAppearance(
        JSON.parse(localStorage.getItem("cage-appearance")) ||
          defaultAppearance,
      );
    } catch {
      return defaultAppearance;
    }
  });
  const [systemDark, setSystemDark] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [systemReduced, setSystemReduced] = useState(
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [confirmed, setConfirmed] = useState(null),
    [loadAttempt, setLoadAttempt] = useState(0),
    [loadError, setLoadError] = useState(""),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState(""),
    [windowSyncFailed, setWindowSyncFailed] = useState(false);
  const revision = useRef(0),
    queue = useRef(Promise.resolve()),
    current = useRef(appearance);
  const loading = !confirmed && !loadError;
  const variant = activeVariant(appearance.mode, systemDark);
  const guestVariant = confirmed?.syncGuestTheme
    ? activeVariant(confirmed.mode, systemDark)
    : null;
  const theme = appearance[variant + "Theme"];
  current.current = appearance;
  useEffect(() => {
    let live = true;
    const load = () =>
      api("/appearance")
        .then((value) => {
          if (live) {
            const profile = normalizeAppearance(value);
            setConfirmed(profile);
            setAppearance(profile);
            cacheAppearance(profile);
          }
        })
        .catch((e) => {
          if (live) setLoadError(e.message);
        });
    if (loadAttempt === 0 && location.hash)
      window.addEventListener("cage-session-ready", load, { once: true });
    else load();
    return () => {
      live = false;
      window.removeEventListener("cage-session-ready", load);
    };
  }, [loadAttempt]);
  const retryLoad = () => {
    setLoadError("");
    setLoadAttempt(attempt => attempt + 1);
  };
  useEffect(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)"),
      reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const onDark = () => setSystemDark(dark.matches),
      onReduced = () => setSystemReduced(reduced.matches);
    dark.addEventListener("change", onDark);
    reduced.addEventListener("change", onReduced);
    return () => {
      dark.removeEventListener("change", onDark);
      reduced.removeEventListener("change", onReduced);
    };
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    const variables = themeVariables(theme, variant);
    for (const [key, value] of Object.entries(variables))
      root.style.setProperty(key, value);
    root.style.setProperty("--ui-font-size", appearance.uiFontSize + "px");
    root.style.setProperty("--code-font-size", appearance.codeFontSize + "px");
    root.style.setProperty(
      "--control-cursor",
      appearance.pointerCursors ? "pointer" : "default",
    );
    const surface = appearanceSurface({
      isMac,
      opaqueWindows: theme.opaqueWindows,
      fontSmoothing: appearance.fontSmoothing,
    });
    root.dataset.theme = variant;
    root.dataset.preset = theme.preset || "custom";
    root.dataset.translucent = String(surface.translucent);
    root.dataset.fontSmoothing = String(surface.fontSmoothing);
    root.dataset.blurStatusNetwork = String(appearance.blurStatusNetwork);
    root.dataset.reducedMotion = String(
      appearance.reducedMotion === "on" ||
        (appearance.reducedMotion === "system" && systemReduced),
    );
    root.style.colorScheme = variant;
    if (nativeAvailable()) {
      let live = true;
      native("appearance", {
        mode: appearance.mode,
        variant,
        background: variables["--sidebar"],
        foreground: variables["--sidebar-ink"],
        menuBackground: variables["--chrome"],
        menuForeground: variables["--ink"],
        muted: variables["--muted"],
        border: variables["--line"],
        hover: variables["--hover"],
        selected: variables["--selected"],
        danger: variables["--danger"],
        translucent: surface.translucent,
      }).then(
        () => { if (live) setWindowSyncFailed(false); },
        () => { if (live) setWindowSyncFailed(true); },
      );
      return () => { live = false; };
    }
  }, [appearance, variant, systemReduced]);
  useEffect(() => {
    // Only sync a confirmed profile. Preview changes can still fail to save.
    if (!unlocked || !guestVariant) return;
    api("/appearance/guest-theme", { variant: guestVariant }).catch(() => {});
  }, [unlocked, guestVariant]);
  const update = (next) => {
    // Saving a partial or stale startup copy would replace the whole profile.
    if (!confirmed) return Promise.resolve(false);
    next = normalizeAppearance(
      typeof next === "function" ? next(current.current) : next,
    );
    current.current = next;
    setAppearance(next);
    setSaving(true);
    setSaveError("");
    const id = ++revision.current;
    queue.current = queue.current
      .catch(() => {})
      .then(async () => {
        if (id !== revision.current) return;
        try {
          await api("/appearance", next);
          setConfirmed(next);
          cacheAppearance(next);
          if (id === revision.current) setSaving(false);
          return true;
        } catch (e) {
          if (id === revision.current) {
            setSaveError(e.message);
            setSaving(false);
          }
          return false;
        }
      });
    return queue.current;
  };
  return (
    <AppearanceContext.Provider
      value={{
        appearance,
        theme,
        variant,
        loading,
        loadError,
        retryLoad,
        saving,
        saveError,
        windowSyncFailed,
        update,
      }}
    >
      {children}
    </AppearanceContext.Provider>
  );
}
