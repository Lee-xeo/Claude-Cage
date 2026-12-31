import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["ru", "be", "ar"]) {
  const catalog = JSON.parse(await readFile(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const clientContext = { mode: "local", client_platform: "darwin", server_platform: "darwin" };
  const { page, browser, errors } = await createWorkbench({
    viewport: { width: 820, height: 580 },
    waitForReady: false,
    clientContext,
    beforeNavigate: async (_, state) => { state.account.username = "A".repeat(32); },
    clientRequest: (route, path) => {
      if (path === "/client/language") return route.fulfill({ json: { language, active: language, system: "zh-CN" } });
      if (path === "/client/context") return route.fulfill({ json: clientContext });
      return route.fulfill({ json: {} });
    },
  });
  try {
    const sidebar = page.locator(".workspace-sidebar");
    const settings = sidebar.getByRole("button", { name: catalog["设置"], exact: true });
    await settings.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const separator = page.getByRole("separator", { name: catalog["调整侧栏宽度"] });
    await separator.press("Home");
    assert.equal(await separator.getAttribute("aria-valuenow"), await separator.getAttribute("aria-valuemin"));
    for (const width of [820, 980, 1280]) {
      await page.setViewportSize({ width, height: 580 });
      const overflow = await sidebar.evaluate(el =>
        [...el.querySelectorAll(".sidebar-navigation, .sidebar-bottom, .sidebar-footer-actions, .sidebar-status")]
          .filter(part => part.scrollWidth > part.clientWidth + 1)
          .map(part => part.className));
      assert.deepEqual(overflow, [], `${language} sidebar at ${width}px`);
    }
    await page.setViewportSize({ width: 820, height: 580 });
    // A real click fails if the workbench covers the gear.
    await settings.click();
    await page.getByRole("navigation", { name: catalog["设置分组"], exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".settings-sidebar").waitFor({ state: "hidden" });
    await separator.press("Enter");
    assert.deepEqual(errors, []);
    console.log("PASS: localized sidebar and settings entry", language);
  } finally { await browser.close(); }
}
