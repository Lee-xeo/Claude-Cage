import React, { useSyncExternalStore } from "react";
import { Globe2 } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { InlineSelect } from "./inline-select";
import {
  applyInterfaceLanguage,
  languages,
  prepareInterfaceLanguage,
  systemLanguage,
  useInterfaceLanguage,
  useTranslation,
} from "./interface-language.mjs";
import "./language-settings.css";

// The preference belongs to this window. The selector can unmount while the
// host is still saving it, so keep the pending write and its result together.
const listeners = new Set();
let saveState = "idle";

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSaveState(next) {
  saveState = next;
  for (const listener of listeners) listener();
}

export function LanguageSettings({ compact = false, row = false }) {
  const t = useTranslation();
  const { language, active } = useInterfaceLanguage();
  const systemName = compact && language === systemLanguage
    ? languages.find(({ id }) => id === active)?.name
    : undefined;
  const status = useSyncExternalStore(subscribe, () => saveState);
  const saving = status === "saving";
  async function choose(next) {
    if (saveState === "saving" || next === language) return;
    setSaveState("saving");
    try {
      // Load the selected catalog before persisting the choice. In system mode
      // the host resolves the active language.
      const system = next === systemLanguage;
      const active = system ? (await api("/client/language")).system : next;
      const catalog = await prepareInterfaceLanguage(active);
      const saved = await api("/client/language", { language: next });
      await applyInterfaceLanguage(saved, active === saved.active ? catalog : undefined);
      if (nativeAvailable()) await native("refreshLanguage").catch(() => {});
      setSaveState("idle");
    } catch {
      setSaveState("failed");
    }
  }
  const selector = (
    <InlineSelect
      inline={!compact && !row}
      aria-label={t("界面语言")}
      title={compact ? t("界面语言") : undefined}
      value={language}
      displayLabel={systemName}
      onValueChange={choose}
      aria-busy={saving}
      aria-disabled={saving}
    >
      <option value={systemLanguage}>{t("跟随系统")}</option>
      {languages.map(({ id, name }) => <option key={id} value={id} lang={id}>{name}</option>)}
    </InlineSelect>
  );
  const error = status === "failed" && (
    <p className="error-message" role="alert">{t("无法保存界面语言，请重试。")}</p>
  );
  if (row) {
    return (
      <>
        <div className="settings-row">
          <div className="settings-row-copy">
            <strong>{t("界面语言")}</strong>
          </div>
          <div className="settings-row-control">
            {selector}
          </div>
        </div>
        {error}
      </>
    );
  }
  if (compact) {
    return (
      <div className="startup-language">
        <div className="startup-language-control">
          <Globe2 className="startup-language-icon" size={16} aria-hidden="true" />
          {selector}
        </div>
        {error}
      </div>
    );
  }
  return (
    <>
      <label>
        <span>{t("界面语言")}</span>
        {selector}
      </label>
      <p className="field-help">{t("默认跟随主机的显示语言。切换后立即更新界面，无需重启。")}</p>
      {error}
    </>
  );
}
