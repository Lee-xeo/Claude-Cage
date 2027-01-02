// Real workbench layout, with mock traffic and a pending (never real) microphone request.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const [language, clock12Hour] of [["fr", false], ["zh-CN", true], ["zh-CN", false], ["ru", true], ["ar", true]]) {
  const { browser, page, errors } = await createWorkbench({
    waitForReady: false,
    async beforeNavigate(page, state) {
      Object.assign(state.appearance, { uiFontSize: 14, reducedMotion: "always" });
      Object.assign(state.settings, { timezone: "America/New_York", clock_12_hour: clock12Hour });
      Object.assign(state.status, {
        ready: true, vm_running: true, job: { running: false, log: "fixture operation" },
        location: { ip: "192.0.2.17", country: "United States", city: "New York City" },
        safety: { gate: { mode: "open", until: "2027-01-02T03:30:00Z" } },
      });
      await page.clock.setFixedTime(new Date("2027-01-01T19:34:00Z"));
      await page.addInitScript(() => {
        localStorage.setItem("cage-sidebar-width", "248");
        Object.defineProperty(navigator, "mediaDevices", {
          value: { getUserMedia: () => new Promise(() => {}) },
        });
      });
      const format = { format: "s16le", sample_rate: 48000, channels: 1 };
      await page.route("**/api/audio/input", route => route.fulfill({ json: format }));
      await page.routeWebSocket("**/api/audio/input*", socket =>
        socket.send(JSON.stringify({ ...format, demand: true })));
      await page.route("**/api/client/language", route =>
        route.fulfill({ json: { language, active: language, system: language } }));
      await page.route("**/api/proxy/delay", route => route.fulfill({ json: { delay: 42 } }));
      await page.route("**/api/proxy/connections*", route =>
        route.fulfill({ json: { up: 2048, down: 1230 } }));
    },
  });
  try {
    page.setDefaultTimeout(6000);
    const bar = page.locator(".status-bar");
    await bar.locator(".mic-indicator.active").waitFor();
    await bar.getByText("42 ms", { exact: true }).waitFor();
    await bar.getByText("2.0 KiB/s", { exact: true }).waitFor();
    for (const width of [1280, 1154, 1051, 980, 920, 917, 916, 820]) {
      await page.setViewportSize({ width, height: 720 });
      const { rem, issues } = await bar.evaluate(async bar => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = bar.getBoundingClientRect();
        const style = getComputedStyle(bar);
        const content = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const rem = content / parseFloat(getComputedStyle(document.documentElement).fontSize);
        const issues = [];
        if (bar.scrollWidth > bar.clientWidth + 1) issues.push("overflow");
        const summary = bar.querySelector(".status-summary");
        if (summary && summary.scrollWidth > summary.clientWidth + 1) issues.push("network overflow");
        const speed = bar.querySelector(".status-network-speed");
        if ((speed.offsetWidth > 0) !== (rem > 46)) issues.push("speed threshold");
        for (const selector of [".status-network-value", ".status-latency span", ".mic-indicator",
          ".audio-controls button", ".status-clock", "button:has(.lucide-power)", ".status-spacer button",
          ".status-network-speed"]) {
          if (selector === ".status-network-speed" && rem <= 46) continue;
          const el = bar.querySelector(selector);
          const r = el.getBoundingClientRect();
          if (r.width < 12 || !r.height || r.left < box.left - 1 || r.right > box.right + 1 ||
            !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) {
            issues.push(selector);
          }
          if (selector !== ".status-network-value" && el.scrollWidth > el.clientWidth + 1) {
            issues.push(selector + " clipped");
          }
        }
        return { rem, issues };
      });
      if (width === 916) assert.equal(rem, 46, "exercise the actual 46rem boundary");
      if (width === 917) assert.ok(rem > 46, "one pixel above the boundary");
      assert.deepEqual(issues, [], `${language} ${clock12Hour ? "12h" : "24h"} at ${width}px, ${rem}rem`);
    }
    assert.deepEqual(errors, []);
    console.log("PASS: status layout", language, clock12Hour ? "12h" : "24h");
  } finally {
    await browser.close();
  }
}
