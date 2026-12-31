import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deviceCommand, remoteDisplayActive } from "./mobile-cli/device-navigation.mjs";

test("remoteDisplayActive is true only when the remote display is visible and unobstructed", () => {
  assert.equal(remoteDisplayActive({ visible: true, covered: false, overlayOpen: false, documentHidden: false }), true);
  assert.equal(remoteDisplayActive({ visible: false, covered: false, overlayOpen: false, documentHidden: false }), false);
  assert.equal(remoteDisplayActive({ visible: true, covered: true, overlayOpen: false, documentHidden: false }), false);
  assert.equal(remoteDisplayActive({ visible: true, covered: false, overlayOpen: true, documentHidden: false }), false);
  assert.equal(remoteDisplayActive({ visible: true, covered: false, overlayOpen: false, documentHidden: true }), false);
  assert.equal(remoteDisplayActive(), false);
});

test("remote screen CSS blocks iOS image callout and drag without blocking pointer taps", () => {
  const css = readFileSync(new URL("./mobile-cli/remote-browser.css", import.meta.url), "utf8");
  const screenRule = css.match(/\.remote-screen\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(screenRule, /-webkit-touch-callout\s*:\s*none\b/);
  assert.match(screenRule, /-webkit-user-drag\s*:\s*none\b/);
  assert.doesNotMatch(screenRule, /pointer-events\s*:\s*none\b/);
  const surfaceRule = css.match(/\.display-surface\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(surfaceRule, /-webkit-touch-callout\s*:\s*none\b/);
  const stageRule = css.match(/\.remote-stage\.interactive\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(stageRule, /-webkit-touch-callout\s*:\s*none\b/);
});

test("deviceCommand forwards remoteDisplay state to the iOS WebKit bridge", () => {
  const sent = [];
  const previousWindow = globalThis.window;
  globalThis.window = {
    webkit: { messageHandlers: { cageDevices: { postMessage: message => sent.push(message) } } },
  };
  try {
    assert.equal(deviceCommand("remoteDisplay", { active: true }), true);
    assert.equal(deviceCommand("remoteDisplay", { active: false }), true);
    assert.deepEqual(sent, [
      { action: "remoteDisplay", active: true },
      { action: "remoteDisplay", active: false },
    ]);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
