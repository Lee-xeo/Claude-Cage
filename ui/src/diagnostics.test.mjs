import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { formatMessage } from "./message-catalog.mjs";
import { httpErrorMessage, nativeFailureMessage } from "./error-message.mjs";
import { diagnosticSummary } from "./diagnostics.mjs";

test("reports retry after local controller failure, bound payloads, and omit arbitrary objects", async (t) => {
  const saved = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  t.after(() => Object.assign(globalThis, saved));
  const attempts = [];
  let retry;
  let online = false;
  globalThis.setTimeout = (fn) => { retry = fn; return { unref() {} }; };
  globalThis.clearTimeout = () => {};
  globalThis.fetch = async (path, options) => {
    assert.equal(path, "/api/diagnostics/events");
    attempts.push(JSON.parse(options.body));
    if (!online) throw new Error("controller offline");
    return { ok: true };
  };
  const { reportDiagnostic } = await import("./diagnostics.mjs?report-test");
  reportDiagnostic("frontend", new Error("failure " + "x".repeat(20_000)));
  await Promise.resolve(); await Promise.resolve();
  assert.ok(retry, "failed reports were lost");
  assert.ok(attempts[0].message.length <= 4096);
  online = true;
  await retry();
  reportDiagnostic("frontend", { password: "never-serialize-objects" });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].message, attempts[1].message);
  assert.ok(!attempts[2].message.includes("never-serialize-objects"));
  for (let n = 0; n < 50; n++) reportDiagnostic("frontend", "repeated");
  for (let n = 0; n < 30; n++) await Promise.resolve();
  assert.equal(attempts.length, 21, "client rate limit must bound accepted events to 20 per minute");
});

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const languages = JSON.parse(read("../../internal/uilocale/languages.json"));
function translator(id) {
  const catalog = id === "zh-CN" ? {} : JSON.parse(read(`./locales/${id}.json`));
  return (key, ...args) => {
    if (id !== "zh-CN") assert.ok(catalog[key]?.trim(), `${id} missing ${key}`);
    const text = formatMessage(catalog[key] ?? key, ...args);
    if (!id.startsWith("zh-")) assert.doesNotMatch(text, /\p{Script=Han}/u, id);
    return text;
  };
}

test("diagnostic settings format complete local and server summaries in the active language", () => {
  const info = { bytes: 1572864, files: 1 };
  assert.equal(diagnosticSummary({}, false, "ru", translator("ru")), "");
  assert.equal(diagnosticSummary({ bytes: 0, files: 0 }, false, "ru", translator("ru")), "Локальные журналы · 0,0\u00a0MiB · Файлов: 0");
  assert.equal(diagnosticSummary(info, false, "zh-CN", translator("zh-CN")), "本机日志 1.5 MiB · 1 个文件");
  assert.equal(diagnosticSummary(info, true, "ru", translator("ru")), "Журналы сервера · 1,5\u00a0MiB · Файлов: 1");
  for (const { id } of languages) {
    const tr = translator(id);
    for (const files of [0, 1, 2, 5, 11, 21, 1000]) {
      const summaries = [false, true].map(remote => diagnosticSummary({ ...info, files }, remote, id, tr));
      assert.notEqual(summaries[0], summaries[1], id);
      for (const text of summaries) {
        assert.ok(text.includes((1.5).toLocaleString(id)), id);
        assert.ok(text.includes(files.toLocaleString(id)), id);
        assert.doesNotMatch(text, /\{\d+\}|файл\(ов\)/u);
      }
    }
  }
});

test("diagnostic errors from the controller and native exporters have translations", () => {
  // Read the emitted literals so new errors cannot silently bypass UI catalog checks.
  const messages = file => [...read("../../internal/" + file).matchAll(/(?:errors\.New\(|http\.Error\(w,\s*)"([^"]*\p{Script=Han}[^"]*)"/gu)]
    .map(match => match[1]);
  const controller = messages("workbench/diagnostics.go");
  const native = new Set([
    ...messages("desktopclient/diagnostic_export.go"),
    ...messages("desktopclient/diagnostic_files.go"),
    "请先完成当前文件窗口", "请先完成当前文件窗口。",
  ]);
  assert.ok(controller.includes("正在导出另一份诊断包，请稍候"));
  assert.ok(native.has("诊断包导出未完成，请重新打开 Cage 后重试"));
  assert.ok(native.has("无法读取完整诊断包"));
  for (const { id } of languages) {
    const tr = translator(id);
    for (const key of controller) {
      const status = key === "正在导出另一份诊断包，请稍候" ? 409 : 400;
      const path = key.startsWith("无法读取") ? "/diagnostics" : "/diagnostics/export";
      assert.equal(httpErrorMessage(path, status, key + "\n", "text/plain", "GET", tr), tr(key), id);
    }
    for (const key of native) assert.equal(nativeFailureMessage("exportDiagnostics", key, tr), tr(key), id);
  }
});
