import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

for (const language of ["ru", "ar", "my"]) {
  const text = JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  const button = (parent, key) => parent.getByRole("button", { name: text[key], exact: true });
  const actions = [];
  let stops = 0;
  const { page, browser, state, errors } = await createWorkbench({
    waitForReady: false,
    nativeRequest: async request => { actions.push(request.action); return null; },
    beforeNavigate: async (page, state) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      state.status.vm_running = true;
      state.status.can_restore = true;
      await page.route("**/api/client/language", route =>
        route.fulfill({ json: { language, active: language, system: "zh-CN" } }));
      await page.route("**/api/stop", route => {
        stops++;
        const job = { id: "stop-test", kind: "stop", running: false, error: "Test/".repeat(26) };
        state.status.job = job;
        return route.fulfill({ json: job });
      });
    },
  });
  const size = async (width, height, font) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(font => document.documentElement.style.setProperty("--ui-font-size", font + "px"), font);
  };
  async function check(title, choices) {
    const dialog = page.getByRole("dialog", { name: text[title], exact: true });
    await dialog.waitFor();
    await dialog.evaluate(async el => {
      await document.fonts.ready;
      await Promise.all(el.getAnimations().map(anim => anim.finished));
    });
    const check = await dialog.evaluate(el => {
      const head = el.querySelector(".modal-head").getBoundingClientRect();
      const title = el.querySelector("h2").getBoundingClientRect();
      const body = el.querySelector(".modal-body");
      const bounds = el.getBoundingClientRect();
      return {
        readable: title.top >= head.top - 1 && title.bottom <= head.bottom + 1 && body.clientHeight > 0,
        aligned: Math.abs(el.scrollTop) <= 1 && bounds.y >= -1 && bounds.bottom <= innerHeight + 1,
        width: [el, body, el.querySelector(".modal-footer")].every(e => e.scrollWidth <= e.clientWidth + 1),
        scroll: el.scrollHeight <= el.clientHeight + 1 || ["auto", "scroll"].includes(getComputedStyle(el).overflowY),
      };
    });
    assert.deepEqual(check, { readable: true, aligned: true, width: true, scroll: true }, language + " " + title);
    assert.equal(await dialog.getByRole("banner").count(), 0);
    assert.equal(await dialog.getByRole("contentinfo").count(), 0);
    const close = button(dialog, "关闭面板");
    const buttons = [close, ...choices.map(key => button(dialog, key))];
    assert.equal(await dialog.getByRole("button").count(), buttons.length);
    await close.focus();
    for (const target of [...buttons.slice(1), close]) {
      await page.keyboard.press("Tab");
      const reachable = await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        return document.activeElement === el && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) &&
          el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
      });
      assert.ok(reachable, language + " " + title + " " + await target.innerText());
    }
    await page.keyboard.press("Shift+Tab");
    assert.ok(await buttons.at(-1).evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  const quit = () => page.evaluate(() => window.cageNativeAction("quit"));
  try {
    await button(page, "设置").first().waitFor();
    for (const [width, height, font] of [[1024, 700, 14], [320, 460, 24], [480, 350, 24]]) {
      await size(width, height, font);
      await quit();
      await check("退出 Cage", ["取消", "保留运行并退出", "停止环境并退出"]);
    }
    assert.equal(stops, 0);
    await quit();
    await button(page, "停止环境并退出").click();
    await check("未能完成退出", ["留在 Cage", "仅退出桌面应用", "重试停止并退出"]);
    assert.equal(stops, 1);
    assert.ok(!actions.includes("quitNow"));

    await size(1024, 700, 14);
    await page.evaluate(() => window.cageNativeAction("settings"));
    const nav = page.getByRole("navigation", { name: text["设置分组"], exact: true });
    await button(nav, "环境与恢复").click();
    const restore = button(page, "恢复上一份配置");
    await size(320, 460, 24);
    await restore.click();
    await check("恢复上一份配置？", ["取消", "恢复并重启"]);
    assert.ok(await restore.evaluate(el => el === document.activeElement));
    assert.ok(!state.requests.some(request => request.path === "/restore"));
    assert.deepEqual(errors, []);
    console.log("PASS: localized confirmation layout and keyboard access", language);
  } finally {
    await browser.close();
  }
}
