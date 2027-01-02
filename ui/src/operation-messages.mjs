import { localizePackageFailure, packageMessageKeys } from "./package-messages.mjs";

// Keep application titles and unknown external details as data. The controller
// supplies these fixed sentences in failure_message.go and browser_client.go.
const fileReasons = new Set([
  "上传窗口已关闭。请重新点击应用内的上传按钮，再选择文件。",
  "原文件窗口已关闭。请在接收文件的应用中重新打开文件窗口。",
  "另一个文件窗口尚未处理。请先完成或关闭该窗口，再重新选择文件。",
  "单个文件超过 2 GB 上限。请缩小文件后重新上传。",
  "项目文件夹尚未连接。请先在 Cage 中重新打开该项目，再选择目录。",
  "当前环境缺少拖放组件。请先用应用内的上传按钮选择文件，再更新环境工具。",
  "文件接收目标已切换，请返回原位置重试",
  "目标没有接收文件。请先点击应用内支持附件的输入框，再重新选择文件。",
  "上传已被取消。需要继续时，请重新选择文件。",
  "当前窗口需要选择文件，不能接收文件夹。请按应用的窗口提示重新选择。",
  "文件夹仍在传给应用。请等待当前操作结束后再选择。",
  "接收文件的应用无法读取该位置。请确认项目目录已连接，并重新选择。",
  "环境内的下载服务尚未就绪。请重新打开应用；旧环境请先更新环境组件。",
  "这次文件请求超过服务允许的大小。请减少一次传递的文件数量。",
  "当前操作需要一个已连接的项目文件夹。请先在 Cage 中打开项目，再重新选择目录。",
]);
const browserReasons = new Set([
  "标签页已关闭。请重新打开网页后再操作。",
  "接收内容的页面已切换。请回到原页面并重新点击输入框。",
  "接收图片的页面已切换。请回到原页面并重新点击输入框。",
  "要复制内容的页面已切换。请回到原页面重新复制。",
  "图片超过允许大小。请缩小图片后重新粘贴。",
  "图片不是有效的 PNG 文件。请重新复制或导出图片。",
  "网址中包含账号或密码。请使用不带登录凭据的 http 或 https 网址。",
  "不支持这个网址类型。请使用 http 或 https 网址。",
  "浏览器组件不支持这次操作。请更新环境组件后再试。",
  "分屏组件没有就绪。请更新环境组件后重新打开分屏。",
  "编辑器的本地登录会话不可用。请从 Cage 重新打开编辑器。",
  "请先在设置中更新环境工具，再打开编辑器。",
  "文件接收网页已切换，请返回原网页重试。",
  "浏览器组件未能恢复，请保存工作后重启环境。",
  "所选页面属于不同浏览会话，无法放在同一个分屏中。请在同一会话中打开两个网页。",
  "无痕标签暂不支持双网页分屏。请使用普通标签页。",
  "设置页请在单个浏览器窗格内使用。请先退出分屏。",
  "扩展 ZIP 不能超过 32 MB。请缩小扩展包后重新导入。",
  "网页已切换。请重新打开 Cookie 管理。",
  "当前标签不可管理 Cookie。请切换到普通网页标签。",
  "当前页面没有网站 Cookie。请选择所有网站。",
  "Cookie 操作参数无效。请核对 mode、scope、query 与 page。",
  "请选择要删除的 Cookie。",
  "诊断时区无效。请重新应用时区设置后再试。",
  "浏览器配置诊断未完成。请重新检测，或重启环境后再试。",
  "浏览器诊断页面无法连接。请重新检测，或重启环境后再试。",
  "浏览器诊断页面尚未就绪。请重新检测，或重启环境后再试。",
  "浏览器诊断未完成。请重新检测，或重启环境后再试。",
  "浏览器当前没有打开的窗口。请打开任意浏览器标签页或更新环境组件后再试。",
  "浏览器窗口状态切换超时，请重试。",
  "登录任务无效，请重新发起授权。",
  "仅可打开官方登录地址。",
  "授权账号无效，请刷新账号列表后重试。",
  "浏览器未能打开授权页面，请检查浏览器状态并重试。",
  "账号独立出口配置无效，请检查节点设置后重试。",
]);
// executionFailure in failure_message.go emits each reason with its own
// advice. Keep the pair together even when another service shares a key.
export const environmentFailurePairs = [
  ["Windows 虚拟机监控程序没有随系统启动（hypervisorlaunchtype 为 Off）", "请由管理员在终端运行 bcdedit /set hypervisorlaunchtype auto，重启电脑后再继续。修改后在重启前仍不会生效；Cage 不会修改启动设置。"],
  ["Windows 虚拟机监控程序没有运行，未能确认本次启动的 hypervisorlaunchtype", "请在管理员终端运行只读命令 bcdedit /enum 查看当前启动项的 hypervisorlaunchtype；为 Off 时改为 Auto 并重启电脑。同时确认固件已开启 CPU 虚拟化、已启用 Windows Hypervisor Platform。"],
  ["Windows 虚拟化尚未就绪", "请在“启用或关闭 Windows 功能”中启用 Windows Hypervisor Platform（Windows 虚拟机监控程序平台），确认固件已开启 CPU 虚拟化，重启电脑后再继续。"],
  ["无法确认环境已停止：环境进程状态异常（例如虚拟机管理进程已退出而虚拟机仍在运行）", "Cage 已保留环境。请重试停止；仍失败时在设置中导出诊断包，不要删除环境目录。"],
  ["基础模板缺失，无法创建或重置环境", "请先完成环境安装；已有环境的磁盘应保留，不要删除或重置个人数据。"],
  ["基础模板尚未安装完成", "请继续环境安装后重试；已有环境的磁盘应保留，不要删除或重置个人数据。"],
  ["Claude Desktop 的文件服务已经退出", "请从 Cage 重新打开 Claude Desktop；若应用反复退出，请在设置中查看资源用量并导出诊断包。"],
  ["目标服务没有接受连接", "请确认环境及所选代理已启动；文件传递时请重新打开接收文件的应用，再重试。"],
  ["磁盘空间不足，无法继续写入", "请释放环境所在磁盘的空间后继续；不要删除 Cage 的个人数据目录。"],
  ["上次中断的软件安装未能自动补完，环境的软件包管理器仍停在未完成状态", "请重试一次；仍失败时在设置中导出诊断包。不要手动删除 dpkg 的状态或锁文件。"],
  ["环境中已有另一个软件安装或更新进程", "请等待当前安装结束后再继续；不要手动删除安装锁文件。"],
  ["下载服务器的域名解析失败", "请在网络与代理设置中检查所选节点和 DNS，再继续安装。"],
  ["下载或环境连接等待超时", "请检查所选代理是否可用，再继续；已保存的下载会尝试续传。"],
  ["下载服务器的证书验证未通过", "请检查电脑时间和所选代理；仍失败时导出诊断包，不要关闭证书验证。"],
  ["与下载服务器的 TLS 加密握手未能完成，连接被中途断开", "这通常发生在所选代理或出口与该服务器之间。请在网络与代理设置中换一个节点后重试；仍失败时，可在“设置 → 网络与代理”中开启“安装与工具下载兼容模式（限制 curl 最高使用 TLS 1.2）”再试。不要关闭证书验证。"],
  ["代理服务器拒绝了当前登录凭据", "请在网络与代理设置中更新代理账号或订阅，再应用节点。"],
  ["系统拒绝访问安装所需的文件或程序", "请检查应用及环境目录的权限；若安全软件拦截了 Cage，请先核实其拦截记录。"],
  ["目录路径含有空格，Lima 无法把它共享进环境", "操作详情中列出了这个目录；把它移到不含空格的路径后重试。若是 Cage 配置目录旁的内部传输目录，步骤见故障排查文档“用户目录含空格时环境无法启动”。"],
  ["宿主机环境变量 LIMA_HOME 与 Cage 的虚拟机目录重合", "请取消设置 LIMA_HOME 或将其改为其他目录，完全退出并重新打开 Cage 后重试；若正在安装应用更新，请完全退出 Cage 后直接运行官方安装包原地升级，原有数据和虚拟机磁盘会保留。"],
  ["环境的软件包下载程序反复重试，未能完成安装", "请使用包含 APT 修复的 Cage 构建后继续安装；仍失败时导出诊断包。"],
];

const browserActions = new Set([
  "打开网页",
  "刷新网页",
  "读取浏览器检测结果",
  "读取浏览器标签页",
  "粘贴图片",
  "打开编辑器",
  "读取浏览器扩展",
  "执行浏览器操作",
]);

const reopen = "Claude Desktop 已更新，但重新打开失败：";
const operation = "{0}失败：{1}";
const serviceResponse = "服务返回 HTTP {0}，尚未取得可识别的具体原因";

const generalMessageKeys = [
  ...fileReasons,
  ...browserReasons,
  ...browserActions,
  reopen + "{0}",
  operation,
  serviceResponse,
  // Desktop instances, guest application jobs and recovery messages.
  "画面已断开",
  "画面连接校验失败",
  "画面连接失败",
  "此环境尚未支持独立 Desktop",
  "尚未确认原 Desktop 已关闭，请稍后重新打开",
  "无法安全迁移 Desktop 数据，已停止启动。请检查账号目录权限和磁盘空间后重试",
  "此 Desktop 尚未启动",
  "浏览器尚未绑定账号",
  "请从原 Desktop 打开此账号",
  "Desktop 归属已变化，请刷新列表",
  "授权页面已关闭",
  "未能切换到所选窗口，请确认应用仍在运行",
  "此账号没有独立浏览器配置",
  "无法清理客机内的 Desktop 实例数据，暂未删除记录，请重试",
  "Desktop 操作失败，请确认已安装 Claude Desktop 并检查客机服务",
  "浏览器未能打开，请检查浏览器安装和环境网络。",
  "请先关闭该账号的 Desktop，再启用浏览器",
  "此账号的专属网络尚未就绪",
  "读取 Claude Desktop 状态",
  "请确认环境仍在运行；重新连接后再打开应用。持续失败时导出诊断包。",
  "读取 Claude Desktop 状态失败：环境返回的应用状态格式无效。请更新环境组件；仍失败时导出诊断包。",
  "工作台正在退出，请稍后重试安装",
  "准备或关闭 Claude Desktop",
  "Claude Desktop 签名密钥下载被拒绝（HTTP 403）",
  "请检查所选代理能否访问 downloads.claude.ai，或在网络与代理设置中换一个节点后重试。",
  "安装或更新环境软件",
  "连接文件传递服务",
  "执行环境操作",
  "准备 {0}",
  "操作 {0}",
  "打开“操作详情”查看最后的错误；仍无法判断时，在设置中导出诊断包，并附上出错时正在执行的操作。",
  "打开“操作详情”查看失败记录；仍无法处理时，在设置中导出诊断包，并附上出错时正在执行的操作。",
  "仍无法处理时，在设置中导出诊断包，并附上出错时正在执行的操作。",
  "环境尚未启动",
  ...environmentFailurePairs.flat(),
  // Uncoded HTTP failures from the browser and the file service.
  "服务拒绝了这次连接的授权",
  "请重新连接当前环境；若仍出现，更新环境组件后再试。",
  "目标窗口、文件或服务接口已不存在",
  "请重新打开目标窗口或重新选择文件；已有环境较旧时，先更新环境组件。",
  "目标状态已变化，或另一个操作尚未结束",
  "请确认当前页面与目标文件，再重新发起这次操作。",
  "文件或请求内容超过服务允许的大小",
  "请缩小文件或分批处理，再重新发起这次操作。",
  "服务暂时限制了请求次数",
  "请等待片刻后重试，避免连续点击。",
  "环境内的服务尚未就绪或已停止响应",
  "请先确认环境已启动；等待后仍无法连接时，查看环境设置中的组件状态。",
  "等待环境内服务响应超时",
  "请检查环境负载并稍后再试；持续超时则导出诊断包。",
  "在设置中导出诊断包，并附上出错时正在执行的操作。",
  "接收浏览器状态",
  "传递浏览器文件",
];

// APT and general operations can share a reason or advice.
export const operationMessageKeys = [
  ...generalMessageKeys,
  ...packageMessageKeys.filter(key => !generalMessageKeys.includes(key)),
];

export function localizeOperationMessage(message, tr, localizeDetail) {
  // Unwrap before matching codes. A code at the end belongs to the relaunch
  // error, not to the already successful update.
  if (message.startsWith(reopen)) {
    const detail = message.slice(reopen.length);
    const key = reopen + "{0}";
    if (!detail || detail.startsWith(reopen) || tr(key) === key) return message;
    return tr(key, localizeDetail(detail, tr));
  }
  const status = message.match(/^服务返回 HTTP (\d{3})，尚未取得可识别的具体原因$/);
  if (status) return tr(serviceResponse) === serviceResponse ? message : tr(serviceResponse, status[1]);

  // File and browser details already contain their own punctuation. Splitting
  // on the first full stop would lose the complete translation key.
  const separator = message.indexOf("失败：");
  if (separator <= 0) return null;
  const action = message.slice(0, separator);
  const detail = message.slice(separator + "失败：".length);
  const marker = "。失败命令：";
  const command = detail.indexOf(marker);
  if (command > 0 && !detail.slice(0, command).includes("失败：")) {
    return localizePackageFailure(action, detail.slice(0, command), detail.slice(command + marker.length), tr, localizeDetail) ?? message;
  }
  const known = action === "传递文件" ? fileReasons : browserActions.has(action) ? browserReasons : null;
  if (!known?.has(detail)) return null;
  if (tr(operation) === operation) return message;
  return tr(operation, tr(action), tr(detail));
}

export function localizeOperationName(action, tr) {
  const name = tr(action);
  if (name !== action) return name;
  const match = action.match(/^(准备|操作) (.+)$/);
  if (!match) return action;
  const key = match[1] === "准备" ? "准备 {0}" : "操作 {0}";
  return tr(key) === key ? action : tr(key, match[2]);
}
