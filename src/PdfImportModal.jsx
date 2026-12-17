import { useEffect, useMemo, useRef, useState } from "react";
import { parsePageRange } from "./pdfCore";

const LAYOUT_OPTIONS = [
  { id: "vertical", zh: "纵向排列", en: "Vertical" },
  { id: "horizontal", zh: "横向排列", en: "Horizontal" },
  { id: "grid", zh: "网格（3列）", en: "Grid (3 cols)" },
];

const SCALE_OPTIONS = [
  { value: 2, zh: "标准（2x）", en: "Standard (2x)" },
  { value: 3, zh: "高清（3x）", en: "HD (3x)" },
  { value: 4, zh: "超清（4x）", en: "Ultra (4x)" },
];

export default function PdfImportModal({
  file,
  isZh = true,
  isDark = false,
  cjkFont = "lxgw-wenkai",
  fontFamily = 5,
  startX = 72,
  startY = 120,
  mode = "board", // "board" | "home"
  onImported,
  onClose,
}) {
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [numPages, setNumPages] = useState(0);
  const [rangeMode, setRangeMode] = useState("all"); // "all" | "custom"
  const [customRange, setCustomRange] = useState("");
  const [layout, setLayout] = useState("vertical");
  const [scale, setScale] = useState(3);
  const [locked, setLocked] = useState(true);
  const [addPageHeadings, setAddPageHeadings] = useState(true);
  const [importing, setImporting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState(null); // { current, total, pageNumber }

  const pdfDocRef = useRef(null);
  const disposePdfRef = useRef(null);
  const abortRef = useRef(null);
  const importRunIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      importRunIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingInfo(true);
    setLoadError("");
    setNumPages(0);

    (async () => {
      try {
        const mod = await import("./pdfImport");
        const info = await mod.inspectPdfFile(file);
        if (cancelled) {
          info.dispose();
          return;
        }
        pdfDocRef.current = info.pdfDoc;
        disposePdfRef.current = info.dispose;
        setNumPages(info.numPages);
        setAddPageHeadings(info.numPages > 1);
        if (info.numPages > 20) {
          setRangeMode("custom");
          setCustomRange("1-10");
        } else {
          setRangeMode("all");
          setCustomRange(`1-${info.numPages}`);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            isZh
              ? `无法读取 PDF 文件：${err?.message || err}`
              : `Failed to read PDF: ${err?.message || err}`
          );
        }
      } finally {
        if (!cancelled) setLoadingInfo(false);
      }
    })();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      disposePdfRef.current?.();
      disposePdfRef.current = null;
      pdfDocRef.current = null;
    };
  }, [file, isZh]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !importing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [importing, onClose]);

  const parsedRange = useMemo(() => {
    if (!numPages) return { valid: false, pages: [], error: "empty_pdf" };
    if (rangeMode === "all") {
      return parsePageRange("all", numPages);
    }
    return parsePageRange(customRange, numPages);
  }, [numPages, rangeMode, customRange]);

  const rangeErrorText = useMemo(() => {
    if (!numPages || parsedRange.valid) return "";
    if (parsedRange.error === "out_of_range") {
      return isZh
        ? `页码超出范围（有效范围：1 - ${numPages}）`
        : `Page number out of range (valid: 1 - ${numPages})`;
    }
    return isZh
      ? "页码格式无效，示例：1-5, 8, 10-12"
      : "Invalid page range, e.g. 1-5, 8, 10-12";
  }, [numPages, parsedRange, isZh]);

  const handleCancel = () => {
    if (importing) {
      if (!cancelling) {
        setCancelling(true);
        abortRef.current?.abort();
      }
      return;
    }
    onClose();
  };

  const handleStartImport = async (e) => {
    e.preventDefault();
    if (!pdfDocRef.current || !parsedRange.valid || importing) return;

    const runId = importRunIdRef.current + 1;
    importRunIdRef.current = runId;
    const controller = new AbortController();
    abortRef.current = controller;
    setImporting(true);
    setCancelling(false);
    setLoadError("");
    setProgress({
      current: 0,
      total: parsedRange.pages.length,
      pageNumber: parsedRange.pages[0],
    });

    try {
      const mod = await import("./pdfImport");
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        importRunIdRef.current !== runId
      ) {
        return;
      }
      const result = await mod.renderPdfPagesToExcalidraw(pdfDocRef.current, {
        fileName: file.name || "document.pdf",
        pageNumbers: parsedRange.pages,
        scale,
        layout,
        startX,
        startY,
        locked,
        addPageHeadings,
        isZh,
        isDark,
        cjkFont,
        fontFamily,
        onProgress: (nextProg) => {
          if (
            !controller.signal.aborted &&
            mountedRef.current &&
            importRunIdRef.current === runId
          ) {
            setProgress(nextProg);
          }
        },
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        importRunIdRef.current !== runId
      ) {
        return;
      }
      await onImported(result, file);
      if (mountedRef.current && importRunIdRef.current === runId) {
        onClose();
      }
    } catch (err) {
      if (
        err?.name !== "AbortError" &&
        !controller.signal.aborted &&
        mountedRef.current &&
        importRunIdRef.current === runId
      ) {
        setLoadError(
          isZh
            ? `导入失败：${err?.message || err}`
            : `Import failed: ${err?.message || err}`
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (mountedRef.current && importRunIdRef.current === runId) {
        setImporting(false);
        setCancelling(false);
        setProgress(null);
      }
    }
  };

  const pct =
    progress && progress.total > 0
      ? Math.round((progress.current / progress.total) * 100)
      : 0;

  return (
    <div
      className={`modal-backdrop ${isDark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "导入 PDF 文件" : "Import PDF"}
      onClick={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
    >
      <form className="island modal-card pdf-modal-card" onSubmit={handleStartImport}>
        <div className="modal-head">
          <div>
            <h3>{isZh ? "导入 PDF" : "Import PDF"}</h3>
            <p className="modal-sub">
              {file?.name || "document.pdf"}
              {numPages > 0 &&
                (isZh ? ` · 共 ${numPages} 页` : ` · ${numPages} pages`)}
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            disabled={importing}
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

        {loadingInfo ? (
          <div className="pdf-loading-state">
            {isZh ? "正在解析 PDF 文档…" : "Reading PDF document…"}
          </div>
        ) : loadError && !numPages ? (
          <div className="modal-feedback err">{loadError}</div>
        ) : (
          <>
            <div className="field-grid">
              <div className="field">
                <span>{isZh ? "导入页码" : "Pages"}</span>
                <div className="pdf-seg-group">
                  <button
                    type="button"
                    disabled={importing}
                    className={`pdf-seg-btn ${rangeMode === "all" ? "active" : ""}`}
                    onClick={() => setRangeMode("all")}
                  >
                    {isZh ? `全部（${numPages} 页）` : `All (${numPages})`}
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    className={`pdf-seg-btn ${rangeMode === "custom" ? "active" : ""}`}
                    onClick={() => setRangeMode("custom")}
                  >
                    {isZh ? "指定范围" : "Custom range"}
                  </button>
                </div>
                {rangeMode === "custom" && (
                  <input
                    type="text"
                    disabled={importing}
                    placeholder={isZh ? "例如：1-5, 8, 10-12" : "e.g. 1-5, 8, 10-12"}
                    value={customRange}
                    onChange={(e) => setCustomRange(e.target.value)}
                  />
                )}
                {rangeErrorText && (
                  <span className="pdf-field-err">{rangeErrorText}</span>
                )}
              </div>

              <div className="field">
                <span>{isZh ? "页面排布" : "Layout"}</span>
                <div className="pdf-seg-group">
                  {LAYOUT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={importing}
                      className={`pdf-seg-btn ${layout === opt.id ? "active" : ""}`}
                      onClick={() => setLayout(opt.id)}
                    >
                      {isZh ? opt.zh : opt.en}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <span>{isZh ? "渲染清晰度" : "Resolution"}</span>
                <div className="pdf-seg-group">
                  {SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={importing}
                      className={`pdf-seg-btn ${scale === opt.value ? "active" : ""}`}
                      onClick={() => setScale(opt.value)}
                    >
                      {isZh ? opt.zh : opt.en}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="check-group">
              <label className="check-item">
                <input
                  type="checkbox"
                  disabled={importing}
                  checked={locked}
                  onChange={(e) => setLocked(e.target.checked)}
                />
                <span>
                  {isZh
                    ? "导入后锁定页面位置（方便直接在 PDF 上画笔/文字批注）"
                    : "Lock page images in place (easy to annotate on top)"}
                </span>
              </label>
              <label className="check-item">
                <input
                  type="checkbox"
                  disabled={importing}
                  checked={addPageHeadings}
                  onChange={(e) => setAddPageHeadings(e.target.checked)}
                />
                <span>
                  {isZh
                    ? "为每页添加页码标题（自动同步到左侧「大纲」便于跳页）"
                    : "Add page headings (clickable in left Outline)"}
                </span>
              </label>
            </div>

            {importing && progress && (
              <div className="pdf-progress-wrap" role="status" aria-live="polite">
                <div className="pdf-progress-head">
                  <span>
                    {isZh
                      ? `正在渲染第 ${progress.current} / ${progress.total} 页（P${progress.pageNumber}）…`
                      : `Rendering page ${progress.current} / ${progress.total} (P${progress.pageNumber})…`}
                  </span>
                  <span>{pct}%</span>
                </div>
                <div className="pdf-progress-track">
                  <div className="pdf-progress-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}

            {loadError && <div className="modal-feedback err">{loadError}</div>}
          </>
        )}

        <div className="modal-foot">
          <div className="modal-foot-left">
            {parsedRange.valid && !importing && (
              <span className="pdf-summary-hint">
                {mode === "home"
                  ? isZh
                    ? `将新建画板并导入 ${parsedRange.pages.length} 页`
                    : `Creates a new board with ${parsedRange.pages.length} page(s)`
                  : isZh
                    ? `将插入 ${parsedRange.pages.length} 页到当前画板`
                    : `Inserts ${parsedRange.pages.length} page(s) into this board`}
              </span>
            )}
          </div>
          <div className="modal-foot-right">
            <button
              type="button"
              className="tool-btn outline"
              disabled={cancelling}
              onClick={handleCancel}
            >
              {cancelling
                ? isZh
                  ? "正在取消…"
                  : "Cancelling…"
                : importing
                  ? isZh
                    ? "取消渲染"
                    : "Cancel"
                  : isZh
                    ? "取消"
                    : "Cancel"}
            </button>
            <button
              type="submit"
              className="tool-btn primary"
              disabled={loadingInfo || !parsedRange.valid || importing}
            >
              {importing
                ? cancelling
                  ? isZh
                    ? "取消中…"
                    : "Cancelling…"
                  : isZh
                    ? "导入中…"
                    : "Importing…"
                : parsedRange.pages.length > 0
                  ? isZh
                    ? `导入 ${parsedRange.pages.length} 页`
                    : `Import ${parsedRange.pages.length} page(s)`
                  : isZh
                    ? "导入"
                    : "Import"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
