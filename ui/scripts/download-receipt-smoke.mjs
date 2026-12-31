// Save As replaces the registered path for an ID before history can be read.
// Exercise the real sidebar and bridge calls with isolated downloads only.
import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const id = "34e399c1-78fe-4cf1-93b0-d7fef431b211";
for (const [remote, closed] of [[false, false], [false, true], [true, false], [true, true]]) {
  const connection = remote ? "remote-generation" : "local";
  const instance = remote ? { instance_id: "a".repeat(64) } : {};
  const live = { id, name: "source.pdf", path: "/shared/source.pdf", state: "saved" };
  const first = { id, name: "A.pdf", path: "/saved/A.pdf", ...instance };
  const next = { id, name: "B.pdf", path: "/saved/B.pdf", ...instance };
  let saved = first, reads = 0, holdSave, holdHistory;
  let newer = [], detailReads = 0, failDetail = false, downloads = [live];
  const actions = [], suggestions = [];
  const { browser, page, errors } = await createWorkbench({
    clientContext: remote ? {
      mode: "remote", connection_id: connection, ...instance, name: "云端测试环境",
      client_platform: "darwin", server_platform: "linux",
      connection: { state: "connected", connection_id: connection, ...instance },
    } : undefined,
    nativeRequest: async body => {
      if (body.action === "saveBrowserDownload") {
        assert.equal(body.connection_id, connection);
        assert.equal(body.id, id);
        suggestions.push(body.name);
        if (!holdSave) return { canceled: true };
        saved = await holdSave.promise;
        return saved;
      }
      if (body.action === "browserDownloadAction") actions.push([body, saved.path]);
    },
    beforeNavigate: async (page, state) => {
      state.status.ready = state.status.vm_running = true;
      await page.route("**/api/browser/tabs", route => route.fulfill({
        json: { tabs: state.tabs, active: state.active, downloads },
      }));
      await page.route("**/api/browser/files/saved", async route => {
        assert.equal(route.request().headers()["x-cage-connection"], connection);
        reads++;
        const json = holdHistory ? await holdHistory.promise : [...newer, saved].slice(0, 100);
        await route.fulfill(json === null ? { status: 500, body: "无法读取已保存的位置" } : { json });
      });
      await page.route("**/api/browser/files/downloads/" + id, route => {
        assert.equal(route.request().headers()["x-cage-connection"], connection);
        if (failDetail) return route.fulfill({ status: 500, body: "下载文件不可用" });
        detailReads++;
        const detail = remote ? live : detailReads === 1 ? { ...saved, id: "wrong-id" } : saved;
        return route.fulfill({ json: { ...detail, state: "saved" } });
      });
    },
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const panel = page.getByRole("dialog", { name: "下载列表" });
  const path = panel.locator(".download-path");
  const save = button(remote ? "从云端重新下载…" : "另存为…");
  const open = () => button("下载列表").click();
  const reopen = async () => {
    await page.keyboard.press("Escape");
    await open();
  };
  try {
    await open();
    await panel.getByText((remote ? "本机：" : "") + first.path, { exact: true }).waitFor();
    await save.click();
    await save.waitFor();
    assert.equal(await path.getAttribute("title"), first.path, "cancel must keep the previous copy");
    assert.equal(reads, 1);

    // Close before the native result in half the runs. A healthy list must
    // consume the result without starting a background history scan.
    holdSave = Promise.withResolvers();
    holdHistory = Promise.withResolvers();
    await save.click();
    await button("正在保存…").waitFor();
    if (closed) {
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.addEventListener("cage-download-saved", () => { window.saveFinished = true; }, { once: true });
      });
    }
    holdSave.resolve(next);
    if (closed) {
      await page.waitForFunction(() => window.saveFinished);
      assert.equal(reads, 1);
      await open();
    }
    await save.waitFor();
    assert.equal(await path.getAttribute("title"), next.path, "Save As must update the path before history returns");
    assert.equal(await panel.locator("strong").innerText(), next.name);
    holdHistory.resolve({}); // Invalid history is a failed read.
    await panel.getByText("暂时无法读取下载记录，请重新打开列表。").waitFor();
    assert.equal(await path.getAttribute("title"), next.path);
    for (const name of ["打开文件", "在文件夹中显示"]) await button(name).click();
    assert.deepEqual(actions, ["open", "reveal"].map(operation => [
      { action: "browserDownloadAction", operation, id, connection_id: connection }, next.path,
    ]));

    holdHistory = null;
    await reopen();
    await panel.getByRole("status").waitFor({ state: "hidden" });
    assert.equal(await panel.locator("article").count(), 1);
    assert.equal(await path.getAttribute("title"), next.path);
    assert.equal(reads, 3);

    // A legacy refresh hint cannot confirm which displayed path changed.
    holdHistory = Promise.withResolvers();
    await page.evaluate(() => window.dispatchEvent(new Event("cage-download-saved")));
    holdHistory.resolve({});
    await panel.getByText("暂时无法读取下载记录，请重新打开列表。").waitFor();
    for (const name of ["打开文件", "在文件夹中显示"]) assert.ok(await button(name).isDisabled());
    holdHistory = null;
    await reopen();
    await panel.getByRole("status").waitFor({ state: "hidden" });
    assert.ok(await button("打开文件").isEnabled());
    assert.equal(detailReads, 0, "a registered copy needs no lookup");
    const name = remote ? live.name : first.name;
    assert.deepEqual(suggestions, [name, name], "suggest the name of the file actually copied");
    if (closed) {
      // Another window changed the ID after the last successful read.
      // An unavailable list must not authorize the old row's local actions.
      const before = actions.length;
      saved = first;
      holdHistory = Promise.withResolvers();
      await reopen();
      holdHistory.resolve(null);
      await panel.getByText("暂时无法读取下载记录，请重新打开列表。").waitFor();
      assert.equal(await path.getAttribute("title"), next.path);
      if (remote) {
        // Cloud details can't tell us which local file the native ID opens.
        for (const label of ["打开文件", "在文件夹中显示"]) assert.ok(await button(label).isDisabled());
        assert.ok(await save.isEnabled(), "downloading again uses the cloud source");
      } else {
        holdSave = null;
        failDetail = true;
        await save.click();
        await save.waitFor();
        assert.equal(suggestions.length, 2, "Save As must wait for a verified source");
        failDetail = false;
        await button("打开文件").click();
        assert.equal(actions.length, before, "stale history opened another file without verification");
        await panel.getByText("下载文件不可用，请确认 Cage 已解锁且下载已完成").waitFor();
        await button("在文件夹中显示").click();
        await panel.getByText(first.path, { exact: true }).waitFor();
        assert.equal(actions.length, before, "a changed target requires a new click");
        await button("打开文件").click();
        assert.equal(actions.length, before + 1);
        assert.equal(actions.at(-1)[1], first.path);
      }
      holdHistory = null;
      await reopen();
      await panel.getByText((remote ? "本机：" : "") + first.path, { exact: true }).waitFor();
      await button("打开文件").and(page.locator(":enabled")).waitFor();
    } else {
      // Desktop exports can push B out of history while the browser still lists A.
      newer = Array.from({ length: 99 }, (_, n) => ({
        id: "other-" + n, name: n + ".txt", path: "/saved/" + n + ".txt", ...instance,
      }));
      const rows = panel.locator("article");
      const row = rows.first();
      await reopen();
      await rows.nth(99).waitFor();
      assert.equal(await row.locator(".download-path").getAttribute("title"), next.path);
      newer.push({ ...newer[0], id: "last" });
      await reopen();
      await rows.nth(100).waitFor();
      assert.equal(await row.locator(".download-path").getAttribute("title"), live.path);
      assert.equal(detailReads, 0, "do not look up unrelated rows on list open");
      const openFile = row.getByRole("button", { name: "打开文件", exact: true });
      if (remote) {
        assert.equal(await openFile.count(), 0, "cloud path cannot be opened locally");

        // With only the local receipt left, look up the cloud name on demand.
        downloads = [];
        newer = [];
        holdSave = null;
        await page.reload();
        await open();
        await panel.getByText("本机：" + next.path).waitFor();
        assert.equal(detailReads, 0);
        await save.click();
        await save.waitFor();
        assert.equal(detailReads, 1);
        assert.deepEqual(suggestions, [name, name, name]);
        assert.equal(await path.getAttribute("title"), next.path);
      } else {
        const before = actions.length;
        await openFile.click();
        await page.getByText("下载文件不可用，请确认 Cage 已解锁且下载已完成").first().waitFor();
        assert.equal(actions.length, before, "a mismatched detail must not authorize an action");
        await openFile.click();
        await row.getByText(next.path, { exact: true }).waitFor();
        assert.equal(actions.length, before, "the displayed target changed; wait for a new click");
        await openFile.click();
        assert.equal(actions.length, before + 1);
        assert.equal(detailReads, 2);
      }
    }
    assert.deepEqual(errors, []);
    console.log("PASS:", connection, closed ? "closed" : "open", "cancel, Save As during delayed/failed history, ID-only Open/Reveal and recovery");
  } finally {
    await browser.close();
  }
}
