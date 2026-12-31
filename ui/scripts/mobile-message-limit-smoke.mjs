// Isolate the phone composer, queue and lost-receipt recovery from a real host.
import assert from "node:assert/strict";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwright = require(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const browser = await playwright[process.env.CAGE_TEST_BROWSER || "webkit"].launch();
try {
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, userAgent: "CageMobile/1"});
  page.setDefaultTimeout(5000);
  const errors = [], sent = [];
  page.on("pageerror", error => errors.push(error.message));
  const id = "a6744768-5b44-4baf-9378-df5ec1b20f6b";
  const session = {id, title: "消息测试", workspace: "/work", generation: id, revision: 1, can_send: true, turns: []};
  await serveMobileBuild(page);
  await page.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/projects")) return route.fulfill({json: {ready: true, projects: [{name: "项目", path: "/work"}]}});
    if (path.endsWith("/sessions")) return route.fulfill({json: {sessions: [session]}});
    if (path.endsWith("/" + id) && req.method() === "GET") return route.fulfill({json: session});
    if (path.endsWith("/" + id + "/account")) return route.fulfill({json: {session, supported: false, candidates: []}});
    if (path.endsWith("/" + id + "/messages") && req.method() === "POST") {
      const {request_id, text} = req.postDataJSON();
      sent.push(text);
      if (Buffer.byteLength(text) > 32 * 1024) {
        return route.fulfill({status: sent.length === 1 ? 502 : 400, contentType: "text/plain", body: "需要有效的发送编号和 32 KiB 以内的消息"});
      }
      session.revision++;
      session.turns.push({id: request_id, prompt: text, text: "主机已收到", status: "running"});
      return route.fulfill({status: 502}); // The read after a lost receipt must acknowledge the original turn.
    }
    errors.push(path);
    return route.fulfill({status: 404});
  });
  await page.addInitScript(value => { window.__cagePendingSession = value; }, id);
  await page.goto(phoneURL);
  const input = page.getByRole("textbox", {name: "消息"});
  const fill = async text => { await input.click(); await input.fill(text); };
  const button = name => page.getByRole("button", {name, exact: true});
  const warning = page.getByRole("alert").filter({hasText: "32 KiB"});
  const queued = page.getByRole("article", {name: "排队待发消息"});
  const limit = "界".repeat(10921) + "\n\tabc";
  assert.equal(Buffer.byteLength(limit), 32 * 1024);
  const over = limit + "c";
  await page.getByText("发送第一条消息").waitFor();
  await fill(over);
  await input.press("Control+Enter");
  await warning.waitFor();
  assert.equal(sent.length, 0, "oversized message entered delivery recovery");
  assert.ok(await button("发送").isDisabled());
  assert.ok(await input.inputValue() === over);

  await fill(" " + limit + " ");
  await warning.waitFor({state: "hidden"});
  await button("发送").click();
  await page.getByText("主机已收到").waitFor();
  assert.equal(sent.length, 1);
  assert.equal(sent[0], limit);

  await fill("接下来");
  await button("加入待发队列").click();
  await queued.getByText("接下来").waitFor();
  await fill(over);
  await warning.waitFor();
  assert.ok(await button("加入待发队列").isDisabled());
  await input.press("Control+Enter");
  assert.equal(await queued.count(), 1);
  await button("取消排队消息").click();
  assert.equal(await queued.count(), 0);
  assert.ok(await input.inputValue() === over);
  assert.equal(sent.length, 1);
  assert.deepEqual(errors, []);
  console.log("Verified the UTF-8 message limit, queue cancellation and lost-receipt acknowledgement");
} finally {
  await browser.close();
}
