import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  exportToCanvas,
  exportToSvg,
  loadFromBlob,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import {
  channel,
  createBoard,
  createBoardWithData,
  createFolder,
  deleteBoards,
  deleteFolder,
  emptyTrash,
  listAllBoardMetas,
  listFolders,
  loadBoard,
  moveBoard,
  moveBoards,
  onStorageEvent,
  purgeExpiredTrash,
  renameBoard,
  renameFolder,
  restoreBoards,
  stripAppState,
  trashBoards,
  updateBoardSlug,
} from "./storage";
import {
  getLastSyncAt,
  getWebDAVConfig,
  saveWebDAVConfig,
  scheduleAutoSync,
  syncWithWebDAV,
  testWebDAVConnection,
} from "./webdav";
import {
  getCloudSyncState,
  initCloudSync,
  onCloudSyncState,
  scheduleCloudSync,
  syncCloudNow,
} from "./cloudSync";
import {
  executeScopedBoardDelete,
  filterVisibleBoards,
  formatDeleteBoardsConfirm,
  formatTrashBoardsConfirm,
  pruneSelectionToVisible,
  resolveVisibleTargets,
} from "./selectionCore";
import CloudSyncModal from "./CloudSyncModal";
import GlobalSearchModal from "./GlobalSearchModal";
import FontSettingsModal from "./FontSettingsModal";
import SlugModal from "./SlugModal";
import PdfImportModal from "./PdfImportModal";
import { getBoardPath } from "./slugCore";
import { isPdfFile, stripPdfExtension } from "./pdfCore";
import { getDefaultCjkFontId, getDefaultLatinFontFamily } from "./cjkFonts";

const THEME_KEY = "excalidraw-multi:home-theme";
const ACTIVE_FOLDER_KEY = "excalidraw-multi:active-folder";
const LANG_KEY = "excalidraw-multi:lang";

function detectIsZh() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved) return saved === "zh-CN";
  } catch {}
  return typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "");
}

const formatShortDate = (ts) =>
  new Date(ts).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const formatBoardDate = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `Board ${y}-${m}-${day}`;
};

let fontsBootstrapped = false;
function bootstrapExcalidrawFonts() {
  if (fontsBootstrapped) return Promise.resolve();
  fontsBootstrapped = true;
  return exportToCanvas({
    elements: [],
    appState: {},
    files: null,
  }).catch(() => {});
}

function BoardPreview({ boardId, updatedAt, dark }) {
  const hostRef = useRef(null);
  const [state, setState] = useState("loading");
  const [bgColor, setBgColor] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { scene, files } = await loadBoard(boardId);
        if (cancelled) return;
        const elements = (scene?.elements || []).filter((el) => !el.isDeleted);
        if (elements.length === 0) {
          setBgColor(null);
          setState("empty");
          return;
        }
        const rawBg = scene?.appState?.viewBackgroundColor;
        setBgColor(!dark && rawBg && rawBg !== "#ffffff" ? rawBg : null);
        const svg = await exportToSvg({
          elements,
          appState: {
            ...(scene?.appState || {}),
            exportWithDarkMode: dark,
            exportBackground: false,
          },
          files: files || null,
          exportPadding: 18,
        });
        if (cancelled) return;
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        svg.classList.add("preview-svg");
        if (hostRef.current) {
          hostRef.current.replaceChildren(svg);
        }
        setState("ready");
      } catch {
        if (!cancelled) setState("empty");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId, updatedAt, dark]);

  return (
    <div
      className={`card-preview ${state}`}
      style={bgColor ? { backgroundColor: bgColor } : undefined}
    >
      <div className="preview-canvas" ref={hostRef} />
      {state === "empty" && (
        <div className="preview-empty">
          <svg
            width="32"
            height="32"
            viewBox="0 0 48 48"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect
              x="7"
              y="10"
              width="20"
              height="16"
              rx="3"
              strokeDasharray="3 3"
            />
            <circle cx="33" cy="30" r="8" strokeDasharray="3 3" />
          </svg>
          <span>Blank</span>
        </div>
      )}
    </div>
  );
}

function WebDAVModal({ config, isZh = true, onClose, onSavedAndSync }) {
  const [form, setForm] = useState(() => ({
    ...config,
    url: config.url || "",
    folder: config.folder || "excalidraw",
    useTitleFilename: Boolean(config.useTitleFilename),
  }));
  const [showPwd, setShowPwd] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const update = (key, val) => {
    setForm((prev) => ({ ...prev, [key]: val }));
    setFeedback(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      await testWebDAVConnection(form);
      setFeedback({
        ok: true,
        text: "Connected! Remote folder is ready.",
      });
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      await testWebDAVConnection(form);
      const saved = saveWebDAVConfig({ ...form, enabled: true });
      await onSavedAndSync(saved);
      onClose();
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleDisable = () => {
    const saved = saveWebDAVConfig({ ...form, enabled: false });
    onSavedAndSync(saved, true);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="WebDAV Sync Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="island modal-card" onSubmit={handleSave}>
        <div className="modal-head">
          <div>
            <h3>WebDAV Sync</h3>
            <p className="modal-sub">
              Sync <code>.excalidraw</code> boards &amp; library across devices
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            aria-label="Close"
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
            <span>Server URL</span>
            <input
              type="url"
              required
              placeholder="https://dav.example.com/dav/"
              value={form.url}
              onChange={(e) => update("url", e.target.value)}
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Username / Email</span>
              <input
                type="text"
                required
                autoComplete="username"
                placeholder="you@example.com"
                value={form.username}
                onChange={(e) => update("username", e.target.value)}
              />
            </label>

            <label className="field">
              <span>Password</span>
              <div className="pwd-wrap">
                <input
                  type={showPwd ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••••••"
                  value={form.password}
                  onChange={(e) => update("password", e.target.value)}
                />
                <button
                  type="button"
                  className="pwd-toggle"
                  onClick={() => setShowPwd((v) => !v)}
                >
                  {showPwd ? "Hide" : "Show"}
                </button>
              </div>
            </label>
          </div>

          <label className="field">
            <span>Remote Folder</span>
            <input
              type="text"
              placeholder="excalidraw"
              value={form.folder}
              onChange={(e) => update("folder", e.target.value)}
            />
          </label>
        </div>

        <div className="check-group">
          <label className="check-item">
            <input
              type="checkbox"
              checked={form.autoSync}
              onChange={(e) => update("autoSync", e.target.checked)}
            />
            <span>
              {isZh
                ? "打开和编辑后自动同步"
                : "Auto-sync on open & after edits"}
            </span>
          </label>
          <label className="check-item">
            <input
              type="checkbox"
              checked={form.useProxy}
              onChange={(e) => update("useProxy", e.target.checked)}
            />
            <span>
              {isZh
                ? "使用内置 CORS 代理（推荐）"
                : "Use built-in CORS proxy (recommended)"}
            </span>
          </label>
          <label className="check-item">
            <input
              type="checkbox"
              checked={Boolean(form.useTitleFilename)}
              onChange={(e) => update("useTitleFilename", e.target.checked)}
            />
            <span>
              {isZh
                ? "以画板名作为文件名保存（如 会议纪要.excalidraw，重名自动加后缀）"
                : "Save remote files using board title (e.g. Notes.excalidraw)"}
            </span>
          </label>
        </div>

        {feedback && (
          <div className={`modal-feedback ${feedback.ok ? "ok" : "err"}`}>
            {feedback.text}
          </div>
        )}

        <div className="modal-foot">
          <div className="modal-foot-left">
            {config.enabled && (
              <button
                type="button"
                className="tool-btn danger-text"
                onClick={handleDisable}
              >
                Disable
              </button>
            )}
          </div>
          <div className="modal-foot-right">
            <button
              type="button"
              className="tool-btn outline"
              disabled={testing || saving}
              onClick={handleTest}
            >
              {testing ? "Testing…" : "Test"}
            </button>
            <button
              type="submit"
              className="tool-btn primary"
              disabled={testing || saving}
            >
              {saving ? "Syncing…" : "Save & Sync"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function FolderIcon({ open = false, size = 14 }) {
  return open ? (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v1H7.5a2 2 0 0 0-1.9 1.4L3 18V6Z" />
      <path d="M5.6 10.4A2 2 0 0 1 7.5 9h13.1a1.5 1.5 0 0 1 1.4 2l-2.2 7.5a2 2 0 0 1-1.9 1.5H4.5a1.5 1.5 0 0 1-1.4-2l2.5-7.6Z" />
    </svg>
  ) : (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9l-.81-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </svg>
  );
}

export default function Home() {
  const isZh = useMemo(() => detectIsZh(), []);
  const [allBoards, setAllBoards] = useState(null);
  const boards = useMemo(
    () => (allBoards ? allBoards.filter((b) => !b.trashedAt) : null),
    [allBoards]
  );
  const trashedBoards = useMemo(
    () =>
      allBoards
        ? allBoards
            .filter((b) => Boolean(b.trashedAt))
            .sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0))
        : [],
    [allBoards]
  );
  const [folders, setFolders] = useState([]);
  const [activeFolder, setActiveFolder] = useState(() => {
    try {
      return sessionStorage.getItem(ACTIVE_FOLDER_KEY) || "all";
    } catch {
      return "all";
    }
  });
  const [collapsedFolders, setCollapsedFolders] = useState({});
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);
  const [creatingFolderParent, setCreatingFolderParent] = useState(undefined); // undefined=none, null=root, string=parentId
  const [newFolderName, setNewFolderName] = useState("");
  const [editingFolderId, setEditingFolderId] = useState(null);
  const [editingFolderName, setEditingFolderName] = useState("");
  const [dragBoardIds, setDragBoardIds] = useState([]);
  const [dragOverTarget, setDragOverTarget] = useState(null); // "unfiled" | folderId
  const [moveMenuBoardId, setMoveMenuBoardId] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null); // { x, y, kind: "board"|"folder"|"canvas", boardId?, folderId?, moveExpanded? }
  const [marquee, setMarquee] = useState(null); // { left, top, width, height }
  const lastSelectedIdRef = useRef(null);
  const marqueeSuppressClickRef = useRef(0);

  const [editingId, setEditingId] = useState(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [query, setQuery] = useState("");
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) === "dark";
    } catch {
      return false;
    }
  });
  const [davConfig, setDavConfig] = useState(() => getWebDAVConfig());
  const [davModalOpen, setDavModalOpen] = useState(false);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [cloudSyncState, setCloudSyncState] = useState(() => getCloudSyncState());
  const [fontModalOpen, setFontModalOpen] = useState(false);
  const [slugModalBoard, setSlugModalBoard] = useState(null);
  const [pendingPdfFile, setPendingPdfFile] = useState(null);
  const [syncState, setSyncState] = useState("idle"); // idle | syncing | ok | error
  const [syncMsg, setSyncMsg] = useState("");
  const [lastSyncAt, setLastSyncAt] = useState(() => getLastSyncAt());

  const searchRef = useRef(null);
  const fileInputRef = useRef(null);
  const navigate = useNavigate();

  const refresh = useCallback(async () => {
    const [bList, fList] = await Promise.all([listAllBoardMetas(), listFolders()]);
    setAllBoards(bList);
    setFolders(fList);
  }, []);

  const runManualSync = useCallback(
    async (overrideCfg) => {
      const cfg = overrideCfg || getWebDAVConfig();
      if (!cfg.enabled) {
        setDavModalOpen(true);
        return;
      }
      setSyncState("syncing");
      setSyncMsg("Syncing…");
      try {
        const res = await syncWithWebDAV(cfg);
        setLastSyncAt(res.timestamp);
        setSyncState("ok");
        const parts = [];
        if (res.pulled) parts.push(`↓${res.pulled}`);
        if (res.pushed) parts.push(`↑${res.pushed}`);
        if (res.deletedLocal || res.deletedRemote) {
          parts.push(`×${res.deletedLocal + res.deletedRemote}`);
        }
        if (res.librarySynced) parts.push("lib");
        setSyncMsg(parts.length ? `Synced ${parts.join(" ")}` : "Up to date");
        await refresh();
      } catch (err) {
        setSyncState("error");
        setSyncMsg(err?.message || "Sync failed");
      }
    },
    [refresh]
  );

  useEffect(() => {
    document.title = "Boards · Excalidraw";
    bootstrapExcalidrawFonts();
    purgeExpiredTrash()
      .then((purged) => {
        if (purged > 0) scheduleCloudSync(800);
      })
      .finally(() => refresh());

    initCloudSync().catch(() => {});
    const offCloud = onCloudSyncState(setCloudSyncState);

    const cfg = getWebDAVConfig();
    if (cfg.enabled && cfg.autoSync) {
      runManualSync(cfg);
    }

    const onUpdate = () => refresh();
    const offLocal = onStorageEvent((evt) => {
      if (
        evt?.type === "list" ||
        evt?.type === "deleted" ||
        evt?.type === "trashed" ||
        evt?.type === "restored" ||
        evt?.type === "remote-sync"
      ) {
        refresh();
      }
    });
    channel?.addEventListener("message", onUpdate);
    window.addEventListener("focus", onUpdate);
    return () => {
      offCloud();
      offLocal();
      channel?.removeEventListener("message", onUpdate);
      window.removeEventListener("focus", onUpdate);
    };
  }, [refresh, runManualSync]);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {}
  }, [dark]);

  useEffect(() => {
    try {
      sessionStorage.setItem(ACTIVE_FOLDER_KEY, activeFolder);
    } catch {}
  }, [activeFolder]);

  // If the currently open folder no longer exists (e.g. deleted remotely), return to "all"
  useEffect(() => {
    if (
      activeFolder !== "all" &&
      activeFolder !== "unfiled" &&
      activeFolder !== "trash" &&
      folders.length >= 0 &&
      boards !== null &&
      !folders.some((f) => f.id === activeFolder)
    ) {
      setActiveFolder("all");
    }
  }, [activeFolder, folders, boards]);

  useEffect(() => {
    if (!moveMenuBoardId) return;
    const onDown = (e) => {
      if (!e.target.closest?.(".move-menu-wrap")) {
        setMoveMenuBoardId(null);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [moveMenuBoardId]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (
        e.key === "/" &&
        !davModalOpen &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [davModalOpen]);

  const folderMap = useMemo(() => {
    const m = new Map();
    for (const f of folders) m.set(f.id, f);
    return m;
  }, [folders]);

  const childrenByParent = useMemo(() => {
    const map = new Map();
    for (const f of folders) {
      const pid = f.parentId && folderMap.has(f.parentId) ? f.parentId : null;
      if (!map.has(pid)) map.set(pid, []);
      map.get(pid).push(f);
    }
    return map;
  }, [folders, folderMap]);

  const { totalCountByFolder, unfiledCount } = useMemo(() => {
    const direct = new Map();
    let unfiled = 0;
    for (const b of boards || []) {
      if (b.folderId && folderMap.has(b.folderId)) {
        direct.set(b.folderId, (direct.get(b.folderId) || 0) + 1);
      } else {
        unfiled += 1;
      }
    }
    const memo = new Map();
    const calc = (fid, seen = new Set()) => {
      if (memo.has(fid)) return memo.get(fid);
      if (seen.has(fid)) return 0;
      seen.add(fid);
      let count = direct.get(fid) || 0;
      for (const child of childrenByParent.get(fid) || []) {
        count += calc(child.id, seen);
      }
      memo.set(fid, count);
      return count;
    };
    for (const f of folders) calc(f.id);
    return { totalCountByFolder: memo, unfiledCount: unfiled };
  }, [boards, folders, folderMap, childrenByParent]);

  const breadcrumbs = useMemo(() => {
    if (activeFolder === "all" || activeFolder === "unfiled" || activeFolder === "trash") {
      return [];
    }
    const chain = [];
    const seen = new Set();
    let cur = folderMap.get(activeFolder);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? folderMap.get(cur.parentId) : null;
    }
    return chain;
  }, [activeFolder, folderMap]);

  const flattenedFolders = useMemo(() => {
    const out = [];
    const walk = (parentId, depth, seen = new Set()) => {
      for (const f of childrenByParent.get(parentId) || []) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        out.push({ ...f, depth });
        walk(f.id, depth + 1, seen);
      }
    };
    walk(null, 0);
    return out;
  }, [childrenByParent]);

  const isTrashView = activeFolder === "trash";
  const currentFolderId =
    activeFolder !== "all" && activeFolder !== "unfiled" && activeFolder !== "trash"
      ? activeFolder
      : null;

  const currentSubfolders = useMemo(() => {
    if (query.trim()) return [];
    if (activeFolder === "unfiled" || activeFolder === "trash") return [];
    if (activeFolder === "all") return [];
    return childrenByParent.get(activeFolder) || [];
  }, [activeFolder, childrenByParent, query]);

  const handleCreate = async (inNewTab) => {
    const board = await createBoard(formatBoardDate(), undefined, currentFolderId);
    scheduleAutoSync(2000);
    if (inNewTab) {
      window.open(`/board/${board.id}`, "_blank");
      refresh();
    } else {
      navigate(`/board/${board.id}`);
    }
  };

  const handleImportNewBoard = async (file) => {
    if (!file) return;
    if (isPdfFile(file)) {
      setPendingPdfFile(file);
      return;
    }
    try {
      const data = await loadFromBlob(file, null, null);
      const baseName = file.name.replace(/\.(excalidraw|json)$/i, "").trim();
      const scene = {
        elements: data.elements || [],
        appState: stripAppState(data.appState || {}),
      };
      const board = await createBoardWithData(
        baseName || "Imported Board",
        scene,
        data.files || {},
        undefined,
        currentFolderId
      );
      scheduleAutoSync(2000);
      navigate(`/board/${board.id}`);
    } catch (err) {
      alert("Import failed: " + (err?.message || err));
    }
  };

  const handlePdfCreateBoard = async (result, file) => {
    const restored = restoreElements(result.elementSpecs || [], null);
    const scene = {
      elements: restored,
      appState: {
        currentItemFontFamily: getDefaultLatinFontFamily(),
        viewBackgroundColor: "#ffffff",
      },
    };
    const board = await createBoardWithData(
      stripPdfExtension(file?.name, isZh ? "PDF 画板" : "PDF Board"),
      scene,
      result.files || {},
      undefined,
      currentFolderId
    );
    scheduleAutoSync(2000);
    navigate(getBoardPath(board));
  };

  const handleRenameSubmit = async (id) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await renameBoard(id, trimmed);
      scheduleAutoSync(2000);
    }
    setEditingId(null);
    refresh();
  };

  const handleDelete = async (board) => {
    await handleDeleteBoards([board.id]);
  };

  const startCreateFolder = (parentId = null) => {
    if (parentId) {
      setCollapsedFolders((prev) => ({ ...prev, [parentId]: false }));
    }
    setCreatingFolderParent(parentId);
    setNewFolderName("");
  };

  const handleCreateFolderSubmit = async () => {
    const name = newFolderName.trim();
    const parentId = creatingFolderParent ?? null;
    setCreatingFolderParent(undefined);
    setNewFolderName("");
    if (!name) return;
    const created = await createFolder(name, parentId);
    scheduleAutoSync(2000);
    await refresh();
    setActiveFolder(created.id);
  };

  const handleRenameFolderSubmit = async (id) => {
    const trimmed = editingFolderName.trim();
    setEditingFolderId(null);
    if (trimmed) {
      await renameFolder(id, trimmed);
      scheduleAutoSync(2000);
      await refresh();
    }
  };

  const handleDeleteFolder = async (folder) => {
    const msg = isZh
      ? `确定删除文件夹「${folder.name}」吗？其中的画板不会被删除，将自动移至上级目录。`
      : `Delete folder "${folder.name}"? Boards inside will be kept and moved to the parent folder.`;
    if (!confirm(msg)) return;
    const fallback = folder.parentId || "all";
    await deleteFolder(folder.id);
    if (activeFolder === folder.id) {
      setActiveFolder(fallback);
    }
    scheduleAutoSync(2000);
    await refresh();
  };

  const handleMoveBoard = async (boardId, targetFolderId) => {
    setMoveMenuBoardId(null);
    await moveBoard(boardId, targetFolderId || null);
    scheduleAutoSync(2000);
    await refresh();
  };

  const filtered = useMemo(
    () => filterVisibleBoards(allBoards || [], folders, activeFolder, query),
    [allBoards, folders, activeFolder, query]
  );

  const visibleSelectedIds = useMemo(
    () => pruneSelectionToVisible(selectedIds, filtered),
    [selectedIds, filtered]
  );

  const handleMoveBoards = async (ids, targetFolderId) => {
    setMoveMenuBoardId(null);
    setBatchMoveOpen(false);
    setCtxMenu(null);
    const currentTargets = resolveVisibleTargets(ids, filtered);
    if (currentTargets.length === 0) {
      setSelectedIds(new Set());
      return;
    }
    const [latestBoards, latestFolders] = await Promise.all([
      listAllBoardMetas(),
      listFolders(),
    ]);
    const latestVisible = filterVisibleBoards(
      latestBoards,
      latestFolders,
      activeFolder,
      query
    );
    const targets = resolveVisibleTargets(
      currentTargets.map((b) => b.id),
      latestVisible
    );
    if (targets.length === 0) {
      setAllBoards(latestBoards);
      setFolders(latestFolders);
      setSelectedIds((prev) => pruneSelectionToVisible(prev, latestVisible));
      return;
    }
    await moveBoards(
      targets.map((b) => b.id),
      targetFolderId || null
    );
    setSelectedIds(new Set());
    scheduleAutoSync(2000);
    await refresh();
  };

  const handleDeleteBoards = async (ids) => {
    setCtxMenu(null);
    const currentTargets = resolveVisibleTargets(ids, filtered);
    if (currentTargets.length === 0) {
      setSelectedIds(new Set());
      return;
    }

    const permanent = activeFolder === "trash";
    const result = await executeScopedBoardDelete({
      candidateIds: currentTargets.map((b) => b.id),
      scope: { activeFolder, query },
      isZh,
      confirmFn: (msg) => confirm(msg),
      formatConfirmFn: permanent ? formatDeleteBoardsConfirm : formatTrashBoardsConfirm,
      loadSnapshot: async () => {
        const [latestBoards, latestFolders] = await Promise.all([
          listAllBoardMetas(),
          listFolders(),
        ]);
        return { boards: latestBoards, folders: latestFolders };
      },
      deleteInScope: (targetIds, scope) =>
        permanent ? deleteBoards(targetIds, scope) : trashBoards(targetIds, scope),
      onSnapshot: ({ boards: latestBoards, folders: latestFolders, visible }) => {
        setAllBoards(latestBoards);
        setFolders(latestFolders);
        setSelectedIds((prev) => pruneSelectionToVisible(prev, visible));
      },
    });

    if (result.deletedIds.length > 0) {
      setSelectedIds(new Set());
      scheduleAutoSync(2000);
      await refresh();
    } else if (result.staleAborted) {
      await refresh();
    }
  };

  const handleRestoreBoards = async (ids) => {
    setCtxMenu(null);
    const targets = resolveVisibleTargets(ids, filtered);
    if (targets.length === 0) return;
    await restoreBoards(targets.map((b) => b.id));
    setSelectedIds(new Set());
    scheduleAutoSync(2000);
    await refresh();
  };

  const handleEmptyTrash = async () => {
    if (trashedBoards.length === 0) return;
    const msg = isZh
      ? `确定永久清空回收站中的全部 ${trashedBoards.length} 个画板吗？此操作无法撤销。`
      : `Permanently delete all ${trashedBoards.length} board(s) in Trash? This cannot be undone.`;
    if (!confirm(msg)) return;
    await emptyTrash();
    setSelectedIds(new Set());
    scheduleAutoSync(2000);
    await refresh();
  };

  const handleTrashDrop = async (e) => {
    e.preventDefault();
    let ids = dragBoardIds;
    try {
      const rawJson = e.dataTransfer.getData("application/x-board-ids");
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed) && parsed.length > 0) ids = parsed;
      }
    } catch {}
    if (!ids || ids.length === 0) {
      const single = e.dataTransfer.getData("text/x-board-id");
      if (single) ids = [single];
    }
    setDragBoardIds([]);
    setDragOverTarget(null);
    if (!ids || ids.length === 0 || isTrashView) return;
    await handleDeleteBoards(ids);
  };

  const handleExportBoard = async (board) => {
    setCtxMenu(null);
    const { scene, files } = await loadBoard(board.id);
    const json = serializeAsJSON(
      scene?.elements || [],
      scene?.appState || {},
      files || {}
    );
    const blob = new Blob([json], { type: "application/vnd.excalidraw+json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(board.title || "board").replace(/[\\/:*?"<>|]/g, "_")}.excalidraw`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const handleBoardDragStart = (e, boardId) => {
    const dragging =
      visibleSelectedIds.has(boardId) && visibleSelectedIds.size > 1
        ? Array.from(visibleSelectedIds)
        : [boardId];
    setDragBoardIds(dragging);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/x-board-ids", JSON.stringify(dragging));
    e.dataTransfer.setData("text/x-board-id", dragging[0]);
  };

  const handleBoardDragEnd = () => {
    setDragBoardIds([]);
    setDragOverTarget(null);
  };

  const handleFolderDragOver = (e, targetKey) => {
    if (
      dragBoardIds.length === 0 &&
      !e.dataTransfer.types?.includes("application/x-board-ids") &&
      !e.dataTransfer.types?.includes("text/x-board-id")
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverTarget !== targetKey) setDragOverTarget(targetKey);
  };

  const handleFolderDrop = async (e, targetFolderId) => {
    e.preventDefault();
    let ids = dragBoardIds;
    try {
      const rawJson = e.dataTransfer.getData("application/x-board-ids");
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed) && parsed.length > 0) ids = parsed;
      }
    } catch {}
    if (!ids || ids.length === 0) {
      const single = e.dataTransfer.getData("text/x-board-id");
      if (single) ids = [single];
    }
    setDragBoardIds([]);
    setDragOverTarget(null);
    if (!ids || ids.length === 0) return;
    await handleMoveBoards(ids, targetFolderId);
  };

  // Clear selection when switching folder or search query so hidden items aren't affected
  useEffect(() => {
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
    setBatchMoveOpen(false);
    setCtxMenu(null);
  }, [activeFolder, query]);

  // Prune selection & board context menu whenever visible boards change (e.g. another tab or WebDAV sync moves/deletes a board)
  useEffect(() => {
    const visibleSet = new Set(filtered.map((b) => b.id));
    if (lastSelectedIdRef.current && !visibleSet.has(lastSelectedIdRef.current)) {
      lastSelectedIdRef.current = null;
    }
    setSelectedIds((prev) => {
      const pruned = pruneSelectionToVisible(prev, filtered);
      if (pruned.size === 0) {
        setBatchMoveOpen(false);
      }
      return pruned;
    });
    setCtxMenu((prev) =>
      prev && prev.kind === "board" && !visibleSet.has(prev.boardId) ? null : prev
    );
  }, [filtered]);

  // Close context menu & batch popover on outside click / Escape / scroll / resize
  useEffect(() => {
    if (!ctxMenu && !batchMoveOpen) return;
    const onDown = (e) => {
      if (ctxMenu && !e.target.closest?.(".ctx-menu")) {
        setCtxMenu(null);
      }
      if (batchMoveOpen && !e.target.closest?.(".batch-move-wrap")) {
        setBatchMoveOpen(false);
      }
    };
    const onDismiss = () => {
      setCtxMenu(null);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("scroll", onDismiss, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("scroll", onDismiss, true);
    };
  }, [ctxMenu, batchMoveOpen]);

  // Global Cmd+K / Ctrl+K shortcut for Cross-Board Full-Text Search
  useEffect(() => {
    const onGlobalKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setGlobalSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, []);

  // Keyboard shortcuts: Ctrl/Cmd+A (select all), Escape (clear), Delete (batch delete)
  useEffect(() => {
    const onKey = (e) => {
      if (
        globalSearchOpen ||
        davModalOpen ||
        cloudModalOpen ||
        fontModalOpen ||
        slugModalBoard ||
        pendingPdfFile ||
        editingId ||
        editingFolderId ||
        creatingFolderParent !== undefined
      ) {
        return;
      }
      const tag = document.activeElement?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA";

      if (e.key === "Escape") {
        if (ctxMenu) {
          setCtxMenu(null);
          return;
        }
        if (batchMoveOpen) {
          setBatchMoveOpen(false);
          return;
        }
        if (visibleSelectedIds.size > 0) {
          setSelectedIds(new Set());
        }
        return;
      }

      if (inInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && filtered.length > 0) {
        e.preventDefault();
        setSelectedIds(new Set(filtered.map((b) => b.id)));
        return;
      }

      if ((e.key === "Delete" || e.key === "Backspace") && visibleSelectedIds.size > 0) {
        e.preventDefault();
        handleDeleteBoards(Array.from(visibleSelectedIds));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    globalSearchOpen,
    davModalOpen,
    cloudModalOpen,
    fontModalOpen,
    slugModalBoard,
    pendingPdfFile,
    editingId,
    editingFolderId,
    creatingFolderParent,
    ctxMenu,
    batchMoveOpen,
    visibleSelectedIds,
    filtered,
  ]);

  const toggleSelectBoard = (boardId, e = null) => {
    const shift = Boolean(e?.shiftKey);
    if (shift && lastSelectedIdRef.current) {
      const idxA = filtered.findIndex((b) => b.id === lastSelectedIdRef.current);
      const idxB = filtered.findIndex((b) => b.id === boardId);
      if (idxA !== -1 && idxB !== -1) {
        const [lo, hi] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i += 1) next.add(filtered[i].id);
          return next;
        });
        lastSelectedIdRef.current = boardId;
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(boardId)) next.delete(boardId);
      else next.add(boardId);
      return next;
    });
    lastSelectedIdRef.current = boardId;
  };

  const handleBoardLinkClick = (e, board) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      toggleSelectBoard(board.id, e);
      return;
    }
    if (e.button === 0) {
      e.preventDefault();
      navigate(getBoardPath(board, boards));
    }
  };

  const openContextMenu = (e, payload) => {
    e.preventDefault();
    e.stopPropagation();
    setMoveMenuBoardId(null);
    setBatchMoveOpen(false);
    const menuW = 224;
    const menuH = 290;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH));
    setCtxMenu({ ...payload, x, y, moveExpanded: false });
  };

  const handleBoardContextMenu = (e, board) => {
    if (!visibleSelectedIds.has(board.id)) {
      setSelectedIds(new Set([board.id]));
      lastSelectedIdRef.current = board.id;
    }
    openContextMenu(e, { kind: "board", boardId: board.id });
  };

  const handleFolderContextMenu = (e, folder) => {
    openContextMenu(e, { kind: "folder", folderId: folder.id });
  };

  const handleCanvasContextMenu = (e) => {
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest(
        ".bar-island, .mobile-folder-bar, .board-tile, .folder-item, .subfolder-card, .modal-backdrop, .ctx-menu, .batch-bar"
      )
    ) {
      return;
    }
    openContextMenu(e, { kind: "canvas" });
  };

  // Rubber-band marquee box selection on empty background (mouse / pen only, keep touch scrolling native)
  const handleCanvasPointerDown = (e) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    if (davModalOpen || editingId || editingFolderId || creatingFolderParent !== undefined) {
      return;
    }
    const target = e.target;
    if (
      !(target instanceof Element) ||
      target.closest(
        ".bar-island, .mobile-folder-bar, .folder-sidebar, .board-tile, .subfolder-card, .modal-backdrop, .ctx-menu, .batch-bar, .move-popover, button, input, a, textarea, select"
      )
    ) {
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSelection = additive ? new Set(visibleSelectedIds) : new Set();
    let active = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!active && Math.hypot(dx, dy) < 5) return;
      if (!active) {
        active = true;
        setCtxMenu(null);
        document.body.classList.add("is-marquee-selecting");
      }
      const left = Math.min(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      setMarquee({ left, top, width, height });

      const right = left + width;
      const bottom = top + height;
      const next = new Set(baseSelection);
      const cards = document.querySelectorAll("li.board-tile[data-board-id]");
      cards.forEach((card) => {
        const r = card.getBoundingClientRect();
        const intersects =
          r.right >= left && r.left <= right && r.bottom >= top && r.top <= bottom;
        if (intersects) {
          const bid = card.getAttribute("data-board-id");
          if (bid) next.add(bid);
        }
      });
      setSelectedIds(next);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("is-marquee-selecting");
      if (active) {
        marqueeSuppressClickRef.current = performance.now() + 120;
        setMarquee(null);
      } else if (!additive && visibleSelectedIds.size > 0) {
        setSelectedIds(new Set());
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const renderFolderNodes = (parentId = null, depth = 0) => {
    const items = childrenByParent.get(parentId) || [];
    const showNewHere = creatingFolderParent === parentId;

    return (
      <>
        {items.map((folder) => {
          const kids = childrenByParent.get(folder.id) || [];
          const hasKids = kids.length > 0 || creatingFolderParent === folder.id;
          const isCollapsed = Boolean(collapsedFolders[folder.id]);
          const isActive = activeFolder === folder.id && !query.trim();
          const isDragOver = dragOverTarget === folder.id;
          const count = totalCountByFolder.get(folder.id) || 0;

          return (
            <div key={folder.id} className="folder-tree-branch">
              <div
                className={`folder-item ${isActive ? "active" : ""} ${isDragOver ? "is-drag-over" : ""}`}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                onClick={() => {
                  setQuery("");
                  setActiveFolder(folder.id);
                  setMobileFoldersOpen(false);
                }}
                onContextMenu={(e) => handleFolderContextMenu(e, folder)}
                onDragOver={(e) => handleFolderDragOver(e, folder.id)}
                onDragLeave={() => {
                  if (dragOverTarget === folder.id) setDragOverTarget(null);
                }}
                onDrop={(e) => handleFolderDrop(e, folder.id)}
              >
                <button
                  type="button"
                  className={`folder-chevron ${hasKids ? "" : "is-empty"} ${isCollapsed ? "is-collapsed" : ""}`}
                  aria-label={isCollapsed ? "Expand" : "Collapse"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!hasKids) return;
                    setCollapsedFolders((prev) => ({
                      ...prev,
                      [folder.id]: !prev[folder.id],
                    }));
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>

                <span className="folder-icon-wrap">
                  <FolderIcon open={isActive} size={14} />
                </span>

                {editingFolderId === folder.id ? (
                  <input
                    className="folder-inline-input"
                    autoFocus
                    value={editingFolderName}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingFolderName(e.target.value)}
                    onBlur={() => handleRenameFolderSubmit(folder.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRenameFolderSubmit(folder.id);
                      if (e.key === "Escape") setEditingFolderId(null);
                    }}
                  />
                ) : (
                  <span className="folder-name" title={folder.name}>
                    {folder.name}
                  </span>
                )}

                {editingFolderId !== folder.id && (
                  <>
                    <span className="folder-count">{count}</span>
                    <span
                      className="folder-row-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="folder-act-btn"
                        title={isZh ? "新建子文件夹" : "New subfolder"}
                        aria-label={isZh ? "新建子文件夹" : "New subfolder"}
                        onClick={() => startCreateFolder(folder.id)}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="folder-act-btn"
                        title={isZh ? "重命名" : "Rename"}
                        aria-label={isZh ? "重命名" : "Rename"}
                        onClick={() => {
                          setEditingFolderId(folder.id);
                          setEditingFolderName(folder.name);
                        }}
                      >
                        <svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="folder-act-btn danger"
                        title={isZh ? "删除文件夹" : "Delete folder"}
                        aria-label={isZh ? "删除文件夹" : "Delete folder"}
                        onClick={() => handleDeleteFolder(folder)}
                      >
                        <svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
                        </svg>
                      </button>
                    </span>
                  </>
                )}
              </div>

              {!isCollapsed && hasKids && renderFolderNodes(folder.id, depth + 1)}
            </div>
          );
        })}

        {showNewHere && (
          <div
            className="folder-item is-creating"
            style={{ paddingLeft: `${22 + depth * 14}px` }}
          >
            <span className="folder-icon-wrap">
              <FolderIcon size={14} />
            </span>
            <input
              className="folder-inline-input"
              autoFocus
              placeholder={isZh ? "输入文件夹名称…" : "Folder name…"}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={handleCreateFolderSubmit}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateFolderSubmit();
                if (e.key === "Escape") {
                  setCreatingFolderParent(undefined);
                  setNewFolderName("");
                }
              }}
            />
          </div>
        )}
      </>
    );
  };

  return (
    <div
      className={`canvas-page ${dark ? "theme-dark" : ""} ${visibleSelectedIds.size > 0 ? "has-selection" : ""}`}
      onPointerDown={handleCanvasPointerDown}
      onContextMenu={handleCanvasContextMenu}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer?.files || []);
        const pdfFile = files.find((f) => isPdfFile(f));
        if (pdfFile) {
          e.preventDefault();
          setPendingPdfFile(pdfFile);
        }
      }}
    >
      <header className="canvas-topbar">
        <div className="island bar-island">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">
              <img src="/favicon.svg" alt="" width="24" height="24" />
            </span>
            <span className="brand-title">Excalidraw</span>
            <span className="brand-count">
              {boards === null ? "…" : boards.length}
            </span>
          </div>

          <span className="toolbar-divider" aria-hidden="true" />

          <div className="search-wrap">
            <svg
              className="search-icon"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={searchRef}
              className="canvas-search"
              placeholder="Search boards…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button
                className="icon-clear"
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                ×
              </button>
            ) : (
              <kbd className="search-kbd">/</kbd>
            )}
          </div>

          <button
            type="button"
            className="tool-btn gsearch-trigger-btn"
            title={isZh ? "跨画板全文搜索：检索文本、Markdown、表格与画框 (⌘K / Ctrl+K)" : "Global full-text search across all boards (⌘K / Ctrl+K)"}
            onClick={() => setGlobalSearchOpen(true)}
          >
            <svg
              width="13.5"
              height="13.5"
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
            <span className="tool-label">{isZh ? "全文搜" : "Search"}</span>
            <kbd className="gsearch-kbd-chip">⌘K</kbd>
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          <div className="tool-group">
            <button
              className="tool-btn icon-only"
              type="button"
              title={isZh ? "导入 .excalidraw 或 PDF" : "Import .excalidraw or PDF"}
              aria-label={isZh ? "导入 .excalidraw 或 PDF" : "Import .excalidraw or PDF"}
              onClick={() => fileInputRef.current?.click()}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 3v12" />
                <path d="m7 10 5 5 5-5" />
                <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              </svg>
            </button>

            {/* Unified Sync Entry (Cloud Sync + WebDAV collapsed into 1 button with hover card) */}
            {(() => {
              const cloudOn = cloudSyncState.enabled;
              const davOn = Boolean(davConfig.enabled);
              const isCloudSyncing =
                cloudOn &&
                (cloudSyncState.status === "syncing" ||
                  cloudSyncState.status === "connecting");
              const isDavSyncing = !cloudOn && davOn && syncState === "syncing";
              const syncBtnClass = cloudOn
                ? cloudSyncState.status === "syncing"
                  ? "syncing"
                  : cloudSyncState.status === "error"
                    ? "error"
                    : "ok"
                : davOn
                  ? syncState
                  : "";
              const dotClass = cloudOn
                ? cloudSyncState.status === "live"
                  ? "is-ok"
                  : isCloudSyncing
                    ? "is-busy"
                    : "is-warn"
                : davOn
                  ? syncState === "error"
                    ? "is-warn"
                    : syncState === "syncing"
                      ? "is-busy"
                      : "is-ok"
                  : "";
              const mainLabel = cloudOn
                ? cloudSyncState.status === "syncing"
                  ? isZh
                    ? "同步中"
                    : "Syncing"
                  : cloudSyncState.status === "error"
                    ? isZh
                      ? "同步异常"
                      : "Sync error"
                    : cloudSyncState.status === "offline"
                      ? isZh
                        ? "离线"
                        : "Offline"
                      : isZh
                        ? "已同步"
                        : "Synced"
                : davOn
                  ? isDavSyncing
                    ? "DAV…"
                    : "WebDAV"
                  : isZh
                    ? "同步"
                    : "Sync";

              return (
                <div className="home-sync-wrap">
                  <button
                    className={`tool-btn sync-btn ${syncBtnClass}`}
                    type="button"
                    aria-label={isZh ? "同步设置与状态" : "Sync settings & status"}
                    onClick={() => {
                      if (!cloudOn && davOn) setDavModalOpen(true);
                      else setCloudModalOpen(true);
                    }}
                  >
                    <span className="home-sync-icon-wrap" aria-hidden="true">
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.85"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
                      </svg>
                      {dotClass && (
                        <span className={`home-sync-badge-dot ${dotClass}`} />
                      )}
                    </span>
                    <span className="tool-label">{mainLabel}</span>
                  </button>

                  <div className="home-sync-popover">
                    {cloudOn ? (
                      <div className="home-sync-pop-section">
                        <div className="home-sync-pop-head">
                          <span className="home-sync-pop-status">
                            <span className={`agent-btn-dot ${dotClass}`} />
                            <strong>{isZh ? "E2EE 同步" : "E2EE Sync"}</strong>
                          </span>
                          <div className="home-sync-pop-btns">
                            <button
                              type="button"
                              className="home-sync-pop-link"
                              disabled={cloudSyncState.status === "syncing"}
                              onClick={() =>
                                syncCloudNow()
                                  .then(() => refresh())
                                  .catch(() => {})
                              }
                            >
                              {isZh ? "同步" : "Sync"}
                            </button>
                            <button
                              type="button"
                              className="home-sync-pop-link"
                              onClick={() => setCloudModalOpen(true)}
                            >
                              {isZh ? "设置" : "Config"}
                            </button>
                          </div>
                        </div>
                        <div className="home-sync-pop-meta">
                          {cloudSyncState.status === "live"
                            ? isZh
                              ? "实时已连接"
                              : "Live"
                            : cloudSyncState.status === "syncing"
                              ? isZh
                                ? "同步中…"
                                : "Syncing…"
                              : cloudSyncState.status === "offline"
                                ? isZh
                                  ? "离线"
                                  : "Offline"
                                : cloudSyncState.status === "error"
                                  ? isZh
                                    ? "异常"
                                    : "Error"
                                  : isZh
                                    ? "连接中…"
                                    : "Connecting…"}
                          {cloudSyncState.lastSyncAt
                            ? ` · ${formatShortDate(cloudSyncState.lastSyncAt)} · #${cloudSyncState.lastSeq || 0}`
                            : ` · #${cloudSyncState.lastSeq || 0}`}
                        </div>
                      </div>
                    ) : (
                      <div className="home-sync-pop-section">
                        <div className="home-sync-pop-head">
                          <strong>{isZh ? "E2EE 同步" : "E2EE Sync"}</strong>
                          <button
                            type="button"
                            className="home-sync-pop-link"
                            onClick={() => setCloudModalOpen(true)}
                          >
                            {isZh ? "设置" : "Setup"}
                          </button>
                        </div>
                        <div className="home-sync-pop-meta">
                          {isZh
                            ? "零账号端到端加密实时同步"
                            : "Zero-account E2EE real-time sync"}
                        </div>
                      </div>
                    )}

                    {davOn && (
                      <div className="home-sync-pop-section is-secondary">
                        <div className="home-sync-pop-head">
                          <span className="home-sync-pop-status">
                            <span>WebDAV</span>
                            <span className="home-sync-pop-dim">
                              {syncState === "syncing"
                                ? isZh
                                  ? "同步中…"
                                  : "Syncing…"
                                : lastSyncAt
                                  ? formatShortDate(lastSyncAt)
                                  : ""}
                            </span>
                          </span>
                          <div className="home-sync-pop-btns">
                            <button
                              type="button"
                              className="home-sync-pop-link"
                              disabled={syncState === "syncing"}
                              onClick={() => runManualSync()}
                            >
                              {isZh ? "同步" : "Sync"}
                            </button>
                            <button
                              type="button"
                              className="home-sync-pop-link"
                              onClick={() => setDavModalOpen(true)}
                            >
                              {isZh ? "设置" : "Config"}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            <button
              className="tool-btn icon-only"
              type="button"
              title={isZh ? "默认字体设置" : "Default fonts"}
              aria-label={isZh ? "默认字体设置" : "Default fonts"}
              onClick={() => setFontModalOpen(true)}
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
              >
                <path d="M4 20 10.5 4h3L20 20" />
                <path d="M6.8 14h10.4" />
              </svg>
            </button>

            <button
              className="tool-btn icon-only"
              type="button"
              title={dark ? "Light theme" : "Dark theme"}
              aria-label={dark ? "Light theme" : "Dark theme"}
              onClick={() => setDark((d) => !d)}
            >
              {dark ? (
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
              ) : (
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                </svg>
              )}
            </button>

            <span className="toolbar-divider" aria-hidden="true" />

            <button
              className="tool-btn primary"
              type="button"
              onClick={() => handleCreate(false)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>New</span>
            </button>

            <button
              className="tool-btn icon-only"
              type="button"
              title="New board in tab"
              aria-label="New board in tab"
              onClick={() => handleCreate(true)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15 3h6v6" />
                <path d="M10 14 21 3" />
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {syncState === "error" && syncMsg && (
        <div className="sync-alert" role="status">
          <span>{syncMsg}</span>
          <button type="button" onClick={() => setDavModalOpen(true)}>
            Settings
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setSyncState("idle")}
          >
            ×
          </button>
        </div>
      )}

      <main className="canvas-main">
        {boards === null ? (
          <div className="welcome-center">
            <p className="sketch-hint">Loading…</p>
          </div>
        ) : (
          <div className="workspace-layout">
            <div className="mobile-folder-bar" aria-label={isZh ? "快速切换视图" : "Quick views"}>
              <button
                type="button"
                className={`mobile-folder-pill ${activeFolder === "all" && !query.trim() ? "active" : ""}`}
                onClick={() => {
                  setQuery("");
                  setActiveFolder("all");
                  setMobileFoldersOpen(false);
                }}
              >
                <span>{isZh ? "全部" : "All"}</span>
                <span className="mobile-folder-pill-cnt">{boards.length}</span>
              </button>
              <button
                type="button"
                className={`mobile-folder-pill ${activeFolder === "unfiled" && !query.trim() ? "active" : ""}`}
                onClick={() => {
                  setQuery("");
                  setActiveFolder("unfiled");
                  setMobileFoldersOpen(false);
                }}
              >
                <span>{isZh ? "未归类" : "Unfiled"}</span>
                <span className="mobile-folder-pill-cnt">{unfiledCount}</span>
              </button>
              <button
                type="button"
                className={`mobile-folder-pill ${activeFolder === "trash" ? "active" : ""}`}
                onClick={() => {
                  setQuery("");
                  setActiveFolder("trash");
                  setMobileFoldersOpen(false);
                }}
              >
                <span>{isZh ? "回收站" : "Trash"}</span>
                <span className="mobile-folder-pill-cnt">{trashedBoards.length}</span>
              </button>
              <button
                type="button"
                className={`mobile-folder-pill is-toggle ${
                  mobileFoldersOpen ||
                  (activeFolder !== "all" &&
                    activeFolder !== "unfiled" &&
                    activeFolder !== "trash")
                    ? "active"
                    : ""
                }`}
                aria-expanded={mobileFoldersOpen}
                onClick={() => setMobileFoldersOpen((v) => !v)}
              >
                <span>
                  {folderMap.has(activeFolder)
                    ? folderMap.get(activeFolder).name
                    : isZh
                      ? `文件夹 (${folders.length})`
                      : `Folders (${folders.length})`}
                </span>
                <span aria-hidden="true">{mobileFoldersOpen ? "▴" : "▾"}</span>
              </button>
            </div>

            <aside
              className={`island folder-sidebar ${mobileFoldersOpen ? "is-mobile-open" : ""}`}
              aria-label={isZh ? "文件夹目录" : "Folder directory"}
            >
              <div className="folder-nav-group">
                <button
                  type="button"
                  className={`folder-item ${activeFolder === "all" && !query.trim() ? "active" : ""}`}
                  onClick={() => {
                    setQuery("");
                    setActiveFolder("all");
                    setMobileFoldersOpen(false);
                  }}
                >
                  <span className="folder-icon-wrap">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3" y="3" width="7" height="7" rx="1.5" />
                      <rect x="14" y="3" width="7" height="7" rx="1.5" />
                      <rect x="3" y="14" width="7" height="7" rx="1.5" />
                      <rect x="14" y="14" width="7" height="7" rx="1.5" />
                    </svg>
                  </span>
                  <span className="folder-name">{isZh ? "全部画板" : "All boards"}</span>
                  <span className="folder-count">{boards.length}</span>
                </button>

                <button
                  type="button"
                  className={`folder-item ${activeFolder === "unfiled" && !query.trim() ? "active" : ""} ${dragOverTarget === "unfiled" ? "is-drag-over" : ""}`}
                  onClick={() => {
                    setQuery("");
                    setActiveFolder("unfiled");
                    setMobileFoldersOpen(false);
                  }}
                  onDragOver={(e) => handleFolderDragOver(e, "unfiled")}
                  onDragLeave={() => {
                    if (dragOverTarget === "unfiled") setDragOverTarget(null);
                  }}
                  onDrop={(e) => handleFolderDrop(e, null)}
                >
                  <span className="folder-icon-wrap">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
                      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />
                    </svg>
                  </span>
                  <span className="folder-name">{isZh ? "未归类" : "Unfiled"}</span>
                  <span className="folder-count">{unfiledCount}</span>
                </button>

                <button
                  type="button"
                  className={`folder-item ${activeFolder === "trash" ? "active" : ""} ${dragOverTarget === "trash" ? "is-drag-over" : ""}`}
                  onClick={() => {
                    setQuery("");
                    setActiveFolder("trash");
                    setMobileFoldersOpen(false);
                  }}
                  onDragOver={(e) => handleFolderDragOver(e, "trash")}
                  onDragLeave={() => {
                    if (dragOverTarget === "trash") setDragOverTarget(null);
                  }}
                  onDrop={handleTrashDrop}
                >
                  <span className="folder-icon-wrap">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M3 6h18" />
                      <path d="M8 6V4h8v2" />
                      <path d="M19 6l-1 14H6L5 6" />
                    </svg>
                  </span>
                  <span className="folder-name">{isZh ? "回收站" : "Trash"}</span>
                  <span className="folder-count">{trashedBoards.length}</span>
                </button>
              </div>

              <div className="folder-section-head">
                <span>{isZh ? "文件夹" : "Folders"}</span>
                <button
                  type="button"
                  className="folder-add-btn"
                  title={isZh ? "新建文件夹" : "New folder"}
                  aria-label={isZh ? "新建文件夹" : "New folder"}
                  onClick={() => startCreateFolder(null)}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </div>

              <div className="folder-tree-list">
                {folders.length === 0 && creatingFolderParent === undefined ? (
                  <button
                    type="button"
                    className="folder-empty-cta"
                    onClick={() => startCreateFolder(null)}
                  >
                    + {isZh ? "新建第一个文件夹" : "Create first folder"}
                  </button>
                ) : (
                  renderFolderNodes(null, 0)
                )}
              </div>
            </aside>

            <div className="workspace-content">
              <div className="workspace-bar">
                <nav className="folder-breadcrumbs" aria-label={isZh ? "当前路径" : "Breadcrumb"}>
                  {query.trim() ? (
                    <span className="crumb-current">
                      {isZh ? `搜索“${query.trim()}”` : `Search “${query.trim()}”`}
                      <span className="crumb-count">{filtered.length}</span>
                    </span>
                  ) : activeFolder === "all" ? (
                    <span className="crumb-current">
                      {isZh ? "全部画板" : "All boards"}
                      <span className="crumb-count">{boards.length}</span>
                    </span>
                  ) : activeFolder === "unfiled" ? (
                    <span className="crumb-current">
                      {isZh ? "未归类" : "Unfiled"}
                      <span className="crumb-count">{unfiledCount}</span>
                    </span>
                  ) : activeFolder === "trash" ? (
                    <span className="crumb-current">
                      {isZh ? "回收站" : "Trash"}
                      <span className="crumb-count">{trashedBoards.length}</span>
                      <span className="trash-retention-note">
                        {isZh ? "· 30 天后自动永久清理" : "· Auto-purged after 30 days"}
                      </span>
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="crumb-link"
                        onClick={() => setActiveFolder("all")}
                      >
                        {isZh ? "全部画板" : "All"}
                      </button>
                      {breadcrumbs.map((f, idx) => (
                        <span key={f.id} className="crumb-seg">
                          <span className="crumb-sep" aria-hidden="true">/</span>
                          {idx === breadcrumbs.length - 1 ? (
                            <span className="crumb-current">
                              {f.name}
                              <span className="crumb-count">{filtered.length}</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="crumb-link"
                              onClick={() => setActiveFolder(f.id)}
                            >
                              {f.name}
                            </button>
                          )}
                        </span>
                      ))}
                    </>
                  )}
                </nav>

                {!query.trim() && activeFolder === "trash" && trashedBoards.length > 0 ? (
                  <div className="workspace-bar-actions">
                    <button
                      type="button"
                      className="tool-btn danger-text compact-btn"
                      onClick={handleEmptyTrash}
                    >
                      <span>{isZh ? "清空回收站" : "Empty Trash"}</span>
                    </button>
                  </div>
                ) : (
                  !query.trim() && activeFolder !== "unfiled" && activeFolder !== "trash" && (
                    <div className="workspace-bar-actions">
                      <button
                        type="button"
                        className="tool-btn outline compact-btn"
                        onClick={() => startCreateFolder(currentFolderId)}
                      >
                        <FolderIcon size={13} />
                        <span>
                          {currentFolderId
                            ? isZh
                              ? "新建子文件夹"
                              : "New subfolder"
                            : isZh
                              ? "新建文件夹"
                              : "New folder"}
                        </span>
                      </button>
                    </div>
                  )
                )}
              </div>

              {currentSubfolders.length > 0 && (
                <div className="subfolder-grid">
                  {currentSubfolders.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className={`island subfolder-card ${dragOverTarget === sub.id ? "is-drag-over" : ""}`}
                      onClick={() => setActiveFolder(sub.id)}
                      onContextMenu={(e) => handleFolderContextMenu(e, sub)}
                      onDragOver={(e) => handleFolderDragOver(e, sub.id)}
                      onDragLeave={() => {
                        if (dragOverTarget === sub.id) setDragOverTarget(null);
                      }}
                      onDrop={(e) => handleFolderDrop(e, sub.id)}
                    >
                      <span className="subfolder-icon">
                        <FolderIcon size={16} />
                      </span>
                      <span className="subfolder-name">{sub.name}</span>
                      <span className="subfolder-count">
                        {totalCountByFolder.get(sub.id) || 0}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {boards.length === 0 && activeFolder === "all" && !query.trim() ? (
                <section className="welcome-center">
                  <div className="welcome-logo">
                    <svg
                      width="40"
                      height="40"
                      viewBox="0 0 48 48"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="6" y="8" width="36" height="28" rx="5" />
                      <path d="M14 26c3-7 7-10 10-4s7 3 10-6" />
                      <circle cx="16" cy="16" r="2" fill="currentColor" />
                      <path d="M18 41h12" />
                    </svg>
                    <h1>{isZh ? "还没有画板" : "No boards yet"}</h1>
                    <p>
                      {isZh
                        ? "创建新画板，或导入 .excalidraw 文件"
                        : "Create a canvas or import an .excalidraw file"}
                    </p>
                  </div>

                  <div className="welcome-actions">
                    <button
                      className="welcome-item primary-item"
                      type="button"
                      onClick={() => handleCreate(false)}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                      >
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                      <span>{isZh ? "新建画板" : "New board"}</span>
                    </button>

                    <button
                      className="welcome-item"
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 3v12" />
                        <path d="m7 10 5 5 5-5" />
                        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                      </svg>
                      <span>{isZh ? "导入文件" : "Import file"}</span>
                    </button>
                  </div>
                </section>
              ) : filtered.length === 0 ? (
                <section className="welcome-center compact">
                  {query.trim() ? (
                    <>
                      <p className="sketch-hint">
                        {isZh ? `未找到包含“${query}”的画板` : `No boards matching “${query}”`}
                      </p>
                      <button
                        className="tool-btn outline"
                        type="button"
                        onClick={() => setQuery("")}
                      >
                        {isZh ? "清空搜索" : "Clear search"}
                      </button>
                    </>
                  ) : isTrashView ? (
                    <p className="sketch-hint">
                      {isZh
                        ? "回收站为空。删除的画板会先在此保留 30 天，随时可还原。"
                        : "Trash is empty. Deleted boards stay here for 30 days before being permanently removed."}
                    </p>
                  ) : (
                    <>
                      <p className="sketch-hint">
                        {currentFolderId
                          ? isZh
                            ? "该文件夹中还没有画板，可直接新建或从左侧/列表拖入"
                            : "No boards in this folder yet. Create one or drag boards here."
                          : isZh
                            ? "暂无未归类画板"
                            : "No unfiled boards"}
                      </p>
                      <button
                        className="tool-btn primary"
                        type="button"
                        onClick={() => handleCreate(false)}
                      >
                        {currentFolderId
                          ? isZh
                            ? "在此文件夹新建画板"
                            : "New board here"
                          : isZh
                            ? "新建画板"
                            : "New board"}
                      </button>
                    </>
                  )}
                </section>
              ) : (
                <section className="boards-section">
                  <ul className="board-grid" data-testid="board-list">
                    {filtered.map((board) => {
                      const boardFolder =
                        board.folderId && folderMap.has(board.folderId)
                          ? folderMap.get(board.folderId)
                          : null;
                      const showFolderPill =
                        boardFolder && (activeFolder === "all" || Boolean(query.trim()));
                      const isSelected = visibleSelectedIds.has(board.id);
                      const isDragging = dragBoardIds.includes(board.id);
                      return (
                        <li
                          className={`board-tile ${isSelected ? "is-selected" : ""} ${isDragging ? "is-dragging" : ""}`}
                          key={board.id}
                          data-board-id={board.id}
                          draggable={editingId !== board.id}
                          onClick={(e) => {
                            if (
                              (e.ctrlKey || e.metaKey || e.shiftKey) &&
                              !(e.target instanceof Element && e.target.closest("a, button, input"))
                            ) {
                              e.preventDefault();
                              toggleSelectBoard(board.id, e);
                            }
                          }}
                          onDragStart={(e) => handleBoardDragStart(e, board.id)}
                          onDragEnd={handleBoardDragEnd}
                          onContextMenu={(e) => handleBoardContextMenu(e, board)}
                        >
                          <button
                            type="button"
                            className={`tile-select-chk ${isSelected ? "checked" : ""}`}
                            aria-label={
                              isSelected
                                ? isZh
                                  ? "取消选择"
                                  : "Deselect"
                                : isZh
                                  ? "选择画板"
                                  : "Select board"
                            }
                            aria-pressed={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectBoard(board.id, e);
                            }}
                          >
                            {isSelected && (
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M20 6 9 17l-5-5" />
                              </svg>
                            )}
                          </button>
                          <a
                            className="tile-preview-link"
                            href={getBoardPath(board, boards)}
                            onClick={(e) => handleBoardLinkClick(e, board)}
                          >
                            <BoardPreview
                              boardId={board.id}
                              updatedAt={board.updatedAt}
                              dark={dark}
                            />
                          </a>

                          <div className="tile-body">
                            {editingId === board.id ? (
                              <input
                                className="tile-rename"
                                autoFocus
                                value={editingTitle}
                                onChange={(e) => setEditingTitle(e.target.value)}
                                onBlur={() => handleRenameSubmit(board.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") handleRenameSubmit(board.id);
                                  if (e.key === "Escape") setEditingId(null);
                                }}
                              />
                            ) : (
                              <div className="tile-title-row">
                                <a
                                  className="tile-title"
                                  href={getBoardPath(board, boards)}
                                  onClick={(e) => handleBoardLinkClick(e, board)}
                                >
                                  {board.title}
                                </a>
                                {showFolderPill && (
                                  <button
                                    type="button"
                                    className="tile-folder-tag"
                                    title={boardFolder.name}
                                    onClick={() => {
                                      setQuery("");
                                      setActiveFolder(boardFolder.id);
                                    }}
                                  >
                                    <FolderIcon size={11} />
                                    <span>{boardFolder.name}</span>
                                  </button>
                                )}
                              </div>
                            )}

                            <div className="tile-footer">
                              <div className="tile-meta-group">
                                <span
                                  className="tile-meta"
                                  title={
                                    isTrashView && board.trashedAt
                                      ? `${isZh ? "移入回收站于" : "Trashed"} ${formatShortDate(board.trashedAt)}`
                                      : `Created ${formatShortDate(board.createdAt)}`
                                  }
                                >
                                  {isTrashView && board.trashedAt
                                    ? `${isZh ? "删于 " : "Trashed "}${formatShortDate(board.trashedAt)}`
                                    : formatShortDate(board.updatedAt)}
                                </span>
                                {!isTrashView && board.slug && (
                                  <button
                                    type="button"
                                    className="tile-slug-badge"
                                    title={
                                      isZh
                                        ? `自定义链接：/board/${board.slug}（点击编辑）`
                                        : `Custom slug: /board/${board.slug} (click to edit)`
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSlugModalBoard(board);
                                    }}
                                  >
                                    /{board.slug}
                                  </button>
                                )}
                              </div>

                              <div className="tile-actions">
                                {isTrashView ? (
                                  <>
                                    <button
                                      className="tile-icon-btn tile-restore-btn"
                                      type="button"
                                      title={isZh ? "还原画板" : "Restore board"}
                                      aria-label={isZh ? "还原画板" : "Restore board"}
                                      onClick={() => handleRestoreBoards([board.id])}
                                    >
                                      <svg
                                        width="13"
                                        height="13"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      >
                                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                                        <path d="M3 3v5h5" />
                                      </svg>
                                    </button>
                                    <button
                                      className="tile-icon-btn danger"
                                      type="button"
                                      title={isZh ? "彻底永久删除" : "Delete permanently"}
                                      aria-label={isZh ? "彻底永久删除" : "Delete permanently"}
                                      onClick={() => handleDelete(board)}
                                    >
                                      <svg
                                        width="13"
                                        height="13"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.9"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      >
                                        <path d="M3 6h18" />
                                        <path d="M8 6V4h8v2" />
                                        <path d="M19 6l-1 14H6L5 6" />
                                      </svg>
                                    </button>
                                  </>
                                ) : (
                                  <>
                                <div className="move-menu-wrap">
                                  <button
                                    className={`tile-icon-btn ${moveMenuBoardId === board.id ? "active" : ""}`}
                                    type="button"
                                    title={isZh ? "移动到文件夹" : "Move to folder"}
                                    aria-label={isZh ? "移动到文件夹" : "Move to folder"}
                                    onClick={() =>
                                      setMoveMenuBoardId((cur) =>
                                        cur === board.id ? null : board.id
                                      )
                                    }
                                  >
                                    <FolderIcon size={13} />
                                  </button>
                                  {moveMenuBoardId === board.id && (
                                    <div className="island move-popover" role="menu">
                                      <div className="move-popover-head">
                                        {isZh ? "移动到…" : "Move to…"}
                                      </div>
                                      <button
                                        type="button"
                                        className={`move-option ${!board.folderId ? "active" : ""}`}
                                        onClick={() => handleMoveBoard(board.id, null)}
                                      >
                                        <span>{isZh ? "未归类（根目录）" : "Unfiled (Root)"}</span>
                                        {!board.folderId && <span className="move-check">✓</span>}
                                      </button>
                                      {flattenedFolders.map((f) => (
                                        <button
                                          key={f.id}
                                          type="button"
                                          className={`move-option ${board.folderId === f.id ? "active" : ""}`}
                                          style={{ paddingLeft: `${10 + f.depth * 14}px` }}
                                          onClick={() => handleMoveBoard(board.id, f.id)}
                                        >
                                          <span className="move-option-label">
                                            <FolderIcon size={12} />
                                            <span>{f.name}</span>
                                          </span>
                                          {board.folderId === f.id && (
                                            <span className="move-check">✓</span>
                                          )}
                                        </button>
                                      ))}
                                      <button
                                        type="button"
                                        className="move-option is-create"
                                        onClick={() => {
                                          setMoveMenuBoardId(null);
                                          startCreateFolder(null);
                                        }}
                                      >
                                        + {isZh ? "新建文件夹…" : "New folder…"}
                                      </button>
                                    </div>
                                  )}
                                </div>

                                <a
                                  className="tile-icon-btn"
                                  href={getBoardPath(board, boards)}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={isZh ? "新标签页打开" : "Open in new tab"}
                                  aria-label={isZh ? "新标签页打开" : "Open in new tab"}
                                >
                                  <svg
                                    width="13"
                                    height="13"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.9"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <path d="M15 3h6v6" />
                                    <path d="M10 14 21 3" />
                                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                                  </svg>
                                </a>
                                <button
                                  className="tile-icon-btn"
                                  type="button"
                                  title={isZh ? "重命名" : "Rename"}
                                  aria-label={isZh ? "重命名" : "Rename"}
                                  onClick={() => {
                                    setEditingId(board.id);
                                    setEditingTitle(board.title);
                                  }}
                                >
                                  <svg
                                    width="13"
                                    height="13"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.9"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <path d="M12 20h9" />
                                    <path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z" />
                                  </svg>
                                </button>
                                <button
                                  className="tile-icon-btn danger"
                                  type="button"
                                  title={isZh ? "移入回收站" : "Move to Trash"}
                                  aria-label={isZh ? "移入回收站" : "Move to Trash"}
                                  onClick={() => handleDelete(board)}
                                >
                                  <svg
                                    width="13"
                                    height="13"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.9"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  >
                                    <path d="M3 6h18" />
                                    <path d="M8 6V4h8v2" />
                                    <path d="M19 6l-1 14H6L5 6" />
                                  </svg>
                                </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="canvas-footer">
        <span>Local IndexedDB</span>
        <span aria-hidden="true">·</span>
        {cloudSyncState.enabled ? (
          <button
            type="button"
            className="footer-link"
            onClick={() => setCloudModalOpen(true)}
          >
            {cloudSyncState.status === "live"
              ? isZh
                ? `Cloud E2EE 实时同步中${cloudSyncState.lastSyncAt ? ` · ${formatShortDate(cloudSyncState.lastSyncAt)}` : ""}`
                : `Cloud E2EE live${cloudSyncState.lastSyncAt ? ` · ${formatShortDate(cloudSyncState.lastSyncAt)}` : ""}`
              : cloudSyncState.status === "syncing"
                ? isZh
                  ? "Cloud E2EE 同步中…"
                  : "Cloud E2EE syncing…"
                : cloudSyncState.error || (isZh ? "Cloud E2EE 已启用" : "Cloud E2EE enabled")}
          </button>
        ) : (
          <button
            type="button"
            className="footer-link"
            onClick={() => setCloudModalOpen(true)}
          >
            {isZh ? "开启零账号 E2EE 云同步" : "Set up E2EE Cloud Sync"}
          </button>
        )}
        <span aria-hidden="true">·</span>
        {davConfig.enabled ? (
          <button
            type="button"
            className="footer-link"
            onClick={() => setDavModalOpen(true)}
          >
            {syncMsg ||
              (lastSyncAt
                ? `WebDAV synced ${formatShortDate(lastSyncAt)}`
                : "WebDAV enabled")}
          </button>
        ) : (
          <button
            type="button"
            className="footer-link"
            onClick={() => setDavModalOpen(true)}
          >
            WebDAV
          </button>
        )}
      </footer>

      {/* Marquee rubber-band selection rectangle */}
      {marquee && (
        <div
          className="marquee-box"
          style={{
            left: `${marquee.left}px`,
            top: `${marquee.top}px`,
            width: `${marquee.width}px`,
            height: `${marquee.height}px`,
          }}
        />
      )}

      {/* Floating batch action bar when boards are selected */}
      {visibleSelectedIds.size > 0 && (
        <div className="island batch-bar" role="region" aria-label={isZh ? "批量操作" : "Batch actions"}>
          <span className="batch-count">
            {isZh ? `已选 ${visibleSelectedIds.size} 项` : `${visibleSelectedIds.size} selected`}
          </span>

          <button
            type="button"
            className="batch-link-btn"
            onClick={() => {
              if (visibleSelectedIds.size === filtered.length) {
                setSelectedIds(new Set());
              } else {
                setSelectedIds(new Set(filtered.map((b) => b.id)));
              }
            }}
          >
            {visibleSelectedIds.size === filtered.length
              ? isZh
                ? "取消全选"
                : "Clear all"
              : isZh
                ? "全选"
                : "Select all"}
          </button>

          <span className="batch-sep" aria-hidden="true" />

          {isTrashView ? (
            <button
              type="button"
              className="tool-btn primary compact-btn"
              onClick={() => handleRestoreBoards(Array.from(visibleSelectedIds))}
            >
              <span>{isZh ? "还原选中" : "Restore"}</span>
            </button>
          ) : (
            <div className="batch-move-wrap">
              <button
                type="button"
                className="tool-btn outline compact-btn"
                onClick={() => setBatchMoveOpen((o) => !o)}
              >
                <FolderIcon size={13} />
                <span>{isZh ? "移动到文件夹" : "Move to folder"}</span>
              </button>
              {batchMoveOpen && (
                <div className="island move-popover batch-move-popover" role="menu">
                  <div className="move-popover-head">
                    {isZh
                      ? `移动 ${visibleSelectedIds.size} 个画板到…`
                      : `Move ${visibleSelectedIds.size} boards to…`}
                  </div>
                  <button
                    type="button"
                    className="move-option"
                    onClick={() => handleMoveBoards(Array.from(visibleSelectedIds), null)}
                  >
                    <span>{isZh ? "未归类（根目录）" : "Unfiled (Root)"}</span>
                  </button>
                  {flattenedFolders.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className="move-option"
                      style={{ paddingLeft: `${10 + f.depth * 14}px` }}
                      onClick={() => handleMoveBoards(Array.from(visibleSelectedIds), f.id)}
                    >
                      <span className="move-option-label">
                        <FolderIcon size={12} />
                        <span>{f.name}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="tool-btn danger-text compact-btn"
            onClick={() => handleDeleteBoards(Array.from(visibleSelectedIds))}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
            </svg>
            <span>
              {isTrashView
                ? isZh
                  ? "彻底删除"
                  : "Delete forever"
                : isZh
                  ? "移入回收站"
                  : "Trash"}
            </span>
          </button>

          <button
            type="button"
            className="tile-icon-btn"
            title={isZh ? "取消选择 (Esc)" : "Clear selection (Esc)"}
            aria-label={isZh ? "取消选择" : "Clear selection"}
            onClick={() => setSelectedIds(new Set())}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Right-click context menu */}
      {ctxMenu && (() => {
        const targetBoard =
          ctxMenu.kind === "board"
            ? filtered.find((b) => b.id === ctxMenu.boardId) || null
            : null;
        const targetFolder =
          ctxMenu.kind === "folder"
            ? folderMap.get(ctxMenu.folderId) || null
            : null;
        const batchBoardIds =
          ctxMenu.kind === "board"
            ? visibleSelectedIds.size > 1 && visibleSelectedIds.has(ctxMenu.boardId)
              ? Array.from(visibleSelectedIds)
              : targetBoard
                ? [targetBoard.id]
                : []
            : [];
        const isMulti = batchBoardIds.length > 1;

        return (
          <div
            className="island ctx-menu"
            role="menu"
            style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {ctxMenu.kind === "board" && targetBoard && (
              <>
                {isMulti && (
                  <div className="ctx-head">
                    {isZh ? `已选 ${batchBoardIds.length} 个画板` : `${batchBoardIds.length} boards selected`}
                  </div>
                )}

                {isTrashView ? (
                  <>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => handleRestoreBoards(batchBoardIds)}
                    >
                      <span>
                        {isMulti
                          ? isZh
                            ? `还原选中的 ${batchBoardIds.length} 个画板`
                            : `Restore ${batchBoardIds.length} boards`
                          : isZh
                            ? "还原画板"
                            : "Restore board"}
                      </span>
                    </button>
                    <div className="ctx-sep" />
                    <button
                      type="button"
                      className="ctx-item danger"
                      onClick={() => handleDeleteBoards(batchBoardIds)}
                    >
                      <span>
                        {isMulti
                          ? isZh
                            ? `彻底删除 ${batchBoardIds.length} 个画板`
                            : `Delete ${batchBoardIds.length} forever`
                          : isZh
                            ? "彻底永久删除"
                            : "Delete permanently"}
                      </span>
                    </button>
                  </>
                ) : (
                  <>
                {!isMulti && (
                  <>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        navigate(getBoardPath(targetBoard, boards));
                      }}
                    >
                      <span>{isZh ? "打开画板" : "Open board"}</span>
                    </button>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        window.open(getBoardPath(targetBoard, boards), "_blank");
                      }}
                    >
                      <span>{isZh ? "在新标签页打开" : "Open in new tab"}</span>
                    </button>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        setEditingId(targetBoard.id);
                        setEditingTitle(targetBoard.title);
                      }}
                    >
                      <span>{isZh ? "重命名" : "Rename"}</span>
                    </button>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        setSlugModalBoard(targetBoard);
                      }}
                    >
                      <span>{isZh ? "自定义链接 (Slug)" : "Custom URL (Slug)"}</span>
                    </button>
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => handleExportBoard(targetBoard)}
                    >
                      <span>{isZh ? "导出 .excalidraw" : "Export .excalidraw"}</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="ctx-item"
                  onClick={() =>
                    setCtxMenu((prev) =>
                      prev ? { ...prev, moveExpanded: !prev.moveExpanded } : null
                    )
                  }
                >
                  <span>{isZh ? "移动到文件夹" : "Move to folder"}</span>
                  <span className="ctx-arrow">{ctxMenu.moveExpanded ? "▾" : "▸"}</span>
                </button>

                {ctxMenu.moveExpanded && (
                  <div className="ctx-sublist">
                    <button
                      type="button"
                      className={`ctx-item ctx-sub-item ${!isMulti && !targetBoard.folderId ? "active" : ""}`}
                      onClick={() => handleMoveBoards(batchBoardIds, null)}
                    >
                      <span>{isZh ? "未归类（根目录）" : "Unfiled (Root)"}</span>
                      {!isMulti && !targetBoard.folderId && <span>✓</span>}
                    </button>
                    {flattenedFolders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className={`ctx-item ctx-sub-item ${!isMulti && targetBoard.folderId === f.id ? "active" : ""}`}
                        style={{ paddingLeft: `${14 + f.depth * 12}px` }}
                        onClick={() => handleMoveBoards(batchBoardIds, f.id)}
                      >
                        <span className="move-option-label">
                          <FolderIcon size={12} />
                          <span>{f.name}</span>
                        </span>
                        {!isMulti && targetBoard.folderId === f.id && <span>✓</span>}
                      </button>
                    ))}
                  </div>
                )}

                <div className="ctx-sep" />
                <button
                  type="button"
                  className="ctx-item danger"
                  onClick={() => handleDeleteBoards(batchBoardIds)}
                >
                  <span>
                    {isMulti
                      ? isZh
                        ? `将选中的 ${batchBoardIds.length} 个画板移入回收站`
                        : `Move ${batchBoardIds.length} boards to Trash`
                      : isZh
                        ? "移入回收站"
                        : "Move to Trash"}
                  </span>
                </button>
                  </>
                )}
              </>
            )}

            {ctxMenu.kind === "folder" && targetFolder && (
              <>
                <div className="ctx-head">{targetFolder.name}</div>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    setQuery("");
                    setActiveFolder(targetFolder.id);
                  }}
                >
                  <span>{isZh ? "打开文件夹" : "Open folder"}</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={async () => {
                    setCtxMenu(null);
                    const b = await createBoard(formatBoardDate(), undefined, targetFolder.id);
                    scheduleAutoSync(2000);
                    navigate(`/board/${b.id}`);
                  }}
                >
                  <span>{isZh ? "在此新建画板" : "New board here"}</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    startCreateFolder(targetFolder.id);
                  }}
                >
                  <span>{isZh ? "新建子文件夹" : "New subfolder"}</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    setEditingFolderId(targetFolder.id);
                    setEditingFolderName(targetFolder.name);
                  }}
                >
                  <span>{isZh ? "重命名" : "Rename"}</span>
                </button>
                <div className="ctx-sep" />
                <button
                  type="button"
                  className="ctx-item danger"
                  onClick={() => {
                    setCtxMenu(null);
                    handleDeleteFolder(targetFolder);
                  }}
                >
                  <span>{isZh ? "删除文件夹" : "Delete folder"}</span>
                </button>
              </>
            )}

            {ctxMenu.kind === "canvas" && (
              <>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    handleCreate(false);
                  }}
                >
                  <span>{isZh ? "新建画板" : "New board"}</span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    startCreateFolder(currentFolderId);
                  }}
                >
                  <span>
                    {currentFolderId
                      ? isZh
                        ? "新建子文件夹"
                        : "New subfolder"
                      : isZh
                        ? "新建文件夹"
                        : "New folder"}
                  </span>
                </button>
                <button
                  type="button"
                  className="ctx-item"
                  onClick={() => {
                    setCtxMenu(null);
                    fileInputRef.current?.click();
                  }}
                >
                  <span>{isZh ? "导入 .excalidraw / PDF" : "Import .excalidraw / PDF"}</span>
                </button>
                {filtered.length > 0 && (
                  <>
                    <div className="ctx-sep" />
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        setSelectedIds(new Set(filtered.map((b) => b.id)));
                      }}
                    >
                      <span>{isZh ? "全选当前画板" : "Select all boards"}</span>
                      <span className="ctx-kbd">Ctrl+A</span>
                    </button>
                  </>
                )}
                {davConfig.enabled && (
                  <>
                    <div className="ctx-sep" />
                    <button
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        setCtxMenu(null);
                        runManualSync();
                      }}
                    >
                      <span>{isZh ? "立即同步 WebDAV" : "Sync WebDAV now"}</span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        );
      })()}

      {globalSearchOpen && (
        <GlobalSearchModal
          isZh={isZh}
          dark={dark}
          onSelectHit={(hit, indexedBoards) => {
            const path = getBoardPath(
              { id: hit.boardId, slug: hit.boardSlug },
              indexedBoards || boards || []
            );
            navigate(path, {
              state: hit.elementId ? { focusSearchHit: hit } : null,
            });
          }}
          onClose={() => setGlobalSearchOpen(false)}
        />
      )}

      {cloudModalOpen && (
        <CloudSyncModal
          syncState={cloudSyncState}
          isZh={isZh}
          dark={dark}
          webdavEnabled={davConfig.enabled}
          onDisableWebDAV={() => {
            const saved = saveWebDAVConfig({ ...davConfig, enabled: false });
            setDavConfig(saved);
            setSyncState("idle");
            setSyncMsg("");
          }}
          onOpenWebDAV={() => setDavModalOpen(true)}
          onSynced={refresh}
          onClose={() => setCloudModalOpen(false)}
        />
      )}

      {davModalOpen && (
        <WebDAVModal
          config={davConfig}
          isZh={isZh}
          onClose={() => setDavModalOpen(false)}
          onSavedAndSync={async (saved, disabledOnly) => {
            setDavConfig(saved);
            if (disabledOnly) {
              setSyncState("idle");
              setSyncMsg("");
              return;
            }
            await runManualSync(saved);
          }}
        />
      )}

      {fontModalOpen && (
        <FontSettingsModal
          isZh={isZh}
          isDark={dark}
          onClose={() => setFontModalOpen(false)}
        />
      )}

      {slugModalBoard && (
        <SlugModal
          board={slugModalBoard}
          isZh={isZh}
          isDark={dark}
          onSave={async (nextSlug) => {
            const res = await updateBoardSlug(slugModalBoard.id, nextSlug);
            if (res?.ok) {
              scheduleAutoSync(2000);
              await refresh();
            }
            return res;
          }}
          onClose={() => setSlugModalBoard(null)}
        />
      )}

      {pendingPdfFile && (
        <PdfImportModal
          file={pendingPdfFile}
          isZh={isZh}
          isDark={dark}
          cjkFont={getDefaultCjkFontId()}
          fontFamily={getDefaultLatinFontFamily()}
          startX={72}
          startY={120}
          mode="home"
          onImported={handlePdfCreateBoard}
          onClose={() => setPendingPdfFile(null)}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".excalidraw,.json,.pdf,application/json,application/pdf"
        hidden
        onChange={(e) => {
          handleImportNewBoard(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}
