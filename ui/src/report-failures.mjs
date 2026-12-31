import { localizeSafetyMessage } from "./safety-messages.mjs";

// internal/cage/safety.go combines several fields into one diagnostic
// before the UI receives it. A field can itself contain several sentences.
const failed = "联网检查未通过：{0}{1}。{2}。{3}。外网保持关闭。";
const missing = "联网检查缺少有效证据：{0}的记录缺失、过期或不完整。请重新检测；仍失败时在设置中导出诊断包。外网保持关闭。";
const metadata = "客机直接连通了链路本地元数据地址（{0}）";
const probeExit = "检测程序退出码 {0}";
const guestProbe = "客机检测未返回完整结果：{0}";
const browserProbe = "浏览器检测未返回完整结果：{0}";
const hostSample = "宿主出口采样失败，外网已暂停：{0}";
const browserState = "浏览器时区或语言的运行状态无法确认，请重新检测。原因：{0}";
const browserSettings = "浏览器配置检查未通过：{0}";
const systemState = "系统时区或语言的运行状态无法确认：{0}。请重新检测";

export const reportFailureKeys = [
  failed, missing, metadata, probeExit, guestProbe, browserProbe, hostSample, browserState, browserSettings, systemState,
  "检测报告已过期，请重新检测",
  "检测报告不属于当前环境配置，请重新检测",
  "检测报告包含重复项目",
  "检测状态无效",
  "未能确认",
  "没有取得检测结果",
  "打开“检查清单”查看此项结果，重新检测；仍失败时在设置中导出诊断包",
  "代理连接",
  "DNS 解析",
  "项目目录共享",
  "宿主管理接口隔离",
  "代理故障断网",
  "出口 IP 与地区",
  "必需检测项目",
  "挂载范围不符合预期",
  "检查共享目录；不要共享主目录或 Cage 配置目录",
  "请先保存工作，停止环境后重新启动以重新挂载；本次检查不会重启正在运行的环境",
  "宿主私有目录探针可读",
  "不要共享主目录、Cage 配置目录或包含配置的上级目录",
  "宿主私有目录探针未能确认不可读",
  "重新检测；不要共享主目录或 Cage 配置目录",
  "共享探针可见但客机无法写入",
  "确认共享目录可写后重新检测",
  "共享读写探针未完成往返",
  "确认共享目录仍挂载且可写后重新检测",
  "创建私有目录检查文件",
  "请检查 Cage 配置目录的写入权限和磁盘剩余空间，然后重新检测。外网保持关闭。",
  "创建项目共享检查文件",
  "请确认环境目录仍存在且可写，再重新检测；不要删除个人配置目录。外网保持关闭。",
  "读取环境内的隔离检查结果",
  "请确认环境仍在运行，再重新检测；持续失败时导出诊断包。",
  "客机检测返回格式无效",
  "检测通道的 SSH 连接中断，退出码 255",
  "等待检测结果超时",
  "检测已取消",
  "浏览器返回的检测结果格式无效，请更新或重启环境",
  "客机绕过环境外网络层直接连通了用户代理端口",
  "未读到链路本地元数据地址的直连结果",
  "未读到用户代理端口的直连结果",
  "客机直接连通了公共 DNS 的 TCP/53",
  "客机直接连通了公共 DNS 的 DoT/853",
  "客机的 UDP/53 直连探针没有发出",
  "未读到公共 DNS 的 TCP/53 或 DoT/853 直连结果",
  "未能读取客机的解析器配置",
  "客机没有配置任何解析器",
  "客机解析器指向环境外的地址，查询可能绕过加密 DNS",
  "读取代理出口",
  "检查或监测授权已到期",
  "配置与运行环境不一致，请应用设置并重新检测",
  "读取宿主出口",
  "浏览器时区或语言的运行状态无法确认，请重新检测",
  "出口检测暂时超时，正在重试；现有联网许可未延长",
  "系统时区或语言的运行状态无法确认，请重新检测",
  "运行配置已变化，请重新应用设置",
  "运行监测未能续期，请重新检测",
];

function probeReason(value, tr, display) {
  const exit = value.match(/^检测程序退出码 (-?\d+)$/);
  if (exit) return tr(probeExit, exit[1]);
  // Browser controller codes have their own translations, shared with
  // standalone errors. Do not treat arbitrary guest output as a template.
  if (/（代码 browser\.[a-z0-9_.-]+）$/.test(value)) return display(value, tr);
  return tr(value);
}

function failedReport(message, tr, display) {
  const parts = message.match(/^联网检查未通过：([^。]+?)(未通过|未能确认)。([\s\S]+)。外网保持关闭。$/);
  if (!parts || tr(failed) === failed) return null;
  const [, title, state, body] = parts;
  let boundary = body.indexOf("。");
  if (boundary < 1 || boundary === body.length - 1) return null;
  // The IPv6 recommendation contains two sentences. If the entire
  // recommendation isn't a known message, retain multi-sentence evidence.
  const next = body.slice(boundary + 1);
  if (tr(next) === next) boundary = body.lastIndexOf("。");
  let evidence = body.slice(0, boundary);
  // Authorizes strips the punctuation at the end of usererror.Display.
  if (/^(读取代理检测结果|读取环境内的隔离检查结果)失败：/.test(evidence)) evidence += "。";
  if (evidence.startsWith("联网检查未通过：")) return null;
  const remedy = body.slice(boundary + 1);
  const advice = localizeSafetyMessage(remedy, tr) ?? tr(remedy);
  return tr(failed, tr(title), tr(state), display(evidence, tr), advice);
}

export function localizeReportFailure(message, tr, display) {
  if (message.startsWith("联网检查未通过：")) return failedReport(message, tr, display);
  const absent = message.match(/^联网检查缺少有效证据：(.+)的记录缺失、过期或不完整。请重新检测；仍失败时在设置中导出诊断包。外网保持关闭。$/);
  if (absent) return tr(missing, tr(absent[1]));
  const address = message.match(/^客机直接连通了链路本地元数据地址（(169\.254\.169\.254|\[ip\])）$/);
  if (address) return tr(metadata, address[1]);
  for (const template of [guestProbe, browserProbe, browserState]) {
    const prefix = template.slice(0, -"{0}".length);
    if (message.startsWith(prefix)) return tr(template, probeReason(message.slice(prefix.length), tr, display));
  }
  const guest = message.match(/^系统时区或语言的运行状态无法确认：(.+)。请重新检测$/);
  if (guest) return tr(systemState, probeReason(guest[1], tr, display));
  const browser = message.match(/^浏览器配置检查未通过：(.+)$/);
  if (browser && /^(时区|语言|系统标识)不一致（/.test(browser[1])) return tr(browserSettings, display(browser[1], tr));
  const host = message.match(/^宿主出口采样失败，外网已暂停：(.+)$/);
  if (host) return tr(hostSample, host[1].startsWith("读取宿主出口失败：") ? display(host[1], tr) : tr(host[1]));
  return null;
}
