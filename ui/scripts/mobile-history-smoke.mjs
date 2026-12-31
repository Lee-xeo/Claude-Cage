// Fake phone, browser frames and history. No visit or deletion reaches a host.
import assert from "node:assert/strict";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { formatMessage } from "../src/message-catalog.mjs";

const require = createRequire(import.meta.url);
const engines = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_BROWSER || "chromium";
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const ru = { ...read("../src/locales/ru.json"), ...read("../src/mobile-cli/ru.json") };
const browser = await engines[engine].launch({ executablePath: process.env.CAGE_TEST_BROWSER_PATH });
try {
  for (const language of ["zh-CN", "ru"]) await check(language);
} finally {
  await browser.close();
}

async function check(language) {
  const russian = language === "ru";
  const t = (key, ...values) => formatMessage(russian ? ru[key] : key, ...values);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    userAgent: russian ? "Test CageMobile/1 CageLocale/ru" : "CageMobile/1" });
  page.setDefaultTimeout(6000);
  const errors = [], actions = [], lists = [];
  page.on("pageerror", error => errors.push(error.message));
  const image = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]);
  const first = { id: "one", title: "Sample A", url: "https://first.example/page" };
  const second = { id: "two", title: "Sample B", url: "https://second.example/" };
  const favorite = { id: "fav", title: "Sample bookmark", url: "https://bookmark.example/" };
  let frame, items = [first, second], nextRead, nextWrite, nextSource;
  let favorites = [favorite], sourceReads = 0;
  const bookmarkWrites = [];
  await serveMobileBuild(page);
  await page.route("**/api/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname, body = req.postDataJSON();
    if (path.endsWith("/projects")) return route.fulfill({ json: { ready: true, host: "Test", projects: [] } });
    if (path.endsWith("/sessions")) return route.fulfill({ json: { sessions: [] } });
    if (path.endsWith("/open")) {
      frame = { ...body, image, document: "test-page", url: "https://test.example/", title: "Example" };
      return route.fulfill({ json: { id: frame.id } });
    }
    if (path.endsWith("/frame")) return route.fulfill({ json: frame });
    if (path.endsWith("/favorites")) {
      if (body) { bookmarkWrites.push(body); favorites = []; }
      return route.fulfill({ json: { folders: [], items: favorites } });
    }
    if (!path.endsWith("/history")) return route.fulfill({ json: { id: frame?.id } });
    if (body.mode === "list") {
      if (body.limit === 50) {
        sourceReads++;
        const reply = nextSource;
        nextSource = null;
        return reply ? reply(route) : route.fulfill({ json: { items } });
      }
      lists.push(body.query);
      const reply = nextRead;
      nextRead = null;
      if (reply) return reply(route);
      return route.fulfill({ json: { items: items.filter(item => item.title.includes(body.query)) } });
    }
    actions.push(body);
    const reply = nextWrite;
    nextWrite = null;
    if (reply) return reply(route);
    return route.fulfill({ status: 400, contentType: "text/plain", body: "Unexpected write" });
  });

  await page.goto(phoneURL);
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  await button(page.getByRole("dialog", { name: t("工作区侧栏") }), t("浏览器")).tap();
  await page.getByRole("img", { name: t("远程浏览器画面") }).waitFor();
  // Don't let the normal five-second suggestions cache expire during the test.
  await page.clock.setFixedTime(new Date());
  const address = page.getByRole("textbox", { name: t("远程网页地址") });
  const suggestions = page.getByRole("listbox", { name: t("网址建议") });
  const match = item => suggestions.getByText(item.title, { exact: true });
  // The address bar can still show good suggestions from a mixed reply.
  const malformed = { url: "https://sample.example/bad", title: { text: "Sample" } };
  nextSource = route => route.fulfill({ json: { items: [malformed, first, second] } });
  await address.tap();
  await address.fill("Sam");
  await match(first).waitFor();
  await match(favorite).waitFor();
  await address.fill("Samp");
  await match(second).waitFor();
  assert.equal(await suggestions.getByText("sample.example/bad", { exact: true }).count(), 0);
  assert.equal(sourceReads, 1);
  await button(page, t("浏览历史")).tap();
  const panel = page.getByRole("region", { name: t("浏览历史"), exact: true });
  const search = panel.getByRole("searchbox");
  const refresh = button(panel, t("刷新浏览历史"));
  const remove = item => button(panel, t("删除历史 {0}", item.title));
  const alert = panel.getByRole("alert");
  await remove(first).waitFor();

  // A partial history must not enable clearing entries the user cannot see.
  nextRead = route => route.fulfill({ json: { items: [malformed, first] } });
  await refresh.tap();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t("电脑返回的浏览历史格式无效，请更新电脑端 Cage。"));
  assert.equal(await button(panel, t("清除浏览历史")).isDisabled(), true);
  assert.equal(await panel.getByRole("listitem").count(), 0);
  await refresh.tap();
  await remove(first).waitFor();

  // An old query must not control a new list or a clear confirmation.
  const gate = Promise.withResolvers();
  const waitForHistory = matchBody => page.waitForRequest(req =>
    new URL(req.url()).pathname.endsWith("/history") && matchBody(req.postDataJSON()));
  const entered = waitForHistory(body => body?.mode === "list" && body.query === "A");
  nextRead = async route => {
    await gate.promise;
    await route.fulfill({ json: { items: [first] } }).catch(() => {});
  };
  await search.fill("A");
  await entered;
  await search.fill("B");
  await remove(second).waitFor();
  gate.resolve();
  await button(panel, t("清除浏览历史")).tap();
  const confirm = button(panel, t("清除"));
  await confirm.waitFor();
  await search.fill("");
  await remove(first).waitFor();
  assert.equal(await confirm.count(), 0, "editing a filter must dismiss the old confirmation");

  // Wait for explicit acknowledgement before reading. An edit during this
  // window must not cancel the mutation or hide an unknown outcome.
  const started = waitForHistory(body => body?.mode === "delete");
  const release = Promise.withResolvers();
  nextWrite = async route => {
    await release.promise;
    items = [second];
    nextRead = r => r.fulfill({ json: { items: null } });
    return route.fulfill({ json: { ok: true } });
  };
  await remove(first).tap();
  await started;
  const before = lists.length;
  assert.equal(await search.isEditable(), false);
  await search.press("B");
  assert.equal(await search.inputValue(), "");
  assert.equal(lists.length, before);
  release.resolve();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t("已删除历史记录，但未能重新读取列表。请刷新浏览历史。"));
  assert.equal(await panel.getByRole("listitem").count(), 0);
  assert.equal(await search.isEditable(), true);
  assert.equal(await address.inputValue(), "Samp");
  await address.tap();
  await address.fill("Sample");
  await match(second).waitFor();
  assert.equal(await match(first).count(), 0);
  assert.equal(sourceReads, 2);
  await address.press("Escape");
  await refresh.tap();
  await remove(second).waitFor();
  assert.equal(await remove(first).count(), 0);

  // A malformed acknowledgement does not authorize an automatic retry.
  nextWrite = route => route.fulfill({ json: { ok: false } });
  await remove(second).tap();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t("删除结果尚未确认，请刷新浏览历史。"));
  assert.equal(await panel.getByRole("listitem").count(), 0);
  await refresh.tap();
  await remove(second).waitFor();
  await search.fill("B");
  await remove(second).waitFor();
  await button(panel, t("清除浏览历史")).tap();
  await panel.getByText(t("将清除所选时段的所有浏览历史，包括不符合搜索条件的记录。"), { exact: true }).waitFor();
  nextWrite = route => route.abort("connectionreset");
  await confirm.tap();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t("清除结果尚未确认，请刷新浏览历史。"));
  assert.equal(await confirm.count(), 0);

  await refresh.tap();
  await remove(second).waitFor();
  await button(panel, t("清除浏览历史")).tap();
  nextWrite = route => {
    items = [];
    return route.fulfill({ json: { ok: true } });
  };
  await confirm.tap();
  await panel.getByText(t("没有匹配的历史记录。"), { exact: true }).waitFor();
  assert.equal(await search.inputValue(), "B");
  assert.deepEqual(actions, [
    { mode: "delete", url: first.url }, { mode: "delete", url: second.url },
    { mode: "clear", range: "hour" }, { mode: "clear", range: "hour" },
  ]);
  // A gateway may lose the acknowledgement after the guest has cleared
  // the range. Only a list request may follow, or a new visit is at risk.
  items = [second];
  await refresh.tap();
  await remove(second).waitFor();
  await button(panel, t("清除浏览历史")).tap();
  const beforeClear = actions.length, beforeRead = lists.length;
  nextWrite = route => {
    items = [];
    return route.fulfill({ status: 502, contentType: "text/plain", body: "客机返回的浏览历史无效" });
  };
  await confirm.tap();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t("清除结果尚未确认，请刷新浏览历史。"));
  assert.equal(await confirm.count(), 0);
  assert.equal(await button(panel, t("清除浏览历史")).isDisabled(), true);
  assert.equal(lists.length, beforeRead);
  const later = { id: "later", title: "Sample B later", url: "https://later.example/" };
  items = [later];
  await refresh.tap();
  await remove(later).waitFor();
  assert.deepEqual(actions.slice(beforeClear), [{ mode: "clear", range: "hour" }]);
  assert.deepEqual(lists.slice(beforeRead), ["B"]);

  const guestUpdate = "当前客机暂不支持浏览历史，请在电脑上更新环境。";
  const hostUpdate = "这台电脑尚不支持浏览历史，请更新电脑端 Cage。";
  nextRead = route => route.fulfill({ status: 404, contentType: "text/plain", body: guestUpdate + "\n" });
  await refresh.tap();
  await alert.waitFor();
  assert.equal(await alert.textContent(), t(guestUpdate));
  await refresh.tap();
  await remove(later).waitFor();

  const failures = [
    [400, "浏览历史请求无效，请检查参数后重试。"],
    [404, guestUpdate],
    [404, "404 page not found", hostUpdate],
    [405, "Method Not Allowed", hostUpdate],
    [503, "浏览历史暂时不可用，请检查电脑上的环境。", "删除结果尚未确认，请刷新浏览历史。"],
  ];
  for (const [status, body, expected = body] of failures) {
    nextWrite = route => route.fulfill({ status, contentType: "text/plain", body: body + "\n" });
    await remove(later).tap();
    await alert.waitFor();
    assert.equal(await alert.textContent(), t(expected));
    await refresh.tap();
    await remove(later).waitFor();
  }
  assert.deepEqual(actions.slice(beforeClear + 1), Array(failures.length).fill({ mode: "delete", url: later.url }));

  // A slow old response cannot repopulate the list after a bookmark change.
  const sourceStarted = waitForHistory(body => body?.mode === "list" && body.limit === 50);
  const sourceGate = Promise.withResolvers();
  nextSource = async route => {
    await sourceGate.promise;
    await route.fulfill({ json: { items: [first] } }).catch(() => {});
  };
  await address.tap();
  await address.fill("Sam");
  await match(favorite).waitFor();
  await sourceStarted;
  await button(page, t("收藏夹")).tap();
  const bookmarks = page.getByRole("region", { name: t("电脑收藏夹") });
  await button(bookmarks, t("取消收藏 {0}", favorite.title)).tap();
  await bookmarks.getByText(t("还没有收藏。"), { exact: true }).waitFor();
  assert.deepEqual(bookmarkWrites, [{ action: "delete", id: favorite.id }]);
  items = [second];
  await address.tap();
  await address.fill("Sample");
  await match(second).waitFor();
  sourceGate.resolve();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await match(first).count(), 0);
  assert.equal(await match(favorite).count(), 0);
  assert.equal(await match(second).count(), 1);
  assert.equal(sourceReads, 4);
  assert.deepEqual(errors, []);
  console.log(language, "history search and confirmation, lost and malformed responses, explicit recovery passed");
  await page.close();
}
