import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const stored = {
  folders: [{ id: "folder", title: "Fixture folder" }],
  items: [{ id: "existing", title: "Fixture favorite", url: "https://example.test", folder_id: "folder" }],
};
let delayedRead;
let release;
const { browser, page, state, errors } = await createWorkbench({
  favoritesRequest: async request => {
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      assert.equal(body.action, "save");
      stored.items.push({ ...body, id: "new" });
      return { json: stored };
    }
    const data = structuredClone(stored);
    if (delayedRead) {
      await delayedRead;
      delayedRead = null;
    }
    return { json: data };
  },
});
try {
  state.status.ready = state.status.vm_running = true;
  state.tabs = [{ id: "favorites-page", kind: "web", title: "Fixture page", url: "https://example.test" }];
  state.active = "favorites-page";
  await page.reload();
  page.setDefaultTimeout(10000);
  await page.getByRole("button", { name: "打开浏览器", exact: true }).click();
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  const trigger = () => page.evaluate(() => document.dispatchEvent(new Event("cage-show-favorites")));
  const panel = page.getByRole("dialog", { name: "收藏夹", exact: true });
  const close = panel.getByRole("button", { name: "关闭收藏夹", exact: true });
  const filter = panel.getByRole("combobox", { name: "筛选收藏夹", exact: true });
  await trigger();
  await panel.getByText("Fixture favorite", { exact: true }).waitFor();

  const item = panel.getByText("Fixture favorite", { exact: true });
  await panel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  const initialBox = await item.boundingBox();
  await filter.press("Enter");
  await page.getByRole("option", { name: "全部收藏", selected: true }).waitFor();
  assert.deepEqual(await item.boundingBox(), initialBox);
  await filter.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  assert.equal(await filter.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await item.boundingBox(), initialBox);
  await filter.press("Enter");
  await filter.press("End");
  await filter.press("Enter");
  assert.equal(await filter.evaluate(el => el === document.activeElement), true);
  assert.equal(await filter.textContent(), "Fixture folder");
  await close.click();
  // Another window removed the folder and the server moved its items to uncategorized.
  stored.folders = [];
  stored.items[0].folder_id = "";
  await trigger();
  await filter.getByText("全部收藏", { exact: true }).waitFor();
  assert.equal(await filter.textContent(), "全部收藏");
  assert.equal(await panel.getByText("Fixture favorite", { exact: true }).count(), 1);

  await close.click();
  delayedRead = new Promise(resolve => { release = resolve; });
  const started = page.waitForRequest(req => req.url().endsWith("/api/favorites"));
  await trigger();
  await started;
  const add = panel.getByRole("button", { name: "添加收藏", exact: true });
  await add.click();
  const editor = page.getByRole("dialog", { name: "添加收藏", exact: true });
  await editor.getByRole("textbox", { name: "收藏名称" }).fill("New fixture favorite");
  await editor.getByRole("textbox", { name: "收藏网址" }).fill("https://new.example.test");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await panel.getByText("New fixture favorite", { exact: true }).waitFor();
  const read = page.waitForResponse(response => response.url().endsWith("/api/favorites") && response.request().method() === "GET");
  release();
  await (await read).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await panel.getByText("New fixture favorite", { exact: true }).count(), 1, "the older read must not overwrite a successful save");
  assert.deepEqual(errors, []);
  console.log("PASS: favorites refresh");
} finally {
  release?.();
  await browser.close();
}
