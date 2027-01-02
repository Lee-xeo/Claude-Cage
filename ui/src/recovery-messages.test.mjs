import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backendMessageKeys, localizeBackendMessage } from "./backend-message.mjs";
import { formatMessage } from "./message-catalog.mjs";
import { localizeOperationMessage } from "./operation-messages.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const runtime = read("../../internal/workbench/runtime.go");
const reset = read("../../internal/workbench/device_reset.go");
const restored = reset.match(/"([^"]*已回滚到原有环境：)%w"/)[1];
const prefixes = [
  runtime.match(/"(设置已保存，环境尚未恢复就绪[^"]+：)%w"/)[1],
  restored + reset.match(/"(重建新机失败：)%w"/)[1],
  restored + reset.match(/"(启动新容器失败：)%w"/)[1],
];
const browser = runtime.match(/errors\.New\("(环境已启动，但浏览器连接[^"]+)"\)/)[1];
const [reason, next] = read("../../internal/workbench/failure_message.go")
  .match(/"base vm setup did not complete"\}, "([^"]+)", "([^"]+)"/).slice(1);
const startup = `启动环境失败：${reason}。${next}`;

test("installation errors distinguish saved settings and a restored environment", () => {
  assert.ok(backendMessageKeys.includes(browser));
  for (const { id } of JSON.parse(read("../../internal/uilocale/languages.json")).slice(1)) {
    const catalog = JSON.parse(read(`./locales/${id}.json`));
    const tr = (key, ...args) => formatMessage(catalog[key] ?? key, ...args);
    assert.equal(localizeBackendMessage(browser, tr), catalog[browser]);
    for (const prefix of prefixes) {
      const key = prefix + "{0}";
      assert.ok(backendMessageKeys.includes(key), key);
      for (const detail of [browser, startup]) {
        const raw = prefix + detail;
        assert.equal(localizeBackendMessage(raw, formatMessage), raw);
        const text = localizeBackendMessage(raw, tr);
        assert.equal(text, tr(key, localizeBackendMessage(detail, tr)), id);
        assert.ok(text.includes(tr(detail === startup ? reason : browser)), id);
        if (id !== "zh-TW") assert.doesNotMatch(text, /\p{Script=Han}/u, id);
      }
    }
  }
});

test("the first boot drops 正在 from the current step, including after a rebuild", () => {
  const step = runtime.match(/Phase: "services", Label: "(正在启动本机环境)"/)[1];
  const action = step.slice("正在".length);
  const disk = read("../../internal/workbench/failure_message.go")
    .match(/"not enough space on the disk"\}, "([^"]+)", "([^"]+)"/).slice(1);
  const memory = [...runtime.matchAll(/return "((?:可用物理内存和 Windows |请关闭占用内存的应用，或)[^"]+)"/g)]
    .map(([, hint]) => ["虚拟机内存分配失败", hint]);
  assert.equal(memory.length, 2);
  for (const { id } of JSON.parse(read("../../internal/uilocale/languages.json")).slice(1)) {
    const catalog = JSON.parse(read(`./locales/${id}.json`));
    const tr = (key, ...args) => formatMessage(catalog[key] ?? key, ...args);
    for (const [cause, advice] of [[reason, next], disk, ...memory]) {
      const raw = prefixes[1] + `${action}失败：${cause}。${advice}`;
      const expected = tr("{0}失败：{1}。{2}", tr(action), tr(cause), tr(advice));
      assert.equal(localizeBackendMessage(raw, tr), tr(prefixes[1] + "{0}", expected), id);
      assert.equal(localizeBackendMessage(raw, formatMessage), raw);
    }
  }
});

test("setup and VM diagnostics preserve byte counts and translate only the complete controller message", () => {
  const lima = read("../../internal/cage/lima_path.go");
  const vm = read("../../internal/workbench/failure_vm.go");
  const path = lima.match(/LimaSocketPathReason\s*=\s*"([^"]+)"/)[1];
  const help = lima.match(/LimaSocketPathHelp\s*=\s*"([^"]+)"/)[1];
  const size = lima.match(/fmt.Errorf\("(%w（需要 [^"]+)"/)[1]
    .replace("%w", path).replace("%d", "121").replace("%d", "103").replace("%s", help);
  const pairs = [...vm.matchAll(/usererror.New\(action, "([^"]+)", "([^"]+)", err\)/g)];
  const failures = [[path, help], ...pairs.map(match => match.slice(1))];
  const fixed = [...runtime.matchAll(/errors.New\("(请从首次安装入口[^"]+)"/g),
    ...lima.matchAll(/errors.New\("(无法[^"]+)"/g)].map(([, text]) => text);
  assert.ok(fixed.length >= 5 && failures.length >= 4);
  for (const { id } of JSON.parse(read("../../internal/uilocale/languages.json")).slice(1)) {
    const catalog = JSON.parse(read(`./locales/${id}.json`));
    const tr = (key, ...args) => formatMessage(catalog[key] ?? key, ...args);
    const check = (raw, expected) => {
      assert.notEqual(expected, raw, id);
      for (const prefix of ["", ...prefixes]) {
        const input = prefix + raw;
        assert.equal(localizeBackendMessage(input, formatMessage), input);
        const result = localizeBackendMessage(input, tr);
        assert.equal(result, prefix ? tr(prefix + "{0}", expected) : expected, id);
        if (id !== "zh-TW") assert.doesNotMatch(result, /\p{Script=Han}/u);
      }
    };
    for (const text of fixed) check(text, tr(text));
    check(size, tr("Lima 虚拟机套接字路径过长（需要 {0} 字节，最多 {1} 字节）。{2}", "121", "103", tr(help)));
    for (const [cause, advice] of failures) {
      for (const action of ["启动环境", "启动本机环境"]) {
        check(`${action}失败：${cause}。${advice}`, tr("{0}失败：{1}。{2}", tr(action), tr(cause), tr(advice)));
      }
    }
    for (const text of [size + " (external)", size.replace("121", "-1"), size.replace(help, "unknown")]) {
      assert.equal(localizeBackendMessage(text, tr), text);
      assert.equal(localizeBackendMessage(prefixes[0] + text, tr), prefixes[0] + text);
    }
  }
});

test("only complete startup diagnostics can carry a code or an exit status", () => {
  const ru = JSON.parse(read("./locales/ru.json"));
  const tr = (key, ...args) => formatMessage(ru[key] ?? key, ...args);
  const [, code, cause, advice] = read("../../internal/workbench/failure_vm.go")
    .match(/usererror.Coded\("(share\.unmounted)", action, "([^"]+)", "([^"]+)"/);
  const coded = `启动环境失败：${cause}。${advice}（代码 ${code}）`;
  const exit = "启动环境失败：程序提前结束（退出码 137），未返回可识别的原因。打开“操作详情”查看最后的错误；仍无法判断时，在设置中导出诊断包，并附上出错时正在执行的操作。";
  for (const detail of [coded, exit]) {
    const text = localizeBackendMessage(prefixes[0] + detail, tr);
    assert.equal(text, tr(prefixes[0] + "{0}", localizeBackendMessage(detail, tr)));
    assert.ok(text.includes(detail === coded ? code : "137"));
  }
  for (const detail of [coded.replace(code, "other.code"), coded.replace(cause, "external"),
    exit.replace("137", "137x"), exit + " отказано", startup.replace(reason, "虚拟机内存分配失败"),
    startup.replace("启动环境", "外部操作"), startup.replace("启动环境", "启动本机环境") + "；未能完整回滚，已保留旧环境归档 id"]) {
    const raw = prefixes[0] + detail;
    assert.equal(localizeBackendMessage(raw, tr), raw);
  }
});

test("recovery accepts only matching controller reasons and advice", () => {
  const ru = JSON.parse(read("./locales/ru.json"));
  const tr = (key, ...args) => formatMessage(ru[key] ?? key, ...args);
  const source = read("../../internal/workbench/failure_message.go");
  const rules = [...source.matchAll(/\{\[\]string\{[^\n]+\}, "([^"]+)", "([^"]+)"\},/g)];
  const workspace = [...read("../../internal/desktopclient/workspace.go").matchAll(/return "", errors.New\("([^"]+)"\)/g)];
  assert.ok(rules.length && workspace.length);
  const prefix = prefixes[0];
  const check = detail => {
    const expected = localizeBackendMessage(detail, tr);
    assert.doesNotMatch(expected, /\p{Script=Han}/u);
    assert.equal(localizeBackendMessage(prefix + detail, tr), tr(prefix + "{0}", expected));
    for (const suffix of [" extra", "（代码 share.unmounted）", "；未能完整回滚，已保留旧环境归档 id"]) {
      const raw = prefix + detail + suffix;
      assert.equal(localizeBackendMessage(raw, tr), raw);
    }
  };
  for (const [, detail] of workspace) check(detail);
  for (const [, cause, advice] of rules) {
    check(`启动环境失败：${cause}。${advice}`);
    for (const [, , other] of rules) {
      if (other === advice) continue;
      const raw = prefix + `启动环境失败：${cause}。${other}`;
      assert.equal(localizeBackendMessage(raw, tr), raw);
    }
  }
});

test("unknown details, partial rollbacks and repeated prefixes do not become success messages", () => {
  const ru = JSON.parse(read("./locales/ru.json"));
  const tr = (key, ...args) => formatMessage(ru[key] ?? key, ...args);
  for (const prefix of prefixes) {
    for (const detail of ["", "{0}", "保存", "external {0} $&", browser + "；未能完整回滚，已保留旧环境归档 archive-id",
      startup + "（代码 environment.control.attach）", startup + " trailing text", prefix.repeat(2000) + browser]) {
      const message = prefix + detail;
      assert.equal(localizeBackendMessage(message, tr), message);
    }
  }
});

test("package diagnostics retain command output, the host code and unfamiliar suffixes", () => {
  const agent = read("../../internal/workbench/package_failure.go");
  const field = name => agent.match(new RegExp(name + '\\s*=\\s*"([^"]+)"'))[1];
  const code = field("aptLockBusyCode");
  const tail = "E: lock held by process 123 | {0} $&；启动环境";
  const evidence = "失败命令：apt-get update；错误输出末尾：" + tail;
  const detail = `启动环境失败：${field("aptLockBusyReason")}。${evidence}。${field("aptLockBusyNext")}（代码 ${code}）`;
  const ru = JSON.parse(read("./locales/ru.json"));
  const tr = (key, ...args) => formatMessage(ru[key] ?? key, ...args);
  const operation = localizeOperationMessage(detail, tr, localizeBackendMessage);
  for (const prefix of prefixes) {
    const raw = prefix + detail;
    const result = localizeBackendMessage(raw, tr);
    assert.equal(result, operation && operation !== detail ? tr(prefix + "{0}", operation) : raw);
    for (const part of ["apt-get update", tail, code]) assert.ok(result.includes(part));
    for (const unknown of [
      raw.replace(code, "package.other"), raw + " (external)",
      prefix + detail.replace("启动环境失败", "外部操作失败"),
    ]) {
      assert.equal(localizeBackendMessage(unknown, tr), unknown);
    }
  }
});
