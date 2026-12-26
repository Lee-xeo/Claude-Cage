import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./image-transfer.js", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?;\n/gm, "")
  .replaceAll("export ", "");

function load(reply) {
  const requests = [];
  const api = async (path, body) => {
    requests.push({ path, body });
    return path === "/input/paste/start" ? reply : { ok: true };
  };
  const { prepareClipboardPaste } = vm.runInNewContext(source + "\n({ prepareClipboardPaste })", { api });
  return { prepareClipboardPaste, requests };
}

const handle = "a".repeat(32), context = "c".repeat(32);

test("an image goes to the editor terminal bound when its paste started (#1834)", async () => {
  for (const [terminal, expected] of [[handle, handle], ["", ""], [undefined, ""]]) {
    const { prepareClipboardPaste, requests } = load({ available: true, context, terminal });
    const prepared = prepareClipboardPaste("browser", "tab-1", { terminal: true });
    assert.equal(await prepared.terminal(), expected !== "");
    await prepared.send({ png: "image" });
    assert.equal(requests[0].body.terminal, true);
    const image = requests.find(request => request.path === "/input/image").body;
    assert.equal(image.handle, expected, "the host must not bind another terminal later");
    assert.equal(image.context, context);
  }
});

test("a confirmed terminal whose view changed receives nothing", async () => {
  let valid = true;
  const { prepareClipboardPaste, requests } = load({ available: true, context, terminal: handle });
  const prepared = prepareClipboardPaste("browser", "tab-1", { terminal: true, valid: () => valid });
  assert.equal(await prepared.terminal(), true);
  valid = false;
  await assert.rejects(prepared.send({ png: "image" }), /已切换/);
  assert.ok(!requests.some(request => request.path === "/input/image"));
});

test("every prepared paste releases its own terminal handle", async () => {
  const settled = () => new Promise(resolve => setImmediate(resolve));
  const cancels = requests => requests.filter(request => request.path === "/input/paste/cancel").map(({ body }) => [body.target, body.id, body.context, body.handle]);
  const reply = { available: true, context, terminal: handle };
  const { prepareClipboardPaste, requests } = load(reply);
  // Dropped before the start was answered: released once it is.
  const dropped = prepareClipboardPaste("browser", "tab-1", { terminal: true });
  dropped.dispose();
  dropped.dispose();
  await assert.rejects(dropped.send({ png: "image" }), /已切换/);
  await settled();
  assert.deepEqual(cancels(requests), [["browser", "tab-1", context, handle]]);
  assert.ok(!requests.some(request => request.path === "/input/image"));
  // Two pastes keep separate handles through delivery and release.
  requests.length = 0;
  const first = prepareClipboardPaste("browser", "tab-1", { terminal: true });
  await first.terminal();
  reply.terminal = "b".repeat(32);
  const second = prepareClipboardPaste("browser", "tab-1", { terminal: true });
  await first.send({ png: "one" });
  await second.send({ png: "two" });
  await settled();
  assert.deepEqual(requests.filter(request => request.path === "/input/image").map(({ body }) => [body.png, body.handle]), [["one", handle], ["two", "b".repeat(32)]]);
  assert.deepEqual(cancels(requests).map(cancel => cancel[3]), [handle, "b".repeat(32)]);
});

test("a busy editor terminal refuses an image without an ordinary paste, and still takes text", async () => {
  const { prepareClipboardPaste, requests } = load({ available: true, context, terminal: "", terminalBusy: true });
  const image = prepareClipboardPaste("browser", "tab-1", { terminal: true });
  // Resolving to false would let the shared clipboard send its shortcut.
  await assert.rejects(image.terminal(), /请稍后重试/);
  await assert.rejects(image.send({ png: "image" }), /请稍后重试/);
  assert.ok(!requests.some(request => request.path === "/input/image"));
  await prepareClipboardPaste("browser", "tab-1", { terminal: true }).send({ text: "text" });
  assert.equal(requests.find(request => request.path === "/input/text").body.text, "text");
});

test("an account desktop paste stays with its account from start to cancel", async () => {
  const account = "4295dfac4ad11cb5923ae09f";
  const { prepareClipboardPaste, requests } = load({ available: true, transfer: "transfer-1" });
  await prepareClipboardPaste("desktop", undefined, { desktop: account }).send({ png: "image" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(request => request.path), ["/input/paste/start", "/input/image", "/input/paste/cancel"]);
  assert.ok(requests.every(({ body }) => body.desktop === account && !("terminal" in body) && !("handle" in body)));
  assert.ok(requests.slice(1).every(({ body }) => body.transfer === "transfer-1"));
});

test("a paste that does not ask about a terminal carries no terminal binding", async () => {
  const { prepareClipboardPaste, requests } = load({ available: true, context, terminal: handle });
  const prepared = prepareClipboardPaste("desktop", "desktop");
  assert.equal(await prepared.terminal(), false);
  await prepared.send({ png: "image" });
  assert.equal(requests[0].body.terminal, undefined);
  assert.equal("handle" in requests.find(request => request.path === "/input/image").body, false);
});
