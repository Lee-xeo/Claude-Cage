import assert from "node:assert/strict";
import test from "node:test";
import { createWorkbench } from "./workbench-fixture.mjs";
import { startDisplay } from "./rfb-wire-fixture.mjs";

// Closing one split pane can refocus the editor twice: once when it
// becomes the active pane and again when browser activation completes.
for (const [delayed, control] of [
  ["terminals/dismiss-ended", "appearance"],
  ["browser/activate", "appearance"],
  ["terminals/dismiss-ended", "worktree"],
]) {
  await test(control + " keeps keyboard input across " + delayed, async t => {
    const display = await startDisplay(process.env.CAGE_UI_URL || "http://127.0.0.1:5198", { sharedClipboard: true });
    t.after(() => display.close());
    const { browser, page, state, errors } = await createWorkbench({
      mockWebSockets: false, url: display.url, viewport: { width: 1440, height: 900 },
      beforeNavigate: async (page, state) => {
        await page.addInitScript(() => localStorage.setItem("cage.audio", JSON.stringify({ muted: true, volume: 1 })));
        const projects = ["/projects/alpha", "/projects/beta", "/projects/gamma"];
        Object.assign(state.status, { ready: true, vm_running: true, projects });
        state.settings.workspace = projects[0];
        state.terminals = [{ id: "t1", generation: 1, title: "任务 1", kind: "shell", closed: true, workspace: projects[0] }];
      },
    });
    const release = Promise.withResolvers();
    t.after(async () => { release.resolve(); await browser.close(); });
    page.setDefaultTimeout(5000);
    const button = name => page.getByRole("button", { name, exact: true });
    await button("beta 的操作").click();
    await page.getByRole("menuitem", { name: "打开文件" }).click();
    const canvas = page.locator(".remote-canvas canvas");
    await canvas.waitFor();
    await page.locator(".remote-view .view-overlay").waitFor({ state: "hidden" });
    const source = await page.getByRole("tab", { name: "任务 1" }).boundingBox();
    const box = await page.locator("main.workspace").boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 12 });
    await page.locator(".split-drop.split-right").waitFor();
    await page.mouse.up();
    await page.locator("main.workspace-split").waitFor();

    const activating = delayed === "browser/activate";
    const request = "**/api/" + delayed;
    await page.route("**/api/terminals/dismiss-ended", async route => {
      if (!activating) await release.promise;
      state.terminals = [];
      await route.fulfill({ json: { dismissed: ["t1"] } });
    });
    if (activating) await page.route(request, async route => { await release.promise; await route.fallback(); });
    await Promise.all([page.waitForRequest(request), button("关闭当前标签").click()]);
    const draft = page.getByRole("textbox", { name: "工作树名称" });
    if (control === "appearance") {
      await button("alpha 的操作").click();
      await page.getByRole("menuitem", { name: "外观" }).click();
      await page.keyboard.press("ArrowRight");
      assert.ok(await page.getByRole("radio", { name: "蓝色" }).isChecked());
    } else {
      await button("在 gamma 新建终端").click();
      await page.getByRole("menuitem", { name: /Claude 终端$/ }).click();
      await page.getByRole("checkbox", { name: "在独立 Git 工作树中启动" }).check();
      await draft.fill("draft");
    }
    const response = page.waitForResponse(request);
    release.resolve();
    await response;
    await page.locator("[data-terminal-pane]").waitFor({ state: "detached" });
    await page.waitForTimeout(180); // Allow the editor's delayed focus to run.
    if (control === "appearance") {
      await page.keyboard.press("ArrowRight");
      assert.ok(await page.getByRole("radio", { name: "绿色" }).isChecked());
    } else {
      await page.keyboard.type("-after");
      assert.equal(await draft.inputValue(), "draft-after");
    }
    await page.keyboard.press("Escape");
    await canvas.click();
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(100);
    assert.deepEqual(display.stats.keys, [{ down: true, symbol: 0xff51 }, { down: false, symbol: 0xff51 }]);
    assert.deepEqual(errors, []);
  });
}
