// Match only text emitted by the workbench. Preserve unknown diagnostics
// and avoid translating user-supplied values inside the report.
const management = "guest 到宿主管理端口的连接被拒绝；本机接口无会话访问被拒绝；链路本地元数据地址的直连探针未连通";
const proxyProbe = "{0}；用户代理端口的直连探针未连通";
const ipv6 = "客机公网 IPv6 策略为拒绝；连接采样未建立，路由或拒绝记录与策略一致。当前版本验证 IPv4 出口；客机全局 IPv6 地址 {0} 个、默认路由 {1} 条";

const localeAdvice = "确认配置的语言环境是客机 glibc 支持的名称（如 {0}），重新应用时区与语言后重启环境；环境会重新生成该语言环境";
const systemMismatch = "系统读回结果与已应用配置不一致";
const fields = ["TZ 变量", "系统时区文件", "语言环境检测对象", "系统本地时间链接", "时区", "语言", "系统标识"];
const comparison = "{0}不一致（期望 {1}，实际 {2}）";
const localeErrors = [
  "未能读取客机已生成的语言环境列表（locale -a），无法确认 {0} 已生成",
  "配置的语言环境 {0} 未在客机中生成（locale -a 中没有 {1}）",
  "未读到语言环境 {0} 的加载结果",
  "配置的语言环境 {0} 无法加载",
];
const settingsIssues = [
  "客机进程无法加载 LANG/LC_ALL 指定的系统语言环境",
  "未读到客机的实际 UTC 偏移",
  "未读到系统时区文件的实际 UTC 偏移",
];
const offsets = [
  "实际 UTC 偏移与时区不一致（期望 {0} 秒，实际 {1} 秒）",
  "系统时区文件的 UTC 偏移不一致（期望 {0} 秒，实际 {1} 秒）",
];

const guestProxy = "客机内检测到禁止的代理痕迹（{0}）";
const battery = "电池状态：{0}，AC 在线：{1}";
const hostsEntry = "检测到 /etc/hosts 含 {0}";
const detailPair = "{0}；{1}";
const deviceDetail = ["环境变量：", "监听端口："];
const proxyDetail = ["代理环境变量：", "代理监听端口："];

export const safetyMessageKeys = [
  guestProxy, battery, hostsEntry, detailPair,
  ...[...deviceDetail, ...proxyDetail].map(label => label + "{0}"),
  "客机内部代理痕迹",
  "未检出代理环境变量或常见代理监听端口",
  "硬件与固件特征",
  "检测到虚拟化特征：{0}",
  "DMI/磁盘无虚拟化特征，但 CPUID 仍暴露 hypervisor 标志",
  "未读取到 DMI/CPU 硬件信息（可能为容器环境）",
  "供电与电池环境",
  "电池放电中（AC 离线）",
  "未检测到 ACPI 电池设备（可能为容器或台式机配置）",
  "停止环境并重新启动；禁止在客机内设置代理环境变量或监听代理端口",
  "运行中策略检查符合预期；未配置额外网卡；检查期间的公网 TCP 请求被 环境外网络层拒绝；客机内未检出代理环境变量或代理监听端口",
  ...fields, comparison, ...localeErrors, ...settingsIssues, ...offsets,
  "已手动暂停外网；离线终端和文件仍可使用",
  "尚无检测报告",
  "出口检测暂时超时，正在重试一次；外网保持关闭…",
  "出口定位暂时不可用，无法确认非中国大陆出口，外网保持关闭",
  "联网检查尚未完成，还没有取得全部检测结果。外网保持关闭。",
  "请重新检测。",
  "外网已手动暂停；可重新检测以恢复联网",
  "检测未启动，外网保持关闭",
  "正在检查代理出口和环境隔离…",
  "正在首次绑定此出口节点的 IP 或地区…",
  "正在验证离线约束、共享文件与系统配置…",
  "正在通过固定检测通道检查代理与 DNS…",
  "正在读取隔离浏览器的实际配置…",
  "正在演练代理失败；现有代理进程保持运行…",
  "正在核对静态 IP 或动态地区范围…",
  "检测已取消，外网保持关闭",
  "尚未取得证据",
  "完成检测后查看结果；未知项目不会自动通过",
  "客机进程与系统的时区和语言读回结果符合已应用配置；配置的语言环境已在客机中生成并可加载；进程与系统时区文件的实际 UTC 偏移均符合已应用时区",
  systemMismatch,
  "重新应用时区与语言后重启环境",
  localeAdvice,
  "共享读写探针往返成功；宿主私有目录探针不可读；环境基础共享目录与明确打开的项目使用受目录约束的传输，项目内允许 Git 读写",
  "运行中策略检查符合预期；未配置额外网卡；检查期间的公网 TCP 请求被 环境外网络层拒绝",
  management,
  "停止环境并重新启动；不要开放宿主控制端口",
  "客机 UDP 探针已发起，环境外网络层记录了拒绝；无响应本身不作为通过依据",
  "未能确认客机全局 IPv6 地址为零，或 IPv6 路由与拒绝证据不完整",
  "保持外网关闭。确认客机 IPv6 配置后重新检测",
  "终端请求经过 环境网络层的固定检测通道，并由指定代理完成 HTTPS 出口查询；未放开任意网站",
  "在网络与代理设置中确认节点已应用并能连接；再重新检测",
  "检查期间公共解析被拒绝；固定 DNS 查询经指定 DoH 与代理完成；客机解析器仅指向环境内地址，到公共 DNS 的 UDP/53、TCP/53 与 DoT/853 直连均未绕过网关",
  "检查 DNS 配置、代理连通性与环境组件",
  "浏览器诊断页面读到客机平台；实际时区与首选语言符合已应用配置",
  "更新环境组件以补齐浏览器语言包并应用已保存设置；仍失败时查看各字段的期望值与实际值",
  "停止并重启环境以加载最新浏览器组件，再重新检测",
  "在检测专用连接中注入代理不可用：终端、浏览器和 DNS 均失败，未改为直连；未停止用户的代理进程",
  "故障演练缺少终端、浏览器或 DNS 的失败记录",
  "修复检测通道或浏览器组件后重试；未知不等于已验证安全",
  "选择非中国大陆出口，并核对静态 IP 或允许地区；静态 IP 和不限地区均须确认出口国家，已有基准不会随重检改变",
  "未自动获取社区评分。可在 Cage 浏览器中打开补充检查；结果不替代底层隔离证据。",
  "当前地区没有可用的自动语言建议，已保留配置中的语言。",
  "可在时区与语言设置中关闭自动，并手动选择",
  "管理接口拒绝访问的证据不完整",
  proxyProbe,
  ipv6,
  "重新检测；若同一检查持续无结果，请在设置中导出诊断包",
  "终端、浏览器与宿主检测出口均未命中大陆网段，定位为非中国大陆且符合已保存的 IP 变化规则；此结论限于检测采样",
];

// Go's %q can include quotes, backslashes and a literal full-width
// semicolon. Keep the quoted value intact, even when it resembles a key.
function splitFields(source) {
  const values = [];
  let start = 0, quoted = false;
  for (let i = 0; i < source.length; i++) {
    if (quoted && source[i] === "\\") i++;
    else if (source[i] === '"') quoted = !quoted;
    else if (!quoted && source[i] === "；") {
      values.push(source.slice(start, i));
      start = i + 1;
    }
  }
  values.push(source.slice(start));
  return values;
}

function localizeField(source, tr) {
  const mismatch = source.match(/^([^（]+)不一致（期望 (Linux|"(?:[^"\\]|\\.)*")，实际 ("(?:[^"\\]|\\.)*")）$/);
  if (mismatch) {
    const [, name, expected, actual] = mismatch;
    // LANG and LC_ALL have a space before the Chinese suffix.
    const label = fields.includes(name) ? tr(name) : ["LANG ", "LC_ALL "].includes(name) ? name.trimEnd() : null;
    return label && tr(comparison) !== comparison ? tr(comparison, label, expected, actual) : source;
  }
  const seconds = source.match(/^(实际 UTC 偏移与时区|系统时区文件的 UTC 偏移)不一致（期望 ([+-]\d+) 秒，实际 ([+-]\d+) 秒）$/);
  if (seconds) return tr(offsets[seconds[1].startsWith("实际") ? 0 : 1], seconds[2], seconds[3]);
  if (settingsIssues.includes(source)) return tr(source);

  const missing = source.match(/^未能读取客机已生成的语言环境列表（locale -a），无法确认 ("(?:[^"\\]|\\.)*") 已生成$/);
  if (missing) return tr(localeErrors[0], missing[1]);
  const absent = source.match(/^配置的语言环境 ("(?:[^"\\]|\\.)*") 未在客机中生成（locale -a 中没有 (.+)）$/);
  if (absent) return tr(localeErrors[1], absent[1], absent[2]);
  const unread = source.match(/^未读到语言环境 ("(?:[^"\\]|\\.)*") 的加载结果$/);
  if (unread) return tr(localeErrors[2], unread[1]);
  const failed = source.match(/^配置的语言环境 ("(?:[^"\\]|\\.)*") 无法加载(?:：(.+))?$/);
  if (failed) {
    const label = tr(localeErrors[3], failed[1]);
    return failed[2] ? tr("{0}：{1}", label, failed[2]) : label;
  }
  return source;
}

function localizeSettings(message, tr) {
  const system = message.startsWith(systemMismatch + "：");
  if (!system && !/^(?:时区|语言|系统标识)不一致（期望 /.test(message)) return null;
  const details = system ? message.slice(systemMismatch.length + 1) : message;
  const parts = splitFields(details);
  const values = parts.map(value => localizeField(value, tr));
  if (values.every((value, i) => parts[i] === value) && (!system || tr(systemMismatch) === systemMismatch)) return message;
  const summary = values.join(" · ");
  return system ? tr("{0}：{1}", tr(systemMismatch), summary) : summary;
}

// Both reports can contain one field or an ordered pair. Treat values as
// opaque and leave an unfamiliar combination untouched.
function localizeProxyDetails(source, keys, tr) {
  const values = source.split("；");
  if (values.length > 2) return null;
  const labels = [];
  for (const [index, value] of values.entries()) {
    const key = keys.find(k => value.startsWith(k));
    if (!key || (values.length === 2 && key !== keys[index])) return null;
    const raw = value.slice(key.length);
    if (!raw) return null;
    labels.push(tr(key + "{0}", raw));
  }
  return labels.length === 2 ? tr(detailPair, ...labels) : labels[0];
}

export function localizeSafetyMessage(message, tr) {
  const power = message.match(/^电池状态：([^，\n]*)，AC 在线：([^\n]*)$/);
  if (power) return tr(battery, power[1], power[2]);
  const hosts = message.match(/^检测到 \/etc\/hosts 含 (host\.lima\.internal|\[host\])$/);
  if (hosts) return tr(hostsEntry, hosts[1]);
  const observed = message.match(/^检测到虚拟化特征：(.+)$/);
  if (observed) return tr("检测到虚拟化特征：{0}", observed[1]);
  const proxy = message.match(/^客机内检测到禁止的代理痕迹（(.+)）$/);
  if (proxy) {
    const details = localizeProxyDetails(proxy[1], proxyDetail, tr);
    return details ? tr(guestProxy, details) : null;
  }
  if (/^(环境变量|监听端口)：/.test(message)) return localizeProxyDetails(message, deviceDetail, tr);
  // Authorizes redacts dotted names, including the example locale. Never
  // reconstruct a masked value, even if the original is usually a constant.
  const advice = message.match(/^确认配置的语言环境是客机 glibc 支持的名称（如 (en_US\.UTF-8|\[host\])），重新应用时区与语言后重启环境；环境会重新生成该语言环境$/);
  if (advice) return tr(localeAdvice, advice[1]);
  if (message === proxyProbe.replace("{0}", management)) {
    return tr(proxyProbe, tr(management));
  }
  const counts = message.match(/^客机公网 IPv6 策略为拒绝；连接采样未建立，路由或拒绝记录与策略一致。当前版本验证 IPv4 出口；客机全局 IPv6 地址 (\d+) 个、默认路由 (\d+) 条$/);
  if (counts) return tr(ipv6, counts[1], counts[2]);
  return localizeSettings(message, tr);
}
