// The same archive can be restored and archived again without changing its title.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const session = {
  id: "sample", workspace: "/project", title: "Review", archived: true,
  generation: "one", revision: 3, updated_at: "2026-12-01T10:00:00Z",
};
const conflict = "会话已变化，请重新核对后再决定是否删除。";
const submitted = [];
const { browser, page, errors } = await createWorkbench({
  beforeNavigate: async (page, state) => {
    state.status.ready = state.status.vm_running = true;
    await page.clock.install();
  },
  cliRequest: async (route, path, body) => {
    const req = route.request();
    if (req.method() !== "GET") {
      submitted.push({ path, body });
      return route.fulfill({ status: 409, contentType: "text/plain", body: conflict });
    }
    const archived = path === "/cli/sessions" && new URL(req.url()).searchParams.get("archived") === "true";
    return route.fulfill({ json: { sessions: archived ? [session] : [] } });
  },
});
const poll = async () => {
  await Promise.all([page.waitForResponse("**/api/cli/sessions?archived=true"), page.clock.fastForward(5500)]);
};
const button = (parent, name) => parent.getByRole("button", { name, exact: true });
page.setDefaultTimeout(6000);
try {
  await button(page, "设置").click();
  await button(page.getByRole("navigation", { name: "设置分组" }), "已归档会话").click();
  const panel = page.getByRole("region", { name: "已归档会话", exact: true });
  const selected = panel.getByRole("article").getByRole("checkbox");
  const single = panel.getByRole("group", { name: "确认永久删除会话", exact: true });
  const bulk = panel.getByRole("group", { name: "确认批量永久删除会话", exact: true });
  await selected.check();
  await button(panel, "批量删除").click();
  await poll();
  assert.ok(await bulk.isVisible(), "unchanged read should keep the confirmation");
  session.revision += 2;
  await poll();
  await bulk.waitFor({ state: "hidden" });
  assert.ok(await selected.isChecked());
  await button(panel, "删除会话").click();
  await single.waitFor();
  session.generation = "two";
  await poll();
  await single.waitFor({ state: "hidden" });
  await panel.getByRole("status").filter({ hasText: conflict }).waitFor();
  assert.ok(await selected.isChecked());
  assert.deepEqual(submitted, []);

  // A conflict between polling and submission must not cause an unversioned retry.
  session.archive_version = "opaque-snapshot";
  await poll();
  await button(panel, "删除会话").click();
  await button(single, "永久删除").click();
  await panel.getByRole("alert").filter({ hasText: conflict }).waitFor();
  await single.waitFor({ state: "hidden" });
  await poll();
  const path = "/cli/sessions/sample/purge";
  assert.deepEqual(submitted, [{ path, body: { confirm: true, archive_version: session.archive_version } }]);

  // A list from an older host must not generate an unknown request field.
  delete session.archive_version;
  await poll();
  await button(panel, "批量删除").click();
  await button(bulk, "永久删除所选会话").click();
  await bulk.waitFor({ state: "hidden" });
  await poll();
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[1], { path, body: { confirm: true } });
  assert.ok(await selected.isChecked());
  assert.deepEqual(errors, []);
  console.log("Archive polling, stale confirmation and versioned/legacy requests passed");
} finally {
  await browser.close();
}
