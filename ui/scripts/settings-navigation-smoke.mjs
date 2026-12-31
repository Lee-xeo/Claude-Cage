import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["zh-CN", "ru", "ar"]) {
  const catalog = language === "zh-CN" ? {} :
    JSON.parse(await readFile(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const label = key => catalog[key] ?? key;
  const clientContext = { mode: "local", client_platform: "darwin", server_platform: "darwin" };
  const { browser, page, errors } = await createWorkbench({
    waitForReady: false,
    clientContext,
    clientRequest: (route, path) => {
      if (path === "/client/language") return route.fulfill({ json: { language, active: language, system: "zh-CN" } });
      if (path === "/client/context") return route.fulfill({ json: clientContext });
      if (path === "/client/about") return route.fulfill({ json: { version: "0.2.9", commit: "a".repeat(40) } });
      return route.fulfill({ json: {} });
    },
  });
  const button = (parent, key) => parent.getByRole("button", { name: label(key), exact: true });
  try {
    await button(page, "设置").click();
    const sidebar = page.locator(".settings-sidebar");
    const nav = sidebar.getByRole("navigation", { name: label("设置分组"), exact: true });
    const back = button(sidebar, "返回工作台");
    const about = button(nav, "关于");
    await back.waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height, size] of [[1280, 850, 14], [720, 500, 14], [390, 540, 14], [520, 540, 24], [520, 400, 14]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(px => document.documentElement.style.setProperty("--ui-font-size", px + "px"), size);
      const overflow = await sidebar.evaluate(el =>
        [el, el.querySelector("nav"), ...el.querySelectorAll("button, h2")]
          .filter(node => node.scrollWidth > node.clientWidth + 1)
          .map(node => node.getAttribute("aria-label") ?? node.className));
      assert.deepEqual(overflow, [], `${language} sidebar at ${width}px, font ${size}px`);
      const notifications = button(nav, "通知");
      await notifications.waitFor();
      if (language === "ru" && width === 390) {
        for (const target of [sidebar.getByRole("heading", { name: label("设置") }), notifications]) {
          const lines = await target.evaluate(el => {
            const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.data.trim());
            const range = document.createRange();
            range.selectNodeContents(text);
            return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
          });
          assert.equal(lines, 1, `${await target.innerText()} should fit on one line`);
        }
      }
      assert.ok(await back.locator("svg").isVisible());
      if (width === 1280) assert.ok(await notifications.locator("svg").isVisible());
    }

    // Focus must reveal the last item without moving the return button away.
    await back.focus();
    const count = await nav.getByRole("button").count();
    for (let i = 0; i < count; i++) await page.keyboard.press("Tab");
    assert.ok(await about.evaluate(el => {
      const area = el.closest("nav").getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return document.activeElement === el && el.matches(":focus-visible") &&
        style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 &&
        bounds.left - ring >= area.left - 1 && bounds.right + ring <= area.right + 1 &&
        bounds.top - ring >= area.top - 1 && bounds.bottom + ring <= area.bottom + 1;
    }), `${language} focus outline must fit the scrollport`);
    for (const control of [back, about]) {
      assert.ok(await control.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), `${language} focused section or return button is off screen`);
    }
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: label("关于 Cage"), exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await sidebar.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("PASS: localized settings sidebar and keyboard navigation", language);
  } finally { await browser.close(); }
}
