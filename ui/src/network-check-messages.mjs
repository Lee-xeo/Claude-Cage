// safety.go and exit_samples.go report the same diagnostic reasons in
// several contexts. Keep the HTTP response, protocol and reason distinct.
const proxyLookup = "环境未能完成代理出口查询（检测通道 HTTP {0}，{1}），尚不能确认代理连接可用";
const proxyStatus = "环境未能完成代理出口查询（检测通道 HTTP {0}），尚不能确认代理连接可用";
const obtainedIP = "终端已取得出口 IP。{0}";
const dnsStatus = "DNS 检测通道返回 HTTP {0}";
const dnsResults = new Set([
  "DNS 检测通道没有返回响应",
  "收到 DNS 响应，环境网络层缺少本次请求的计数",
  "公共 DNS 直连拒绝或环境解析器的检查记录不完整",
  "固定 DNS 查询未能经所选代理和加密 DNS 服务取得有效响应",
]);
const sampleDetail = "检测通道返回 HTTP {0}（{1}），未取得出口地址";
const sampleStatus = "检测通道返回 HTTP {0}，未取得出口地址";
const incomplete = "出口采样不完整，无法确认配置范围（{0}）";
const reasons = new Set([
  "连接代理节点超时",
  "与代理节点握手超时",
  "内部检测超时",
  "内部检测 TLS 握手超时",
  "内部检测 TLS 握手失败",
  "内部检测代理节点 REALITY 认证失败",
  "内部检测未能经本机网卡发出连接",
  "内部检测未能解析代理节点地址",
  "内部检测与代理节点握手失败",
  "内部检测本机网卡无法连接代理节点",
  "内部检测代理连接失败",
  "内部检测未能经代理取得出口",
]);

// dialFailureError identifies the failed hop separately from the service
// reports. An exit check and a DNS check end with different consequences.
const timeoutTitles = [
  "与代理节点握手失败：已向代理节点发出握手，但没有等到应答，隧道未建立。",
  "与代理节点握手失败：已向所选代理节点发出握手，但没有等到应答，隧道未建立。",
  "与代理节点握手失败：已向代理链中的中转节点发出握手，但没有等到应答，隧道未建立。",
  "与代理节点握手失败：已向代理链中的最终出口节点发出握手，但没有等到应答，隧道未建立。",
];
const timeoutHint = "Hysteria2、TUIC 等基于 UDP 的节点，请确认本机网络和该节点端口放行 UDP；未设置 client-fingerprint 的 TLS 或 gRPC 节点，可在节点 YAML 中添加 client-fingerprint: safari 或 firefox 后重新导入并应用；也可切换节点。";
const outcomes = ["外网保持关闭。", "加密 DNS 端点因此都无法连通，与端点本身无关。"];
const primaryCheck = "主检测服务";
const directCheck = "IP 直连检测服务";
const backupCheck = "{0} 备用服务";
const probeHTTP = "检测服务返回 HTTP {0}";
const probeQuery = "通过所选代理查询出口 IP";
const probeRetry = "请检查网络与代理，再重新检测。";
const probeRead = "读取出口检测响应";
const probeLater = "请稍后重新检测。";
const probeErrors = new Set(["检测服务没有返回有效的 IP 记录", "出口检测结果不是有效公网 IPv4 地址"]);

// Accept only fixed network reasons from usererror.Reason. Other detail
// strings can coincide with unrelated interface labels in the catalog.
const probeReasons = new Set([
  "操作已取消", "未能取得可识别的错误原因", "等待响应超时", "无法解析服务器域名",
  "服务器证书验证未通过", "服务器没有返回有效的加密连接响应",
  "服务器在加密连接上返回了明文 HTTP 响应，协议或端口可能不匹配",
  "目标服务拒绝了连接", "连接在返回完整结果前中断", "当前网络无法到达目标服务",
]);

function serviceName(name, tr) {
  if (name === primaryCheck || name === directCheck) return tr(name);
  const backup = name.match(/^(AWS|Akamai|ipify|GeoJS) 备用服务$/);
  return backup ? tr(backupCheck, backup[1]) : null;
}

function probeDetail(raw, tr) {
  if (probeErrors.has(raw)) return tr(raw);
  const http = raw.match(/^检测服务返回 HTTP (\d{3})$/);
  if (http) return tr(probeHTTP, http[1]);
  // exitProbeFailureReports removes trailing full stops.
  for (const [action, advice] of [[probeQuery, probeRetry], [probeRead, probeLater]]) {
    const prefix = action + "失败：", suffix = "。" + advice.slice(0, -1);
    if (!raw.startsWith(prefix) || !raw.endsWith(suffix)) continue;
    const reason = raw.slice(prefix.length, -suffix.length);
    if (!probeReasons.has(reason)) return null;
    return tr("{0}失败：{1}。{2}", tr(action), tr(reason), tr(advice));
  }
  return null;
}

function handshakeTimeout(message, tr) {
  const code = "node.handshake.timeout";
  const ending = outcomes.find(text => message.endsWith("。" + timeoutHint + text + "（代码 " + code + "）"));
  const title = timeoutTitles.find(text => message.startsWith(text) || message.startsWith(text.slice(0, -1) + "；"));
  if (!title) return null;
  if (!ending || tr(title) === title) return message;
  const boundary = message.lastIndexOf("。" + timeoutHint);
  const detail = message.slice(title.length, boundary);
  let advice = tr(timeoutHint);
  if (detail) {
    const reports = detail.split("；").map(row => {
      const pos = row.indexOf("：");
      if (pos < 0) return null;
      const names = row.slice(0, pos).split("、").map(name => serviceName(name, tr));
      if (names.some(name => !name)) return null;
      const reason = probeDetail(row.slice(pos + 1), tr);
      return reason && tr("{0}：{1}", names.join(", "), reason);
    });
    // A foreign detail may contain the same delimiters as a service list.
    // In that case preserve the whole block, including service names.
    const summary = reports.every(Boolean) ? reports.reduce((a, b) => tr("{0}；{1}", a, b)) : detail;
    advice = tr("{0}；{1}", summary, advice);
  }
  return [tr(title), advice, tr(ending), `(${code})`].join(" ");
}

export const networkCheckKeys = [
  ...timeoutTitles, timeoutHint, ...outcomes, primaryCheck, directCheck, backupCheck,
  probeHTTP, probeQuery, probeRetry, probeRead, probeLater, ...probeErrors,
  proxyLookup, proxyStatus, obtainedIP, dnsStatus, ...dnsResults,
  sampleDetail, sampleStatus, incomplete, ...reasons,
  "读取代理检测结果",
  "请确认环境仍在运行。",
  "环境没有收到代理出口查询的结果，尚不能确认代理连接可用",
  "环境终端未返回完整的 DNS 检查记录",
  "宿主",
  "虚拟机终端",
  "读取采样",
  "没有收到检测通道的响应",
  "检测通道没有返回出口地址",
];

function dnsResult(value, tr) {
  if (dnsResults.has(value)) return tr(value);
  const status = value.match(/^DNS 检测通道返回 HTTP (\d{3})$/);
  return status ? tr(dnsStatus, status[1]) : null;
}

function sampleResult(value, tr, display) {
  const match = value.match(/^(宿主|虚拟机终端|浏览器)：([\s\S]+)$/);
  if (!match) return value;
  const [, label, raw] = match;
  const http = raw.match(/^检测通道返回 HTTP (\d{3})(?:（([^（）]+)）)?，未取得出口地址$/);
  let result;
  if (http) {
    const [, status, detail] = http;
    result = detail
      ? tr(sampleDetail, status, reasons.has(detail) ? tr(detail) : detail)
      : tr(sampleStatus, status);
  } else if (/^(?:读取采样失败：|客机检测未返回完整结果：|浏览器检测未返回完整结果：)/.test(raw)) {
    result = display(raw, tr);
  } else {
    result = tr(raw);
  }
  return tr("{0}：{1}", tr(label), result);
}

export function localizeNetworkCheck(message, tr, display) {
  if (message.startsWith("与代理节点握手失败：")) return handshakeTimeout(message, tr);
  if (message.startsWith("终端已取得出口 IP。")) {
    const detail = dnsResult(message.slice("终端已取得出口 IP。".length), tr);
    return detail === null ? null : tr(obtainedIP, detail);
  }
  if (message.startsWith("DNS 检测通道")) return dnsResult(message, tr);
  const proxy = message.match(/^环境未能完成代理出口查询（检测通道 HTTP (\d{3})(?:，([^（）]+))?），尚不能确认代理连接可用$/);
  if (proxy) {
    const [, status, detail] = proxy;
    if (!detail) return tr(proxyStatus, status);
    return tr(proxyLookup, status, reasons.has(detail) ? tr(detail) : detail);
  }
  const sample = message.match(/^出口采样不完整，无法确认配置范围（([\s\S]+)）$/);
  if (!sample || tr(incomplete) === incomplete) return null;
  // A diagnostic may contain its own semicolons. Split only at a new sample.
  const entries = sample[1].split(/；(?=(?:宿主|虚拟机终端|浏览器)：)/);
  return tr(incomplete, entries.map(item => sampleResult(item, tr, display)).join(" · "));
}
