import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const stored = { path: "/Applications/Cage.app/Contents/Resources/cage-claude", enabled: false, account: "" };
const account = { id: "1".repeat(24), number: 1, label: "工作账号", email: "demo@example.test", status: "ready" };
let clipboard = "";
let rejectNext = false;
const { page, browser, errors } = await createWorkbench({
  viewport: { width: 1080, height: 718 },
  nativeRequest(request) {
    if (request.action === "clipboardWrite") clipboard = request.text;
  },
  async beforeNavigate(page, fixture) {
    fixture.status.ready = fixture.status.vm_running = fixture.status.local_vm_storage = true;
    await page.route("**/api/third-party", route => {
      if (route.request().method() === "POST") {
        if (rejectNext) {
          rejectNext = false;
          return route.fulfill({ status: 409, body: "保存失败，请重试" });
        }
        Object.assign(stored, route.request().postDataJSON());
      }
      return route.fulfill({ json: stored });
    });
    await page.route("**/api/claude-accounts*", route => route.fulfill({ json: { accounts: [account] } }));
  },
});

try {
  const role = (kind, name) => page.getByRole(kind, { name, exact: true });
  const open = async () => {
    await role("button", "设置").click();
    await role("button", "第三方接入").click();
  };
  await open();
  const toggle = role("switch", "允许第三方应用调用 Claude Code");
  const mcp = role("switch", "允许使用本机 MCP 工具");
  const select = role("combobox", "新会话账号");
  const copy = role("button", "复制接入路径");
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await mcp.count(), 0);
  await toggle.click();
  await copy.waitFor();
  await toggle.press("Tab");
  await role("tooltip", "复制接入路径").waitFor();
  await copy.press("Shift+Tab");
  await copy.dispatchEvent("pointerdown", { pointerType: "touch" });
  await role("tooltip", "复制接入路径").waitFor();
  await copy.dispatchEvent("pointerup", { pointerType: "touch" });
  await copy.dispatchEvent("click");
  assert.equal(clipboard, "");
  await copy.click();
  await role("button", "已复制").waitFor();
  assert.equal(clipboard, stored.path);
  assert.equal(await mcp.isChecked(), false);
  await mcp.press("Space");
  await page.locator(".third-party-settings[aria-busy=false]").waitFor();
  assert.equal(stored.local_mcp, true);

  const guide = role("heading", "将接入路径粘贴到以下位置");
  const rect = await guide.boundingBox();
  await select.press("Enter");
  assert.equal(await role("option", "跟随 Cage 默认设置").getAttribute("aria-selected"), "true");
  assert.deepEqual(await guide.boundingBox(), rect);
  await select.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.ok(await select.evaluate(el => document.activeElement === el));
  await select.press("Enter");
  await select.press("ArrowDown");
  await select.press("Enter");
  await select.filter({ hasText: "工作账号" }).waitFor();
  assert.equal(stored.account, account.id);
  assert.equal(stored.local_mcp, true);

  await page.reload();
  await open();
  await select.filter({ hasText: "工作账号" }).waitFor();
  assert.equal(await mcp.isChecked(), true);
  rejectNext = true;
  await mcp.click();
  await page.getByRole("alert").waitFor();
  assert.equal(await mcp.isChecked(), true);
  await mcp.click();
  await page.getByRole("alert").waitFor({ state: "hidden" });
  assert.equal(stored.local_mcp, false);
  assert.equal(stored.account, account.id);
  assert.equal(await toggle.isChecked(), true);
  await toggle.click();
  await select.waitFor({ state: "hidden" });
  assert.equal(stored.enabled, false);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
