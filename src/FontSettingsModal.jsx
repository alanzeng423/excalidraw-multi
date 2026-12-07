import { useEffect, useState } from "react";
import {
  CJK_FONTS,
  DEFAULT_LATIN_FONT_FAMILY,
  LATIN_FONT_OPTIONS,
  ensureCjkFontLoaded,
  ensurePreviewFontsLoaded,
  getCjkFontById,
  getDefaultCjkFontId,
  getDefaultLatinFontFamily,
  onCjkFontLoaded,
  setDefaultCjkFontId,
  setDefaultLatinFontFamily,
} from "./cjkFonts";

const PREVIEW_SAMPLE_ZH =
  "你好 Excalidraw 2026 · 默认字体预览 会议纪要、架构草图与待办清单";

export default function FontSettingsModal({
  isZh = true,
  isDark = false,
  onClose,
  onApplied,
}) {
  const [cjkId, setCjkId] = useState(() => getDefaultCjkFontId());
  const [latinId, setLatinId] = useState(() => getDefaultLatinFontFamily());
  const [, setFontTick] = useState(0);

  useEffect(() => {
    ensurePreviewFontsLoaded(PREVIEW_SAMPLE_ZH);
    for (const f of CJK_FONTS) {
      if (f.cssUrl) ensureCjkFontLoaded(f.id, f.zh);
    }
    return onCjkFontLoaded(() => setFontTick((v) => v + 1));
  }, []);

  useEffect(() => {
    ensureCjkFontLoaded(cjkId, PREVIEW_SAMPLE_ZH);
  }, [cjkId]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const activeCjk = getCjkFontById(cjkId);
  const activeLatin =
    LATIN_FONT_OPTIONS.find((opt) => opt.id === latinId) || LATIN_FONT_OPTIONS[0];

  const handleSelectCjk = (id) => {
    setCjkId(id);
    setDefaultCjkFontId(id);
    onApplied?.({ cjkFontId: id, latinFontFamily: latinId });
  };

  const handleSelectLatin = (id) => {
    setLatinId(id);
    setDefaultLatinFontFamily(id);
    onApplied?.({ cjkFontId: cjkId, latinFontFamily: id });
  };

  const handleReset = () => {
    setCjkId("lxgw-wenkai");
    setLatinId(DEFAULT_LATIN_FONT_FAMILY);
    setDefaultCjkFontId("lxgw-wenkai");
    setDefaultLatinFontFamily(DEFAULT_LATIN_FONT_FAMILY);
    onApplied?.({
      cjkFontId: "lxgw-wenkai",
      latinFontFamily: DEFAULT_LATIN_FONT_FAMILY,
    });
  };

  const standardCjk = CJK_FONTS.filter((f) => f.group === "standard");
  const handwritingCjk = CJK_FONTS.filter((f) => f.group === "handwriting");
  const previewStack = `"${activeLatin.name}", ${activeCjk.stack}, sans-serif`;

  return (
    <div
      className={`modal-backdrop ${isDark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "默认字体设置" : "Default Font Settings"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="island modal-card font-modal-card">
        <div className="modal-head">
          <div>
            <h3>{isZh ? "默认字体设置" : "Default Fonts"}</h3>
            <p className="modal-sub">
              {isZh
                ? "新建画板、起始笔记框、新增文本与交互表格会自动使用此默认字体"
                : "Applied automatically to new boards, note boxes, text, and tables"}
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

        {/* Live bilingual preview */}
        <div className="font-preview-box" style={{ fontFamily: previewStack }}>
          <div className="font-preview-title">
            {isZh ? "你好 Excalidraw 2026 · 默认字体预览" : "Hello Excalidraw 2026 · Font Preview"}
          </div>
          <div className="font-preview-sub">
            {isZh
              ? "The quick brown fox jumps over 123 — 会议纪要、架构草图与待办清单"
              : "The quick brown fox jumps over 123 — Notes, diagrams & tables"}
          </div>
        </div>

        <div className="font-modal-scroll">
          {/* Latin / English font family */}
          <div className="font-section">
            <div className="font-section-label">
              {isZh
                ? `英文 / 数字字体（${LATIN_FONT_OPTIONS.length} 款）`
                : `Latin / English Font (${LATIN_FONT_OPTIONS.length})`}
            </div>
            <div className="font-option-grid">
              {LATIN_FONT_OPTIONS.map((opt) => {
                const active = opt.id === latinId;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`font-option-btn ${active ? "active" : ""}`}
                    onClick={() => handleSelectLatin(opt.id)}
                  >
                    <span
                      className="font-option-name"
                      style={{ fontFamily: opt.previewFamily }}
                    >
                      {isZh ? opt.zh : opt.en}
                    </span>
                    <span className="font-option-tag">
                      {isZh ? opt.tagZh : opt.tagEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* CJK font family */}
          <div className="font-section">
            <div className="font-section-label">
              {isZh
                ? `中文字体 · 常用（${standardCjk.length} 款）`
                : `Chinese Font · Standard (${standardCjk.length})`}
            </div>
            <div className="font-option-grid">
              {standardCjk.map((f) => {
                const active = f.id === cjkId;
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={`font-option-btn ${active ? "active" : ""}`}
                    onClick={() => handleSelectCjk(f.id)}
                  >
                    <span
                      className="font-option-name"
                      style={{ fontFamily: f.stack }}
                    >
                      {isZh ? f.zh : f.en}
                    </span>
                    <span className="font-option-tag">
                      {isZh ? f.tagZh : f.tagEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="font-section">
            <div className="font-section-label">
              {isZh
                ? `中文字体 · 手写（${handwritingCjk.length} 款）`
                : `Chinese Font · Handwriting (${handwritingCjk.length})`}
            </div>
            <div className="font-option-grid">
              {handwritingCjk.map((f) => {
                const active = f.id === cjkId;
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={`font-option-btn ${active ? "active" : ""}`}
                    onClick={() => handleSelectCjk(f.id)}
                  >
                    <span
                      className="font-option-name"
                      style={{ fontFamily: f.stack }}
                    >
                      {isZh ? f.zh : f.en}
                    </span>
                    <span className="font-option-tag">
                      {isZh ? f.tagZh : f.tagEn}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <div className="modal-foot-left">
            <button
              type="button"
              className="tool-btn outline"
              onClick={handleReset}
            >
              {isZh ? "恢复默认" : "Reset defaults"}
            </button>
          </div>
          <div className="modal-foot-right">
            <button type="button" className="tool-btn primary" onClick={onClose}>
              {isZh ? "完成" : "Done"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
