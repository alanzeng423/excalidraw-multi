import { useCallback, useEffect, useMemo, useState } from "react";
import {
  channel,
  createBoard,
  createFolder,
  listBoards,
  listFolders,
  onStorageEvent,
} from "./storage";
import { scheduleAutoSync } from "./webdav";
import { ENGLISH_FONT_FAMILIES, getCjkFontById } from "./cjkFonts";
import { jumpToOutlineItem } from "./outlineCore";

function formatDefaultBoardTitle() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `Board ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function BoardSidebar({
  open,
  isMobile = false,
  onToggleOpen,
  activeTab,
  onTabChange,
  boardId,
  boardTitle,
  boardSlug,
  isDark,
  isZh,
  readOnly,
  api,
  outlineItems,
  orderedFrames = [],
  hasPropsPanel,
  noteAnchor,
  onToggleNotePin,
  onToggleNoteBorder,
  onFocusNoteAnchor,
  onCreateNoteAnchor,
  nativeMd,
  onToggleNativeMd,
  smartGuides,
  onToggleSmartGuides,
  defaultFonts,
  onOpenFontSettings,
  onOpenSlugSettings,
  onOpenHistory,
  onOpenCloudSync,
  onInsertTable,
  onStartPresentation,
  onOpenPdfExport,
  onMoveFrameSlide,
  onToggleFrameHidden,
  onOpenGlobalSearch,
  onSwitchBoard,
  onGoHome,
}) {
  const [boards, setBoards] = useState([]);
  const [folders, setFolders] = useState([]);
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState({});
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [activeOutlineId, setActiveOutlineId] = useState(null);

  const loadDirectory = useCallback(async () => {
    const [bList, fList] = await Promise.all([listBoards(), listFolders()]);
    setBoards(bList || []);
    setFolders(fList || []);
  }, []);

  useEffect(() => {
    loadDirectory();
    const onMsg = () => loadDirectory();
    const offLocal = onStorageEvent((evt) => {
      if (evt?.type === "list" || evt?.type === "deleted" || evt?.type === "trashed" || evt?.type === "restored") {
        loadDirectory();
      }
    });
    channel?.addEventListener("message", onMsg);
    window.addEventListener("focus", onMsg);
    return () => {
      offLocal();
      channel?.removeEventListener("message", onMsg);
      window.removeEventListener("focus", onMsg);
    };
  }, [loadDirectory, boardId, boardTitle, boardSlug]);

  const folderMap = useMemo(() => {
    const m = new Map();
    for (const f of folders) m.set(f.id, f);
    return m;
  }, [folders]);

  const currentBoardMeta = useMemo(
    () => boards.find((b) => b.id === boardId) || null,
    [boards, boardId]
  );

  // Auto-expand ancestor folders of the currently open board
  useEffect(() => {
    if (!currentBoardMeta?.folderId) return;
    const toExpand = {};
    let cur = folderMap.get(currentBoardMeta.folderId);
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      toExpand[cur.id] = false;
      cur = cur.parentId ? folderMap.get(cur.parentId) : null;
    }
    if (Object.keys(toExpand).length > 0) {
      setCollapsed((prev) => ({ ...prev, ...toExpand }));
    }
  }, [currentBoardMeta?.folderId, folderMap]);

  const childrenByParent = useMemo(() => {
    const m = new Map();
    for (const f of folders) {
      const pid = f.parentId && folderMap.has(f.parentId) ? f.parentId : null;
      if (!m.has(pid)) m.set(pid, []);
      m.get(pid).push(f);
    }
    return m;
  }, [folders, folderMap]);

  const boardsByFolder = useMemo(() => {
    const m = new Map();
    for (const b of boards) {
      const fid = b.folderId && folderMap.has(b.folderId) ? b.folderId : null;
      if (!m.has(fid)) m.set(fid, []);
      m.get(fid).push(b);
    }
    return m;
  }, [boards, folderMap]);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return null;
    return boards.filter((b) => (b.title || "").toLowerCase().includes(q));
  }, [boards, search]);

  const handleQuickNewBoard = async (targetFolderId) => {
    const fid =
      targetFolderId !== undefined
        ? targetFolderId
        : currentBoardMeta?.folderId && folderMap.has(currentBoardMeta.folderId)
          ? currentBoardMeta.folderId
          : null;
    const created = await createBoard(formatDefaultBoardTitle(), undefined, fid);
    scheduleAutoSync(2000);
    await loadDirectory();
    onSwitchBoard(created.id);
  };

  const handleCreateFolderSubmit = async () => {
    const name = newFolderName.trim();
    setCreatingFolder(false);
    setNewFolderName("");
    if (!name) return;
    await createFolder(name, null);
    scheduleAutoSync(2000);
    await loadDirectory();
  };

  const closeIfMobile = () => {
    if (isMobile) onToggleOpen?.();
  };

  const handleJumpToOutline = (item) => {
    const jumped = jumpToOutlineItem(api, item);
    if (jumped) {
      setActiveOutlineId(item.id);
      closeIfMobile();
    }
  };

  const renderFolderTree = (parentId = null, depth = 0) => {
    const subFolders = childrenByParent.get(parentId) || [];
    return subFolders.map((folder) => {
      const kids = childrenByParent.get(folder.id) || [];
      const fBoards = boardsByFolder.get(folder.id) || [];
      const isCollapsed = Boolean(collapsed[folder.id]);
      const hasChildren = kids.length > 0 || fBoards.length > 0;

      return (
        <div key={folder.id} className="bsb-tree-branch">
          <div
            className="bsb-folder-row"
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() =>
              setCollapsed((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
            }
          >
            <span
              className={`bsb-chevron ${isCollapsed ? "is-collapsed" : ""} ${
                hasChildren ? "" : "is-empty"
              }`}
              aria-hidden="true"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
            <svg
              className="bsb-folder-ic"
              width="13.5"
              height="13.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.2h7.5A2.5 2.5 0 0 1 21 8.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />
            </svg>
            <span className="bsb-folder-name" title={folder.name}>
              {folder.name}
            </span>
            <span className="bsb-count">{fBoards.length + kids.length}</span>
            <button
              type="button"
              className="bsb-row-add"
              title={isZh ? "在此文件夹新建画板" : "New board in folder"}
              aria-label={isZh ? "在此文件夹新建画板" : "New board in folder"}
              onClick={(e) => {
                e.stopPropagation();
                handleQuickNewBoard(folder.id);
              }}
            >
              +
            </button>
          </div>

          {!isCollapsed && (
            <div
              className="bsb-tree-children"
              style={{ "--tree-guide-x": `${15 + depth * 14}px` }}
            >
              {renderFolderTree(folder.id, depth + 1)}
              {fBoards.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`bsb-board-row ${b.id === boardId ? "active" : ""}`}
                  style={{ paddingLeft: `${41 + depth * 14}px` }}
                  title={b.title}
                  onClick={() => {
                    if (b.id !== boardId) onSwitchBoard(b, boards);
                    closeIfMobile();
                  }}
                >
                  <svg
                    className="bsb-board-ic"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
                    <path d="M14 2v6h6" />
                  </svg>
                  <span className="bsb-board-name">
                    {b.id === boardId ? boardTitle || b.title : b.title}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      );
    });
  };

  if (!open) {
    if (isMobile) return null;
    return (
      <button
        type="button"
        className={`board-sidebar-fab ${isDark ? "is-dark" : ""}`}
        title={isZh ? "展开左边栏：目录 / 大纲 / 属性 (Ctrl+\\)" : "Open sidebar (Ctrl+\\)"}
        aria-label={isZh ? "展开左边栏" : "Open sidebar"}
        onClick={onToggleOpen}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <path d="M9 4v16" />
        </svg>
      </button>
    );
  }

  const unfiledBoards = boardsByFolder.get(null) || [];

  return (
    <>
      {isMobile && (
        <div
          className="bsb-mobile-backdrop"
          onClick={onToggleOpen}
          aria-hidden="true"
        />
      )}
      <aside
        className={`board-sidebar ${isDark ? "is-dark" : ""} ${isMobile ? "is-mobile" : ""}`}
        aria-label={isZh ? "画板工作区边栏" : "Board workspace sidebar"}
      >
      {/* Top header */}
      <div className="bsb-header">
        <button
          type="button"
          className="bsb-brand-btn"
          title={isZh ? "返回全部画板首页" : "Back to all boards"}
          onClick={onGoHome}
        >
          <img src="/favicon.svg" alt="" width="18" height="18" />
          <span>{isZh ? "工作区" : "Workspace"}</span>
        </button>

        <div className="bsb-header-actions">
          {onOpenGlobalSearch && (
            <button
              type="button"
              className="bsb-icon-btn"
              title={isZh ? "跨画板全文搜索 (⌘K / Ctrl+K)" : "Global full-text search (⌘K / Ctrl+K)"}
              aria-label={isZh ? "全局全文搜索" : "Global search"}
              onClick={() => {
                closeIfMobile();
                onOpenGlobalSearch();
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="bsb-icon-btn"
            title={isZh ? "收起左边栏 (Ctrl+\\)" : "Collapse sidebar (Ctrl+\\)"}
            aria-label={isZh ? "收起左边栏" : "Collapse sidebar"}
            onClick={onToggleOpen}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <path d="M9 4v16" />
              <path d="m15 10-2 2 2 2" />
            </svg>
          </button>
        </div>
      </div>

      {/* 3-Tab Switcher: 目录 / 大纲 / 属性 */}
      <div className="bsb-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          className={`bsb-tab ${activeTab === "files" ? "active" : ""}`}
          onClick={() => onTabChange("files")}
        >
          {isZh ? "目录" : "Files"}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "outline"}
          className={`bsb-tab ${activeTab === "outline" ? "active" : ""}`}
          onClick={() => onTabChange("outline")}
        >
          <span>{isZh ? "大纲" : "Outline"}</span>
          {outlineItems.length > 0 && (
            <span className="bsb-tab-badge">{outlineItems.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "props"}
          className={`bsb-tab ${activeTab === "props" ? "active" : ""}`}
          onClick={() => onTabChange("props")}
        >
          <span>
            {isMobile
              ? isZh
                ? "设置"
                : "Prefs"
              : isZh
                ? "属性"
                : "Style"}
          </span>
          {!isMobile && hasPropsPanel && (
            <span className="bsb-tab-dot" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Tab 1: Folders & Boards Directory */}
      {activeTab === "files" && (
        <div className="bsb-body">
          <div className="bsb-files-tools">
            <div className="bsb-search-wrap">
              <svg
                className="bsb-search-ic"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                className="bsb-search-input"
                value={search}
                placeholder={isZh ? "快速切换画板…" : "Jump to board…"}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="bsb-search-clear"
                  aria-label="Clear"
                  onClick={() => setSearch("")}
                >
                  ×
                </button>
              )}
            </div>
            <button
              type="button"
              className="bsb-icon-btn"
              title={isZh ? "新建画板" : "New board"}
              aria-label={isZh ? "新建画板" : "New board"}
              onClick={() => handleQuickNewBoard()}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <button
              type="button"
              className="bsb-icon-btn"
              title={isZh ? "新建文件夹" : "New folder"}
              aria-label={isZh ? "新建文件夹" : "New folder"}
              onClick={() => setCreatingFolder(true)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.2h7.5A2.5 2.5 0 0 1 21 8.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />
                <path d="M12 10.5v5M9.5 13h5" />
              </svg>
            </button>
          </div>

          {creatingFolder && (
            <div className="bsb-new-folder-row">
              <input
                className="bsb-new-folder-input"
                autoFocus
                placeholder={isZh ? "输入文件夹名，回车创建…" : "Folder name…"}
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onBlur={handleCreateFolderSubmit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateFolderSubmit();
                  if (e.key === "Escape") {
                    setCreatingFolder(false);
                    setNewFolderName("");
                  }
                }}
              />
            </div>
          )}

          <div className="bsb-scroll">
            {searchResults !== null ? (
              searchResults.length === 0 ? (
                <div className="bsb-empty">
                  {isZh ? "未找到匹配的画板" : "No matching boards"}
                </div>
              ) : (
                <div className="bsb-flat-list">
                  {searchResults.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={`bsb-board-row ${b.id === boardId ? "active" : ""}`}
                      onClick={() => {
                        if (b.id !== boardId) onSwitchBoard(b, boards);
                        closeIfMobile();
                      }}
                    >
                      <svg className="bsb-board-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
                        <path d="M14 2v6h6" />
                      </svg>
                      <span className="bsb-board-name">
                        {b.id === boardId ? boardTitle || b.title : b.title}
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              <>
                {folders.length > 0 && (
                  <div className="bsb-group">
                    <div className="bsb-group-label">
                      {isZh ? "文件夹" : "Folders"}
                    </div>
                    {renderFolderTree(null, 0)}
                  </div>
                )}

                <div className="bsb-group">
                  <div className="bsb-group-label">
                    {folders.length > 0
                      ? isZh
                        ? "未归类画板"
                        : "Unfiled boards"
                      : isZh
                        ? "全部画板"
                        : "All boards"}
                  </div>
                  {unfiledBoards.length === 0 ? (
                    <div className="bsb-empty-inline">
                      {isZh ? "暂无未归类画板" : "No unfiled boards"}
                    </div>
                  ) : (
                    unfiledBoards.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        className={`bsb-board-row ${b.id === boardId ? "active" : ""}`}
                        title={b.title}
                        onClick={() => {
                          if (b.id !== boardId) onSwitchBoard(b, boards);
                          closeIfMobile();
                        }}
                      >
                        <svg className="bsb-board-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
                          <path d="M14 2v6h6" />
                        </svg>
                        <span className="bsb-board-name">
                          {b.id === boardId ? boardTitle || b.title : b.title}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Live Canvas Outline (H1-H3 + Frames + Tables) */}
      {activeTab === "outline" && (() => {
        const frameById = new Map((orderedFrames || []).map((f, idx) => [f.id, { ...f, idx }]));
        const visibleSlideCount = (orderedFrames || []).filter((f) => !f.hidden).length;
        return (
        <div className="bsb-body">
          <div className="bsb-outline-head">
            <span>{isZh ? "页面大纲" : "Page outline"}</span>
            {!readOnly && (
              noteAnchor ? (
                <button
                  type="button"
                  className="bsb-mini-link"
                  onClick={() => {
                    closeIfMobile();
                    onFocusNoteAnchor?.();
                  }}
                  title={isZh ? "定位到起始笔记区" : "Jump to starting note"}
                >
                  {isZh ? "定位笔记" : "Go to note"}
                </button>
              ) : (
                <button
                  type="button"
                  className="bsb-mini-link"
                  onClick={onCreateNoteAnchor}
                >
                  {isZh ? "+ 起始笔记" : "+ Note box"}
                </button>
              )
            )}
          </div>

          {orderedFrames.length > 0 && (
            <div className="bsb-slides-bar">
              <button
                type="button"
                className="bsb-slides-btn is-primary"
                disabled={visibleSlideCount === 0}
                title={isZh ? "从第一页开始全屏演示 (Alt+P)" : "Start slide presentation (Alt+P)"}
                onClick={() => {
                  closeIfMobile();
                  onStartPresentation?.(null);
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M6 4l15 8-15 8V4z" />
                </svg>
                <span>
                  {isZh ? `演示 (${visibleSlideCount})` : `Present (${visibleSlideCount})`}
                </span>
              </button>
              <button
                type="button"
                className="bsb-slides-btn"
                title={isZh ? "按画框导出多页 PDF" : "Export slides as PDF"}
                onClick={() => {
                  closeIfMobile();
                  onOpenPdfExport?.();
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <path d="M14 2v6h6" />
                </svg>
                <span>PDF</span>
              </button>
            </div>
          )}

          <div className="bsb-scroll">
            {outlineItems.length === 0 ? (
              <div className="bsb-empty">
                <div className="bsb-empty-title">
                  {isZh ? "暂无大纲条目" : "No outline items yet"}
                </div>
                <p className="bsb-empty-desc">
                  {isZh
                    ? "在笔记中输入 # / ## / ### 标题、添加画框（Frame）或插入交互表格后，会自动生成可点击跳转的大纲。"
                    : "Add # / ## / ### headings, Frames, or Tables on the canvas to build a clickable outline."}
                </p>
              </div>
            ) : (
              <div className="bsb-outline-list">
                {outlineItems.map((item) => {
                  const frameInfo =
                    item.kind === "frame" ? frameById.get(item.elementId) : null;
                  if (frameInfo) {
                    return (
                      <div
                        key={item.id}
                        className={`bsb-outline-frame-row ${
                          activeOutlineId === item.id ? "active" : ""
                        } ${frameInfo.hidden ? "is-hidden" : ""}`}
                      >
                        <button
                          type="button"
                          className="bsb-outline-item is-frame"
                          style={{ paddingLeft: `${10 + item.depth * 13}px` }}
                          title={item.text}
                          onClick={() => handleJumpToOutline(item)}
                        >
                          <span className="bsb-slide-pill">
                            {frameInfo.hidden ? "×" : frameInfo.slideNumber}
                          </span>
                          <span className="bsb-ol-text">{item.text}</span>
                        </button>
                        <div className="bsb-frame-actions">
                          {!frameInfo.hidden && (
                            <button
                              type="button"
                              className="bsb-frame-act-btn"
                              title={isZh ? "从此页开始演示" : "Present from this slide"}
                              onClick={() => onStartPresentation?.(frameInfo.id)}
                            >
                              ▶
                            </button>
                          )}
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                className="bsb-frame-act-btn"
                                disabled={frameInfo.idx === 0}
                                title={isZh ? "上移顺序" : "Move earlier"}
                                onClick={() => onMoveFrameSlide?.(frameInfo.id, -1)}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="bsb-frame-act-btn"
                                disabled={frameInfo.idx === orderedFrames.length - 1}
                                title={isZh ? "下移顺序" : "Move later"}
                                onClick={() => onMoveFrameSlide?.(frameInfo.id, 1)}
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className={`bsb-frame-act-btn ${frameInfo.hidden ? "is-off" : ""}`}
                                title={
                                  frameInfo.hidden
                                    ? isZh
                                      ? "取消隐藏（参与演示和 PDF）"
                                      : "Include in slides & PDF"
                                    : isZh
                                      ? "在演示与 PDF 中隐藏"
                                      : "Hide from slides & PDF"
                                }
                                onClick={() => onToggleFrameHidden?.(frameInfo.id)}
                              >
                                {frameInfo.hidden ? "○" : "●"}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`bsb-outline-item is-${item.kind} ${
                        activeOutlineId === item.id ? "active" : ""
                      }`}
                      style={{ paddingLeft: `${10 + item.depth * 13}px` }}
                      title={item.text}
                      onClick={() => handleJumpToOutline(item)}
                    >
                      {item.kind === "table" ? (
                        <span className="bsb-ol-ic is-table" aria-hidden="true">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="4" width="18" height="16" rx="1" />
                            <path d="M3 10h18M9 10v10M15 10v10" />
                          </svg>
                        </span>
                      ) : (
                        <span className={`bsb-ol-tag is-${item.kind}`}>
                          {item.meta}
                        </span>
                      )}
                      <span className="bsb-ol-text">{item.text}</span>
                      {item.kind === "table" && item.meta && (
                        <span className="bsb-ol-meta">{item.meta}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* Tab 3: Docked Excalidraw Properties Slot (or Quick Settings on mobile) */}
      {activeTab === "props" && (
        <div className="bsb-body bsb-props-body">
          {(isMobile || !hasPropsPanel) && (
            <div className="bsb-props-empty">
              <div className="bsb-empty-title">
                {isMobile
                  ? isZh
                    ? "画板偏好与快捷工具"
                    : "Board settings & tools"
                  : isZh
                    ? "属性面板已固定于此"
                    : "Style inspector docked here"}
              </div>
              <p className="bsb-empty-desc">
                {isMobile
                  ? isZh
                    ? "选中元素后请使用底部编辑栏调整样式；下方可快速切换画板设置与常用工具。"
                    : "Use the bottom bar to style selected items; toggle board preferences and tools below."
                  : isZh
                    ? "选中画布上的文字、图形、连线或交互表格，或切换到绘图工具后，样式控件将直接固定在此区域显示。"
                    : "Select any text, shape, or table on the canvas to edit its properties right here without floating overlap."}
              </p>

              {!readOnly && (
                <div className="bsb-quick-prefs">
                  {isMobile && onInsertTable && (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onInsertTable();
                      }}
                    >
                      <span>{isZh ? "插入交互表格" : "Insert table"}</span>
                      <span className="bsb-pref-pill">+</span>
                    </button>
                  )}

                  {isMobile && onOpenCloudSync && (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onOpenCloudSync();
                      }}
                    >
                      <span>{isZh ? "个人云同步 (E2EE)" : "Cloud Sync (E2EE)"}</span>
                      <span className="bsb-pref-pill">{isZh ? "配置" : "Sync"}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className={`bsb-pref-row ${nativeMd ? "is-on" : ""}`}
                    onClick={onToggleNativeMd}
                  >
                    <span>{isZh ? "原生文字 Markdown" : "Native Markdown"}</span>
                    <span className="bsb-pref-pill">
                      {nativeMd ? (isZh ? "已开启" : "ON") : isZh ? "已关闭" : "OFF"}
                    </span>
                  </button>

                  {onToggleSmartGuides && (
                    <button
                      type="button"
                      className={`bsb-pref-row ${smartGuides ? "is-on" : ""}`}
                      onClick={onToggleSmartGuides}
                      title={
                        isZh
                          ? "拖动对齐、等距及缩放等宽/等高辅助线（按住 Alt 临时关闭吸附）"
                          : "PowerPoint-style alignment, spacing & equal-size guides (hold Alt to bypass snap)"
                      }
                    >
                      <span>{isZh ? "智能对齐与等宽" : "Smart guides"}</span>
                      <span className="bsb-pref-pill">
                        {smartGuides ? (isZh ? "已开启" : "ON") : isZh ? "已关闭" : "OFF"}
                      </span>
                    </button>
                  )}

                  {onOpenFontSettings && (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onOpenFontSettings();
                      }}
                    >
                      <span>{isZh ? "默认字体" : "Default fonts"}</span>
                      <span className="bsb-pref-pill bsb-pref-truncate">
                        {(() => {
                          const cjk = getCjkFontById(defaultFonts?.cjkFontId);
                          const latin =
                            ENGLISH_FONT_FAMILIES[defaultFonts?.latinFontFamily] ||
                            "Excalifont";
                          return `${isZh ? cjk.shortZh : cjk.shortEn} · ${latin}`;
                        })()}
                      </span>
                    </button>
                  )}

                  {onOpenSlugSettings && (
                    <button
                      type="button"
                      className={`bsb-pref-row ${boardSlug ? "is-on" : ""}`}
                      onClick={() => {
                        closeIfMobile();
                        onOpenSlugSettings();
                      }}
                    >
                      <span>{isZh ? "自定义链接" : "Custom slug"}</span>
                      <span className="bsb-pref-pill bsb-pref-truncate">
                        {boardSlug ? `/${boardSlug}` : isZh ? "未设置" : "Set…"}
                      </span>
                    </button>
                  )}

                  {onOpenHistory && (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onOpenHistory();
                      }}
                    >
                      <span>{isZh ? "版本历史快照" : "Version history"}</span>
                      <span className="bsb-pref-pill">
                        {isZh ? "查看" : "View"}
                      </span>
                    </button>
                  )}

                  {onOpenPdfExport && (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onOpenPdfExport();
                      }}
                    >
                      <span>{isZh ? "导出为 PDF" : "Export to PDF"}</span>
                      <span className="bsb-pref-pill">PDF</span>
                    </button>
                  )}

                  {noteAnchor ? (
                    <>
                      <button
                        type="button"
                        className={`bsb-pref-row ${noteAnchor.pinned ? "is-on" : ""}`}
                        onClick={onToggleNotePin}
                      >
                        <span>{isZh ? "起始笔记位置固定" : "Pin starting note"}</span>
                        <span className="bsb-pref-pill">
                          {noteAnchor.pinned
                            ? isZh
                              ? "已固定"
                              : "Pinned"
                            : isZh
                              ? "自由拖动"
                              : "Free"}
                        </span>
                      </button>
                      {onToggleNoteBorder && (
                        <button
                          type="button"
                          className={`bsb-pref-row ${noteAnchor.showBorder ? "is-on" : ""}`}
                          onClick={onToggleNoteBorder}
                        >
                          <span>{isZh ? "起始笔记边框" : "Starting note border"}</span>
                          <span className="bsb-pref-pill">
                            {noteAnchor.showBorder
                              ? isZh
                                ? "显示"
                                : "Visible"
                              : isZh
                                ? "已隐藏"
                                : "Hidden"}
                          </span>
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="bsb-pref-row"
                      onClick={() => {
                        closeIfMobile();
                        onCreateNoteAnchor?.();
                      }}
                    >
                      <span>{isZh ? "插入起始笔记框" : "Add starting note box"}</span>
                      <span className="bsb-pref-pill">+</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
    </>
  );
}
