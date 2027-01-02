// runtime.go drops 正在 when it uses a setup_progress.go step as the
// failed operation. Use the same keys for the progress bar and that error.
const setupSteps = new Set([
  "正在启动本机环境",
  "正在下载 mise",
  "正在下载网页编辑器 code-server",
  "正在下载 Firefox 浏览器",
  "正在下载 GitHub CLI",
  "正在下载 Claude Code",
  "正在下载 Debian 软件索引",
  "正在安装基础依赖",
  "正在下载 Debian 13 镜像",
  "正在启动 Linux 基础环境",
  "正在校验 Debian 镜像",
  "正在安装 Linux 基础软件包",
  "正在安装 Python",
  "正在安装 Firefox 浏览器",
  "正在安装 Node.js 24",
  "正在安装 GitHub CLI",
  "正在安装 mise",
  "正在安装 Claude Code",
  "正在安装网页编辑器 code-server",
  "正在配置桌面服务",
]);

// packageInstallFailure appends the command, package names, diagnostic
// output and optional cache statistics. Match each reason with its own
// advice and code before interpreting those fields.
const exitReason = "APT 命令以退出码 {0} 结束，输出中没有可识别的原因";
const failures = new Map([
  ["上次中断的软件安装未能自动补完，环境的软件包管理器仍停在未完成状态", ["请重试一次；仍失败时在设置中导出诊断包。不要手动删除 dpkg 的状态或锁文件。"]],
  ["APT 没有取得软件包管理所需的系统权限", ["这不是等待可以解决的问题，请导出诊断包反馈。不要手动修改 dpkg 的锁文件。"]],
  ["APT 无法解析下载服务器域名", ["请在网络与代理设置中检查所选节点和 DNS，再继续安装。"]],
  ["APT 下载连接提前中断", ["请检查所选代理并重试安装，已下载的部分可以继续使用。"]],
  ["APT 连接下载服务器失败或超时", ["请检查所选代理是否可用，再继续安装。"]],
  ["代理服务器拒绝了当前登录凭据", ["请在网络与代理设置中更新代理账号或订阅，再应用节点。"]],
  ["软件源中找不到所需的软件包", ["请确认软件源可访问且 apt update 已成功，再继续安装。"]],
  ["磁盘空间不足，无法继续写入", ["请释放环境所在磁盘的空间后继续。"]],
  ["APT 未能从软件源下载部分文件", ["请检查软件源及所选代理后重试安装。APT 可复用缓存中版本与校验值匹配的软件包。"]],
  [exitReason, ["请查看下方输出末尾；仍无法判断时，导出诊断包并附上这些信息。"]],
  ["环境中另一个软件包管理进程（例如首次开机的系统自动更新）在限定等待时间内仍未释放 APT 或 dpkg 锁", ["该进程结束后锁会自动释放，请稍等几分钟后重新启动环境；Cage 不会删除锁文件或结束该进程，请不要手动删除。", "package.lock.busy"]],
  ["安装代理已拦截未放行的下载源", ["请在操作详情中检查被拒绝的软件源，确认安装源或插件的下载地址是否变更。", "package.source.blocked"]],
]);
const aptCache = "APT 缓存中有 {0} 未完成的软件包。重新点击安装时，若软件源支持续传，APT 会尝试复用匹配的缓存。";
const commandLabel = "失败命令：{0}";
const packageLabel = "涉及软件包：{0}";
const outputLabel = "错误输出末尾：{0}";
const bytesLabel = "已保留未完成的下载 {0} 字节";

export const packageMessageKeys = [
  ...setupSteps, ...failures.keys(), ...Array.from(failures.values(), ([advice]) => advice),
  aptCache, commandLabel, packageLabel, outputLabel, bytesLabel,
];

function packageEvidence(body, cache, tr) {
  const fields = [];
  if (cache) {
    const bytes = body.match(/；已保留未完成的下载 (\d+) 字节$/);
    const size = cache.match(/^APT 缓存中有 (\d+ KiB|\d+\.\d MiB) /)?.[1];
    if (!bytes || !size || cache !== aptCache.replace("{0}", size)) return null;
    body = body.slice(0, bytes.index);
    fields.push(tr(bytesLabel, bytes[1]), tr(aptCache, size));
  }
  // The tail may contain the same delimiters, template markers or even
  // Chinese UI labels. Keep everything after the first output label intact.
  const output = body.indexOf("；错误输出末尾：");
  if (output >= 0) {
    fields.unshift(tr(outputLabel, body.slice(output + "；错误输出末尾：".length)));
    body = body.slice(0, output);
  }
  const packages = body.indexOf("；涉及软件包：");
  if (packages >= 0) {
    fields.unshift(tr(packageLabel, body.slice(packages + "；涉及软件包：".length)));
    body = body.slice(0, packages);
  }
  fields.unshift(tr(commandLabel, body));
  return fields.reduce((a, b) => tr("{0}；{1}", a, b));
}

function setupAction(action, tr, localizeDetail) {
  const name = tr(action);
  if (name !== action) return name;
  const step = "正在" + action;
  // Only restore the prefix for a known stage. A caller may also supply
  // an external tool name or an unrelated operation.
  if (!setupSteps.has(step) && !/^(?:下载|校验|准备) Debian 1[23] (?:系统镜像|安装材料|镜像)$/.test(action)) return action;
  const label = localizeDetail(step, tr);
  return label === step ? action : label;
}

export function localizePackageFailure(action, raw, detail, tr, localizeDetail) {
  if (tr(commandLabel) === commandLabel || raw === exitReason) return null;
  const exit = raw.match(/^APT 命令以退出码 (\d+) 结束，输出中没有可识别的原因$/);
  const reason = exit ? exitReason : raw;
  const rule = failures.get(reason);
  if (!rule) return null;
  const [advice, code] = rule;
  if (code) {
    const suffix = `（代码 ${code}）`;
    if (!detail.endsWith(suffix)) return null;
    detail = detail.slice(0, -suffix.length);
  }
  const end = detail.lastIndexOf("。" + advice);
  if (end < 0) return null;
  const body = detail.slice(0, end);
  const cache = detail.slice(end + 1 + advice.length);
  const evidence = packageEvidence(body, cache, tr);
  if (!evidence) return null;
  const name = setupAction(action, tr, localizeDetail);
  const cause = exit ? tr(reason, exit[1]) : tr(reason);
  const text = tr("{0}失败：{1}。{2}", name, cause, tr(advice) + " " + evidence);
  return code ? `${text} (${code})` : text;
}
