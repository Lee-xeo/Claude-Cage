import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

// At this instant Taipei is already in the next year, Los Angeles is not.
const instant = new Date("2027-01-01T02:07:00Z");
for (const [timezone, language, clock12Hour, expected] of [
  ["America/Los_Angeles", "zh-CN", true, /2026\D+12\D+31.*周四.*下午\s*06:07/],
  ["Asia/Taipei", "zh-CN", false, /2027\D+01\D+01.*周五.*10:07/],
  ["America/Los_Angeles", "fr", false, /jeu.*31\D+12\D+2026.*18:07/],
  ["Invalid/Zone", "zh-CN", false, /^--:--$/],
]) {
  const { browser, page, errors } = await createWorkbench({
    waitForReady: false,
    beforeNavigate: async (page, state) => {
      await page.clock.setFixedTime(instant);
      await page.route("**/api/client/language", route =>
        route.fulfill({ json: { language, active: language } }));
      Object.assign(state.settings, { timezone, clock_12_hour: clock12Hour });
      Object.assign(state.status, {
        vm_running: true, ready: true,
        location: { ip: "192.0.2.42", country: "US", city: "Los Angeles" },
      });
    },
  });
  try {
    const bar = page.locator("footer.status-bar");
    const clock = bar.locator("time.status-clock");
    const text = await clock.innerText();
    assert.match(text, expected);
    assert.equal(await clock.getAttribute("datetime"), instant.toISOString());
    for (const width of [1051, 820]) {
      await page.setViewportSize({ width, height: 620 });
      const fits = await bar.evaluate(el => el.scrollWidth <= el.clientWidth);
      assert.ok(fits, `${language} status bar overflows at ${width}px`);
    }
    assert.deepEqual(errors, []);
    console.log(timezone, language, text);
  } finally {
    await browser.close();
  }
}
