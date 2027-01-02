import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api, writeClipboard } from "./api";
import { InlineSelect } from "./inline-select";
import { accountCaption, useAccountPrivacy } from "./account-privacy";
import { canSelectDefaultAccount } from "./claude-account-default.mjs";
import { useTranslation } from "./interface-language.mjs";

export function ThirdPartySettings({ accounts }) {
  const tr = useTranslation();
  const hidden = useAccountPrivacy();
  const [settings, setSettings] = useState(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api("/third-party")
      .then(value => { if (active) setSettings(value); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function save(changes) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const { enabled, account, local_mcp = false } = settings;
      setSettings(await api("/third-party", { enabled, account, local_mcp, ...changes }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    setError("");
    try {
      await writeClipboard(settings.path);
      setCopied(true);
    } catch (e) {
      setError(e.message);
    }
  }

  const choices = (accounts || []).filter(canSelectDefaultAccount);
  const missing = Boolean(settings?.account) && !choices.some(a => a.id === settings.account);
  return <section className="third-party-settings" aria-busy={saving}>
    <div className="section-title">
      <h3>{tr("第三方接入")}</h3>
      <p>{tr("在 T3 Code、Orca 等本机应用中使用 Cage 里的 Claude Code。")}</p>
    </div>
    {settings && <div className="settings-card">
      <label className="settings-row settings-switch-row">
        <span className="settings-row-copy">
          <strong>{tr("允许第三方应用调用 Claude Code")}</strong>
          <small>{tr("任务会自动共享当前项目并写回修改。请将未共享的附件放进项目。")}</small>
        </span>
        <input type="checkbox" role="switch" aria-label={tr("允许第三方应用调用 Claude Code")}
          checked={settings.enabled} aria-disabled={saving}
          onChange={e => save({ enabled: e.target.checked })} />
      </label>
      {settings.enabled && <div className="settings-row">
        <div className="settings-row-copy">
          <strong>{tr("接入路径")}</strong>
          <code dir="ltr">{settings.path}</code>
          {settings.config && <>
            <small>{tr("请为第三方应用设置以下环境变量，否则会连接默认环境。")}</small>
            <code dir="ltr">CLAUDE_CAGE_CONFIG={settings.config}</code>
          </>}
        </div>
        <button type="button" className="icon-button" aria-label={copied ? tr("已复制") : tr("复制接入路径")} onClick={copy}>
          {copied ? <Check size={17} /> : <Copy size={17} />}
        </button>
      </div>}
      {(settings.enabled || missing) && <div className="settings-row">
        <div className="settings-row-copy">
          <strong>{tr("新会话账号")}</strong>
          <small>{tr("恢复会话时沿用原账号。")}</small>
        </div>
        <div className="settings-row-control settings-row-control--wide">
          <InlineSelect aria-label={tr("新会话账号")} value={settings.account} aria-disabled={saving}
            onValueChange={id => save({ account: id })}>
            <option value="">{tr("跟随 Cage 默认设置")}</option>
            {missing && <option value={settings.account} disabled>{tr("所选账号不可用")}</option>}
            {choices.map(a => <option key={a.id} value={a.id}>{accountCaption(a, hidden, tr)}</option>)}
          </InlineSelect>
        </div>
      </div>}
      {settings.enabled && <label className="settings-row settings-switch-row">
        <span className="settings-row-copy">
          <strong>{tr("允许使用本机 MCP 工具")}</strong>
          <small>{tr("新启动的 Claude Code 可使用应用为当前会话授权的工具，例如读取 T3 引用的会话。关闭后立即停止转发。")}</small>
        </span>
        <input type="checkbox" role="switch" aria-label={tr("允许使用本机 MCP 工具")}
          checked={Boolean(settings.local_mcp)} aria-disabled={saving}
          onChange={e => save({ local_mcp: e.target.checked })} />
      </label>}
    </div>}
    {error && <p className="error-message" role="alert">{error}</p>}
    {settings?.enabled && <>
      <h4>{tr("将接入路径粘贴到以下位置")}</h4>
      <div className="settings-card">
        <div className="settings-row"><div className="settings-row-copy">
          <strong>T3 Code</strong>
          <small dir="ltr">Settings → Providers → Claude Code → Binary path</small>
        </div></div>
        <div className="settings-row"><div className="settings-row-copy">
          <strong>Orca</strong>
          <small dir="ltr">Settings → Agents → Claude → Command</small>
          <small>{tr("如需逐次确认工具调用，请在 Permissions 里选择 Ask for approval。")}</small>
        </div></div>
      </div>
    </>}
  </section>;
}
