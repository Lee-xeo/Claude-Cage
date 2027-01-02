// Pure helpers for workbench immersive mode (#2030).

export function hasImmersiveCriticalAlert({
  connectionError = "",
  fatal = "",
  storageRecovery = false,
  status = null,
  running = false,
  network = null,
} = {}) {
  return Boolean(
    connectionError ||
    fatal ||
    storageRecovery ||
    status?.network_error ||
    (running && network && !network.healthy),
  );
}

export function isMicrophoneCapturing(mic) {
  return Boolean(mic && (mic.state === "capturing" || mic.state === "starting"));
}

export function shouldShowImmersiveFloatingBar({ immersive = false, mic = null, criticalAlert = false } = {}) {
  return Boolean(immersive && (criticalAlert || isMicrophoneCapturing(mic)));
}

export function nextSidebarAfterImmersiveExit(savedWasOpen, currentCollapsed) {
  return savedWasOpen ? false : currentCollapsed;
}

// Reconcile immersive UI layout from the authoritative native or browser
// fullscreen state. Entering collapses the sidebar only after fullscreen is
// confirmed; exiting restores a previously open sidebar.
export function syncImmersiveFullscreenState({
  currentImmersive = false,
  nextFullscreen = false,
  sidebarCollapsed = false,
  savedSidebarOpen = false,
} = {}) {
  const target = Boolean(nextFullscreen);
  if (target === currentImmersive) {
    return {
      immersive: currentImmersive,
      sidebarCollapsed,
      savedSidebarOpen,
      changed: false,
    };
  }
  if (target) {
    return {
      immersive: true,
      sidebarCollapsed: true,
      savedSidebarOpen: !sidebarCollapsed,
      changed: true,
    };
  }
  return {
    immersive: false,
    sidebarCollapsed: nextSidebarAfterImmersiveExit(savedSidebarOpen, sidebarCollapsed),
    savedSidebarOpen: false,
    changed: true,
  };
}

// Request a fullscreen transition outside any React state updater and reconcile
// the UI only from the actual confirmed state (never leaving the layout stuck
// in immersive mode when the OS or browser rejects the request).
export async function requestImmersiveFullscreen({
  target,
  isNative = false,
  callNative = null,
  getNativeFullscreen = () => false,
  requestDomFullscreen = null,
  exitDomFullscreen = null,
  isDomFullscreen = () => false,
  applyFullscreen = () => {},
} = {}) {
  const want = Boolean(target);
  if (isNative) {
    try {
      const reply = await callNative?.("setFullscreen", { enabled: want });
      if (reply && typeof reply === "object" && typeof reply.fullscreen === "boolean") {
        if (!reply.pending) applyFullscreen(reply.fullscreen);
        return reply.fullscreen;
      }
      if (reply === true) {
        applyFullscreen(want);
        return want;
      }
      const actual = Boolean(getNativeFullscreen());
      applyFullscreen(actual);
      return actual;
    } catch {
      const actual = Boolean(getNativeFullscreen());
      applyFullscreen(actual);
      return actual;
    }
  }
  try {
    if (want) {
      if (!isDomFullscreen()) await requestDomFullscreen?.();
    } else if (isDomFullscreen()) {
      await exitDomFullscreen?.();
    }
  } catch {
    // Fall through to read the actual browser fullscreen element state.
  }
  const actual = Boolean(isDomFullscreen());
  applyFullscreen(actual);
  return actual;
}
