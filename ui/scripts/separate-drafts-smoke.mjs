import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const { browser, page, errors, state } = await createWorkbench({
  beforeNavigate: (_page, state) => { state.status.can_restore = true; },
});
const button = (parent, name) => parent.getByRole("button", { name, exact: true });
const navigation = page.getByRole("navigation", { name: "设置分组", exact: true });
const footer = page.locator(".settings-footer");
const generalSave = button(footer, "保存设置");
const discard = page.getByRole("dialog", { name: "放弃尚未保存的修改？" });
const home = page.getByLabel("启动主页", { exact: true });
const profile = page.locator(".account-profile-name");
const writes = path => state.requests.filter(r => r.method === "POST" && r.path === path);
const toggle = page.getByRole("switch", { name: /本机启动的 Claude 正常退出后关闭标签/ });
const original = state.settings.browser_home_url;
const next = "https://example.test/second";
const restoreReply = Promise.withResolvers();
const holdJob = route => {
  const { job } = state.status;
  if (state.saves.length !== 2 || job?.kind !== "settings") return route.fallback();
  return route.fulfill({ json: {
    ...state.status, workspace: state.settings.workspace,
    job: { ...job, running: true, message: "设置任务进行中" },
  } });
};
async function openGeneral() {
  await button(page, "设置").click();
  await button(navigation, "通用").click();
  await home.waitFor();
}

try {
  // The footer does not submit the homepage. Preserve it for an explicit save.
  await openGeneral();
  await home.fill(next);
  await toggle.click();
  await generalSave.click();
  await footer.waitFor({ state: "hidden" });
  assert.equal(state.saves.length, 1);
  assert.ok(state.saves[0].auto_dismiss_host_terminals);
  assert.ok(!("browser_home_url" in state.saves[0]));
  assert.equal(state.settings.browser_home_url, original);
  assert.equal(writes("/browser/preferences").length, 0);
  assert.ok(await navigation.isVisible(), "saving general settings closed a separate homepage draft");
  assert.equal(await home.inputValue(), next);
  const saveHome = button(page.locator(".settings-row").filter({ has: home }), "保存");
  await saveHome.click();
  await saveHome.waitFor({ state: "hidden" });
  assert.deepEqual(writes("/browser/preferences").map(r => r.body), [{ browser_home_url: next }]);
  await page.keyboard.press("Escape");
  await navigation.waitFor({ state: "hidden" });

  // Escape during a running job may discard other changes only after confirmation.
  await openGeneral();
  assert.equal(await home.inputValue(), next);
  await toggle.click();
  await button(navigation, "账户").click();
  await profile.fill("Example name");
  await page.route("**/api/status", holdJob);
  await generalSave.click();
  await footer.getByText("设置任务进行中", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await discard.getByText("已提交的设置会继续保存。关闭此页面后，其他尚未保存的修改会丢失。", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await discard.waitFor({ state: "hidden" });
  await page.unroute("**/api/status", holdJob);
  await footer.waitFor({ state: "hidden" });
  assert.equal(await profile.inputValue(), "Example name");
  assert.equal(state.saves.length, 2);
  assert.equal(writes("/account/profile").length, 0);
  await button(page, "返回工作台").click();
  await button(discard, "放弃修改").click();
  await navigation.waitFor({ state: "hidden" });
  assert.equal(writes("/account/profile").length, 0);

  // The normal path still closes immediately after success.
  await openGeneral();
  await toggle.click();
  await generalSave.click();
  await navigation.waitFor({ state: "hidden" });
  assert.equal(state.saves.length, 3);
  assert.equal(await discard.count(), 0);
  // A restore replaces the entire configuration. Warn before dropping the
  // separate draft and keep the form intact on cancel or an invalid reply.
  await openGeneral();
  await home.fill(original);
  const environment = button(navigation, "环境与恢复");
  const restore = button(page, "恢复上一份配置");
  const prompt = page.getByRole("dialog", { name: "恢复上一份配置？" });
  const confirm = button(prompt, "恢复并重启");
  const restored = "https://example.test/previous";
  let attempts = 0;
  await page.route("**/api/restore", async route => {
    if (++attempts === 1) return route.fulfill({ json: {} });
    await restoreReply.promise;
    state.settings.browser_home_url = restored;
    state.status.job = { id: "restore-1", kind: "restore", running: false };
    await route.fulfill({ json: state.status.job });
  });
  await environment.click();
  await restore.click();
  await prompt.getByText(/尚未保存的修改会丢失/).waitFor();
  await page.keyboard.press("Escape");
  await prompt.waitFor({ state: "hidden" });
  assert.equal(attempts, 0);
  await restore.click();
  await confirm.click();
  await page.getByText("操作未返回任务编号，请核对状态后重试。", { exact: true }).waitFor();
  await button(navigation, "通用").click();
  assert.equal(await home.inputValue(), original);
  await environment.click();
  await restore.click();
  const requested = page.waitForRequest(r => r.url().endsWith("/api/restore"));
  await confirm.click();
  await requested;
  assert.ok(await restore.isDisabled());
  assert.ok(await button(navigation, "通用").isDisabled());
  assert.ok(await button(page, "返回工作台").isDisabled());
  restoreReply.resolve();
  await navigation.waitFor({ state: "hidden" });
  await openGeneral();
  assert.equal(await home.inputValue(), restored);
  assert.equal(attempts, 2);
  assert.equal(writes("/browser/preferences").length, 1);
  assert.equal(state.saves.length, 3);
  assert.deepEqual(errors, []);
  console.log("Independent drafts survive general saves. Restore checks for unsaved changes and rejects missing job IDs.");
} finally {
  restoreReply.resolve();
  await browser.close();
}
