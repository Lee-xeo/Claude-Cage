// Open a list with the keyboard, then change the size of the still-open popup.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

async function checkCursor(page, trigger) {
  const box = page.getByRole("listbox");
  const options = box.getByRole("option");
  const settle = () => box.evaluate(async el => {
    await document.fonts.ready;
    await Promise.all(el.getAnimations().map(anim => anim.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const check = async target => {
    await settle();
    assert.equal(await trigger.getAttribute("aria-activedescendant"), await target.getAttribute("id"));
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
    const visible = await target.evaluate(el => {
      const row = el.getBoundingClientRect();
      const bounds = el.closest('[role="listbox"]').getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1 &&
        el.contains(document.elementFromPoint(row.x + row.width / 2, row.y + row.height / 2));
    });
    assert.ok(visible, "the active option must stay visible and reachable");
  };

  await trigger.press("End");
  await check(options.last());
  await page.setViewportSize({ width: 780, height: 340 });
  await check(options.last());
  await trigger.press("Home");
  await check(options.first());
  await trigger.press("End");
  await check(options.last());
  await box.evaluate(el => { el.scrollTop = 0; });
  await settle();
  assert.equal(await box.evaluate(el => el.scrollTop), 0, "manual scrolling must not follow the cursor");
  await trigger.press("End");
  await check(options.last());
  await trigger.press("ArrowUp");
  await check(options.nth(-2));
  await trigger.press("Escape");
  await box.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate(el => document.activeElement === el));
}

const { page, browser, state, errors } = await createWorkbench({
  beforeNavigate: page => page.emulateMedia({ reducedMotion: "reduce" }),
});
try {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "设置分组" });
  await nav.getByRole("button", { name: "通用", exact: true }).click();
  await checkCursor(page, page.getByRole("combobox", { name: "界面语言", exact: true }));
  assert.ok(!state.requests.some(req => req.method === "POST" && req.path === "/client/language"));

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  phone.on("pageerror", error => errors.push(error.message));
  const projects = Array.from({ length: 35 }, (_, i) => ({ name: `Project ${i}`, path: `/sample/${i}` }));
  const writes = [];
  await phone.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== "GET") writes.push(path);
    if (path.endsWith("/projects"))
      return route.fulfill({ json: { host: "Test", ready: true, shared_sessions: true, projects } });
    return route.fulfill({ json: { sessions: [] } });
  });
  await phone.goto(new URL("/mobile.html", page.url()).href);
  await checkCursor(phone, phone.getByRole("combobox", { name: "选择项目", exact: true }));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log("Active option visible after desktop and mobile list resizing, manual scroll and keyboard navigation");
} finally {
  await browser.close();
}
