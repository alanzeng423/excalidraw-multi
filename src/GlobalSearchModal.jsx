import { useEffect, useMemo, useRef, useState } from "react";
import { loadWorkspaceSearchIndex } from "./storage";
import { searchWorkspaceDocs } from "./searchCore";

const FILTER_TABS = [
  { id: "all", zh: "全部", en: "All" },
  { id: "board", zh: "画板", en: "Boards" },
  { id: "text", zh: "文字与标题", en: "Text" },
  { id: "markdown", zh: "Markdown", en: "Markdown" },
  { id: "table", zh: "表格", en: "Tables" },
  { id: "frame", zh: "画框", en: "Frames" },
];

function formatRelativeDate(ts, isZh) {
  if (!ts) return "";
  const diffMs = Date.now() - ts;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return isZh ? "刚刚" : "Just now";
  if (mins < 60) return isZh ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isZh ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return isZh ? `${days} 天前` : `${days}d ago`;
  return new Date(ts).toLocaleDateString(isZh ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
  });
}

function getKindBadge(hit, isZh) {
  switch (hit.kind) {
    case "board":
      return isZh ? "画板" : "Board";
    case "frame":
      return isZh ? "画框" : "Frame";
    case "heading":
      return hit.level ? `H${hit.level}` : isZh ? "标题" : "Heading";
    case "markdown":
      return "MD";
    case "table":
      return isZh ? "表格" : "Table";
    default:
      return isZh ? "文本" : "Text";
  }
}

export default function GlobalSearchModal({
  isZh = true,
  dark = false,
  activeBoardId = null,
  liveBoardDoc = null,
  onSelectHit,
  onClose,
}) {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [indexData, setIndexData] = useState({
    docs: [],
    boards: [],
    folders: [],
    loading: true,
  });
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    loadWorkspaceSearchIndex()
      .then((res) => {
        if (cancelled) return;
        setIndexData({
          docs: res.docs || [],
          boards: res.boards || [],
          folders: res.folders || [],
          loading: false,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setIndexData((prev) => ({ ...prev, loading: false }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Merge in-memory unsaved edits of the active board so newly typed text is searchable instantly
  const mergedDocs = useMemo(() => {
    if (!liveBoardDoc || !liveBoardDoc.boardId) return indexData.docs;
    let replaced = false;
    const next = indexData.docs.map((d) => {
      if (d.boardId === liveBoardDoc.boardId) {
        replaced = true;
        return {
          ...d,
          ...liveBoardDoc,
          folderId: d.folderId ?? liveBoardDoc.folderId ?? null,
        };
      }
      return d;
    });
    if (!replaced) next.unshift(liveBoardDoc);
    return next;
  }, [indexData.docs, liveBoardDoc]);

  const partiallyIndexed = useMemo(
    () => mergedDocs.some((d) => d?.truncated),
    [mergedDocs]
  );

  const hits = useMemo(
    () =>
      searchWorkspaceDocs(mergedDocs, query, {
        folders: indexData.folders,
        activeBoardId,
        kindFilter,
        maxPerBoard: 4,
        limit: 48,
      }),
    [mergedDocs, query, indexData.folders, activeBoardId, kindFilter]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, kindFilter]);

  useEffect(() => {
    const safe = Math.min(activeIndex, Math.max(0, hits.length - 1));
    if (safe !== activeIndex) setActiveIndex(safe);
  }, [activeIndex, hits.length]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector(
      `[data-search-idx="${activeIndex}"]`
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  const handleChoose = (hit) => {
    if (!hit) return;
    onSelectHit?.(hit, indexData.boards);
    onClose?.();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (hits.length > 0) {
        setActiveIndex((i) => (i + 1) % hits.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length > 0) {
        setActiveIndex((i) => (i - 1 + hits.length) % hits.length);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (hits[activeIndex]) {
        handleChoose(hits[activeIndex]);
      }
    }
  };

  const hasQuery = query.trim().length > 0;

  return (
    <div
      className={`modal-backdrop gsearch-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "跨画板全文搜索" : "Global full-text search"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="island gsearch-dialog">
        {/* Search bar */}
        <div className="gsearch-input-row">
          <svg
            className="gsearch-icon"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            className="gsearch-input"
            type="text"
            value={query}
            placeholder={
              isZh
                ? "搜索所有画板标题、笔记文本、Markdown、表格或画框…"
                : "Search boards, text, Markdown, tables, or frames…"
            }
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="gsearch-clear"
              aria-label={isZh ? "清空" : "Clear"}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
          <kbd className="gsearch-esc-kbd">Esc</kbd>
        </div>

        {/* Kind filters */}
        {hasQuery && (
          <div className="gsearch-filters" role="tablist">
            {FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={kindFilter === tab.id}
                className={`gsearch-filter-pill ${
                  kindFilter === tab.id ? "active" : ""
                }`}
                onClick={() => {
                  setKindFilter(tab.id);
                  inputRef.current?.focus();
                }}
              >
                {isZh ? tab.zh : tab.en}
              </button>
            ))}
          </div>
        )}

        {/* Results list */}
        <div className="gsearch-results" ref={listRef}>
          {indexData.loading ? (
            <div className="gsearch-empty">
              {isZh ? "正在索引工作区画板…" : "Indexing workspace boards…"}
            </div>
          ) : hits.length === 0 ? (
            <div className="gsearch-empty">
              {hasQuery
                ? isZh
                  ? `未找到包含「${query.trim()}」的内容${
                      partiallyIndexed ? "（部分超大画板只建立了部分索引）" : ""
                    }`
                  : `No matches found for "${query.trim()}"${
                      partiallyIndexed ? " (some very large boards are only partly indexed)" : ""
                    }`
                : isZh
                  ? "暂无画板"
                  : "No boards yet"}
            </div>
          ) : (
            <>
              <div className="gsearch-section-label">
                {hasQuery
                  ? isZh
                    ? `找到 ${hits.length} 条匹配结果`
                    : `${hits.length} match${hits.length === 1 ? "" : "es"}`
                  : isZh
                    ? "最近打开的画板"
                    : "Recent boards"}
              </div>
              {hits.map((hit, idx) => (
                <button
                  key={hit.id}
                  type="button"
                  data-search-idx={idx}
                  className={`gsearch-row ${idx === activeIndex ? "is-active" : ""}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handleChoose(hit)}
                >
                  <span className={`gsearch-kind-badge is-${hit.kind}`}>
                    {getKindBadge(hit, isZh)}
                  </span>
                  <div className="gsearch-row-body">
                    <div className="gsearch-row-snippet">
                      {hit.snippet.map((seg, i) =>
                        seg.match ? (
                          <mark key={i} className="gsearch-mark">
                            {seg.text}
                          </mark>
                        ) : (
                          <span key={i}>{seg.text}</span>
                        )
                      )}
                    </div>
                    <div className="gsearch-row-meta">
                      <span className="gsearch-board-name">{hit.boardTitle}</span>
                      {hit.isCurrentBoard && (
                        <span className="gsearch-cur-pill">
                          {isZh ? "当前画板" : "Current"}
                        </span>
                      )}
                      {hit.folderPath && (
                        <span className="gsearch-folder-path">
                          · {hit.folderPath}
                        </span>
                      )}
                      {hit.updatedAt > 0 && (
                        <span className="gsearch-time">
                          · {formatRelativeDate(hit.updatedAt, isZh)}
                        </span>
                      )}
                      {hit.extraBoardMatches > 0 && (
                        <span className="gsearch-more">
                          +{hit.extraBoardMatches}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="gsearch-jump-hint">
                    {hit.elementId
                      ? isZh
                        ? "定位 ↵"
                        : "Focus ↵"
                      : isZh
                        ? "打开 ↵"
                        : "Open ↵"}
                  </span>
                </button>
              ))}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="gsearch-footer">
          <span>
            {isZh
              ? `已索引 ${mergedDocs.length} 个画板（含文本、Markdown、表格、画框）`
              : `${mergedDocs.length} boards indexed (text, Markdown, tables, frames)`}
          </span>
          <span className="gsearch-footer-keys">
            <kbd>↑↓</kbd> {isZh ? "选择" : "Navigate"} · <kbd>↵</kbd>{" "}
            {isZh ? "跳转" : "Open"}
          </span>
        </div>
      </div>
    </div>
  );
}
