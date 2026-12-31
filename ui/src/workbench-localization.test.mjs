import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { backendMessageKeys, localizeBackendMessage } from "./backend-message.mjs";
import { cacheLocation, cacheTitle } from "./cache-messages.mjs";
import { httpErrorMessage } from "./error-message.mjs";
import { reportForSharing } from "./safety-state.mjs";
import { formatMessage } from "./message-catalog.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const languages = JSON.parse(read("../../internal/uilocale/languages.json"));
const locales = languages.map(({ id }) => {
  const catalog = id === "zh-CN" ? {} : JSON.parse(read(`./locales/${id}.json`));
  const tr = (key, ...args) => formatMessage(Object.hasOwn(catalog, key) ? catalog[key] : key, ...args);
  return { id, tr, catalog, render: value => localizeBackendMessage(value, tr) };
});

function checkLiterals(messages) {
  const registered = new Set(backendMessageKeys);
  for (const source of messages) {
    assert.ok(registered.has(source), `unregistered message: ${source}`);
    for (const { id, catalog, render } of locales) {
      if (id !== "zh-CN") assert.ok(catalog[source]?.trim(), `${id}: ${source}`);
      assert.equal(render(source), catalog[source] ?? source, id);
    }
  }
}

test("cache inventory, protected categories, results and HTTP errors use the active language", () => {
  const python = read("../../internal/workbench/cache_maintenance.py");
  const messages = [...python.matchAll(/(?:^    "[a-z_]+": "|self\.protected.*?\("|reason="|"(?:reason|notice)": ")([^"\n]*\p{Script=Han}[^"\n]*)"/gmu)]
    .map(match => match[1]).filter(value => value !== "未发现此缓存。"); // absent rows are hidden
  const go = read("../../internal/workbench/cache_maintenance.go");
  const errors = Array.from(go.matchAll(/(?:http\.Error\(w, |errors\.New\()"([^"]+)"/g), match => match[1]);
  assert.ok(messages.includes("已恢复缓存。") && messages.includes("全局账户配置"));
  assert.ok(errors.includes("恢复批次无效"));
  checkLiterals([...messages, ...errors]);
  for (const source of errors) {
    for (const { id, tr } of locales) {
      assert.equal(httpErrorMessage("/environment/cache/clean", 409, source + "\n", "text/plain", "POST", tr), tr(source), id);
    }
  }
});

test("cache titles and display paths translate only controller-generated text", () => {
  for (const { id, tr } of locales) {
    assert.equal(cacheTitle("Claude Code · 默认账户缓存", tr), tr("Claude Code · 默认账户缓存"), id);
    assert.equal(cacheTitle("Claude Code · 独立账户 17缓存", tr), tr("Claude Code · 独立账户 {0}缓存", 17), id);
    for (const leaf of ["Cache", "Code Cache", "GPUCache"]) {
      assert.equal(cacheTitle("浏览器 · " + leaf, tr), tr("浏览器") + " · " + leaf, id);
      assert.equal(cacheLocation("浏览器专用资料/" + leaf, tr), tr("浏览器专用资料/{0}", leaf), id);
      assert.equal(cacheLocation("~/项目/" + leaf, tr), "~/项目/" + leaf, id);
    }
    assert.equal(cacheTitle("Claude Code · 我的工作缓存", tr), "Claude Code · 我的工作缓存", id);
    assert.equal(cacheLocation("浏览器专用资料/我的项目", tr), "浏览器专用资料/我的项目", id);
  }
});

test("device checks translate controller messages and keep renderer, checksum and version values", () => {
  const go = read("../../internal/workbench/device_check.go");
  const messages = Array.from(go.matchAll(/(?:add\(|deviceCheckItem\{)[^\n]*?, "(\p{Script=Han}[^"]*|WebGL [^"]*|Canvas [^"]*)"\}?[})]/gu), match => match[1]);
  const errors = Array.from(go.matchAll(/(?:http\.Error\(w, |evidence := )"([^"]+)"/g), match => match[1]);
  assert.ok(messages.includes("已知颜色回读不符合预期。") && errors.includes("检测对象无效"));
  const hostLine = "检测到 /etc/hosts 含 host.lima.internal";
  checkLiterals([...messages.map(text => text === hostLine ? "检测到 /etc/hosts 含 {0}" : text), ...errors]);
  const examples = [
    "未观测到请求的 VirGL 渲染器：驱动报告未能确认所选 API：虚拟 GPU 驱动：Mesa 25.3",
    "所选软件后端与实际渲染器不一致：虚拟 GPU 驱动：Mesa 25.3",
    "已完成已知颜色回读，字体样本校验值为 01ab23cd；不要求不同设备必须产生不同值。",
    "已观测到 Claude Desktop 运行状态及版本 1.2.3-beta",
  ];
  for (const { id, render, tr } of locales) {
    const [driver, software, checksum, version] = examples.map(render);
    const gpu = tr("虚拟 GPU 驱动：{0}", "Mesa 25.3");
    assert.equal(driver, tr("未观测到请求的 VirGL 渲染器：{0}", tr("驱动报告未能确认所选 API：{0}", gpu)), id);
    assert.equal(software, tr("所选软件后端与实际渲染器不一致：{0}", gpu), id);
    assert.ok(checksum.includes("01ab23cd") && version.includes("1.2.3-beta"), id);
    if (id === "ru") assert.doesNotMatch([driver, software, checksum, version].join(" "), /\p{Script=Han}/u);
    assert.equal(render("实际值：浏览器"), tr("实际值：{0}", "浏览器"), id);
  }
});

test("device and policy reports preserve observations, field order and masked names", () => {
  const device = read("../../internal/workbench/device_check.go");
  const policy = read("../../internal/workbench/safety.go");
  if (device.includes('"power-environment"')) {
    assert.ok(device.includes('"电池状态：%s，AC 在线：%s"'));
    assert.ok(device.includes('"检测到 /etc/hosts 含 host.lima.internal"'));
    checkLiterals(["客机内部代理痕迹", "硬件与固件特征", "供电与电池环境",
      "DMI/磁盘无虚拟化特征，但 CPUID 仍暴露 hypervisor 标志"]);
  }
  if (policy.includes('"客机内检测到禁止的代理痕迹（"')) {
    assert.ok(policy.includes('"代理环境变量："') && policy.includes('"代理监听端口："'));
    checkLiterals(["停止环境并重新启动；禁止在客机内设置代理环境变量或监听代理端口"]);
  }
  for (const { id, tr, render } of locales) {
    for (const value of ["host.lima.internal", "[host]"]) {
      const shown = render("检测到 /etc/hosts 含 " + value);
      assert.equal(shown, tr("检测到 /etc/hosts 含 {0}", value), id);
      if (value === "[host]") assert.ok(!shown.includes("host.lima.internal"));
    }
    assert.equal(render("电池状态：Full，AC 在线：0"), tr("电池状态：{0}，AC 在线：{1}", "Full", "0"), id);
    assert.equal(render("检测到虚拟化特征：浏览器"), tr("检测到虚拟化特征：{0}", "浏览器"), id);
    for (const prefix of ["", "代理"]) {
      const name = prefix + "环境变量：";
      const port = prefix + "监听端口：";
      const names = tr(name + "{0}", "ONE, TWO");
      const ports = tr(port + "{0}", "1234, 5678");
      for (const [raw, translated] of [
        [name + "ONE, TWO", names], [port + "1234, 5678", ports],
        [name + "ONE, TWO；" + port + "1234, 5678", tr("{0}；{1}", names, ports)],
      ]) {
        const input = prefix ? "客机内检测到禁止的代理痕迹（" + raw + "）" : raw;
        const expected = prefix ? tr("客机内检测到禁止的代理痕迹（{0}）", translated) : translated;
        assert.equal(render(input), expected, id);
      }
    }
    for (const custom of ["环境变量：A；其他：B", "客机内检测到禁止的代理痕迹（自定义）", "检测到 /etc/hosts 含 example.org"]) {
      assert.equal(render(custom), custom, id);
    }
  }
});

test("terminal requests, account notices and quota failures keep numeric exit codes", () => {
  const service = read("../../internal/workbench/terminal_service.go");
  const accounts = read("../../internal/workbench/claude_accounts_usage.go") + read("../../internal/workbench/claude_accounts_discovery.go");
  // Named terminal errors are already covered by backend-message.test.mjs.
  const errors = [
    ...service.matchAll(/return [^\n]*?errors\.New\("([^"]+)"\)/g),
    ...accounts.matchAll(/errors\.New\("([^"]+)"\)/g),
  ].map(match => match[1]);
  const probes = [...service.matchAll(/message:\s+"([^"]+)"( \+ exitSuffix)?/g)];
  const suffix = service.match(/exitSuffix = fmt\.Sprintf\("([^"]+)"/)?.[1];
  assert.ok(errors.includes("Claude 账号身份无效") && probes.some(match => match[2]) && suffix);
  for (const { id, tr, catalog, render } of locales) {
    for (const source of [...errors, ...probes.map(match => match[1])]) {
      if (id !== "zh-CN") assert.ok(catalog[source]?.trim(), `${id}: ${source}`);
      assert.equal(httpErrorMessage("/terminals", 400, source, "text/plain", "POST", tr), tr(source), id);
    }
    for (const [, reason, coded] of probes) {
      if (coded) assert.equal(render(reason + suffix.replace("%d", "127")), tr("{0}（退出码 {1}）", tr(reason), 127), id);
    }
    assert.equal(render("我的项目（退出码 127）"), "我的项目（退出码 127）", id);
  }
});

test("package and manifest failures reach update hints in every interface language", () => {
  const sources = read("../../internal/appupdate/update.go") + read("../../internal/appupdate/catalog/catalog.go");
  const errors = [...sources.matchAll(/errors\.New\("([^"]+)"\)/g)].map(match => match[1]);
  // The Linux desktop opens the release page instead of calling the download operation.
  checkLiterals(errors.filter(value => !value.startsWith("Linux 版本使用系统安装包更新，请从发布页面")));
  assert.ok(errors.includes("发行包与校验清单的 SHA-256 不一致"));
});

test("safety checks present observations and remedies without assuming unknown checks passed", () => {
  const go = read("../../internal/workbench/safety.go");
  const checks = go.slice(go.indexOf('{"egress_policy", "环境外出站约束"}'), go.indexOf('ID: "language_suggestion"') + 400);
  const fields = [...checks.matchAll(/(?:Evidence: |Remedy: |(?:evidence|remedy|result, message) (?:=|:=) |set\("[^"]+", [^,]+, (?:[^,"\n]+, )?)"([^"]+)"/g)]
    .map(match => match[1]).filter(value => /\p{Script=Han}/u.test(value));
  assert.ok(fields.includes("尚未取得证据") && fields.includes("可在时区与语言设置中关闭自动，并手动选择"));
  const advice = fields.find(value => value.includes("en_US.UTF-8"));
  assert.ok(advice);
  // This evidence is assembled from a prefix and one or two dynamic fields.
  const prefix = "客机内检测到禁止的代理痕迹（";
  checkLiterals(fields.filter(value => value !== advice).map(value =>
    value === prefix ? prefix + "{0}）" : value));
  for (const { id, tr, render } of locales) {
    const template = advice.replace("en_US.UTF-8", "{0}");
    for (const name of ["en_US.UTF-8", "[host]"]) {
      assert.equal(render(advice.replace("en_US.UTF-8", name)), tr(template, name), id);
    }
  }
  const management = fields.find(value => value.startsWith("guest 到宿主"));
  const extra = checks.match(/evidence \+= "(；用户代理[^"]+)"/)?.[1];
  const counts = checks.match(/fmt\.Sprintf\("(客机公网 IPv6 [^"]+)"/)?.[1];
  assert.ok(management && extra && counts);
  for (const { id, tr, render } of locales) {
    assert.equal(render(management + extra), tr("{0}" + extra, tr(management)), id);
    assert.equal(render(counts.replace("%d", "0").replace("%d", "12")), tr(counts.replace("%d", "{0}").replace("%d", "{1}"), 0, 12), id);
    assert.equal(render("custom" + extra), "custom" + extra, id);
  }
});

test("safety progress and field comparisons keep quoted observations and signed offsets", () => {
  const go = read("../../internal/workbench/safety.go");
  const progress = [...go.matchAll(/s\.setMessage\("([^"]+)"\)/g)].map(match => match[1]);
  assert.ok(progress.includes("正在读取隔离浏览器的实际配置…"));
  checkLiterals(progress);

  const readings = [
    '配置的语言环境 "en_US.UTF-8" 未在客机中生成（locale -a 中没有 en_US.utf8）',
    '配置的语言环境 "en_US.UTF-8" 无法加载：ENOENT',
    'TZ 变量不一致（期望 "Europe/Madrid"，实际 "Etc/UTC"）',
    'LANG 不一致（期望 "en_US.UTF-8"，实际 ""）',
    'LC_ALL 不一致（期望 "en_US.UTF-8"，实际 "C"）',
    '系统时区文件的 UTC 偏移不一致（期望 +3600 秒，实际 -18000 秒）',
  ];
  const system = "系统读回结果与已应用配置不一致：" + readings.join("；");
  const browser = '时区不一致（期望 "UTC"，实际 "Europe/Madrid"）；语言不一致（期望 "fr-FR"，实际 "es"）；系统标识不一致（期望 Linux，实际 "MacIntel"）';
  const raw = '"example；项目\\"；{0}"';
  const tricky = '语言不一致（期望 "ru"，实际 ' + raw + '）';
  for (const { id, tr, render } of locales) {
    const details = render(system);
    if (id === "zh-CN") {
      assert.equal(details, system);
      assert.equal(render(browser), browser);
    }
    assert.ok(render(tricky).includes(raw), id);
    assert.equal(render("other；" + tricky), "other；" + tricky, id);
    assert.ok(details.includes(tr("系统读回结果与已应用配置不一致")), id);
    for (const sample of ["+3600", "-18000", "en_US.utf8", "ENOENT", '"Etc/UTC"', '""']) assert.ok(details.includes(sample), id + sample);
    const web = render(browser);
    assert.ok(web.includes("Linux") && web.includes("MacIntel") && web.includes('"fr-FR"'), id);
    if (!id.startsWith("zh-")) assert.doesNotMatch(details + web, /\p{Script=Han}/u, id);
  }
});

test("macOS handoff failures preserve the cause after adding the stop instruction", () => {
  const go = read("../../internal/workbench/control_lifecycle.go");
  const launcher = read("../../internal/desktopclient/desktop.go");
  const swift = read("../../desktop/Updates.swift");
  const reasons = [...go.matchAll(/handoff\w+\s+= "([^"]+。)"/g)].map(match => match[1]);
  const prompt = launcher.match(/message := "(请保存文件后确认停止环境[^"]+)"/)?.[1];
  const reasonLabel = launcher.match(/message \+= "([^"]+)" \+ reason/)?.[1];
  const advice = swift.match(/failure\(reason \+ "(。请在工作台[^"]+)"\)/)?.[1];
  assert.ok(reasons.length >= 7 && prompt && reasonLabel && advice);
  checkLiterals([...reasons, prompt]);
  for (const { id, tr, render } of locales) {
    for (const reason of [...reasons, "unrecognized detail · 浏览器"]) {
      const raw = prompt + reasonLabel + reason + advice;
      const expected = tr("{0}" + advice, tr("{0}" + reasonLabel + "{1}", tr(prompt), tr(reason)));
      assert.equal(render(raw), expected, id);
      if (id === "zh-CN") assert.equal(render(raw), raw);
    }
    assert.equal(render(prompt + advice), tr("{0}" + advice, tr(prompt)), id);
  }
});

test("native update diagnostics retain signature codes, filenames and rollback state", () => {
  const swift = read("../../desktop/Updates.swift");
  const windows = read("../../desktop/windows/AppUpdater.cs");
  const failed = [...swift.matchAll(/(?:CageUpdateError|failure)\("([^"\\]+)"\)/g), ...windows.matchAll(/throw new IOException\("([^"\\]+)"\)/g)]
    .map(match => match[1]).filter(value => /\p{Script=Han}/u.test(value));
  assert.ok(failed.includes("此更新需要更高版本的 macOS") && failed.includes("更新响应超过允许大小"));
  checkLiterals(failed);
  const examples = [
    ["当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 -67062），无法自动安装更新", ["-67062", "Apple", "macOS"]],
    ["安装验证失败，已恢复原应用：更新应用的 Apple 签名无效或发布者不匹配（Cage.app，状态码 -67050）", ["Cage.app", "-67050", "Apple"]],
    ["Windows 无法验证安装包签名（0x800B0109）；原应用已保留。请确认系统证书信任状态。", ["Windows", "0x800B0109"]],
    ["更新未完成，已恢复原应用：Windows 安装程序未完成安装（退出码 42）。安装目录中的 resources\\cage.exe 仍被占用。请退出 Cage 并停止环境；环境已停止时，请关闭正在使用此文件的其他程序后重试", ["42", "resources\\cage.exe"]],
  ];
  for (const { id, render } of locales) {
    for (const [source, tokens] of examples) {
      const localized = render(source);
      if (id === "zh-CN") assert.equal(localized, source);
      if (!id.startsWith("zh-")) assert.doesNotMatch(localized, /\p{Script=Han}/u, id);
      for (const value of tokens) assert.ok(localized.includes(value), id + " " + value);
    }
    const detail = "OS /fixtures/{0}/我的文件";
    assert.ok(render("更新未完成，原应用已保留：" + detail).includes(detail), id);
  }
});

test("DNS evidence works with and without a successful terminal IP lookup", () => {
  const go = read("../../internal/workbench/safety.go");
  const responses = Array.from(go.matchAll(/return prefix \+ "([^"]+)"/g), match => match[1]);
  assert.ok(responses.includes("DNS 检测通道没有返回响应"));
  checkLiterals(responses);
  for (const { id, tr, render } of locales) {
    for (const source of [...responses, "DNS 检测通道返回 HTTP 504"]) {
      const expected = source.endsWith("504") ? tr("DNS 检测通道返回 HTTP {0}", 504) : tr(source);
      assert.equal(render(source), expected, id);
      assert.equal(render("终端已取得出口 IP。" + source), tr("终端已取得出口 IP。{0}", expected), id);
    }
    const raw = "终端已取得出口 IP。user label";
    assert.equal(render(raw), raw, id);
  }
});

test("exit samples keep the source, HTTP status and fixed diagnostic reason separate", () => {
  const go = read("../../internal/workbench/exit_samples.go");
  const reasons = [...new Set(Array.from(go.matchAll(/return "([^"]+)"/g), match => match[1]).filter(x => !x.includes("（")))];
  assert.ok(reasons.includes("内部检测 TLS 握手失败"));
  checkLiterals(reasons);
  const sample = "出口采样不完整，无法确认配置范围（宿主：读取采样失败：等待响应超时。请重新检测。；虚拟机终端：检测通道返回 HTTP 503（内部检测 TLS 握手失败），未取得出口地址；浏览器：检测通道返回 HTTP 502，未取得出口地址）";
  for (const { id, render, tr } of locales) {
    for (const reason of reasons) {
      const source = "环境未能完成代理出口查询（检测通道 HTTP 503，" + reason + "），尚不能确认代理连接可用";
      assert.equal(render(source), tr("环境未能完成代理出口查询（检测通道 HTTP {0}，{1}），尚不能确认代理连接可用", 503, tr(reason)), id);
    }
    const noDetail = "环境未能完成代理出口查询（检测通道 HTTP 502），尚不能确认代理连接可用";
    assert.equal(render(noDetail), tr("环境未能完成代理出口查询（检测通道 HTTP {0}），尚不能确认代理连接可用", 502), id);
    const result = render(sample);
    if (id === "zh-CN") assert.equal(result, sample);
    if (id === "ru") assert.doesNotMatch(result, /\p{Script=Han}/u);
    for (const word of ["宿主", "虚拟机终端", "浏览器", "等待响应超时", "内部检测 TLS 握手失败", "503", "502"]) {
      assert.ok(result.includes(tr(word)), id + " " + word);
    }
    const unknown = "出口采样不完整，无法确认配置范围（宿主：new；unexpected：data）";
    assert.ok(render(unknown).includes("new；unexpected：data"));
    assert.equal(render("custom：检测通道返回 HTTP 503，未取得出口地址"), "custom：检测通道返回 HTTP 503，未取得出口地址");
  }
});

test("copied safety reports translate display fields without changing the report or its tokens", () => {
  const check = Object.freeze({
    id: "dns_transport", critical: true, state: "unknown", checked_at: "2026-03-19",
    title: "DNS 与解析约束", evidence: "终端已取得出口 IP。DNS 检测通道返回 HTTP 504",
    remedy: "检查 DNS 配置、代理连通性与环境组件",
  });
  const checks = Object.freeze([check, Object.freeze({ ...check, remedy: undefined })]);
  const report = Object.freeze({ policy: "test-v1", created_at: "2026-03-19", configuration: "hidden", checks });
  const source = reportForSharing(report);
  for (const { id, tr, render } of locales) {
    const shared = reportForSharing(report, render);
    assert.deepEqual(shared.checks[0], { ...check, title: tr(check.title), evidence: render(check.evidence), remedy: tr(check.remedy) }, id);
    assert.equal(shared.checks[1].remedy, undefined, id);
    assert.equal(shared.scope, tr(source.scope), id);
    assert.equal(shared.policy, report.policy, id);
    assert.ok(!JSON.stringify(shared).includes("hidden"), id);
    if (id === "zh-CN") assert.deepEqual(shared, source);
  }
  assert.deepEqual(reportForSharing(report), source);
});

test("report summaries preserve redactions, check states, multi-sentence evidence and next steps", () => {
  const go = read("../../internal/cage/safety.go");
  const failures = Array.from(go.matchAll(/fmt\.Errorf\("(联网检查[^"]+)"/g), match => match[1]);
  assert.equal(failures.length, 2);
  const titleMap = go.slice(go.indexOf("titles := map[string]string"));
  const titles = Array.from(titleMap.matchAll(/"([^\n"]*\p{Script=Han}[^\n"]*)"/gu), match => match[1]);
  assert.ok(titles.includes("DNS 解析"));
  const checks = read("../../internal/workbench/safety.go");
  const shared = checks.slice(checks.indexOf("func filesystemBoundaryFailure"), checks.indexOf("func shareUnmounted"));
  const messages = Array.from(shared.matchAll(/"(\p{Script=Han}[^"]+)"/gu), match => match[1]);
  assert.ok(messages.includes("宿主私有目录探针可读") && messages.includes("宿主私有目录探针未能确认不可读"));
  checkLiterals([...titles, ...messages]);
  // Captured from SafetyReport.Authorizes with synthetic reports.
  const source = [
    "联网检查未通过：宿主管理接口未通过。客机直接连通了链路本地元数据地址（[ip]）。停止环境并重新启动；不要开放宿主控制端口。外网保持关闭。",
    "联网检查未通过：系统时区与语言未通过。系统读回结果与已应用配置不一致：LANG 不一致（期望 \"[host]\"，实际 \"[host]\"）。确认配置的语言环境是客机 glibc 支持的名称（如 [host]），重新应用时区与语言后重启环境；环境会重新生成该语言环境。外网保持关闭。",
    "联网检查未通过：DNS 与解析约束未能确认。终端已取得出口 IP。DNS 检测通道返回 HTTP 504。检查 DNS 配置、代理连通性与环境组件。外网保持关闭。",
    "联网检查未通过：IPv6 出站约束未能确认。未能确认客机全局 IPv6 地址为零，或 IPv6 路由与拒绝证据不完整。保持外网关闭。确认客机 IPv6 配置后重新检测。外网保持关闭。",
    "联网检查未通过：终端检测通道未能确认。读取代理检测结果失败：等待响应超时。请确认环境仍在运行。在网络与代理设置中确认节点已应用并能连接；再重新检测。外网保持关闭。",
    "联网检查未通过：共享文件与宿主私有目录未通过。宿主私有目录探针可读。不要共享主目录、Cage 配置目录或包含配置的上级目录。外网保持关闭。",
    "联网检查未通过：浏览器时区与语言未能确认。浏览器检测未返回完整结果：浏览器返回的检测结果格式无效，请更新或重启环境。停止并重启环境以加载最新浏览器组件，再重新检测。外网保持关闭。",
    "联网检查未通过：宿主管理接口未能确认。没有取得检测结果。打开“检查清单”查看此项结果，重新检测；仍失败时在设置中导出诊断包。外网保持关闭。",
    "联网检查缺少有效证据：环境外出站约束的记录缺失、过期或不完整。请重新检测；仍失败时在设置中导出诊断包。外网保持关闭。",
  ];
  for (const { id, tr, render } of locales) {
    const values = source.map(render);
    if (id === "zh-CN") assert.deepEqual(values, source);
    if (!id.startsWith("zh-")) assert.doesNotMatch(values.join(" "), /\p{Script=Han}/u, id);
    assert.ok(values[0].includes("[ip]") && !values[0].includes("169.254"), id);
    assert.equal(values[1].split("[host]").length, 4, id);
    assert.ok(!values[1].includes("en_US.UTF-8"), id);
    assert.ok(values[2].includes("504") && values[2].includes(tr("未能确认")), id);
    assert.ok(values[3].includes(tr("保持外网关闭。确认客机 IPv6 配置后重新检测")), id);
    assert.ok(values[4].includes(tr("请确认环境仍在运行。")), id);
    assert.ok(values[5].includes(tr("未通过")), id);
    assert.ok(values[8].includes(tr("环境外出站约束")), id);
    for (const malformed of ["联网检查未通过：x", "联网检查未通过：A未通过。B。外网保持关闭。"]) {
      assert.equal(render(malformed), malformed);
    }
    const custom = source[5].replace("宿主私有目录探针可读", "future error (42)");
    assert.ok(render(custom).includes("future error (42)"), id);
  }
});

test("monitoring failures keep guest exit status and browser codes without translating observed values", () => {
  const go = read("../../internal/workbench/safety.go");
  const reach = go.slice(go.indexOf("func hostReachIssue"), go.indexOf("func browserSettingsMismatch"));
  const results = Array.from(reach.matchAll(/return "(\p{Script=Han}[^"]+)", (?:true|false)/gu), match => match[1]);
  assert.ok(results.includes("客机直接连通了公共 DNS 的 TCP/53"));
  checkLiterals(results.filter(value => !value.includes("169.254.169.254")));
  for (const { id, render, tr } of locales) {
    const probe = "检测通道的 SSH 连接中断，退出码 255";
    const source = [
      "客机检测未返回完整结果：检测程序退出码 -1",
      "浏览器检测未返回完整结果：浏览器返回的检测结果格式无效，请更新或重启环境",
      "系统时区或语言的运行状态无法确认：" + probe + "。请重新检测",
      '浏览器配置检查未通过：语言不一致（期望 "en"，实际 "fr"）',
      "宿主出口采样失败，外网已暂停：读取宿主出口失败：等待响应超时。请重新检测。",
      "客机直接连通了链路本地元数据地址（169.254.169.254）",
      "浏览器时区或语言的运行状态无法确认，请重新检测。原因：无法打开标签（代码 browser.control.tab_open）",
    ];
    const values = source.map(render);
    if (id === "zh-CN") assert.deepEqual(values, source);
    if (!id.startsWith("zh-")) assert.doesNotMatch(values.join(" "), /\p{Script=Han}/u, id);
    for (const token of ["-1", "255", "SSH", '"en"', '"fr"', "169.254.169.254", "browser.control.tab_open"]) {
      assert.ok(values.join(" ").includes(token), id + token);
    }
    assert.ok(values[2].includes(tr(probe)), id);
    assert.ok(render("客机检测未返回完整结果：stderr {0}").includes("stderr {0}"), id);
  }
});

test("backend translations preserve diagnostic tokens independently of word order", () => {
  // Units, punctuation and ordinary words can be localized. Protocol names,
  // ports, commands and literal identifiers need to stay recognizable.
  const tokens = [
    "SHA-256", "macOS", "PowerShell", "Cage.app", "LC_ALL", "LANG", "TZ", "UDP/53",
    "TCP/53", "DoT/853", "IPv4", "IPv6", "SSH", "HTTP", "TLS", "REALITY", "DNS",
    "DoH", "glibc", "locale -a", "255", "Claude Desktop", "VirGL", "WebGL",
    "Canvas", "GPUCache", "URL", "API", "Claude Code", "GitHub",
  ];
  for (const key of new Set(backendMessageKeys)) {
    const expected = tokens.filter(token => key.includes(token));
    if (!expected.length) continue;
    for (const { id, tr } of locales) {
      const value = tr(key);
      for (const token of expected) assert.ok(value.includes(token), id + " " + token + " in " + key);
    }
  }
});

test("update results shown on the next launch distinguish an intact app from a restored one", () => {
  const swift = read("../../desktop/UpdateInstaller.swift");
  const errors = Array.from(swift.matchAll(/(?:throw CageUpdateError\(|self\.finishBeforeCommit\(|self\.recover\(|record\(success: false, message: )"([^"]+)"/g), match => match[1]);
  // The backup verification error is caught locally and becomes a generic
  // recovery failure. All other literals reach the launcher or its receipt.
  const visible = errors.filter(key => key !== "新版本后台尚未安全退出，原应用备份已保留");
  assert.ok(visible.includes("未获得安装权限，原应用已保留"));
  checkLiterals(visible);
  const win = read("../../desktop/windows/UpdateInstaller.cs");
  assert.ok(win.includes("。自动恢复未完成。") && win.includes("。程序备份保留在 "));
  const cause = "新版本未能启动，正在恢复原应用";
  const macFile = "/Applications/Sample {0}/Backup.app";
  const receipt = "C:\\Applications\\Cage.cage-installation.json";
  const backup = "C:\\Data\\{1} previous";
  const cases = [
    cause + "。已恢复原应用，可稍后重试",
    "Cage 尚未退出，更新未安装。原应用已保留",
    "安装验证失败，已恢复原应用：更新包缺少必要的应用组件。自动恢复未完成，未启动未经验证的应用。备份位置：" + macFile,
    "更新未完成：Windows 安装程序未完成安装（退出码 42）。自动恢复未完成。旧版后台无法确认环境已停止，原应用备份已保留。恢复目录记录在 " + receipt + "。程序备份保留在 " + backup,
    "更新未完成，已恢复原应用：安装目录或个人文件仍需恢复，已停止自动启动。请保留并检查 " + receipt + "。保留目录 stage。保留目录 " + backup,
    "上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 " + receipt + " 中记录的目录",
    "更新未完成：安装文件保留未完成：OS error 42",
  ];
  for (const { id, tr, render } of locales) {
    const results = cases.map(render);
    if (id === "zh-CN") assert.deepEqual(results, cases);
    if (!id.startsWith("zh-")) assert.doesNotMatch(results.join(" "), /\p{Script=Han}/u, id);
    assert.equal(results[0], tr("{0}。已恢复原应用，可稍后重试", tr(cause)), id);
    assert.equal(results[1], tr("{0}。原应用已保留", tr("Cage 尚未退出，更新未安装")), id);
    assert.ok(results[2].includes(macFile), id);
    for (const file of [receipt, backup]) {
      assert.ok(results[3].includes(file) && results[4].includes(file), id);
    }
    assert.ok(results[3].includes("42") && results[4].includes("stage") && results[5].includes(receipt) && results[6].includes("OS error 42"), id);
  }
});

test("Desktop messages keep a successful update distinct from an unsuccessful relaunch", () => {
  const account = read("../../internal/workbench/account_desktops.go");
  const remote = read("./account-desktops.jsx");
  const desktop = read("../../internal/workbench/claude_desktop.go");
  const displayErrors = Array.from(remote.matchAll(/scheduleRetry\((?:e\.message \|\| )?"([^"]+)"\)/g), match => match[1]);
  const accountErrors = Array.from(account.matchAll(/(?:return errors\.New\(|msg :?= |http\.Error\(w, )"([^"]+)"/g), match => match[1])
    .filter(message => !["未能恢复浏览器画面", "Desktop 画面尺寸未能调整"].includes(message)); // socket and resize details are hidden
  assert.ok(displayErrors.includes("画面连接校验失败") && accountErrors.includes("授权页面已关闭"));
  checkLiterals([...displayErrors, ...accountErrors]);
  const format = desktop.match(/fmt\.Errorf\("(Claude Desktop [^"]+%w)"/)[1];
  const reason = "磁盘空间不足，无法继续写入";
  const next = "请释放环境所在磁盘的空间后继续；不要删除 Cage 的个人数据目录。";
  for (const { id, tr, render } of locales) {
    const nested = "准备或关闭 Claude Desktop失败：" + reason + "。" + next;
    const message = format.replace("%w", nested);
    assert.equal(render(message), tr("Claude Desktop 已更新，但重新打开失败：{0}",
      tr("{0}失败：{1}。{2}", tr("准备或关闭 Claude Desktop"), tr(reason), tr(next))), id);
    assert.equal(render(format.replace("%w", "EIO (17)")), tr("Claude Desktop 已更新，但重新打开失败：{0}", "EIO (17)"), id);
    const title = "项目：Browser 2.0 {0}";
    assert.equal(render("准备 " + title + "失败：" + reason + "。" + next),
      tr("{0}失败：{1}。{2}", tr("准备 {0}", title), tr(reason), tr(next)), id);
    assert.equal(render("准备 " + title), "准备 " + title, id);
    assert.equal(render("操作 Browser失败：" + reason + "。" + next),
      tr("{0}失败：{1}。{2}", tr("操作 {0}", "Browser"), tr(reason), tr(next)), id);
    const coded = "打开 Claude Desktop失败：连接超时。稍后重试。（代码 app.version.timeout）";
    assert.equal(render(format.replace("%w", coded)), tr("Claude Desktop 已更新，但重新打开失败：{0}", render(coded)), id);
  }
});

test("environment and HTTP failures translate both the cause and the recovery instructions", () => {
  const go = read("../../internal/workbench/failure_message.go");
  const pairs = Array.from(go.matchAll(/(?:\{\[\]string\{.*?\}, |reason, next = |return usererror\.New\(action, )"([^"]+)", "([^"]+)"/g),
    match => [match[1], match[2]]);
  assert.ok(pairs.length >= 28 && pairs.some(([reason]) => reason.includes("HTTP 403")));
  checkLiterals(pairs.flat());
  const hint = go.match(/const failureHelp = "([^"]+)"/)[1];
  for (const { id, tr, render } of locales) {
    const action = "安装或更新环境软件";
    for (const [reason, next] of pairs) {
      const message = render(action + "失败：" + reason + "。" + next);
      assert.equal(message, tr("{0}失败：{1}。{2}", tr(action), tr(reason), tr(next)), id);
      for (const token of ["HTTP 403", "downloads.claude.ai", "bcdedit /set hypervisorlaunchtype auto", "bcdedit /enum",
        "hypervisorlaunchtype", "Windows Hypervisor Platform", "LIMA_HOME", "TLS 1.2", "curl", "dpkg", "DNS"]) {
        if ((reason + next).includes(token)) assert.ok(message.includes(token), id + " " + token);
      }
    }
    const fallback = "服务返回 HTTP 507，尚未取得可识别的具体原因";
    assert.equal(render("传递浏览器文件失败：" + fallback + "。" + hint),
      tr("{0}失败：{1}。{2}", tr("传递浏览器文件"), tr("服务返回 HTTP {0}，尚未取得可识别的具体原因", 507), tr(hint)), id);
    assert.equal(render("服务返回 HTTP 507"), "服务返回 HTTP 507", id);
  }
});

test("file and browser errors retain whole sentences including the second step", () => {
  const go = read("../../internal/workbench/failure_message.go");
  const browser = read("../../internal/workbench/browser_client.go");
  const details = source => Array.from(source.matchAll(/^\s*"[^"]+":\s+"([^"]+)",$/gm), match => match[1]);
  const actions = Array.from(go.matchAll(/return "([^"]+)"/g), match => match[1]);
  assert.ok(actions.includes("粘贴图片") && actions.includes("执行浏览器操作"));
  checkLiterals(actions);
  for (const [source, operations, path] of [[go, ["传递文件"], "/input/files/start"], [browser, actions, "/browser"]]) {
    const reasons = details(source);
    assert.ok(reasons.length >= 15);
    checkLiterals(reasons);
    for (const { id, tr, render } of locales) {
      for (const action of operations) {
        for (const reason of reasons) {
          const input = action + "失败：" + reason;
          const actual = httpErrorMessage(path, 502, input + "\n", "text/plain", "POST", tr);
          assert.equal(actual, tr("{0}失败：{1}", tr(action), tr(reason)), id);
          for (const token of ["http", "https", "PNG", "ZIP", "32", "2", "mode", "scope", "query", "page"]) {
            if (reason.includes(token)) assert.ok(actual.includes(token), id + " " + token);
          }
        }
        assert.equal(render(action + "失败：external output"), action + "失败：external output", id);
      }
    }
  }
});
