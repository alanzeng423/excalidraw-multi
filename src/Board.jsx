import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  loadFromBlob,
  restoreElements,
  serializeAsJSON,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import {
  channel,
  createBoardSnapshot,
  ensureBoard,
  getBoardMeta,
  loadBoard,
  loadLibraryData,
  newId,
  onStorageEvent,
  renameBoard,
  resolveBoardByRef,
  restoreBoard,
  saveBoard,
  saveLibraryData,
  stripAppState,
  updateBoardSlug,
} from "./storage";
import { reconcileElements } from "./reconcileCore";
import {
  getCloudSyncState,
  initCloudSync,
  onCloudSyncState,
  pushBoardSnapshotToCloud,
  scheduleCloudSync,
} from "./cloudSync";
import HistoryModal from "./HistoryModal";
import CloudSyncModal from "./CloudSyncModal";
import { getBoardPath, safeDecodeRef } from "./slugCore";
import SlugModal from "./SlugModal";
import { isPdfFile } from "./pdfCore";
import PdfImportModal from "./PdfImportModal";
import SmartGuidesOverlay from "./SmartGuidesOverlay";
import {
  buildSnappedLinearElement,
  collectReferenceBoxes,
  computeDragGuides,
  computeLinearAxisGuide,
  computeResizeGuides,
  getElementBox,
  getGroupBox,
  getSmartGuidesEnabled,
  resolveDrawAnchorPoint,
  setSmartGuidesEnabled,
} from "./smartGuidesCore";
import { scheduleAutoSync } from "./webdav";
import { createShareLink } from "./share";
import { DEFAULT_MARKDOWN, MARKDOWN_LINK } from "./markdown";
import MarkdownCard from "./MarkdownCard";
import { TABLE_LINK, createDefaultTable } from "./tableData";
import TableCard, { requestTableCellEdit } from "./TableCard";
import TextStylePanel from "./TextStylePanel";
import {
  ensureCjkFontLoaded,
  getDefaultCjkFontId,
  getDefaultLatinFontFamily,
  getElementFontFamilyStr,
  markLegacyTextIds,
  onCjkFontLoaded,
  onDefaultFontsChange,
  preloadSceneCjkFonts,
} from "./cjkFonts";
import FontSettingsModal from "./FontSettingsModal";
import {
  getNativeMarkdownEnabled,
  measureNativeTextBox,
  setNativeMarkdownEnabled,
  wrapElementText,
} from "./nativeMarkdown";
import {
  createBoardAgentClient,
  describeAgentToolCall,
  getBoardAgentConfig,
  isWriteAgentTool,
  rotateBoardAgentSecret,
  saveBoardAgentConfig,
} from "./agentBridge";
import { executeAgentTool } from "./agentEngine";
import AgentBridgeModal from "./AgentBridgeModal";
import BoardSidebar from "./BoardSidebar";
import NoteAnchorOverlay from "./NoteAnchorOverlay";
import {
  NOTE_PLACEHOLDER_COLOR_DARK,
  NOTE_PLACEHOLDER_COLOR_LIGHT,
  NOTE_PLACEHOLDER_EN,
  NOTE_PLACEHOLDER_ZH,
  computeNoteBorderScreenRect,
  createDefaultNoteAnchorSpec,
  enforcePinnedPositions,
  extractBoardOutline,
  isNoteAnchorBorderVisible,
  resolveOutlineScrollTarget,
  setDefaultNoteBorderVisible,
} from "./outlineCore";
import {
  extractOrderedFrames,
  moveFrameSlide,
  toggleFrameHiddenInScene,
} from "./presentationCore";
import { extractBoardSearchDoc } from "./searchCore";
import {
  BOARD_ELEMENTS_MIME,
  buildElementsPayload,
  findFreeY,
  getCopyableTextElements,
  joinElementsText,
} from "./canvasClipboard";
import { getAutoWrapCap, planAutoWrap, shouldPasteAsSingleText } from "./textAutoWrap";
import PresentationOverlay from "./PresentationOverlay";
import PdfExportModal from "./PdfExportModal";
import GlobalSearchModal from "./GlobalSearchModal";
import PenBox from "./PenBox";
import { loadDevicePenMode, loadWritingMode, saveWritingMode } from "./penCore";
import {
  useDevicePenModePersistence,
  useWritingModeGestures,
  useWritingModeSync,
} from "./useWritingMode";

const LANG_KEY = "excalidraw-multi:lang";
const SIDEBAR_OPEN_KEY = "excalidraw-multi:board-sidebar-open";
const SIDEBAR_TAB_KEY = "excalidraw-multi:board-sidebar-tab";

function getInitialSidebarOpen() {
  if (typeof window !== "undefined" && window.innerWidth <= 768) {
    return false;
  }
  try {
    const saved = localStorage.getItem(SIDEBAR_OPEN_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch {}
  return typeof window !== "undefined" ? window.innerWidth >= 900 : true;
}

function getIsMobileViewport() {
  if (typeof window === "undefined") return false;
  return window.innerWidth <= 768;
}

function getInitialSidebarTab() {
  try {
    const saved = localStorage.getItem(SIDEBAR_TAB_KEY);
    if (saved === "files" || saved === "outline" || saved === "props") {
      return saved;
    }
  } catch {}
  return "files";
}

function getSavedLang() {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    return saved === "en" ? "en" : "zh-CN";
  } catch {
    return "zh-CN";
  }
}

const SHARE_TTL_OPTIONS = [
  { value: 604800, zh: "7 天", en: "7 days" },
  { value: 2592000, zh: "30 天", en: "30 days" },
  { value: 7776000, zh: "90 天", en: "90 days" },
  { value: 0, zh: "永久", en: "Never" },
];

const SAVE_DEBOUNCE_MS = 600;

export default function Board() {
  const { id: boardRef } = useParams();
  const [resolved, setResolved] = useState({ ref: null, id: null });

  useEffect(() => {
    let cancelled = false;
    const rawRef = boardRef || "";
    (async () => {
      const found = await resolveBoardByRef(rawRef);
      if (cancelled) return;
      const targetId = found ? found.id : safeDecodeRef(rawRef) || newId();
      setResolved((prev) =>
        prev.id === targetId && prev.ref === rawRef
          ? prev
          : { ref: rawRef, id: targetId }
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [boardRef]);

  if (!resolved.id) {
    return <div className="board" />;
  }
  return <BoardCanvas key={resolved.id} id={resolved.id} />;
}

function BoardCanvas({ id }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [api, setApi] = useState(null);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugModalOpen, setSlugModalOpen] = useState(false);
  const [pendingPdfFile, setPendingPdfFile] = useState(null);
  const [status, setStatus] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [trashed, setTrashed] = useState(false);
  const [nativeMd, setNativeMd] = useState(() => getNativeMarkdownEnabled());
  const [smartGuides, setSmartGuides] = useState(() => getSmartGuidesEnabled());
  const [langCode, setLangCode] = useState(getSavedLang);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [cloudSyncOpen, setCloudSyncOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [pdfExportOpen, setPdfExportOpen] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [presentStartFrameId, setPresentStartFrameId] = useState(null);
  const [orderedFrames, setOrderedFrames] = useState([]);
  const [cloudSyncState, setCloudSyncState] = useState(() => getCloudSyncState());
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentConfig, setAgentConfig] = useState(() => getBoardAgentConfig(id));
  const [agentStatus, setAgentStatus] = useState("off");
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentToast, setAgentToast] = useState("");
  const [agentLogs, setAgentLogs] = useState([]);
  const [pendingAgentConfirm, setPendingAgentConfirm] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(getInitialSidebarOpen);
  const [sidebarTab, setSidebarTab] = useState(getInitialSidebarTab);
  const [isMobileViewport, setIsMobileViewport] = useState(getIsMobileViewport);
  const [writingMode, setWritingModeState] = useState(loadWritingMode);
  const setWritingMode = useCallback((next) => {
    setWritingModeState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      saveWritingMode(value);
      return value;
    });
  }, []);
  const disableWritingMode = useCallback(() => setWritingMode(false), [setWritingMode]);
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 768px)");
    const sync = () => {
      const mobile = mq.matches;
      setIsMobileViewport(mobile);
      if (mobile) setSidebarOpen(false);
    };
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  // Excalidraw switches to its compact (mobile) layout based on the *canvas*
  // size, not the window: e.g. a 920px window with the sidebar open, or a short
  // landscape phone. Mirror that so exactly one app toolbar is always mounted.
  const [editorCompact, setEditorCompact] = useState(false);
  useEffect(() => {
    if (!api) return;
    const el = document.querySelector(".board .excalidraw.excalidraw-container");
    if (!el) return;
    const sync = () => setEditorCompact(el.classList.contains("excalidraw--mobile"));
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, [api]);
  const showMobileHeader = (isMobileViewport || editorCompact) && !presenting;
  const [outlineItems, setOutlineItems] = useState([]);
  const [hasPropsPanel, setHasPropsPanel] = useState(false);
  const [noteAnchorState, setNoteAnchorState] = useState(null); // { id, pinned, showBorder, isPlaceholder, selected, left, top }
  const noteBorderBusRef = useRef(null);
  const [fontModalOpen, setFontModalOpen] = useState(false);
  const [defaultFonts, setDefaultFonts] = useState(() => ({
    cjkFontId: getDefaultCjkFontId(),
    latinFontFamily: getDefaultLatinFontFamily(),
  }));

  useEffect(() => {
    return onDefaultFontsChange(setDefaultFonts);
  }, []);

  useEffect(() => {
    initCloudSync().catch(() => {});
    return onCloudSyncState(setCloudSyncState);
  }, []);

  const agentModeRef = useRef(agentConfig.mode);
  agentModeRef.current = agentConfig.mode;
  const titleRef = useRef(title);
  titleRef.current = title;
  const langRef = useRef(langCode);
  langRef.current = langCode;
  const agentToastTimerRef = useRef(null);
  const outlineHashRef = useRef("");
  const framesHashRef = useRef("");
  const presentingRef = useRef(presenting);
  presentingRef.current = presenting;
  const smartGuidesRef = useRef(smartGuides);
  smartGuidesRef.current = smartGuides;
  const smartGuidesBusRef = useRef(null);
  const altKeyRef = useRef(false);
  const guideSessionRef = useRef({
    mode: null,
    elementId: null,
    anchorBox: null,
    drawAnchorPoint: null,
    drawInitialBox: null,
    lastPointerDownScene: null,
    pendingSnap: null,
    lastGuides: null,
    fadeTimer: null,
  });

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Alt") altKeyRef.current = true;
    };
    const onKeyUp = (e) => {
      if (e.key === "Alt") altKeyRef.current = false;
    };
    const onBlur = () => {
      altKeyRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      if (guideSessionRef.current.fadeTimer) {
        clearTimeout(guideSessionRef.current.fadeTimer);
      }
    };
  }, []);

  const readyRef = useRef(false);
  const readOnlyRef = useRef(false);
  const librarySyncingRef = useRef(false);
  const timerRef = useRef(null);
  const pendingRef = useRef(null);
  const versionHashRef = useRef(-1);
  const fileIdsRef = useRef(new Set());
  const knownTextIdsRef = useRef(new Set());
  const fileInputRef = useRef(null);
  const pdfInputRef = useRef(null);
  const shareMenuRef = useRef(null);

  useEffect(() => {
    if (!shareMenuOpen) return;
    const onPointerDown = (e) => {
      if (shareMenuRef.current && !shareMenuRef.current.contains(e.target)) {
        setShareMenuOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setShareMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [shareMenuOpen]);

  const libraryAdapter = useMemo(
    () => ({
      async load() {
        const { libraryItems } = await loadLibraryData();
        return { libraryItems };
      },
      async save({ libraryItems }) {
        if (librarySyncingRef.current) return;
        await saveLibraryData(libraryItems);
        scheduleAutoSync(4000);
      },
    }),
    []
  );

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });

  // Reload per-board Agent config when switching boards
  useEffect(() => {
    setAgentConfig(getBoardAgentConfig(id));
    setAgentLogs([]);
    setPendingAgentConfirm(null);
  }, [id]);

  // Connect live WebSocket bridge for external Agents when enabled on this board
  useEffect(() => {
    if (!api || readOnly || !agentConfig.enabled) {
      setAgentStatus("off");
      return;
    }

    const pushLog = (summary, state) => {
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(
        now.getMinutes()
      ).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
      setAgentLogs((prev) => [
        { id: `${Date.now()}_${Math.random()}`, time, summary, state },
        ...prev.slice(0, 14),
      ]);
    };

    const flashToast = (msg) => {
      if (agentToastTimerRef.current) clearTimeout(agentToastTimerRef.current);
      setAgentToast(msg);
      agentToastTimerRef.current = setTimeout(() => setAgentToast(""), 2800);
    };

    const client = createBoardAgentClient({
      boardId: id,
      secret: agentConfig.secret,
      onStatus: setAgentStatus,
      onRpcRequest: async (toolName, toolArgs) => {
        const curZh = langRef.current === "zh-CN";
        const mode = agentModeRef.current;
        const summary = describeAgentToolCall(toolName, toolArgs, curZh);
        const isWrite = isWriteAgentTool(toolName);

        if (isWrite && mode === "readonly") {
          pushLog(summary, "denied");
          throw new Error(
            "Board Agent Bridge is currently in Read-Only mode. Ask the user to switch to Auto or Confirm mode."
          );
        }

        if (isWrite && mode === "confirm") {
          const approved = await new Promise((resolve) => {
            setPendingAgentConfirm({
              toolName,
              summary,
              resolve: (ok) => {
                setPendingAgentConfirm(null);
                resolve(ok);
              },
            });
          });
          if (!approved) {
            pushLog(summary, "denied");
            throw new Error("User rejected this board modification.");
          }
        }

        setAgentBusy(true);
        try {
          const result = await executeAgentTool(api, toolName, toolArgs, {
            boardId: id,
            title: titleRef.current,
          });
          pushLog(summary, "ok");
          if (isWrite) {
            flashToast(
              curZh
                ? `Agent · ${summary}（Ctrl+Z 可撤回）`
                : `Agent · ${summary} (Ctrl+Z to undo)`
            );
          } else {
            flashToast(`Agent · ${summary}`);
          }
          return result;
        } catch (err) {
          pushLog(`${summary}: ${err?.message || err}`, "err");
          throw err;
        } finally {
          setAgentBusy(false);
        }
      },
    });

    return () => {
      client.stop();
      if (agentToastTimerRef.current) clearTimeout(agentToastTimerRef.current);
    };
  }, [api, id, readOnly, agentConfig.enabled, agentConfig.secret]);

  const toggleLang = useCallback(() => {
    setLangCode((prev) => {
      const next = prev === "zh-CN" ? "en" : "zh-CN";
      try {
        localStorage.setItem(LANG_KEY, next);
      } catch {}
      return next;
    });
  }, []);

  const initialData = useMemo(
    () =>
      (async () => {
        const meta = await ensureBoard(id);
        setTitle(meta.title);
        setSlug(meta.slug || "");
        setTrashed(Boolean(meta.trashedAt));
        document.title = `${meta.title} · Excalidraw`;
        const { scene, files } = await loadBoard(id);
        const defaultLatin = getDefaultLatinFontFamily();
        const defaultCjk = getDefaultCjkFontId();
        let initialElements = scene?.elements || [];
        const hasLiveElements = initialElements.some((el) => el && !el.isDeleted);
        let seededNote = false;
        if (!hasLiveElements && !readOnlyRef.current) {
          const isZhNow = langRef.current === "zh-CN";
          const spec = createDefaultNoteAnchorSpec({
            id: `note_${newId()}`,
            isZh: isZhNow,
            cjkFont: defaultCjk,
            fontFamily: scene?.appState?.currentItemFontFamily ?? defaultLatin,
            isDark: scene?.appState?.theme === "dark",
          });
          const [restoredNote] = restoreElements([spec], null);
          if (restoredNote) {
            const measured = measureNativeTextBox(
              restoredNote.text,
              restoredNote.fontSize || 20,
              getElementFontFamilyStr(restoredNote),
              restoredNote.lineHeight || 1.3
            );
            initialElements = [
              {
                ...restoredNote,
                width: Math.max(measured.width + 12, 360),
                height: Math.max(measured.height, 28),
              },
            ];
            seededNote = true;
          }
        }
        markLegacyTextIds(initialElements);
        knownTextIdsRef.current = new Set(
          initialElements.filter((el) => el?.type === "text").map((el) => el.id)
        );
        preloadSceneCjkFonts(initialElements);
        fileIdsRef.current = new Set(Object.keys(files));
        versionHashRef.current = hashElements(initialElements);
        setIsDark(scene?.appState?.theme === "dark");
        setOutlineItems(
          extractBoardOutline(initialElements, { isZh: langRef.current === "zh-CN" })
        );
        setOrderedFrames(
          extractOrderedFrames(initialElements, {
            isZh: langRef.current === "zh-CN",
            includeHidden: true,
          })
        );
        setTimeout(() => {
          readyRef.current = true;
        }, 0);
        return {
          elements: initialElements,
          appState: {
            ...(scene?.appState || {}),
            currentItemFontFamily:
              scene?.appState?.currentItemFontFamily ?? defaultLatin,
            objectsSnapModeEnabled: getSmartGuidesEnabled(),
            // Pen mode belongs to the device, not the (synced) board.
            ...loadDevicePenMode(),
            ...(seededNote ? { scrollX: 0, scrollY: 0 } : {}),
            collaborators: new Map(),
          },
          files,
          scrollToContent: !seededNote && !scene?.appState,
        };
      })(),
    [id]
  );

  useEffect(() => {
    if (!navigator.locks) return;
    let release;
    navigator.locks.request(
      `excalidraw-multi:board:${id}`,
      { ifAvailable: true },
      (lock) => {
        if (!lock) {
          readOnlyRef.current = true;
          setReadOnly(true);
          return;
        }
        return new Promise((resolve) => {
          release = resolve;
        });
      }
    );
    return () => release?.();
  }, [id]);

  const flushSave = useCallback(async () => {
    clearTimeout(timerRef.current);
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending || readOnlyRef.current) return;
    setStatus("保存中…");
    const ok = await saveBoard(id, pending.scene, pending.files, pending.touch);
    if (!ok) {
      setDeleted(true);
      setStatus("");
      return;
    }
    setStatus("已保存");
    if (pending.touch) {
      scheduleAutoSync(4000);
      createBoardSnapshot(id, {
        elements: pending.scene.elements,
        appState: pending.scene.appState,
        manual: false,
      })
        .then((snapRes) => {
          if (snapRes?.created && snapRes.snapshot) {
            pushBoardSnapshotToCloud(id, snapRes.snapshot, snapRes.data).catch(() => {});
          }
        })
        .catch(() => {});
    }
  }, [id]);

  useEffect(() => {
    if (!api) return;
    return onCjkFontLoaded(() => {
      api.refresh?.();
    });
  }, [api]);

  useEffect(() => {
    if (!api || readOnly || presenting) {
      noteBorderBusRef.current?.clear();
      return;
    }
    const elements = api.getSceneElements();
    const appState = api.getAppState();
    const activeNote = elements.find(
      (el) => el && !el.isDeleted && el.type === "text" && el.customData?.isNoteAnchor
    );
    if (activeNote && isNoteAnchorBorderVisible(activeNote)) {
      const zoom = appState?.zoom?.value || 1;
      const scrollX = appState?.scrollX || 0;
      const scrollY = appState?.scrollY || 0;
      noteBorderBusRef.current?.update(
        {
          note: {
            id: activeNote.id,
            x: activeNote.x,
            y: activeNote.y,
            width: activeNote.width,
            height: activeNote.height,
            angle: activeNote.angle || 0,
            customData: activeNote.customData,
          },
          viewport: { scrollX, scrollY, zoom },
          selected: Boolean(appState?.selectedElementIds?.[activeNote.id]),
          editing: appState?.editingTextElement?.id === activeNote.id,
        },
        `resync:${activeNote.id}:${Date.now()}`
      );
    }
  }, [api, readOnly, presenting]);

  const handleChange = useCallback(
    (elements, appState, files) => {
      const nextDark = appState?.theme === "dark";
      setIsDark((prev) => (prev === nextDark ? prev : nextDark));

      // Keep live outline & OneNote anchor state synchronized
      const activeNote = elements.find(
        (el) => el && !el.isDeleted && el.type === "text" && el.customData?.isNoteAnchor
      );
      if (activeNote) {
        const isSelected = Boolean(appState?.selectedElementIds?.[activeNote.id]);
        const isEditing = appState?.editingTextElement?.id === activeNote.id;
        const showBorder = isNoteAnchorBorderVisible(activeNote);
        const zoom = appState?.zoom?.value || 1;
        const scrollX = appState?.scrollX || 0;
        const scrollY = appState?.scrollY || 0;
        const left = (activeNote.x + scrollX) * zoom;
        const top = (activeNote.y + scrollY) * zoom;

        if (showBorder && !readOnlyRef.current && !presentingRef.current) {
          const borderSig = `${activeNote.id}:${Math.round(activeNote.x)},${Math.round(activeNote.y)},${Math.round(activeNote.width || 0)}x${Math.round(activeNote.height || 0)}:${Math.round(scrollX)},${Math.round(scrollY)},${zoom.toFixed(3)}:${activeNote.customData?.isPlaceholder ? 1 : 0}:${isSelected ? 1 : 0}:${isEditing ? 1 : 0}:${(activeNote.angle || 0).toFixed(3)}`;
          noteBorderBusRef.current?.update(
            {
              note: {
                id: activeNote.id,
                x: activeNote.x,
                y: activeNote.y,
                width: activeNote.width,
                height: activeNote.height,
                angle: activeNote.angle || 0,
                customData: activeNote.customData,
              },
              viewport: { scrollX, scrollY, zoom },
              selected: isSelected,
              editing: isEditing,
            },
            borderSig
          );
        } else {
          noteBorderBusRef.current?.clear();
        }

        setNoteAnchorState((prev) => {
          const next = {
            id: activeNote.id,
            pinned: Boolean(activeNote.customData?.pinned),
            showBorder,
            isPlaceholder: Boolean(activeNote.customData?.isPlaceholder),
            selected: isSelected && !isEditing,
            left: Math.round(left),
            top: Math.round(top),
          };
          if (
            prev &&
            prev.id === next.id &&
            prev.pinned === next.pinned &&
            prev.showBorder === next.showBorder &&
            prev.isPlaceholder === next.isPlaceholder &&
            prev.selected === next.selected &&
            (!next.selected ||
              (Math.abs(prev.left - next.left) < 2 &&
                Math.abs(prev.top - next.top) < 2))
          ) {
            return prev;
          }
          return next;
        });
      } else {
        noteBorderBusRef.current?.clear();
        setNoteAnchorState((prev) => (prev ? null : prev));
      }

      const hash = hashElements(elements);
      const elementsChanged = hash !== versionHashRef.current;

      if (elementsChanged || outlineHashRef.current === "") {
        const isZhNow = langRef.current === "zh-CN";
        const nextOutline = extractBoardOutline(elements, {
          isZh: isZhNow,
        });
        const sig = nextOutline
          .map(
            (o) =>
              `${o.id}:${o.text}:${o.depth}:${o.meta}:${o.slideOrder ?? ""}:${o.slideHidden ? 1 : 0}`
          )
          .join("|");
        if (sig !== outlineHashRef.current) {
          outlineHashRef.current = sig;
          setOutlineItems(nextOutline);
        }

        const nextFrames = extractOrderedFrames(elements, {
          isZh: isZhNow,
          includeHidden: true,
        });
        const fSig = nextFrames
          .map(
            (f) =>
              `${f.id}:${f.name}:${f.hidden ? 1 : 0}:${Math.round(f.width)}x${Math.round(f.height)}`
          )
          .join("|");
        if (fSig !== framesHashRef.current) {
          framesHashRef.current = fSig;
          setOrderedFrames(nextFrames);
        }
      }

      if (!readyRef.current || readOnlyRef.current) return;

      // PowerPoint-style Smart Guides (drag alignment/spacing + resize/draw equal-width/height)
      if (api) {
        const sess = guideSessionRef.current;
        const zoom = appState?.zoom?.value || 1;
        const scrollX = appState?.scrollX || 0;
        const scrollY = appState?.scrollY || 0;
        const viewW = (appState?.width || 1200) / zoom;
        const viewH = (appState?.height || 800) / zoom;
        const viewportBox = {
          left: -scrollX,
          top: -scrollY,
          right: -scrollX + viewW,
          bottom: -scrollY + viewH,
        };
        const threshold = 6 / zoom;

        const isResizing = Boolean(appState?.resizingElement || appState?.isResizing);
        const newElType = appState?.newElement?.type;
        const multiEl = appState?.multiElement;
        const isDrawingLinear = newElType === "line" || newElType === "arrow";
        const isDrawingMultiLinear = Boolean(
          multiEl && (multiEl.type === "line" || multiEl.type === "arrow")
        );
        const isDrawingNew = Boolean(
          appState?.newElement &&
            newElType !== "freedraw" &&
            !isDrawingLinear
        );
        const linearEditor =
          appState?.editingLinearElement?.isDragging
            ? appState.editingLinearElement
            : appState?.selectedLinearElement?.isDragging
              ? appState.selectedLinearElement
              : appState?.editingLinearElement?.lastUncommittedPoint != null
                ? appState.editingLinearElement
                : null;
        const isEditingLinear = Boolean(linearEditor);
        const isDraggingSel = Boolean(
          appState?.selectedElementsAreBeingDragged ||
            (appState?.draggingElement && !appState?.newElement)
        );

        let resizingLinearEl = null;
        if (
          isResizing &&
          !isDrawingLinear &&
          !isDrawingMultiLinear &&
          !isEditingLinear
        ) {
          let cand = appState?.resizingElement || null;
          if (!cand) {
            const selIds = Object.keys(appState?.selectedElementIds || {}).filter(
              (k) => appState.selectedElementIds[k]
            );
            if (selIds.length === 1) {
              cand = elements.find((e) => e && !e.isDeleted && e.id === selIds[0]);
            }
          } else {
            cand =
              elements.find((e) => e && !e.isDeleted && e.id === cand.id) || cand;
          }
          if (cand && !cand.isDeleted && (cand.type === "line" || cand.type === "arrow")) {
            resizingLinearEl = cand;
          }
        }

        if (!smartGuidesRef.current || altKeyRef.current) {
          sess.mode = null;
          sess.elementId = null;
          sess.anchorBox = null;
          sess.drawAnchorPoint = null;
          sess.drawInitialBox = null;
          sess.pendingSnap = null;
          sess.pendingLinearSnap = null;
          sess.linearBaseWorldPts = null;
          smartGuidesBusRef.current?.clear();
        } else if (
          isDrawingLinear ||
          isDrawingMultiLinear ||
          isEditingLinear ||
          resizingLinearEl
        ) {
          if (sess.fadeTimer) {
            clearTimeout(sess.fadeTimer);
            sess.fadeTimer = null;
          }
          sess.pendingSnap = null;

          let linearEl = null;
          let activePointIndex = null;
          let allowPendingSnap = true;

          if (isDrawingLinear) {
            const rawNew = appState.newElement;
            linearEl =
              elements.find((e) => e && !e.isDeleted && e.id === rawNew.id) || rawNew;
            activePointIndex = Array.isArray(linearEl?.points)
              ? linearEl.points.length - 1
              : 1;
            sess.linearBaseWorldPts = null;
          } else if (isDrawingMultiLinear) {
            linearEl =
              elements.find((e) => e && !e.isDeleted && e.id === multiEl.id) || multiEl;
            activePointIndex = Array.isArray(linearEl?.points)
              ? linearEl.points.length - 1
              : 1;
            allowPendingSnap = false;
            sess.linearBaseWorldPts = null;
          } else if (isEditingLinear) {
            linearEl =
              elements.find(
                (e) => e && !e.isDeleted && e.id === linearEditor.elementId
              ) || null;
            if (linearEl && Array.isArray(linearEl.points)) {
              if (
                !linearEditor.isDragging &&
                Array.isArray(linearEditor.lastUncommittedPoint)
              ) {
                linearEl = {
                  ...linearEl,
                  points: [...linearEl.points, linearEditor.lastUncommittedPoint],
                };
                activePointIndex = linearEl.points.length - 1;
                allowPendingSnap = false;
              } else {
                const picked = linearEditor.selectedPointsIndices?.[0];
                activePointIndex = Number.isInteger(picked)
                  ? picked
                  : linearEl.points.length - 1;
              }
            }
            sess.linearBaseWorldPts = null;
          } else if (resizingLinearEl) {
            linearEl = resizingLinearEl;
            if (Array.isArray(linearEl.points) && linearEl.points.length === 2) {
              const curWorldPts = linearEl.points.map((pt) => [
                linearEl.x + (pt?.[0] || 0),
                linearEl.y + (pt?.[1] || 0),
              ]);
              if (
                sess.mode !== "linear-resize" ||
                sess.elementId !== linearEl.id ||
                !sess.linearBaseWorldPts
              ) {
                sess.linearBaseWorldPts = curWorldPts;
                activePointIndex = 1;
              } else {
                const d0 = Math.hypot(
                  curWorldPts[0][0] - sess.linearBaseWorldPts[0][0],
                  curWorldPts[0][1] - sess.linearBaseWorldPts[0][1]
                );
                const d1 = Math.hypot(
                  curWorldPts[1][0] - sess.linearBaseWorldPts[1][0],
                  curWorldPts[1][1] - sess.linearBaseWorldPts[1][1]
                );
                activePointIndex = d0 > d1 + 0.5 ? 0 : 1;
              }
            } else {
              activePointIndex = Array.isArray(linearEl.points)
                ? linearEl.points.length - 1
                : 1;
            }
          }

          if (linearEl && !linearEl.isDeleted) {
            sess.mode = resizingLinearEl ? "linear-resize" : "linear";
            sess.elementId = linearEl.id;
            const linearGuide = computeLinearAxisGuide(linearEl, {
              activePointIndex,
              zoom,
            });
            if (linearGuide) {
              sess.pendingLinearSnap =
                allowPendingSnap && linearGuide.canSnap && linearGuide.needsSnap
                  ? {
                      elementId: linearEl.id,
                      activePointIndex: linearGuide.activePointIndex,
                      orientation: linearGuide.orientation,
                      linearGuide,
                    }
                  : null;
              const sig = `l:${linearEl.id}:${linearGuide.orientation}:${Math.round(linearGuide.movingPoint.x)},${Math.round(linearGuide.movingPoint.y)}:${Math.round(scrollX)},${Math.round(scrollY)},${zoom.toFixed(2)}`;
              smartGuidesBusRef.current?.update(
                {
                  guides: {
                    alignmentLines: [],
                    spacingGuides: [],
                    sizeGuides: [],
                    linearGuide,
                    snapBox: null,
                  },
                  viewport: { zoom, scrollX, scrollY },
                },
                sig
              );
            } else {
              sess.pendingLinearSnap = null;
              smartGuidesBusRef.current?.clear();
            }
          } else {
            sess.pendingLinearSnap = null;
            smartGuidesBusRef.current?.clear();
          }
        } else if (isResizing || isDrawingNew) {
          if (sess.fadeTimer) {
            clearTimeout(sess.fadeTimer);
            sess.fadeTimer = null;
          }
          sess.pendingLinearSnap = null;
          sess.linearBaseWorldPts = null;
          let activeEl = isDrawingNew ? appState.newElement : appState.resizingElement;
          if (!activeEl) {
            const selIds = Object.keys(appState?.selectedElementIds || {}).filter(
              (k) => appState.selectedElementIds[k]
            );
            if (selIds.length === 1) {
              activeEl = elements.find((e) => e && !e.isDeleted && e.id === selIds[0]);
            }
          } else {
            const latest = elements.find((e) => e && !e.isDeleted && e.id === activeEl.id);
            if (latest) activeEl = latest;
          }

          if (activeEl && !activeEl.isDeleted) {
            const curBox = getElementBox(activeEl);
            const nextMode = isDrawingNew ? "draw" : "resize";
            if (sess.mode !== nextMode || sess.elementId !== activeEl.id) {
              sess.mode = nextMode;
              sess.elementId = activeEl.id;
              sess.anchorBox = isDrawingNew ? null : curBox;
              sess.drawAnchorPoint = null;
              sess.drawInitialBox = isDrawingNew ? curBox : null;
            }
            let drawAnchorPoint = null;
            if (isDrawingNew) {
              const ptr = sess.lastPointerDownScene;
              const freshPtr = ptr && Date.now() - ptr.t <= 4000 ? ptr : null;
              drawAnchorPoint = resolveDrawAnchorPoint(curBox, {
                prevAnchor: sess.drawAnchorPoint,
                initialBox: sess.drawInitialBox,
                pointerDownScene: freshPtr,
              });
              sess.drawAnchorPoint = drawAnchorPoint;
              if (freshPtr && drawAnchorPoint) {
                sess.lastPointerDownScene = null;
              }
            }
            const exclude = new Set([activeEl.id]);
            const refBoxes = collectReferenceBoxes(elements, exclude, viewportBox);
            const guides = computeResizeGuides(curBox, refBoxes, threshold, {
              anchorBox: sess.anchorBox,
              anchorPoint: isDrawingNew ? drawAnchorPoint : null,
            });
            sess.pendingSnap = guides.snapBox
              ? {
                  elementId: activeEl.id,
                  snapBox: guides.snapBox,
                  sizeGuides: guides.sizeGuides,
                }
              : null;
            sess.lastGuides = guides;
            const hasAny =
              guides.alignmentLines.length > 0 || guides.sizeGuides.length > 0;
            if (hasAny) {
              const sig = `r:${Math.round(curBox.left)},${Math.round(curBox.top)},${Math.round(curBox.width)},${Math.round(curBox.height)}:${Math.round(scrollX)},${Math.round(scrollY)},${zoom.toFixed(2)}:${guides.alignmentLines.length}:${guides.sizeGuides.map((g) => `${g.axis}${g.value}`).join(",")}`;
              smartGuidesBusRef.current?.update(
                { guides, viewport: { zoom, scrollX, scrollY } },
                sig
              );
            } else {
              smartGuidesBusRef.current?.clear();
            }
          }
        } else if (isDraggingSel) {
          if (sess.fadeTimer) {
            clearTimeout(sess.fadeTimer);
            sess.fadeTimer = null;
          }
          sess.mode = "drag";
          sess.elementId = null;
          sess.anchorBox = null;
          sess.drawAnchorPoint = null;
          sess.drawInitialBox = null;
          sess.pendingSnap = null;
          sess.pendingLinearSnap = null;
          sess.linearBaseWorldPts = null;

          const selIdSet = new Set(
            Object.keys(appState?.selectedElementIds || {}).filter(
              (k) => appState.selectedElementIds[k]
            )
          );
          if (appState?.draggingElement?.id) selIdSet.add(appState.draggingElement.id);
          const activeEls = elements.filter(
            (e) => e && !e.isDeleted && selIdSet.has(e.id) && !e.containerId
          );
          const groupBox = getGroupBox(activeEls);
          if (groupBox) {
            const refBoxes = collectReferenceBoxes(elements, selIdSet, viewportBox);
            const guides = computeDragGuides(groupBox, refBoxes, threshold);
            const hasAny =
              guides.alignmentLines.length > 0 || guides.spacingGuides.length > 0;
            if (hasAny) {
              const sig = `d:${Math.round(groupBox.left)},${Math.round(groupBox.top)}:${Math.round(scrollX)},${Math.round(scrollY)},${zoom.toFixed(2)}:${guides.alignmentLines.length}:${guides.spacingGuides.length}`;
              smartGuidesBusRef.current?.update(
                { guides, viewport: { zoom, scrollX, scrollY } },
                sig
              );
            } else {
              smartGuidesBusRef.current?.clear();
            }
          } else {
            smartGuidesBusRef.current?.clear();
          }
        } else {
          // Transitioning to idle: apply pending equal-width/height or linear axis snap on pointerup
          const pending = sess.pendingSnap;
          const pendingLinear = sess.pendingLinearSnap;
          sess.mode = null;
          sess.elementId = null;
          sess.anchorBox = null;
          sess.drawAnchorPoint = null;
          sess.drawInitialBox = null;
          sess.pendingSnap = null;
          sess.pendingLinearSnap = null;
          sess.linearBaseWorldPts = null;

          if (pendingLinear) {
            const target = elements.find(
              (e) => e && !e.isDeleted && e.id === pendingLinear.elementId
            );
            const recheck = target
              ? computeLinearAxisGuide(target, {
                  activePointIndex: pendingLinear.activePointIndex,
                  zoom,
                })
              : null;
            if (
              target &&
              recheck &&
              recheck.orientation === pendingLinear.orientation &&
              recheck.canSnap
            ) {
              if (recheck.needsSnap) {
                const now = Date.now();
                const allEls = api.getSceneElementsIncludingDeleted();
                const snapped = buildSnappedLinearElement(
                  target,
                  recheck.activePointIndex,
                  recheck.snappedMovingPoint,
                  now
                );
                api.updateScene({
                  elements: allEls.map((el) => (el.id === target.id ? snapped : el)),
                });
              }
              smartGuidesBusRef.current?.update(
                {
                  guides: {
                    alignmentLines: [],
                    spacingGuides: [],
                    sizeGuides: [],
                    linearGuide: {
                      ...recheck,
                      movingPoint: recheck.snappedMovingPoint,
                    },
                    snapBox: null,
                    fading: true,
                  },
                  viewport: { zoom, scrollX, scrollY },
                },
                `fade-line:${pendingLinear.elementId}:${Date.now()}`
              );
              if (sess.fadeTimer) clearTimeout(sess.fadeTimer);
              sess.fadeTimer = setTimeout(() => {
                sess.fadeTimer = null;
                smartGuidesBusRef.current?.clear();
              }, 650);
            } else if (!sess.fadeTimer) {
              smartGuidesBusRef.current?.clear();
            }
          } else if (pending && pending.snapBox) {
            const target = elements.find(
              (e) => e && !e.isDeleted && e.id === pending.elementId
            );
            const sb = pending.snapBox;
            if (target) {
              const cur = getElementBox(target);
              const closeEnough =
                cur &&
                Math.abs(cur.width - sb.width) <= threshold * 1.6 &&
                Math.abs(cur.height - sb.height) <= threshold * 1.6;
              const needsAdjust =
                closeEnough &&
                (Math.abs(cur.width - sb.width) > 0.25 ||
                  Math.abs(cur.height - sb.height) > 0.25 ||
                  Math.abs(cur.left - sb.left) > 0.25 ||
                  Math.abs(cur.top - sb.top) > 0.25);

              if (needsAdjust) {
                const now = Date.now();
                const allEls = api.getSceneElementsIncludingDeleted();
                const snappedTarget = {
                  ...target,
                  x: sb.left,
                  y: sb.top,
                  width: sb.width,
                  height: sb.height,
                  version: (target.version || 0) + 1,
                  versionNonce: Math.floor(Math.random() * 2147483647),
                  updated: now,
                };
                const snappedElements = allEls.map((el) => {
                  if (el.id === target.id) return snappedTarget;
                  if (el.type === "text" && el.containerId === target.id && !el.isDeleted) {
                    const pad = 10;
                    const nx = snappedTarget.x + (snappedTarget.width - (el.width || 0)) / 2;
                    let ny = snappedTarget.y + (snappedTarget.height - (el.height || 0)) / 2;
                    if (el.verticalAlign === "top") ny = snappedTarget.y + pad;
                    else if (el.verticalAlign === "bottom") {
                      ny = snappedTarget.y + snappedTarget.height - (el.height || 0) - pad;
                    }
                    return {
                      ...el,
                      x: nx,
                      y: ny,
                      version: (el.version || 0) + 1,
                      versionNonce: Math.floor(Math.random() * 2147483647),
                      updated: now,
                    };
                  }
                  return el;
                });
                api.updateScene({ elements: snappedElements });
              }

              if (closeEnough && pending.sizeGuides?.length > 0) {
                smartGuidesBusRef.current?.update(
                  {
                    guides: {
                      alignmentLines: [],
                      spacingGuides: [],
                      sizeGuides: pending.sizeGuides,
                      snapBox: null,
                      fading: true,
                    },
                    viewport: { zoom, scrollX, scrollY },
                  },
                  `fade:${pending.elementId}:${Date.now()}`
                );
                if (sess.fadeTimer) clearTimeout(sess.fadeTimer);
                sess.fadeTimer = setTimeout(() => {
                  sess.fadeTimer = null;
                  smartGuidesBusRef.current?.clear();
                }, 650);
              } else {
                smartGuidesBusRef.current?.clear();
              }
            } else {
              smartGuidesBusRef.current?.clear();
            }
          } else if (!sess.fadeTimer) {
            smartGuidesBusRef.current?.clear();
          }
        }
      }

      // Enforce pinned position & promote placeholder note to real note once edited
      if (api) {
        const isDraggingAny = Boolean(appState?.draggingElement);
        let mutated = null;

        if (!isDraggingAny) {
          const pinRes = enforcePinnedPositions(elements);
          if (pinRes.changed) {
            mutated = pinRes.elements;
          }
        }

        // Promote placeholder note to real primary-ink text as soon as user enters content
        const sourceList = mutated || elements;
        let promoted = false;
        const afterPromote = sourceList.map((el) => {
          if (
            el &&
            !el.isDeleted &&
            el.type === "text" &&
            el.customData?.isPlaceholder
          ) {
            const raw = (el.originalText ?? el.text ?? "").trim();
            if (
              raw.length > 0 &&
              raw !== NOTE_PLACEHOLDER_ZH &&
              raw !== NOTE_PLACEHOLDER_EN
            ) {
              promoted = true;
              return {
                ...el,
                strokeColor: "#1e1e1e",
                customData: {
                  ...el.customData,
                  isPlaceholder: false,
                },
              };
            }
          } else if (
            // Emptied again while editing: back to being a hint, not real content
            el &&
            !el.isDeleted &&
            el.type === "text" &&
            el.customData?.isNoteAnchor
          ) {
            const raw = (el.originalText ?? el.text ?? "").trim();
            if (raw === NOTE_PLACEHOLDER_ZH || raw === NOTE_PLACEHOLDER_EN) {
              promoted = true;
              return {
                ...el,
                strokeColor:
                  appState?.theme === "dark"
                    ? NOTE_PLACEHOLDER_COLOR_DARK
                    : NOTE_PLACEHOLDER_COLOR_LIGHT,
                customData: { ...el.customData, isPlaceholder: true },
              };
            }
          }
          return el;
        });
        if (promoted) {
          mutated = afterPromote;
        }

        // Stamp the active default Chinese font onto newly created text elements
        // once the user finishes typing, so changing the default later won't alter them.
        if (!appState?.editingTextElement) {
          const base = mutated || elements;
          const unstampedIds = [];
          for (const el of base) {
            if (
              el &&
              !el.isDeleted &&
              el.type === "text" &&
              !knownTextIdsRef.current.has(el.id)
            ) {
              knownTextIdsRef.current.add(el.id);
              if (!el.customData?.cjkFont) {
                unstampedIds.push(el.id);
              }
            }
          }
          if (unstampedIds.length > 0) {
            const stampFont = getDefaultCjkFontId();
            const idSet = new Set(unstampedIds);
            mutated = base.map((el) =>
              idSet.has(el.id)
                ? {
                    ...el,
                    customData: { ...(el.customData || {}), cjkFont: stampFont },
                  }
                : el
            );
          }
        }

        if (mutated) {
          const patchById = new Map(mutated.map((el) => [el.id, el]));
          const fullNext = api
            .getSceneElementsIncludingDeleted()
            .map((el) => patchById.get(el.id) || el);
          queueMicrotask(() => {
            api.updateScene({ elements: fullNext });
          });
        }
      }

      versionHashRef.current = hash;

      const hasNewFiles = Object.keys(files).some(
        (fid) => !fileIdsRef.current.has(fid)
      );
      let filesToSave = pendingRef.current?.files || null;
      if (hasNewFiles) {
        filesToSave = { ...files };
        Object.keys(files).forEach((fid) => fileIdsRef.current.add(fid));
      }

      pendingRef.current = {
        scene: { elements, appState: stripAppState(appState) },
        files: filesToSave,
        touch: elementsChanged || hasNewFiles || !!pendingRef.current?.touch,
      };

      if (elementsChanged || hasNewFiles) {
        setStatus("未保存");
      }
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    },
    [api, flushSave]
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    window.addEventListener("pagehide", flushSave);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushSave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flushSave();
    };
  }, [flushSave]);

  useEffect(() => {
    const handleStoragePayload = async (data) => {
      if (!data) return;
      if (data.type === "library" && api) {
        const { libraryItems } = await loadLibraryData();
        librarySyncingRef.current = true;
        try {
          await api.updateLibrary({ libraryItems, merge: false });
        } finally {
          setTimeout(() => {
            librarySyncingRef.current = false;
          }, 50);
        }
        return;
      }
      if (data.id !== id) return;
      if (data.type === "deleted") {
        setDeleted(true);
      }
      if (data.type === "trashed") {
        setTrashed(true);
      }
      if (data.type === "restored") {
        setTrashed(false);
      }
      if (data.type === "list") {
        const meta = await getBoardMeta(id);
        if (meta) {
          setTitle(meta.title);
          setSlug(meta.slug || "");
          setTrashed(Boolean(meta.trashedAt));
          document.title = `${meta.title} · Excalidraw`;
        }
      }
      if (data.type === "remote-sync" && api) {
        const { scene, files } = await loadBoard(id);
        if (!scene) return;
        const appState = api.getAppState?.() || {};
        const protectedIds = new Set();
        if (appState.editingTextElement?.id) protectedIds.add(appState.editingTextElement.id);
        if (appState.draggingElement?.id) protectedIds.add(appState.draggingElement.id);
        if (appState.resizingElement?.id) protectedIds.add(appState.resizingElement.id);
        if (appState.newElement?.id) protectedIds.add(appState.newElement.id);

        const currentEls = api.getSceneElementsIncludingDeleted();
        const rec = reconcileElements(currentEls, scene.elements || [], {
          protectedIds: readOnlyRef.current ? null : protectedIds,
        });

        const newFileObjs = Object.entries(files || {})
          .filter(([fid, fObj]) => fObj && !fileIdsRef.current.has(fid))
          .map(([fid, fObj]) => {
            fileIdsRef.current.add(fid);
            return fObj;
          });
        if (newFileObjs.length > 0) {
          api.addFiles(newFileObjs);
        }

        if (rec.changedFromLocal) {
          for (const el of rec.elements) {
            if (el?.type === "text") knownTextIdsRef.current.add(el.id);
          }
          preloadSceneCjkFonts(rec.elements);
          versionHashRef.current = hashElements(rec.elements);
          api.updateScene({ elements: rec.elements });
        }
        return;
      }
      if (data.type === "saved" && readOnlyRef.current && api) {
        const { scene, files } = await loadBoard(id);
        if (scene) {
          api.addFiles(Object.values(files));
          api.updateScene({ elements: scene.elements });
        }
      }
    };

    const onChannelMsg = ({ data }) => handleStoragePayload(data);
    channel?.addEventListener("message", onChannelMsg);
    const offLocal = onStorageEvent(handleStoragePayload);
    return () => {
      channel?.removeEventListener("message", onChannelMsg);
      offLocal();
    };
  }, [id, api]);

  const handleToggleNativeMd = useCallback(() => {
    const next = setNativeMarkdownEnabled(!getNativeMarkdownEnabled());
    setNativeMd(next);
    if (!api) return;

    const elements = api.getSceneElementsIncludingDeleted();
    const byId = new Map(elements.map((el) => [el.id, el]));
    const touchedContainers = new Set();
    for (const el of elements) {
      if (!el.isDeleted && el.type === "text" && el.containerId) {
        touchedContainers.add(el.containerId);
      }
    }

    const nextElements = elements.map((el) => {
      if (el.isDeleted) return el;
      if (el.type === "text") {
        const fontFamilyStr = getElementFontFamilyStr(el);
        const measured = measureNativeTextBox(
          el.text,
          el.fontSize || 20,
          fontFamilyStr,
          el.lineHeight || 1.25
        );
        const container = el.containerId ? byId.get(el.containerId) : null;
        let nextX = el.x;
        let nextY = el.y;
        let nextW = measured.width;
        let nextH = measured.height;
        if (container && container.type !== "arrow" && container.type !== "line") {
          const pad = 10;
          nextW = Math.min(measured.width, Math.max(20, container.width - pad * 2));
          nextX = container.x + (container.width - nextW) / 2;
          nextY = container.y + (container.height - nextH) / 2;
        }
        return {
          ...el,
          x: nextX,
          y: nextY,
          width: nextW,
          height: nextH,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
        };
      }
      if (touchedContainers.has(el.id)) {
        return {
          ...el,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
        };
      }
      return el;
    });

    api.updateScene({ elements: nextElements });
  }, [api]);

  const handleEnsureNativeMd = useCallback(() => {
    if (!getNativeMarkdownEnabled()) {
      handleToggleNativeMd();
    }
  }, [handleToggleNativeMd]);

  const handleToggleSmartGuides = useCallback(() => {
    const next = setSmartGuidesEnabled(!smartGuidesRef.current);
    setSmartGuides(next);
    if (!next) {
      if (guideSessionRef.current.fadeTimer) {
        clearTimeout(guideSessionRef.current.fadeTimer);
        guideSessionRef.current.fadeTimer = null;
      }
      smartGuidesBusRef.current?.clear();
    }
    api?.updateScene({
      appState: { objectsSnapModeEnabled: next },
    });
  }, [api]);

  const handleInsertMarkdownCard = useCallback(() => {
    if (!api || readOnlyRef.current) return;
    const appState = api.getAppState();
    const zoom = appState.zoom?.value || 1;
    const cardW = 420;
    const cardH = 340;
    const centerX = -appState.scrollX + appState.width / (2 * zoom);
    const centerY = -appState.scrollY + appState.height / (2 * zoom);

    const [card] = restoreElements(
      [
        {
          type: "embeddable",
          id: `md_${newId()}`,
          x: Math.round(centerX - cardW / 2),
          y: Math.round(centerY - cardH / 2),
          width: cardW,
          height: cardH,
          link: MARKDOWN_LINK,
          strokeColor: appState.theme === "dark" ? "#4a4a5a" : "#d0d0dc",
          backgroundColor: "transparent",
          strokeWidth: 1,
          roughness: 0,
          roundness: { type: 3, value: 12 },
          customData: {
            type: "markdown",
            markdown: DEFAULT_MARKDOWN,
          },
        },
      ],
      null
    );

    const current = api.getSceneElementsIncludingDeleted();
    api.updateScene({
      elements: [...current, card],
      appState: {
        selectedElementIds: { [card.id]: true },
        activeEmbeddable: { element: card, state: "active" },
      },
    });
  }, [api]);

  const handleUpdateMarkdown = useCallback(
    (elementId, nextMarkdown) => {
      if (!api || readOnlyRef.current) return;
      const elements = api.getSceneElementsIncludingDeleted();
      let updatedCard = null;
      const nextElements = elements.map((el) => {
        if (el.id !== elementId) return el;
        updatedCard = {
          ...el,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
          updated: Date.now(),
          customData: {
            ...(el.customData || {}),
            type: "markdown",
            markdown: nextMarkdown,
          },
        };
        return updatedCard;
      });
      if (updatedCard) {
        const curAppState = api.getAppState();
        const keepActive =
          curAppState.activeEmbeddable?.element?.id === elementId &&
          curAppState.activeEmbeddable?.state === "active";
        api.updateScene({
          elements: nextElements,
          ...(keepActive
            ? {
                appState: {
                  activeEmbeddable: { element: updatedCard, state: "active" },
                },
              }
            : {}),
        });
      }
    },
    [api]
  );

  const handleInsertTableCard = useCallback(() => {
    if (!api || readOnlyRef.current) return;
    const appState = api.getAppState();
    const zoom = appState.zoom?.value || 1;
    const cardW = 420;
    const cardH = 156;
    const centerX = -appState.scrollX + appState.width / (2 * zoom);
    const centerY = -appState.scrollY + appState.height / (2 * zoom);
    const cardX = Math.round(centerX - cardW / 2);
    // Land below whatever is already there instead of on top of it
    const cardY = Math.round(
      findFreeY(
        { x: cardX, y: centerY - cardH / 2, width: cardW, height: cardH },
        api.getSceneElements().filter((el) => el.type !== "frame" && el.type !== "magicframe")
      )
    );
    const viewBottom = -appState.scrollY + appState.height / zoom - 88 / zoom;
    const overflowY = Math.max(0, cardY + cardH - viewBottom);

    const [card] = restoreElements(
      [
        {
          type: "embeddable",
          id: `tbl_${newId()}`,
          x: cardX,
          y: cardY,
          width: cardW,
          height: cardH,
          link: TABLE_LINK,
          strokeColor: appState.currentItemStrokeColor || "#1e1e1e",
          backgroundColor: "transparent",
          strokeWidth: 1.5,
          roughness: 1,
          roundness: null,
          fontFamily: appState.currentItemFontFamily || getDefaultLatinFontFamily(),
          customData: {
            type: "table",
            cjkFont: getDefaultCjkFontId(),
            table: createDefaultTable(),
          },
        },
      ],
      null
    );

    const current = api.getSceneElementsIncludingDeleted();
    api.updateScene({
      elements: [...current, card],
      appState: {
        selectedElementIds: { [card.id]: true },
        activeEmbeddable: { element: card, state: "active" },
        ...(overflowY > 0 ? { scrollY: appState.scrollY - overflowY } : {}),
      },
    });
    requestTableCellEdit(card.id, 0, 0);
  }, [api, langCode]);

  const handleUpdateTable = useCallback(
    (elementId, nextTable) => {
      if (!api || readOnlyRef.current) return;
      const elements = api.getSceneElementsIncludingDeleted();
      let updatedCard = null;
      const nextElements = elements.map((el) => {
        if (el.id !== elementId) return el;
        const prevRowCount = el.customData?.table?.rows?.length || 0;
        const nextRowCount = nextTable?.rows?.length || 0;
        const prevColCount = el.customData?.table?.colWidths?.length || 0;
        const nextColCount = nextTable?.colWidths?.length || 0;
        const neededH = Math.min(760, nextRowCount * 52 + 44);
        const nextHeight =
          nextRowCount > prevRowCount
            ? Math.min(
                760,
                Math.max((el.height || 188) + 46 * (nextRowCount - prevRowCount), neededH)
              )
            : el.height;
        const nextWidth =
          nextColCount > prevColCount
            ? Math.min(1100, (el.width || 480) + 115 * (nextColCount - prevColCount))
            : el.width;
        updatedCard = {
          ...el,
          width: nextWidth,
          height: nextHeight,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
          updated: Date.now(),
          customData: {
            ...(el.customData || {}),
            type: "table",
            table: nextTable,
          },
        };
        return updatedCard;
      });
      if (updatedCard) {
        const curAppState = api.getAppState();
        const keepActive =
          curAppState.activeEmbeddable?.element?.id === elementId &&
          curAppState.activeEmbeddable?.state === "active";
        api.updateScene({
          elements: nextElements,
          ...(keepActive
            ? {
                appState: {
                  activeEmbeddable: { element: updatedCard, state: "active" },
                },
              }
            : {}),
        });
      }
    },
    [api]
  );

  const handleMoveFrameSlide = useCallback(
    (frameId, delta) => {
      if (!api || readOnlyRef.current) return;
      const all = api.getSceneElementsIncludingDeleted();
      const next = moveFrameSlide(all, frameId, delta);
      if (next !== all) {
        api.updateScene({ elements: next });
      }
    },
    [api]
  );

  const handleToggleFrameHidden = useCallback(
    (frameId) => {
      if (!api || readOnlyRef.current) return;
      const all = api.getSceneElementsIncludingDeleted();
      const next = toggleFrameHiddenInScene(all, frameId);
      if (next !== all) {
        api.updateScene({ elements: next });
      }
    },
    [api]
  );

  const handleStartPresentation = useCallback(
    (startFrameId = null) => {
      if (!api) return;
      const liveFrames = extractOrderedFrames(api.getSceneElements(), {
        isZh: langRef.current === "zh-CN",
        includeHidden: true,
      });
      setOrderedFrames(liveFrames);
      if (liveFrames.length === 0) {
        api.setToast?.({
          message:
            langRef.current === "zh-CN"
              ? "请先按 F 键添加至少一个画框（Frame）再进入幻灯片演示"
              : "Press F to add at least one Frame before starting Presentation Mode",
          closable: true,
          duration: 3200,
        });
        return;
      }
      setPresentStartFrameId(startFrameId || null);
      setPresenting(true);
    },
    [api]
  );

  const handleExitPresentation = useCallback(() => {
    setPresenting(false);
    setPresentStartFrameId(null);
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  }, []);

  // Alt+M shortcut to insert a Markdown card, Alt+T to insert a Table card, Alt+P to present
  useEffect(() => {
    const onKeyDown = (e) => {
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !presentingRef.current &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        const key = e.key.toLowerCase();
        if (key === "m") {
          e.preventDefault();
          handleInsertMarkdownCard();
        } else if (key === "t") {
          e.preventDefault();
          handleInsertTableCard();
        } else if (key === "p") {
          e.preventDefault();
          handleStartPresentation(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleInsertMarkdownCard, handleInsertTableCard, handleStartPresentation]);

  const validateEmbeddable = useCallback((link) => {
    if (
      typeof link === "string" &&
      (link.startsWith("markdown://") || link.startsWith("table://"))
    ) {
      return true;
    }
    return undefined;
  }, []);

  const renderEmbeddable = useCallback(
    (element, appState) => {
      const isActive =
        appState.activeEmbeddable?.element?.id === element.id &&
        appState.activeEmbeddable?.state === "active";
      if (
        element.customData?.type === "markdown" ||
        element.link?.startsWith("markdown://")
      ) {
        return (
          <MarkdownCard
            element={element}
            theme={appState.theme}
            isActive={isActive}
            readOnly={readOnly}
            onUpdate={handleUpdateMarkdown}
          />
        );
      }
      if (
        element.customData?.type === "table" ||
        element.link?.startsWith("table://")
      ) {
        return (
          <TableCard
            element={element}
            theme={appState.theme}
            isActive={isActive}
            readOnly={readOnly}
            langCode={langCode}
            onUpdate={handleUpdateTable}
          />
        );
      }
      return null;
    },
    [readOnly, langCode, handleUpdateMarkdown, handleUpdateTable]
  );

  const handleTitleBlur = async () => {
    const nextTitle = title.trim() || "Untitled";
    setTitle(nextTitle);
    document.title = `${nextTitle} · Excalidraw`;
    await renameBoard(id, nextTitle);
    scheduleAutoSync(2000);
  };

  const handleExport = () => {
    if (!api) return;
    const json = serializeAsJSON(
      api.getSceneElements(),
      api.getAppState(),
      api.getFiles()
    );
    const blob = new Blob([json], { type: "application/vnd.excalidraw+json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(title || "board").replace(/[\\/:*?"<>|]/g, "_")}.excalidraw`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const handleImport = async (file) => {
    if (!api || !file) return;
    if (isPdfFile(file)) {
      if (!readOnlyRef.current) setPendingPdfFile(file);
      return;
    }
    if (
      api.getSceneElements().length &&
      !confirm("导入将替换当前画板的内容，确定继续吗？")
    ) {
      return;
    }
    try {
      const data = await loadFromBlob(
        file,
        api.getAppState(),
        api.getSceneElements()
      );
      api.addFiles(Object.values(data.files || {}));
      api.updateScene({
        elements: data.elements,
        appState: {
          viewBackgroundColor:
            data.appState?.viewBackgroundColor ??
            api.getAppState().viewBackgroundColor,
        },
      });
      api.scrollToContent(undefined, { fitToContent: true });
      setStatus("已导入");
    } catch (err) {
      alert("导入失败：" + (err?.message || err));
    }
  };

  const getPdfInsertOrigin = useCallback(() => {
    if (!api) return { startX: 72, startY: 120 };
    const live = api
      .getSceneElements()
      .filter((el) => el && !el.isDeleted && !el.customData?.isPlaceholder);
    if (live.length === 0) {
      return { startX: 72, startY: 168 };
    }
    let maxRight = -Infinity;
    let minTop = Infinity;
    for (const el of live) {
      const right = (el.x || 0) + (el.width || 0);
      if (right > maxRight) maxRight = right;
      if ((el.y || 0) < minTop) minTop = el.y || 0;
    }
    return {
      startX: Math.round(maxRight + 72),
      startY: Math.round(Number.isFinite(minTop) ? minTop : 120),
    };
  }, [api]);

  const handlePdfImported = useCallback(
    async (result) => {
      if (!api || readOnlyRef.current || !result) return;
      const binaryFiles = Object.values(result.files || {});
      if (binaryFiles.length > 0) {
        api.addFiles(binaryFiles);
      }
      const restored = restoreElements(result.elementSpecs || [], null);
      if (restored.length === 0) return;

      const current = api.getSceneElementsIncludingDeleted();
      const nextElements = [...current, ...restored];
      api.updateScene({ elements: nextElements });

      const firstPage =
        restored.find((el) => el.id === result.firstElementId) || restored[0];
      if (firstPage) {
        requestAnimationFrame(() => {
          api.scrollToContent(firstPage, {
            fitToViewport: false,
            animate: true,
            duration: 300,
          });
        });
      }
      setStatus(
        langRef.current === "zh-CN"
          ? `已导入 ${result.renderedCount} 页 PDF`
          : `Imported ${result.renderedCount} PDF page(s)`
      );
    },
    [api]
  );

  const handleStagePointerDownCapture = useCallback(
    (e) => {
      if (!api) return;
      const st = api.getAppState?.();
      if (!st) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const zoom = st.zoom?.value || 1;
      const scrollX = st.scrollX || 0;
      const scrollY = st.scrollY || 0;
      guideSessionRef.current.lastPointerDownScene = {
        x: (e.clientX - rect.left) / zoom - scrollX,
        y: (e.clientY - rect.top) / zoom - scrollY,
        t: Date.now(),
      };
    },
    [api]
  );

  const handleStageDragOverCapture = useCallback((e) => {
    if (readOnlyRef.current) return;
    const items = Array.from(e.dataTransfer?.items || []);
    const hasPdf = items.some(
      (it) =>
        it.kind === "file" &&
        (it.type === "application/pdf" || it.type === "")
    );
    if (hasPdf) {
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0 || files.some((f) => isPdfFile(f))) {
        e.preventDefault();
      }
    }
  }, []);

  const handleStageDropCapture = useCallback((e) => {
    if (readOnlyRef.current) return;
    const files = Array.from(e.dataTransfer?.files || []);
    const pdfFile = files.find((f) => isPdfFile(f));
    if (pdfFile) {
      e.preventDefault();
      e.stopPropagation();
      setPendingPdfFile(pdfFile);
    }
  }, []);

  // Persist sidebar state, sync Excalidraw viewport on toggle, and support Ctrl/Cmd+\ shortcut
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, sidebarOpen ? "1" : "0");
    } catch {}
    const id1 = requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    const id2 = setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
    }, 180);
    return () => {
      cancelAnimationFrame(id1);
      clearTimeout(id2);
    };
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_TAB_KEY, sidebarTab);
    } catch {}
  }, [sidebarTab]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "\\") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Track whether Excalidraw's native left properties panel is currently mounted
  useEffect(() => {
    const check = () => {
      const has = Boolean(
        document.querySelector(".App-menu__left .panelColumn") ||
          document.querySelector(".App-mobile-menu .panelColumn")
      );
      setHasPropsPanel((prev) => (prev === has ? prev : has));
    };
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);

  const writingActive = writingMode && !readOnly && !presenting;
  useDevicePenModePersistence(api);
  useWritingModeSync(api, writingActive, disableWritingMode);
  useWritingModeGestures(api, writingActive);

  // Excalidraw only auto-enables pen mode when an Apple Pencil touches its
  // canvas or toolbar. Detect the pencil anywhere on the page (sidebar, our
  // topbar, note bar…) so palm/finger touches stop drawing right away.
  useEffect(() => {
    if (!api) return;
    const onPointerDown = (e) => {
      if (e.pointerType !== "pen") return;
      const st = api.getAppState();
      if (st.penDetected) return;
      api.updateScene({ appState: { penMode: true, penDetected: true } });
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [api]);

  // Excalidraw switches to its compact (mobile) layout whenever the editor
  // container is narrower than 730px — e.g. an iPad in portrait with the
  // 252px sidebar open. In that layout there is no left properties panel; the
  // style controls live behind the bottom-bar palette button (openMenu
  // "shape"). While the docked 属性 tab is open, auto-open that menu whenever
  // the active tool or selection changes so it can be docked into the sidebar.
  useEffect(() => {
    if (!api || !sidebarOpen || sidebarTab !== "props" || isMobileViewport) return;
    let lastKey = null;
    let raf = 0;
    const sync = (appState) => {
      if (!appState || appState.viewModeEnabled) return;
      const sel = appState.selectedElementIds || {};
      const selIds = Object.keys(sel).filter((k) => sel[k]);
      const toolType = appState.activeTool?.type;
      const key = `${toolType}|${appState.editingTextElement?.id || ""}|${selIds.sort().join(",")}`;
      if (key === lastKey) return;
      lastKey = key;
      if (!document.querySelector(".board .excalidraw .App-bottom-bar")) return;
      const wantsStyles =
        toolType !== "custom" &&
        (Boolean(appState.editingTextElement) ||
          selIds.length > 0 ||
          !["selection", "eraser", "hand", "laser"].includes(toolType));
      if (!wantsStyles || appState.openMenu === "shape") return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (api.getAppState().openMenu !== "shape") {
          api.updateScene({ appState: { openMenu: "shape" } });
        }
      });
    };
    sync(api.getAppState());
    const unsubscribe = api.onChange((_els, appState) => sync(appState));
    return () => {
      cancelAnimationFrame(raf);
      unsubscribe?.();
    };
  }, [api, sidebarOpen, sidebarTab, isMobileViewport]);

  const handleToggleNotePin = useCallback(() => {
    if (!api || readOnlyRef.current) return;
    const all = api.getSceneElementsIncludingDeleted();
    let changed = false;
    const next = all.map((el) => {
      if (!el || el.isDeleted || !el.customData?.isNoteAnchor) return el;
      changed = true;
      const nextPinned = !el.customData.pinned;
      return {
        ...el,
        version: (el.version || 0) + 1,
        versionNonce: Math.floor(Math.random() * 2147483647),
        updated: Date.now(),
        customData: {
          ...el.customData,
          pinned: nextPinned,
          ...(nextPinned ? { pinnedX: el.x, pinnedY: el.y } : {}),
        },
      };
    });
    if (changed) {
      api.updateScene({ elements: next });
    }
  }, [api]);

  const handleToggleNoteBorder = useCallback(() => {
    if (!api || readOnlyRef.current) return;
    const all = api.getSceneElementsIncludingDeleted();
    let changed = false;
    let nextVisible = true;
    const next = all.map((el) => {
      if (!el || el.isDeleted || !el.customData?.isNoteAnchor) return el;
      changed = true;
      nextVisible = el.customData.showBorder === false;
      return {
        ...el,
        version: (el.version || 0) + 1,
        versionNonce: Math.floor(Math.random() * 2147483647),
        updated: Date.now(),
        customData: {
          ...el.customData,
          showBorder: nextVisible,
        },
      };
    });
    if (changed) {
      setDefaultNoteBorderVisible(nextVisible);
      if (!nextVisible) {
        noteBorderBusRef.current?.clear();
      }
      api.updateScene({ elements: next });
    }
  }, [api]);

  const handleFocusNoteAnchor = useCallback(() => {
    if (!api) return;
    const note = api
      .getSceneElements()
      .find((el) => el && !el.isDeleted && el.customData?.isNoteAnchor);
    if (!note) return;
    api.updateScene({
      appState: { selectedElementIds: { [note.id]: true } },
    });
    api.scrollToContent(note, {
      fitToViewport: false,
      animate: true,
      duration: 260,
    });
  }, [api]);

  const handleCreateNoteAnchor = useCallback(() => {
    if (!api || readOnlyRef.current) return;
    const appState = api.getAppState();
    const zoom = appState?.zoom?.value || 1;
    const x = Math.round(-(appState?.scrollX || 0) + 72 / zoom);
    const y = Math.round(-(appState?.scrollY || 0) + 112 / zoom);
    const spec = createDefaultNoteAnchorSpec({
      id: `note_${newId()}`,
      isZh: langRef.current === "zh-CN",
      cjkFont: getDefaultCjkFontId(),
      fontFamily: appState?.currentItemFontFamily || getDefaultLatinFontFamily(),
      isDark: appState?.theme === "dark",
      x,
      y,
    });
    const [restored] = restoreElements([spec], null);
    if (!restored) return;
    knownTextIdsRef.current.add(restored.id);
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), restored],
      appState: { selectedElementIds: { [restored.id]: true } },
    });
  }, [api]);

  const handleDefaultFontApplied = useCallback(
    ({ cjkFontId, latinFontFamily }) => {
      if (!api || readOnlyRef.current) return;
      const all = api.getSceneElementsIncludingDeleted();
      let noteUpdated = false;
      const nextElements = all.map((el) => {
        if (!el || el.isDeleted || !el.customData?.isNoteAnchor || !el.customData?.isPlaceholder) {
          return el;
        }
        noteUpdated = true;
        const updatedEl = {
          ...el,
          fontFamily: latinFontFamily,
          customData: { ...(el.customData || {}), cjkFont: cjkFontId },
        };
        const measured = measureNativeTextBox(
          updatedEl.text ?? updatedEl.originalText ?? "",
          updatedEl.fontSize || 20,
          getElementFontFamilyStr(updatedEl),
          updatedEl.lineHeight || 1.3
        );
        return {
          ...updatedEl,
          width: Math.max(measured.width + 12, 360),
          height: Math.max(measured.height, 28),
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
          updated: Date.now(),
        };
      });
      api.updateScene({
        ...(noteUpdated ? { elements: nextElements } : {}),
        appState: { currentItemFontFamily: latinFontFamily },
      });
      ensureCjkFontLoaded(cjkFontId).then(() => api.refresh?.());
    },
    [api]
  );

  const handleSwitchBoard = useCallback(
    async (nextBoardOrId, allBoards = null) => {
      await flushSave();
      navigate(getBoardPath(nextBoardOrId, allBoards));
    },
    [flushSave, navigate]
  );

  const focusSearchHit = useCallback(
    (hit) => {
      if (!api || !hit?.elementId) return false;
      const target = api
        .getSceneElements()
        .find((el) => el && !el.isDeleted && el.id === hit.elementId);
      if (!target) return false;
      const scrollTarget =
        resolveOutlineScrollTarget(
          {
            kind: hit.kind === "heading" ? "h1" : hit.kind,
            lineIndex: hit.lineIndex,
            x: hit.x,
            y: hit.y,
            lineHeight: hit.lineHeight,
          },
          target
        ) || target;
      api.updateScene({
        appState: {
          selectedElementIds: { [target.id]: true },
        },
      });
      api.scrollToContent(scrollTarget, {
        fitToViewport: false,
        animate: true,
        duration: 300,
      });
      return true;
    },
    [api]
  );

  // Focus target element when arriving from Cross-Board Global Search (location.state or ?focus=)
  useEffect(() => {
    if (!api) return;
    const stateHit = location.state?.focusSearchHit || null;
    const qsFocus = new URLSearchParams(location.search || "").get("focus");
    const targetHit = stateHit || (qsFocus ? { elementId: qsFocus } : null);
    if (!targetHit?.elementId) return;

    let cancelled = false;
    let attempts = 0;
    const tryFocus = () => {
      if (cancelled) return;
      if (focusSearchHit(targetHit)) {
        navigate(location.pathname, { replace: true, state: null });
        return;
      }
      attempts += 1;
      if (attempts < 25) {
        setTimeout(tryFocus, 80);
      }
    };
    const timer = setTimeout(tryFocus, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, location.state, location.search, location.pathname, focusSearchHit, navigate]);

  const handleSelectGlobalSearchHit = useCallback(
    async (hit, indexedBoards) => {
      if (!hit) return;
      if (hit.boardId === id) {
        if (hit.elementId) focusSearchHit(hit);
        return;
      }
      await flushSave();
      const path = getBoardPath(
        { id: hit.boardId, slug: hit.boardSlug },
        indexedBoards || null
      );
      navigate(path, {
        state: hit.elementId ? { focusSearchHit: hit } : null,
      });
    },
    [id, focusSearchHit, flushSave, navigate]
  );

  // Global Cmd+K / Ctrl+K shortcut for Cross-Board Full-Text Search
  useEffect(() => {
    const onGlobalKey = (e) => {
      if (presentingRef.current) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        const tag = document.activeElement?.tagName;
        const isEditable =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          document.activeElement?.isContentEditable;
        if (isEditable && !globalSearchOpen) return;
        e.preventDefault();
        e.stopPropagation();
        setGlobalSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onGlobalKey, true);
    return () => window.removeEventListener("keydown", onGlobalKey, true);
  }, [globalSearchOpen]);

  const handleSaveSlug = useCallback(
    async (nextSlug) => {
      const res = await updateBoardSlug(id, nextSlug);
      if (res?.ok) {
        setSlug(res.slug || "");
        navigate(getBoardPath({ id, slug: res.slug || "" }), { replace: true });
        scheduleAutoSync(2000);
      }
      return res;
    },
    [id, navigate]
  );

  const handleGoHome = useCallback(async () => {
    await flushSave();
    navigate("/");
  }, [flushSave, navigate]);

  const handleRestoreFromTrash = useCallback(async () => {
    await restoreBoard(id);
    setTrashed(false);
    scheduleCloudSync(500);
    scheduleAutoSync(2000);
  }, [id]);

  const handleSnapshotRestored = useCallback(
    (scene, files) => {
      if (!api || !scene) return;
      if (files && Object.keys(files).length > 0) {
        api.addFiles(Object.values(files));
      }
      const nextEls = scene.elements || [];
      preloadSceneCjkFonts(nextEls);
      versionHashRef.current = hashElements(nextEls);
      api.updateScene({
        elements: nextEls,
        appState: stripAppState(scene.appState || {}),
      });
    },
    [api]
  );

  const handleStartEditNoteAnchor = useCallback(() => {
    if (!api || readOnlyRef.current || !noteAnchorState?.id) return;
    const note = api
      .getSceneElements()
      .find((el) => el && !el.isDeleted && el.id === noteAnchorState.id);
    if (!note) return;
    api.updateScene({
      appState: {
        selectedElementIds: { [note.id]: true },
        activeTool: { type: "selection", customType: null, locked: false },
      },
    });
    // Trigger Excalidraw's native Enter-to-edit text flow cleanly
    requestAnimationFrame(() => {
      const container = document.querySelector(".excalidraw");
      container?.focus?.({ preventScroll: true });
      const ev = new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      });
      (container || document).dispatchEvent(ev);
    });
  }, [api, noteAnchorState?.id]);

  // The whole note frame is a typing target, not just the line of text inside it
  useEffect(() => {
    if (!api) return;
    const onDblClick = (e) => {
      if (!e.isTrusted || readOnlyRef.current || presentingRef.current) return;
      if (!(e.target instanceof HTMLCanvasElement) || e.ctrlKey || e.metaKey) return;
      const appState = api.getAppState();
      if (appState.activeTool?.type !== "selection" || appState.multiElement) return;
      const elements = api.getSceneElements();
      const note = elements.find((el) => el.type === "text" && el.customData?.isNoteAnchor);
      if (!note || note.locked || Math.abs(note.angle || 0) > 0.001) return;
      if (!isNoteAnchorBorderVisible(note)) return;

      const zoom = appState.zoom?.value || 1;
      const { scrollX, scrollY } = appState;
      const localX = e.clientX - appState.offsetLeft;
      const localY = e.clientY - appState.offsetTop;
      const rect = computeNoteBorderScreenRect(note, { scrollX, scrollY, zoom });
      const inFrame =
        localX >= rect.left &&
        localX <= rect.left + rect.width &&
        localY >= rect.top &&
        localY <= rect.top + rect.height;
      if (!inFrame) return;
      const sx = localX / zoom - scrollX;
      const sy = localY / zoom - scrollY;
      const covers = (el) =>
        sx >= el.x && sx <= el.x + el.width && sy >= el.y && sy <= el.y + el.height;
      // Clicks on the text itself, or on something drawn over the frame, keep native behaviour
      if (elements.some((el) => el.type !== "frame" && covers(el))) return;

      e.preventDefault();
      e.stopPropagation();
      const inset = Math.min(6, note.height / 2);
      e.target.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          detail: 2,
          clientX: (note.x + inset + scrollX) * zoom + appState.offsetLeft,
          clientY: (note.y + inset + scrollY) * zoom + appState.offsetTop,
        })
      );
    };
    window.addEventListener("dblclick", onDblClick, true);
    return () => window.removeEventListener("dblclick", onDblClick, true);
  }, [api]);

  // Copying text boxes gives other apps their text rather than Excalidraw's JSON
  useEffect(() => {
    if (!api) return;
    const isTypingTarget = (el) =>
      el instanceof HTMLElement &&
      (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    const isCanvasFocused = (e) => {
      const active = document.activeElement;
      return (
        Boolean(active?.closest?.(".excalidraw")) &&
        !isTypingTarget(active) &&
        !isTypingTarget(e.target)
      );
    };

    const onCopyCut = (e) => {
      if (!e.isTrusted || !e.clipboardData || !isCanvasFocused(e)) return;
      if (!window.getSelection()?.isCollapsed) return;
      if (e.type === "cut" && readOnlyRef.current) return;
      const selected = getCopyableTextElements(api.getSceneElements(), api.getAppState());
      if (!selected) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      e.clipboardData.setData("text/plain", joinElementsText(selected));
      e.clipboardData.setData(BOARD_ELEMENTS_MIME, buildElementsPayload(selected));
      if (e.type === "cut") {
        const ids = new Set(selected.map((el) => el.id));
        api.updateScene({
          elements: api.getSceneElementsIncludingDeleted().map((el) =>
            ids.has(el.id)
              ? {
                  ...el,
                  isDeleted: true,
                  version: (el.version || 0) + 1,
                  versionNonce: Math.floor(Math.random() * 2147483647),
                  updated: Date.now(),
                }
              : el
          ),
          appState: { selectedElementIds: {} },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
      }
    };

    // Hand our private flavour back to Excalidraw in the shape it expects
    const onPaste = (e) => {
      if (!e.isTrusted || !isCanvasFocused(e)) return;
      const payload = e.clipboardData?.getData(BOARD_ELEMENTS_MIME);
      if (!payload) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const data = new DataTransfer();
      data.setData("text/plain", payload);
      e.target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
      );
    };

    // Excalidraw cuts on keydown, before the browser's cut event; let that event reach us
    const onCutKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "x") return;
      if (!e.isTrusted || readOnlyRef.current || !isCanvasFocused(e)) return;
      if (getCopyableTextElements(api.getSceneElements(), api.getAppState())) {
        e.stopImmediatePropagation();
      }
    };

    window.addEventListener("keydown", onCutKey, true);
    window.addEventListener("copy", onCopyCut, true);
    window.addEventListener("cut", onCopyCut, true);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener("keydown", onCutKey, true);
      window.removeEventListener("copy", onCopyCut, true);
      window.removeEventListener("cut", onCopyCut, true);
      window.removeEventListener("paste", onPaste, true);
    };
  }, [api]);

  // Track the pointer so pasted text lands where the user is looking
  const lastPointerRef = useRef(null);
  useEffect(() => {
    const onMove = (e) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", onMove, { capture: true, passive: true });
    return () => window.removeEventListener("pointermove", onMove, true);
  }, []);

  // Multi-line text becomes one text box (Excalidraw makes one element per line,
  // which breaks Markdown tables, code blocks and lists apart)
  const handleCanvasPaste = useCallback(
    (data) => {
      if (!api || readOnlyRef.current || !getNativeMarkdownEnabled()) return true;
      if (!shouldPasteAsSingleText(data)) return true;

      const text = data.text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
      const appState = api.getAppState();
      const zoom = appState.zoom?.value || 1;
      const all = api.getSceneElementsIncludingDeleted();
      const pointer = lastPointerRef.current;
      const localX = pointer ? pointer.x - appState.offsetLeft : appState.width / 2;
      const localY = pointer ? pointer.y - appState.offsetTop : appState.height / 2;

      // Over (or with) the untouched note box: fill it rather than cover its hint
      const starter = all.find(
        (el) => !el.isDeleted && el.type === "text" && el.customData?.isPlaceholder
      );
      const rect = starter
        ? computeNoteBorderScreenRect(starter, {
            scrollX: appState.scrollX,
            scrollY: appState.scrollY,
            zoom,
          })
        : null;
      const fillsStarter =
        rect &&
        (appState.selectedElementIds?.[starter.id] ||
          (localX >= rect.left &&
            localX <= rect.left + rect.width &&
            localY >= rect.top &&
            localY <= rect.top + rect.height));

      let base;
      if (fillsStarter) {
        base = {
          ...starter,
          strokeColor: "#1e1e1e",
          customData: { ...starter.customData, isPlaceholder: false },
        };
      } else {
        [base] = restoreElements(
          [
            {
              type: "text",
              id: `txt_${newId()}`,
              x: localX / zoom - appState.scrollX,
              y: localY / zoom - appState.scrollY,
              width: 10,
              height: 10,
              text,
              originalText: text,
              fontSize: appState.currentItemFontSize || 20,
              fontFamily: appState.currentItemFontFamily || getDefaultLatinFontFamily(),
              textAlign: "left",
              verticalAlign: "top",
              lineHeight: 1.25,
              strokeColor: appState.currentItemStrokeColor || "#1e1e1e",
              opacity: appState.currentItemOpacity ?? 100,
              autoResize: true,
              customData: { cjkFont: getDefaultCjkFontId() },
            },
          ],
          null
        );
      }
      if (!base) return true;

      const fontFamilyStr = getElementFontFamilyStr(base);
      const measureBox = (t) =>
        measureNativeTextBox(t, base.fontSize || 20, fontFamilyStr, base.lineHeight || 1.25);
      const cap = getAutoWrapCap({
        fontSize: base.fontSize,
        x: base.x,
        scrollX: appState.scrollX,
        zoom,
        viewportWidth: appState.width,
      });
      const plan = planAutoWrap(base, text, { cap, measure: (t) => measureBox(t).width });
      const displayText = plan ? wrapElementText(base, text, plan.width, fontFamilyStr) : text;
      const size = measureBox(displayText);
      const element = {
        ...base,
        ...(plan || {}),
        text: displayText,
        originalText: text,
        width: plan ? plan.width : size.width,
        height: size.height,
        version: (base.version || 0) + 1,
        versionNonce: Math.floor(Math.random() * 2147483647),
        updated: Date.now(),
      };
      api.updateScene({
        elements: fillsStarter
          ? all.map((el) => (el.id === element.id ? element : el))
          : [...all, element],
        appState: { selectedElementIds: { [element.id]: true } },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      return false;
    },
    [api]
  );

  const isZh = langCode === "zh-CN";
  const libraryReturnUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : undefined;

  const visibleSlideCount = useMemo(
    () => orderedFrames.filter((f) => !f.hidden).length,
    [orderedFrames]
  );

  return (
    <div
      className={`board ${sidebarOpen && !presenting ? "has-sidebar-open" : ""} ${
        isMobileViewport ? "is-mobile" : ""
      } ${showMobileHeader ? "has-mobile-header" : ""} ${isDark ? "is-dark" : ""} ${presenting ? "is-presenting" : ""} ${
        writingActive ? "is-writing" : ""
      }`}
      data-sidebar-tab={sidebarOpen && !presenting ? sidebarTab : "closed"}
    >
      {!presenting && (
        <BoardSidebar
          open={sidebarOpen}
          isMobile={isMobileViewport}
          onToggleOpen={() => setSidebarOpen((v) => !v)}
          activeTab={sidebarTab}
          onTabChange={setSidebarTab}
          boardId={id}
          boardTitle={title}
          boardSlug={slug}
          isDark={isDark}
          isZh={isZh}
          readOnly={readOnly}
          api={api}
          outlineItems={outlineItems}
          orderedFrames={orderedFrames}
          hasPropsPanel={hasPropsPanel}
          noteAnchor={noteAnchorState}
          onToggleNotePin={handleToggleNotePin}
          onToggleNoteBorder={handleToggleNoteBorder}
          onFocusNoteAnchor={handleFocusNoteAnchor}
          onCreateNoteAnchor={handleCreateNoteAnchor}
          nativeMd={nativeMd}
          onToggleNativeMd={handleToggleNativeMd}
          smartGuides={smartGuides}
          onToggleSmartGuides={handleToggleSmartGuides}
          defaultFonts={defaultFonts}
          onOpenFontSettings={() => setFontModalOpen(true)}
          onOpenSlugSettings={() => setSlugModalOpen(true)}
          onOpenHistory={() => setHistoryOpen(true)}
          onOpenCloudSync={() => setCloudSyncOpen(true)}
          onInsertTable={handleInsertTableCard}
          onStartPresentation={handleStartPresentation}
          onOpenPdfExport={() => setPdfExportOpen(true)}
          onMoveFrameSlide={handleMoveFrameSlide}
          onToggleFrameHidden={handleToggleFrameHidden}
          onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
          onSwitchBoard={handleSwitchBoard}
          onGoHome={handleGoHome}
        />
      )}

      <div
        className="board-canvas-stage"
        onPointerDownCapture={handleStagePointerDownCapture}
        onDragOverCapture={handleStageDragOverCapture}
        onDropCapture={handleStageDropCapture}
      >
        {showMobileHeader && (
          <header
            className={`mobile-board-header ${isDark ? "is-dark" : ""}`}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="topbar-btn icon-only mobile-hdr-btn"
              aria-label={isZh ? "展开目录与大纲" : "Open workspace drawer"}
              onClick={() => setSidebarOpen((v) => !v)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="M9 4v16" />
              </svg>
            </button>
            <button
              type="button"
              className="topbar-btn icon-only mobile-hdr-btn"
              aria-label={isZh ? "返回画板列表" : "Back to boards"}
              onClick={() => {
                flushSave();
                navigate("/");
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 12H5" />
                <path d="m12 19-7-7 7-7" />
              </svg>
            </button>

            <input
              className="mobile-hdr-title"
              value={title}
              aria-label={isZh ? "画板名称" : "Board title"}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              disabled={readOnly}
            />

            <div className="mobile-hdr-actions">
              {cloudSyncState.enabled && (
                <button
                  type="button"
                  className={`topbar-btn icon-only mobile-hdr-btn cloud-topbar-btn is-${cloudSyncState.status}`}
                  aria-label={isZh ? "E2EE 同步状态与设置" : "E2EE Sync status"}
                  onClick={() => setCloudSyncOpen(true)}
                >
                  <svg width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
                  </svg>
                </button>
              )}

              {!readOnly && (
                <button
                  type="button"
                  className={`topbar-btn icon-only mobile-hdr-btn ${nativeMd ? "is-active" : ""}`}
                  aria-label={isZh ? "原生文字 Markdown 排版" : "Native Markdown"}
                  aria-pressed={nativeMd}
                  onClick={handleToggleNativeMd}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 17V7l4 4 4-4v10" />
                    <path d="M18 7v10" />
                    <path d="m15 14 3 3 3-3" />
                  </svg>
                </button>
              )}

              <button
                type="button"
                className="topbar-btn icon-only mobile-hdr-btn"
                aria-label={isZh ? "跨画板全文搜索" : "Global search"}
                onClick={() => setGlobalSearchOpen(true)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
              </button>

              <div className="topbar-menu-wrap" ref={shareMenuRef}>
                <button
                  type="button"
                  className={`topbar-btn icon-only mobile-hdr-btn ${shareMenuOpen ? "is-active" : ""}`}
                  aria-label={isZh ? "分享与导出" : "Share & Export"}
                  aria-expanded={shareMenuOpen}
                  onClick={() => setShareMenuOpen((v) => !v)}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="18" cy="5" r="3" />
                    <circle cx="6" cy="12" r="3" />
                    <circle cx="18" cy="19" r="3" />
                    <path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" />
                  </svg>
                </button>

                {shareMenuOpen && (
                  <div className="topbar-share-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-share-item"
                      onClick={() => {
                        setShareMenuOpen(false);
                        setShareOpen(true);
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                      </svg>
                      <span>{isZh ? "加密只读分享链接" : "Encrypted share link"}</span>
                    </button>
                    {visibleSlideCount > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        className="topbar-share-item"
                        onClick={() => {
                          setShareMenuOpen(false);
                          handleStartPresentation(null);
                        }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M6 4l15 8-15 8V4z" />
                        </svg>
                        <span>
                          {isZh
                            ? `演示画框幻灯片 (${visibleSlideCount} 页)`
                            : `Present slides (${visibleSlideCount})`}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-share-item"
                      onClick={() => {
                        setShareMenuOpen(false);
                        setPdfExportOpen(true);
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <path d="M14 2v6h6" />
                        <path d="M12 18v-6M9 15l3 3 3-3" />
                      </svg>
                      <span>{isZh ? "导出为 PDF" : "Export as PDF"}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="topbar-share-item"
                      onClick={() => {
                        setShareMenuOpen(false);
                        handleExport();
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <path d="m7 10 5 5 5-5" />
                        <path d="M12 15V3" />
                      </svg>
                      <span>{isZh ? "导出 .excalidraw 文件" : "Export .excalidraw"}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>
        )}
        {!readOnly && !presenting && (
          <NoteAnchorOverlay busRef={noteBorderBusRef} isDark={isDark} />
        )}
        {api && !readOnly && !presenting && (
          <PenBox
            api={api}
            isZh={isZh}
            isDark={isDark}
            writingMode={writingMode}
            onToggleWritingMode={() => setWritingMode((v) => !v)}
          />
        )}
        <SmartGuidesOverlay
          busRef={smartGuidesBusRef}
          isDark={isDark}
          isZh={isZh}
        />
        {(readOnly || deleted || trashed) && (
          <div className={`banner ${deleted ? "danger" : trashed ? "warn" : ""}`}>
            {deleted ? (
              isZh
                ? "此画板已被永久删除，当前修改不会再保存。"
                : "This board was permanently deleted; edits will not be saved."
            ) : trashed ? (
              <>
                <span>
                  {isZh
                    ? "此画板位于回收站中（30 天后将自动永久清理）。"
                    : "This board is in Trash (auto-deleted after 30 days)."}
                </span>
                <button
                  type="button"
                  className="banner-action-btn"
                  onClick={handleRestoreFromTrash}
                >
                  {isZh ? "从回收站还原" : "Restore"}
                </button>
              </>
            ) : isZh ? (
              "此画板已在另一个标签页中打开，本页为只读（会自动同步显示）。关闭另一个标签页后刷新即可编辑。"
            ) : (
              "This board is open in another tab (read-only live mirror). Close the other tab and refresh to edit."
            )}
          </div>
        )}

        {noteAnchorState?.selected && !readOnly && !presenting && (
          <div
            className={`note-anchor-bar ${isDark ? "is-dark" : ""}`}
            style={{
              left: showMobileHeader
                ? "8px"
                : `${Math.max(16, noteAnchorState.left)}px`,
              top: `${Math.max(
                showMobileHeader ? 104 : 70,
                noteAnchorState.top - (noteAnchorState.showBorder ? 48 : 40)
              )}px`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="note-anchor-label">
              {noteAnchorState.pinned
                ? isZh
                  ? "📌 位置已固定（可拖动页面）"
                  : "📌 Position pinned (pan canvas freely)"
                : isZh
                  ? "笔记区（可自由拖动）"
                  : "Note box (movable)"}
            </span>
            <button
              type="button"
              className="note-anchor-btn is-primary"
              onClick={handleStartEditNoteAnchor}
            >
              {noteAnchorState.isPlaceholder
                ? isZh
                  ? "开始输入"
                  : "Start typing"
                : isZh
                  ? "编辑"
                  : "Edit"}
            </button>
            <button
              type="button"
              className="note-anchor-btn"
              onClick={handleToggleNoteBorder}
            >
              {noteAnchorState.showBorder
                ? isZh
                  ? "隐藏边框"
                  : "Hide border"
                : isZh
                  ? "显示边框"
                  : "Show border"}
            </button>
            <button
              type="button"
              className="note-anchor-btn"
              onClick={handleToggleNotePin}
            >
              {noteAnchorState.pinned
                ? isZh
                  ? "解除固定"
                  : "Unpin"
                : isZh
                  ? "固定位置"
                  : "Pin"}
            </button>
          </div>
        )}

      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        onChange={handleChange}
        onPaste={handleCanvasPaste}
        autoFocus
        langCode={langCode}
        libraryReturnUrl={libraryReturnUrl}
        viewModeEnabled={readOnly || presenting || undefined}
        zenModeEnabled={presenting || undefined}
        validateEmbeddable={validateEmbeddable}
        renderEmbeddable={renderEmbeddable}
        UIOptions={{ canvasActions: { toggleTheme: true } }}
        renderTopRightUI={(excalidrawIsMobile) =>
          presenting || excalidrawIsMobile || showMobileHeader ? null : (
          <div className="board-topbar-island">
            {!sidebarOpen && (
              <button
                type="button"
                className="topbar-btn icon-only"
                title={isZh ? "返回画板列表" : "Back to boards"}
                aria-label={isZh ? "返回画板列表" : "Back to boards"}
                onClick={() => {
                  flushSave();
                  navigate("/");
                }}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M19 12H5" />
                  <path d="m12 19-7-7 7-7" />
                </svg>
              </button>
            )}

            <input
              className="topbar-title-input"
              value={title}
              aria-label={isZh ? "画板名称" : "Board title"}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleTitleBlur}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              disabled={readOnly}
            />
            {status && (
              <span className="topbar-status" data-testid="save-status">
                {status}
              </span>
            )}

            {!readOnly && (
              <>
                <span className="topbar-divider" aria-hidden="true" />
                <button
                  type="button"
                  className={`topbar-btn icon-only topbar-tip ${nativeMd ? "is-active" : ""}`}
                  data-tip={
                    isZh
                      ? `原生 Markdown：${nativeMd ? "已开启" : "已关闭"}`
                      : `Native Markdown: ${nativeMd ? "ON" : "OFF"}`
                  }
                  aria-label={isZh ? "原生文字 Markdown 排版" : "Native text Markdown"}
                  aria-pressed={nativeMd}
                  onClick={handleToggleNativeMd}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.95"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 17V7l4 4 4-4v10" />
                    <path d="M18 7v10" />
                    <path d="m15 14 3 3 3-3" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="topbar-btn icon-only topbar-tip"
                  data-tip={isZh ? "插入交互表格 (Alt+T)" : "Insert table (Alt+T)"}
                  aria-label={isZh ? "插入交互表格" : "Insert interactive table"}
                  onClick={handleInsertTableCard}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="1.5" />
                    <path d="M3 10h18M9 10v10M15 10v10" />
                    <path d="M6.5 10L10.5 4M11.5 10L15.5 4M16.5 10L20.5 4" strokeWidth="1.35" opacity="0.72" />
                  </svg>
                </button>
              </>
            )}

            <span className="topbar-divider" aria-hidden="true" />

            {cloudSyncState.enabled && (
              <button
                type="button"
                className={`topbar-btn icon-only topbar-tip cloud-topbar-btn is-${cloudSyncState.status}`}
                data-tip={
                  isZh
                    ? `E2EE 同步 · ${
                        cloudSyncState.status === "live"
                          ? "实时已连接"
                          : cloudSyncState.status === "syncing"
                            ? "同步中…"
                            : cloudSyncState.status === "offline"
                              ? "离线"
                              : cloudSyncState.status === "error"
                                ? "同步异常"
                                : "连接中…"
                      }`
                    : `E2EE Sync · ${cloudSyncState.status}`
                }
                aria-label={isZh ? "E2EE 同步状态与设置" : "E2EE Sync status & settings"}
                onClick={() => setCloudSyncOpen(true)}
              >
                <svg
                  width="15.5"
                  height="15.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
                </svg>
              </button>
            )}

            {visibleSlideCount > 0 && (
              <button
                type="button"
                className="topbar-btn icon-only topbar-tip present-topbar-btn"
                data-tip={
                  isZh
                    ? `演示画框幻灯片 (${visibleSlideCount} 页 · Alt+P)`
                    : `Present slides (${visibleSlideCount} · Alt+P)`
                }
                aria-label={isZh ? "演示画框幻灯片" : "Present slides"}
                onClick={() => handleStartPresentation(null)}
              >
                <svg
                  width="15.5"
                  height="15.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.85"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2.5 4h19" />
                  <path d="M4.5 4v10.5c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V4" />
                  <path d="M12 16.5V20" />
                  <path d="M8.5 20.5 12 18.5l3.5 2" />
                  <path d="M10.4 7.7 15 10.25l-4.6 2.55V7.7Z" />
                </svg>
              </button>
            )}

            {!sidebarOpen && (
              <button
                type="button"
                className="topbar-btn icon-only topbar-tip"
                data-tip={isZh ? "跨画板全文搜索 (⌘K)" : "Global search (⌘K)"}
                aria-label={isZh ? "跨画板全文搜索" : "Global full-text search"}
                onClick={() => setGlobalSearchOpen(true)}
              >
                <svg
                  width="14.5"
                  height="14.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
              </button>
            )}

            <button
              type="button"
              className="topbar-btn icon-only topbar-tip"
              data-tip={isZh ? "版本历史快照" : "Version history"}
              aria-label={isZh ? "版本历史快照" : "Version history"}
              onClick={() => setHistoryOpen(true)}
            >
              <svg
                width="14.5"
                height="14.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.95"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l3 2" />
              </svg>
            </button>

            {!readOnly && (
              <button
                type="button"
                className={`topbar-btn icon-only topbar-tip agent-open-btn ${
                  agentConfig.enabled && agentStatus === "connected" ? "is-connected" : ""
                } ${agentBusy ? "is-busy" : ""}`}
                data-tip={
                  isZh
                    ? `外部 Agent (MCP) · ${
                        !agentConfig.enabled
                          ? "未开启"
                          : agentBusy
                            ? "执行中…"
                            : agentStatus === "connected"
                              ? "已连接"
                              : "等待连接"
                      }`
                    : `Agent (MCP) · ${
                        !agentConfig.enabled
                          ? "Off"
                          : agentBusy
                            ? "Busy"
                            : agentStatus === "connected"
                              ? "Connected"
                              : "Waiting"
                      }`
                }
                aria-label={isZh ? "外部 Agent 控制 (MCP)" : "External Agent Control (MCP)"}
                onClick={() => setAgentOpen(true)}
              >
                <span className="topbar-icon-badge-wrap" aria-hidden="true">
                  <svg
                    width="15.5"
                    height="15.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 3v3" />
                    <circle cx="12" cy="2.6" r="0.8" fill="currentColor" stroke="none" />
                    <rect x="4" y="6.5" width="16" height="12" rx="3.5" />
                    <path d="M2 11.5v2M22 11.5v2" />
                    <circle cx="9.2" cy="12.2" r="1" fill="currentColor" stroke="none" />
                    <circle cx="14.8" cy="12.2" r="1" fill="currentColor" stroke="none" />
                    <path d="M9.5 15.6c.8.55 4.2.55 5 0" />
                  </svg>
                  {agentConfig.enabled && (
                    <span
                      className={`topbar-corner-dot ${
                        agentBusy
                          ? "is-busy"
                          : agentStatus === "connected"
                            ? "is-ok"
                            : "is-warn"
                      }`}
                    />
                  )}
                </span>
              </button>
            )}

            <div className="topbar-menu-wrap" ref={shareMenuRef}>
              <button
                type="button"
                className={`topbar-btn icon-only ${shareMenuOpen ? "is-active" : "topbar-tip"}`}
                data-tip={isZh ? "分享与导出 PDF" : "Share & Export PDF"}
                aria-label={isZh ? "分享与导出" : "Share & Export"}
                aria-expanded={shareMenuOpen}
                onClick={() => setShareMenuOpen((v) => !v)}
              >
                <svg
                  width="14.5"
                  height="14.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <path d="m8.59 13.51 6.83 3.98M15.41 6.51l-6.82 3.98" />
                </svg>
              </button>

              {shareMenuOpen && (
                <div className="topbar-share-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-share-item"
                    onClick={() => {
                      setShareMenuOpen(false);
                      setShareOpen(true);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                    </svg>
                    <span>{isZh ? "加密只读分享链接" : "Encrypted share link"}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-share-item"
                    onClick={() => {
                      setShareMenuOpen(false);
                      setPdfExportOpen(true);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <path d="M14 2v6h6" />
                      <path d="M12 18v-6M9 15l3 3 3-3" />
                    </svg>
                    <span>
                      {isZh
                        ? visibleSlideCount > 0
                          ? `导出为 PDF（${visibleSlideCount} 页画框 / 整板）`
                          : "导出为 PDF"
                        : visibleSlideCount > 0
                          ? `Export PDF (${visibleSlideCount} slides / full)`
                          : "Export as PDF"}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="topbar-share-item"
                    onClick={() => {
                      setShareMenuOpen(false);
                      handleExport();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <path d="m7 10 5 5 5-5" />
                      <path d="M12 15V3" />
                    </svg>
                    <span>{isZh ? "导出 .excalidraw 文件" : "Export .excalidraw file"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.Item
            onSelect={() => {
              flushSave();
              navigate("/");
            }}
          >
            {isZh ? "← 返回画板列表" : "← Back to boards"}
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => window.open("/", "_blank")}>
            {isZh ? "在新标签页打开列表" : "Open boards in new tab"}
          </MainMenu.Item>
          <MainMenu.Separator />
          {!readOnly && (
            <>
              <MainMenu.Item onSelect={handleToggleNativeMd}>
                {isZh
                  ? `原生文字 Markdown 排版：${nativeMd ? "已开启" : "已关闭"}`
                  : `Native text Markdown: ${nativeMd ? "ON" : "OFF"}`}
              </MainMenu.Item>
              <MainMenu.Item onSelect={handleToggleSmartGuides}>
                {isZh
                  ? `智能对齐与等宽辅助线：${smartGuides ? "已开启" : "已关闭"}`
                  : `Smart alignment & size guides: ${smartGuides ? "ON" : "OFF"}`}
              </MainMenu.Item>
              <MainMenu.Item onSelect={handleInsertMarkdownCard}>
                {isZh ? "插入 Markdown 卡片 (Alt+M)" : "Insert Markdown card (Alt+M)"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={handleInsertTableCard}>
                {isZh ? "插入交互表格 (Alt+T)" : "Insert interactive table (Alt+T)"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => setFontModalOpen(true)}>
                {isZh ? "默认字体设置…" : "Default font settings…"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => setSlugModalOpen(true)}>
                {isZh ? "自定义画板链接 (Slug)…" : "Custom board URL (Slug)…"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => setHistoryOpen(true)}>
                {isZh ? "版本历史快照…" : "Version history…"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => setCloudSyncOpen(true)}>
                {isZh ? "个人云同步 (E2EE)…" : "Personal Cloud Sync (E2EE)…"}
              </MainMenu.Item>
              <MainMenu.Item onSelect={() => setAgentOpen(true)}>
                {isZh ? "外部 Agent 联动 (MCP)" : "External Agent Control (MCP)"}
              </MainMenu.Item>
            </>
          )}
          <MainMenu.Item onSelect={() => setGlobalSearchOpen(true)}>
            {isZh ? "跨画板全文搜索 (⌘K / Ctrl+K)" : "Global full-text search (⌘K / Ctrl+K)"}
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => handleStartPresentation(null)}>
            {isZh
              ? `演示模式 · Frame 幻灯片${visibleSlideCount > 0 ? ` (${visibleSlideCount} 页)` : ""} (Alt+P)`
              : `Present Slides${visibleSlideCount > 0 ? ` (${visibleSlideCount})` : ""} (Alt+P)`}
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => setPdfExportOpen(true)}>
            {isZh ? "导出为 PDF（按画框分页 / 整板）…" : "Export as PDF (Slides / Full board)…"}
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => setShareOpen(true)}>
            {isZh ? "生成只读分享链接" : "Create read-only share link"}
          </MainMenu.Item>
          <MainMenu.Item onSelect={handleExport}>
            {isZh ? "导出 .excalidraw 文件" : "Export .excalidraw file"}
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => fileInputRef.current?.click()}>
            {isZh ? "导入 .excalidraw 文件" : "Import .excalidraw file"}
          </MainMenu.Item>
          {!readOnly && (
            <MainMenu.Item onSelect={() => pdfInputRef.current?.click()}>
              {isZh ? "导入 PDF 文件…" : "Import PDF file…"}
            </MainMenu.Item>
          )}
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.CommandPalette />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.Item onSelect={toggleLang}>
            {isZh ? "语言 / Language：中文 → English" : "Language / 语言: English → 中文"}
          </MainMenu.Item>
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
      </Excalidraw>
      </div>

      {!presenting && (
        <TextStylePanel
          api={api}
          langCode={langCode}
          nativeMd={nativeMd}
          onToggleNativeMd={handleToggleNativeMd}
          onEnsureNativeMd={handleEnsureNativeMd}
          onUpdateTable={handleUpdateTable}
          readOnly={readOnly}
        />
      )}

      {presenting && (
        <PresentationOverlay
          api={api}
          allFrames={orderedFrames}
          initialFrameId={presentStartFrameId}
          boardTitle={title}
          isDark={isDark}
          isZh={isZh}
          readOnly={readOnly}
          onMoveFrame={handleMoveFrameSlide}
          onToggleFrameHidden={handleToggleFrameHidden}
          onOpenPdfExport={() => setPdfExportOpen(true)}
          onExit={handleExitPresentation}
        />
      )}

      {globalSearchOpen && (
        <GlobalSearchModal
          isZh={isZh}
          dark={isDark}
          activeBoardId={id}
          liveBoardDoc={
            api
              ? extractBoardSearchDoc(
                  { id, title: title || "Untitled", slug, updatedAt: Date.now() },
                  { elements: api.getSceneElements() }
                )
              : null
          }
          onSelectHit={handleSelectGlobalSearchHit}
          onClose={() => setGlobalSearchOpen(false)}
        />
      )}

      {pdfExportOpen && (
        <PdfExportModal
          api={api}
          boardTitle={title}
          isZh={isZh}
          dark={isDark}
          readOnly={readOnly}
          onMoveFrame={handleMoveFrameSlide}
          onToggleFrameHidden={handleToggleFrameHidden}
          onClose={() => setPdfExportOpen(false)}
        />
      )}

      {agentToast && !pendingAgentConfirm && (
        <div className="agent-live-toast" role="status" aria-live="polite">
          <span className="agent-dot is-ok" />
          <span>{agentToast}</span>
        </div>
      )}

      {pendingAgentConfirm && (
        <div className="agent-confirm-bar" role="alertdialog" aria-label="Agent confirmation">
          <span className="agent-dot is-busy" />
          <span className="agent-confirm-text">
            {isZh
              ? `外部 Agent 请求：${pendingAgentConfirm.summary}`
              : `Agent requests: ${pendingAgentConfirm.summary}`}
          </span>
          <div className="agent-confirm-actions">
            <button
              type="button"
              className="tool-btn primary"
              onClick={() => pendingAgentConfirm.resolve(true)}
            >
              {isZh ? "允许应用" : "Approve"}
            </button>
            <button
              type="button"
              className="tool-btn outline"
              onClick={() => pendingAgentConfirm.resolve(false)}
            >
              {isZh ? "拒绝" : "Reject"}
            </button>
          </div>
        </div>
      )}

      {agentOpen && (
        <AgentBridgeModal
          boardId={id}
          config={agentConfig}
          status={agentStatus}
          logs={agentLogs}
          isZh={isZh}
          dark={api?.getAppState()?.theme === "dark"}
          onToggleEnabled={() => {
            setAgentConfig((prev) =>
              saveBoardAgentConfig(id, { ...prev, enabled: !prev.enabled })
            );
          }}
          onChangeMode={(mode) => {
            setAgentConfig((prev) => saveBoardAgentConfig(id, { ...prev, mode }));
          }}
          onRotateSecret={() => {
            setAgentConfig(rotateBoardAgentSecret(id));
          }}
          onClose={() => setAgentOpen(false)}
        />
      )}

      {shareOpen && (
        <ShareModal
          api={api}
          title={title}
          langCode={langCode}
          dark={api?.getAppState()?.theme === "dark"}
          onClose={() => setShareOpen(false)}
        />
      )}

      {historyOpen && (
        <HistoryModal
          boardId={id}
          boardTitle={title}
          api={api}
          isZh={isZh}
          dark={isDark}
          onRestored={handleSnapshotRestored}
          onForkedBoard={(newBoardId) => navigate(`/board/${newBoardId}`)}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {cloudSyncOpen && (
        <CloudSyncModal
          syncState={cloudSyncState}
          isZh={isZh}
          dark={isDark}
          onClose={() => setCloudSyncOpen(false)}
        />
      )}

      {fontModalOpen && (
        <FontSettingsModal
          isZh={isZh}
          isDark={isDark}
          onClose={() => setFontModalOpen(false)}
          onApplied={handleDefaultFontApplied}
        />
      )}

      {slugModalOpen && (
        <SlugModal
          board={{ id, title, slug }}
          isZh={isZh}
          isDark={isDark}
          onSave={handleSaveSlug}
          onClose={() => setSlugModalOpen(false)}
        />
      )}

      {pendingPdfFile && !readOnly && (() => {
        const origin = getPdfInsertOrigin();
        return (
          <PdfImportModal
            file={pendingPdfFile}
            isZh={isZh}
            isDark={isDark}
            cjkFont={defaultFonts.cjkFontId}
            fontFamily={defaultFonts.latinFontFamily}
            startX={origin.startX}
            startY={origin.startY}
            mode="board"
            onImported={handlePdfImported}
            onClose={() => setPendingPdfFile(null)}
          />
        );
      })()}

      <input
        ref={fileInputRef}
        type="file"
        accept=".excalidraw,.json,.pdf,application/json,application/pdf"
        hidden
        onChange={(e) => {
          handleImport(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          if (picked) setPendingPdfFile(picked);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function ShareModal({ api, title, langCode, dark, onClose }) {
  const isZh = langCode === "zh-CN";
  const [ttl, setTtl] = useState(7776000);
  const [creating, setCreating] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleCreate = async () => {
    if (!api || creating) return;
    setCreating(true);
    setError("");
    setCopied(false);
    try {
      const elements = api.getSceneElements().filter((el) => !el.isDeleted);
      const appState = stripAppState(api.getAppState());
      const allFiles = api.getFiles() || {};
      const usedFileIds = new Set(
        elements.filter((el) => el.fileId).map((el) => el.fileId)
      );
      const files = {};
      for (const fid of usedFileIds) {
        if (allFiles[fid]) files[fid] = allFiles[fid];
      }
      const url = await createShareLink({
        title: title || "Untitled",
        elements,
        appState,
        files,
        ttl,
      });
      setShareUrl(url);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const input = document.querySelector(".share-url-input");
      input?.select();
      document.execCommand?.("copy");
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div
      className={`modal-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "只读分享链接" : "Read-only share link"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="island modal-card share-modal">
        <div className="modal-head">
          <div>
            <h3>{isZh ? "生成只读分享链接" : "Read-only share link"}</h3>
            <p className="modal-sub">
              {isZh
                ? "创建当前画板的端到端加密只读快照"
                : "Create an end-to-end encrypted read-only snapshot"}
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

        <div className="share-ttl-section">
          <span className="share-field-label">
            {isZh ? "链接有效期" : "Expires after"}
          </span>
          <div className="share-ttl-group">
            {SHARE_TTL_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`preset-chip ${ttl === opt.value ? "active" : ""}`}
                onClick={() => {
                  setTtl(opt.value);
                  setShareUrl("");
                  setError("");
                }}
              >
                {isZh ? opt.zh : opt.en}
              </button>
            ))}
          </div>
        </div>

        {shareUrl && (
          <div className="share-result">
            <input
              className="share-url-input"
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              className="tool-btn primary"
              onClick={handleCopy}
            >
              {copied
                ? isZh
                  ? "已复制"
                  : "Copied"
                : isZh
                  ? "复制"
                  : "Copy"}
            </button>
          </div>
        )}

        {error && <div className="modal-feedback err">{error}</div>}

        <p className="share-e2e-note">
          {isZh
            ? "端到端加密：内容在浏览器内使用 AES-GCM 加密，解密密钥仅保存在链接 # 片段中，不会发送到服务器。"
            : "End-to-end encrypted: content is AES-GCM encrypted in your browser. The key lives only in the URL #fragment and is never sent to the server."}
        </p>

        <div className="modal-foot">
          <div className="modal-foot-left">
            {shareUrl && (
              <a
                className="tool-btn outline"
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
              >
                {isZh ? "打开预览" : "Open link"}
              </a>
            )}
          </div>
          <div className="modal-foot-right">
            <button
              type="button"
              className="tool-btn outline"
              onClick={onClose}
            >
              {isZh ? "关闭" : "Close"}
            </button>
            <button
              type="button"
              className="tool-btn primary"
              disabled={creating}
              onClick={handleCreate}
            >
              {creating
                ? isZh
                  ? "加密上传中…"
                  : "Creating…"
                : shareUrl
                  ? isZh
                    ? "重新生成"
                    : "Regenerate"
                  : isZh
                    ? "生成链接"
                    : "Create link"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function hashElements(elements) {
  let hash = elements.length;
  for (const el of elements) {
    hash += el.version * 31 + (el.versionNonce % 997);
  }
  return hash;
}
