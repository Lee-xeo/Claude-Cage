// Run after node mobile/build-ui.mjs. No real device or paired computer is used.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";

const require = createRequire(import.meta.url);
const playwright = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_BROWSER || "webkit";
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const ru = {...read("../src/locales/ru.json"), ...read("../src/mobile-cli/ru.json")};
const browser = await playwright[engine].launch();
try {
  for (const language of ["zh-CN", "ru"]) await check(language);
} finally {
  await browser.close();
}

async function check(language) {
  const russian = language === "ru";
  const t = key => russian ? ru[key] : key;
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true,
    userAgent: russian ? "Test CageMobile/1 CageLocale/ru" : "CageMobile/1"});
  await serveMobileBuild(page);
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const id = "a6744768-5b44-4baf-9378-df5ec1b20f6b";
  const second = "f1b9acae-e7af-4072-9031-db7932664230";
  const session = {id, title: "已核对的会话", workspace: "/lib", generation: id, revision: 1,
    turns: [{id, text: "可见的会话内容", status: "completed"}]};
  const other = {id: second, title: "另一会话", workspace: "/first", generation: second, revision: 1,
    turns: [{id: second, text: "已切换项目", status: "completed"}]};
  const projects = [{name: "第一个项目", path: "/first"}, {name: "原项目", path: "/second", folders: ["/lib"]}];
  let inspections = 0, denied = false, reads = 0;
  let offline = false, granted = true, available = true;
  const invalid = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (denied) return route.fulfill({status: 423});
    if (path.endsWith("/projects")) return route.fulfill({json: {ready: true, projects: granted ? projects : projects.slice(1)}});
    if (path.endsWith("/sessions")) return offline
      ? route.fulfill({status: 502, contentType: "text/plain", body: "暂时无法读取会话"})
      : route.fulfill({json: {sessions: available ? [session, other] : [session]}});
    for (const target of [session, other]) {
      if (path.endsWith("/" + target.id) && req.method() === "GET") {
        reads++;
        return route.fulfill({json: target});
      }
      if (path.endsWith("/" + target.id + "/account") && req.postDataJSON().action === "inspect") {
        inspections++;
        return route.fulfill({json: {session: target, supported: false, candidates: []}});
      }
    }
    invalid.push(path);
    return route.fulfill({status: 404});
  });
  await page.clock.install();
  await page.addInitScript(value => {window.__cagePendingSession = value;}, id);
  const inspected = () => page.waitForResponse(response => response.url().endsWith("/account"));
  const firstInspection = inspected();
  await page.goto(phoneURL);
  await firstInspection;
  assert.equal(await page.evaluate(() => document.documentElement.lang), language);
  await page.getByText("可见的会话内容").waitFor();
  await page.waitForFunction(() => history.state?.cageCLI?.project === "/second");
  assert.equal(await page.evaluate(() => location.search), "");
  assert.ok(inspections > 0 && reads > 0);

  const visible = value => page.evaluate(show => {
    Object.defineProperty(document, "hidden", {configurable: true, value: !show});
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
  await visible(false);
  await page.clock.runFor(200);
  const prior = {reads, inspections};
  await page.clock.fastForward(30000);
  await page.clock.runFor(200);
  assert.deepEqual({reads, inspections}, prior, "hidden chat continued polling");

  await Promise.all([inspected(), visible(true)]);
  const tap = value => page.evaluate(detail => window.dispatchEvent(new CustomEvent("cage-open-session", {detail})), value);
  const drawer = page.getByRole("dialog", {name: t("工作区侧栏")});
  const retry = drawer.getByRole("alert").getByRole("button", {name:t("打开提醒中的会话")});
  const showDrawer = () => page.getByRole("button", {name: t("展开侧栏")}).click();
  const failedTap = async target => {
    offline = true;
    await tap(target);
    await retry.waitFor();
    offline = false;
  };
  await showDrawer();
  await drawer.waitFor();
  await failedTap(second);
  assert.equal(await page.evaluate(value =>
    JSON.stringify([history.state, sessionStorage, localStorage]).includes(value), second), false);
  await retry.click();
  await page.getByText("已切换项目").waitFor();
  assert.equal(await page.evaluate(() => history.state.cageCLI.project), "/first");
  await drawer.waitFor({state: "hidden"});
  // A background catalog refresh must not perform an old tap on its own.
  await failedTap(id);
  const refreshed = page.waitForResponse(response => response.url().endsWith("/sessions") && response.ok());
  await page.clock.fastForward(5500);
  await refreshed;
  await page.clock.runFor(250);
  assert.equal(await page.evaluate(() => history.state.cageCLI.session), second);
  assert.equal(await retry.textContent(), t("打开提醒中的会话"));
  // A new native tap replaces the failed one, even for the same target.
  await tap(id);
  await page.getByText("可见的会话内容").waitFor();
  await drawer.waitFor({state: "hidden"});
  await failedTap(second);
  await tap(id);
  await drawer.waitFor({state: "hidden"});
  assert.equal(await page.evaluate(() => history.state.cageCLI.session), id);

  // Leaving and returning to the same page must not revive the old target.
  await failedTap(second);
  await visible(false);
  await retry.waitFor({state:"hidden"});
  await Promise.all([inspected(), visible(true)]);
  // A retry that was already in flight must also be discarded on page exit.
  await failedTap(second);
  const sessionsURL = "**/api/mobile/cli/sessions";
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(sessionsURL, async route => {
    await held;
    await route.fulfill({json: {sessions:[session, other]}});
  }, {times:1});
  const response = page.waitForResponse(sessionsURL);
  await Promise.all([page.waitForRequest(sessionsURL), retry.click()]);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  release();
  await response;
  await page.clock.runFor(250);
  assert.equal(await page.evaluate(() => history.state.cageCLI.session), id);
  await failedTap(second);
  await drawer.getByRole("button", {name:"另一会话", exact:true}).click();
  await page.getByText("已切换项目").waitFor();
  await drawer.waitFor({state:"hidden"});
  await showDrawer();
  assert.equal(await retry.count(), 0);
  await failedTap(id);
  await page.goBack();
  await page.getByText("可见的会话内容").waitFor();
  await drawer.waitFor({state:"hidden"});
  await showDrawer();
  assert.equal(await retry.count(), 0);

  const unavailable = drawer.getByText(t("提醒中的会话已不可用，请重新选择。"));
  await failedTap(second);
  available = false;
  await retry.click();
  await unavailable.waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await page.evaluate(() => history.state.cageCLI.session), id);
  available = true;
  await failedTap(second);
  granted = false;
  await retry.click();
  await unavailable.waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await page.evaluate(() => history.state.cageCLI.session), id);
  await failedTap(second);
  denied = true;
  await retry.click();
  await page.getByText(t("Cage 已锁定。请在电脑上解锁，再重新读取。")).first().waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await page.getByText("可见的会话内容").count(), 0);
  assert.deepEqual(invalid, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(language, "Verified notification retry, navigation, grants, account lock and hidden chat polling");
}
