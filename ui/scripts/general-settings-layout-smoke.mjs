import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const [id, platform] of [["ru", "Win32"], ["ar", "MacIntel"]]) {
  const t = JSON.parse(readFileSync(new URL(`../src/locales/${id}.json`, import.meta.url), "utf8"));
  const home = "https://example.test/";
  const { browser, page, errors, state } = await createWorkbench({
    waitForReady: false,
    beforeNavigate: async (page, state) => {
      await page.addInitScript(value => Object.defineProperty(navigator, "platform", { get: () => value }), platform);
      state.settings.browser_home_url = home;
      state.settings.balanced_display = true;
      state.settings.project_file_cache = false;
      await page.route("**/api/client/language", route => route.fulfill({ json: { language: id, active: id, system: id } }));
      await page.route("**/api/browser/preferences", route => route.fulfill({
        json: { browser_engine: "firefox", chrome_available: true, browser_home_url: home },
      }));
    },
  });
  try {
    await page.getByRole("button", { name: t["设置"], exact: true }).click();
    const settings = page.locator(".settings-content");
    const address = settings.locator("#browser-home");
    await settings.getByRole("button", { name: "Firefox", pressed: true }).waitFor();
    await address.fill(home + "page");
    await settings.getByRole("button", { name: t["保存"], exact: true }).waitFor();
    const keys = settings.locator(".shortcut-list kbd");
    const original = await keys.allTextContents();
    assert.ok(original.includes(platform === "Win32" ? "Ctrl+Shift+Enter" : "⌘⇧↵"));

    for (const [width, size] of [[320, 14], [390, 14], [390, 24], [720, 18], [960, 24], [1280, 14]]) {
      await page.setViewportSize({ width, height: 750 });
      const problems = await settings.evaluate(async (root, size) => {
        document.documentElement.style.setProperty("--ui-font-size", size + "px");
        await document.fonts.ready;
        const issues = [];
        for (const row of root.querySelectorAll(".settings-row, .choice, .shortcut-list > div")) {
          const container = row.closest(".settings-card, .choice-list, .shortcut-list").getBoundingClientRect();
          for (const el of row.querySelectorAll("input, button, button span, strong, small, kbd")) {
            const box = el.getBoundingClientRect();
            const cut = box.left < container.left - 1 || box.right > container.right + 1;
            const clipped = el.tagName !== "INPUT" && el.clientWidth && el.scrollWidth > el.clientWidth + 2;
            if (cut || clipped || !box.width) issues.push([el.tagName, el.textContent, Math.round(box.width)]);
          }
          if (row.scrollWidth > row.clientWidth + 2) issues.push(["row", row.scrollWidth - row.clientWidth]);
        }
        return issues;
      }, size);
      assert.deepEqual(problems, [], `${id} at ${width}px, font ${size}px`);
      assert.deepEqual(await keys.allTextContents(), original);
    }
    await page.setViewportSize({ width: 390, height: 750 });
    const clock = settings.getByRole("group", { name: t["时间显示格式"] });
    await clock.getByRole("button", { name: t["12 小时制（AM/PM）"] }).click();
    await clock.getByRole("button", { name: t["12 小时制（AM/PM）"], pressed: true }).waitFor();
    assert.equal(await address.inputValue(), home + "page");
    assert.ok(!state.requests.some(r => r.method === "POST" && r.path === "/browser/preferences"));
    assert.deepEqual(errors, []);
    console.log("PASS: general settings controls, input and shortcuts", id, platform);
  } finally {
    await browser.close();
  }
}
