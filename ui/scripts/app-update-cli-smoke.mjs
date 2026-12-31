import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const ready = { phase: "ready", currentVersion: "0.1.0", latestVersion: "0.2.0", officialUpgrade: true };
const held = { ...ready, awaitingCliConfirmation: true };
const terminalHint = "请在运行 cage update 的终端确认或取消更新。";
const calls = [];
let snapshot = held;
let delayed;
const fixture = await createWorkbench({
  clientContext: { mode: "local", connection_id: "local", client_platform: "windows", server_platform: "windows" },
  nativeRequest: async request => {
    if (request.action !== "appUpdate") return null;
    calls.push(request.operation);
    if (delayed) return delayed.promise;
    return snapshot;
  },
});
const { page, state, browser, errors } = fixture;
const dialog = page.getByRole("dialog", { name: "停止环境并安装更新？" });
const install = dialog.getByRole("button", { name: "保存并停止环境后安装" });
const resume = page.getByRole("button", { name: "安装已下载的更新", exact: true });
const cli = page.getByRole("button", { name: terminalHint, exact: true });
const emit = async next => {
  snapshot = next;
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("cage-app-update", { detail })), next);
};
const noStop = () => {
  assert.equal(state.requests.filter(request => request.path === "/stop").length, 0);
  assert.ok(calls.every(operation => operation === "status"), JSON.stringify(calls));
};
async function assertPending() {
  await cli.waitFor();
  assert.ok(await cli.isDisabled());
  // installIconHints temporarily removes title while the tooltip is visible.
  await cli.hover();
  await page.getByRole("tooltip", { name: terminalHint, exact: true }).waitFor();
  await page.mouse.move(1, 1);
  assert.equal(await dialog.count(), 0);
  noStop();
}
async function resumeManually() {
  await emit(ready);
  await resume.waitFor();
  assert.equal(await dialog.count(), 0, "ending a CLI session must not open another prompt");
  await resume.click();
  await install.waitFor();
  await dialog.getByText(/本地未签名构建/).waitFor();
}
async function pauseStatus() {
  const count = calls.length;
  await page.evaluate(() => { window.completedStatusCalls = 0; });
  delayed = Promise.withResolvers();
  await install.click();
  await page.waitForFunction(async n => await window.updateCallCount() > n, count);
}
async function releaseStatus() {
  delayed.resolve(ready);
  delayed = null;
  await page.waitForFunction(() => window.completedStatusCalls > 0);
  await page.evaluate(() => { window.completedStatusCalls = 0; });
}
try {
  await page.exposeFunction("updateCallCount", () => calls.length);
  await page.evaluate(() => {
    window.completedStatusCalls = 0;
    const bridge = window.webkit.messageHandlers.cage;
    const post = bridge.postMessage.bind(bridge);
    bridge.postMessage = async request => {
      const result = await post(request);
      if (request.action === "appUpdate" && request.operation === "status") window.completedStatusCalls++;
      return result;
    };
  });
  // A reload during CLI confirmation must behave just like a live event.
  await page.locator(".app-update-button").waitFor();
  assert.equal(await dialog.count(), 0, "CLI confirmation opened a second installation dialog");
  await assertPending();
  // Keyboard users must be able to read the explanation without installing.
  await cli.focus();
  assert.ok(await cli.evaluate(button => button === document.activeElement));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  assert.ok(await cli.evaluate(button => button === document.activeElement));
  await page.getByRole("tooltip", { name: terminalHint, exact: true }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  assert.equal(await dialog.count(), 0);
  noStop();
  await resumeManually();

  // An existing GUI prompt must yield if the terminal takes over.
  await emit(held);
  await assertPending();
  await resumeManually();

  // The host may have changed before its event reaches the workbench.
  snapshot = held;
  await install.click();
  await assertPending();
  await resumeManually();

  // A changed package or a changed replacement warning needs a fresh action.
  snapshot = { ...ready, latestVersion: "0.2.1" };
  await install.click();
  await dialog.waitFor({ state: "hidden" });
  noStop();
  await resumeManually();
  snapshot = { ...ready, officialUpgrade: false };
  await install.click();
  await dialog.waitFor({ state: "hidden" });
  noStop();
  await resumeManually();

  // A late status response cannot authorize stopping after a new event.
  await pauseStatus();
  await emit(held);
  await assertPending();
  await releaseStatus();
  await resumeManually();

  // "Later" during the last status read cancels this attempt as well.
  await pauseStatus();
  await dialog.getByRole("button", { name: "稍后安装" }).click();
  await dialog.waitFor({ state: "hidden" });
  await releaseStatus();
  await resume.click();
  await install.waitFor();
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.waitFor({ state: "hidden" });
  noStop();
  assert.deepEqual(errors, []);
  console.log("PASS: CLI confirmation, handback, stale status and cancellation never stopped the environment");
} finally {
  delayed?.resolve(ready);
  await browser.close();
}
