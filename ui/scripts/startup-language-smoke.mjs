import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const setup of [true, false]) {
  const language = setup ? "ru" : "ar";
  const catalog = JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const writes = [];
  const { browser, page, errors } = await createWorkbench({
    waitForReady: false,
    initialization: { required: setup, tracked: true },
    clientContext: setup ? undefined : {
      mode: "none", connection_id: "empty", client_only: true, client_platform: "windows",
      connection: { state: "disconnected" },
    },
    beforeNavigate: async (page, state) => {
      if (setup) {
        state.status.local_vm_storage = true;
        await page.route("**/api/environment/storage", route => route.fulfill({ json: { directory: "/preview/demo", has_environment: false } }));
        await page.route("**/api/environment/guest-systems", route => route.fulfill({ json: { fresh: true, available: false } }));
      } else {
        await page.route("**/api/client/hosts", route => route.fulfill({ json: { hosts: [] } }));
      }
      await page.route("**/api/client/language", route => {
        if (route.request().method() === "POST") {
          writes.push(route.request().postDataJSON().language);
          return route.fulfill({ status: 500, body: "无法保存界面语言，请重试。" });
        }
        return route.fulfill({ json: { language, active: language, system: "zh-CN" } });
      });
    },
  });
  try {
    await page.locator(setup ? "#initialization-directory" : ".ssh-empty").waitFor();
    const trigger = page.getByRole("combobox", { name: catalog["界面语言"], exact: true });
    const check = async width => {
      await page.setViewportSize({ width, height: 600 });
      assert.equal(await trigger.count(), 1, `${width}: language selector must remain accessible`);
      const result = await trigger.evaluate(el => {
        const label = el.querySelector("span");
        const r = el.getBoundingClientRect();
        return {
          full: label.clientWidth > 0 && label.scrollWidth <= label.clientWidth + 1,
          visible: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
          hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
        };
      });
      assert.deepEqual(result, { full: true, visible: true, hit: true }, `${width}: ${language}`);
    };
    for (const width of [320, 390, 520, 640, 641, 1024]) await check(width);
    await check(390);
    if (!setup) {
      await trigger.focus();
      await page.keyboard.press("Tab");
      assert.ok(await page.locator(".ssh-sidebar").evaluate(el => el.contains(document.activeElement)));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
    }
    const content = page.locator(setup ? ".initialization-content" : ".ssh-sidebar");
    const top = await content.evaluate(async el => {
      // The setup panel enters with translateY. Measure the settled position.
      await document.fonts.ready;
      await Promise.all(el.getAnimations().map(animation => animation.finished));
      return el.getBoundingClientRect().top;
    });
    assert.ok((await trigger.boundingBox()).y < top);
    await trigger.press("Home");
    await page.getByRole("listbox").waitFor();
    assert.equal(await content.evaluate(el => el.getBoundingClientRect().top), top);
    await page.keyboard.press("Enter");
    await page.getByRole("alert").filter({ hasText: catalog["无法保存界面语言，请重试。"] }).waitFor();
    assert.deepEqual(writes, ["system"]);
    assert.equal(await trigger.getAttribute("value"), language);
    await check(320);
    assert.deepEqual(errors, []);
    console.log("PASS: language control and failed save in", setup ? "first-run setup" : "the host picker");
  } finally {
    await browser.close();
  }
}
