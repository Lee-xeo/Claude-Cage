import assert from "node:assert/strict";
import test from "node:test";
import {
  fileInputActionPayload,
  nativeChooserDesktops,
  nativeChooserMatches,
  runNativeDesktopChooser,
} from "./desktop-file-routing.mjs";

const codex = "0123456789abcdef01234567";
const other = "fedcba9876543210fedcba98";
const pane = "aaaaaaaaaaaaaaaaaaaaaaaa";
const chooser = (desktop, extra = {}) => ({ id: `req-${desktop || "none"}`, desktop, multiple: false, ...extra });

test("visible plugin desktop app answers only its own reported running instance", () => {
  const desktops = nativeChooserDesktops({
    managementPage: "plugin-view", desktopOpen: true,
    pluginDesktopOpen: true, pluginKey: "codex/codex", pluginInstance: { key: "codex/codex", id: codex },
  });
  assert.deepEqual(desktops, [codex]);
  assert.equal(nativeChooserMatches(chooser(codex), desktops), true);
  assert.equal(nativeChooserMatches(chooser(other), desktops), false, "another plugin instance");
  assert.equal(nativeChooserMatches(chooser("default"), desktops), false, "hidden default Desktop");
  assert.equal(nativeChooserMatches(chooser(undefined), desktops), false, "untagged default Desktop");
  assert.equal(nativeChooserMatches(chooser(pane), desktops), false, "hidden numbered Desktop");
});

test("plugin desktop app without a verified running instance answers nothing", () => {
  const base = { managementPage: "plugin-view", pluginDesktopOpen: true, pluginKey: "codex/codex" };
  assert.equal(nativeChooserDesktops({ ...base, pluginInstance: null }), null);
  assert.equal(nativeChooserDesktops({ ...base, pluginInstance: { key: "codex/codex", id: "" } }), null);
  // An instance reported by a different application page is not this one's.
  assert.equal(nativeChooserDesktops({ ...base, pluginInstance: { key: "antigravity/antigravity", id: other } }), null);
});

test("hidden views answer nothing", () => {
  const plugin = { managementPage: "plugin-view", pluginDesktopOpen: true, pluginKey: "codex/codex", pluginInstance: { key: "codex/codex", id: codex } };
  for (const hidden of [{ settingsOpen: true }, { storageRecovery: true }, { windowVisible: false }]) {
    assert.equal(nativeChooserDesktops({ ...plugin, ...hidden }), null);
    assert.equal(nativeChooserDesktops({ desktopOpen: true, ...hidden }), null);
  }
  // Another management page or a plugin web view hides every Desktop.
  assert.equal(nativeChooserDesktops({ desktopOpen: true, managementPage: "plugin-view" }), null);
  assert.equal(nativeChooserDesktops({ desktopOpen: true, managementPage: "claude-accounts" }), null);
  assert.equal(nativeChooserDesktops({ desktopOpen: false }), null);
  assert.equal(nativeChooserMatches(chooser(codex), null), false);
});

test("default and numbered Desktop views keep answering their own choosers", () => {
  const defaults = nativeChooserDesktops({ desktopOpen: true });
  assert.deepEqual(defaults, ["default"]);
  assert.equal(nativeChooserMatches(chooser("default"), defaults), true);
  assert.equal(nativeChooserMatches(chooser(undefined), defaults), true);
  assert.equal(nativeChooserMatches(chooser(codex), defaults), false, "plugin chooser while default Desktop is shown");

  const panes = nativeChooserDesktops({ desktopOpen: true, accountPaneIDs: [pane, other] });
  assert.deepEqual(panes, [pane, other]);
  assert.equal(nativeChooserMatches(chooser(pane), panes), true);
  assert.equal(nativeChooserMatches(chooser(other), panes), true);
  assert.equal(nativeChooserMatches(chooser("default"), panes), false, "default Desktop hidden behind panes");
  assert.equal(nativeChooserMatches(chooser(codex), panes), false, "plugin chooser while panes are shown");

  const mixed = nativeChooserDesktops({ desktopOpen: true, accountPaneIDs: ["default", pane] });
  assert.deepEqual(mixed, ["default", pane]);
  assert.equal(nativeChooserMatches(chooser("default"), mixed), true);
  assert.equal(nativeChooserMatches(chooser(undefined), mixed), true);
  assert.equal(nativeChooserMatches(chooser(pane), mixed), true);
  assert.equal(nativeChooserMatches(chooser(other), mixed), false, "hidden numbered Desktop during mixed split");
  assert.equal(nativeChooserMatches(chooser(codex), mixed), false, "plugin chooser during mixed split");
});

test("fileInputActionPayload preserves desktop instance ID for desktop and plugin upload requests", () => {
  assert.deepEqual(fileInputActionPayload({ id: "req-1" }), { id: "req-1" });
  assert.deepEqual(fileInputActionPayload({ id: "req-2", target: "browser", desktop: codex }), { id: "req-2" });
  assert.deepEqual(fileInputActionPayload({ id: "req-3", target: "desktop" }), { id: "req-3", target: "desktop" });
  assert.deepEqual(
    fileInputActionPayload({ id: "req-4", target: "desktop", desktop: codex }),
    { id: "req-4", target: "desktop", desktop: codex },
  );
});

test("runNativeDesktopChooser preserves original upload error and marks request handled when cancel rejects", async () => {
  const apiCalls = [];
  const statuses = [];
  const handled = await runNativeDesktopChooser({
    request: chooser(codex, { target: "desktop", multiple: true }),
    connection: "local",
    assertConnection: () => {},
    native: async (action) => {
      if (action === "chooseUploadFiles") return { canceled: false, fileSelection: "sel-1" };
      throw new Error("upload failed: unsupported metadata");
    },
    api: async (path, body) => {
      apiCalls.push({ path, body });
      throw new Error("request already closed (409)");
    },
    onStatus: (msg) => statuses.push(msg),
  });

  assert.equal(handled, true);
  assert.deepEqual(apiCalls, [
    { path: "/input/files/cancel", body: { id: `req-${codex}`, target: "desktop", desktop: codex } },
  ]);
  assert.deepEqual(statuses, ["upload failed: unsupported metadata"]);
});

test("runNativeDesktopChooser sends cancel once when user cancels and cancel endpoint rejects", async () => {
  const apiCalls = [];
  const statuses = [];
  const handled = await runNativeDesktopChooser({
    request: chooser(codex, { target: "desktop" }),
    connection: "local",
    assertConnection: () => {},
    native: async () => ({ canceled: true }),
    api: async (path, body) => {
      apiCalls.push({ path, body });
      throw new Error("409");
    },
    onStatus: (msg) => statuses.push(msg),
  });

  assert.equal(handled, true);
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].path, "/input/files/cancel");
  assert.deepEqual(statuses, []);
});

test("runNativeDesktopChooser completes plugin upload with desktop ID and rethrows on connection change", async () => {
  const calls = [];
  const statuses = [];
  const handled = await runNativeDesktopChooser({
    request: chooser(codex, { target: "desktop", multiple: false }),
    connection: "local",
    assertConnection: () => {},
    native: async (action, payload) => {
      calls.push({ kind: "native", action, payload });
      if (action === "chooseUploadFiles") return { canceled: false, fileSelection: "sel-2" };
      return { ok: true };
    },
    api: async (path, body) => {
      calls.push({ kind: "api", path, body });
      return { ok: true };
    },
    onStatus: (msg) => statuses.push(msg),
  });

  assert.equal(handled, true);
  assert.deepEqual(calls, [
    { kind: "native", action: "chooseUploadFiles", payload: { multiple: false } },
    { kind: "native", action: "uploadHostFiles", payload: { target: "desktop", id: `req-${codex}`, selection: "sel-2" } },
    { kind: "api", path: "/input/files/finish", body: { id: `req-${codex}`, target: "desktop", desktop: codex } },
  ]);
  assert.deepEqual(statuses, ["所选文件已交给应用，请在应用中确认上传结果"]);

  const switchedApiCalls = [];
  await assert.rejects(
    runNativeDesktopChooser({
      request: chooser(codex, { target: "desktop" }),
      connection: "conn-a",
      assertConnection: () => { throw new Error("connection changed"); },
      native: async () => ({ canceled: true }),
      api: async (path, body) => switchedApiCalls.push({ path, body }),
      onStatus: () => {},
    }),
    /connection changed/,
  );
  assert.deepEqual(switchedApiCalls, []);
});
