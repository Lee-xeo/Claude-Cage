// Run against the built workbench with its in-memory settings and proxy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["ru", "ar", "zh-CN"]) {
  const catalog = language === "zh-CN" ? {} :
    JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const text = key => catalog[key] ?? key;
  const instant = new Date("2027-01-01T19:34:00Z");
  const timezone = "America/New_York";
  const { browser, page, state, errors } = await createWorkbench({
    waitForReady: false,
    beforeNavigate: async (page, state) => {
      Object.assign(state.status, {
        ready: true, vm_running: true,
        location: { ip: "192.0.2.17", country: "United States", city: "New York City" },
        safety: { gate: { mode: "open", until: "2027-01-02T03:30:00Z" } },
      });
      Object.assign(state.settings, { timezone, clock_12_hour: false });
      await page.clock.setFixedTime(instant);
      await page.route("**/api/client/language", route =>
        route.fulfill({ json: { language, active: language, system: language } }));
      await page.route("**/api/proxy/delay", route => route.fulfill({ json: { delay: 166 } }));
      await page.route("**/api/proxy/connections*", route => route.fulfill({ json: { up: 0, down: 1230 } }));
    },
  });
  const button = key => page.getByRole("button", { name: text(key), exact: true });
  const clock = page.locator(".status-clock");
  const settings = page.locator(".settings-page");
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  try {
    await clock.waitFor();
    assert.equal(await clock.evaluate(el => (el.querySelector("time") || el).getAttribute("datetime")), instant.toISOString());
    if (language === "ru") {
      assert.match(await clock.innerText(), /14:34/);
      assert.match(await clock.getAttribute("title"), /02:34\s*PM/);
    }
    await clock.focus();
    await page.keyboard.press("Enter");
    await settings.waitFor();
    await page.waitForFunction(() => document.activeElement.matches('.settings-segmented [aria-pressed="true"]'));
    assert.ok(await focused(button("24 小时制")));
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    assert.equal(state.saves.length, 0);
    assert.ok(await focused(clock), "return focus to clock after dismissal");
    await clock.click();
    await button("12 小时制（AM/PM）").click();
    await button("保存设置").click();
    await settings.waitFor({ state: "hidden" });
    assert.equal(state.saves.length, 1);
    assert.equal(state.saves[0].clock_12_hour, true);
    assert.equal(state.saves[0].timezone, timezone);
    assert.ok(!state.requests.some(r => ["/stop", "/start", "/restart"].includes(r.path)));
    if (language === "ru") {
      await page.waitForFunction(() => /02:34\s*PM/.test(document.querySelector(".status-clock").innerText));
      assert.match(await clock.getAttribute("title"), /14:34/);
    }
    for (const [width, size] of [[1512, 14], [1280, 14], [1024, 14], [960, 24], [720, 18], [390, 24]]) {
      if (width <= 520) await button("收起侧栏").click();
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(px => document.documentElement.style.setProperty("--ui-font-size", px + "px"), size);
      const issues = await page.locator(".status-bar").evaluate(async bar => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const results = [];
        if (bar.scrollWidth > bar.clientWidth + 1) results.push("overflow");
        for (const selector of [".status-clock", ".audio-controls button", ".status-stop", ".status-safety"]) {
          const control = bar.querySelector(selector);
          const { x, y, width, height } = control.getBoundingClientRect();
          if (!width || !height || !control.contains(document.elementFromPoint(x + width / 2, y + height / 2))) {
            results.push(selector);
          }
        }
        return results;
      });
      assert.deepEqual(issues, [], `${language} at ${width}px, font ${size}px`);
    }
    await clock.click();
    await settings.waitFor();
    await page.waitForFunction(() => document.activeElement.matches('.settings-segmented [aria-pressed="true"]'));
    assert.ok(await focused(button("12 小时制（AM/PM）")));
    assert.deepEqual(errors, []);
    console.log("PASS: clock, format shortcut and status controls", language);
  } finally {
    await browser.close();
  }
}
