import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chooseInline, createWorkbench } from "./workbench-fixture.mjs";

const ru = JSON.parse(await readFile(new URL("../src/locales/ru.json", import.meta.url), "utf8"));
let finishSave;
const saved = new Promise(resolve => { finishSave = resolve; });
const { page, browser, errors } = await createWorkbench({
  async beforeNavigate(page) {
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget {
        constructor(url) {
          super();
          if (url === "/api/client/approvals/events") window.approvalEvents = this;
        }
        close() {}
      };
    });
  },
});
try {
  await page.locator(".workspace-sidebar").getByRole("button", { name: "设置", exact: true }).click();
  // A request arrives while General is still waiting for the language preference to be saved.
  await page.route("**/api/client/language", async route => {
    await saved;
    await route.fulfill({ json: { language: "ru", active: "ru" } });
  });
  const changing = page.waitForRequest("**/api/client/language");
  await chooseInline(page.getByRole("combobox", { name: "界面语言", exact: true }), "ru");
  assert.deepEqual((await changing).postDataJSON(), { language: "ru" });
  await page.evaluate(() => {
    const data = JSON.stringify({ id: "fixture", kind: "tool", target: "remote_to_local",
      host_name: "test-host", plugin: "example", tool: "status", arguments: "{}", timeout_sec: 60 });
    window.approvalEvents.dispatchEvent(new MessageEvent("request", { data }));
  });
  const dialog = page.locator(".host-approval-modal");
  const title = "远程主机调用本机插件";
  await dialog.getByRole("heading", { name: title }).waitFor();
  finishSave();
  await dialog.locator("footer").getByRole("button", { name: ru["拒绝"], exact: true }).waitFor();
  assert.equal(await dialog.getAttribute("aria-label"), ru[title]);
  assert.equal(await dialog.getByRole("heading").textContent(), ru[title]);
  assert.equal(await dialog.locator(".host-approval-sub span").first().textContent(), "test-host → " + ru["本机"]);
  assert.deepEqual(errors, []);
  console.log("PASS: pending approval title, accessible name and host follow the saved language");
} finally {
  finishSave();
  await browser.close();
}
