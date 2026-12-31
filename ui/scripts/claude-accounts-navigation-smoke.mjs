import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createWorkbench } from "./workbench-fixture.mjs";

const browserID = "b".repeat(24);
const capture = process.env.CAGE_TEST_CAPTURE;
if (capture) await mkdir(capture, { recursive: true });
for (const [platform, system] of [["darwin", "macos"], ["win32", "windows-11"], ["linux", "debian-13"]]) {
  const panelRequests = [];
  const { page, state, browser, errors } = await createWorkbench({
    clientContext: { mode: "local", connection_id: "local", client_platform: platform,
      server_platform: platform, connection: { state: "disconnected" } },
    beforeNavigate: async (page, state) => {
      await page.addInitScript(value => Object.defineProperty(navigator, "platform", { get: () => value }),
        platform === "darwin" ? "MacIntel" : platform === "win32" ? "Win32" : "Linux x86_64");
      state.account.guest_system = state.status.guest_system = system;
      state.status.ready = state.status.vm_running = true;
      state.status.account_desktops_supported = true;
      await page.route("**/api/desktop-instances", route => {
        if (route.request().method() !== "GET") return route.fallback();
        return route.fulfill({ json: {
          supported: true, accounts: [], redirects: {},
          instances: [
            { id: "default", label: "默认 Desktop", running: true },
            { id: browserID, label: "浏览器", number: 0, browser_profile: true,
              browser_standalone: true, browser_only: true, running: true, generation: 1 },
          ],
        } });
      });
      await page.route("**/api/desktop-instances/" + browserID + "/vnc-credentials",
        route => route.fulfill({ json: { native_input: false, display_scale: 1 } }));
      state.terminals = [{ id: "existing-terminal", kind: "shell", title: "原有终端", workspace: state.settings.workspace }];
      const desktop = { installed: true, running: true, native_user_session: true, version: "4.0", screen: false, input: false };
      await page.route("**/api/claude-desktop", route => route.fulfill({ json: desktop }));
      await page.route("**/api/macos/claude/window", route => route.fulfill({ json: desktop }));
      await page.route("**/api/claude-accounts*", route => {
        if (route.request().method() === "POST") panelRequests.push(route.request().postDataJSON());
        return route.fulfill({ json: {
          accounts: [{ id: "navigation-account", email: "test@example.invalid", label: "测试账号", enabled: true, status: "ready" }],
          detection_status: "ready", scheduling: { mode: "balanced", switch_policy: "ask" },
        } });
      });
    },
  });
  try {
    const nav = page.getByRole("navigation", { name: "主导航" });
    const browserEntry = nav.getByRole("button", { name: "打开浏览器", exact: true });
    const pane = page.locator(`#desktop-pane-${browserID}[data-focused="true"]`);
    const screen = pane.locator(".account-desktop-screen");
    const showBrowser = async () => {
      await browserEntry.click();
      await screen.waitFor();
      assert.deepEqual(await screen.boundingBox(), await pane.boundingBox());
      assert.equal(await browserEntry.getAttribute("aria-current"), "page");
    };
    const entry = nav.getByRole("button", { name: "Claude 账号管理", exact: true });
    const accountPage = page.getByRole("main", { name: "Claude 账号管理", exact: true });
    const sidebar = page.getByRole("complementary", { name: "项目与终端" });
    let opens = 0;
    const openAccounts = async () => {
      const loaded = page.waitForResponse(r => r.url().endsWith("/api/claude-accounts") && r.request().method() === "POST");
      await entry.click();
      await loaded;
      await accountPage.waitFor();
      await accountPage.getByRole("article", { name: "测试账号", exact: true }).waitFor();
      assert.deepEqual(panelRequests, Array(++opens).fill({ action: "usage_panel" }), "each opening requests one batch in automatic mode");
      assert.equal(await entry.getAttribute("aria-current"), "page");
      assert.ok(await sidebar.isVisible());
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.equal(await page.locator(".workbench-shell").getAttribute("inert"), null);
      const bounds = await accountPage.boundingBox(), side = await sidebar.boundingBox();
      assert.ok(bounds.x >= side.x + side.width - 1, "account page must stay beside the sidebar");
      assert.ok(await page.locator(".workspace").isHidden());
    };
    await showBrowser();
    await openAccounts();
    await sidebar.getByRole("button", { name: "工作台", exact: true }).click();
    await accountPage.waitFor({ state: "hidden" });
    assert.equal(await entry.getAttribute("aria-current"), null);
    const terminal = page.getByRole("tab", { name: "原有终端", exact: true });
    await terminal.click();
    const view = page.locator(".terminal-lane:not([hidden]) .terminal-view");
    await view.waitFor();
    const original = await view.elementHandle();
    await openAccounts();
    await terminal.click();
    await accountPage.waitFor({ state: "hidden" });
    // A hidden stream pauses and reconnects. Its terminal and scrollback stay mounted.
    assert.ok(await view.evaluate((node, previous) => node === previous, original), "page switching replaced the terminal");
    await openAccounts();
    await showBrowser();
    await openAccounts();
    await nav.getByRole("button", { name: "Claude Desktop", exact: true }).click();
    await page.locator(".claude-desktop-view").waitFor();
    await openAccounts();
    await page.getByRole("button", { name: "设置", exact: true }).and(page.locator("button[title]")).click();
    await page.getByRole("navigation", { name: "设置分组" }).waitFor();
    await page.locator("#settings-back").click();
    await accountPage.waitFor();
    await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
    await accountPage.getByRole("button", { name: "展开侧栏", exact: true }).click();
    await sidebar.waitFor();
    if (capture) await page.screenshot({ path: `${capture}/${platform}.png` });
    await page.keyboard.press(platform === "darwin" ? "Meta+w" : "Control+w");
    await accountPage.waitFor({ state: "hidden" });
    // At 520px the sidebar becomes an overlay. Dismissing it on navigation
    // must not change the stored preference or the wider layout.
    await page.setViewportSize({ width: 521, height: 760 });
    await openAccounts();
    const preference = () => page.evaluate(() => localStorage.getItem("cage-sidebar-collapsed"));
    const saved = await preference();
    await page.setViewportSize({ width: 520, height: 760 });
    const home = sidebar.getByRole("button", { name: "工作台", exact: true });
    const reopen = page.getByRole("button", { name: "展开侧栏", exact: true });
    const focused = button => button.evaluate(element => element === document.activeElement);
    const visit = async (target, content) => {
      await target.click();
      await content.waitFor();
      await sidebar.waitFor({ state: "hidden" });
      assert.equal(await preference(), saved);
      await reopen.click();
      await sidebar.waitFor();
      assert.ok(await focused(home), "focus should return to the first sidebar action");
    };
    await visit(browserEntry, screen);
    await page.setViewportSize({ width: 375, height: 760 });
    await visit(entry, accountPage);
    await page.keyboard.press("Enter");
    await page.locator(".welcome").waitFor();
    await sidebar.waitFor({ state: "hidden" });
    assert.ok(await focused(reopen), "selecting Home must leave a reachable keyboard target");
    assert.equal(await preference(), saved);
    await page.keyboard.press("Enter");
    await sidebar.waitFor();
    assert.ok(await focused(home));
    await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).press("Enter");
    await sidebar.waitFor({ state: "hidden" });
    assert.ok(await focused(reopen));
    await page.keyboard.press("Enter");
    await sidebar.waitFor();
    assert.ok(await focused(home));
    await visit(nav.getByRole("button", { name: "Claude Desktop", exact: true }), page.locator(".claude-desktop-view"));
    await visit(terminal, view);
    assert.ok(await view.evaluate((node, previous) => node === previous, original));
    assert.equal(state.requests.filter(request => request.path === "/browser/new").length, 0);
    const starts = state.requests.filter(request =>
      request.method === "POST" && request.path.startsWith("/desktop-instances"));
    assert.deepEqual(starts, [], "selecting the running browser must not create or start an instance");
    assert.equal(state.requests.filter(request => /\/close$/.test(request.path)).length, 0,
      "closing the account page must preserve the previous terminal and browser");
    assert.deepEqual(errors, []);
    console.log(`${platform}: main-area account page, visible sidebar, active navigation, retained browser/terminal/Desktop, settings return, overlay dismissal and collapse/expand passed`);
  } finally { await browser.close(); }
}
