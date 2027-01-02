import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const connection = "test-remote-project";
const instance = "a".repeat(64);
const old = Promise.withResolvers();
const started = Promise.withResolvers();
const released = Promise.withResolvers();
const root = "/srv/projects";
const child = root + "/old";
let rootReads = 0;
const { page, browser, errors } = await createWorkbench({
  clientContext: { mode: "remote", client_only: true, connection_id: connection, instance_id: instance, host_id: "test-host", name: "Project fixture", client_platform: "linux", server_platform: "linux", connection: { state: "connected", connection_id: connection, instance_id: instance } },
  beforeNavigate: async (page, state) => {
    state.settings.workspace = "/srv/cage/workspace";
    Object.assign(state.status, { ready: true, vm_running: true, projects: [state.settings.workspace] });
    await page.route("**/api/projects/directories?*", async route => {
      const path = new URL(route.request().url()).searchParams.get("path");
      if (path === child) {
        started.resolve();
        await old.promise;
        try { await route.fulfill({ json: { path: child, parent: root, directories: [], selectable: true } }); }
        catch { /* A retired request can be aborted. */ }
        finally { released.resolve(); }
      } else {
        rootReads++;
        await route.fulfill({json: {path: root, parent: "/srv", directories:[{name:"old",path:child}], selectable:false}});
      }
    });
  },
});
try {
  page.setDefaultTimeout(7000);
  await page.getByRole("button", { name: "添加项目", exact: true }).click();
  const add = page.getByRole("button", { name: "添加云端项目…", exact: true });
  await add.click();
  const chooser = page.getByRole("region", { name:"云端文件夹" });
  const heading = chooser.locator(".remote-directory-heading strong");
  await chooser.getByRole("button",{name:"old",exact:true}).click();
  await started.promise;
  // Abandon the draft while its directory listing is in flight.
  await page.getByRole("button",{name:"返回已有项目",exact:true}).click();
  await add.click();
  await chooser.getByRole("button",{name:"old",exact:true}).waitFor();
  await page.waitForFunction(() => document.querySelector(".remote-directory-heading strong")?.textContent === "/srv/projects");
  assert.equal(rootReads, 2);
  old.resolve();
  await released.promise;
  await page.waitForTimeout(350);
  assert.equal(await heading.textContent(), root,
    "The abandoned directory request replaced the newly opened picker");
  assert.equal(await chooser.getByRole("button",{name:"选择此云端文件夹",exact:true}).isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log("PASS: reopening the project picker retains its own directory listing");
} finally { old.resolve(); await browser.close(); }
