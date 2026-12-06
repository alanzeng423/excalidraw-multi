import { useEffect, useMemo, useState } from "react";
import { PDF_PAGE_PRESETS, extractOrderedFrames } from "./presentationCore";
import { downloadPdfBytes, exportBoardToPdf } from "./pdfExport";

export default function PdfExportModal({
  api,
  boardTitle,
  isZh = true,
  dark = false,
  readOnly = false,
  onMoveFrame,
  onToggleFrameHidden,
  onClose,
}) {
  const initialFrames = useMemo(() => {
    const els = api?.getSceneElements?.() || [];
    return extractOrderedFrames(els, { isZh, includeHidden: true });
  }, [api, isZh]);

  const [frames, setFrames] = useState(initialFrames);
  const [mode, setMode] = useState(() =>
    initialFrames.length > 0 ? "frames" : "full"
  );
  const [pageSize, setPageSize] = useState("auto");
  const [scale, setScale] = useState(2);
  const [marginPt, setMarginPt] = useState(16);
  const [themeMode, setThemeMode] = useState("canvas");
  const [showFrameName, setShowFrameName] = useState(false);
  const [showFrameOutline, setShowFrameOutline] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !exporting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, exporting]);

  const refreshFrames = () => {
    const els = api?.getSceneElements?.() || [];
    setFrames(extractOrderedFrames(els, { isZh, includeHidden: true }));
  };

  const handleMove = (frameId, delta) => {
    if (readOnly) return;
    onMoveFrame?.(frameId, delta);
    requestAnimationFrame(refreshFrames);
  };

  const handleToggle = (frameId) => {
    if (readOnly) return;
    onToggleFrameHidden?.(frameId);
    requestAnimationFrame(refreshFrames);
  };

  const activeFrames = useMemo(
    () => frames.filter((f) => !f.hidden),
    [frames]
  );

  const handleExport = async () => {
    if (!api || exporting) return;
    setExporting(true);
    setError("");
    setProgress({ current: 0, total: mode === "frames" ? activeFrames.length : 1, label: "" });

    try {
      const pdfBytes = await exportBoardToPdf({
        elements: api.getSceneElements(),
        appState: api.getAppState(),
        files: api.getFiles(),
        title: boardTitle || "Board",
        mode,
        frameIds: mode === "frames" ? activeFrames.map((f) => f.id) : null,
        pageSize,
        scale,
        marginPt,
        themeMode,
        showFrameName,
        showFrameOutline,
        isZh,
        onProgress: setProgress,
      });
      downloadPdfBytes(pdfBytes, boardTitle || "Board");
      onClose();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setExporting(false);
      setProgress(null);
    }
  };

  return (
    <div
      className={`modal-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "导出为 PDF" : "Export to PDF"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !exporting) onClose();
      }}
    >
      <div className="island modal-card pdf-export-modal">
        <div className="modal-head">
          <div>
            <h3>{isZh ? "导出为 PDF" : "Export to PDF"}</h3>
            <p className="modal-sub">
              {isZh
                ? "本地高清渲染，完整保留中文字体、Markdown、表格与 PDF 书签目录"
                : "Client-side HD rendering with CJK fonts, Markdown, tables & PDF bookmarks"}
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            disabled={exporting}
            aria-label={isZh ? "关闭" : "Close"}
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Export mode selector */}
        <div className="pdf-exp-modes">
          <button
            type="button"
            className={`pdf-exp-mode-btn ${mode === "frames" ? "active" : ""}`}
            disabled={frames.length === 0 || exporting}
            onClick={() => setMode("frames")}
          >
            <span className="pdf-exp-mode-title">
              {isZh ? "按画框分页（幻灯片）" : "Frames as Slides"}
            </span>
            <span className="pdf-exp-mode-sub">
              {frames.length > 0
                ? isZh
                  ? `${activeFrames.length} / ${frames.length} 个画框，每帧一页`
                  : `${activeFrames.length} of ${frames.length} frames, 1 per page`
                : isZh
                  ? "当前画板暂无画框 (按 F 创建)"
                  : "No Frames on board (press F)"}
            </span>
          </button>
          <button
            type="button"
            className={`pdf-exp-mode-btn ${mode === "full" ? "active" : ""}`}
            disabled={exporting}
            onClick={() => setMode("full")}
          >
            <span className="pdf-exp-mode-title">
              {isZh ? "整板导出（单页）" : "Full Board (Single Page)"}
            </span>
            <span className="pdf-exp-mode-sub">
              {isZh ? "将整个画板内容完整导出为一页" : "Export all canvas elements on one page"}
            </span>
          </button>
        </div>

        {/* Frame order & visibility picker */}
        {mode === "frames" && frames.length > 0 && (
          <div className="pdf-exp-frames-box">
            <div className="pdf-exp-frames-head">
              <span>{isZh ? "页面顺序与可见性" : "Slide order & selection"}</span>
              <span className="pdf-exp-frames-hint">
                {isZh ? "同步应用于演示模式" : "Shared with Presentation Mode"}
              </span>
            </div>
            <div className="pdf-exp-frames-list">
              {frames.map((f, idx) => (
                <div
                  key={f.id}
                  className={`pdf-exp-frame-row ${f.hidden ? "is-hidden" : ""}`}
                >
                  <label className="pdf-exp-frame-check">
                    <input
                      type="checkbox"
                      checked={!f.hidden}
                      disabled={readOnly || exporting}
                      onChange={() => handleToggle(f.id)}
                    />
                    <span className="pdf-exp-frame-num">
                      {f.hidden ? "—" : f.slideNumber}
                    </span>
                    <span className="pdf-exp-frame-name">{f.name}</span>
                  </label>
                  {!readOnly && (
                    <div className="present-slide-actions">
                      <button
                        type="button"
                        className="present-mini-btn"
                        disabled={idx === 0 || exporting}
                        onClick={() => handleMove(f.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="present-mini-btn"
                        disabled={idx === frames.length - 1 || exporting}
                        onClick={() => handleMove(f.id, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Options grid */}
        <div className="pdf-exp-options">
          <label className="field">
            <span>{isZh ? "页面尺寸" : "Page size"}</span>
            <select
              value={pageSize}
              disabled={exporting}
              onChange={(e) => setPageSize(e.target.value)}
            >
              {Object.values(PDF_PAGE_PRESETS).map((p) => (
                <option key={p.id} value={p.id}>
                  {isZh ? p.zh : p.en}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>{isZh ? "主题与背景" : "Theme & background"}</span>
            <select
              value={themeMode}
              disabled={exporting}
              onChange={(e) => setThemeMode(e.target.value)}
            >
              <option value="canvas">{isZh ? "跟随当前画布" : "Match canvas"}</option>
              <option value="light">{isZh ? "纯白浅色（适合打印）" : "Light white (print)"}</option>
              <option value="dark">{isZh ? "深色模式" : "Dark mode"}</option>
            </select>
          </label>

          <label className="field">
            <span>{isZh ? "清晰度 (DPI)" : "Resolution"}</span>
            <select
              value={scale}
              disabled={exporting}
              onChange={(e) => setScale(Number(e.target.value))}
            >
              <option value={1.5}>{isZh ? "标准 1.5x（体积小）" : "Standard 1.5x"}</option>
              <option value={2}>{isZh ? "高清 2x（推荐）" : "HD 2x (Recommended)"}</option>
              <option value={3}>{isZh ? "超清 3x（细节最佳）" : "Ultra 3x"}</option>
            </select>
          </label>

          <label className="field">
            <span>{isZh ? "页边距" : "Page margin"}</span>
            <select
              value={marginPt}
              disabled={exporting}
              onChange={(e) => setMarginPt(Number(e.target.value))}
            >
              <option value={0}>{isZh ? "无边距 (0pt)" : "None (0pt)"}</option>
              <option value={16}>{isZh ? "适中 (16pt)" : "Compact (16pt)"}</option>
              <option value={32}>{isZh ? "宽裕 (32pt)" : "Wide (32pt)"}</option>
            </select>
          </label>
        </div>

        {mode === "frames" && (
          <div className="check-group">
            <label className="check-item">
              <input
                type="checkbox"
                checked={showFrameName}
                disabled={exporting}
                onChange={(e) => setShowFrameName(e.target.checked)}
              />
              <span>{isZh ? "在页面上显示画框标题" : "Show frame title on slides"}</span>
            </label>
            <label className="check-item">
              <input
                type="checkbox"
                checked={showFrameOutline}
                disabled={exporting}
                onChange={(e) => setShowFrameOutline(e.target.checked)}
              />
              <span>{isZh ? "保留画框外边框线" : "Keep frame outline border"}</span>
            </label>
          </div>
        )}

        {progress && (
          <div className="pdf-exp-progress">
            <div className="pdf-exp-progress-text">
              {isZh
                ? `正在渲染第 ${progress.current} / ${progress.total} 页${
                    progress.label ? ` · ${progress.label}` : ""
                  }…`
                : `Rendering page ${progress.current} / ${progress.total}${
                    progress.label ? ` · ${progress.label}` : ""
                  }…`}
            </div>
            <div className="pdf-exp-progress-bar">
              <div
                style={{
                  width: `${Math.round(
                    ((progress.current || 0) / Math.max(1, progress.total || 1)) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {error && <div className="modal-feedback err">{error}</div>}

        <div className="modal-actions">
          <div className="modal-actions-right" style={{ marginLeft: "auto" }}>
            <button
              type="button"
              className="tool-btn outline"
              disabled={exporting}
              onClick={onClose}
            >
              {isZh ? "取消" : "Cancel"}
            </button>
            <button
              type="button"
              className="tool-btn primary"
              disabled={
                exporting || (mode === "frames" && activeFrames.length === 0)
              }
              onClick={handleExport}
            >
              {exporting
                ? isZh
                  ? "生成中…"
                  : "Exporting…"
                : mode === "frames"
                  ? isZh
                    ? `导出 ${activeFrames.length} 页 PDF`
                    : `Export ${activeFrames.length}-page PDF`
                  : isZh
                    ? "导出整板 PDF"
                    : "Export PDF"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
