import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const submitted = { id: "our-settings", kind: "settings", running: true };
const successor = { id: "another-job", kind: "stop", running: false, message: "已完成" };
const finished = { ...submitted, running: false, superseded_by: successor.id };
const changed = "操作状态已变化，请核对状态后重试。";
const canceled = "设置已保存，后续操作已被停止环境取消";
const previous = { id: "old-job", kind: "settings", running: false };
const draft = "https://example.test/keep";

for (const scenario of ["normal", "success", "canceled", "expired", "mismatch", "late"]) {
  const reads = [];
  const release = Promise.withResolvers();
  const { browser, page, errors, state } = await createWorkbench({
    beforeNavigate: async (page, state) => {
      state.status.job = previous;
      if (scenario === "success") state.settings.max_terminals = 12;
      if (scenario === "late") {
        await page.addInitScript(() => {
          const fetch = window.fetch;
          window.fetch = (url, options) => {
            if (url === "/api/agent/jobs/our-settings") {
              options.signal.addEventListener("abort", () => { window.lookupAborted = true; });
            }
            return fetch(url, options);
          };
        });
      }
      await page.route("**/api/settings", async route => {
        if (route.request().method() !== "POST") return route.fallback();
        const body = route.request().postDataJSON();
        state.saves.push(body);
        if (["normal", "success", "canceled"].includes(scenario)) Object.assign(state.settings, body);
        state.status.job = scenario === "normal" ? { ...submitted, running: false } : successor;
        if (scenario === "success") {
          state.status.job = { ...successor, kind: "settings" };
          Object.assign(state.settings, { max_terminals: 64, close_host_terminals_on_disconnect: true });
          await release.promise;
        }
        return route.fulfill({ json: submitted });
      });
      await page.route("**/api/agent/jobs/**", async route => {
        const request = route.request();
        reads.push([request.method(), new URL(request.url()).pathname]);
        if (scenario === "expired") return route.fulfill({ status: 410, body: "Original job no longer available" });
        if (scenario === "mismatch") return route.fulfill({ json: successor });
        if (scenario === "late") await release.promise;
        const job = scenario === "canceled" ? {
          ...finished, canceled: true, settings_saved: true, message: canceled,
        } : finished;
        return route.fulfill({ json: job });
      });
    },
  });
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "设置分组", exact: true });
  const home = page.getByLabel("启动主页", { exact: true });
  const panel = page.locator(".settings-page");
  const save = button(panel, "保存设置");
  const limit = panel.getByRole("spinbutton", { name: "最大同时运行终端数" });
  try {
    await button(page, "设置").click();
    await button(nav, "通用").click();
    if (scenario === "canceled") await home.fill(draft);
    if (scenario === "success") {
      await limit.fill("1");
      // The successor's settings must reach the panel even while its proxy read is pending.
      await page.route("**/api/proxy", async route => {
        await release.promise;
        return route.fallback();
      }, { times: 1 });
    }
    await page.getByRole("switch", { name: /本机启动的 Claude 正常退出后关闭标签/ }).click();
    const expected = scenario === "normal" ? submitted.id : successor.id;
    const updated = page.waitForResponse(async response =>
      response.url().endsWith("/api/status") && (await response.json()).job?.id === expected);
    const lookup = scenario === "late" ? page.waitForRequest("**/api/agent/jobs/our-settings") : null;
    await save.click();
    await updated;
    if (scenario === "success") {
      // The next status can reach the renderer before the POST response.
      await panel.getByRole("switch", { name: /本机终端断开时/, checked: true }).waitFor();
      // A failed re-read must not let the old receipt replace the successor's limit.
      await page.route("**/api/settings", route => route.fulfill({ status: 503, body: "暂时不可用" }));
      assert.deepEqual(reads, []);
      release.resolve();
    }
    if (scenario === "late") {
      await lookup;
      state.status.job = { ...submitted, running: false, error: "保存失败，请重试" };
      await panel.getByText("保存失败，请重试", { exact: true }).waitFor();
      await page.waitForFunction(() => window.lookupAborted);
      release.resolve();
    }
    if (scenario === "normal" || scenario === "success") {
      await nav.waitFor({ state: "hidden" });
      if (scenario === "success") {
        await button(page, "设置").click();
        await button(nav, "通用").click();
        assert.equal(await limit.inputValue(), "64");
      }
    } else {
      const expectedMessage = scenario === "canceled" ? canceled : scenario === "late" ? "保存失败，请重试" : changed;
      await panel.getByText(expectedMessage, { exact: true }).waitFor();
      assert.ok(await home.isEnabled(), "the form stayed busy after the original job ended");
      if (scenario === "canceled") assert.equal(await home.inputValue(), draft);
    }
    assert.equal(state.saves.length, 1);
    assert.ok(!("browser_home_url" in state.saves[0]));
    assert.deepEqual(reads, scenario === "normal" ? [] : [["GET", "/api/agent/jobs/our-settings"]]);
    assert.deepEqual(errors, []);
    console.log("PASS: settings job", scenario);
  } finally {
    release.resolve();
    await browser.close();
  }
}
