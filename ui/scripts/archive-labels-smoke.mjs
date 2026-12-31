import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const east = "/sample/east/apps/demo";
const west = "/sample/west/apps/demo";
const mount = "/run/cage-client-projects/" + "a".repeat(32);
const rows = [
  { id: "a", workspace: east }, { id: "b", workspace: west },
  { id: "c", workspace: mount, title: "Shared" },
].map(row => ({ title: "Review {1} $&", archived: true, updated_at: "2026-03-16T13:40:00Z", ...row }));
const writes = [];
const { browser, page, errors } = await createWorkbench({
  beforeNavigate: async (page, state) => {
    state.status.ready = state.status.vm_running = true;
    await page.clock.install();
  },
  cliRequest: async (route, path) => {
    const req = route.request();
    if (req.method() !== "GET") writes.push(path);
    const archived = path === "/cli/sessions" && new URL(req.url()).searchParams.get("archived") === "true";
    return route.fulfill({ json: { sessions: archived ? rows : [] } });
  },
});
const button = (parent, name) => parent.getByRole("button", { name, exact: true });
page.setDefaultTimeout(6000);
try {
  await button(page, "设置").click();
  await button(page.getByRole("navigation", { name: "设置分组" }), "已归档会话").click();
  const panel = page.getByRole("region", { name: "已归档会话", exact: true });
  const headings = panel.getByRole("heading", { level: 3 });
  await headings.nth(2).waitFor();
  assert.deepEqual(await headings.allTextContents(), ["east/apps/demo", "west/apps/demo", "本机共享项目"]);
  assert.ok(!(await panel.ariaSnapshot()).includes(mount));
  const project = panel.getByRole("combobox", { name: "项目筛选" });
  await project.click();
  await page.getByRole("option", { name: "east/apps/demo", exact: true }).click();
  assert.match(await project.innerText(), /east\/apps\/demo/);
  assert.equal(await headings.count(), 1);
  await project.click();
  await page.getByRole("option", { name: "所有项目", exact: true }).click();
  const articles = panel.getByRole("article");
  for (const [index, path] of ["east/apps/demo", "west/apps/demo"].entries()) {
    const item = articles.nth(index);
    await button(item, "删除会话").click();
    const dialog = item.getByRole("group", { name: "确认永久删除会话" });
    assert.ok((await dialog.innerText()).includes(path));
    await button(dialog, "取消").click();
    await item.getByRole("checkbox").check();
  }
  await button(panel, "批量删除").click();
  const bulk = panel.getByRole("group", { name: "确认批量永久删除会话" });
  const labels = await bulk.getByRole("listitem").allTextContents();
  assert.deepEqual(labels, ["Review {1} $& · east/apps/demo", "Review {1} $& · west/apps/demo"]);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 760 });
  for (const heading of await headings.all()) {
    const readable = await heading.evaluate(node => {
      const room = node.parentElement.clientWidth;
      return node.clientWidth >= room / 2 && node.scrollWidth <= node.clientWidth + 1;
    });
    assert.ok(readable, "a long folder label must not collapse beside the session count");
  }
  await page.setViewportSize(viewport);
  rows.reverse();
  await Promise.all([page.waitForResponse("**/api/cli/sessions?archived=true"), page.clock.fastForward(5500)]);
  await headings.nth(0).and(page.getByText("本机共享项目", { exact: true })).waitFor();
  assert.deepEqual(await bulk.getByRole("listitem").allTextContents(), labels);
  await button(bulk, "取消").click();
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log("Distinct archive folders, filter, individual and bulk confirmation labels passed");
} finally {
  await browser.close();
}
