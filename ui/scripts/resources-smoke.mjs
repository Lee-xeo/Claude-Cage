import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";
import { smokeCaptureDirectory } from "./smoke-captures.mjs";

const capture = await smokeCaptureDirectory("resources");
const { browser, page, errors, state } = await createWorkbench();
const windowsRuntime = process.env.CAGE_RESOURCE_RUNTIME === "hyperv";
const defaults = { automatic: true, memory_gib: 8, cpus: 6, disk_gib: 24 };
let allocation = defaults;
let observation = null;
let rejectSave = false;
let pendingSave;
const saves = [];
await page.route("**/api/environment/resources", async (route) => {
  if (route.request().method() === "POST") {
    if (pendingSave) await pendingSave.promise;
    if (rejectSave) return route.fulfill({ status: 400, contentType: "text/plain; charset=utf-8", body: "资源配置保存失败" });
    const body = route.request().postDataJSON();
    saves.push(body);
    if (body.allocation) allocation = body.allocation.automatic ? defaults : body.allocation;
    return route.fulfill({ json: { ok: true } });
  }
  return route.fulfill({ json: {
    ...allocation, ...(windowsRuntime ? { runtime: "hyperv", min_memory_gib: 4, min_cpus: 2 } : {}),
    running: Boolean(observation), observation,
    configured_memory_bytes: defaults.memory_gib * 2 ** 30, configured_cpus: defaults.cpus,
    recommended_memory_bytes: defaults.memory_gib * 2 ** 30, recommended_cpus: defaults.cpus,
    half_memory_gib: 12, half_cpus: 6, max_memory_gib: 18, max_cpus: 9,
  } });
});
async function open() {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("navigation", { name: "设置分组" }).getByRole("button", { name: "环境与恢复", exact: true }).click();
  await page.getByLabel("内存上限（GiB）", { exact: true }).waitFor();
}
try {
  await open();
  const resources = page.getByRole("region", { name: "计算资源" });
  assert.equal(await page.getByRole("button", { name: "保存资源配置", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "恢复默认", exact: true }).isDisabled(), true);
  if (windowsRuntime) {
    assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).getAttribute("min"), "4");
    assert.equal(await page.getByLabel("CPU 逻辑核心数", { exact: true }).getAttribute("min"), "2");
    await page.getByLabel("内存上限（GiB）", { exact: true }).fill("3");
    await page.getByRole("button", { name: "保存资源配置", exact: true }).click();
    assert.equal(saves.length, 0);

  }
  await page.getByLabel("内存上限（GiB）", { exact: true }).fill("4");
  await page.getByLabel("CPU 逻辑核心数", { exact: true }).fill("2");
  assert.equal(await page.getByText("没有未保存的修改", { exact: true }).count(), 0);
  const back = page.getByRole("button", { name: "返回工作台", exact: true });
  await back.click();
  const discard = page.getByRole("dialog", { name: "放弃尚未保存的修改？", exact: true });
  await discard.waitFor();
  await discard.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).inputValue(), "4");
  const navigation = page.getByRole("navigation", { name: "设置分组" });
  const environment = navigation.getByRole("button", { name: "环境与恢复", exact: true });
  const general = navigation.getByRole("button", { name: "通用", exact: true });
  await environment.click();
  assert.equal(await discard.count(), 0, "selecting the current section must keep the draft");
  await general.click();
  await discard.waitFor();
  await discard.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await environment.getAttribute("aria-current"), "page");
  assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).inputValue(), "4");
  assert.equal(await page.getByLabel("CPU 逻辑核心数", { exact: true }).inputValue(), "2");
  await general.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await resources.waitFor({ state: "hidden" });
  assert.equal(await general.getAttribute("aria-current"), "page");
  assert.equal(saves.length, 0, "discarding a draft must not save or apply resources");
  await environment.click();
  assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).inputValue(), "8");
  assert.equal(await page.getByLabel("CPU 逻辑核心数", { exact: true }).inputValue(), "6");
  await page.getByLabel("内存上限（GiB）", { exact: true }).fill("4");
  await page.getByLabel("CPU 逻辑核心数", { exact: true }).fill("2");
  await resources.screenshot({ path: capture + "/resources.png" });
  pendingSave = Promise.withResolvers();
  try {
    const sent = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/api/environment/resources"));
    await page.getByRole("button", { name: "保存资源配置", exact: true }).click();
    await sent;
    await resources.getByRole("button", { name: "正在保存…", exact: true }).waitFor();
    assert.ok(await general.isDisabled());
    assert.ok(await back.isDisabled());
    await page.keyboard.press("Escape");
    assert.equal(await discard.count(), 0, "a submitted save cannot be discarded");
    assert.ok(await resources.isVisible());
  } finally {
    pendingSave.resolve();
    pendingSave = undefined;
  }
  await page.getByText("已保存，下次启动环境时生效。", { exact: true }).waitFor();
  assert.ok(await general.isEnabled());
  assert.ok(await back.isEnabled());
  assert.deepEqual(allocation, { automatic: false, memory_gib: 4, cpus: 2, disk_gib: 24 });
  await page.reload();
  await open();
  assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).inputValue(), "4");
  assert.equal(await page.getByLabel("CPU 逻辑核心数", { exact: true }).inputValue(), "2");
  const memory = page.getByLabel("内存上限（GiB）", { exact: true });
  const cpus = page.getByLabel("CPU 逻辑核心数", { exact: true });
  const warning = page.getByRole("status").filter({ hasText: "超过主机总量的一半" });
  const save = page.getByRole("button", { name: "保存资源配置", exact: true });
  assert.equal(await memory.getAttribute("max"), "18");
  assert.equal(await cpus.getAttribute("max"), "9");
  await memory.fill("12");
  await cpus.fill("6");
  assert.equal(await warning.count(), 0);
  const savePosition = await save.boundingBox();
  await memory.fill("13");
  assert.equal(await warning.count(), 1);
  assert.deepEqual(await save.boundingBox(), savePosition);
  await memory.fill("12");
  await cpus.fill("7");
  await warning.waitFor();
  const count = saves.length;
  await memory.fill("19");
  await save.click();
  await memory.fill("18");
  await cpus.fill("10");
  await save.click();
  assert.equal(saves.length, count);
  await cpus.fill("9");
  await save.click();
  await page.getByText("已保存，下次启动环境时生效。", { exact: true }).waitFor();
  assert.deepEqual(allocation, { automatic: false, memory_gib: 18, cpus: 9, disk_gib: 24 });
  await page.reload();
  await open();
  assert.equal(await memory.inputValue(), "18");
  assert.equal(await cpus.inputValue(), "9");
  await warning.waitFor();
  await resources.screenshot({ path: capture + "/resources-high.png" });
  await page.getByLabel("内存上限（GiB）", { exact: true }).fill("6");
  rejectSave = true;
  await page.getByRole("button", { name: "保存资源配置", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "资源配置保存失败" }).waitFor();
  await page.waitForResponse(response => response.url().endsWith("/api/environment/resources") && response.request().method() === "GET" && response.ok());

  assert.equal(await page.getByRole("alert").filter({ hasText: "资源配置保存失败" }).isVisible(), true);
  assert.equal(await page.getByLabel("内存上限（GiB）", { exact: true }).inputValue(), "6");
  assert.ok(await back.isEnabled());
  await general.click();
  await discard.waitFor();
  await page.keyboard.press("Escape");
  await discard.waitFor({ state: "hidden" });
  assert.equal(await memory.inputValue(), "6");
  rejectSave = false;
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  assert.equal(await memory.inputValue(), "8");
  assert.equal(await cpus.inputValue(), "6");
  assert.equal(await warning.count(), 0);
  assert.equal(allocation.automatic, false, "reset stays a draft until saved");
  await page.getByRole("button", { name: "保存资源配置", exact: true }).click();
  await page.getByText("已保存，下次启动环境时生效。", { exact: true }).waitFor();
  assert.equal(allocation.automatic, true);
  await page.reload();
  await open();
  assert.equal(await page.getByRole("button", { name: "恢复默认", exact: true }).isDisabled(), true);
  assert.equal(await memory.inputValue(), "8");
  assert.equal(await page.getByRole("alert").filter({ hasText: "资源配置保存失败" }).count(), 0);
  observation = { host_pressure: true, pressure: false };
  await page.getByText("主机内存紧张，请关闭不需要的应用。", { exact: true }).waitFor();
  observation = { host_pressure: false, pressure: true };
  await page.getByText("环境内存紧张，请减少同时运行的任务。", { exact: true }).waitFor();
  // Saving general settings submits a different payload. Its job must not
  // silently close the page while an independent resource draft is open.
  await general.click();
  await page.getByRole("switch", { name: /本机启动的 Claude 正常退出后关闭标签/ }).click();
  await environment.click();
  await memory.fill("6");
  const writes = saves.length;
  const settingsSave = page.getByRole("button", { name: "保存设置", exact: true });
  const holdJob = route => {
    const { job } = state.status;
    if (job?.kind !== "settings") return route.fallback();
    return route.fulfill({ json: {
      ...state.status, workspace: state.settings.workspace,
      job: { ...job, running: true, message: "设置任务进行中" },
    } });
  };
  await page.route("**/api/status", holdJob);
  await settingsSave.click();
  await page.locator(".settings-footer").getByText("设置任务进行中", { exact: true }).waitFor();
  await back.click();
  await discard.waitFor();
  await page.keyboard.press("Escape");
  await discard.waitFor({ state: "hidden" });
  await page.unroute("**/api/status", holdJob);
  await settingsSave.waitFor({ state: "hidden" });
  assert.equal(state.saves.at(-1)?.auto_dismiss_host_terminals, true);
  assert.equal(await memory.inputValue(), "6");
  assert.ok(await save.isEnabled());
  assert.equal(saves.length, writes);
  await back.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await navigation.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log("Resource settings: manual save, reload, bounds, failure retention, defaults, persistence, navigation and separate settings save passed.");
} finally { await browser.close(); }
