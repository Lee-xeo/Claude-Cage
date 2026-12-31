import assert from "node:assert/strict";
import { createWorkbench, chooseInline } from "./workbench-fixture.mjs";

let stored = {
  enabled: true, available: true, cutoff: 0,
  sources: { default: "Default", fixture: "Fixture" },
  snapshot: { version: 1, today: "2026-12-01", days: [{
    date: "2025-12-01", model: "claude-opus-4-6", source: "fixture", client: "desktop_code",
    input_tokens: 100, output_tokens: 20, requests: 1,
  }] },
};
const { browser, page, errors } = await createWorkbench({ beforeNavigate: async page => {
  await page.route("**/api/token-usage", route => {
    const body = route.request().postDataJSON();
    if (body?.action === "clear") stored.snapshot.days = [];
    return route.fulfill({ json: stored });
  });
}});
try {
  await page.getByRole("button", { name: /^账户菜单，/ }).click();
  await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  const panel = page.getByRole("region", { name: "Claude 本地用量", exact: true });
  const refresh = panel.getByRole("button", { name: "刷新统计", exact: true });
  await refresh.waitFor();
  // Select a year, model, source and entry point that disappear after clearing data.
  await chooseInline(panel.getByRole("combobox", { name: "统计年份" }), "2025");
  await chooseInline(panel.getByRole("combobox", { name: "筛选模型" }), "claude-opus-4-6");
  await chooseInline(panel.getByRole("combobox", { name: "筛选日志来源" }), "fixture");
  await chooseInline(panel.getByRole("combobox", { name: "筛选运行入口" }), "desktop_code");
  const refreshed = page.waitForResponse(response => response.url().endsWith("/api/token-usage") && response.request().postDataJSON()?.action === "refresh");
  await refresh.click();
  await refreshed;
  await refresh.waitFor({ state: "visible" });
  assert.equal(await panel.getByRole("combobox", { name: "统计年份" }).textContent(), "2025 年");
  assert.equal(await panel.getByRole("combobox", { name: "筛选模型" }).textContent(), "claude-opus-4-6");
  await panel.locator(".token-settings summary").click();
  await panel.getByRole("button", { name: "清除统计", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "清除统计", exact: true }).click();
  await panel.getByText(/^尚无可统计的 Token 记录/).waitFor();
  stored.snapshot.days = [{
    date: "2026-11-30", model: "claude-sonnet-4-6", source: "default", client: "terminal",
    input_tokens: 200, output_tokens: 30, requests: 1,
  }];
  await refresh.click();
  await panel.getByRole("combobox", { name: "筛选模型" }).waitFor();
  assert.equal(await panel.getByRole("combobox", { name: "统计年份" }).textContent(), "2026 年");
  assert.equal(await panel.getByRole("combobox", { name: "筛选模型" }).textContent(), "全部模型");
  assert.equal(await panel.getByRole("combobox", { name: "筛选日志来源" }).textContent(), "全部来源");
  assert.equal(await panel.getByRole("combobox", { name: "筛选运行入口" }).textContent(), "全部入口");
  assert.equal(await panel.locator(".token-totals dd").first().textContent(), "230");
  assert.deepEqual(errors, []);
  console.log("PASS: token usage no longer filters new data by cleared selections");
} finally { await browser.close(); }
