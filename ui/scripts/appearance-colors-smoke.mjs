// Check wrapped captions, validation and the expanded editor without saving a theme.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["ru", "fr", "ar"]) {
  const t = JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const { browser, page, errors, state } = await createWorkbench({
    waitForReady: false,
    beforeNavigate: async (page, state) => {
      state.status.vm_running = state.status.ready = true;
      await page.route("**/api/client/language", route =>
        route.fulfill({ json: { language, active: language, system: language } }));
    },
  });
  try {
    await page.getByRole("button", { name: t["设置"], exact: true }).click();
    await page.locator(".settings-sidebar").getByRole("button", { name: t["外观"], exact: true }).click();
    const card = page.locator(".appearance-theme-card").first();
    await card.locator(".theme-customize").click();
    await card.locator("summary").first().click();
    const field = card.locator(".theme-swatch-hex").first();
    const original = await field.inputValue();
    for (const [width, size] of [[1280, 14], [920, 14], [800, 18], [520, 24], [390, 14], [320, 24]]) {
      await page.setViewportSize({ width, height: 760 });
      await page.evaluate(px => document.documentElement.style.setProperty("--ui-font-size", px + "px"), size);
      await field.fill("#bad");
      await card.locator(".theme-color-error").waitFor();
      const issues = await page.locator(".appearance-settings").evaluate(async root => {
        await document.fonts.ready;
        const issues = [];
        const controls = root.querySelectorAll(
          ".appearance-row, .theme-library, .appearance-theme-card, .theme-swatch-chip, .theme-swatch-hex, .theme-color-field, .theme-color-value input[type=text]",
        );
        for (const el of [root.parentElement, ...controls]) {
          if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) issues.push(el.className || el.tagName);
        }
        for (const bar of root.querySelectorAll(".theme-swatch-bar")) {
          const fields = [...bar.querySelectorAll(".theme-swatch-hex")].map(el => el.getBoundingClientRect());
          const sameRow = Math.abs(fields[0].x - fields[1].x) > 1;
          if (sameRow && fields.some(r => Math.abs(r.y - fields[0].y) > 1)) issues.push("misaligned fields");
        }
        return issues;
      });
      assert.deepEqual(issues, [], `${language} at ${width}px, font ${size}px`);
      await field.press("Escape");
      assert.equal(await field.inputValue(), original);
    }
    assert.ok(!state.requests.some(r => r.method === "POST" && r.path === "/appearance"));
    assert.deepEqual(errors, []);
    console.log("PASS: color fields, responsive layout and invalid edits", language);
  } finally {
    await browser.close();
  }
}
