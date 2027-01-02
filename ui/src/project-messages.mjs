// Go embeds names and OS diagnostics as data, not translation keys. Match both
// ends of the original sentence so quotes in the value cannot alter the split.
const details = [
  "项目目录无法访问：{0}",
  "无法验证项目目录的读写权限：{0}",
  "项目已连接，但未能保存项目记录：{0}",
  "文件夹已绑定到项目“{0}”，请先从该项目解绑",
].map(key => {
  const [prefix, suffix] = key.split("{0}");
  return { key, prefix, suffix };
});

// Only fixed ValidateWorkspace errors can appear inside a startup failure.
// A filesystem error with an arbitrary OS diagnostic is a separate template.
export const workspaceValidationMessages = [
  "项目路径无效",
  "项目目录不存在或无法访问",
  "请选择一个项目文件夹",
  "不能共享正在运行的工作台程序所在目录。请将安装版 Cage 放在项目外，并重启控制服务后选择此项目。",
  "请选择项目根目录，不要共享 Git 等版本控制元数据目录",
  "请选择具体项目，不要共享主目录、Cage 配置或包含配置的上级目录",
  "Cage 配置、环境存储、迁移备份及其上级目录不能共享给虚拟机",
];

export const projectMessageKeys = [
  ...details.map(item => item.key),
  ...workspaceValidationMessages,
  "Cage 配置、环境存储及备份不能共享",
  "无法读取项目列表，请检查项目配置",
  "请选择项目文件夹",
  "环境尚未就绪或正在处理其他操作，请稍后重试",
  "无法在 Cage 中准备项目目录",
  "项目文件夹连接超时，原有环境与会话保持运行",
  "项目文件夹未能连接，原有环境与会话保持运行",
  "环境尚未就绪，请稍后重试",
  "项目文件未能刷新，请稍后重试",
  "请先通过打开项目添加该文件夹",
  "请填写项目名称，并添加 1–32 个文件夹",
  "临时客户端共享请单独管理",
  "请保留项目的默认文件夹，以继续使用已有会话历史",
  "默认文件夹已属于现有项目，请选择编辑该项目",
  "环境正在处理其他操作，请稍后重试",
  "请选择已添加的项目；客户端共享请使用停止共享。",
  "环境仍在运行或运行状态无法确认。请恢复连接，或保存工作并停止环境后再移除项目。",
  "请先结束正在使用此目录的 Cage 命令，再移除项目。",
  "请先关闭此项目的终端，再移除项目。会话历史会保留。",
  "暂时无法核对运行中的会话。请恢复会话连接，或保存工作并停止环境后再移除项目。",
  "请先结束此项目正在运行的会话，再移除项目。会话历史会保留。",
  "暂时无法核对文件编辑器。请恢复浏览器连接，或保存工作并停止环境后再移除项目。",
  "请先保存文件并关闭此项目的编辑器，再移除项目。",
  "请选择服务器上的绝对路径",
  "服务器目录不存在或无法访问",
  "无法验证环境存储目录",
  "Cage 配置目录不能作为项目浏览",
  "无法读取服务器目录",
  "此目录项目过多，请直接输入更具体的路径",
  "当前本机项目已断开，请重新共享或选择其他项目。",
  "本机项目共享已断开，请在本机重新选择文件夹",
  "容器文件共享需要重新连接，请保存工作后完整停止并重新启动环境；文件和登录状态会保留。",
  "下载目录与运行中的文件共享不一致。请先保存工作，停止环境后重新启动；项目文件、会话和登录状态会保留。",
];

export function localizeProjectDetail(message, localize) {
  if (typeof message !== "string") return null;
  for (const { key, prefix, suffix } of details) {
    if (!message.startsWith(prefix) || !message.endsWith(suffix)) continue;
    const value = message.slice(prefix.length, message.length - suffix.length);
    if (!value || localize(key) === key) return message;
    return localize(key, value);
  }
  return null;
}
