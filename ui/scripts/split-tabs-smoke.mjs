// Drag terminals beside the editor and into nested splits in an isolated workbench.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const { page, state, browser, errors } = await createWorkbench({
  beforeNavigate: async (_page, state) => {
    state.status.ready = state.status.vm_running = true;
    state.status.environment_workspace = false;
    state.settings.workspace = "/projects/alpha";
    state.status.projects = [state.settings.workspace];
  },
});
try {
  await page.getByRole("button", { name: "alpha 的操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "打开文件", exact: true }).click();
  const workspace = page.locator("main.workspace");
  const editor = workspace.locator(".editor-header:visible");
  await editor.waitFor();
  // A WebKit trackpad tap with an active IME can deliver the release first.
  // There is no second release and the pointer continues moving unpressed.
  async function reversedTap(target, next) {
    return target.evaluate(async (el, next) => {
      const { x, y } = el.getBoundingClientRect();
      const init = { pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 0,
        button: 0, bubbles: true, cancelable: true, clientX: x + 5, clientY: y + 5 };
      let clicks = 0;
      const count = () => clicks++;
      el.addEventListener("click", count);
      el.dispatchEvent(new PointerEvent("pointerup", init));
      el.dispatchEvent(new PointerEvent("pointerdown", init));
      if (next === "click") el.click();
      if (next === "Escape") el.dispatchEvent(new KeyboardEvent("keydown", { key: next, bubbles: true }));
      el.dispatchEvent(new PointerEvent("pointermove", { ...init, button: -1, clientX: x + 90 }));
      // Wait past reorderedTap's 80 ms fallback to catch a duplicate click.
      if (el.matches('[role="tab"]')) await new Promise(resolve => setTimeout(resolve, 120));
      el.removeEventListener("click", count);
      return clicks;
    }, next);
  }
  const sidebarHandle = page.locator(".sidebar-resize-handle");
  const before = await sidebarHandle.getAttribute("aria-valuenow");
  await reversedTap(sidebarHandle);
  assert.equal(await sidebarHandle.getAttribute("aria-valuenow"), before, "a tap must not resize the sidebar");
  async function drag(tab, fraction, cancel = false) {
    await tab.click({ trial: true });
    const from = await tab.boundingBox();
    const to = await workspace.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + fraction * to.width, to.y + to.height / 2, { steps: 6 });
    await workspace.locator(fraction < 0.5 ? ".split-drop.split-left" : ".split-drop.split-right").waitFor();
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    await workspace.locator(".split-drop").waitFor({ state: "hidden" });
  }

  await page.setViewportSize({ width: 820, height: 558 });
  const term = { id: "split-term", title: "分屏终端", generation: 1, kind: "shell", workspace: state.settings.workspace };
  state.terminals.push(term);
  const terminal = page.getByRole("tab", { name: term.title, exact: true });
  await terminal.waitFor();
  assert.equal(state.terminalConnections, 0, "an unopened terminal has no stream");
  await drag(terminal, 0.25, true);
  assert.equal(await workspace.locator("[data-terminal-pane]:visible").count(), 0);
  assert.equal(state.terminalConnections, 0);
  await drag(terminal, 0.75);
  const terminalRight = workspace.locator(".terminal-lane.split-right:visible");
  await terminalRight.getByText(term.title, { exact: true }).waitFor();
  await terminalRight.locator(".xterm-rows").getByText(/Linux terminal/).waitFor();
  assert.equal(state.terminalConnections, 1, "showing the terminal opens its first stream");
  const editorBox = await editor.boundingBox();
  const terminalBox = await terminalRight.locator("header").boundingBox();
  assert.ok(editorBox.x + editorBox.width <= terminalBox.x + 1);
  await workspace.locator(".browser-lane .pane-body").click();
  await page.locator(".browser-header-cell[data-focused=true]").waitFor();
  await terminalRight.locator(".xterm-screen").click();
  assert.equal(await terminalRight.getAttribute("data-focused"), "true");
  assert.equal(await editor.count(), 1);
  assert.equal(state.terminalConnections, 1, "moving focus between visible panes keeps the stream");
  const secondTerm = { ...term, id: "split-term-2", generation: 2, title: "第二个终端" };
  state.terminals.push(secondTerm);
  const secondTerminal = page.getByRole("tab", { name: secondTerm.title, exact: true });
  await secondTerminal.waitFor();
  assert.equal(state.terminalConnections, 1);
  await drag(secondTerminal, 0.25);
  const terminalPane = id => workspace.locator(`[data-terminal-pane="terminal:${id}"]:visible`);
  const primaryPane = terminalPane(term.id);
  const newPane = terminalPane(secondTerm.id);
  await newPane.getByText(secondTerm.title, { exact: true }).waitFor();
  await primaryPane.getByText(term.title, { exact: true }).waitFor();
  await newPane.locator(".xterm-rows").getByText(/Linux terminal/).waitFor();
  assert.equal(state.terminalConnections, 2);
  const firstBox = await newPane.boundingBox();
  const secondBox = await primaryPane.boundingBox();
  assert.ok(firstBox.x + firstBox.width < secondBox.x);
  assert.equal(await editor.count(), 0);
  assert.equal(await workspace.getByRole("tablist", { name: "终端" }).count(), 1);
  assert.equal(await workspace.locator(".terminal-chrome:visible").count(), 2);
  assert.equal(await workspace.locator(".terminal-view:not(.concealed)").count(), 2);
  await page.setViewportSize({ width: 1360, height: 850 });
  // Hold a list fetched before creation until the new pane is visible.
  let listCaptured, releaseList;
  const staleList = new Promise(resolve => { listCaptured = resolve; });
  const listGate = new Promise(resolve => { releaseList = resolve; });
  const terminalRoute = "**/api/terminals";
  let holding = true;
  const holdList = async route => {
    if (!holding || route.request().method() !== "GET") return route.fallback();
    const snapshot = structuredClone(state.terminals);
    listCaptured();
    await listGate;
    await route.fulfill({ json: snapshot });
  };
  await page.route(terminalRoute, holdList);
  await staleList;
  await primaryPane.getByRole("button", { name: "向下拆分" }).click();
  const created = page.waitForResponse(response => new URL(response.url()).pathname === "/api/terminals"
    && response.request().method() === "POST");
  await page.getByRole("menuitem", { name: "普通终端", exact: true }).click();
  const response = await created;
  assert.ok(response.ok(), "splitting creates a terminal in the project");
  const { id: thirdID } = await response.json();
  const third = terminalPane(thirdID);
  await third.waitFor();
  // Removing the handler here also releases outstanding intercepted requests.
  // Let the stale response reach the workbench before removing the handler.
  holding = false;
  const freshList = page.waitForResponse(async response => {
    if (new URL(response.url()).pathname !== "/api/terminals" || response.request().method() !== "GET") return false;
    return (await response.json()).some(row => row.id === thirdID);
  });
  releaseList();
  await freshList;
  await page.unroute(terminalRoute, holdList);
  await third.waitFor();
  const below = await third.boundingBox();
  const above = await primaryPane.boundingBox();
  assert.equal(above.x, below.x);
  assert.ok(above.y + above.height < below.y);

  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  const expandSidebar = workspace.getByRole("button", { name: "展开侧栏", exact: true });
  const leftExpandSidebar = newPane.getByRole("button", { name: "展开侧栏", exact: true });
  await leftExpandSidebar.waitFor();
  await primaryPane.locator(".xterm-screen").click();
  assert.equal(await primaryPane.getAttribute("data-focused"), "true");
  assert.equal(await expandSidebar.count(), 1);
  await leftExpandSidebar.click();

  const vertical = workspace.getByRole("separator", { name: "调整终端窗格宽度" });
  const horizontal = workspace.getByRole("separator", { name: "调整终端窗格高度" });
  const value = separator => separator.getAttribute("aria-valuenow");
  const initialWidth = await value(vertical);
  await reversedTap(vertical);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await value(vertical), initialWidth, "a tap must not move the terminal divider");
  await vertical.press("ArrowLeft");
  assert.ok(Number(await value(vertical)) < Number(initialWidth));
  const resizedWidth = await value(vertical);
  const grip = await horizontal.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 45, { steps: 5 });
  await page.mouse.up();
  const resizedHeight = await value(horizontal);
  assert.ok(Number(resizedHeight) > 50);
  assert.equal(await value(vertical), resizedWidth);
  if (process.env.CAGE_SPLIT_SCREENSHOT) await workspace.screenshot({ path: process.env.CAGE_SPLIT_SCREENSHOT });

  // Reload opens Home. The remembered pane and both dividers must survive.
  await page.reload();
  await page.waitForFunction(title => document.title === title + " · Cage", term.title);
  await page.locator(".welcome:visible").waitFor();
  assert.equal(await workspace.locator("[data-terminal-pane]:visible").count(), 0);
  assert.equal(await reversedTap(terminal), 1, "a reordered tap opens the tab once");
  for (const pane of [newPane, primaryPane, third]) {
    await pane.locator(".xterm-rows").getByText(/Linux terminal/).waitFor();
  }
  assert.equal(await value(vertical), resizedWidth);
  assert.equal(await value(horizontal), resizedHeight);
  assert.equal(await primaryPane.getAttribute("data-focused"), "true");
  assert.equal(state.requests.filter(r => r.method === "POST" && r.path === "/terminals").length, 1);
  assert.equal(await reversedTap(secondTerminal, "Escape"), 0, "new input cancels a pending tab selection");
  assert.equal(await primaryPane.getAttribute("data-focused"), "true");
  assert.equal(await reversedTap(secondTerminal, "click"), 1, "a native click must not be repeated");
  assert.equal(await newPane.getAttribute("data-focused"), "true");
  assert.equal(await page.locator(".sidebar-tab.dragging").count(), 0);

  // Move the running left terminal above the bottom pane without reconnecting it.
  const beforeMove = state.terminalConnections;
  const handle = await secondTerminal.boundingBox();
  const dest = await third.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(dest.x + dest.width / 2, dest.y + 52, { steps: 10 });
  await workspace.locator(".split-drop.split-top").waitFor();
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll('.terminal-divider-y').length === 2);
  assert.equal(state.terminalConnections, beforeMove);
  const target = { id: secondTerm.id, generation: secondTerm.generation };
  const requests = [];
  await page.route("**/api/terminals/stop-running", route => {
    requests.push(["stop", route.request().postDataJSON()]);
    secondTerm.closed = true;
    return route.fulfill({ json: { stopped: [secondTerm.id] } });
  });
  await page.route("**/api/terminals/dismiss-ended", route => {
    requests.push(["dismiss", route.request().postDataJSON()]);
    state.terminals = state.terminals.filter(tab => tab.id !== secondTerm.id);
    return route.fulfill({ json: { dismissed: [secondTerm.id] } });
  });
  await newPane.getByRole("button", { name: "关闭当前标签", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端", exact: true }).click();
  await newPane.waitFor({ state: "hidden" });
  assert.deepEqual(requests, [["stop", { terminals: [target] }], ["dismiss", { terminals: [target] }]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-terminal-pane]:not([hidden])').length === 2);
  assert.equal(await third.getAttribute("data-focused"), "true");
  // Visit another environment before returning to this focused pane.
  const originalDirectory = state.status.environment_directory;
  const originalTerminals = state.terminals;
  state.status.environment_directory = "/another-environment";
  state.terminals = [{ ...term, id: "other-terminal", title: "另一环境终端" }];
  await page.getByRole("tab", { name: "另一环境终端", exact: true }).click();
  await terminalPane("other-terminal").waitFor();
  state.status.environment_directory = originalDirectory;
  state.terminals = originalTerminals;
  await third.waitFor();
  await page.waitForFunction(id => document.querySelector(`[data-terminal-pane="terminal:${id}"]`)?.dataset.focused === "true",
    thirdID);
  await third.getByRole("button", { name: "退出分屏" }).click();
  await horizontal.waitFor({ state: "hidden" });
  assert.equal(await workspace.locator("[data-terminal-pane]:visible").count(), 1);
  assert.equal(state.terminals.length, 2);

  // Both tabs still exist. A global preference from a different environment
  // must not replace this environment's last focused pane on reload.
  const thirdTitle = state.terminals.find(tab => tab.id === thirdID).title;
  await page.evaluate(id => localStorage.setItem("cage-active", "terminal:" + id), term.id);
  await page.reload();
  await page.waitForFunction(title => document.title === title + " · Cage", thirdTitle);

  // A first visit after an upgrade can still use the old client preference.
  state.status.environment_directory = "/never-visited";
  await page.evaluate(id => localStorage.setItem("cage-active", "terminal:" + id), term.id);
  await page.reload();
  await page.waitForFunction(title => document.title === title + " · Cage", term.title);
  assert.deepEqual(errors, []);
  console.log("Passed: cancel, reordered taps, editor and terminal focus, nested terminal splits, pointer/keyboard resize, reload, move, close, exit, stale-list rejection and per-environment pane focus");
} finally {
  await browser.close();
}
