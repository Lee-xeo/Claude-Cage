import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

let reads = 0;
const secondRead = Promise.withResolvers();
const { browser, page, state, errors } = await createWorkbench({
  beforeNavigate: async (page, state) => {
    const { lightTheme, darkTheme } = state.appearance;
    Object.assign(state.appearance, {
      mode: "dark",
      syncGuestTheme: false,
      uiFontSize: 18,
      customThemes: [{ id: "sample", name: "Sample", lightTheme, darkTheme }],
    });
    await page.route("**/api/appearance", async (route) => {
      if (route.request().method() === "GET" && ++reads <= 2) {
        if (reads === 2) await secondRead.promise;
        return route.fulfill({ status: 503, body: "Temporary read failure" });
      }
      return route.fallback();
    });
    await page.route("**/api/appearance/codex", (route) =>
      route.fulfill({ status: 400, contentType: "text/plain; charset=utf-8", body: "未找到本机 Codex 配置" }),
    );
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "cage-appearance")
          throw new DOMException("Test cache is full", "QuotaExceededError");
        return setItem.call(this, key, value);
      };
    });
  },
  nativeRequest: ({ action, variant }) => {
    if (action === "appearance" && variant === "light")
      throw new Error("Native preview unavailable");
    return true;
  },
});
const button = (name) => page.getByRole("button", { name, exact: true });
const status = page.locator(".appearance-save-state");
const saved = () => status.getByText("更改自动保存，即时生效").waitFor();
const guestSync = () => page.waitForResponse(
  (res) => res.url().endsWith("/api/appearance/guest-theme") && res.ok(),
);
const writes = () => state.requests.filter(({ method, path }) =>
  method === "POST" && ["/appearance", "/appearance/guest-theme"].includes(path),
).map(({ path, body }) => path === "/appearance" ? "save " + body.mode : "guest " + body.variant);

try {
  const original = structuredClone(state.appearance);
  await page.getByRole("button", { name: /^设置/ }).click();
  await button("外观").click();
  const light = button("浅色"), dark = button("深色");
  const retryRead = button("重试读取"), retrySave = button("重试保存");
  await status.waitFor();
  assert.equal(await retrySave.count(), 0, "读取失败时不能用缓存覆盖整个外观配置");
  assert.ok(await light.isDisabled());
  await retryRead.click();
  await status.getByText("正在读取…").waitFor();
  assert.ok(await light.isDisabled());
  secondRead.resolve();
  await retryRead.waitFor();
  assert.equal(reads, 2);
  assert.ok(await light.isDisabled());
  await retryRead.click();
  await saved();
  assert.equal(reads, 3);
  assert.deepEqual(writes(), []);
  assert.equal(await dark.getAttribute("aria-pressed"), "true");
  assert.deepEqual(state.appearance, original);

  await light.click();
  await saved();
  await page.getByText("外观已应用到工作台，原生窗口未能同步，请重新打开 Cage。", { exact: true }).waitFor();
  assert.equal(await retrySave.count(), 0, "窗口或缓存异常不应重试已成功的写入");
  assert.deepEqual(state.appearance, { ...original, mode: "light" });
  assert.deepEqual(writes(), ["save light"]);

  const sync = page.getByRole("switch", { name: "同步环境内部主题", exact: true });
  await Promise.all([guestSync(), sync.click()]);
  await saved();
  const first = ["save light", "save light", "guest light"];
  assert.deepEqual(writes(), first);
  await button("从本机 Codex 同步").click();
  const importError = page.getByText("未找到本机 Codex 配置", { exact: true });
  await importError.waitFor();
  state.failAppearance = true;
  await dark.click();
  await retrySave.waitFor();
  await page.getByText("外观设置未能保存，请重试", { exact: true }).waitFor();
  assert.equal(await importError.count(), 0);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(state.appearance.mode, "light");
  assert.deepEqual(writes(), [...first, "save dark"]);
  state.failAppearance = false;
  await Promise.all([guestSync(), retrySave.click()]);
  await saved();
  assert.deepEqual(writes(), [...first, "save dark", "save dark", "guest dark"]);
  assert.deepEqual(state.appearance, { ...original, syncGuestTheme: true });
  assert.equal(await page.locator(".appearance-settings").getByRole("alert").count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, reads, writes: writes() }));
} finally {
  secondRead.resolve();
  await browser.close();
}
