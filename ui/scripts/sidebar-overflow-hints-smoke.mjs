import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const workspace = "/projects/demo";
const project = "АрхивПроектовБезПробелов_ДокументыЛокализацияВыпуск";
const folder = workspace + "/long-component-library-folder";
const session = "Review the new settings and navigation";
const username = "ExampleWithALongLocalAccountName";
const alias = "Desktop account for integration tests";
const account = { id: "a".repeat(24), number: 1, label: alias };
const { page, browser, errors } = await createWorkbench({
  viewport: { width: 1280, height: 980 },
  async beforeNavigate(page, state) {
    state.account.username = username;
    state.settings.workspace = workspace;
    Object.assign(state.status, {
      ready: true, vm_running: true, account_desktops_supported: true,
      projects: [workspace], project_groups: [{ workspace, name: project, folders: [workspace, folder] }],
    });
    await page.route("**/api/cli/sessions", route => route.fulfill({ json: {
      sessions: [{ id: "history", title: session, workspace, updated_at: "2026-11-07T08:00:00Z" }],
    } }));
    await page.route("**/api/desktop-instances**", route => route.fulfill({ json: {
      supported: true, accounts: [account], instances: [
        { id: "default", number: 0, label: "默认 Desktop", running: true },
        { ...account, id: "b".repeat(24), account_id: account.id, running: true },
      ],
    } }));
  },
});

try {
  const panel = page.locator(".workspace-sidebar");
  const separator = page.locator(".sidebar-resize-handle");
  const disclosure = panel.locator(".project-disclosure");
  const history = panel.locator(".sidebar-session");
  const folders = panel.locator(".sidebar-project-folders button");
  const hint = page.locator(".icon-hint");
  await history.waitFor();
  await separator.press("Home");
  await page.evaluate(() => document.fonts.ready);
  const title = await disclosure.getAttribute("title");
  const away = () => page.mouse.move(1100, 20);
  for (const [button, text] of [[disclosure, project], [folders.last(), folder], [history, session], [panel.locator(".account-trigger"), username]]) {
    await button.hover();
    assert.ok((await hint.innerText()).includes(text), "missing full label: " + text);
    await away();
    assert.ok(await hint.isHidden());
  }
  assert.equal(await disclosure.getAttribute("title"), title);
  await folders.first().hover();
  assert.ok(await hint.isHidden(), "a short folder name needs no hint");
  await away();
  await page.keyboard.press("Escape");
  await disclosure.focus();
  assert.ok((await hint.innerText()).includes(project));
  assert.equal(await disclosure.getAttribute("aria-label"), null, "path replaced accessible name");
  await page.keyboard.press("Escape");
  assert.ok(await hint.isHidden());
  assert.equal(await disclosure.getAttribute("title"), title);
  await separator.press("End");
  await disclosure.hover();
  assert.ok(await hint.isHidden(), "the wider panel fits both lines");
  await separator.press("Home");

  const group = panel.locator(".account-desktop-nav:not(.browser-nav)");
  const toggle = group.locator(".instance-group-header > button").first();
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const desktop = group.locator(".desktop-drag-source").filter({ hasText: alias });
  await desktop.hover({ position: { x: 16, y: 15 } });
  assert.ok((await hint.innerText()).includes(alias));
  const actions = desktop.locator("..").locator(".terminal-row-actions");
  const box = await desktop.boundingBox();
  assert.ok(box.x + box.width <= (await actions.boundingBox()).x + 1, "row actions cover the label");
  // A second window can mask names while the pointer is stationary.
  await page.evaluate(() => {
    localStorage.setItem("cage-hide-claude-account-names", "1");
    window.dispatchEvent(new StorageEvent("storage", { key: "cage-hide-claude-account-names" }));
  });
  await desktop.waitFor({ state: "detached" });
  assert.ok(!(await hint.textContent()).includes(alias));
  await away();
  assert.ok(!(await group.innerHTML()).includes(alias));
  assert.deepEqual(errors, []);
  console.log("PASS: clipped names, keyboard, title restoration, width changes, action space and masking");
} finally { await browser.close(); }
