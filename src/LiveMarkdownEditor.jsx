import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { normalizeCodeLang } from "./codeHighlight";
import {
  LIST_BLOCK_KINDS,
  appendColToLiveTable,
  appendRowToLiveTable,
  applyDomRichAction,
  applyLineIndent,
  buildLiveCodeBlockHtml,
  detectActiveDomFormats,
  domToMarkdown,
  focusCodeBlockInput,
  getClosestCellEl,
  getClosestLineEl,
  indentListLines,
  markdownToHtml,
  placeCaretIn,
  readCodeBlockValue,
  renderCodePreHtml,
  renumberOrderedLists,
  setLineBlockType,
  syncOrderedLineAttrs,
  tryLiveMarkdownRule,
} from "./richMarkdownDom";
import {
  LIVE_MARKDOWN_MIME,
  captureHtml,
  captureSelection,
  createEditHistory,
  deleteSelection,
  insertMarkdownAtCaret,
  isEditorBlank,
  restoreSelection,
  serializeSelection,
} from "./liveEditorDom";
import { getElementFontFamilyStr } from "./cjkFonts";
import { renderMarkdownHtml } from "./markdown";
import { measureNativeTextBox } from "./nativeMarkdown";
import { getAutoWrapCap, planAutoWrap } from "./textAutoWrap";

const BOUND_TEXT_PADDING = 5;
// Keep the caret clear of the floating toolbar (top) and zoom controls (bottom)
const CARET_SAFE_INSET = { top: 76, right: 28, bottom: 76, left: 20 };
const TYPING_INPUT_TYPES = new Set([
  "insertText",
  "insertCompositionText",
  "insertFromComposition",
  "deleteContentBackward",
  "deleteContentForward",
]);

function measureElementText(el, text) {
  return measureNativeTextBox(
    text,
    el.fontSize || 20,
    getElementFontFamilyStr(el),
    el.lineHeight || 1.25
  ).width;
}

/** Caret for a click; beside a line counts as that line, above/below the text as none. */
function caretRangeInside(editor, clientX, y) {
  const box = editor.getBoundingClientRect();
  if (y < box.top || y > box.bottom) return null;
  const x = Math.min(Math.max(clientX, box.left + 1), box.right - 1);
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
  const pos = document.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const range = document.createRange();
  range.setStart(pos.offsetNode, pos.offset);
  range.collapse(true);
  return range;
}

/** text/html flavour for rich targets (Docs, Word, Notion) */
function markdownToClipboardHtml(markdown) {
  return renderMarkdownHtml(
    markdown
      .replace(/\{\/?(?:c|color|bg|hl)(?::[^}\n]*)?\}/g, "")
      .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
  );
}

function getEditingElement(api) {
  if (!api) return null;
  const appState = api.getAppState();
  const id = appState?.editingTextElement?.id;
  if (!id) return null;
  const elements = api.getSceneElementsIncludingDeleted();
  return elements.find((el) => el.id === id && !el.isDeleted) || null;
}

function getBoundContainerInnerHorizontal(container, textEl) {
  if (!container) return null;
  const w = Math.abs(container.width || 0);
  if (container.type === "arrow" || container.type === "line") {
    const maxWidth = Math.max(0.7 * w, (textEl?.fontSize || 20) * 11);
    return { kind: "linear", maxWidth };
  }
  if (container.type === "ellipse") {
    const innerLeft =
      container.x + BOUND_TEXT_PADDING + (w / 2) * (1 - Math.SQRT2 / 2);
    const maxWidth = Math.max(
      16,
      Math.round((w / 2) * Math.SQRT2) - BOUND_TEXT_PADDING * 2
    );
    return { kind: "shape", innerLeft, maxWidth };
  }
  if (container.type === "diamond") {
    const innerLeft = container.x + BOUND_TEXT_PADDING + w / 4;
    const maxWidth = Math.max(
      16,
      Math.round(w / 2) - BOUND_TEXT_PADDING * 2
    );
    return { kind: "shape", innerLeft, maxWidth };
  }
  const innerLeft = container.x + BOUND_TEXT_PADDING;
  const maxWidth = Math.max(16, w - BOUND_TEXT_PADDING * 2);
  return { kind: "shape", innerLeft, maxWidth };
}

/** "undo" / "redo" for the platform's shortcut, else null */
function getUndoStep(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  return key === "y" && e.ctrlKey && !e.shiftKey ? "redo" : null;
}

function isCaretAtStartOf(container, range) {
  if (!container || !range || !range.collapsed) return false;
  try {
    const pre = document.createRange();
    pre.setStart(container, 0);
    pre.setEnd(range.startContainer, range.startOffset);
    return pre.toString().replace(/\u200B/g, "").length === 0;
  } catch {
    return false;
  }
}

function splitContainerAtRange(container, range) {
  const afterRange = document.createRange();
  afterRange.setStart(range.endContainer, range.endOffset);
  afterRange.selectNodeContents(container);
  afterRange.setStart(range.endContainer, range.endOffset);
  const frag = afterRange.extractContents();
  if (!container.innerHTML || container.innerHTML === "\u200B") {
    container.innerHTML = "<br>";
  }
  return frag;
}

function makeLineDiv(blockKind, indent = 0, fragment = null, orderNum = 1) {
  const div = document.createElement("div");
  div.className = "md-live-line";
  div.setAttribute("data-block", blockKind);

  let bodyTarget = div;
  if (blockKind === "bullet") {
    div.classList.add("md-live-bullet");
  } else if (blockKind === "ordered") {
    div.classList.add("md-live-ordered");
    syncOrderedLineAttrs(div, Math.max(1, orderNum || 1), indent);
  } else if (blockKind === "quote") {
    div.classList.add("md-live-quote");
  } else if (blockKind === "task") {
    div.classList.add("md-live-task");
    div.setAttribute("data-checked", "0");
    const chk = document.createElement("span");
    chk.className = "md-live-check";
    chk.setAttribute("contenteditable", "false");
    chk.setAttribute("data-md-check", "1");
    chk.setAttribute("role", "checkbox");
    chk.setAttribute("aria-checked", "false");
    const body = document.createElement("span");
    body.className = "md-live-task-body";
    div.appendChild(chk);
    div.appendChild(body);
    bodyTarget = body;
  }

  applyLineIndent(div, LIST_BLOCK_KINDS.has(blockKind) ? indent : 0);

  if (fragment && fragment.childNodes.length > 0) {
    bodyTarget.appendChild(fragment);
  }
  if (!bodyTarget.textContent?.replace(/\u200B/g, "") && !bodyTarget.querySelector("br")) {
    bodyTarget.innerHTML = "<br>";
  }
  return { lineEl: div, caretTarget: bodyTarget };
}

export default function LiveMarkdownEditor({
  api,
  nativeMd,
  readOnly,
  langCode = "zh-CN",
  onFormatsChange,
}) {
  const isZh = langCode === "zh-CN";
  const [taEl, setTaEl] = useState(null);
  const [mirrorStyle, setMirrorStyle] = useState(null);
  const editorRef = useRef(null);
  const rootRef = useRef(null);
  const composingRef = useRef(false);
  const savedRangeRef = useRef(null);
  const savedExpandedRangeRef = useRef(null);
  const tableOuterBorderRef = useRef(true);
  const taRef = useRef(null);
  const hydratedTaRef = useRef(null);
  const suppressEnterUntilRef = useRef(0);
  const placeholderTextRef = useRef(null);
  const historyRef = useRef(null);
  if (historyRef.current === null) historyRef.current = createEditHistory();
  const lastSelectionRef = useRef(null);
  const wrapFloorRef = useRef(0);
  const lastDblClickRef = useRef(null);
  const onFormatsChangeRef = useRef(onFormatsChange);
  onFormatsChangeRef.current = onFormatsChange;
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;
  const apiRef = useRef(api);
  apiRef.current = api;

  // Sync live editor availability flag for Excalidraw wysiwyg hook
  useEffect(() => {
    if (globalThis.__EXCALIDRAW_MD__) {
      globalThis.__EXCALIDRAW_MD__.liveEdit = Boolean(nativeMd && !readOnly);
    }
  }, [nativeMd, readOnly]);

  // Also support Tab / Shift+Tab list indentation in Excalidraw's raw textarea when nativeMd is OFF
  useEffect(() => {
    if (nativeMd || readOnly) return;
    const onRawKeyDown = (e) => {
      if (e.key !== "Tab" || e.isComposing || e.keyCode === 229) return;
      const ta = e.target;
      if (!(ta instanceof HTMLTextAreaElement) || !ta.classList.contains("excalidraw-wysiwyg")) {
        return;
      }
      const val = ta.value || "";
      const selStart = ta.selectionStart ?? 0;
      const selEnd = ta.selectionEnd ?? selStart;
      const blockStart = val.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1;
      const searchFrom = selEnd > selStart && val[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
      const nlAfter = val.indexOf("\n", searchFrom);
      const blockEnd = nlAfter === -1 ? val.length : nlAfter;
      const lines = val.slice(blockStart, blockEnd).split("\n");
      const listRe = /^(\s*)([-*+]|\d+\.)\s/;
      if (!lines.some((l) => listRe.test(l))) return;

      e.preventDefault();
      e.stopPropagation();

      let firstDelta = 0;
      let totalDelta = 0;
      const nextLines = lines.map((line, i) => {
        if (!listRe.test(line)) return line;
        let next = line;
        if (e.shiftKey) {
          if (line.startsWith("  ")) next = line.slice(2);
          else if (line.startsWith("\t") || line.startsWith(" ")) next = line.slice(1);
        } else {
          next = `  ${line}`;
        }
        const d = next.length - line.length;
        if (i === 0) firstDelta = d;
        totalDelta += d;
        return next;
      });
      const nextVal = val.slice(0, blockStart) + nextLines.join("\n") + val.slice(blockEnd);
      ta.value = nextVal;
      const nextStart = Math.max(blockStart, selStart + firstDelta);
      const nextEnd = Math.max(nextStart, selEnd + totalDelta);
      ta.setSelectionRange(nextStart, nextEnd);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    };
    window.addEventListener("keydown", onRawKeyDown, true);
    return () => window.removeEventListener("keydown", onRawKeyDown, true);
  }, [nativeMd, readOnly]);

  // Detect textarea.excalidraw-wysiwyg mount / unmount
  useEffect(() => {
    if (!nativeMd || readOnly) {
      setTaEl(null);
      return;
    }

    const scan = () => {
      const found = document.querySelector("textarea.excalidraw-wysiwyg");
      setTaEl((prev) => (prev === found ? prev : found));
    };

    scan();
    const obs = new MutationObserver(scan);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => {
      obs.disconnect();
    };
  }, [nativeMd, readOnly]);

  const computeMirrorStyle = useCallback((ta) => {
    if (!ta) return null;
    const curApi = apiRef.current;
    const appState = curApi?.getAppState?.();
    const editingEl = getEditingElement(curApi);
    const isBound = Boolean(editingEl?.containerId);
    const container = isBound
      ? (curApi?.getSceneElementsIncludingDeleted?.() || []).find(
          (el) => el && !el.isDeleted && el.id === editingEl.containerId
        ) || null
      : null;
    const st = ta.style;
    const isPlaceholderInk = Boolean(editingEl?.customData?.isPlaceholder);
    const zoom = appState?.zoom?.value || 1;
    const scrollX = appState?.scrollX || 0;
    const isLinearContainer =
      container && (container.type === "arrow" || container.type === "line");
    const angle =
      (!container || isLinearContainer ? editingEl?.angle : container.angle) || 0;
    const isRotated = Math.abs(angle) > 0.001;
    const textAlign = st.textAlign || editingEl?.textAlign || "left";
    const parsedTaW = parseFloat(st.width) || editingEl?.width || 24;
    const isFixedWidthUnbound = !isBound && editingEl?.autoResize === false;

    let left = st.left || "0px";
    const top = st.top || "0px";
    let width = isBound ? st.width : isFixedWidthUnbound ? `${parsedTaW + 2}px` : "auto";
    let minWidth = st.width || "24px";
    let transform = st.transform || "none";
    // Excalidraw's K5 transform assumes default center transform-origin (50% 50%).
    let transformOrigin = st.transformOrigin || "50% 50%";

    if (!isRotated) {
      // Pin top-left at exact viewport coords and scale cleanly without K5 center-offset drift.
      transformOrigin = "top left";
      transform = Math.abs(zoom - 1) < 1e-4 ? "none" : `scale(${zoom})`;

      if (isBound && container) {
        const boxInfo = getBoundContainerInnerHorizontal(container, editingEl);
        if (boxInfo?.kind === "shape") {
          const effectiveW = Math.max(boxInfo.maxWidth, parsedTaW, editingEl?.width || 0);
          left = `${(boxInfo.innerLeft + scrollX) * zoom}px`;
          width = `${effectiveW}px`;
          minWidth = `${effectiveW}px`;
        } else if (boxInfo?.kind === "linear") {
          const effectiveW = Math.max(boxInfo.maxWidth, parsedTaW, editingEl?.width || 0);
          const extra = effectiveW - parsedTaW;
          if (extra > 0.5) {
            const baseLeftPx = parseFloat(st.left) || 0;
            const shift =
              textAlign === "center"
                ? (extra / 2) * zoom
                : textAlign === "right"
                  ? extra * zoom
                  : 0;
            left = `${baseLeftPx - shift}px`;
          }
          width = `${effectiveW}px`;
          minWidth = `${effectiveW}px`;
        }
      }
    }

    const wraps = isBound || isFixedWidthUnbound;
    return {
      left,
      top,
      transform,
      transformOrigin,
      fontFamily: st.fontFamily || undefined,
      fontSize: st.fontSize || "20px",
      lineHeight: st.lineHeight || "1.25",
      textAlign,
      color: isPlaceholderInk ? "#1e1e1e" : st.color || "#1e1e1e",
      opacity: st.opacity || "1",
      filter: st.filter || "var(--theme-filter)",
      minWidth,
      minHeight: st.height || "1.25em",
      width,
      whiteSpace: wraps ? "pre-wrap" : "pre",
      wordBreak: wraps ? "break-word" : "normal",
    };
  }, []);

  // Switch an over-long auto-sizing text box to a fixed, wrapping width
  const applyAutoWrap = useCallback((md) => {
    const curApi = apiRef.current;
    const el = getEditingElement(curApi);
    if (!el) return;
    const appState = curApi.getAppState();
    const cap = Math.max(
      wrapFloorRef.current,
      getAutoWrapCap({
        fontSize: el.fontSize,
        x: el.x,
        scrollX: appState.scrollX,
        zoom: appState.zoom?.value || 1,
        viewportWidth: appState.width,
      })
    );
    const patch = planAutoWrap(el, md, { cap, measure: (t) => measureElementText(el, t) });
    if (!patch) return;
    curApi.updateScene({
      elements: curApi.getSceneElementsIncludingDeleted().map((item) =>
        item.id === el.id
          ? {
              ...item,
              ...patch,
              version: (item.version || 0) + 1,
              versionNonce: Math.floor(Math.random() * 2147483647),
              updated: Date.now(),
            }
          : item
      ),
    });
  }, []);

  const recordHistory = useCallback((key = null) => {
    const editor = editorRef.current;
    if (!editor || hydratedTaRef.current !== taRef.current) return;
    const after = captureSelection(editor);
    historyRef.current.record(captureHtml(editor), lastSelectionRef.current, after, key);
    lastSelectionRef.current = after;
  }, []);

  const syncToTextarea = useCallback(
    ({ historyKey = null, skipHistory = false } = {}) => {
      const ta = taRef.current;
      const editor = editorRef.current;
      // Hard guard: never write to ta.value unless this exact textarea has been hydrated
      if (!ta || !editor || hydratedTaRef.current !== ta) {
        return ta?.value ?? "";
      }
      if (!skipHistory) recordHistory(historyKey);
      const md = domToMarkdown(editor);
      // An emptied starter note goes back to its hint instead of disappearing
      const isBlankStarter = placeholderTextRef.current !== null && isEditorBlank(editor);
      const next = isBlankStarter ? placeholderTextRef.current : md;
      if (ta.value !== next) {
        if (!isBlankStarter) applyAutoWrap(md);
        ta.value = next;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return isBlankStarter ? "" : md;
    },
    [applyAutoWrap, recordHistory]
  );

  // Pan the canvas so the caret stays on screen while typing
  const revealCaret = useCallback(() => {
    // Two frames: the wrapped box is laid out only after Excalidraw re-renders
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const curApi = apiRef.current;
        const editor = editorRef.current;
        const container = editor?.closest(".excalidraw-container") || editor?.closest(".excalidraw");
        const sel = window.getSelection();
        if (!curApi || !container || !sel?.rangeCount) return;
        const range = sel.getRangeAt(0);
        if (!editor.contains(range.endContainer)) return;

        const caret = range.cloneRange();
        caret.collapse(false);
        let rect = caret.getBoundingClientRect();
        if (!rect.height) {
          const host =
            range.endContainer.nodeType === 1
              ? range.endContainer
              : range.endContainer.parentElement;
          const line = getClosestLineEl(host, editor) || getClosestCellEl(host, editor);
          if (!line) return;
          const lineRect = line.getBoundingClientRect();
          rect = { left: lineRect.left, right: lineRect.left, top: lineRect.top, bottom: lineRect.bottom };
        }

        const box = container.getBoundingClientRect();
        const safe = {
          left: box.left + CARET_SAFE_INSET.left,
          right: box.right - CARET_SAFE_INSET.right,
          top: box.top + CARET_SAFE_INSET.top,
          bottom: box.bottom - CARET_SAFE_INSET.bottom,
        };
        const dx = rect.right > safe.right ? safe.right - rect.right : rect.left < safe.left ? safe.left - rect.left : 0;
        const dy = rect.bottom > safe.bottom ? safe.bottom - rect.bottom : rect.top < safe.top ? safe.top - rect.top : 0;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        const { scrollX, scrollY, zoom } = curApi.getAppState();
        const z = zoom?.value || 1;
        curApi.updateScene({
          appState: { scrollX: scrollX + dx / z, scrollY: scrollY + dy / z },
        });
      })
    );
  }, []);

  const commitAndExit = useCallback(() => {
    const ta = taRef.current;
    syncToTextarea();
    if (ta && document.contains(ta)) {
      ta.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    }
  }, [syncToTextarea]);

  const emitFormats = useCallback(() => {
    const editor = editorRef.current;
    const ta = taRef.current;
    if (!editor || hydratedTaRef.current !== ta) return;
    onFormatsChangeRef.current?.(detectActiveDomFormats(editor), domToMarkdown(editor));
  }, []);

  const stepHistory = useCallback(
    (direction) => {
      const editor = editorRef.current;
      if (!editor || hydratedTaRef.current !== taRef.current) return;
      const step = direction === "redo" ? historyRef.current.redo() : historyRef.current.undo();
      if (!step) return;
      editor.innerHTML = step.html;
      restoreSelection(editor, step.sel);
      lastSelectionRef.current = captureSelection(editor);
      syncToTextarea({ skipHistory: true });
      emitFormats();
      revealCaret();
    },
    [syncToTextarea, emitFormats, revealCaret]
  );

  // Remember where the user double-clicked so editing starts at that spot
  useEffect(() => {
    const onDblClick = (e) => {
      if (!e.isTrusted) return;
      lastDblClickRef.current = { x: e.clientX, y: e.clientY, at: performance.now() };
    };
    window.addEventListener("dblclick", onDblClick, true);
    return () => window.removeEventListener("dblclick", onDblClick, true);
  }, []);

  // Synchronously hydrate live DOM right when taEl mounts (zero RAF race, never clears existing text!)
  useLayoutEffect(() => {
    taRef.current = taEl;
    if (!taEl) {
      hydratedTaRef.current = null;
      setMirrorStyle(null);
      if (globalThis.__EXCALIDRAW_LIVE_EDITOR__) {
        globalThis.__EXCALIDRAW_LIVE_EDITOR__ = null;
      }
      return;
    }

    taEl.classList.add("md-live-hidden-ta");
    setMirrorStyle(computeMirrorStyle(taEl));

    const styleObs = new MutationObserver(() => {
      setMirrorStyle(computeMirrorStyle(taEl));
    });
    styleObs.observe(taEl, { attributes: true, attributeFilter: ["style"] });

    const editingEl = getEditingElement(apiRef.current);
    tableOuterBorderRef.current = editingEl?.customData?.tableOuterBorder !== false;

    const editor = editorRef.current;
    if (editor && hydratedTaRef.current !== taEl) {
      // Suppress any residual keypress/beforeinput from pressing Enter on a selected text box to open edit mode
      suppressEnterUntilRef.current = performance.now() + 140;
      const isPlaceholderNote = Boolean(editingEl?.customData?.isPlaceholder);
      const rawInitial = taEl.value ?? editingEl?.originalText ?? editingEl?.text ?? "";
      placeholderTextRef.current = isPlaceholderNote ? rawInitial : null;
      const initialText = isPlaceholderNote ? "" : rawInitial;
      editor.innerHTML = markdownToHtml(initialText, {
        tableOuterBorder: tableOuterBorderRef.current,
        isZh: isZhRef.current,
      });
      hydratedTaRef.current = taEl;

      const singleChild = editor.children.length === 1 ? editor.firstElementChild : null;
      const singleCodeWrap =
        singleChild?.getAttribute("data-md-codeblock") === "1" ? singleChild : null;
      const singleTableCell =
        singleChild?.getAttribute("data-md-table") === "1"
          ? singleChild.querySelector("th, td")
          : null;

      const click = lastDblClickRef.current;
      const clickRange =
        click && performance.now() - click.at < 500
          ? caretRangeInside(editor, click.x, click.y)
          : null;
      const clickedLine = clickRange ? getClosestLineEl(clickRange.startContainer, editor) : null;
      const clickedCell = clickRange ? getClosestCellEl(clickRange.startContainer, editor) : null;

      if (clickedLine || clickedCell) {
        editor.focus({ preventScroll: true });
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(clickRange);
      } else if (singleCodeWrap) {
        focusCodeBlockInput(singleCodeWrap, true);
      } else if (singleTableCell) {
        editor.focus({ preventScroll: true });
        placeCaretIn(singleTableCell, false);
      } else {
        editor.focus({ preventScroll: true });
        const lastLine = editor.querySelector(":scope > .md-live-line:last-of-type");
        const target =
          lastLine?.getAttribute("data-block") === "task"
            ? lastLine.querySelector(".md-live-task-body")
            : lastLine || editor;
        placeCaretIn(target, false);
      }

      // Boxes that are already wider than the limit keep the width the user gave them
      wrapFloorRef.current =
        editingEl?.autoResize && !isPlaceholderNote ? editingEl.width || 0 : 0;
      lastSelectionRef.current = captureSelection(editor);
      historyRef.current.reset(captureHtml(editor), lastSelectionRef.current);
      emitFormats();
    }

    return () => {
      styleObs.disconnect();
      taEl.classList.remove("md-live-hidden-ta");
      hydratedTaRef.current = null;
      if (document.contains(taEl) && !globalThis.__EXCALIDRAW_MD__?.liveEdit) {
        taEl.focus();
      }
    };
  }, [taEl, computeMirrorStyle, emitFormats]);

  // Keep savedRange & last non-collapsed range updated on selectionchange inside editor
  useEffect(() => {
    if (!taEl) return;
    const onSel = () => {
      const editor = editorRef.current;
      if (!editor || hydratedTaRef.current !== taRef.current) return;
      const sel = window.getSelection();
      if (
        sel &&
        sel.rangeCount > 0 &&
        editor.contains(sel.getRangeAt(0).commonAncestorContainer)
      ) {
        const cloned = sel.getRangeAt(0).cloneRange();
        savedRangeRef.current = cloned;
        if (!cloned.collapsed) {
          savedExpandedRangeRef.current = cloned.cloneRange();
        } else if (
          document.activeElement === editor ||
          editor.contains(document.activeElement)
        ) {
          savedExpandedRangeRef.current = null;
        }
        lastSelectionRef.current = captureSelection(editor);
        emitFormats();
      }
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [taEl, emitFormats]);

  // Flush markdown before outside clicks; commit if clicking non-panel chrome
  useEffect(() => {
    if (!taEl) return;
    const onPointerDownCapture = (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (rootRef.current?.contains(target)) return;

      if (
        target.closest(
          ".App-menu__left, .App-mobile-menu, .properties-content, .properties-trigger, .md-cjk-popover, .md-panel-popover, .board-sidebar, .note-anchor-bar, .zoom-actions, .undo-redo-buttons"
        )
      ) {
        return;
      }

      syncToTextarea();

      if (target instanceof HTMLCanvasElement) {
        return;
      }
      commitAndExit();
    };

    window.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => window.removeEventListener("pointerdown", onPointerDownCapture, true);
  }, [taEl, syncToTextarea, commitAndExit]);

  const applyAction = useCallback(
    (action) => {
      const editor = editorRef.current;
      if (!editor || hydratedTaRef.current !== taRef.current) return false;

      // Capture active selection BEFORE focusing so focus changes can't collapse it
      const selBefore = window.getSelection();
      let preferredRange = null;
      if (
        selBefore &&
        selBefore.rangeCount > 0 &&
        editor.contains(selBefore.getRangeAt(0).commonAncestorContainer) &&
        !selBefore.getRangeAt(0).collapsed
      ) {
        preferredRange = selBefore.getRangeAt(0).cloneRange();
      } else if (
        savedExpandedRangeRef.current &&
        editor.contains(savedExpandedRangeRef.current.commonAncestorContainer) &&
        !savedExpandedRangeRef.current.collapsed
      ) {
        preferredRange = savedExpandedRangeRef.current.cloneRange();
      } else if (
        selBefore &&
        selBefore.rangeCount > 0 &&
        editor.contains(selBefore.getRangeAt(0).commonAncestorContainer)
      ) {
        preferredRange = selBefore.getRangeAt(0).cloneRange();
      } else if (
        savedRangeRef.current &&
        editor.contains(savedRangeRef.current.commonAncestorContainer)
      ) {
        preferredRange = savedRangeRef.current.cloneRange();
      }

      editor.focus({ preventScroll: true });
      if (preferredRange) {
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(preferredRange);
      }

      const changed = applyDomRichAction(editor, action, {
        savedRange: preferredRange,
        tableOuterBorder: tableOuterBorderRef.current,
        isZh: isZhRef.current,
      });
      if (changed) {
        syncToTextarea();
        const sel = window.getSelection();
        if (
          sel &&
          sel.rangeCount > 0 &&
          editor.contains(sel.getRangeAt(0).commonAncestorContainer)
        ) {
          const nextCloned = sel.getRangeAt(0).cloneRange();
          savedRangeRef.current = nextCloned;
          savedExpandedRangeRef.current = nextCloned.collapsed
            ? null
            : nextCloned.cloneRange();
        }
        emitFormats();
      }
      return changed;
    },
    [syncToTextarea, emitFormats]
  );

  // Register global bridge so TextStylePanel can invoke live rich commands directly
  useEffect(() => {
    if (!taEl) {
      globalThis.__EXCALIDRAW_LIVE_EDITOR__ = null;
      return;
    }
    const bridge = {
      applyAction,
      getActiveFormats: () => detectActiveDomFormats(editorRef.current),
      getMarkdown: () =>
        hydratedTaRef.current === taRef.current
          ? domToMarkdown(editorRef.current)
          : taRef.current?.value ?? "",
      setTableOuterBorder: (showOuter) => {
        tableOuterBorderRef.current = Boolean(showOuter);
        const editor = editorRef.current;
        if (!editor) return;
        editor.querySelectorAll("table.md-live-table").forEach((tbl) => {
          tbl.classList.toggle("no-outer-border", !showOuter);
        });
      },
      focus: () => editorRef.current?.focus({ preventScroll: true }),
      commit: commitAndExit,
    };
    globalThis.__EXCALIDRAW_LIVE_EDITOR__ = bridge;
    return () => {
      if (globalThis.__EXCALIDRAW_LIVE_EDITOR__ === bridge) {
        globalThis.__EXCALIDRAW_LIVE_EDITOR__ = null;
      }
    };
  }, [taEl, applyAction, commitAndExit]);

  // Native DOM event delegation for innerHTML-mounted code block <select> & <textarea> controls
  useEffect(() => {
    const root = rootRef.current;
    if (!taEl || !root) return;

    const updatePreFromInput = (inputEl, historyKey = null) => {
      const wrap = inputEl.closest('[data-md-codeblock="1"]');
      const pre = wrap?.querySelector('[data-cb-pre="1"]');
      const lang = wrap?.getAttribute("data-lang") || "javascript";
      if (pre) {
        pre.innerHTML = renderCodePreHtml(inputEl.value, lang);
      }
      syncToTextarea({ historyKey });
      revealCaret();
    };

    const onNativeInput = (e) => {
      const target = e.target;
      if (target instanceof HTMLTextAreaElement && target.getAttribute("data-cb-input") === "1") {
        e.stopPropagation();
        updatePreFromInput(target, "code");
      }
    };

    const onNativeChange = (e) => {
      const target = e.target;
      if (target instanceof HTMLSelectElement && target.getAttribute("data-cb-lang") === "1") {
        e.stopPropagation();
        const wrap = target.closest('[data-md-codeblock="1"]');
        if (!wrap) return;
        const nextLang = normalizeCodeLang(target.value);
        wrap.setAttribute("data-lang", nextLang);
        const input = wrap.querySelector('[data-cb-input="1"]');
        const pre = wrap.querySelector('[data-cb-pre="1"]');
        if (pre && input) {
          pre.innerHTML = renderCodePreHtml(input.value, nextLang);
        }
        syncToTextarea();
        emitFormats();
      }
    };

    const onNativeKeyDown = (e) => {
      const target = e.target;
      if (!(target instanceof HTMLTextAreaElement) || target.getAttribute("data-cb-input") !== "1") {
        return;
      }

      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        commitAndExit();
        return;
      }

      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;

      const undoStep = getUndoStep(e);
      if (undoStep) {
        e.preventDefault();
        stepHistory(undoStep);
        return;
      }

      const wrap = target.closest('[data-md-codeblock="1"]');
      const editor = editorRef.current;

      if (e.key === "Tab") {
        e.preventDefault();
        const s = target.selectionStart ?? 0;
        const end = target.selectionEnd ?? s;
        target.value = `${target.value.slice(0, s)}  ${target.value.slice(end)}`;
        target.setSelectionRange(s + 2, s + 2);
        updatePreFromInput(target);
        return;
      }

      if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        if (wrap && editor && wrap.parentElement === editor) {
          const { lineEl, caretTarget } = makeLineDiv("normal");
          wrap.insertAdjacentElement("afterend", lineEl);
          editor.focus({ preventScroll: true });
          placeCaretIn(caretTarget, true);
          syncToTextarea();
          emitFormats();
        }
        return;
      }

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        suppressEnterUntilRef.current = performance.now() + 80;
        const s = target.selectionStart ?? 0;
        const end = target.selectionEnd ?? s;
        const before = target.value.slice(0, s);
        const lineStart = before.lastIndexOf("\n") + 1;
        const curLine = before.slice(lineStart);
        const indentMatch = curLine.match(/^(\s*)/);
        let indent = indentMatch ? indentMatch[1] : "";
        const trimmedEnd = curLine.trimEnd();
        if (trimmedEnd.endsWith("{") || trimmedEnd.endsWith(":")) {
          indent += "  ";
        }
        const insert = `\n${indent}`;
        target.value = `${before}${insert}${target.value.slice(end)}`;
        const nextPos = s + insert.length;
        target.setSelectionRange(nextPos, nextPos);
        updatePreFromInput(target);
        return;
      }

      if (e.key === "Backspace" && target.value.length === 0) {
        if (wrap && editor && wrap.parentElement === editor) {
          e.preventDefault();
          const { lineEl, caretTarget } = makeLineDiv("normal");
          editor.replaceChild(lineEl, wrap);
          editor.focus({ preventScroll: true });
          placeCaretIn(caretTarget, true);
          syncToTextarea();
          emitFormats();
        }
      }
    };

    const onNativeBeforeInput = (e) => {
      // Undo from the Edit menu / OS gestures
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        e.stopPropagation();
        stepHistory(e.inputType === "historyRedo" ? "redo" : "undo");
        return;
      }
      if (
        performance.now() < suppressEnterUntilRef.current &&
        (e.inputType === "insertLineBreak" ||
          e.inputType === "insertParagraph" ||
          e.data === "\n" ||
          e.data === "\r")
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onNativeKeyPress = (e) => {
      if (
        performance.now() < suppressEnterUntilRef.current &&
        (e.key === "Enter" || e.charCode === 13)
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onNativeKeyUp = (e) => {
      if (e.key === "Enter") {
        suppressEnterUntilRef.current = 0;
      }
    };

    root.addEventListener("input", onNativeInput, true);
    root.addEventListener("change", onNativeChange, true);
    root.addEventListener("keydown", onNativeKeyDown, true);
    root.addEventListener("beforeinput", onNativeBeforeInput, true);
    root.addEventListener("keypress", onNativeKeyPress, true);
    root.addEventListener("keyup", onNativeKeyUp, true);
    return () => {
      root.removeEventListener("input", onNativeInput, true);
      root.removeEventListener("change", onNativeChange, true);
      root.removeEventListener("keydown", onNativeKeyDown, true);
      root.removeEventListener("beforeinput", onNativeBeforeInput, true);
      root.removeEventListener("keypress", onNativeKeyPress, true);
      root.removeEventListener("keyup", onNativeKeyUp, true);
    };
  }, [taEl, syncToTextarea, commitAndExit, emitFormats, stepHistory, revealCaret]);

  const handleInput = useCallback(
    (e) => {
      const editor = editorRef.current;
      if (!editor || hydratedTaRef.current !== taRef.current) return;
      if (composingRef.current) return;
      if (e?.target instanceof HTMLTextAreaElement && e.target.getAttribute("data-cb-input") === "1") {
        return;
      }

      if (editor.childNodes.length === 0) {
        editor.innerHTML = `<div class="md-live-line" data-block="normal"><br></div>`;
        placeCaretIn(editor.firstElementChild, true);
      }

      const ruleApplied = tryLiveMarkdownRule(editor);
      const inputType = e?.nativeEvent?.inputType || (e?.type === "compositionend" ? "insertText" : "");
      const isTyping = !ruleApplied && TYPING_INPUT_TYPES.has(inputType);
      syncToTextarea({
        historyKey: isTyping ? (inputType.startsWith("delete") ? "delete" : "type") : null,
      });
      emitFormats();
      revealCaret();
    },
    [syncToTextarea, emitFormats, revealCaret]
  );

  const handleKeyDown = useCallback(
    (e) => {
      const editor = editorRef.current;
      if (!editor) return;

      // Commit on Escape or Ctrl/Cmd + Enter
      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        if (e.isComposing || composingRef.current || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        commitAndExit();
        return;
      }

      // Stop Excalidraw global canvas shortcuts while editing
      e.stopPropagation();

      if (e.isComposing || composingRef.current || e.keyCode === 229) {
        return;
      }

      // Code block textarea keydowns are handled directly by native capture listener
      if (e.target instanceof HTMLTextAreaElement && e.target.getAttribute("data-cb-input") === "1") {
        return;
      }

      const undoStep = getUndoStep(e);
      if (undoStep) {
        e.preventDefault();
        stepHistory(undoStep);
        return;
      }

      // 2. Rich-text keyboard shortcuts
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (!e.shiftKey && key === "b") {
          e.preventDefault();
          applyAction({ type: "inline", kind: "bold" });
          return;
        }
        if (!e.shiftKey && key === "i") {
          e.preventDefault();
          applyAction({ type: "inline", kind: "italic" });
          return;
        }
        if (!e.shiftKey && key === "e") {
          e.preventDefault();
          applyAction({ type: "inline", kind: "code" });
          return;
        }
        if (e.shiftKey && key === "x") {
          e.preventDefault();
          applyAction({ type: "inline", kind: "strike" });
          return;
        }
        if (e.shiftKey && key === "h") {
          e.preventDefault();
          applyAction({ type: "highlight", color: "yellow" });
          return;
        }
      }

      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      let range = sel.getRangeAt(0);

      if (/^(Arrow|Home$|End$|Page)/.test(e.key)) revealCaret();

      // Enter over a multi-line selection: clear it first, then split at the seam
      if (e.key === "Enter" && !range.collapsed) {
        deleteSelection(editor, range);
        range = sel.getRangeAt(0);
      }

      // 3. Inside a live Markdown table cell
      const cellEl = getClosestCellEl(range.startContainer, editor);
      if (cellEl) {
        const tr = cellEl.parentElement;
        const tbl = cellEl.closest("table.md-live-table");
        const rows = tbl ? Array.from(tbl.querySelectorAll("tr")) : [];
        const rIdx = rows.indexOf(tr);
        const cells = tr ? Array.from(tr.children) : [];
        const cIdx = cells.indexOf(cellEl);

        if (e.key === "Tab") {
          e.preventDefault();
          if (e.shiftKey) {
            if (cIdx > 0) placeCaretIn(cells[cIdx - 1], false);
            else if (rIdx > 0) {
              const prevRowCells = Array.from(rows[rIdx - 1].children);
              placeCaretIn(prevRowCells[prevRowCells.length - 1], false);
            }
          } else {
            if (cIdx + 1 < cells.length) placeCaretIn(cells[cIdx + 1], false);
            else if (rIdx + 1 < rows.length) {
              placeCaretIn(rows[rIdx + 1].children[0], false);
            } else if (tbl) {
              const newCell = appendRowToLiveTable(tbl);
              placeCaretIn(newCell, true);
              syncToTextarea();
            }
          }
          emitFormats();
          return;
        }

        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          suppressEnterUntilRef.current = performance.now() + 100;
          if (rIdx + 1 < rows.length) {
            const targetCell = rows[rIdx + 1].children[cIdx] || rows[rIdx + 1].children[0];
            placeCaretIn(targetCell, false);
          } else if (tbl) {
            appendRowToLiveTable(tbl);
            const updatedRows = Array.from(tbl.querySelectorAll("tr"));
            const lastRow = updatedRows[updatedRows.length - 1];
            placeCaretIn(lastRow.children[cIdx] || lastRow.children[0], true);
            syncToTextarea();
          }
          emitFormats();
          return;
        }

        if (e.key === "ArrowDown" && !e.shiftKey && rIdx + 1 < rows.length) {
          e.preventDefault();
          placeCaretIn(rows[rIdx + 1].children[cIdx] || rows[rIdx + 1].children[0], false);
          emitFormats();
          return;
        }

        if (e.key === "ArrowUp" && !e.shiftKey && rIdx > 0) {
          e.preventDefault();
          placeCaretIn(rows[rIdx - 1].children[cIdx] || rows[rIdx - 1].children[0], false);
          emitFormats();
          return;
        }

        if (
          (e.key === "Backspace" || e.key === "Delete") &&
          range.collapsed &&
          cellEl.textContent.replace(/\u200B/g, "").length === 0
        ) {
          e.preventDefault();
          return;
        }
        return;
      }

      // 4. Inside a regular/heading/list/task .md-live-line
      const lineEl = getClosestLineEl(range.startContainer, editor);
      if (!lineEl) return;
      const blockKind = lineEl.getAttribute("data-block") || "normal";
      const contentHost =
        blockKind === "task"
          ? lineEl.querySelector(".md-live-task-body") || lineEl
          : lineEl;

      if (e.key === "Tab") {
        e.preventDefault();
        const delta = e.shiftKey ? -1 : 1;
        if (indentListLines(editor, range, delta)) {
          syncToTextarea();
          emitFormats();
          return;
        }
        // On non-list lines, keep focus inside editor instead of tabbing away
        if (!e.shiftKey) {
          if (!range.collapsed) range.deleteContents();
          const sp = document.createTextNode("  ");
          range.insertNode(sp);
          const next = document.createRange();
          next.setStart(sp, sp.nodeValue.length);
          next.collapse(true);
          sel.removeAllRanges();
          sel.addRange(next);
          syncToTextarea();
          emitFormats();
        }
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        suppressEnterUntilRef.current = performance.now() + 100;

        // Live fenced code block shortcut on Enter: ``` or ```py + Enter
        const rawLineText = contentHost.textContent.replace(/\u200B/g, "").trim();
        const fenceEnter = blockKind === "normal" ? rawLineText.match(/^```([a-zA-Z0-9+#.-]*)$/) : null;
        if (fenceEnter && lineEl.parentElement === editor) {
          suppressEnterUntilRef.current = performance.now() + 80;
          const lang = fenceEnter[1] ? normalizeCodeLang(fenceEnter[1]) : "javascript";
          const tmp = document.createElement("div");
          tmp.innerHTML = buildLiveCodeBlockHtml("", lang, { isZh: isZhRef.current });
          const wrap = tmp.firstElementChild;
          editor.replaceChild(wrap, lineEl);
          focusCodeBlockInput(wrap, false);
          syncToTextarea();
          emitFormats();
          return;
        }

        const isEmpty = rawLineText.length === 0;
        const curIndent = parseInt(lineEl.getAttribute("data-indent") || "0", 10) || 0;

        if (isEmpty && (LIST_BLOCK_KINDS.has(blockKind) || blockKind === "quote")) {
          if (LIST_BLOCK_KINDS.has(blockKind) && curIndent > 0) {
            // Outdent one level first on empty nested list item
            applyLineIndent(lineEl, curIndent - 1);
            renumberOrderedLists(editor);
            placeCaretIn(contentHost, true);
          } else {
            setLineBlockType(lineEl, "normal");
            renumberOrderedLists(editor);
          }
          syncToTextarea();
          emitFormats();
          return;
        }

        const tailFrag = splitContainerAtRange(contentHost, range);
        const nextKind = LIST_BLOCK_KINDS.has(blockKind) ? blockKind : "normal";
        const curOrder = parseInt(lineEl.getAttribute("data-order") || "1", 10) || 1;
        const { lineEl: nextLine, caretTarget } = makeLineDiv(
          nextKind,
          curIndent,
          tailFrag,
          nextKind === "ordered" ? curOrder + 1 : 1
        );
        lineEl.insertAdjacentElement("afterend", nextLine);
        if (nextKind === "ordered") {
          renumberOrderedLists(editor);
        }
        placeCaretIn(caretTarget, true);
        syncToTextarea();
        emitFormats();
        revealCaret();
        return;
      }

      if (e.key === "Backspace" && range.collapsed) {
        if (blockKind !== "normal" && isCaretAtStartOf(contentHost, range)) {
          e.preventDefault();
          const curIndent = parseInt(lineEl.getAttribute("data-indent") || "0", 10) || 0;
          if (LIST_BLOCK_KINDS.has(blockKind) && curIndent > 0) {
            applyLineIndent(lineEl, curIndent - 1);
            renumberOrderedLists(editor);
            placeCaretIn(contentHost, true);
          } else {
            setLineBlockType(lineEl, "normal");
            renumberOrderedLists(editor);
            placeCaretIn(lineEl, true);
          }
          syncToTextarea();
          emitFormats();
          return;
        }
      }
    },
    [applyAction, commitAndExit, syncToTextarea, emitFormats, stepHistory, revealCaret]
  );

  const handleMouseDown = useCallback(
    (e) => {
      e.stopPropagation();
      const target = e.target;
      if (!(target instanceof Element)) return;

      // Allow native <select> dropdown in code block header
      if (target.closest('[data-cb-lang="1"]')) {
        return;
      }

      // Copy code button in code block header
      const copyBtn = target.closest('[data-cb-copy="1"]');
      if (copyBtn) {
        e.preventDefault();
        const wrap = copyBtn.closest('[data-md-codeblock="1"]');
        const code = readCodeBlockValue(wrap);
        try {
          navigator.clipboard.writeText(code);
        } catch {}
        const orig = copyBtn.textContent;
        copyBtn.textContent = isZhRef.current ? "已复制" : "Copied";
        setTimeout(() => {
          if (document.contains(copyBtn)) copyBtn.textContent = orig;
        }, 1200);
        return;
      }

      // Toggle checklist checkbox
      const chk = target.closest('[data-md-check="1"]');
      if (chk) {
        e.preventDefault();
        const line = chk.closest(".md-live-line");
        if (line) {
          const next = line.getAttribute("data-checked") === "1" ? "0" : "1";
          line.setAttribute("data-checked", next);
          chk.setAttribute("aria-checked", next === "1" ? "true" : "false");
          syncToTextarea();
          emitFormats();
        }
        return;
      }

      // Live table bottom '+' / right '+' buttons
      const tblBtn = target.closest("[data-tbl-action]");
      if (tblBtn) {
        e.preventDefault();
        const wrap = tblBtn.closest('[data-md-table="1"]');
        const tbl = wrap?.querySelector("table.md-live-table");
        if (!tbl) return;
        const act = tblBtn.getAttribute("data-tbl-action");
        const focusCell =
          act === "add-row"
            ? appendRowToLiveTable(tbl)
            : appendColToLiveTable(tbl);
        placeCaretIn(focusCell, true);
        syncToTextarea();
        emitFormats();
      }
    },
    [syncToTextarea, emitFormats]
  );

  // Without this the event reaches Excalidraw, which overwrites the clipboard with an
  // empty `{"type":"excalidraw/clipboard","elements":[]}` payload.
  const handleCopyCut = useCallback(
    (e) => {
      e.stopPropagation();
      // Code block <textarea> copies natively
      if (e.target instanceof HTMLTextAreaElement) return;
      const editor = editorRef.current;
      const sel = window.getSelection();
      if (!editor || !sel?.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (range.collapsed || !editor.contains(range.commonAncestorContainer)) return;
      const data = serializeSelection(editor, range);
      if (!data) return;

      e.preventDefault();
      e.clipboardData.setData("text/plain", data.plain);
      e.clipboardData.setData(LIVE_MARKDOWN_MIME, data.markdown);
      e.clipboardData.setData("text/html", markdownToClipboardHtml(data.markdown));

      if (e.type === "cut") {
        deleteSelection(editor, range);
        syncToTextarea();
        emitFormats();
      }
    },
    [syncToTextarea, emitFormats]
  );

  const handlePaste = useCallback(
    (e) => {
      // Let native textarea inside code block handle plain paste natively (native input listener highlights it!)
      if (e.target instanceof HTMLTextAreaElement && e.target.getAttribute("data-cb-input") === "1") {
        e.stopPropagation();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const editor = editorRef.current;
      if (!editor) return;
      const text = (
        e.clipboardData?.getData(LIVE_MARKDOWN_MIME) ||
        e.clipboardData?.getData("text/plain") ||
        ""
      ).replace(/\r\n?/g, "\n");
      if (!text) return;

      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      if (!sel.isCollapsed) deleteSelection(editor, sel.getRangeAt(0));
      const range = sel.getRangeAt(0);

      if (getClosestCellEl(range.startContainer, editor)) {
        const node = document.createTextNode(text.replace(/\n/g, " "));
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        insertMarkdownAtCaret(editor, text, {
          tableOuterBorder: tableOuterBorderRef.current,
          isZh: isZhRef.current,
        });
      }

      syncToTextarea();
      emitFormats();
      revealCaret();
    },
    [syncToTextarea, emitFormats, revealCaret]
  );

  if (!taEl || !taEl.parentElement || !nativeMd || readOnly) {
    return null;
  }

  const effectiveStyle = mirrorStyle || computeMirrorStyle(taEl);
  if (!effectiveStyle) return null;

  return createPortal(
    <div
      ref={rootRef}
      className="md-live-editor-root"
      style={{
        left: effectiveStyle.left,
        top: effectiveStyle.top,
        transform: effectiveStyle.transform,
        transformOrigin: effectiveStyle.transformOrigin,
        fontFamily: effectiveStyle.fontFamily,
        fontSize: effectiveStyle.fontSize,
        lineHeight: effectiveStyle.lineHeight,
        textAlign: effectiveStyle.textAlign,
        color: effectiveStyle.color,
        opacity: effectiveStyle.opacity,
        filter: effectiveStyle.filter,
        minWidth: effectiveStyle.minWidth,
        minHeight: effectiveStyle.minHeight,
        width: effectiveStyle.width,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={handleMouseDown}
    >
      <div
        ref={editorRef}
        className="md-live-editor"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        style={{
          whiteSpace: effectiveStyle.whiteSpace,
          wordBreak: effectiveStyle.wordBreak,
        }}
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={(e) => e.stopPropagation()}
        onCopy={handleCopyCut}
        onCut={handleCopyCut}
        onPaste={handlePaste}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          handleInput(e);
        }}
      />
    </div>,
    taEl.parentElement
  );
}
