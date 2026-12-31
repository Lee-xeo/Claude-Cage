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

export const networkCheckKeys = [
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
