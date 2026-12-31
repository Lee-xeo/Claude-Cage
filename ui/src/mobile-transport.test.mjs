import test from "node:test";
import assert from "node:assert/strict";

globalThis.location = { pathname: "/" };

const { request, browserRequest, accessDenied } = await import("./mobile-cli/transport.mjs");

test("phone history distinguishes an outdated guest from a missing host route", async t => {
  const guest = "当前客机暂不支持浏览历史，请在电脑上更新环境。";
  const host = "这台电脑尚不支持浏览历史，请更新电脑端 Cage。";
  let reply;
  t.mock.method(globalThis, "fetch", async () => reply);
  for (const [status, body, message] of [
    [404, guest, guest],
    [404, "404 page not found", host],
    [405, "Method Not Allowed", host],
    [502, "客机返回的浏览历史无效", "客机返回的浏览历史无效"],
  ]) {
    reply = new Response(body + "\n", { status });
    await assert.rejects(browserRequest("/history", { body: { mode: "list" } }), { status, message });
  }
  reply = new Response("Not found", { status: 404 });
  await assert.rejects(browserRequest("/favorites"), { status: 404, message: "Not found" });
});

test("mobile transport preserves actionable 423 account guidance and normalizes generic lock", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(
      "当前电脑处于免密码本机工作区，暂不支持手机访问。请在电脑的「设置 → 账户」设置账户密码（并可开启「记住登录」），然后点击重新读取。\n",
      { status: 423, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Cage-Recovery": "desktop-account-mobile-access" } },
    );
    await assert.rejects(
      () => request("/projects"),
      error => {
        assert.equal(error.status, 423);
        assert.equal(accessDenied(error), true);
        assert.equal(error.recovery, "desktop-account-mobile-access");
        assert.match(error.message, /免密码本机工作区/);
        return true;
      },
    );

    globalThis.fetch = async () => new Response(
      "Cage 已锁定，请先登录\n",
      { status: 423, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
    await assert.rejects(
      () => request("/projects"),
      error => {
        assert.equal(error.status, 423);
        assert.equal(error.recovery, "");
        assert.equal(error.message, "Cage 已锁定。请在电脑上解锁，再重新读取。");
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a failed mobile session submission reports the write operation, not a read", async () => {
  const originalFetch = globalThis.fetch;
  try {
    let method;
    globalThis.fetch = async (_path, options) => {
      method = options.method;
      throw new Error("connection lost");
    };
    await assert.rejects(() => request("/sessions/example/messages", {body:{text:"hello"}}),
      error => {
        assert.match(error.message, /提交会话操作失败/);
        assert.match(error.message, /核对结果再重试/);
        return true;
      });
    assert.equal(method, "POST");
    globalThis.fetch = async () => new Response("", {status:503});
    await assert.rejects(() => request("/sessions/example/messages"), /读取会话消息失败/);
    await assert.rejects(() => request("/sessions/example/messages", {body:{text:"hello"}}),
      error => {
        assert.equal(error.status, 503);
        assert.match(error.message, /提交会话操作失败/);
        return true;
      });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
