import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const path = "/api/environment/resources";
for (const scenario of ["late success", "late failure", "previous failure", "readback failure"]) {
  const { browser, page, errors } = await createWorkbench({
    beforeNavigate: page => page.clock.install(),
  });
  const held = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let reads = 0;
  let writes = 0;
  let allocation = { automatic: true, memory_gib: 8, cpus: 4, disk_gib: 24 };
  const failed = "资源信息暂时不可用";
  await page.route("**" + path, async route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      assert.deepEqual(body.allocation, { automatic: false, memory_gib: 6, cpus: 4, disk_gib: 24 });
      allocation = body.allocation;
      writes++;
      return route.fulfill({ json: { ok: true } });
    }
    const snapshot = { ...allocation, running: false, max_memory_gib: 16, max_cpus: 8,
      recommended_memory_bytes: 8 * 2 ** 30, recommended_cpus: 4 };
    if (++reads !== 2) return route.fulfill({ json: snapshot });
    // Hold a poll with the original snapshot, except when the failure
    // occurs before the save or in the first read back after writing.
    if (scenario === "late success" || scenario === "late failure") await held.promise;
    await route.fulfill(scenario === "late success" ? { json: snapshot }
      : { status: 503, contentType: "text/plain; charset=utf-8", body: failed });
    finished.resolve();
  });
  try {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("navigation", { name: "设置分组" }).getByRole("button", { name: "环境与恢复" }).click();
    const form = page.getByRole("region", { name: "计算资源" });
    const memory = form.getByLabel("内存上限（GiB）", { exact: true });
    const save = form.getByRole("button", { name: "保存资源配置", exact: true });
    const alert = form.getByRole("alert");
    await memory.fill("6");
    const isRead = r => r.url().endsWith(path) && r.method() === "GET";
    if (scenario !== "readback failure") {
      const poll = page.waitForRequest(isRead);
      await page.clock.fastForward(4100);
      await poll;
      if (scenario === "previous failure") await alert.filter({ hasText: failed }).waitFor();
    }
    await save.click();
    if (scenario === "readback failure") {
      await alert.filter({ hasText: failed }).waitFor();
      const retry = page.waitForResponse(response => isRead(response.request()) && response.ok());
      await page.clock.fastForward(4100);
      await retry;
      await save.and(page.locator(":disabled")).waitFor();
    } else {
      await form.getByText("已保存，下次启动环境时生效。", { exact: true }).waitFor();
    }
    assert.equal(writes, 1);
    held.resolve();
    await finished.promise;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await memory.inputValue(), "6");
    assert.ok(await save.isDisabled(), "the confirmed allocation was marked as unsaved");
    assert.equal(await form.getByText("自定义配置 · 未保存", { exact: true }).count(), 0);
    assert.equal(await alert.count(), 0, "an older read error survived a successful refresh");

    const nextPoll = page.waitForResponse(response => isRead(response.request()) && response.ok());
    await page.clock.fastForward(4100);
    await nextPoll;
    assert.equal(writes, 1);
    await page.getByRole("button", { name: "返回工作台", exact: true }).click();
    await form.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("PASS: resource polling after", scenario);
  } finally {
    held.resolve();
    await browser.close();
  }
}
