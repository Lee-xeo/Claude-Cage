import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { smokeCaptureDirectory } from "./smoke-captures.mjs";

const require = createRequire(import.meta.url);
const engines = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_BROWSER || "chromium";
const browser = await engines[engine].launch({executablePath:process.env.CAGE_TEST_BROWSER_PATH});
const output = await smokeCaptureDirectory("mobile-inline-select");
const origin = process.env.CAGE_UI_URL || "http://127.0.0.1:5399";
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.on("pageerror", error => errors.push(error.message));
  const projects = [{ path: "/work/alpha", name: "alpha" }, { path: "/work/beta", name: "beta" }, { path: "/work/gamma", name: "gamma" }];
  const sessions = [];
  let creations = 0;
  await page.route("**/api/**", route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/projects")) return route.fulfill({ json: { host: "隔离主机", ready: true, projects, shared_sessions: true } });
    if (path.endsWith("/sessions")) {
      if (request.method() === "POST") {
        creations++;
        const input = request.postDataJSON();
        const session = { ...input, title: "测试会话", revision: 1, generation: input.id, turns: [] };
        sessions.push(session);
        return route.fulfill({ json: session });
      }
      return route.fulfill({ json: { sessions } });
    }
    if (path.endsWith("/account")) return route.fulfill({ json: { session: sessions[0], supported: false, candidates: [] } });
    return route.fulfill({ json: sessions[0] || {} });
  });
  await page.goto(origin + "/mobile.html");
  const picker = page.getByRole("combobox", { name: "选择项目", exact: true });
  await picker.waitFor();
  const create = page.getByRole("button", { name: "新建会话", exact: true });
  const collapsed = await create.boundingBox();
  await picker.press("Enter");
  assert.ok(Math.abs((await create.boundingBox()).y-collapsed.y)<1);
  await picker.press("End");
  await picker.press("Enter");
  await picker.getByText("gamma", { exact: true }).waitFor();
  assert.equal(await picker.getAttribute("aria-expanded"), "false");
  assert.equal(await picker.evaluate(element => document.activeElement === element), true);
  await picker.press("ArrowDown");
  await picker.press("Escape");
  assert.equal(await picker.getAttribute("aria-expanded"), "false");
  assert.equal((await create.boundingBox()).y, collapsed.y);
  await picker.tap();
  await picker.tap();
  await create.tap();
  await page.getByRole("textbox", { name: "消息", exact: true }).waitFor();
  assert.equal(creations, 1, "one tap after closing the project selector must create exactly one session");
  assert.equal(sessions[0].workspace, "/work/gamma");
  await page.screenshot({ path: join(output, `${engine}-new-session.png`) });
  await page.close();

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: "CageMobile/1" });
  phone.on("pageerror", error => errors.push(error.message));
  const image = await phone.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 390; canvas.height = 600;
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  let frame, favoritesFailure;
  const writes = [];
  const favorites = {
    folders: [{ id: "work", title: "工作" }, { id: "reference", title: "资料" }],
    items: [{ id: "old", title: "旧网页", url: "https://old.example/", folder_id: "" }],
  };
  await phone.route("**/api/**", route => {
    const request = route.request(), path = new URL(request.url()).pathname, body = request.postDataJSON();
    if (path.endsWith("/projects")) return route.fulfill({ json: { host: "隔离测试电脑", ready: true, projects: [] } });
    if (path.endsWith("/sessions")) return route.fulfill({ json: { sessions: [] } });
    if (path.endsWith("/favorites")) {
      if (body) writes.push(body);
      if (favoritesFailure) return route.fulfill(favoritesFailure);
      if (body?.action === "delete") favorites.items = favorites.items.filter(item => item.id !== body.id);
      else if (body) favorites.items.push({ id: "saved", ...body });
      return route.fulfill({ json: favorites });
    }
    if (path.endsWith("/open")) {
      frame = { ...body, image, document: "fixture-document", url: "https://example.com/", title: "测试网页" };
      return route.fulfill({ json: { id: frame.id } });
    }
    if (path.endsWith("/frame")) return route.fulfill({ json: frame });
    return route.fulfill({ json: { id: frame?.id } });
  });
  await phone.goto(origin + "/mobile.html");
  await phone.getByRole("dialog", { name: "工作区侧栏" }).getByRole("button", { name: "浏览器", exact: true }).click();
  await phone.getByRole("img", { name: "远程浏览器画面" }).waitFor();
  await phone.getByRole("button", { name: "收藏夹", exact: true }).tap();
  const add = phone.getByRole("button", { name: "收藏此页", exact: true });
  const saved = phone.getByRole("button", { name: "取消此页收藏", exact: true });
  const folder = phone.getByRole("combobox", { name: "保存到", exact: true });
  const save = phone.getByRole("button", { name: "保存收藏", exact: true });
  const refresh = phone.getByRole("button", { name: "刷新收藏夹", exact: true });
  await add.tap();
  await folder.tap();
  await phone.getByRole("option", { name: "资料", exact: true }).tap();
  favoritesFailure = { status: 400, contentType: "text/plain", body: "收藏未能保存，请检查磁盘空间和权限后重试" };
  await save.tap();
  await phone.getByText(favoritesFailure.body, { exact: true }).waitFor();
  assert.deepEqual(await folder.allTextContents(), ["资料"], "a rejected save keeps the folder for retry");
  favoritesFailure = { status: 400, contentType: "text/plain", body: "无法读取收藏，请检查配置目录权限" };
  await refresh.tap();
  await phone.getByText(favoritesFailure.body, { exact: true }).waitFor();
  assert.equal(await save.count(), 0, "a failed read must hide stale actions");
  favoritesFailure = null;
  await refresh.tap();
  await folder.waitFor();
  assert.equal(await folder.textContent(), "资料");
  const remove = phone.getByRole("button", { name: "取消收藏 旧网页", exact: true });
  await folder.tap();
  await remove.tap();
  await remove.waitFor({ state: "detached" });
  assert.deepEqual(await folder.allTextContents(), ["资料"], "removing another bookmark keeps the selected folder");
  assert.equal(await folder.getAttribute("aria-expanded"), "false");

  const loseReply = async () => {
    favoritesFailure = { status: 502 };
    await save.tap();
    await phone.getByText("保存结果待确认，请刷新收藏夹。", { exact: true }).waitFor();
    assert.equal(await save.count(), 0, "a lost reply requires a refresh before retrying");
    favoritesFailure = null;
  };
  await loseReply();
  await refresh.tap();
  await folder.waitFor();
  assert.equal(await folder.textContent(), "资料");
  await folder.tap();
  await folder.tap();
  await save.tap();
  await saved.waitFor();
  const bookmark = { action: "save", title: frame.title, url: frame.url, folder_id: "reference" };
  assert.deepEqual(writes, [bookmark, { action: "delete", id: "old" }, bookmark, bookmark], "one write per tap, including manual retries");
  await phone.screenshot({ path: join(output, `${engine}-saved-favorite.png`) });

  await saved.tap();
  await add.tap();
  await loseReply();
  favorites.items.push({ id: "confirmed", ...writes.at(-1) });
  const attempts = writes.length;
  await refresh.tap();
  await saved.waitFor();
  assert.equal(writes.length, attempts, "a confirmed bookmark must not be sent again");
  await saved.tap();
  await add.waitFor();
  assert.deepEqual(errors, []);
  console.log(`${engine}: floating layout, keyboard selection, Escape, focus restoration and session/favorite mutations passed.`);
} finally {
  await browser.close();
}
