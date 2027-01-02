import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const app = { id: "editor", title: "Visual Studio Code Insiders" };
const plugin = { name: "qa", supported: true, enabled: true, contributes: { desktop_apps: [app] } };
const { page, browser, state, errors } = await createWorkbench({
  viewport: { width: 820, height: 760 },
  async beforeNavigate(page, state) {
    state.appearance.uiFontSize = 20;
    state.status.ready = state.status.vm_running = state.status.local_vm_storage = true;
    state.status.account_desktops_supported = true;
    await page.route("**/api/host-tools**", route => route.fulfill({ json: { enabled: true, available: true, plugins: [plugin] } }));
    await page.route("**/api/desktop-apps/qa/editor/status", route => route.fulfill({ json: { installed: true, running: true } }));
  },
});
try {
  const nav = page.getByRole("navigation", { name: "主导航" });
  const open = nav.getByRole("button", { name: "打开 " + app.title, exact: true });
  const stop = nav.getByRole("group", { name: app.title + " 的操作" }).getByRole("button", { name: "关闭应用" });
  const separator = page.getByRole("separator", { name: "调整侧栏宽度" });
  await separator.press("Home");
  await open.focus();
  await stop.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const fits = async button => {
    assert.ok(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "desktop app title fits its button");
    assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "the navigation needs no horizontal scroll");
    assert.equal(await button.locator("svg").evaluate(icon => icon.getBoundingClientRect().width), 17);
  };
  await fits(open);
  // macOS WebKit includes buttons in keyboard navigation with Option+Tab.
  const nextControl = process.platform === "darwin" && browser.browserType().name() === "webkit" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(nextControl);
  assert.ok(await stop.evaluate(button => button.matches(":focus-visible")));
  await page.keyboard.press(`Shift+${nextControl}`);
  assert.ok(await open.evaluate(button => button.matches(":focus-visible")));
  // Remote plugins can be listed even when the host cannot run desktop apps.
  state.status.local_vm_storage = state.status.plugin_desktops_supported = false;
  await page.route("**/api/client/context", route => route.fulfill({ json: {
    mode: "remote", connection_id: "fixture", client_platform: "darwin", server_platform: "linux",
    connection: { state: "connected", manifest: { capabilities: { remote_plugins: true } } },
  } }));
  await page.reload();
  await separator.press("Home");
  await fits(nav.getByRole("button", { name: app.title + " 此环境不支持", disabled: true }));
  assert.deepEqual(errors, []);
  console.log("PASS: desktop app labels and keyboard controls fit the narrow sidebar");
} finally {
  await browser.close();
}
