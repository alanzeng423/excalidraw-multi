import { useEffect, useState } from "react";
import {
  disableCloudSync,
  enableCloudSync,
  fetchCloudSyncServerInfo,
  generateSyncKey,
  syncCloudNow,
} from "./cloudSync";
import { deriveVaultKeys } from "./syncCrypto";

function formatTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export default function CloudSyncModal({
  syncState,
  isZh = true,
  dark = false,
  onOpenWebDAV,
  onSynced,
  onClose,
}) {
  const [mode, setMode] = useState("create"); // create | pair
  const [generatedKey, setGeneratedKey] = useState(() => generateSyncKey());
  const [generatedDerived, setGeneratedDerived] = useState(null);
  const [pairKey, setPairKey] = useState("");
  const [pairDerived, setPairDerived] = useState(null);
  const [serverInfo, setServerInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [copiedId, setCopiedId] = useState("");
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    fetchCloudSyncServerInfo()
      .then(setServerInfo)
      .catch(() => setServerInfo(null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    deriveVaultKeys(generatedKey)
      .then((d) => {
        if (!cancelled) setGeneratedDerived(d);
      })
      .catch(() => {
        if (!cancelled) setGeneratedDerived(null);
      });
    return () => {
      cancelled = true;
    };
  }, [generatedKey]);

  useEffect(() => {
    let cancelled = false;
    if (!pairKey.trim()) {
      setPairDerived(null);
      return;
    }
    deriveVaultKeys(pairKey)
      .then((d) => {
        if (!cancelled) setPairDerived(d);
      })
      .catch(() => {
        if (!cancelled) setPairDerived(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pairKey]);

  const copyText = async (id, text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? "" : cur)), 1800);
  };

  const handleConnect = async (rawKey) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await enableCloudSync(rawKey);
      const pulled = (res.result?.pulledEntities || 0) + (res.result?.pulledElements || 0);
      const pushed = (res.result?.pushedEntities || 0) + (res.result?.pushedElements || 0);
      setFeedback({
        ok: true,
        text: isZh
          ? `已连接端到端加密云同步（拉取 ${pulled} 项 · 推送 ${pushed} 项）`
          : `Connected to E2EE Cloud Sync (pulled ${pulled} · pushed ${pushed})`,
      });
      await onSynced?.();
    } catch (err) {
      setFeedback({
        ok: false,
        code: err?.code || "",
        allowedVaultEntry: err?.allowedVaultEntry || "",
        text: err?.message || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleManualSync = async (forceFull = false) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await syncCloudNow({ forceFull });
      const pulled = (res?.pulledEntities || 0) + (res?.pulledElements || 0);
      const pushed = (res?.pushedEntities || 0) + (res?.pushedElements || 0);
      setFeedback({
        ok: true,
        text: isZh
          ? `同步完成（↓${pulled} ↑${pushed} · seq #${res?.seq ?? syncState.lastSeq}）`
          : `Synced (↓${pulled} ↑${pushed} · seq #${res?.seq ?? syncState.lastSeq})`,
      });
      await onSynced?.();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err?.message || String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    const msg = isZh
      ? "确定断开本设备的云同步吗？本地画板数据不会被删除，之后随时可重新输入 Sync Key 恢复同步。"
      : "Disconnect Cloud Sync on this device? Local boards remain untouched and you can reconnect anytime with your Sync Key.";
    if (!confirm(msg)) return;
    await disableCloudSync();
    setFeedback(null);
  };

  const activeEntry =
    (mode === "create" ? generatedDerived?.allowedVaultEntry : pairDerived?.allowedVaultEntry) ||
    feedback?.allowedVaultEntry ||
    "";

  const statusLabel = (() => {
    if (!syncState.enabled) return isZh ? "未启用" : "Disabled";
    if (syncState.status === "live") return isZh ? "实时同步已连接" : "Live real-time sync";
    if (syncState.status === "syncing") return isZh ? "正在增量同步…" : "Syncing deltas…";
    if (syncState.status === "offline") return isZh ? "离线（联网后自动续传）" : "Offline (auto-resumes)";
    if (syncState.status === "error") return isZh ? "同步异常" : "Sync error";
    return isZh ? "正在建立通道…" : "Connecting…";
  })();

  const statusDotClass = !syncState.enabled
    ? "is-off"
    : syncState.status === "live"
      ? "is-ok"
      : syncState.status === "syncing" || syncState.status === "connecting"
        ? "is-busy"
        : "is-warn";

  return (
    <div
      className={`modal-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "端到端加密云同步" : "E2EE Cloud Sync"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="island modal-card cloud-sync-modal">
        <div className="modal-head">
          <div>
            <h3>{isZh ? "个人云同步（零账号 · 端到端加密）" : "Personal Cloud Sync (Zero-Account E2EE)"}</h3>
            <p className="modal-sub">
              {isZh
                ? "基于 Cloudflare Durable Object + R2：元素级增量实时同步、图片/PDF 内容去重，零明文落云"
                : "Cloudflare Durable Object + R2: real-time element deltas, deduplicated assets, zero-knowledge E2EE"}
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            aria-label={isZh ? "关闭" : "Close"}
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Server backend capability pills */}
        {serverInfo && (
          <div className="sync-caps-row">
            <span className={`sync-cap-pill ${serverInfo.r2Enabled ? "is-accent" : ""}`}>
              {serverInfo.r2Enabled
                ? isZh
                  ? "存储：DO SQLite + R2 对象存储"
                  : "Storage: DO SQLite + R2"
                : isZh
                  ? "存储：DO SQLite（已就绪，可选配 R2）"
                  : "Storage: DO SQLite (R2 optional)"}
            </span>
            <span className={`sync-cap-pill ${serverInfo.gateLocked ? "is-ok" : ""}`}>
              {serverInfo.gateLocked
                ? isZh
                  ? "门禁：已锁定个人 Vault"
                  : "Gate: Locked to allowed vault"
                : serverInfo.localDev
                  ? isZh
                    ? "门禁：本地开发模式"
                    : "Gate: Local dev"
                  : serverInfo.openMode
                    ? isZh
                      ? "门禁：开放模式"
                      : "Gate: Open mode"
                    : isZh
                      ? "门禁：待配置 SYNC_ALLOWED_VAULTS"
                      : "Gate: Needs SYNC_ALLOWED_VAULTS"}
            </span>
          </div>
        )}

        {syncState.enabled ? (
          <div className="cloud-sync-active">
            <div className="agent-switch-bar">
              <div className="agent-status-row">
                <span className={`agent-dot ${statusDotClass}`} />
                <span className="agent-status-text">{statusLabel}</span>
              </div>
              <div className="cloud-sync-inline-actions">
                <button
                  type="button"
                  className="tool-btn primary"
                  disabled={busy}
                  onClick={() => handleManualSync(false)}
                >
                  {busy ? (isZh ? "同步中…" : "Syncing…") : isZh ? "立即同步" : "Sync now"}
                </button>
                <button
                  type="button"
                  className="tool-btn outline"
                  disabled={busy}
                  title={isZh ? "重新核对并上传全部本地画板" : "Reconcile and re-verify all local boards"}
                  onClick={() => handleManualSync(true)}
                >
                  {isZh ? "全量校验" : "Full check"}
                </button>
              </div>
            </div>

            <div className="cloud-sync-stats">
              <div className="cloud-stat-item">
                <span className="cloud-stat-label">Vault ID</span>
                <code className="cloud-stat-val">{syncState.vaultId.slice(0, 12)}…</code>
              </div>
              <div className="cloud-stat-item">
                <span className="cloud-stat-label">{isZh ? "同步游标" : "Cursor"}</span>
                <code className="cloud-stat-val">seq #{syncState.lastSeq || 0}</code>
              </div>
              <div className="cloud-stat-item">
                <span className="cloud-stat-label">{isZh ? "最近同步" : "Last sync"}</span>
                <span className="cloud-stat-val">{formatTime(syncState.lastSyncAt)}</span>
              </div>
            </div>

            {syncState.allowedVaultEntry && (
              <div className="share-ttl-section">
                <span className="share-field-label">
                  {isZh
                    ? "Cloudflare 门禁变量 SYNC_ALLOWED_VAULTS（仅含哈希，不含解密密钥）"
                    : "Cloudflare env SYNC_ALLOWED_VAULTS (hash only, contains no decryption key)"}
                </span>
                <div className="share-result">
                  <input
                    className="share-url-input"
                    type="text"
                    readOnly
                    value={syncState.allowedVaultEntry}
                    onFocus={(e) => e.target.select()}
                  />
                  <button
                    type="button"
                    className="tool-btn outline"
                    onClick={() => copyText("allowed-active", syncState.allowedVaultEntry)}
                  >
                    {copiedId === "allowed-active"
                      ? isZh
                        ? "已复制"
                        : "Copied"
                      : isZh
                        ? "复制"
                        : "Copy"}
                  </button>
                </div>
              </div>
            )}

            <p className="share-e2e-note">
              {isZh
                ? "安全说明：AES-256 加密密钥以不可导出 CryptoKey 存于本机 IndexedDB，Sync Key 未明文留存于本地。配对新设备时，请输入你事先保存在密码管理器中的 Sync Key。"
                : "Security: Your AES-256 key is stored as a non-extractable CryptoKey in IndexedDB. To pair another device, paste the Sync Key saved in your password manager."}
            </p>
          </div>
        ) : (
          <div className="cloud-sync-setup">
            <div className="agent-tabs">
              <button
                type="button"
                className={`agent-tab ${mode === "create" ? "active" : ""}`}
                onClick={() => {
                  setMode("create");
                  setFeedback(null);
                }}
              >
                {isZh ? "首次启用（生成新密钥）" : "First device (New Sync Key)"}
              </button>
              <button
                type="button"
                className={`agent-tab ${mode === "pair" ? "active" : ""}`}
                onClick={() => {
                  setMode("pair");
                  setFeedback(null);
                }}
              >
                {isZh ? "配对新设备（输入已有密钥）" : "Pair device (Existing Key)"}
              </button>
            </div>

            {mode === "create" ? (
              <div className="field-grid">
                <div className="share-ttl-section">
                  <div className="agent-field-head">
                    <span className="share-field-label">
                      {isZh
                        ? "步骤 1：保存你的 256-bit Sync Key（务必存入 1Password / 钥匙串）"
                        : "Step 1: Save your 256-bit Sync Key (store safely in a password manager)"}
                    </span>
                    <button
                      type="button"
                      className="agent-link-btn"
                      onClick={() => {
                        setGeneratedKey(generateSyncKey());
                        setFeedback(null);
                      }}
                    >
                      {isZh ? "换一把密钥" : "Regenerate"}
                    </button>
                  </div>
                  <div className="share-result">
                    <input
                      className="share-url-input"
                      type="text"
                      readOnly
                      value={generatedKey}
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      type="button"
                      className="tool-btn primary"
                      onClick={() => copyText("synckey", generatedKey)}
                    >
                      {copiedId === "synckey"
                        ? isZh
                          ? "已复制"
                          : "Copied"
                        : isZh
                          ? "复制密钥"
                          : "Copy Key"}
                    </button>
                  </div>
                </div>

                {activeEntry && (
                  <div className="share-ttl-section">
                    <span className="share-field-label">
                      {isZh
                        ? "步骤 2（公网部署必做）：在 Cloudflare Worker 环境变量添加 SYNC_ALLOWED_VAULTS"
                        : "Step 2 (Production): Add SYNC_ALLOWED_VAULTS to Cloudflare Worker env"}
                    </span>
                    <div className="share-result">
                      <input
                        className="share-url-input"
                        type="text"
                        readOnly
                        value={activeEntry}
                        onFocus={(e) => e.target.select()}
                      />
                      <button
                        type="button"
                        className="tool-btn outline"
                        onClick={() => copyText("allowed", activeEntry)}
                      >
                        {copiedId === "allowed"
                          ? isZh
                            ? "已复制"
                            : "Copied"
                          : isZh
                            ? "复制变量值"
                            : "Copy value"}
                      </button>
                    </div>
                    <p className="sync-step-hint">
                      {isZh
                        ? "此变量仅含 Vault ID 与 Auth 哈希，不包含解密密钥，可防路人占用你的 Cloudflare 额度。"
                        : "Contains only your Vault ID and Auth Hash (never your encryption key) to block unauthorized writes."}
                    </p>
                  </div>
                )}

                <div className="cloud-connect-row">
                  <button
                    type="button"
                    className="tool-btn primary"
                    disabled={busy || !generatedDerived}
                    onClick={() => handleConnect(generatedKey)}
                  >
                    {busy
                      ? isZh
                        ? "连接并加密同步中…"
                        : "Connecting & syncing…"
                      : isZh
                        ? "我已保存密钥，立即启用云同步"
                        : "Key saved — Enable Cloud Sync"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="field-grid">
                <label className="field">
                  <span>{isZh ? "粘贴已有 Sync Key（emk1_…）" : "Paste your Sync Key (emk1_…)"}</span>
                  <div className="pwd-wrap">
                    <input
                      type={showKey ? "text" : "password"}
                      placeholder="emk1_..."
                      autoComplete="off"
                      value={pairKey}
                      onChange={(e) => {
                        setPairKey(e.target.value);
                        setFeedback(null);
                      }}
                    />
                    <button
                      type="button"
                      className="pwd-toggle"
                      onClick={() => setShowKey((v) => !v)}
                    >
                      {showKey ? (isZh ? "隐藏" : "Hide") : isZh ? "显示" : "Show"}
                    </button>
                  </div>
                </label>

                <div className="cloud-connect-row">
                  <button
                    type="button"
                    className="tool-btn primary"
                    disabled={busy || !pairDerived}
                    onClick={() => handleConnect(pairKey)}
                  >
                    {busy
                      ? isZh
                        ? "解密拉取画板中…"
                        : "Decrypting & pulling…"
                      : isZh
                        ? "连接并同步此设备"
                        : "Connect & Sync Device"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {(feedback || syncState.error) && (
          <div className={`modal-feedback ${feedback?.ok ? "ok" : "err"}`}>
            <div>{feedback?.text || syncState.error}</div>
            {(feedback?.code === "SYNC_NOT_CONFIGURED" ||
              feedback?.code === "VAULT_NOT_ALLOWED") &&
              activeEntry && (
                <div className="sync-gate-help">
                  <span>
                    {isZh
                      ? "请到 Cloudflare Dashboard → Workers → excalidraw-multi → Settings → Variables & Secrets 添加环境变量名 SYNC_ALLOWED_VAULTS，值填上面复制的内容，保存后点击重试即可。"
                      : "Add env variable SYNC_ALLOWED_VAULTS with the copied value in Cloudflare Dashboard → Workers → Settings → Variables & Secrets, then retry."}
                  </span>
                </div>
              )}
          </div>
        )}

        <div className="modal-foot">
          <div className="modal-foot-left">
            {syncState.enabled ? (
              <button
                type="button"
                className="tool-btn danger-text"
                disabled={busy}
                onClick={handleDisconnect}
              >
                {isZh ? "断开云同步" : "Disconnect"}
              </button>
            ) : (
              onOpenWebDAV && (
                <button
                  type="button"
                  className="agent-link-btn"
                  onClick={() => {
                    onClose();
                    onOpenWebDAV();
                  }}
                >
                  {isZh ? "改用兼容 WebDAV 同步 →" : "Use legacy WebDAV sync →"}
                </button>
              )
            )}
          </div>
          <div className="modal-foot-right">
            {syncState.enabled && onOpenWebDAV && (
              <button
                type="button"
                className="tool-btn outline"
                onClick={() => {
                  onClose();
                  onOpenWebDAV();
                }}
              >
                WebDAV
              </button>
            )}
            <button type="button" className="tool-btn outline" onClick={onClose}>
              {isZh ? "关闭" : "Close"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
