import { useEffect, useMemo, useState } from "react";
import { getBoardPath, normalizeBoardSlug } from "./slugCore";

export default function SlugModal({
  board,
  isZh = true,
  isDark = false,
  onSave,
  onClose,
}) {
  const [rawSlug, setRawSlug] = useState(board?.slug || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const preview = useMemo(() => normalizeBoardSlug(rawSlug), [rawSlug]);
  const effectiveRef = preview.valid && preview.slug ? preview.slug : board?.id || "";
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://draw.example.com";
  const fullUrl = `${origin}${getBoardPath(effectiveRef)}`;

  const formatError = (code) => {
    if (code === "taken") {
      return isZh
        ? "该自定义链接已被其他画板占用，请换一个名称。"
        : "This slug is already used by another board.";
    }
    if (code === "reserved") {
      return isZh
        ? "这是系统保留路径，请使用其他名称。"
        : "This slug is reserved. Please choose another.";
    }
    if (code === "not_found") {
      return isZh ? "未找到对应画板。" : "Board not found.";
    }
    return isZh
      ? "链接格式无效（支持字母、数字、中文、连字符 - 与下划线 _）。"
      : "Invalid slug (use letters, numbers, -, or _).";
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!preview.valid) {
      setError(formatError(preview.error));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await onSave(preview.slug);
      if (!res?.ok) {
        setError(formatError(res?.error));
        return;
      }
      onClose();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await onSave("");
      if (!res?.ok) {
        setError(formatError(res?.error));
        return;
      }
      onClose();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <div
      className={`modal-backdrop ${isDark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "自定义画板链接 (Slug)" : "Custom Board Slug"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="island modal-card slug-modal-card" onSubmit={handleSubmit}>
        <div className="modal-head">
          <div>
            <h3>{isZh ? "自定义链接 (Slug)" : "Custom URL Slug"}</h3>
            <p className="modal-sub">
              {isZh
                ? `为「${board?.title || "Untitled"}」设置易记的访问路径，原 ID 链接仍可正常访问`
                : `Set a memorable URL path for "${board?.title || "Untitled"}". The original ID URL continues to work.`}
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            aria-label={isZh ? "关闭" : "Close"}
            onClick={onClose}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="field-grid">
          <label className="field">
            <span>{isZh ? "自定义路径（留空则恢复默认 ID）" : "Custom slug (leave empty to reset)"}</span>
            <div className="slug-input-wrap">
              <span className="slug-input-prefix">/board/</span>
              <input
                type="text"
                autoFocus
                placeholder={isZh ? "例如：roadmap-2026 或 架构图" : "e.g. roadmap-2026"}
                value={rawSlug}
                onChange={(e) => {
                  setRawSlug(e.target.value);
                  setError("");
                }}
              />
            </div>
          </label>

          <div className="slug-preview-row">
            <div className="slug-preview-url" title={fullUrl}>
              {fullUrl}
            </div>
            <button
              type="button"
              className="tool-btn outline compact-btn"
              onClick={handleCopy}
            >
              {copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制链接" : "Copy"}
            </button>
          </div>

          {rawSlug.trim() && preview.valid && preview.slug !== rawSlug.trim() && (
            <div className="slug-hint">
              {isZh
                ? `将自动规范化为：/board/${preview.slug}`
                : `Normalized to: /board/${preview.slug}`}
            </div>
          )}
        </div>

        {error && <div className="modal-feedback err">{error}</div>}

        <div className="modal-foot">
          <div className="modal-foot-left">
            {board?.slug && (
              <button
                type="button"
                className="tool-btn danger-text"
                disabled={saving}
                onClick={handleClear}
              >
                {isZh ? "清除自定义 Slug" : "Clear slug"}
              </button>
            )}
          </div>
          <div className="modal-foot-right">
            <button
              type="button"
              className="tool-btn outline"
              disabled={saving}
              onClick={onClose}
            >
              {isZh ? "取消" : "Cancel"}
            </button>
            <button
              type="submit"
              className="tool-btn primary"
              disabled={saving}
            >
              {saving ? (isZh ? "保存中…" : "Saving…") : isZh ? "保存链接" : "Save slug"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
