import assert from "node:assert/strict";
import test from "node:test";
import {
  hasImmersiveCriticalAlert,
  isMicrophoneCapturing,
  nextSidebarAfterImmersiveExit,
  requestImmersiveFullscreen,
  shouldShowImmersiveFloatingBar,
  syncImmersiveFullscreenState,
} from "./immersive-mode.mjs";

test("hasImmersiveCriticalAlert surfaces connection, storage and network warnings while staying quiet when healthy", () => {
  assert.equal(hasImmersiveCriticalAlert({ running: true, network: { healthy: true }, status: {} }), false);
  assert.equal(hasImmersiveCriticalAlert({ running: false, network: { healthy: false }, status: {} }), false);
  assert.equal(hasImmersiveCriticalAlert({ running: true, network: { healthy: false }, status: {} }), true);
  assert.equal(hasImmersiveCriticalAlert({ running: true, network: { healthy: true }, status: { network_error: "blocked" } }), true);
  assert.equal(hasImmersiveCriticalAlert({ running: false, connectionError: "lost", network: { healthy: true }, status: {} }), true);
  assert.equal(hasImmersiveCriticalAlert({ running: false, fatal: "crash", network: { healthy: true }, status: {} }), true);
  assert.equal(hasImmersiveCriticalAlert({ running: false, storageRecovery: true, network: { healthy: true }, status: {} }), true);
});

test("nextSidebarAfterImmersiveExit restores only a sidebar that was open before entering immersive mode", () => {
  assert.equal(nextSidebarAfterImmersiveExit(true, true), false);
  assert.equal(nextSidebarAfterImmersiveExit(false, true), true);
  assert.equal(nextSidebarAfterImmersiveExit(false, false), false);
});

test("F11 toggle, system Esc exit, native rejection, and active microphone capture stay synchronized", async () => {
  let state = { immersive: false, sidebarCollapsed: false, savedSidebarOpen: false };
  const apply = (fullscreen) => {
    const next = syncImmersiveFullscreenState({
      currentImmersive: state.immersive,
      nextFullscreen: fullscreen,
      sidebarCollapsed: state.sidebarCollapsed,
      savedSidebarOpen: state.savedSidebarOpen,
    });
    state = {
      immersive: next.immersive,
      sidebarCollapsed: next.sidebarCollapsed,
      savedSidebarOpen: next.savedSidebarOpen,
    };
  };

  // 1. Toggle failure / OS rejection: must never trap UI in immersive mode or collapse sidebar.
  await requestImmersiveFullscreen({
    target: true,
    isNative: true,
    callNative: async () => { throw new Error("system denied fullscreen"); },
    getNativeFullscreen: () => false,
    applyFullscreen: apply,
  });
  assert.deepEqual(state, { immersive: false, sidebarCollapsed: false, savedSidebarOpen: false });

  // Pending native transition (macOS/Linux) waits for actual OS confirmation, and stays out on failure event.
  await requestImmersiveFullscreen({
    target: true,
    isNative: true,
    callNative: async () => ({ fullscreen: false, pending: true }),
    getNativeFullscreen: () => false,
    applyFullscreen: apply,
  });
  assert.equal(state.immersive, false);
  apply(false); // windowDidFailToEnterFullScreen
  assert.deepEqual(state, { immersive: false, sidebarCollapsed: false, savedSidebarOpen: false });

  // 2. F11 enter confirmed by OS -> enters immersive and collapses sidebar while remembering it was open.
  apply(true); // windowDidEnterFullScreen
  assert.deepEqual(state, { immersive: true, sidebarCollapsed: true, savedSidebarOpen: true });

  // 3. Active microphone capture stays visibly surfaced with exit entry even when alerts are quiet.
  assert.equal(isMicrophoneCapturing({ state: "capturing" }), true);
  assert.equal(isMicrophoneCapturing({ state: "starting" }), true);
  assert.equal(isMicrophoneCapturing({ state: "idle" }), false);
  assert.equal(shouldShowImmersiveFloatingBar({ immersive: true, mic: { state: "capturing" }, criticalAlert: false }), true);
  assert.equal(shouldShowImmersiveFloatingBar({ immersive: true, mic: { state: "idle" }, criticalAlert: false }), false);

  // 4. System exit (Esc / macOS green button) synchronizes UI out of immersive and restores sidebar.
  apply(false); // windowDidExitFullScreen
  assert.deepEqual(state, { immersive: false, sidebarCollapsed: false, savedSidebarOpen: false });

  // Browser mode rejection keeps layout synchronized to actual document.fullscreenElement.
  let domFull = false;
  await requestImmersiveFullscreen({
    target: true,
    isNative: false,
    requestDomFullscreen: async () => { throw new Error("blocked"); },
    isDomFullscreen: () => domFull,
    applyFullscreen: apply,
  });
  assert.equal(state.immersive, false);
  await requestImmersiveFullscreen({
    target: true,
    isNative: false,
    requestDomFullscreen: async () => { domFull = true; },
    isDomFullscreen: () => domFull,
    applyFullscreen: apply,
  });
  assert.equal(state.immersive, true);
  domFull = false;
  apply(domFull); // fullscreenchange after Esc
  assert.equal(state.immersive, false);
});
