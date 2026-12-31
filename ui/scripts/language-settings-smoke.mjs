import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";

const ru = JSON.parse(readFileSync(new URL("../src/locales/ru.json", import.meta.url), "utf8"));
const posts = [];
let release, blocked, refreshes = 0;
let saved = { language: "zh-CN", active: "zh-CN", system: "fr" };
const { page, browser, errors } = await createWorkbench({
  beforeNavigate: async page => {
    await page.route("**/api/client/language", async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: saved });
      const { language } = route.request().postDataJSON();
      posts.push(language);
      // The host language can change between the preflight GET and the POST.
      const active = language === "system" ? "ar" : language;
      const result = { language, active, system: language === "system" ? active : saved.system };
      const reject = posts.length === 2;
      if (!reject) saved = result;
      await blocked;
      if (reject) return route.fulfill({ status: 500, body: "无法保存界面语言，请重试。" });
      return route.fulfill({ json: result });
    });
  },
  nativeRequest: ({ action }) => {
    if (action === "refreshLanguage") refreshes++;
  },
});

try {
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const control = name => page.getByRole("combobox", { name, exact: true });
  const select = async (trigger, id) => {
    await trigger.click();
    await page.locator(`[role="option"][data-value="${id}"]`).click();
  };
  async function saveAndReturn(t, id) {
    const trigger = control(t("界面语言"));
    const nav = page.getByRole("navigation", { name: t("设置分组"), exact: true });
    blocked = new Promise(resolve => { release = resolve; });
    const sending = page.waitForRequest(r => r.url().endsWith("/api/client/language") && r.method() === "POST");
    await select(trigger, id);
    await sending;
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await trigger.press("ArrowDown");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false", "a pending choice must not open another list");
    await button(nav, t("外观")).click();
    await trigger.waitFor({ state: "detached" });
    await button(nav, t("通用")).click();
    assert.equal(await trigger.getAttribute("aria-busy"), "true");
    assert.equal(await trigger.getAttribute("aria-disabled"), "true");
    await trigger.focus();
    await page.keyboard.press("Enter");
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    release();
    blocked = null;
  }

  await button(page, "设置").click();
  await button(page.getByRole("navigation", { name: "设置分组" }), "通用").click();
  await saveAndReturn(key => key, "ru");
  await page.locator('html[lang="ru"][dir="ltr"] [role="combobox"][value="ru"][aria-busy="false"]').waitFor();
  assert.equal(refreshes, 1);
  assert.deepEqual(posts, ["ru"]);

  await saveAndReturn(key => ru[key], "system");
  const error = page.getByRole("alert").filter({ hasText: ru["无法保存界面语言，请重试。"] });
  await error.waitFor();
  const trigger = control(ru["界面语言"]);
  assert.equal(await trigger.getAttribute("value"), "ru");
  assert.ok(await trigger.isEnabled());
  assert.equal(await page.locator("html").getAttribute("lang"), saved.active);
  assert.equal(refreshes, 1);

  await select(trigger, "system");
  await page.locator('html[lang="ar"][dir="rtl"] [role="combobox"][value="system"][aria-busy="false"]').waitFor();
  assert.equal(await error.count(), 0);
  assert.equal(refreshes, 2);
  assert.deepEqual(posts, ["ru", "system", "system"]);
  assert.deepEqual(errors, []);
  console.log("PASS: language selection survives navigation, failed saves and a change of system language");
} finally {
  release?.();
  await browser.close();
}
