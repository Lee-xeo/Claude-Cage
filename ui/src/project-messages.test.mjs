import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backendMessageKeys, localizeBackendMessage } from "./backend-message.mjs";
import { httpErrorMessage } from "./error-message.mjs";
import { formatMessage } from "./message-catalog.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const languages = JSON.parse(read("../../internal/uilocale/languages.json"));
const go = name => read("../../internal/" + name + ".go");
const details = [
  ["desktopclient/workspace", '"项目目录无法访问：" + reason.Error()', "项目目录无法访问：{0}"],
  ["workbench/projects", '"无法验证项目目录的读写权限：%w"', "无法验证项目目录的读写权限：{0}"],
  ["workbench/projects", '"项目已连接，但未能保存项目记录：" + err.Error()', "项目已连接，但未能保存项目记录：{0}"],
  ["workbench/project_groups", '"文件夹已绑定到项目“"+group.Name+"”，请先从该项目解绑"', "文件夹已绑定到项目“{0}”，请先从该项目解绑"],
];

function projectMessages() {
  const keys = new Set();
  for (const name of [
    "desktopclient/workspace", "desktopclient/storage_paths", "workbench/projects",
    "workbench/project_groups", "workbench/project_directories", "workbench/project_remove",
  ]) {
    // Direct errors from selection, validation, opening, refreshing or removing a folder.
    for (const [, value] of go(name).matchAll(/(?:errors\.New\(|http\.Error\(w,\s*)"([^"\n]+)"\s*[,)]/g)) {
      if (/\p{Script=Han}/u.test(value)) keys.add(value);
    }
  }
  for (const [file, fragment, key] of details) {
    assert.ok(go(file).includes(fragment), file + " no longer emits " + fragment);
    keys.add(key);
  }
  for (const [file, pattern] of [
    ["workbench/server", /projectError = "(当前本机项目[^"]+)"/],
    ["workbench/cloud_guest_share", /errClientMountGone = errors\.New\("([^"]+)"/],
    ["workbench/runtime", /projectShareError\{Recovery: "environment-restart", Message: "([^"]+)"/],
    ["workbench/transfer_mount", /projectShareError\{Recovery: "environment-restart", Message: "([^"]+)"/],
  ]) {
    const value = go(file).match(pattern)?.[1];
    assert.ok(value, file);
    keys.add(value);
  }
  return keys;
}

test("project errors match the Go sources and use the selected language across the HTTP bridge", () => {
  const keys = projectMessages();
  for (const key of keys) assert.ok(backendMessageKeys.includes(key), key);
  for (const { id } of languages) {
    const catalog = id === "zh-CN" ? {} : JSON.parse(read("./locales/" + id + ".json"));
    const tr = (key, ...args) => formatMessage(Object.hasOwn(catalog, key) ? catalog[key] : key, ...args);
    for (const key of keys) {
      if (id !== "zh-CN") {
        assert.ok(catalog[key]?.trim(), id + " " + key);
        if (id !== "zh-TW") assert.doesNotMatch(catalog[key], /\p{Script=Han}/u);
      }
      const detail = '设置 $& {0} ”，请先从该项目解绑 C:\\folder with spaces\\file';
      const raw = formatMessage(key, detail);
      const expected = tr(key, detail);
      assert.equal(localizeBackendMessage(raw, tr), expected);
      assert.equal(httpErrorMessage("/projects/open", 400, raw + "\n", "text/plain; charset=utf-8", "POST", tr), expected);
    }
  }
});

test("folder names and error details are never translated or substituted twice", () => {
  for (const [, , key] of details) {
    const tr = (text, ...values) => formatMessage(text === key ? "Описание ({0})" : text === "设置" ? "Настройки" : text, ...values);
    for (const value of ["设置", "项目目录不存在或无法访问", "$& {0} $1", "line 1\nline 2", "项目“测试”"]) {
      const raw = formatMessage(key, value);
      assert.equal(localizeBackendMessage(raw, tr), "Описание (" + value + ")");
      assert.equal(localizeBackendMessage(raw, formatMessage), raw);
      assert.equal(localizeBackendMessage("prefix " + raw, tr), "prefix " + raw);
    }
    const empty = formatMessage(key, "");
    assert.equal(localizeBackendMessage(empty, tr), empty);
  }
  const unknown = "文件夹已绑定到项目“设置”，其他情况";
  const tr = (key, ...values) => formatMessage(key.startsWith("文件夹已绑定到项目“{0}”") ? "Folder {0}" : key, ...values);
  assert.equal(localizeBackendMessage(unknown, tr), unknown);
});

test("project errors retain the response format, size and HTML checks", () => {
  const key = "项目目录无法访问：{0}";
  const tr = (text, ...args) => formatMessage(text === key ? "Reason ({0})" : text, ...args);
  const readError = (reason, type) => httpErrorMessage("/projects/open", 400, formatMessage(key, reason), type, "POST", tr);
  assert.equal(readError("sentinel", "text/plain"), "Reason (sentinel)");
  assert.doesNotMatch(readError("sentinel", "text/html"), /sentinel/);
  assert.doesNotMatch(readError("<html>sentinel", "text/plain"), /sentinel/);
  assert.doesNotMatch(readError("sentinel" + "0".repeat(2000), "text/plain"), /sentinel/);
});
