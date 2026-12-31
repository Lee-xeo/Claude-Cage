// The native applications send controller text to the workbench. Translate
// only at render time so a language change also updates previous failures.
const handoffReasons = new Set([
  "后台正在执行其他操作。",
  "有环境任务正在运行。",
  "环境仍在运行。",
  "无法确认环境是否已停止。",
  "仍有终端会话在运行。",
  "手机仍在使用此环境。",
  "后台尚未准备好交接。",
]);
const stopPrompt = "请保存文件后确认停止环境并安装更新。终端任务会结束，项目和登录状态会保留。";
const stopReason = "{0}当前原因：{1}";
const stopAdvice = "{0}。请在工作台停止环境后重试安装";
const retrySuffix = stopAdvice.slice("{0}".length);
const recoveryTemplates = [
  "安装与自动恢复均未完成，原应用备份已保留：{0}",
  "安装验证失败，已恢复原应用：{0}",
  "更新未完成，原应用已保留：{0}",
  "更新未完成，已恢复原应用：{0}",
  "更新未完成：{0}",
];
const restored = "{0}。已恢复原应用，可稍后重试";
const preserved = "{0}。原应用已保留";
const backupLocation = "{0}。自动恢复未完成，未启动未经验证的应用。备份位置：{1}";
const runningApp = "新版 Cage 的 {0} 仍在运行，安装目录尚未改动。请退出 Cage 后重试恢复";
const pendingInstall = "上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 {0} 中记录的目录";
const incompleteRecovery = "{0}。自动恢复未完成。{1}";
const receiptPath = "{0}。恢复目录记录在 {1}";
const backupPath = "{0}。程序备份保留在 {1}";
const preserveReceipt = "安装目录或个人文件仍需恢复，已停止自动启动。请保留并检查 {0}";
const keptDirectory = "{0}。保留目录 {1}";
const preserveFailure = "安装文件保留未完成：{0}";
const signatureErrors = [
  "当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 {0}），无法自动安装更新",
  "更新应用的 Apple 签名无效或发布者不匹配（{0}，状态码 {1}）",
  "当前 Windows 程序签名无法验证（{0}）。",
  "Windows 无法验证安装包签名（{0}）；原应用已保留。请确认系统证书信任状态。",
];
const installerExit = "Windows 安装程序未完成安装（退出码 {0}）";
const busyFiles = "安装目录中的程序文件仍被占用。请退出 Cage 并停止环境；环境已停止时，请关闭正在使用安装目录文件的其他程序后重试";
const busyFile = "安装目录中的 {0} 仍被占用。请退出 Cage 并停止环境；环境已停止时，请关闭正在使用此文件的其他程序后重试";

// Messages with specific recovery steps should not get a second generic
// "click to retry" hint, especially when a manual install is required.
const instructions = new Set([
  "此安装或配置正由其他 Cage 工作台或更新器使用。请在已打开的工作台更新，或退出后重试 cage update。",
  "另一个 Cage 工作台仍在运行，原应用已保留。请退出后重试更新。",
  "新版本未确认就绪，请退出 Cage 后重试；原应用备份已保留",
  "此次更新由终端发起，请在运行 cage update 的终端确认或取消",
  "另一个更新正在进行，请稍后重试",
  "另一个安装或卸载正在进行，请稍后重试",
  "另一个安装或卸载正在进行，已保留更新备份，请等待完成后恢复。",
  "原应用在安装前发生变化，备份已保留，请核对安装目录后重试。",
  "后台暂时无法连接且尚未退出，请恢复连接后重试更新。",
  "后台无法连接，但仍有环境进程。请恢复工作台连接并保存停止后再更新。",
  "此目录已被另一种 Cage 服务使用，请核对配置路径",
  "此安装还有其他 Cage 工作台。请保存工作并退出其他窗口后重试更新。",
  "请先将 Cage 安装到应用程序目录，再自动切换为官方签名版本",
  "请先将 Cage 安装到应用程序目录，再自动更新",
  "安装请求已发送，但未收到安全安装程序接手的确认。请核对安装状态和当前版本。",
  "无法启动更新检查，请确认应用组件完整",
  "更新请求未完成，请重试",
  "更新检查未返回完整结果，请重试",
  "安装包下载后发生变化，请重新下载",
  "无法锁定 Cage 更新任务，请检查安装位置后重试。",
  "本机更新验证未完成，请重试",
  "更新已暂停，可稍后重试",
  "另一个配置正在更新此安装，请稍后重试",
  "无法验证当前安装，原应用已保留。请使用完整安装包更新。",
  "无法验证更新安装包，原应用已保留。请重新下载。",
  "无法确认发起更新的进程，原应用已保留。请重新启动 Cage 后重试。",
  "无法备份当前应用，原应用已保留。请检查磁盘空间和目录权限，或使用完整安装包更新。",
  "环境仍在运行，请在工作台停止环境后重试安装",
  "未收到安全安装程序的接手确认，请检查更新结果",
  "未收到安全安装程序的接手确认，请查看更新结果",
]);

export const nativeUpdateKeys = [
  restored, preserved, backupLocation, runningApp, pendingInstall, incompleteRecovery,
  receiptPath, backupPath, preserveReceipt, keptDirectory, preserveFailure,
  "未获得安装权限，原应用已保留",
  "安装任务无效",
  "安装任务目录权限无效",
  "安装任务过大",
  "安装任务不属于当前 Cage 应用",
  "安装任务发布者不匹配",
  "安装任务路径或签名不匹配",
  "安装位置不支持自动更新",
  "安装位置不支持自动切换为官方签名版本",
  "更新版本必须高于当前安装版本",
  "Cage 尚未退出，更新未安装",
  "新版本未能启动，正在恢复原应用",
  "新版本未从本次安装目录启动，正在恢复原应用",
  "新版本工作台未能就绪，正在恢复原应用",
  "旧版后台无法确认环境已停止，原应用备份已保留",
  "缺少安装文件保留组件",
  "缺少安装文件校验组件",
  "无法启动安装文件保留组件",
  ...handoffReasons, stopPrompt, stopReason, stopAdvice, ...recoveryTemplates, ...signatureErrors,
  installerExit, busyFiles, busyFile, ...instructions,
  "无法启动安全安装程序",
  "安全安装准备失败，原应用已保留",
  "无法确认环境已停止",
  "安装程序已退出，原应用已保留",
  "无法开始安装，原应用已保留",
  "环境未能安全停止，更新未安装",
  "更新已安装，但启动确认未能保存",
  "下载进程返回了无效安装包",
  "安装包路径不属于本次私有下载",
  "无法访问当前 Cage 安装目录",
  "无法访问当前用户的临时目录",
  "更新验证已取消",
  "更新目录无效",
  "无法读取当前应用的 Apple 签名",
  "无法读取更新应用的 Apple 签名",
  "无法建立发布者签名要求",
  "当前开发构建没有可验证的发布者，无法自动安装更新",
  "更新应用的发布者不匹配",
  "当前应用路径无效，无法自动更新",
  "当前应用身份不匹配，无法自动切换为官方签名版本",
  "原应用版本不匹配",
  "当前应用缺少必要组件，无法自动更新",
  "更新包中缺少有效的 Cage.app",
  "更新包的应用身份或版本不匹配",
  "此更新需要更高版本的 macOS",
  "更新包缺少必要的应用组件",
  "无法检查更新包内容",
  "更新包包含越界文件或过多文件",
  "解包后的应用超过 1 GiB",
  "无法启动更新检查",
  "更新响应超过允许大小",
  "下载程序返回了无法识别的更新状态",
  "更新请求未完成",
  "未能取得完整的更新安装包",
  "安装包版本无效或不高于当前版本",
  "安装程序准备失败，原应用已保留",
  "安装计划发布者不匹配",
  "环境未能安全停止",
  "安装准备超时，原应用已保留",
  "更新安装包不属于 Cage 的私有下载目录",
  "更新路径包含符号链接或目录联接",
  "安装包大小无效",
  "安装包产品身份或版本不匹配",
  "无法启动 Windows PowerShell",
  "更新包的发布者签名与当前 Cage 不一致",
  "无法启动 Windows 安装器",
  "安装后版本不匹配",
  "新版 Cage 无法启动",
  "新版工作台未能完成启动确认",
];

export function nativeUpdateHasAdvice(message) {
  return typeof message === "string" && (
    instructions.has(message) || message.endsWith(retrySuffix) || message.includes("。自动恢复未完成") ||
    message.startsWith("上一次安装或更新尚未完成恢复，") || message.includes("安装目录或个人文件仍需恢复，") ||
    message.endsWith("请确认系统证书信任状态。") || message.endsWith("其他程序后重试")
  );
}

function installerDetail(message, tr) {
  const running = message.match(/^新版 Cage 的 (.+) 仍在运行，安装目录尚未改动。请退出 Cage 后重试恢复$/);
  if (running) return tr(runningApp, running[1]);
  const pending = message.match(/^上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 (.+) 中记录的目录$/);
  if (pending) return tr(pendingInstall, pending[1]);
  const receipt = message.match(/^安装目录或个人文件仍需恢复，已停止自动启动。请保留并检查 (.+)$/);
  if (receipt) {
    const [file, ...dirs] = receipt[1].split("。保留目录 ");
    return dirs.reduce((summary, dir) => tr(keptDirectory, summary, dir), tr(preserveReceipt, file));
  }
  const preserve = message.match(/^安装文件保留未完成：([\s\S]+)$/);
  if (preserve) return tr(preserveFailure, preserve[1]);

  const apple = message.match(/^当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 (-?\d+)），无法自动安装更新$/);
  if (apple) return tr(signatureErrors[0], apple[1]);
  const publisher = message.match(/^更新应用的 Apple 签名无效或发布者不匹配（(.+)，状态码 (-?\d+)）$/);
  if (publisher) return tr(signatureErrors[1], publisher[1], publisher[2]);
  const current = message.match(/^当前 Windows 程序签名无法验证（(0x[\dA-F]{8})）。$/);
  if (current) return tr(signatureErrors[2], current[1]);
  const packageTrust = message.match(/^Windows 无法验证安装包签名（(0x[\dA-F]{8})）；原应用已保留。请确认系统证书信任状态。$/);
  if (packageTrust) return tr(signatureErrors[3], packageTrust[1]);

  const exit = message.match(/^Windows 安装程序未完成安装（退出码 (-?\d+)）(?:。(.+))?$/);
  if (!exit || tr(installerExit) === installerExit) return null;
  const summary = tr(installerExit, exit[1]);
  if (!exit[2]) return summary;
  if (exit[2] === busyFiles) return summary + " · " + tr(busyFiles);
  const busy = exit[2].match(/^安装目录中的 (.+) 仍被占用。请退出 Cage 并停止环境；环境已停止时，请关闭正在使用此文件的其他程序后重试$/);
  return busy ? summary + " · " + tr(busyFile, busy[1]) : null;
}

export function localizeNativeUpdate(message, tr) {
  // The macOS launcher may append a reason from a newer controller.
  // Keep that detail even if this build does not know how to translate it.
  if (message.endsWith(retrySuffix) && tr(stopAdvice) !== stopAdvice) {
    const body = message.slice(0, -retrySuffix.length);
    if (body === "环境仍在运行") return tr(stopAdvice, tr("环境仍在运行。"));
    if (body === stopPrompt) return tr(stopAdvice, tr(stopPrompt));
    const prefix = stopPrompt + "当前原因：";
    if (body.startsWith(prefix)) {
      const reason = body.slice(prefix.length);
      const detail = handoffReasons.has(reason) ? tr(reason) : reason;
      return tr(stopAdvice, tr(stopReason, tr(stopPrompt), detail));
    }
  }
  // A failed installation is reported on the next launch. Both installers
  // append the recovery outcome to the original failure. Paths and OS error
  // text are values, never keys for the translation catalog.
  const backup = message.match(/^([\s\S]+?)。自动恢复未完成，未启动未经验证的应用。备份位置：([\s\S]+)$/);
  if (backup) return tr(backupLocation, failureDetail(backup[1], tr) ?? tr(backup[1]), backup[2]);
  for (const template of [restored, preserved]) {
    const suffix = template.slice("{0}".length);
    if (!message.endsWith(suffix)) continue;
    const failure = message.slice(0, -suffix.length);
    return tr(template, failureDetail(failure, tr) ?? tr(failure));
  }
  if (message.startsWith("更新未完成：")) {
    const fields = message.split("。自动恢复未完成。");
    if (fields.length === 2) {
      const [reason, recovery] = fields;
      const [receipt, path] = splitOnce(recovery, "。程序备份保留在 ");
      const [cause, file] = splitOnce(receipt, "。恢复目录记录在 ");
      let text = tr(incompleteRecovery, failureDetail(reason, tr) ?? reason, installerDetail(cause, tr) ?? tr(cause));
      if (file) text = tr(receiptPath, text, file);
      if (path) text = tr(backupPath, text, path);
      return text;
    }
  }
  return failureDetail(message, tr);
}

function splitOnce(text, marker) {
  const at = text.indexOf(marker);
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + marker.length)];
}

function failureDetail(message, tr) {
  for (const template of recoveryTemplates) {
    const prefix = template.slice(0, -"{0}".length);
    if (!message.startsWith(prefix)) continue;
    const detail = message.slice(prefix.length);
    return tr(template, installerDetail(detail, tr) ?? tr(detail));
  }
  return installerDetail(message, tr);
}
