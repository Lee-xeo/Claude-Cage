// A failed download that was already saved elsewhere must not keep asking for
// attention. Isolated records and native bridge; no personal files are read.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const failed = { id: "5e0a07f4-8228-4758-b029-08c06d6d7b09", name: "report.pdf",
  state: "failed", retryable: true, error: "共享目录暂时不可写" };
const other = { ...failed, id: "ef88f909-6ac3-4839-b45d-a9569f34d4ab", name: "other.pdf" };
const finished = { id: "34e399c1-78fe-4cf1-93b0-d7fef431b211", name: "done.pdf",
  state: "saved", path: "/Users/test/Cage/Downloads/done.pdf" };
const temporary = { id: "32bddf3e-aa9e-46aa-94c3-2384b57cef42", name: "session.csv", state: "temporary" };
const copy = { id: failed.id, name: failed.name, path: "/Users/test/Desktop/report.pdf" };
const plugin = { name: "camoucat", kind: "host", display_name: "Camoucat 指纹浏览器",
  enabled: true, supported: true, contributes: { host_browser: "camoucat" } };

let records = [finished], saved = [], reads = 0, held = null, uploading = false;
const saves = [], discards = [];
let writing;
const { browser, page, errors } = await createWorkbench({
  nativeRequest: async (body) => {
    if (body.action !== "saveBrowserDownload") return null;
    saves.push(body);
    if (body.id === temporary.id || saved.some(item => item.id === body.id)) return { canceled: true };
    assert.equal(body.id, failed.id);
    if (writing) {
      writing.started.resolve();
      await writing.finish.promise;
    }
    saved = [copy];
    return copy;
  },
  async beforeNavigate(page, state) {
    Object.assign(state.status, { local_vm_storage: true, vm_running: true, ready: true,
      safety: { exit_ip: "192.0.2.11", gate: { mode: "open", until: new Date(Date.now() + 600000).toISOString() } } });
    await page.route("**/api/host-tools**", route => route.fulfill({
      json: { plugins: [plugin], folders: [], available: true, enabled: false, drafts: [], entries: [] },
    }));
    await page.routeWebSocket("**/api/host-browser**", socket => {
      const publish = () => socket.send(JSON.stringify({ type: "state", active: 1, language: "de-DE",
        timezone: "Europe/Berlin", downloads: [temporary], tabs: [{ id: 1, url: "" }] }));
      socket.onMessage(publish);
      publish();
    });
    await page.route("**/api/input/files/desktop/requests", route => route.fulfill({
      json: { uploads: uploading ? [{ id: "pending", desktop: "other", kind: "chooser" }] : [], downloads: [] },
    }));
    await page.route("**/api/browser/tabs", route => route.fulfill({
      json: { tabs: state.tabs, active: state.active, downloads: records },
    }));
    await page.route("**/api/browser/download-discard", route => {
      discards.push(route.request().postDataJSON());
      records = [{ ...failed, state: "canceled", retryable: false }];
      return route.fulfill({ json: { ok: true } });
    });
    await page.route("**/api/browser/files/downloads/*", route => {
      const id = route.request().url().split("/").at(-1);
      const copy = saved.find(item => item.id === id);
      return route.fulfill({ json: copy ? { ...copy, state: "saved" } : id === failed.id ? failed : temporary });
    });
    await page.route("**/api/browser/files/saved", async route => {
      const snapshot = saved, gate = held;
      held = null;
      reads++;
      if (gate) await gate.release.promise;
      await route.fulfill({ json: snapshot });
      gate?.replied.resolve();
    });
  },
});
const trigger = page.getByRole("button", { name: "下载列表", exact: true });
const panel = page.getByRole("dialog", { name: "下载列表", exact: true });
const warning = page.locator(".sidebar-top .browser-download-warning");
const waitForReads = async (count) => {
  for (let attempt = 0; attempt < 120 && reads < count; attempt++)
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(reads, count, "unexpected number of download history reads");
};
// Two background polls are enough to expose a history read tied to polling.
const settle = async (count) => {
  for (let polls = 0; polls < 2; polls++)
    await page.waitForResponse(response => response.url().includes("/api/input/files/desktop/requests"));
  assert.equal(reads, count, "background polling must not read download history");
};
// The original staged item can remain live after Save As changes the source.
async function checkReplacement(trigger, panel, item) {
  const newer = { id: item.id, name: "edited.txt", path: "/saved/edited.txt" };
  const previous = saved, count = saves.length;
  const gate = { release: Promise.withResolvers(), replied: Promise.withResolvers() };
  saved = [...saved, newer];
  held = gate;
  await trigger.click();
  await panel.getByText(item.name, { exact: true }).waitFor();
  const save = panel.getByRole("button", { name: "另存为…", exact: true });
  await save.click();
  await save.waitFor();
  assert.equal(saves.length, count, "do not copy edited content under the staged name");
  await panel.getByText(newer.path).waitFor();
  await panel.getByRole("status").filter({ hasText: "操作状态已变化" }).waitFor();
  gate.release.resolve();
  await gate.replied.promise;
  await save.click();
  await save.waitFor();
  assert.deepEqual(saves[count], { action: "saveBrowserDownload", connection_id: "local", id: item.id, name: newer.name });
  await page.keyboard.press("Escape");
  saved = previous;
}
const workbenchURL = page.url();
const load = async (nextRecords, nextSaved, gate = null) => {
  // Leave first so the previous page cannot read the next records.
  await page.goto("about:blank");
  [records, saved, reads, held] = [nextRecords, nextSaved, 0, gate];
  await page.goto(workbenchURL);
  await trigger.waitFor();
};
try {
  await trigger.waitFor();
  await settle(0);
  assert.equal(await warning.count(), 0);

  // After a refresh the saved copy settles the failure without opening the list.
  await load([failed], [copy]);
  await waitForReads(1);
  await settle(1);
  assert.equal(await warning.count(), 0, "a saved copy still reported a failed download");
  assert.equal(await trigger.getAttribute("title"), "下载列表");

  // Collapsing the sidebar unmounts the list, so expanding it asks once more.
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await trigger.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  await waitForReads(2);
  await settle(2);
  assert.equal(await warning.count(), 0, "expanding the sidebar restored a false warning");

  // Opening refreshes the list; closing it needs no further read.
  await trigger.click();
  await panel.getByText(copy.path, { exact: true }).waitFor();
  await waitForReads(3);
  await panel.getByRole("button", { name: "关闭面板", exact: true }).click();
  await settle(3);
  assert.equal(await warning.count(), 0);

  // The upload can finish before or after the manual save returns its receipt.
  for (const overlap of [false, true]) {
    const before = saves.length;
    writing = overlap && { started: Promise.withResolvers(), finish: Promise.withResolvers() };
    uploading = true;
    await load([{ ...failed, state: "downloading", retryable: false, error: "" }], []);
    await settle(0);
    records = [failed];
    await waitForReads(1);
    await settle(1);
    await warning.waitFor();
    assert.equal(await trigger.getAttribute("title"), "有下载需要处理，点击查看");
    assert.equal(await trigger.getAttribute("aria-description"), "有下载需要处理，点击查看");
    await trigger.click();
    await waitForReads(2);
    await panel.getByRole("button", { name: "另存为…", exact: true }).click();
    if (writing) {
      await writing.started.promise;
      uploading = false;
      await settle(2);
      assert.equal(saves.length, before + 1, "the picker closed but the file is still being written");
      writing.finish.resolve();
    }
    await panel.getByText(copy.path, { exact: true }).waitFor();
    await waitForReads(3);
    await panel.getByRole("button", { name: "关闭面板", exact: true }).click();
    await warning.waitFor({ state: "hidden" });
    assert.equal(await trigger.getAttribute("aria-description"), null);
    records = [failed, other];
    uploading = false;
    await warning.waitFor();
    await settle(3);
    assert.equal(saves.length, before + 1, "resuming an automatic chooser must not repeat the manual save");
  }

  await load([failed], []);
  await waitForReads(1);
  await checkReplacement(trigger, panel, failed);

  // A reply requested before Save As must not bring the warning back.
  const gate = { release: Promise.withResolvers(), replied: Promise.withResolvers() };
  await load([failed], [], gate);
  await waitForReads(1);
  await warning.waitFor();
  saved = [copy];
  await page.evaluate(() => window.dispatchEvent(new Event("cage-download-saved")));
  await waitForReads(2);
  await warning.waitFor({ state: "hidden" });
  gate.release.resolve();
  await gate.replied.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await warning.count(), 0, "a late history reply restored the warning");

  // The host browser lists only its own session, and the workbench never does.
  await page.getByRole("button", { name: "打开 Camoucat 指纹浏览器", exact: true }).click();
  await page.locator(".hb-header .hb-unsaved").waitFor();
  await page.getByRole("button", { name: "浏览器下载", exact: true }).click();
  const session = page.getByRole("dialog", { name: "浏览器下载", exact: true });
  await session.getByText(temporary.name, { exact: true }).waitFor();
  assert.equal(await session.locator("article").count(), 1, "workbench records leaked into the host browser");
  await session.getByRole("button", { name: "另存为…", exact: true }).click();
  await session.getByRole("button", { name: "另存为…", exact: true }).waitFor();
  assert.equal(saves.at(-1).name, temporary.name, "a real temporary stream still saves on first click");
  await session.getByRole("button", { name: "关闭面板", exact: true }).click();
  await checkReplacement(page.getByRole("button", { name: "浏览器下载", exact: true }), session, temporary);
  await trigger.click();
  await panel.getByText(copy.path, { exact: true }).waitFor();
  assert.equal(await panel.locator("article").count(), 1, "host browser records leaked into the workbench");
  assert.equal(await warning.count(), 0);

  // A local copy leaves the failed guest download occupying a recovery slot.
  const discard = panel.getByRole("button", { name: "丢弃客机暂存文件", exact: true });
  assert.deepEqual(discards, [], "saving must not delete the guest file");
  await discard.click();
  await panel.getByRole("button", { name: /丢弃/ }).waitFor({ state: "hidden" });
  assert.deepEqual(discards, [{ id: failed.id }]);
  assert.ok(await panel.getByText(copy.path, { exact: true }).isVisible());
  assert.ok(await panel.getByRole("button", { name: "打开文件", exact: true }).isEnabled());
  assert.equal(await warning.count(), 0);

  assert.deepEqual(errors, []);
  console.log("PASS: saved copies clear failed download warnings after refresh and sidebar expansion, real failures stay visible, history is read on demand, late replies are ignored, host browser records stay separate");
} finally {
  await browser.close();
}
