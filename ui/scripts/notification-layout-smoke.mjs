// The notification column shrinks independently of the settings sidebar.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["ru", "ar"]) {
  const messages = JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const { page, browser, errors } = await createWorkbench({
    waitForReady: false,
    clientRequest(route, path) {
      if (path === "/client/context") return route.fulfill({ json: { mode: "local", connection_id: "local", client_platform: "darwin" } });
      if (path === "/client/language") return route.fulfill({ json: { language, active: language, system: "zh-CN" } });
      if (path === "/client/notifications") return route.fulfill({ json: { turn_completion: "unfocused", approval: "always", sound: false } });
      return route.fulfill({ json: {} });
    },
    nativeRequest({ action }) {
      if (action === "notificationStatus") return { permission: "denied", supported: true, canOpenSettings: true, sound: true };
      return null;
    },
  });
  try {
    await page.getByRole("button", { name: messages["设置"], exact: true }).click();
    const nav = page.getByRole("navigation", { name: messages["设置分组"] });
    await nav.getByRole("button", { name: messages["通知"], exact: true }).click();
    const panel = page.locator(".notification-settings");
    await panel.locator('[data-state="denied"]').waitFor();
    await page.waitForFunction(() => document.querySelector(".notification-settings [role=combobox]").value === "unfocused");
    for (const width of [320, 390, 520, 650, 960, 1280]) {
      await page.setViewportSize({ width, height: 840 });
      const issues = await panel.evaluate(panel => {
        const bounds = panel.getBoundingClientRect();
        const fields = panel.querySelectorAll(".notification-permission-copy, .notification-row-copy, button, button span, p, strong, small");
        return Array.from(fields).filter(field => {
          const rect = field.getBoundingClientRect();
          return !rect.width || rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
            (field.clientWidth && field.scrollWidth > field.clientWidth + 1);
        }).map(field => field.className || field.tagName);
      });
      assert.deepEqual(issues, [], `${language} at ${width}px`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
console.log("PASS: LTR and RTL notification settings fit the available space");
