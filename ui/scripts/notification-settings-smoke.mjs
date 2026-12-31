// Exercise the settings and the real stream consumer. No native notification
// service, permission prompt, desktop profile or terminal is involved.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const stored = { turn_completion: "always", approval: "off", sound: false };
const writes = [];
let missing = true;
let delayedSave;
const { page, browser, errors } = await createWorkbench({
  waitForReady: false,
  async beforeNavigate(page, state) {
    state.status.ready = state.status.vm_running = true;
    await page.addInitScript(() => {
      const fetch = window.fetch;
      window.fetch = (url, options) => {
        if (url === "/api/client/notifications" && options.method === "GET" && !window.initialRead) {
          window.initialRead = Promise.withResolvers();
          return window.initialRead.promise;
        }
        return fetch(url, options);
      };
      window.EventSource = class extends EventTarget {
        constructor(url) {
          super();
          if (url.includes("/notifications/events")) window.notifications = this;
        }
        close() { if (window.notifications === this) window.notifications = null; }
      };
      window.prompts = 0;
      window.notices = [];
      window.confirmed = [];
      window.addEventListener("cage-notification-preferences", e => window.confirmed.push(e.detail));
      window.cageNativeBridge = {
        async postMessage({ action, id, sound }) {
          if (action === "notificationStatus") {
            if (window.delayedStatus) return window.delayedStatus.promise;
            return { supported: true, permission: "not_determined", sound: true };
          }
          if (action === "requestNotificationPermission") {
            window.prompts++;
            return { supported: true, permission: "authorized", sound: true };
          }
          if (action === "showNotification") {
            window.notices.push({ id, sound });
            return { delivered: true, permission: "authorized" };
          }
          return null;
        },
      };
    });
  },
  async clientRequest(route, path, body) {
    if (path === "/client/context") return route.fulfill({ json: { mode: "local", connection_id: "local", client_platform: "darwin" } });
    if (path !== "/client/notifications") return route.fulfill({ json: {} });
    const fail = body => route.fulfill({ status: 500, contentType: "text/plain", body });
    if (route.request().method() === "POST") {
      writes.push(body);
      if (writes.length === 1) return fail("无法保存通知设置，请重试。");
      if (delayedSave) {
        delayedSave.started.resolve();
        await delayedSave.finish.promise;
      }
      Object.assign(stored, body);
    } else if (missing) {
      missing = false;
      return fail("无法读取通知设置，请重试。");
    }
    return route.fulfill({ json: stored });
  },
});

try {
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "设置分组" });
  const panel = page.locator(".notification-settings");
  const turn = panel.getByRole("combobox", { name: "回合完成通知" });
  const approval = panel.getByRole("combobox", { name: "等待确认通知" });
  const sound = panel.getByRole("switch");
  const choose = async (control, name) => {
    await control.click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const rendered = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(() => window.initialRead && window.notifications);
  await button(page, "设置").click();
  await button(nav, "通知").click();
  await panel.getByRole("alert").waitFor();
  assert.ok(await turn.isDisabled() && await approval.isDisabled() && await sound.isDisabled());
  assert.deepEqual(writes, []);
  await button(panel, "重试").click();
  await panel.getByRole("alert").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector(".notification-settings [role=combobox]").value === "always");
  assert.equal(await sound.isChecked(), false);

  await choose(turn, "关闭");
  await panel.getByRole("alert").filter({ hasText: "无法保存通知设置" }).waitFor();
  assert.equal(await turn.evaluate(el => el.value), "always");
  assert.equal(await page.evaluate(() => window.confirmed.length), 0);
  await sound.click();
  await page.waitForFunction(() => window.confirmed.length === 1);
  assert.deepEqual(writes, [{ turn_completion: "off" }, { sound: true }]);
  assert.equal(await page.evaluate(() => window.prompts), 0);

  // The startup GET must not replace the new preferences used to deliver an event.
  await page.evaluate(() => window.initialRead.resolve(Response.json({ turn_completion: "off" })));
  await rendered();
  const notices = await page.evaluate(() => {
    const data = JSON.stringify({ kind: "turn_completed", id: "fixture" });
    window.notifications.dispatchEvent(new MessageEvent("notification", { data }));
    return window.notices;
  });
  assert.deepEqual(notices, [{ id: "fixture", sound: true }]);

  delayedSave = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
  await choose(approval, "始终");
  await delayedSave.started.promise;
  await button(nav, "通用").click();
  await button(nav, "通知").click();
  await approval.waitFor();
  await rendered();
  assert.ok(await approval.isDisabled());
  delayedSave.finish.resolve();
  await page.waitForFunction(() => window.confirmed.length === 2);
  await rendered();
  assert.equal(await approval.evaluate(el => el.value), "always");
  assert.equal(await page.evaluate(() => window.prompts), 0);
  assert.deepEqual(writes[2], { approval: "always" });

  // Two focus changes can cause the native status requests to resolve out of order.
  await page.evaluate(() => {
    window.previous = window.delayedStatus = Promise.withResolvers();
    window.dispatchEvent(new Event("cage-window-focus"));
    window.delayedStatus = Promise.withResolvers();
    window.dispatchEvent(new Event("cage-window-focus"));
    window.delayedStatus.resolve({ permission: "authorized", supported: true, sound: false });
  });
  await panel.locator('[data-state="authorized"]').waitFor();
  await page.evaluate(() => window.previous.resolve({ permission: "denied", sound: true }));
  await rendered();
  assert.ok(await panel.locator('[data-state="authorized"]').isVisible());
  assert.equal(await sound.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: notification reads, retry, partial writes, remount, focus ordering and event delivery");
} finally {
  delayedSave?.finish.resolve();
  await browser.close();
}
