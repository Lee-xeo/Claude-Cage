import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { localizeBackendMessage } from "./backend-message.mjs";
import { formatMessage } from "./message-catalog.mjs";
import { quitStatusMessage, stopAndExit } from "./quit.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const languages = JSON.parse(read("../../internal/uilocale/languages.json")).map(({ id }) => {
  const catalog = id === "zh-CN" ? {} : JSON.parse(read(`./locales/${id}.json`));
  return { id, tr: (source, ...args) => formatMessage(catalog[source] ?? source, ...args) };
});
const runtime = read("../../internal/workbench/runtime.go");
const failures = read("../../internal/workbench/failure_message.go");
const jobs = read("../../internal/workbench/jobs.go");

test("a failed stop retains the original error but the open dialog follows the current language", async () => {
  const [, help] = failures.match(/const failureHelp = "([^"]+)"/);
  const [, run] = failures.match(/usererror\.Wrap\(action, err, "([^"]+)"\s*\+\s*failureHelp/);
  const [, job] = jobs.match(/usererror\.Display\(jobName\(m\.state\.Kind\), err, "([^"]+)"\s*\+\s*failureHelp/);
  const cases = [
    runtime.match(/usererror\.New\("停止环境", "([^"]+)", "([^"]+)"/).slice(1),
    failures.match(/"is still running, or lima cannot say"\}, "([^"]+)", "([^"]+)"/).slice(1),
    ["等待响应超时", run + help],
    ["未能取得可识别的错误原因", job + help],
  ];
  for (const [reason, advice] of cases) {
    const error = "停止环境失败：" + reason + "。" + advice;
    const status = { vm_running: true, job: { id: "stop-1", kind: "stop", running: false, error } };
    const stop = stopAndExit({
      stop: async () => ({ id: status.job.id }),
      readStatus: async () => status,
      exit: () => assert.fail("failed stop must not quit the desktop"),
      isCancelled: () => false,
      onStatus: () => {},
    });
    await assert.rejects(stop, { message: error });
    const quitting = Object.freeze({ error });
    for (const { id, tr } of languages) {
      const shown = quitStatusMessage(quitting, false, tr);
      assert.equal(quitStatusMessage(quitting, true, tr), shown, id);
      assert.equal(quitStatusMessage({ error, desktopOnly: true }, false, tr), error, id);
      if (id === "zh-CN") assert.equal(shown, error);
      else {
        assert.notEqual(tr(reason), reason, id);
        assert.notEqual(tr(advice), advice, id);
        assert.equal(shown, tr("{0}失败：{1}。{2}", tr("停止环境"), tr(reason), tr(advice)), id);
        if (id !== "zh-TW") assert.doesNotMatch(shown, /\p{Script=Han}/u, id);
      }
    }
    assert.equal(status.job.error, error);
  }
});

test("unknown errors keep their spacing and desktop-only failures stay native", () => {
  const error = "   E_IO C:\\test folder\\file.log (code 17)  ";
  for (const { tr } of languages) {
    assert.equal(quitStatusMessage({ error }, false, tr), error);
    assert.equal(quitStatusMessage({ error, desktopOnly: true }, true, tr), error);
  }
});

test("normal progress includes Go punctuation and the saved-settings prefix", () => {
  const [, start] = runtime.match(/s\.setMessage\("(正在启动本机环境与共享文件[^"]*)"\)/);
  const [, stop] = runtime.match(/s\.setMessage\("(正在停止 Cage 环境[^"]*)"\)/);
  const [, prefix] = jobs.match(/message = "(设置已保存[^"]*)" \+ message/);
  for (const { id, tr } of languages) {
    if (id === "zh-CN") {
      assert.equal(localizeBackendMessage(prefix + start, tr), prefix + start);
      continue;
    }
    for (const key of [start, stop, prefix + "{0}"]) assert.notEqual(tr(key), key, id);
    assert.equal(localizeBackendMessage(stop, tr), tr(stop), id);
    assert.equal(localizeBackendMessage(prefix + start, tr), tr(prefix + "{0}", tr(start)), id);
  }
});
