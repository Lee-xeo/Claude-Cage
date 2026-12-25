import { randomUUID } from "node:crypto";

// The built-in editor's integrated terminal (#1834) runs as cage, without
// this display or a clipboard, so a program in it cannot read a pasted image.
// The host saves the image where that terminal can read it; this module only
// names the focused terminal and pastes the quoted path into the same xterm.
export const editorOrigin = "http://127.0.0.1:18080";
const token = /^[a-f0-9]{32}$/;

export function isEditorOrigin(url) {
  try { return new URL(url).origin === editorOrigin; } catch { return false; }
}

// Evaluated in the page's isolated sandbox. It reads the DOM, not page script.
const focusedTerminal = `(() => {
  const field = document.activeElement;
  return location.origin === ${JSON.stringify(editorOrigin)} && field?.localName === "textarea" &&
    field.classList.contains("xterm-helper-textarea") ? field : null;
})()`;

// The page only names its terminals, and only weakly: a closed terminal or a
// navigation takes its name along. Pending pastes are kept in this process.
export function terminalCheck(name) {
  return `(() => {
  const field = ${focusedTerminal};
  if (!field) return "";
  const names = globalThis.editorTerminalNames ??= new WeakMap();
  if (!names.has(field)) names.set(field, ${JSON.stringify(name)});
  return names.get(field);
})()`;
}

// xterm reads text/plain from a paste event and honours bracketed paste.
export function terminalPaste(name, text) {
  return `(() => {
  const field = ${focusedTerminal};
  if (!field || globalThis.editorTerminalNames?.get(field) !== ${JSON.stringify(name)}) return false;
  const data = new DataTransfer();
  data.setData("text/plain", ${JSON.stringify(text)});
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  return true;
})()`;
}

// Pastes are prepared before they queue for delivery, so several can wait for
// one terminal. Each has its own handle. A paste or a cancel takes only that
// handle, once; a host that went away leaves it to expire.
export const pasteLifetime = 5 * 60 * 1000, pasteLimit = 64;
const pending = new Map();

// A request for another tab or field leaves the binding to its owner.
function take({ terminal, id, context }) {
  const held = pending.get(terminal);
  if (!held || held.id !== id || held.context !== context) return;
  pending.delete(terminal);
  return held;
}

// check: a handle for the editor terminal focused in the bound field, or "".
// paste: the text goes only to that terminal while it keeps the focus.
// cancel: releases a handle that will not be pasted. It never reads the page.
export async function editorTerminal(input, { active, url, field, evaluate, handle = () => randomUUID().replaceAll("-", ""), now = () => performance.now() }) {
  for (const [key, held] of pending) if (held.expires <= now()) pending.delete(key);
  if (input.mode === "cancel") {
    take(input);
    return { ok: true };
  }
  const bound = async () => {
    if (input.id !== active || !isEditorOrigin(url) || !token.test(input.context || "")) return false;
    const current = await field();
    return current.available === true && current.context === input.context;
  };
  if (input.mode === "check") {
    if (!(await bound())) return { terminal: "" };
    const terminal = handle(), name = await evaluate(terminalCheck(terminal));
    if (!token.test(name || "")) return { terminal: "" };
    // Refuse the new paste; the ones already waiting keep their terminals.
    if (pending.size >= pasteLimit) return { terminal: "", busy: true };
    pending.set(terminal, { id: input.id, context: input.context, name, expires: now() + pasteLifetime });
    return { terminal };
  }
  if (input.mode !== "paste" || !token.test(input.terminal || "") || typeof input.text !== "string" ||
      !input.text || Buffer.byteLength(input.text) > 8192 || /[\r\n\0]/.test(input.text))
    throw new Error("Input target or text is invalid");
  // Taken before the first await, so no outcome allows a second delivery.
  const held = take(input);
  if (!held || !(await bound()) || (await evaluate(terminalPaste(held.name, input.text))) !== true)
    throw new Error("Input target changed");
  return { ok: true };
}
