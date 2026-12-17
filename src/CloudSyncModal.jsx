import { useCallback, useEffect, useState } from "react";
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
  webdavEnabled = false,
  onDisableWebDAV,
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
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const refreshServerInfo = useCallback(() => {
    fetchCloudSyncServerInfo()
      .then(setServerInfo)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    refreshServerInfo();
  }, [refreshServerInfo]);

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
      refreshServerInfo();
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
      refreshServerInfo();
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
      refreshServerInfo();
      if (!res) {
        // Offline or sync disabled: nothing ran, so don't report success.
        setFeedback({
          ok: false,
          text: isZh ? "未能同步：当前离线或云同步未启用" : "Not synced: offline or Cloud Sync is off",
        });
        return;
      }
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

  const storageLabel = serverInfo?.r2Enabled
    ? isZh
      ? "DO SQLite + R2 对象存储"
      : "DO SQLite + R2"
    : isZh
      ? "DO SQLite（可选配 R2）"
      : "DO SQLite (R2 optional)";

  const gateLabel = !serverInfo
    ? "…"
    : serverInfo.gateLocked
      ? isZh
        ? "已锁定个人 Vault"
        : "Locked to allowed vault"
      : serverInfo.localDev
        ? isZh
          ? "本地开发模式"
          : "Local dev"
        : serverInfo.openMode
          ? isZh
            ? "开放模式"
            : "Open mode"
          : isZh
            ? "待配置 SYNC_ALLOWED_VAULTS"
            : "Needs SYNC_ALLOWED_VAULTS";

  return (
    <div
      className={`modal-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "个人云同步" : "Personal Cloud Sync"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="island modal-card cloud-sync-modal">
        <div className="modal-head">
          <div className="cloud-head-title-row">
            <h3>{isZh ? "个人云同步" : "Personal Cloud Sync"}</h3>
            <span className="cloud-info-hover" tabIndex={0}>
              <span className="cloud-e2e-chip">
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                <span>
                  {serverInfo?.r2Enabled ? "E2EE · R2" : "E2EE"}
                </span>
              </span>
              <div className="cloud-hover-popover" role="tooltip">
                <div className="cloud-hover-title">
                  {isZh ? "零账号 · 端到端加密" : "Zero-Account E2EE"}
                </div>
                <div className="cloud-hover-kv">
                  <span>{isZh ? "存储后端" : "Storage"}</span>
                  <strong>{storageLabel}</strong>
                </div>
                <div className="cloud-hover-kv">
                  <span>{isZh ? "访问门禁" : "Access gate"}</span>
                  <strong className={serverInfo?.gateLocked ? "is-ok" : ""}>
                    {gateLabel}
                  </strong>
                </div>
                <p className="cloud-hover-note">
                  {isZh
                    ? "AES-256-GCM 密钥以不可导出 CryptoKey 存于本机 IndexedDB，元素增量实时推送、图片/PDF 内容去重，服务器仅存密文。"
                    : "AES-256-GCM key stays non-extractable in IndexedDB. Elements sync incrementally and assets deduplicate; server stores ciphertext only."}
                </p>
              </div>
            </span>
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

        {syncState.enabled ? (
          <div className="cloud-sync-active">
            <div className="cloud-status-card">
              <div className="cloud-status-left">
                <div className="agent-status-row">
                  <span className={`agent-dot ${statusDotClass}`} />
                  <span className="agent-status-text">{statusLabel}</span>
                </div>
                <div className="cloud-meta-hover" tabIndex={0}>
                  <span className="cloud-status-sub">
                    {syncState.lastSyncAt
                      ? `${formatTime(syncState.lastSyncAt)} · #${syncState.lastSeq || 0}`
                      : `seq #${syncState.lastSeq || 0}`}
                  </span>
                  <div className="cloud-hover-popover is-compact" role="tooltip">
                    <div className="cloud-hover-kv">
                      <span>Vault ID</span>
                      <code>{syncState.vaultId}</code>
                    </div>
                    <div className="cloud-hover-kv">
                      <span>{isZh ? "同步游标" : "Cursor"}</span>
                      <code>seq #{syncState.lastSeq || 0}</code>
                    </div>
                    <div className="cloud-hover-kv">
                      <span>{isZh ? "最近同步" : "Last sync"}</span>
                      <span>{formatTime(syncState.lastSyncAt)}</span>
                    </div>
                  </div>
                </div>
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
                  {isZh ? "校验" : "Verify"}
                </button>
              </div>
            </div>

            {webdavEnabled && onDisableWebDAV && (
              <div className="cloud-dav-hint">
                <span>
                  {isZh
                    ? "旧版 WebDAV 仍在后台启用，数据已上云后可关闭。"
                    : "Legacy WebDAV is still enabled in the background."}
                </span>
                <button
                  type="button"
                  className="agent-link-btn"
                  onClick={onDisableWebDAV}
                >
                  {isZh ? "停用 WebDAV" : "Disable WebDAV"}
                </button>
              </div>
            )}

            <div className="cloud-advanced-wrap">
              <button
                type="button"
                className="cloud-advanced-toggle"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
              >
                <span>{advancedOpen ? "▾" : "▸"}</span>
                <span>{isZh ? "门禁变量与高级详情" : "Vault gate & advanced details"}</span>
              </button>

              {advancedOpen && (
                <div className="cloud-advanced-panel">
                  {syncState.allowedVaultEntry && (
                    <div className="share-ttl-section">
                      <span className="share-field-label">
                        {isZh
                          ? "SYNC_ALLOWED_VAULTS（仅含哈希，不含解密密钥）"
                          : "SYNC_ALLOWED_VAULTS (hash only, no decryption key)"}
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
                      ? "配对新设备时，请输入你事先保存在密码管理器中的 Sync Key（本机不存明文密钥）。"
                      : "To pair another device, enter the Sync Key saved in your password manager (never stored in plaintext locally)."}
                  </p>
                </div>
              )}
            </div>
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
                        ? "步骤 1：保存你的 256-bit Sync Key（务必存入密码管理器）"
                        : "Step 1: Save your 256-bit Sync Key in a password manager"}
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
                        ? "步骤 2（公网部署）：配置 Cloudflare 环境变量 SYNC_ALLOWED_VAULTS"
                        : "Step 2 (Production): Set SYNC_ALLOWED_VAULTS in Cloudflare"}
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
                      ? "请到 Cloudflare Worker 的 Settings → Variables & Secrets（立即生效）或 Build → Variables（需重新部署）添加 SYNC_ALLOWED_VAULTS 后重试。"
                      : "Add SYNC_ALLOWED_VAULTS in Cloudflare Worker Settings → Variables & Secrets (instant) or Build → Variables (redeploy required), then retry."}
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
