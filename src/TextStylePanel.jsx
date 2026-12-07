import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import LiveMarkdownEditor from "./LiveMarkdownEditor";
import {
  CJK_FONTS,
  ensureCjkFontLoaded,
  getCjkFontById,
  getDefaultCjkFontId,
  getElementFontFamilyStr,
  resolveCjkFontId,
  setDefaultCjkFontId,
  unmarkLegacyTextId,
} from "./cjkFonts";
import {
  HIGHLIGHT_COLOR_PALETTE,
  TEXT_COLOR_PALETTE,
  appendMarkdownTableCol,
  appendMarkdownTableRow,
  hasMarkdownTable,
  measureNativeTextBox,
} from "./nativeMarkdown";
import {
  applyBlockFormat,
  applyFormatToWholeText,
  applyInlineColor,
  applyInlineFormat,
  applyInlineHighlight,
  clearMarkdownFormatting,
  detectActiveFormats,
} from "./textFormatting";
import {
  TABLE_CELL_BG_PALETTE,
  TABLE_CELL_TEXT_PALETTE,
  canMergeRange,
  canSplitRange,
  deleteColAt,
  deleteRowAt,
  expandSelectionForMerges,
  getTableSelection,
  insertColAt,
  insertRowAt,
  mergeCells,
  normalizeTableData,
  onTableSelectionChange,
  setTableSelection,
  splitCells,
  tableToMarkdown,
} from "./tableData";
import {
  buildMatchedSizeElements,
  getSelectedResizableBlocks,
} from "./smartGuidesCore";

const EMPTY_ACTIVE = {
  block: null,
  bold: false,
  italic: false,
  strike: false,
  code: false,
  color: null,
  highlight: null,
};

/* Crisp 1.65px Excalidraw-matched inline SVG icons */
const IconSvg = ({ children, size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const IconBulletList = () => (
  <IconSvg>
    <circle cx="5" cy="7" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="5" cy="12" r="1.25" fill="currentColor" stroke="none" />
    <circle cx="5" cy="17" r="1.25" fill="currentColor" stroke="none" />
    <path d="M9.5 7h10M9.5 12h10M9.5 17h10" />
  </IconSvg>
);

const IconOrderedList = () => (
  <IconSvg>
    <path d="M10.5 7h9M10.5 12h9M10.5 17h9" />
    <path d="M4.5 6.5L5.8 5.3V9M4.3 13.5c.3-.8 1-.9 1.5-.9.6 0 1.2.3 1.2.9 0 .5-.4.9-1 1.3l-1.7 1.2h2.8" strokeWidth="1.5" />
  </IconSvg>
);

const IconTaskList = () => (
  <IconSvg>
    <rect x="4" y="5" width="16" height="14" rx="3" />
    <path d="M8.5 12.2l2.3 2.3 4.7-5" />
  </IconSvg>
);

const IconQuote = () => (
  <IconSvg>
    <path d="M5 6v12" strokeWidth="2.4" />
    <path d="M10 8h9M10 12h7M10 16h9" />
  </IconSvg>
);

const IconBold = () => (
  <IconSvg>
    <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z" strokeWidth="2.1" />
    <path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z" strokeWidth="2.1" />
  </IconSvg>
);

const IconItalic = () => (
  <IconSvg>
    <path d="M11 5h6M7 19h6M14 5l-4 14" strokeWidth="1.85" />
  </IconSvg>
);

const IconStrike = () => (
  <IconSvg>
    <path d="M4 12h16" />
    <path d="M16.5 7.5c-.5-1.5-2.1-2.5-4.3-2.5-2.4 0-4.2 1.2-4.2 2.9 0 1.3.9 2.2 2.6 2.7" />
    <path d="M7.6 16.3c.6 1.6 2.3 2.7 4.6 2.7 2.6 0 4.4-1.3 4.4-3.1 0-.7-.2-1.3-.6-1.8" />
  </IconSvg>
);

const IconInlineCode = () => (
  <IconSvg>
    <path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5.5l-3 13" strokeWidth="1.7" />
  </IconSvg>
);

const IconClearFormat = () => (
  <IconSvg>
    <path d="M5 6h13M11.5 6l-2.8 12M4.5 19.5l15-15" strokeWidth="1.7" />
  </IconSvg>
);

const IconHighlighter = () => (
  <IconSvg size={14}>
    <path d="M15.5 4.5l4 4L9.5 18.5l-5 1 1-5 10-10z" />
    <path d="M13 7l4 4" />
  </IconSvg>
);

const IconTable = () => (
  <IconSvg size={14}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10M15 9.5v10" />
  </IconSvg>
);

const IconCodeBlock = () => (
  <IconSvg size={14}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
    <path d="M9.5 9.5L7 12l2.5 2.5M14.5 9.5L17 12l-2.5 2.5" />
  </IconSvg>
);

const IconAlignLeft = () => (
  <IconSvg size={14}>
    <path d="M4 6h16M4 12h10M4 18h14" />
  </IconSvg>
);

const IconAlignCenter = () => (
  <IconSvg size={14}>
    <path d="M4 6h16M7 12h10M5 18h14" />
  </IconSvg>
);

const IconAlignRight = () => (
  <IconSvg size={14}>
    <path d="M4 6h16M10 12h10M6 18h14" />
  </IconSvg>
);

const IconClearSwatch = () => (
  <IconSvg size={13}>
    <path d="M6 6l12 12M18 6L6 18" />
  </IconSvg>
);

function getTargetTextElements(api) {
  if (!api) return [];
  const appState = api.getAppState();
  const elements = api.getSceneElementsIncludingDeleted();
  const byId = new Map(elements.map((el) => [el.id, el]));
  const result = [];
  const seen = new Set();

  const editingId = appState?.editingTextElement?.id;
  if (editingId) {
    const ed = byId.get(editingId);
    if (ed && !ed.isDeleted && ed.type === "text") {
      seen.add(ed.id);
      result.push(ed);
    }
  }

  const selectedIds = appState?.selectedElementIds || {};
  for (const id of Object.keys(selectedIds)) {
    if (!selectedIds[id]) continue;
    const el = byId.get(id);
    if (!el || el.isDeleted) continue;
    if (el.type === "text") {
      if (!seen.has(el.id)) {
        seen.add(el.id);
        result.push(el);
      }
    } else if (Array.isArray(el.boundElements)) {
      for (const b of el.boundElements) {
        if (b.type === "text") {
          const textEl = byId.get(b.id);
          if (textEl && !textEl.isDeleted && !seen.has(textEl.id)) {
            seen.add(textEl.id);
            result.push(textEl);
          }
        }
      }
    }
  }
  return result;
}

const BLANK_MD_TABLE = "|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |";
const BLANK_CODE_BLOCK = "```javascript\n\n```";

function getSelectedNativeMdTableOverlay(api, nativeMd) {
  if (!api || !nativeMd) return null;
  const appState = api.getAppState();
  if (
    !appState ||
    appState.viewModeEnabled ||
    appState.editingTextElement ||
    appState.draggingElement ||
    appState.resizingElement ||
    appState.selectionElement
  ) {
    return null;
  }
  const selectedIds = Object.entries(appState.selectedElementIds || {})
    .filter(([, selected]) => Boolean(selected))
    .map(([id]) => id);
  if (selectedIds.length !== 1) return null;

  const elements = api.getSceneElementsIncludingDeleted();
  const el = elements.find((item) => item.id === selectedIds[0]);
  if (!el || el.isDeleted || el.type !== "text") return null;
  if (Math.abs(el.angle || 0) > 0.01) return null;

  const raw = el.originalText ?? el.text ?? "";
  if (!hasMarkdownTable(raw)) return null;

  const zoom = appState.zoom?.value || 1;
  const left = (el.x + (appState.scrollX || 0)) * zoom + (appState.offsetLeft || 0);
  const top = (el.y + (appState.scrollY || 0)) * zoom + (appState.offsetTop || 0);
  const width = (el.width || 0) * zoom;
  const height = (el.height || 0) * zoom;

  if (
    width < 28 ||
    height < 24 ||
    left + width < 0 ||
    top + height < 0 ||
    left > window.innerWidth ||
    top > window.innerHeight
  ) {
    return null;
  }

  return {
    elementId: el.id,
    left,
    top,
    width,
    height,
  };
}

function getSelectedTableElement(api) {
  if (!api) return null;
  const appState = api.getAppState();
  const elements = api.getSceneElementsIncludingDeleted();
  const byId = new Map(elements.map((el) => [el.id, el]));

  const activeEmb = appState?.activeEmbeddable?.element;
  if (activeEmb?.id) {
    const cur = byId.get(activeEmb.id);
    if (
      cur &&
      !cur.isDeleted &&
      (cur.customData?.type === "table" || cur.link?.startsWith("table://"))
    ) {
      return cur;
    }
  }

  const selectedIds = appState?.selectedElementIds || {};
  for (const id of Object.keys(selectedIds)) {
    if (!selectedIds[id]) continue;
    const el = byId.get(id);
    if (
      el &&
      !el.isDeleted &&
      (el.customData?.type === "table" || el.link?.startsWith("table://"))
    ) {
      return el;
    }
  }
  return null;
}

function findPanelColumn() {
  return (
    document.querySelector(".App-menu__left .panelColumn") ||
    document.querySelector(".App-mobile-menu .panelColumn")
  );
}

function findStyleAnchor(panelCol) {
  const selectors = [
    '[name="vertical-align"]',
    '[name="text-align"]',
    '[name="font-size"]',
    '[name="font-family"]',
  ];
  for (const sel of selectors) {
    const ctrl = panelCol.querySelector(sel);
    if (ctrl) {
      const fs = ctrl.closest("fieldset");
      if (fs && fs.parentElement === panelCol) return { after: fs };
    }
  }
  const wysiwyg = document.querySelector("textarea.excalidraw-wysiwyg");
  if (wysiwyg) {
    const range = panelCol.querySelector('input[type="range"]');
    const opacityFs = range?.closest("fieldset");
    if (opacityFs && opacityFs.parentElement === panelCol) {
      return { before: opacityFs };
    }
    return { append: true };
  }
  return null;
}

function findTablePanelAnchor(panelCol) {
  const range = panelCol.querySelector('input[type="range"]');
  const opacityFs = range?.closest("fieldset");
  if (opacityFs && opacityFs.parentElement === panelCol) {
    return { before: opacityFs };
  }
  return { append: true };
}

function findSizeMatchAnchor(panelCol) {
  // Prefer mounting right after Excalidraw's native Align / Distribute section
  const fieldsets = Array.from(panelCol.children).filter(
    (el) => el.tagName === "FIELDSET" || el.querySelector?.("fieldset")
  );
  for (const fs of fieldsets) {
    const legend = fs.querySelector("legend")?.textContent || "";
    if (/对齐|align/i.test(legend)) {
      return { after: fs };
    }
  }
  return { append: true };
}

function mountHostAtAnchor(panelCol, hostRef, className, anchor) {
  if (!panelCol || !anchor) {
    if (hostRef.current) {
      hostRef.current.remove();
      hostRef.current = null;
    }
    return null;
  }
  let el = hostRef.current;
  if (!el) {
    el = document.createElement("div");
    el.className = className;
    hostRef.current = el;
  }
  if (anchor.after) {
    if (el.previousElementSibling !== anchor.after || el.parentElement !== panelCol) {
      anchor.after.insertAdjacentElement("afterend", el);
    }
  } else if (anchor.before) {
    if (el.nextElementSibling !== anchor.before || el.parentElement !== panelCol) {
      panelCol.insertBefore(el, anchor.before);
    }
  } else if (el.parentElement !== panelCol) {
    panelCol.appendChild(el);
  }
  return el;
}

export default function TextStylePanel({
  api,
  langCode,
  nativeMd,
  onToggleNativeMd,
  onEnsureNativeMd,
  onUpdateTable,
  readOnly,
}) {
  // 1. Fused Chinese font button inside native .FontPicker__container
  const [cjkBtnHostEl, setCjkBtnHostEl] = useState(null);
  // 2. Native text Markdown style panel
  const [styleHostEl, setStyleHostEl] = useState(null);
  // 3. Table controls panel (when a Table Card is selected/active)
  const [tableHostEl, setTableHostEl] = useState(null);
  // 4. Multi-select Match Width / Height / Size panel
  const [sizeMatchHostEl, setSizeMatchHostEl] = useState(null);
  const [multiBlockCount, setMultiBlockCount] = useState(0);
  const [selectedTableEl, setSelectedTableEl] = useState(null);
  const [tableSel, setTableSel] = useState(() => getTableSelection());
  const [copiedTableMd, setCopiedTableMd] = useState(false);

  const [active, setActive] = useState(EMPTY_ACTIVE);
  const [activeCjkFont, setActiveCjkFont] = useState(() => getDefaultCjkFontId());
  const [openPopover, setOpenPopover] = useState(null); // { kind: "cjk"|"heading"|"color"|"highlight", top, left } | null
  const [mdTableState, setMdTableState] = useState({
    hasTable: false,
    outerBorder: true,
  });
  const [mdTableOverlay, setMdTableOverlay] = useState(null);

  const cjkBtnHostRef = useRef(null);
  const styleHostRef = useRef(null);
  const tableHostRef = useRef(null);
  const sizeMatchHostRef = useRef(null);
  const popoverRef = useRef(null);
  const lastSelRef = useRef({ start: 0, end: 0 });
  const isZh = langCode === "zh-CN";

  useEffect(() => onTableSelectionChange(setTableSel), []);

  const refreshActiveState = useCallback(() => {
    const tblEl = getSelectedTableElement(api);
    setSelectedTableEl(tblEl);

    const textEls = getTargetTextElements(api);
    if (tblEl) {
      setActiveCjkFont(resolveCjkFontId(tblEl.customData?.cjkFont, tblEl.id));
    } else if (textEls.length > 0) {
      setActiveCjkFont(resolveCjkFontId(textEls[0].customData?.cjkFont, textEls[0].id));
    } else {
      setActiveCjkFont(getDefaultCjkFontId());
    }

    const ta = document.querySelector("textarea.excalidraw-wysiwyg");
    if (ta) {
      const liveEd = globalThis.__EXCALIDRAW_LIVE_EDITOR__;
      if (liveEd) {
        const md = liveEd.getMarkdown();
        setActive(liveEd.getActiveFormats());
        setMdTableState({
          hasTable: hasMarkdownTable(md),
          outerBorder:
            textEls.length > 0
              ? textEls[0].customData?.tableOuterBorder !== false
              : true,
        });
      } else {
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? start;
        lastSelRef.current = { start, end };
        setActive(detectActiveFormats(ta.value, start, end));
        setMdTableState({
          hasTable: hasMarkdownTable(ta.value),
          outerBorder:
            textEls.length > 0
              ? textEls[0].customData?.tableOuterBorder !== false
              : true,
        });
      }
      setMdTableOverlay(null);
      return;
    }
    if (textEls.length > 0) {
      const raw = textEls[0].originalText ?? textEls[0].text ?? "";
      setActive(detectActiveFormats(raw, 0, raw.length));
      const anyTable = textEls.some((el) =>
        hasMarkdownTable(el.originalText ?? el.text ?? "")
      );
      setMdTableState({
        hasTable: anyTable,
        outerBorder: textEls[0].customData?.tableOuterBorder !== false,
      });
    } else {
      setActive(EMPTY_ACTIVE);
      setMdTableState({ hasTable: false, outerBorder: true });
    }
    setMdTableOverlay(
      readOnly ? null : getSelectedNativeMdTableOverlay(api, nativeMd)
    );
  }, [api, nativeMd, readOnly]);

  const syncPortalHosts = useCallback(() => {
    if (readOnly) {
      cjkBtnHostRef.current?.remove();
      cjkBtnHostRef.current = null;
      styleHostRef.current?.remove();
      styleHostRef.current = null;
      tableHostRef.current?.remove();
      tableHostRef.current = null;
      sizeMatchHostRef.current?.remove();
      sizeMatchHostRef.current = null;
      setCjkBtnHostEl(null);
      setStyleHostEl(null);
      setTableHostEl(null);
      setSizeMatchHostEl(null);
      setMultiBlockCount(0);
      return;
    }

    const panelCol = findPanelColumn();
    if (!panelCol) {
      cjkBtnHostRef.current?.remove();
      cjkBtnHostRef.current = null;
      styleHostRef.current?.remove();
      styleHostRef.current = null;
      tableHostRef.current?.remove();
      tableHostRef.current = null;
      sizeMatchHostRef.current?.remove();
      sizeMatchHostRef.current = null;
      setCjkBtnHostEl(null);
      setStyleHostEl(null);
      setTableHostEl(null);
      setSizeMatchHostEl(null);
      setMultiBlockCount(0);
      return;
    }

    // 1. Mount compact Chinese font button directly inside Excalidraw's .FontPicker__container
    const fontContainer = panelCol.querySelector(".FontPicker__container");
    if (fontContainer) {
      let btnHost = cjkBtnHostRef.current;
      if (!btnHost) {
        btnHost = document.createElement("div");
        btnHost.className = "md-cjk-btn-host";
        cjkBtnHostRef.current = btnHost;
      }
      if (btnHost.parentElement !== fontContainer) {
        fontContainer.appendChild(btnHost);
      }
      setCjkBtnHostEl((prev) => (prev === btnHost ? prev : btnHost));
    } else {
      cjkBtnHostRef.current?.remove();
      cjkBtnHostRef.current = null;
      setCjkBtnHostEl(null);
    }

    // 2. Mount native text style panel (only when text controls or wysiwyg exist)
    const nextStyle = mountHostAtAnchor(
      panelCol,
      styleHostRef,
      "md-style-panel-host",
      findStyleAnchor(panelCol)
    );
    setStyleHostEl((prev) => (prev === nextStyle ? prev : nextStyle));

    // 3. Mount Table style & structure panel when a Table Card is selected/active
    const tblEl = getSelectedTableElement(api);
    setSelectedTableEl(tblEl);
    const nextTable = mountHostAtAnchor(
      panelCol,
      tableHostRef,
      "md-table-panel-host",
      tblEl ? findTablePanelAnchor(panelCol) : null
    );
    setTableHostEl((prev) => (prev === nextTable ? prev : nextTable));

    // 4. Mount Match Width / Height / Size controls when 2+ resizable blocks are selected
    const multiCount = api
      ? getSelectedResizableBlocks(
          api.getSceneElements(),
          api.getAppState()?.selectedElementIds
        ).length
      : 0;
    setMultiBlockCount((prev) => (prev === multiCount ? prev : multiCount));
    const nextSizeMatch = mountHostAtAnchor(
      panelCol,
      sizeMatchHostRef,
      "md-size-match-host",
      multiCount >= 2 ? findSizeMatchAnchor(panelCol) : null
    );
    setSizeMatchHostEl((prev) => (prev === nextSizeMatch ? prev : nextSizeMatch));
  }, [api, readOnly]);

  useEffect(() => {
    syncPortalHosts();
    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncPortalHosts();
        refreshActiveState();
      });
    };

    const observer = new MutationObserver(scheduleSync);
    observer.observe(document.body, { childList: true, subtree: true });

    const onSelEvent = () => refreshActiveState();
    document.addEventListener("selectionchange", onSelEvent);
    document.addEventListener("keyup", onSelEvent, true);
    document.addEventListener("mouseup", onSelEvent, true);
    document.addEventListener("input", onSelEvent, true);
    document.addEventListener("focusin", scheduleSync, true);

    const unsubApi = api?.onChange?.(() => {
      scheduleSync();
    });
    const unsubScroll = api?.onScrollChange?.(() => {
      setMdTableOverlay(
        readOnly ? null : getSelectedNativeMdTableOverlay(api, nativeMd)
      );
    });
    const onResize = () => {
      setMdTableOverlay(
        readOnly ? null : getSelectedNativeMdTableOverlay(api, nativeMd)
      );
    };
    window.addEventListener("resize", onResize);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      document.removeEventListener("selectionchange", onSelEvent);
      document.removeEventListener("keyup", onSelEvent, true);
      document.removeEventListener("mouseup", onSelEvent, true);
      document.removeEventListener("input", onSelEvent, true);
      document.removeEventListener("focusin", scheduleSync, true);
      window.removeEventListener("resize", onResize);
      unsubApi?.();
      unsubScroll?.();
      cjkBtnHostRef.current?.remove();
      cjkBtnHostRef.current = null;
      styleHostRef.current?.remove();
      styleHostRef.current = null;
      tableHostRef.current?.remove();
      tableHostRef.current = null;
      sizeMatchHostRef.current?.remove();
      sizeMatchHostRef.current = null;
    };
  }, [api, nativeMd, readOnly, syncPortalHosts, refreshActiveState]);

  const applyMatchSize = useCallback(
    (mode) => {
      if (!api || readOnly) return;
      const appState = api.getAppState();
      const allElements = api.getSceneElementsIncludingDeleted();
      const res = buildMatchedSizeElements(
        allElements,
        appState?.selectedElementIds,
        mode
      );
      if (res.changed) {
        api.updateScene({ elements: res.elements });
      }
    },
    [api, readOnly]
  );

  // Close floating left-panel popover on outside click or Escape
  useEffect(() => {
    if (!openPopover) return;
    if (openPopover.kind === "cjk") {
      for (const f of CJK_FONTS) {
        if (f.cssUrl) ensureCjkFontLoaded(f.id, f.zh);
      }
    }
    const onDown = (e) => {
      if (popoverRef.current?.contains(e.target)) return;
      if (e.target.closest?.("[data-md-popover-trigger]")) return;
      setOpenPopover(null);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpenPopover(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [openPopover]);

  const togglePopover = useCallback((kind, triggerEl) => {
    setOpenPopover((prev) => {
      if (prev && prev.kind === kind) return null;
      if (typeof window !== "undefined" && window.innerWidth <= 768) {
        return { kind, isMobile: true, top: 0, left: 0 };
      }
      const panel = document.querySelector(".App-menu__left") || triggerEl;
      const panelRect = panel?.getBoundingClientRect();
      const trigRect = triggerEl?.getBoundingClientRect();
      const popWidth = kind === "cjk" ? 252 : kind === "heading" ? 184 : 236;
      const popMaxHeight =
        kind === "cjk"
          ? Math.min(500, Math.max(320, window.innerHeight - 96))
          : kind === "heading"
            ? 188
            : 112;
      const left = Math.max(
        10,
        Math.min(
          window.innerWidth - popWidth - 10,
          (panelRect ? panelRect.right : trigRect?.right || 200) + 10
        )
      );
      const top = Math.max(
        56,
        Math.min(
          window.innerHeight - popMaxHeight - 12,
          (trigRect?.top || 140) - (kind === "cjk" ? 24 : 8)
        )
      );
      return { kind, isMobile: false, top, left };
    });
  }, []);

  const applyCjkFont = useCallback(
    (fontId) => {
      if (readOnly) return;
      setDefaultCjkFontId(fontId);
      setActiveCjkFont(fontId);

      if (!api) {
        ensureCjkFontLoaded(fontId);
        return;
      }

      // Case 1: Selected Table Card
      const tblEl = getSelectedTableElement(api);
      if (tblEl) {
        const allElements = api.getSceneElementsIncludingDeleted();
        let updatedCard = null;
        const nextElements = allElements.map((el) => {
          if (el.id !== tblEl.id) return el;
          updatedCard = {
            ...el,
            version: (el.version || 0) + 1,
            versionNonce: Math.floor(Math.random() * 2147483647),
            updated: Date.now(),
            customData: { ...(el.customData || {}), cjkFont: fontId },
          };
          return updatedCard;
        });
        if (updatedCard) {
          const curAppState = api.getAppState();
          const keepActive =
            curAppState.activeEmbeddable?.element?.id === tblEl.id &&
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
        ensureCjkFontLoaded(fontId).then(() => api.refresh?.());
        return;
      }

      // Case 2: Text element(s) or shape-bound text
      const targetTextEls = getTargetTextElements(api);
      const sampleText =
        targetTextEls.map((el) => el.text || el.originalText || "").join("") ||
        "中文手写字体预览";

      if (targetTextEls.length === 0) {
        ensureCjkFontLoaded(fontId, sampleText);
        return;
      }

      const targetIds = new Set(targetTextEls.map((el) => el.id));
      const allElements = api.getSceneElementsIncludingDeleted();
      const byId = new Map(allElements.map((el) => [el.id, el]));
      const touchedContainers = new Set();

      const nextElements = allElements.map((el) => {
        if (!targetIds.has(el.id) || el.isDeleted) return el;
        unmarkLegacyTextId(el.id);
        const updatedEl = {
          ...el,
          customData: { ...(el.customData || {}), cjkFont: fontId },
        };
        const fontFamilyStr = getElementFontFamilyStr(updatedEl);
        const measured = measureNativeTextBox(
          updatedEl.text ?? updatedEl.originalText ?? "",
          updatedEl.fontSize || 20,
          fontFamilyStr,
          updatedEl.lineHeight || 1.25
        );

        const container = el.containerId ? byId.get(el.containerId) : null;
        let nextX = el.x;
        let nextY = el.y;
        let nextW = measured.width;
        let nextH = measured.height;

        if (container && container.type !== "arrow" && container.type !== "line") {
          touchedContainers.add(container.id);
          const pad = 10;
          nextW = Math.min(measured.width, Math.max(20, container.width - pad * 2));
          nextX = container.x + (container.width - nextW) / 2;
          if (el.verticalAlign === "top") nextY = container.y + pad;
          else if (el.verticalAlign === "bottom") nextY = container.y + container.height - nextH - pad;
          else nextY = container.y + (container.height - nextH) / 2;
        } else {
          if (el.textAlign === "center") nextX = el.x + (el.width - nextW) / 2;
          else if (el.textAlign === "right") nextX = el.x + (el.width - nextW);
        }

        return {
          ...updatedEl,
          x: nextX,
          y: nextY,
          width: nextW,
          height: nextH,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
          updated: Date.now(),
        };
      });

      const finalElements =
        touchedContainers.size > 0
          ? nextElements.map((el) =>
              touchedContainers.has(el.id)
                ? {
                    ...el,
                    version: (el.version || 0) + 1,
                    versionNonce: Math.floor(Math.random() * 2147483647),
                    updated: Date.now(),
                  }
                : el
            )
          : nextElements;

      api.updateScene({ elements: finalElements });

      const ta = document.querySelector("textarea.excalidraw-wysiwyg");
      if (ta && targetTextEls[0]) {
        const updatedFirst = finalElements.find((el) => el.id === targetTextEls[0].id);
        if (updatedFirst) {
          ta.style.fontFamily = getElementFontFamilyStr(updatedFirst);
        }
      }

      ensureCjkFontLoaded(fontId, sampleText).then(() => {
        api.refresh?.();
      });
    },
    [api, readOnly]
  );

  // ===== Native Text Box Formatting =====
  const applyTextAction = useCallback(
    (action) => {
      if (readOnly) return;
      if (action.type !== "clear" && action.kind !== "normal" && !nativeMd) {
        onEnsureNativeMd?.();
      }

      const liveEd = globalThis.__EXCALIDRAW_LIVE_EDITOR__;
      if (liveEd && nativeMd) {
        liveEd.applyAction(action);
        requestAnimationFrame(refreshActiveState);
        return;
      }

      const ta = document.querySelector("textarea.excalidraw-wysiwyg");
      if (ta) {
        const start =
          document.activeElement === ta
            ? ta.selectionStart ?? lastSelRef.current.start
            : lastSelRef.current.start;
        const end =
          document.activeElement === ta
            ? ta.selectionEnd ?? lastSelRef.current.end
            : lastSelRef.current.end;
        const clampedStart = Math.max(0, Math.min(start, ta.value.length));
        const clampedEnd = Math.max(clampedStart, Math.min(end, ta.value.length));

        let res;
        if (action.type === "insert-codeblock") {
          const tpl = BLANK_CODE_BLOCK;
          const before = ta.value.slice(0, clampedStart);
          const after = ta.value.slice(clampedEnd);
          const prefixNl = before && !before.endsWith("\n") ? "\n" : "";
          const suffixNl = after && !after.startsWith("\n") ? "\n" : "";
          const inserted = `${prefixNl}${tpl}${suffixNl}`;
          const caret = clampedStart + prefixNl.length + "```javascript\n".length;
          res = {
            text: before + inserted + after,
            start: caret,
            end: caret,
          };
        } else if (action.type === "insert-md-table") {
          const tpl = BLANK_MD_TABLE;
          const before = ta.value.slice(0, clampedStart);
          const after = ta.value.slice(clampedEnd);
          const prefixNl = before && !before.endsWith("\n") ? "\n" : "";
          const suffixNl = after && !after.startsWith("\n") ? "\n" : "";
          const inserted = `${prefixNl}${tpl}${suffixNl}`;
          res = {
            text: before + inserted + after,
            start: clampedStart + prefixNl.length + 2,
            end: clampedStart + prefixNl.length + 2,
          };
        } else if (action.type === "md-table-add-row") {
          const next = appendMarkdownTableRow(ta.value);
          res = { text: next, start: next.length, end: next.length };
        } else if (action.type === "md-table-add-col") {
          const next = appendMarkdownTableCol(ta.value);
          res = { text: next, start: next.length, end: next.length };
        } else if (action.type === "block") {
          res = applyBlockFormat(ta.value, clampedStart, clampedEnd, action.kind, {
            force: Boolean(action.force),
          });
        } else if (action.type === "inline") {
          res = applyInlineFormat(ta.value, clampedStart, clampedEnd, action.kind);
        } else if (action.type === "color") {
          res = applyInlineColor(ta.value, clampedStart, clampedEnd, action.color);
        } else if (action.type === "highlight") {
          res = applyInlineHighlight(ta.value, clampedStart, clampedEnd, action.color);
        } else if (action.type === "clear") {
          res = clearMarkdownFormatting(ta.value, clampedStart, clampedEnd);
        } else {
          return;
        }

        ta.value = res.text;
        lastSelRef.current = { start: res.start, end: res.end };
        ta.focus();
        ta.setSelectionRange(res.start, res.end);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        requestAnimationFrame(() => {
          if (document.contains(ta)) {
            ta.focus();
            ta.setSelectionRange(res.start, res.end);
            refreshActiveState();
          }
        });
        setActive(detectActiveFormats(res.text, res.start, res.end));
        return;
      }

      if (!api) return;
      const targetTextEls = getTargetTextElements(api);
      if (targetTextEls.length === 0) return;

      const targetIds = new Set(targetTextEls.map((el) => el.id));
      const allElements = api.getSceneElementsIncludingDeleted();
      const byId = new Map(allElements.map((el) => [el.id, el]));
      const touchedContainers = new Set();
      let changed = false;

      const nextElements = allElements.map((el) => {
        if (!targetIds.has(el.id) || el.isDeleted) return el;
        const currentRaw = el.originalText ?? el.text ?? "";
        let nextRaw;
        if (action.type === "insert-codeblock") {
          nextRaw = currentRaw.trim()
            ? `${currentRaw}\n${BLANK_CODE_BLOCK}`
            : BLANK_CODE_BLOCK;
        } else if (action.type === "insert-md-table") {
          nextRaw = currentRaw.trim()
            ? `${currentRaw}\n${BLANK_MD_TABLE}`
            : BLANK_MD_TABLE;
        } else if (action.type === "md-table-add-row") {
          nextRaw = appendMarkdownTableRow(currentRaw);
        } else if (action.type === "md-table-add-col") {
          nextRaw = appendMarkdownTableCol(currentRaw);
        } else {
          nextRaw = applyFormatToWholeText(currentRaw, action);
        }
        if (nextRaw === currentRaw) return el;

        changed = true;
        const fontFamilyStr = getElementFontFamilyStr(el);
        const measured = measureNativeTextBox(
          nextRaw,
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
          touchedContainers.add(container.id);
          const pad = 10;
          nextW = Math.min(measured.width, Math.max(20, container.width - pad * 2));
          nextX = container.x + (container.width - nextW) / 2;
          if (el.verticalAlign === "top") nextY = container.y + pad;
          else if (el.verticalAlign === "bottom") nextY = container.y + container.height - nextH - pad;
          else nextY = container.y + (container.height - nextH) / 2;
        } else {
          if (el.textAlign === "center") nextX = el.x + (el.width - nextW) / 2;
          else if (el.textAlign === "right") nextX = el.x + (el.width - nextW);
        }

        return {
          ...el,
          text: nextRaw,
          originalText: nextRaw,
          x: nextX,
          y: nextY,
          width: nextW,
          height: nextH,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2147483647),
          updated: Date.now(),
        };
      });

      if (!changed) return;

      const finalElements =
        touchedContainers.size > 0
          ? nextElements.map((el) =>
              touchedContainers.has(el.id)
                ? {
                    ...el,
                    version: (el.version || 0) + 1,
                    versionNonce: Math.floor(Math.random() * 2147483647),
                    updated: Date.now(),
                  }
                : el
            )
          : nextElements;

      api.updateScene({ elements: finalElements });
      refreshActiveState();
      requestAnimationFrame(refreshActiveState);
    },
    [api, nativeMd, onEnsureNativeMd, readOnly, refreshActiveState]
  );

  const toggleNativeMdTableOuterBorder = useCallback(() => {
    if (readOnly || !api) return;
    const targetTextEls = getTargetTextElements(api);
    if (targetTextEls.length === 0) return;
    const nextOuter = targetTextEls[0].customData?.tableOuterBorder === false;
    const targetIds = new Set(targetTextEls.map((el) => el.id));
    const allElements = api.getSceneElementsIncludingDeleted();
    const nextElements = allElements.map((el) => {
      if (!targetIds.has(el.id) || el.isDeleted) return el;
      return {
        ...el,
        customData: { ...(el.customData || {}), tableOuterBorder: nextOuter },
        version: (el.version || 0) + 1,
        versionNonce: Math.floor(Math.random() * 2147483647),
        updated: Date.now(),
      };
    });
    api.updateScene({ elements: nextElements });
    api.refresh?.();
    globalThis.__EXCALIDRAW_LIVE_EDITOR__?.setTableOuterBorder?.(nextOuter);
    setMdTableState((prev) => ({ ...prev, outerBorder: nextOuter }));
    requestAnimationFrame(refreshActiveState);
  }, [api, readOnly, refreshActiveState]);

  // ===== Table Panel Actions (act on selected Table Card & its active range) =====
  const activeTable = selectedTableEl
    ? normalizeTableData(selectedTableEl.customData?.table)
    : null;
  const currentRange =
    activeTable && tableSel?.elementId === selectedTableEl?.id && tableSel?.range
      ? expandSelectionForMerges(activeTable, tableSel.range)
      : activeTable
        ? { r1: 0, c1: 0, r2: 0, c2: 0 }
        : null;

  const commitTable = useCallback(
    (nextTable, nextRange) => {
      if (!selectedTableEl || !onUpdateTable) return;
      onUpdateTable(selectedTableEl.id, nextTable);
      if (nextRange !== undefined) {
        setTableSelection({
          elementId: selectedTableEl.id,
          range: nextRange,
          editingCell: null,
        });
      }
      refreshActiveState();
      requestAnimationFrame(refreshActiveState);
    },
    [selectedTableEl, onUpdateTable, refreshActiveState]
  );

  const patchSelectedTableCells = useCallback(
    (patchOrFn) => {
      if (!activeTable || !currentRange) return;
      const nextRows = activeTable.rows.map((row, ri) =>
        row.map((cell, ci) => {
          if (
            ri >= currentRange.r1 &&
            ri <= currentRange.r2 &&
            ci >= currentRange.c1 &&
            ci <= currentRange.c2 &&
            !cell.mergedInto
          ) {
            const patch =
              typeof patchOrFn === "function" ? patchOrFn(cell) : patchOrFn;
            return { ...cell, ...patch };
          }
          return cell;
        })
      );
      commitTable({ ...activeTable, rows: nextRows });
    },
    [activeTable, currentRange, commitTable]
  );

  const applyTableCellMarkdown = useCallback(
    (action) => {
      if (!activeTable || !currentRange) return;

      // If user is actively editing a live WYSIWYG table cell, apply directly to its DOM selection!
      const liveCell = globalThis.__EXCALIDRAW_LIVE_CELL_EDITOR__;
      if (liveCell && tableSel?.editingCell) {
        liveCell.applyAction(action);
        return;
      }

      // Fallback for raw textarea if present
      const cellTa = document.querySelector("textarea.tbl-cell-editor");
      if (cellTa && tableSel?.editingCell) {
        const s = cellTa.selectionStart ?? 0;
        const e = cellTa.selectionEnd ?? s;
        let res;
        if (action.type === "inline") res = applyInlineFormat(cellTa.value, s, e, action.kind);
        else if (action.type === "color") res = applyInlineColor(cellTa.value, s, e, action.color);
        else if (action.type === "highlight") res = applyInlineHighlight(cellTa.value, s, e, action.color);
        else if (action.type === "clear") res = clearMarkdownFormatting(cellTa.value, s, e);
        else if (action.type === "block") res = applyBlockFormat(cellTa.value, s, e, action.kind);
        if (!res) return;

        const { r, c } = tableSel.editingCell;
        const nextRows = activeTable.rows.map((row, ri) =>
          ri !== r
            ? row
            : row.map((cell, ci) => (ci !== c ? cell : { ...cell, text: res.text }))
        );
        commitTable({ ...activeTable, rows: nextRows });
        requestAnimationFrame(() => {
          const curTa = document.querySelector("textarea.tbl-cell-editor");
          if (curTa) {
            curTa.focus();
            curTa.setSelectionRange(res.start, res.end);
          }
        });
        return;
      }

      // Otherwise apply to all selected anchor cells' text
      patchSelectedTableCells((cell) => ({
        text: applyFormatToWholeText(cell.text, action),
      }));
    },
    [activeTable, currentRange, tableSel, commitTable, patchSelectedTableCells]
  );

  // Rich-text keyboard shortcuts inside native Excalidraw wysiwyg textarea
  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (e) => {
      const ta = document.activeElement;
      if (
        !(ta instanceof HTMLTextAreaElement) ||
        !ta.classList.contains("excalidraw-wysiwyg")
      ) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (!e.shiftKey && key === "b") {
        e.preventDefault();
        e.stopPropagation();
        applyTextAction({ type: "inline", kind: "bold" });
      } else if (!e.shiftKey && key === "i") {
        e.preventDefault();
        e.stopPropagation();
        applyTextAction({ type: "inline", kind: "italic" });
      } else if (!e.shiftKey && key === "e") {
        e.preventDefault();
        e.stopPropagation();
        applyTextAction({ type: "inline", kind: "code" });
      } else if (e.shiftKey && key === "x") {
        e.preventDefault();
        e.stopPropagation();
        applyTextAction({ type: "inline", kind: "strike" });
      } else if (e.shiftKey && key === "h") {
        e.preventDefault();
        e.stopPropagation();
        applyTextAction({ type: "highlight", color: "yellow" });
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [readOnly, applyTextAction]);

  if (readOnly) return null;

  const preventBlur = (e) => {
    e.preventDefault();
  };

  const currentCjkObj = getCjkFontById(activeCjkFont);
  const standardFonts = CJK_FONTS.filter((f) => f.group === "standard");
  const handwritingFonts = CJK_FONTS.filter((f) => f.group === "handwriting");
  const isDarkTheme = api?.getAppState()?.theme === "dark";

  const canMerge = activeTable && currentRange ? canMergeRange(activeTable, currentRange) : false;
  const canSplit = activeTable && currentRange ? canSplitRange(activeTable, currentRange) : false;
  const anchorCell =
    activeTable && currentRange
      ? activeTable.rows[currentRange.r1]?.[currentRange.c1]
      : null;
  const activeColAlign =
    activeTable && currentRange
      ? activeTable.colAligns[currentRange.c1] || "left"
      : "left";

  const activeTextColorObj =
    TEXT_COLOR_PALETTE.find((c) => c.id === active.color) || null;
  const activeHighlightObj =
    HIGHLIGHT_COLOR_PALETTE.find((c) => c.id === active.highlight) || null;
  const activeHeadingLabel =
    active.block === "h1"
      ? "H1"
      : active.block === "h2"
        ? "H2"
        : active.block === "h3"
          ? "H3"
          : "H";
  const isHeadingActive =
    active.block === "h1" || active.block === "h2" || active.block === "h3";

  return (
    <>
      {/* 0. Real-time WYSIWYG Markdown & Table Editor overlaying Excalidraw's wysiwyg textarea */}
      <LiveMarkdownEditor
        api={api}
        nativeMd={nativeMd}
        readOnly={readOnly}
        langCode={langCode}
        onFormatsChange={(fmts, md) => {
          setActive(fmts);
          setMdTableState((prev) => ({
            ...prev,
            hasTable: hasMarkdownTable(md),
          }));
        }}
      />

      {/* 1. Compact Chinese font toggle button fused right inside Excalidraw's native Font row */}
      {cjkBtnHostEl &&
        createPortal(
          <button
            type="button"
            data-md-popover-trigger="cjk"
            className={`properties-trigger md-cjk-inline-btn ${
              openPopover?.kind === "cjk" ? "active" : ""
            } ${activeCjkFont !== "lxgw-wenkai" ? "has-custom" : ""}`}
            title={
              isZh
                ? `中文字体：${currentCjkObj.zh}（点击切换，与英文字体独立）`
                : `Chinese font: ${currentCjkObj.en} (independent from Latin font)`
            }
            aria-label={isZh ? "切换中文字体" : "Switch Chinese font"}
            aria-expanded={openPopover?.kind === "cjk"}
            onMouseDown={preventBlur}
            onClick={(e) => togglePopover("cjk", e.currentTarget)}
          >
            <span>中</span>
          </button>,
          cjkBtnHostEl
        )}

      {/* Mobile sheet backdrop for floating popovers */}
      {openPopover?.isMobile &&
        createPortal(
          <div
            className="md-pop-mobile-backdrop"
            aria-hidden="true"
            onClick={() => setOpenPopover(null)}
          />,
          document.body
        )}

      {/* Floating Popovers (anchored beside left panel on desktop, bottom sheet on mobile) */}
      {openPopover?.kind === "cjk" &&
        createPortal(
          <div
            ref={popoverRef}
            className={`Island properties-content md-panel-popover md-cjk-popover ${
              isDarkTheme ? "is-dark" : ""
            } ${openPopover.isMobile ? "is-mobile-sheet" : ""}`}
            style={
              openPopover.isMobile
                ? undefined
                : { top: `${openPopover.top}px`, left: `${openPopover.left}px` }
            }
            role="listbox"
            aria-label={isZh ? "选择中文字体" : "Choose Chinese font"}
            onMouseDown={preventBlur}
          >
            <div className="md-pop-head">
              <span>{isZh ? "中文字体" : "Chinese font"}</span>
              <span className="md-pop-sub">
                {isZh ? "与英文字体独立" : "Independent CJK"}
              </span>
            </div>

            <div className="md-cjk-pop-scroll">
              <div className="md-cjk-group-label">
                {isZh ? "常用中文字体" : "Standard"}
              </div>
              {standardFonts.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="option"
                  aria-selected={activeCjkFont === f.id}
                  className={`md-cjk-option ${activeCjkFont === f.id ? "active" : ""}`}
                  onMouseDown={preventBlur}
                  onClick={() => {
                    applyCjkFont(f.id);
                    setOpenPopover(null);
                  }}
                >
                  <span className="md-cjk-opt-name" style={{ fontFamily: f.stack }}>
                    {isZh ? f.zh : f.en}
                  </span>
                  <span className="md-cjk-opt-tag">
                    {isZh ? f.tagZh : f.tagEn}
                  </span>
                </button>
              ))}

              <div className="md-cjk-group-label">
                {isZh ? "中文手写体" : "Handwriting"}
              </div>
              {handwritingFonts.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="option"
                  aria-selected={activeCjkFont === f.id}
                  className={`md-cjk-option ${activeCjkFont === f.id ? "active" : ""}`}
                  onMouseDown={preventBlur}
                  onClick={() => {
                    applyCjkFont(f.id);
                    setOpenPopover(null);
                  }}
                >
                  <span className="md-cjk-opt-name" style={{ fontFamily: f.stack }}>
                    {isZh ? f.zh : f.en}
                  </span>
                  <span className="md-cjk-opt-tag">
                    {isZh ? f.tagZh : f.tagEn}
                  </span>
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}

      {openPopover?.kind === "heading" &&
        createPortal(
          <div
            ref={popoverRef}
            className={`Island properties-content md-panel-popover md-heading-popover ${
              isDarkTheme ? "is-dark" : ""
            } ${openPopover.isMobile ? "is-mobile-sheet" : ""}`}
            style={
              openPopover.isMobile
                ? undefined
                : { top: `${openPopover.top}px`, left: `${openPopover.left}px` }
            }
            role="menu"
            aria-label={isZh ? "选择标题级别" : "Choose heading level"}
            onMouseDown={preventBlur}
          >
            <div className="md-pop-head">
              <span>{isZh ? "段落层级" : "Text level"}</span>
            </div>
            <div className="md-heading-list">
              {[
                { id: "normal", badge: "T", zh: "正文", en: "Body", cls: "is-body" },
                { id: "h1", badge: "H1", zh: "一级标题", en: "Heading 1", cls: "is-h1" },
                { id: "h2", badge: "H2", zh: "二级标题", en: "Heading 2", cls: "is-h2" },
                { id: "h3", badge: "H3", zh: "三级标题", en: "Heading 3", cls: "is-h3" },
              ].map((item) => {
                const isSelected =
                  item.id === "normal" ? !isHeadingActive : active.block === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className={`md-heading-opt ${isSelected ? "active" : ""}`}
                    onMouseDown={preventBlur}
                    onClick={() => {
                      applyTextAction({
                        type: "block",
                        kind: item.id,
                        force: true,
                      });
                      setOpenPopover(null);
                    }}
                  >
                    <span className="md-heading-badge">{item.badge}</span>
                    <span className={`md-heading-label ${item.cls}`}>
                      {isZh ? item.zh : item.en}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}

      {openPopover?.kind === "color" &&
        createPortal(
          <div
            ref={popoverRef}
            className={`Island properties-content md-panel-popover md-swatch-popover ${
              isDarkTheme ? "is-dark" : ""
            } ${openPopover.isMobile ? "is-mobile-sheet" : ""}`}
            style={
              openPopover.isMobile
                ? undefined
                : { top: `${openPopover.top}px`, left: `${openPopover.left}px` }
            }
            role="dialog"
            aria-label={isZh ? "局部字色" : "Inline text color"}
            onMouseDown={preventBlur}
          >
            <div className="md-pop-head">
              <span>{isZh ? "局部字色" : "Inline text color"}</span>
              <span className="md-pop-sub">
                {isZh ? "拖选文字可局部改色" : "Select text to tint"}
              </span>
            </div>
            <div className="md-pop-swatch-bar">
              <div className="md-pop-swatches">
                {TEXT_COLOR_PALETTE.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`md-swatch ${active.color === c.id ? "active" : ""}`}
                    style={{ "--swatch-color": c.hex }}
                    title={isZh ? `局部${c.zh}色` : `${c.en} text`}
                    aria-label={isZh ? `局部${c.zh}色` : `${c.en} text`}
                    onMouseDown={preventBlur}
                    onClick={() => applyTextAction({ type: "color", color: c.id })}
                  />
                ))}
              </div>
              <span className="md-pop-swatch-sep" aria-hidden="true" />
              <button
                type="button"
                className={`md-swatch md-swatch-clear ${!active.color ? "is-default" : ""}`}
                title={isZh ? "清除局部字色" : "Clear text color"}
                aria-label={isZh ? "清除局部字色" : "Clear text color"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "color", color: null })}
              >
                <IconClearSwatch />
              </button>
            </div>
          </div>,
          document.body
        )}

      {openPopover?.kind === "highlight" &&
        createPortal(
          <div
            ref={popoverRef}
            className={`Island properties-content md-panel-popover md-swatch-popover ${
              isDarkTheme ? "is-dark" : ""
            } ${openPopover.isMobile ? "is-mobile-sheet" : ""}`}
            style={
              openPopover.isMobile
                ? undefined
                : { top: `${openPopover.top}px`, left: `${openPopover.left}px` }
            }
            role="dialog"
            aria-label={isZh ? "局部高亮" : "Inline highlight"}
            onMouseDown={preventBlur}
          >
            <div className="md-pop-head">
              <span>{isZh ? "局部高亮" : "Inline highlight"}</span>
              <span className="md-pop-sub">
                {isZh ? "拖选文字可局部高亮" : "Select text to mark"}
              </span>
            </div>
            <div className="md-pop-swatch-bar">
              <div className="md-pop-swatches">
                {HIGHLIGHT_COLOR_PALETTE.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`md-swatch md-swatch-hl ${active.highlight === c.id ? "active" : ""}`}
                    style={{ "--swatch-color": c.swatch }}
                    title={isZh ? c.zh : c.en}
                    aria-label={isZh ? c.zh : c.en}
                    onMouseDown={preventBlur}
                    onClick={() => applyTextAction({ type: "highlight", color: c.id })}
                  />
                ))}
              </div>
              <span className="md-pop-swatch-sep" aria-hidden="true" />
              <button
                type="button"
                className={`md-swatch md-swatch-clear ${!active.highlight ? "is-default" : ""}`}
                title={isZh ? "清除局部高亮" : "Clear highlight"}
                aria-label={isZh ? "清除局部高亮" : "Clear highlight"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "highlight", color: null })}
              >
                <IconClearSwatch />
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* 2. Native Text Box Markdown & Rich-Text Controls */}
      {styleHostEl &&
        createPortal(
          <fieldset className="md-style-panel">
            <div className="md-section-head">
              <span className="md-section-title">
                {isZh ? "文本样式" : "Text style"}
              </span>
              <button
                type="button"
                className={`md-style-switch ${nativeMd ? "active" : ""}`}
                title={
                  isZh
                    ? "开关原生文字 Markdown / 富文本渲染"
                    : "Toggle native Markdown / rich text rendering"
                }
                aria-pressed={nativeMd}
                onMouseDown={preventBlur}
                onClick={onToggleNativeMd}
              >
                <span className="md-style-switch-dot" />
                <span>MD</span>
              </button>
            </div>

            {/* Row 1: Block formats (5 crisp 32px native-style icon buttons) */}
            <div className="md-style-btn-grid cols-5">
              <button
                type="button"
                data-md-popover-trigger="heading"
                className={`md-style-btn md-heading-trigger ${
                  isHeadingActive || openPopover?.kind === "heading" ? "active" : ""
                }`}
                title={isZh ? "标题级别 (正文 / H1 / H2 / H3)" : "Heading level (Body / H1 / H2 / H3)"}
                aria-label={isZh ? "标题级别" : "Heading level"}
                aria-expanded={openPopover?.kind === "heading"}
                onMouseDown={preventBlur}
                onClick={(e) => togglePopover("heading", e.currentTarget)}
              >
                <span className="md-heading-trigger-text">{activeHeadingLabel}</span>
                <span className="md-trigger-caret" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.block === "bullet" ? "active" : ""}`}
                title={isZh ? "无序列表 (- ) · Tab 缩进" : "Bullet list (- ) · Tab to indent"}
                aria-label={isZh ? "无序列表" : "Bullet list"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "block", kind: "bullet" })}
              >
                <IconBulletList />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.block === "ordered" ? "active" : ""}`}
                title={isZh ? "有序列表 (1. ) · Tab 缩进" : "Ordered list (1. ) · Tab to indent"}
                aria-label={isZh ? "有序列表" : "Ordered list"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "block", kind: "ordered" })}
              >
                <IconOrderedList />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.block === "task" ? "active" : ""}`}
                title={isZh ? "待办清单 (- [ ] ) · Tab 缩进" : "Checklist (- [ ] ) · Tab to indent"}
                aria-label={isZh ? "待办清单" : "Checklist"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "block", kind: "task" })}
              >
                <IconTaskList />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.block === "quote" ? "active" : ""}`}
                title={isZh ? "引用 (> )" : "Quote (> )"}
                aria-label={isZh ? "引用" : "Quote"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "block", kind: "quote" })}
              >
                <IconQuote />
              </button>
            </div>

            {/* Row 2: Inline formats (5 crisp 32px native-style icon buttons) */}
            <div className="md-style-btn-grid cols-5">
              <button
                type="button"
                className={`md-style-btn ${active.bold ? "active" : ""}`}
                title={isZh ? "加粗 **文字** (Ctrl+B)" : "Bold **text** (Ctrl+B)"}
                aria-label={isZh ? "加粗" : "Bold"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "inline", kind: "bold" })}
              >
                <IconBold />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.italic ? "active" : ""}`}
                title={isZh ? "斜体 *文字* (Ctrl+I)" : "Italic *text* (Ctrl+I)"}
                aria-label={isZh ? "斜体" : "Italic"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "inline", kind: "italic" })}
              >
                <IconItalic />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.strike ? "active" : ""}`}
                title={
                  isZh
                    ? "删除线 ~~文字~~ (Ctrl+Shift+X)"
                    : "Strikethrough ~~text~~ (Ctrl+Shift+X)"
                }
                aria-label={isZh ? "删除线" : "Strikethrough"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "inline", kind: "strike" })}
              >
                <IconStrike />
              </button>
              <button
                type="button"
                className={`md-style-btn ${active.code ? "active" : ""}`}
                title={isZh ? "行内代码 `code` (Ctrl+E)" : "Inline code `code` (Ctrl+E)"}
                aria-label={isZh ? "行内代码" : "Inline code"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "inline", kind: "code" })}
              >
                <IconInlineCode />
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "清除富文本格式" : "Clear formatting"}
                aria-label={isZh ? "清除格式" : "Clear formatting"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "clear" })}
              >
                <IconClearFormat />
              </button>
            </div>

            {/* Row 3: Inline text color & highlight triggers (open compact native-style popovers) */}
            <div className="md-tbl-grid-2">
              <button
                type="button"
                data-md-popover-trigger="color"
                className={`md-style-btn md-style-btn-wide ${
                  activeTextColorObj || openPopover?.kind === "color" ? "active" : ""
                }`}
                title={
                  isZh
                    ? "局部字色（拖选文字可单独改色）"
                    : "Inline text color (select text to tint)"
                }
                aria-expanded={openPopover?.kind === "color"}
                onMouseDown={preventBlur}
                onClick={(e) => togglePopover("color", e.currentTarget)}
              >
                <span className="md-color-glyph">
                  <span className="md-color-glyph-letter">A</span>
                  <span
                    className="md-color-glyph-bar"
                    style={{
                      background: activeTextColorObj?.hex || "var(--color-primary, #6965db)",
                    }}
                  />
                </span>
                <span>{isZh ? "字色" : "Color"}</span>
              </button>
              <button
                type="button"
                data-md-popover-trigger="highlight"
                className={`md-style-btn md-style-btn-wide ${
                  activeHighlightObj || openPopover?.kind === "highlight" ? "active" : ""
                }`}
                title={
                  isZh
                    ? "局部高亮 (Ctrl+Shift+H · 拖选文字可单独高亮)"
                    : "Inline highlight (Ctrl+Shift+H)"
                }
                aria-expanded={openPopover?.kind === "highlight"}
                onMouseDown={preventBlur}
                onClick={(e) => togglePopover("highlight", e.currentTarget)}
              >
                <span className="md-color-glyph">
                  <IconHighlighter />
                  <span
                    className="md-color-glyph-bar"
                    style={{
                      background: activeHighlightObj?.swatch || "#ffe066",
                    }}
                  />
                </span>
                <span>{isZh ? "高亮" : "Mark"}</span>
              </button>
            </div>

            {/* Row 4: Insert structured blocks */}
            <div className="md-tbl-grid-2">
              <button
                type="button"
                className="md-style-btn md-style-btn-wide"
                title={isZh ? "插入 Markdown 表格" : "Insert Markdown table"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "insert-md-table" })}
              >
                <IconTable />
                <span>{isZh ? "表格" : "Table"}</span>
              </button>
              <button
                type="button"
                className="md-style-btn md-style-btn-wide"
                title={isZh ? "插入语法高亮代码块 (```)" : "Insert syntax-highlighted code block (```)"}
                onMouseDown={preventBlur}
                onClick={() => applyTextAction({ type: "insert-codeblock" })}
              >
                <IconCodeBlock />
                <span>{isZh ? "代码块" : "Code"}</span>
              </button>
            </div>

            {mdTableState.hasTable && (
              <div className="md-tbl-grid-3 md-inline-table-bar">
                <button
                  type="button"
                  className={`md-style-btn ${mdTableState.outerBorder ? "active" : ""}`}
                  title={
                    isZh
                      ? "显示或隐藏表格最外圈边框线"
                      : "Show or hide outer table border"
                  }
                  onMouseDown={preventBlur}
                  onClick={toggleNativeMdTableOuterBorder}
                >
                  {isZh ? "外框" : "Border"}
                </button>
                <button
                  type="button"
                  className="md-style-btn"
                  title={isZh ? "表格底部加一行" : "Add row to table"}
                  onMouseDown={preventBlur}
                  onClick={() => applyTextAction({ type: "md-table-add-row" })}
                >
                  {isZh ? "+行" : "+Row"}
                </button>
                <button
                  type="button"
                  className="md-style-btn"
                  title={isZh ? "表格右侧加一列" : "Add column to table"}
                  onMouseDown={preventBlur}
                  onClick={() => applyTextAction({ type: "md-table-add-col" })}
                >
                  {isZh ? "+列" : "+Col"}
                </button>
              </div>
            )}
          </fieldset>,
          styleHostEl
        )}

      {/* 3. Left-Panel Table Structure, Merge/Split & Cell Styling (replaces bulky card toolbar!) */}
      {tableHostEl &&
        activeTable &&
        currentRange &&
        createPortal(
          <fieldset className="md-style-panel md-table-panel">
            <div className="md-section-head">
              <span className="md-section-title">
                {isZh ? "交互表格" : "Interactive table"}
                <small className="md-tbl-dim">
                  {activeTable.rows.length}×{activeTable.colWidths.length}
                </small>
              </span>
              <button
                type="button"
                className={`md-style-switch ${copiedTableMd ? "active" : ""}`}
                title={isZh ? "复制为 Markdown 表格" : "Copy as Markdown table"}
                onMouseDown={preventBlur}
                onClick={async () => {
                  const md = tableToMarkdown(activeTable);
                  try {
                    await navigator.clipboard.writeText(md);
                  } catch {}
                  setCopiedTableMd(true);
                  setTimeout(() => setCopiedTableMd(false), 1600);
                }}
              >
                <span>{copiedTableMd ? (isZh ? "已复制" : "Copied") : "MD"}</span>
              </button>
            </div>

            {/* Row / Column Structure */}
            <div className="md-tbl-grid-4">
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "在下方插入行" : "Insert row below"}
                onMouseDown={preventBlur}
                onClick={() => {
                  const next = insertRowAt(activeTable, currentRange.r2 + 1);
                  commitTable(next, {
                    r1: currentRange.r2 + 1,
                    c1: currentRange.c1,
                    r2: currentRange.r2 + 1,
                    c2: currentRange.c1,
                  });
                }}
              >
                {isZh ? "+行" : "+Row"}
              </button>
              <button
                type="button"
                className="md-style-btn md-btn-danger"
                disabled={activeTable.rows.length <= 1}
                title={isZh ? "删除当前行" : "Delete current row"}
                onMouseDown={preventBlur}
                onClick={() => {
                  const next = deleteRowAt(activeTable, currentRange.r1);
                  const r = Math.min(currentRange.r1, next.rows.length - 1);
                  commitTable(next, { r1: r, c1: currentRange.c1, r2: r, c2: currentRange.c1 });
                }}
              >
                {isZh ? "-行" : "-Row"}
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "在右侧插入列" : "Insert column right"}
                onMouseDown={preventBlur}
                onClick={() => {
                  const colIdx = currentRange.c2 + 1;
                  const next = insertColAt(activeTable, colIdx, "");
                  commitTable(next, {
                    r1: currentRange.r1,
                    c1: colIdx,
                    r2: currentRange.r1,
                    c2: colIdx,
                  });
                }}
              >
                {isZh ? "+列" : "+Col"}
              </button>
              <button
                type="button"
                className="md-style-btn md-btn-danger"
                disabled={activeTable.colWidths.length <= 1}
                title={isZh ? "删除当前列" : "Delete current column"}
                onMouseDown={preventBlur}
                onClick={() => {
                  const next = deleteColAt(activeTable, currentRange.c1);
                  const c = Math.min(currentRange.c1, next.colWidths.length - 1);
                  commitTable(next, { r1: currentRange.r1, c1: c, r2: currentRange.r1, c2: c });
                }}
              >
                {isZh ? "-列" : "-Col"}
              </button>
            </div>

            {/* Merge / Split Cells (Feishu-style) */}
            <div className="md-tbl-grid-2">
              <button
                type="button"
                className={`md-style-btn ${canMerge ? "md-btn-accent" : ""}`}
                disabled={!canMerge}
                title={
                  isZh
                    ? "合并框选的多个单元格 (Ctrl+Shift+M)"
                    : "Merge selected cells (Ctrl+Shift+M)"
                }
                onMouseDown={preventBlur}
                onClick={() => {
                  const next = mergeCells(activeTable, currentRange);
                  commitTable(next, {
                    r1: currentRange.r1,
                    c1: currentRange.c1,
                    r2: currentRange.r1,
                    c2: currentRange.c1,
                  });
                }}
              >
                {isZh ? "合并单元格" : "Merge"}
              </button>
              <button
                type="button"
                className={`md-style-btn ${canSplit ? "md-btn-accent" : ""}`}
                disabled={!canSplit}
                title={
                  isZh
                    ? "拆分已合并的单元格 (Ctrl+Shift+M)"
                    : "Split merged cell (Ctrl+Shift+M)"
                }
                onMouseDown={preventBlur}
                onClick={() => {
                  const next = splitCells(activeTable, currentRange);
                  commitTable(next, currentRange);
                }}
              >
                {isZh ? "拆分单元格" : "Split"}
              </button>
            </div>

            {/* Outer Border / Header / Stripe */}
            <div className="md-tbl-grid-3">
              <button
                type="button"
                className={`md-style-btn ${activeTable.outerBorder !== false ? "active" : ""}`}
                title={
                  isZh
                    ? "显示或隐藏表格最外圈边框线"
                    : "Show or hide outer table border"
                }
                onMouseDown={preventBlur}
                onClick={() =>
                  commitTable({
                    ...activeTable,
                    outerBorder: activeTable.outerBorder === false,
                  })
                }
              >
                {isZh ? "外框" : "Border"}
              </button>
              <button
                type="button"
                className={`md-style-btn ${activeTable.headerRow ? "active" : ""}`}
                title={isZh ? "首行作为表头" : "Header row"}
                onMouseDown={preventBlur}
                onClick={() =>
                  commitTable({ ...activeTable, headerRow: !activeTable.headerRow })
                }
              >
                {isZh ? "表头" : "Head"}
              </button>
              <button
                type="button"
                className={`md-style-btn ${activeTable.striped ? "active" : ""}`}
                title={isZh ? "隔行斑马纹" : "Striped rows"}
                onMouseDown={preventBlur}
                onClick={() =>
                  commitTable({ ...activeTable, striped: !activeTable.striped })
                }
              >
                {isZh ? "斑马" : "Alt"}
              </button>
            </div>

            {/* Column Alignment */}
            <div className="md-tbl-grid-3">
              {[
                { id: "left", zh: "左对齐", en: "Left", icon: <IconAlignLeft /> },
                { id: "center", zh: "居中", en: "Center", icon: <IconAlignCenter /> },
                { id: "right", zh: "右对齐", en: "Right", icon: <IconAlignRight /> },
              ].map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`md-style-btn ${activeColAlign === a.id ? "active" : ""}`}
                  title={isZh ? `列${a.zh}` : `Align ${a.id}`}
                  aria-label={isZh ? `列${a.zh}` : `Align ${a.id}`}
                  onMouseDown={preventBlur}
                  onClick={() => {
                    const nextAligns = activeTable.colAligns.map((cur, ci) =>
                      ci >= currentRange.c1 && ci <= currentRange.c2 ? a.id : cur
                    );
                    commitTable({ ...activeTable, colAligns: nextAligns });
                  }}
                >
                  {a.icon}
                </button>
              ))}
            </div>

            {/* Table Chinese Font */}
            <button
              type="button"
              data-md-popover-trigger="cjk"
              className="properties-trigger md-cjk-table-trigger"
              onMouseDown={preventBlur}
              onClick={(e) => togglePopover("cjk", e.currentTarget)}
            >
              <span>{isZh ? "中文字体" : "CJK font"}</span>
              <span
                className="md-cjk-table-val"
                style={{ fontFamily: currentCjkObj.stack }}
              >
                {isZh ? currentCjkObj.zh : currentCjkObj.en} ▾
              </span>
            </button>

            {/* Cell Markdown Quick Formatting */}
            <div className="md-style-sublabel">
              {isZh ? "单元格格式" : "Cell format"}
            </div>
            <div className="md-style-btn-grid cols-6">
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "加粗 **文字**" : "Bold"}
                aria-label={isZh ? "加粗" : "Bold"}
                onMouseDown={preventBlur}
                onClick={() => applyTableCellMarkdown({ type: "inline", kind: "bold" })}
              >
                <IconBold />
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "斜体 *文字*" : "Italic"}
                aria-label={isZh ? "斜体" : "Italic"}
                onMouseDown={preventBlur}
                onClick={() => applyTableCellMarkdown({ type: "inline", kind: "italic" })}
              >
                <IconItalic />
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "删除线 ~~文字~~" : "Strikethrough"}
                aria-label={isZh ? "删除线" : "Strikethrough"}
                onMouseDown={preventBlur}
                onClick={() => applyTableCellMarkdown({ type: "inline", kind: "strike" })}
              >
                <IconStrike />
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "行内代码 `code`" : "Code"}
                aria-label={isZh ? "行内代码" : "Code"}
                onMouseDown={preventBlur}
                onClick={() => applyTableCellMarkdown({ type: "inline", kind: "code" })}
              >
                <IconInlineCode />
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "荧光高亮 ==文字==" : "Highlight ==text=="}
                aria-label={isZh ? "荧光高亮" : "Highlight"}
                onMouseDown={preventBlur}
                onClick={() =>
                  applyTableCellMarkdown({ type: "highlight", color: "yellow" })
                }
              >
                <span className="md-color-glyph">
                  <IconHighlighter />
                  <span
                    className="md-color-glyph-bar"
                    style={{ background: "#ffe066" }}
                  />
                </span>
              </button>
              <button
                type="button"
                className="md-style-btn"
                title={isZh ? "待办清单 - [ ]" : "Checklist"}
                aria-label={isZh ? "待办清单" : "Checklist"}
                onMouseDown={preventBlur}
                onClick={() => applyTableCellMarkdown({ type: "block", kind: "task" })}
              >
                <IconTaskList />
              </button>
            </div>

            {/* Cell Fill Color */}
            <div className="md-style-sublabel">
              {isZh ? "单元格底色" : "Cell fill"}
            </div>
            <div className="md-swatch-row md-swatch-row-7">
              {TABLE_CELL_BG_PALETTE.filter((c) => c.id !== null).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`md-swatch ${anchorCell?.bg === c.id ? "active" : ""}`}
                  style={{ "--swatch-color": c.swatch }}
                  title={isZh ? `单元格${c.zh}色底` : `${c.en} fill`}
                  onMouseDown={preventBlur}
                  onClick={() => patchSelectedTableCells({ bg: c.id })}
                />
              ))}
              <button
                type="button"
                className="md-swatch md-swatch-clear"
                title={isZh ? "清除单元格底色" : "Clear fill"}
                onMouseDown={preventBlur}
                onClick={() => patchSelectedTableCells({ bg: null })}
              >
                <IconClearSwatch />
              </button>
            </div>

            {/* Cell Text Color */}
            <div className="md-style-sublabel">
              {isZh ? "单元格字色" : "Cell text"}
            </div>
            <div className="md-swatch-row md-swatch-row-7">
              {TABLE_CELL_TEXT_PALETTE.filter((c) => c.id !== null).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`md-swatch ${anchorCell?.color === c.id ? "active" : ""}`}
                  style={{ "--swatch-color": c.swatch }}
                  title={isZh ? `单元格${c.zh}字` : `${c.en} text`}
                  onMouseDown={preventBlur}
                  onClick={() => patchSelectedTableCells({ color: c.id })}
                />
              ))}
              <button
                type="button"
                className="md-swatch md-swatch-clear"
                title={isZh ? "清除单元格字色" : "Clear text color"}
                onMouseDown={preventBlur}
                onClick={() => patchSelectedTableCells({ color: null })}
              >
                <IconClearSwatch />
              </button>
            </div>
          </fieldset>,
          tableHostEl
        )}

      {/* 3.5 Multi-select Match Width / Height / Size controls */}
      {sizeMatchHostEl &&
        multiBlockCount >= 2 &&
        !readOnly &&
        createPortal(
          <fieldset className="md-style-section md-size-match-section">
            <legend>{isZh ? "尺寸统一" : "Match size"}</legend>
            <div className="md-size-match-row">
              <button
                type="button"
                className="md-size-match-btn"
                title={isZh ? "将选中块统一为最大宽度" : "Match widest block width"}
                onMouseDown={preventBlur}
                onClick={() => applyMatchSize("width")}
              >
                <IconSvg size={13}>
                  <path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3" />
                </IconSvg>
                <span>{isZh ? "等宽" : "Width"}</span>
              </button>
              <button
                type="button"
                className="md-size-match-btn"
                title={isZh ? "将选中块统一为最大高度" : "Match tallest block height"}
                onMouseDown={preventBlur}
                onClick={() => applyMatchSize("height")}
              >
                <IconSvg size={13}>
                  <path d="M12 4v16M9 7l3-3 3 3M9 17l3 3 3-3" />
                </IconSvg>
                <span>{isZh ? "等高" : "Height"}</span>
              </button>
              <button
                type="button"
                className="md-size-match-btn"
                title={isZh ? "将选中块同时统一宽和高" : "Match both width and height"}
                onMouseDown={preventBlur}
                onClick={() => applyMatchSize("both")}
              >
                <IconSvg size={13}>
                  <rect x="4" y="4" width="16" height="16" rx="2" />
                  <path d="M8 12h8M12 8v8" />
                </IconSvg>
                <span>{isZh ? "等尺寸" : "Both"}</span>
              </button>
            </div>
          </fieldset>,
          sizeMatchHostEl
        )}

      {/* 4. Feishu-style bottom '+' & right '+' edge rails for selected Native Markdown Table */}
      {mdTableOverlay &&
        createPortal(
          <>
            <button
              type="button"
              className={`md-tbl-edge-btn is-row ${isDarkTheme ? "is-dark" : ""}`}
              style={{
                left: `${mdTableOverlay.left}px`,
                top: `${mdTableOverlay.top + mdTableOverlay.height + 14}px`,
                width: `${Math.max(44, mdTableOverlay.width)}px`,
              }}
              title={isZh ? "在 Markdown 表格底部添加一行" : "Add row to Markdown table"}
              aria-label={isZh ? "Markdown 表格底部添加行" : "Add row to Markdown table"}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={preventBlur}
              onClick={(e) => {
                e.stopPropagation();
                applyTextAction({ type: "md-table-add-row" });
              }}
            >
              +
            </button>
            <button
              type="button"
              className={`md-tbl-edge-btn is-col ${isDarkTheme ? "is-dark" : ""}`}
              style={{
                left: `${mdTableOverlay.left + mdTableOverlay.width + 14}px`,
                top: `${mdTableOverlay.top}px`,
                height: `${Math.max(36, mdTableOverlay.height)}px`,
              }}
              title={isZh ? "在 Markdown 表格右侧添加一列" : "Add column to Markdown table"}
              aria-label={isZh ? "Markdown 表格右侧添加列" : "Add column to Markdown table"}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={preventBlur}
              onClick={(e) => {
                e.stopPropagation();
                applyTextAction({ type: "md-table-add-col" });
              }}
            >
              +
            </button>
          </>,
          document.body
        )}
    </>
  );
}
