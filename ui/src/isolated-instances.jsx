import React, { useEffect, useState } from "react";
import { api } from "./api";

export function IsolatedInstancesCard({ tr }) {
  const [items, setItems] = useState([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    try {
      const res = await api("/api/instances");
      if (Array.isArray(res?.instances)) setItems(res.instances);
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const create = async (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/instances", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      setName("");
      await load();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  const launch = async (id) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/instances/${encodeURIComponent(id)}/launch`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice(tr("已启动隔离实例。"));
      await load();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-section">
      <h4>{tr("多实例硬隔离")}</h4>
      <p className="hint">
        {tr("为不同账号创建完全独立的配置目录、随机身份、磁盘与出口。")}
      </p>
      <form className="settings-row" onSubmit={create} style={{ gap: "8px" }}>
        <input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={tr("新实例名称")}
          aria-label={tr("新实例名称")}
          disabled={busy}
        />
        <button type="submit" disabled={busy || !name.trim()}>
          {tr("新建隔离实例")}
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {notice && <p className="hint">{notice}</p>}
      <div className="settings-list">
        {items.map((inst) => (
          <div className="settings-row" key={inst.id}>
            <span className="settings-row-copy">
              <strong>
                {inst.name}
                {inst.current ? ` (${tr("当前")})` : ""}
              </strong>
              <small>
                {inst.id} · {inst.running ? tr("运行中") : tr("已停止")}
              </small>
            </span>
            {!inst.current && (
              <button type="button" disabled={busy} onClick={() => launch(inst.id)}>
                {tr("打开")}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
