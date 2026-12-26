import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { editorTerminal, pasteLifetime, pasteLimit } from "./browser-editor-terminal.mjs";

// One page with an xterm and an ordinary textarea. Expressions run in a
// realm that persists between evaluations, as a BiDi sandbox does.
function page(origin = "http://127.0.0.1:18080") {
  const pasted = [];
  const element = (className) => ({
    localName: "textarea",
    classList: { contains: name => className.split(" ").includes(name) },
    dispatchEvent(event) {
      if (event.type === "paste") pasted.push({ field: this, text: event.clipboardData.getData("text/plain"), bubbles: event.bubbles });
      return true;
    },
  });
  const terminal = element("xterm-helper-textarea"), second = element("xterm-helper-textarea"), editor = element("inputarea");
  const document = { activeElement: terminal };
  class DataTransfer { #data = new Map(); setData(type, value) { this.#data.set(type, value); } getData(type) { return this.#data.get(type) ?? ""; } }
  class ClipboardEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } }
  const realm = vm.createContext({ document, location: { origin }, DataTransfer, ClipboardEvent });
  let field = { available: true, context: "c".repeat(32) };
  return {
    pasted, terminal, second, editor, document,
    focus: (next) => { document.activeElement = next; },
    setField: (next) => { field = next; },
    options: (overrides = {}) => ({
      active: "tab-1", url: origin + "/?folder=%2Fwork",
      field: async () => field,
      evaluate: async (expression) => vm.runInContext(expression, realm),
      handle: () => "a".repeat(32),
      ...overrides,
    }),
  };
}

const bound = { id: "tab-1", context: "c".repeat(32) };
const path = "'/home/cage/.local/share/workbench/attachments/image-1.png' ";

test("an image path is pasted into the focused editor terminal it was checked for (#1834)", async () => {
  const p = page();
  const { terminal } = await editorTerminal({ ...bound, mode: "check" }, p.options());
  assert.equal(terminal, "a".repeat(32));
  assert.deepEqual(await editorTerminal({ ...bound, mode: "paste", terminal, text: path }, p.options()), { ok: true });
  assert.deepEqual(p.pasted, [{ field: p.terminal, text: path, bubbles: true }]);
});

test("other editor fields, other pages and other tabs are not editor terminals", async () => {
  const p = page();
  p.focus(p.editor);
  assert.deepEqual(await editorTerminal({ ...bound, mode: "check" }, p.options()), { terminal: "" });
  const other = page("https://example.com");
  assert.deepEqual(await editorTerminal({ ...bound, mode: "check" }, other.options({ url: "https://example.com/" })), { terminal: "" });
  // A look-alike address does not share the editor's origin.
  const lookalike = page();
  assert.deepEqual(await editorTerminal({ ...bound, mode: "check" }, lookalike.options({ url: "http://127.0.0.1.example.com:18080/?folder=%2Fwork" })), { terminal: "" });
  assert.deepEqual(await editorTerminal({ ...bound, mode: "check" }, p.options({ active: "tab-2" })), { terminal: "" });
  assert.deepEqual(p.pasted, []);
});

test("the path is not pasted after focus or the bound field changed", async () => {
  for (const change of [
    p => p.focus(p.second),
    p => p.focus(p.editor),
    p => p.setField({ available: true, context: "d".repeat(32) }),
    p => p.setField({ available: false }),
  ]) {
    const p = page();
    const { terminal } = await editorTerminal({ ...bound, mode: "check" }, p.options());
    change(p);
    await assert.rejects(editorTerminal({ ...bound, mode: "paste", terminal, text: path }, p.options()), /Input target changed/);
    assert.deepEqual(p.pasted, []);
  }
});

test("a paste needs its own check and a single-line text", async () => {
  const p = page();
  await assert.rejects(editorTerminal({ ...bound, mode: "paste", terminal: "b".repeat(32), text: path }, p.options()), /Input target changed/);
  const { terminal } = await editorTerminal({ ...bound, mode: "check" }, p.options());
  await assert.rejects(editorTerminal({ ...bound, mode: "paste", terminal, text: "a\nrm -rf ~" }, p.options()), /invalid/);
  assert.deepEqual(await editorTerminal({ ...bound, mode: "paste", terminal, text: path }, p.options()), { ok: true });
  // A check is used once.
  await assert.rejects(editorTerminal({ ...bound, mode: "paste", terminal, text: path }, p.options()), /Input target changed/);
  assert.equal(p.pasted.length, 1);
});

// Several pastes with the handles the module issues itself.
function pastes(p, overrides = {}) {
  const run = (input, more) => editorTerminal({ ...bound, ...input }, p.options({ handle: undefined, ...overrides, ...more }));
  return {
    check: async () => (await run({ mode: "check" })).terminal,
    paste: (terminal, text, more) => run({ mode: "paste", terminal, text }, more),
    cancel: (terminal, input) => run({ mode: "cancel", terminal, ...input }),
  };
}

test("pastes prepared together each reach their terminal once, in any order", async () => {
  for (const reversed of [false, true]) {
    const p = page(), { check, paste } = pastes(p);
    const a = await check(), b = await check();
    assert.notEqual(a, b);
    const order = reversed ? [b, a] : [a, b];
    for (const terminal of order) assert.deepEqual(await paste(terminal, terminal), { ok: true });
    for (const terminal of order) await assert.rejects(paste(terminal, terminal), /Input target changed/);
    assert.deepEqual(p.pasted, order.map(text => ({ field: p.terminal, text, bubbles: true })));
  }
});

test("a cancelled paste is void and leaves the others alone", async () => {
  const p = page(), { check, paste, cancel } = pastes(p);
  const a = await check(), b = await check();
  // Only the tab and field that prepared a paste can cancel it.
  await cancel(b, { id: "tab-2" });
  await cancel(b, { context: "d".repeat(32) });
  // The cancel arrives after its tab lost the focus, and may be repeated.
  p.focus(p.editor);
  p.setField({ available: false });
  assert.deepEqual(await cancel(a), { ok: true });
  assert.deepEqual(await cancel(a), { ok: true });
  p.focus(p.terminal);
  p.setField({ available: true, context: bound.context });
  await assert.rejects(paste(a, path), /Input target changed/);
  assert.deepEqual(await paste(b, path), { ok: true });
  assert.deepEqual(await cancel(b), { ok: true });
  assert.equal(p.pasted.length, 1);
});

test("a paste is refused by another terminal and by another page", async () => {
  const p = page(), { check, paste } = pastes(p);
  const first = await check(), waiting = await check();
  p.focus(p.second);
  const second = await check();
  await assert.rejects(paste(first, path), /Input target changed/);
  assert.deepEqual(p.pasted, []);
  assert.deepEqual(await paste(second, path), { ok: true });
  // The refused paste is spent. The one still waiting has its own terminal.
  p.focus(p.terminal);
  await assert.rejects(paste(first, path), /Input target changed/);
  assert.deepEqual(await paste(waiting, path), { ok: true });
  assert.deepEqual(p.pasted.map(item => item.field), [p.second, p.terminal]);
  // A reload replaces the page, also under the same address and field.
  const old = await check(), reloaded = page();
  await assert.rejects(pastes(reloaded).paste(old, path), /Input target changed/);
  assert.deepEqual(reloaded.pasted, []);
});

test("a paste whose delivery failed is not repeated", async () => {
  const p = page(), { check, paste } = pastes(p);
  const terminal = await check();
  await assert.rejects(paste(terminal, path, { evaluate: async () => { throw new Error("timed out"); } }), /timed out/);
  await assert.rejects(paste(terminal, path), /Input target changed/);
  assert.deepEqual(p.pasted, []);
});

test("waiting pastes are bounded and expire without displacing each other", async () => {
  let time = 0;
  const p = page(), { check, paste, cancel } = pastes(p, { now: () => time });
  const waiting = [];
  for (let i = 0; i < pasteLimit; i++) waiting.push(await check());
  assert.deepEqual(await editorTerminal({ ...bound, mode: "check" }, p.options({ now: () => time })), { terminal: "", busy: true });
  assert.deepEqual(await paste(waiting[0], path), { ok: true });
  await cancel(waiting[1]);
  time = pasteLifetime - 1;
  const late = await check();
  assert.match(late, /^[a-f0-9]{32}$/);
  assert.deepEqual(await paste(waiting[2], path), { ok: true });
  time = pasteLifetime;
  await assert.rejects(paste(waiting[3], path), /Input target changed/);
  assert.deepEqual(await paste(late, path), { ok: true });
  assert.equal(p.pasted.length, 3);
});
