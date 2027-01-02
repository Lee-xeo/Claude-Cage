import { environmentFailurePairs, localizeOperationMessage, operationMessageKeys } from "./operation-messages.mjs";
import { workspaceValidationMessages } from "./project-messages.mjs";

// A partial rollback appends the archive identifier instead. Only the two
// complete device_reset.go messages below say the old environment is back.
const prefixes = [
  "设置已保存，环境尚未恢复就绪。请核对客机状态后重试启动：",
  "已回滚到原有环境：重建新机失败：",
  "已回滚到原有环境：启动新容器失败：",
];
const browser = "环境已启动，但浏览器连接尚未就绪。请重试连接或查看操作详情。";
// Fixed checks from runtime.go and lima_path.go precede VM startup.
const installation = [
  "请从首次安装入口继续原生客户机安装",
  "请从首次安装入口完成本机系统材料准备",
  "无法解析 Cage 配置目录，请检查配置目录及其链接。",
  "无法解析 Lima 存储目录，请检查环境存储及其链接。",
  "无法读取 Cage 环境存储配置，请在设置中检查环境存储。",
];
const socketHelp = "请将 Cage 配置放在路径更短的本地目录后重试。若手动链接了环境存储，请使用路径更短的本地存储目录。";
const socketLength = "Lima 虚拟机套接字路径过长（需要 {0} 字节，最多 {1} 字节）。{2}";
const vmFailures = [
  ["Lima 虚拟机套接字路径过长", socketHelp],
  ["多次检查后仍无法确认环境内的目录访问状态", "请稍后重试。若仍失败，请打开操作详情查看连接错误。"],
  ["虚拟机管理进程尚未就绪，启动状态待确认", "请稍候，再次启动时 Cage 会检查已有进程。若持续无响应，请查看操作详情。"],
  ["Windows 拒绝访问环境进程", "请检查启动环境的账号和权限。若之前用管理员终端启动，请先保存工作，在原终端正常停止环境，再从普通权限的窗口重试。"],
];
const startupDetails = new Set([
  ...installation,
  browser,
  "环境存储目录已不存在，请选择一个还在的本地文件夹后再启动",
  "容器文件共享需要重新连接，请保存工作后完整停止并重新启动环境；文件和登录状态会保留。",
  "下载目录与运行中的文件共享不一致。请先保存工作，停止环境后重新启动；项目文件、会话和登录状态会保留。",
  ...workspaceValidationMessages,
]);
// Match the complete reason and its own advice from runtime.go and
// failure_message.go. A recognized reason alone cannot authorize a suffix.
const startupFailures = new Set([
  ...[...environmentFailurePairs, ...vmFailures].map(parts => parts.join("。")),
  "容器文件共享连接失败。请重试启动。若仍失败，请管理员检查服务器的 FUSE 挂载和 AppArmor 拒绝记录。",
  "虚拟机内存分配失败。请关闭占用内存的应用，或在“计算资源”中调低内存上限后重试。",
  "虚拟机内存分配失败。可用物理内存和 Windows 系统提交余量都可能不足，且随时变化。请关闭占用内存的应用以释放内存和提交额度，或在“计算资源”中调低内存上限；提交余量持续偏低时，可改用系统管理大小的页面文件。",
  "Windows 可用物理内存不足 3 GiB。请关闭占用内存的应用，释放内存后重试。",
  "Windows 可用物理内存不足 3 GiB。自动模式为 Windows 和虚拟机进程预留 1 GiB。请先关闭占用内存的应用。也可在“计算资源”中手动重新输入内存上限 2 GiB 并保存，但电脑可能会卡顿。",
  "Windows 系统提交余量不足 3 GiB。提交余量是系统提交上限减已提交量的瞬时采样，与可用物理内存分开计算，本次数值见操作详情。请关闭占用内存的应用以释放提交额度，或使用系统管理大小的页面文件后重试。",
]);
const unmounted = "基础共享已脱挂，虚拟机仍在运行。请先在“网络与隔离检查”中尝试“在线恢复共享并重检”。如果需要重启，请先保存工作。重启会中断现有会话，本次不会自动重启。（代码 share.unmounted）";
const fallbackAdvice = "打开“操作详情”查看最后的错误；仍无法判断时，在设置中导出诊断包，并附上出错时正在执行的操作。";
const fallbackReasons = new Set(["等待响应超时", "未能取得可识别的错误原因", "系统拒绝访问所需文件或目录", "所需文件或程序不存在"]);
const localStartup = "启动本机环境";
const startupActions = new Set(["启动环境", localStartup, "准备 Linux 环境"]);
const packageActions = new Set(["执行环境操作", "安装或更新环境软件"]);

// runtime.go can also use a setup progress label without its 正在 prefix.
function isStartupAction(action) {
  return startupActions.has(action) || operationMessageKeys.includes("正在" + action) ||
    /^准备 Debian 1[23] (?:安装材料|镜像)$/.test(action) ||
    /^(?:下载|校验) Debian 1[23] 系统镜像$/.test(action);
}

export const recoveryMessageKeys = [
  browser, ...prefixes.map(prefix => prefix + "{0}"),
  ...installation, ...vmFailures.flat(), socketLength, localStartup,
];

export function localizeRecoveryMessage(message, tr, display) {
  const prefix = prefixes.find(value => message.startsWith(value));
  const detail = prefix ? message.slice(prefix.length) : message;
  // ValidateLimaSocketPath reports byte counts, never the path itself.
  if (detail.startsWith("Lima 虚拟机套接字路径过长（")) {
    const match = detail.match(/^Lima 虚拟机套接字路径过长（需要 (\d+) 字节，最多 (\d+) 字节）。(.+)$/);
    if (!match || match[3] !== socketHelp || tr(socketLength) === socketLength ||
      tr(socketHelp) === socketHelp) return message;
    const text = tr(socketLength, match[1], match[2], tr(socketHelp));
    return prefix ? tr(prefix + "{0}", text) : text;
  }
  if (!prefix) return null;
  const key = prefix + "{0}";
  if (tr(key) === key) return message;
  // Never send an arbitrary suffix back through the recursive translator.
  if (startupDetails.has(detail)) return tr(key, display(detail, tr));
  const split = detail.indexOf("失败：");
  if (split <= 0) return message;
  const action = detail.slice(0, split);
  const startup = isStartupAction(action);
  if (!startup && !packageActions.has(action)) return message;
  const failure = detail.slice(split + "失败：".length);
  if (startup && failure === unmounted) return tr(key, display(detail, tr));
  const stop = failure.indexOf("。");
  if (stop <= 0) return message;
  const reason = failure.slice(0, stop);
  const advice = failure.slice(stop + 1);
  const fallback = advice === fallbackAdvice &&
    (fallbackReasons.has(reason) || /^程序提前结束（退出码 -?\d+），未返回可识别的原因$/.test(reason));
  if (startup && (startupFailures.has(failure) || fallback)) {
    const step = "正在" + action;
    let name = tr(action);
    if (name === action) name = display(step, tr);
    if (name === step) return message;
    return tr(key, tr("{0}失败：{1}。{2}", name, display(reason, tr), tr(advice)));
  }
  // The operation parser owns package evidence and its trailing code.
  const result = localizeOperationMessage(detail, tr, display);
  return result && result !== detail ? tr(key, result) : message;
}
