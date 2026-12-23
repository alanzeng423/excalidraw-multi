/**
 * Pure helpers for:
 *  1. Extracting a live canvas Outline (Markdown H1-H3 headings, Excalidraw Frames, Interactive Tables)
 *  2. Creating & pinning the OneNote-style default native note box
 */

export const NOTE_PLACEHOLDER_ZH =
  "双击此处开始输入笔记（支持 # 标题、列表、表格）…";
export const NOTE_PLACEHOLDER_EN =
  "Double-click to start typing notes (# headings, lists, tables)…";

export const NOTE_ANCHOR_X = 72;
export const NOTE_ANCHOR_Y = 112;
export const NOTE_PLACEHOLDER_COLOR_LIGHT = "#8a8a9c";
export const NOTE_PLACEHOLDER_COLOR_DARK = "#8b8ba0";

const NOTE_BORDER_STORAGE_KEY = "excalidraw-multi:note-border";

export function getDefaultNoteBorderVisible() {
  try {
    const saved = localStorage.getItem(NOTE_BORDER_STORAGE_KEY);
    if (saved === "0") return false;
    if (saved === "1") return true;
  } catch {}
  return true;
}

export function setDefaultNoteBorderVisible(visible) {
  const next = Boolean(visible);
  try {
    localStorage.setItem(NOTE_BORDER_STORAGE_KEY, next ? "1" : "0");
  } catch {}
  return next;
}

export function isNoteAnchorBorderVisible(el) {
  if (!el || el.isDeleted || !el.customData?.isNoteAnchor) return false;
  return el.customData.showBorder !== false;
}

/**
 * Computes screen-space rectangle for the OneNote-style subtle border overlay
 * around the default starting note box. Keeps a comfortable minimum writing box
 * in placeholder mode and grows naturally as the user types.
 */
export function computeNoteBorderScreenRect(noteEl, viewport) {
  if (!noteEl || !viewport) return null;
  const zoom = Number(viewport.zoom) || 1;
  const scrollX = Number(viewport.scrollX) || 0;
  const scrollY = Number(viewport.scrollY) || 0;
  const isPlaceholder = Boolean(noteEl.customData?.isPlaceholder);

  const padX = 14;
  const padTop = 12;
  const padBottom = 12;
  const innerW = Math.max(Number(noteEl.width) || 0, isPlaceholder ? 480 : 320);
  const innerH = Math.max(Number(noteEl.height) || 0, isPlaceholder ? 132 : 76);

  const sceneLeft = (Number(noteEl.x) || 0) - padX;
  const sceneTop = (Number(noteEl.y) || 0) - padTop;
  const sceneWidth = innerW + padX * 2;
  const sceneHeight = innerH + padTop + padBottom;

  return {
    left: (sceneLeft + scrollX) * zoom,
    top: (sceneTop + scrollY) * zoom,
    width: Math.max(40, sceneWidth * zoom),
    height: Math.max(36, sceneHeight * zoom),
    angle: Number(noteEl.angle) || 0,
  };
}

export function stripInlineMarkdown(raw) {
  let s = String(raw ?? "");
  s = s
    .replace(/\{(c|color):(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/g, "")
    .replace(/\{\/(c|color)\}/g, "")
    .replace(/\{(bg|hl):(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/g, "")
    .replace(/\{\/(bg|hl)\}/g, "")
    .replace(/==([^=\n]+)==/g, "$1")
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(^|[^\w*])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?!\*)/g, "$1$2");
  return s.trim();
}

function summarizeTableElement(el, isZh) {
  const tbl = el?.customData?.table;
  const rows = Array.isArray(tbl?.rows) ? tbl.rows : [];
  const colCount = Array.isArray(tbl?.colWidths)
    ? tbl.colWidths.length
    : rows[0]?.length || 0;
  const rowCount = rows.length;

  const titles = [];
  if (rows[0]) {
    for (const cell of rows[0]) {
      if (cell?.mergedInto) continue;
      const txt = stripInlineMarkdown(
        typeof cell === "string" ? cell : cell?.text || ""
      )
        .split("\n")[0]
        ?.trim();
      if (txt) {
        titles.push(txt);
        if (titles.length >= 3) break;
      }
    }
  }
  const dim = rowCount && colCount ? `${rowCount}×${colCount}` : "";
  if (titles.length > 0) {
    return {
      text: titles.join(" · "),
      meta: dim,
    };
  }
  return {
    text: isZh ? "交互表格" : "Interactive table",
    meta: dim,
  };
}

function compareOutlineYX(a, b) {
  const dy = (Number(a.y) || 0) - (Number(b.y) || 0);
  if (dy !== 0) return dy;
  const dx = (Number(a.x) || 0) - (Number(b.x) || 0);
  if (dx !== 0) return dx;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

function compareOutlineXY(a, b) {
  const dx = (Number(a.x) || 0) - (Number(b.x) || 0);
  if (dx !== 0) return dx;
  const dy = (Number(a.y) || 0) - (Number(b.y) || 0);
  if (dy !== 0) return dy;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

function sortOutlineByReadingOrder(nodes, rowBandPx = 24) {
  if (!Array.isArray(nodes) || nodes.length <= 1) return [...(nodes || [])];
  const byY = [...nodes].sort(compareOutlineYX);
  const rows = [];
  let currentRow = [byY[0]];
  let rowAnchorY = Number(byY[0].y) || 0;
  for (let i = 1; i < byY.length; i += 1) {
    const item = byY[i];
    const itemY = Number(item.y) || 0;
    if (itemY - rowAnchorY <= rowBandPx) {
      currentRow.push(item);
    } else {
      rows.push(currentRow);
      currentRow = [item];
      rowAnchorY = itemY;
    }
  }
  rows.push(currentRow);

  const ordered = [];
  for (const row of rows) {
    row.sort(compareOutlineXY);
    ordered.push(...row);
  }

  // Keep frames with explicit slideOrder ordered among their frame slots deterministically
  const explicitFrameSlots = [];
  const explicitFrames = [];
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i].kind === "frame" && Number.isFinite(ordered[i].slideOrder)) {
      explicitFrameSlots.push(i);
      explicitFrames.push(ordered[i]);
    }
  }
  if (explicitFrames.length > 1) {
    explicitFrames.sort((a, b) => {
      const diff = a.slideOrder - b.slideOrder;
      if (diff !== 0) return diff;
      return compareOutlineYX(a, b);
    });
    for (let i = 0; i < explicitFrameSlots.length; i += 1) {
      ordered[explicitFrameSlots[i]] = explicitFrames[i];
    }
  }

  return ordered;
}

/**
 * Extract structured Outline entries from Excalidraw scene elements:
 *  - Excalidraw Frames (frame / magicframe)
 *  - Markdown Headings (H1 / H2 / H3) inside native text elements
 *  - Interactive TableCards
 *
 * Elements inside a Frame are nested beneath that Frame in reading order.
 */
export function extractBoardOutline(elements, { isZh = true } = {}) {
  const live = (Array.isArray(elements) ? elements : []).filter(
    (el) => el && !el.isDeleted
  );

  const frameMap = new Map();
  const topNodes = [];
  const childrenByFrame = new Map();

  for (const el of live) {
    if (el.type === "frame" || el.type === "magicframe") {
      const node = {
        id: `${el.id}:frame`,
        elementId: el.id,
        kind: "frame",
        level: 0,
        depth: 0,
        text: (el.name || "").trim() || (isZh ? "未命名画框" : "Untitled Frame"),
        meta: "",
        x: el.x || 0,
        y: el.y || 0,
        frameId: null,
        slideOrder: Number.isFinite(el.customData?.slideOrder)
          ? el.customData.slideOrder
          : null,
        slideHidden: Boolean(el.customData?.slideHidden),
      };
      frameMap.set(el.id, node);
      topNodes.push(node);
      childrenByFrame.set(el.id, []);
    }
  }

  const pushNode = (node) => {
    if (node.frameId && childrenByFrame.has(node.frameId)) {
      childrenByFrame.get(node.frameId).push(node);
    } else {
      topNodes.push(node);
    }
  };

  for (const el of live) {
    if (el.type === "text") {
      if (el.customData?.isPlaceholder) continue;
      const raw = String(el.originalText ?? el.text ?? "").replace(/\r\n?/g, "\n");
      if (!raw.trim()) continue;
      const lines = raw.split("\n");
      const lineStep = (el.fontSize || 20) * (el.lineHeight || 1.25);
      let inCodeFence = false;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (/^\s*```/.test(line)) {
          inCodeFence = !inCodeFence;
          continue;
        }
        if (inCodeFence) continue;
        const m = line.match(/^(#{1,3})\s+(.+)$/);
        if (!m) continue;
        const level = m[1].length;
        const label = stripInlineMarkdown(m[2]);
        if (!label) continue;
        pushNode({
          id: `${el.id}:L${i}`,
          elementId: el.id,
          kind: `h${level}`,
          level,
          depth: level - 1,
          text: label,
          meta: `H${level}`,
          x: el.x || 0,
          y: (el.y || 0) + i * lineStep,
          lineHeight: lineStep,
          frameId: el.frameId || null,
          lineIndex: i,
        });
      }
      continue;
    }

    if (el.customData?.type === "table" || el.link?.startsWith("table://")) {
      const { text, meta } = summarizeTableElement(el, isZh);
      pushNode({
        id: `${el.id}:table`,
        elementId: el.id,
        kind: "table",
        level: 2,
        depth: 0,
        text,
        meta,
        x: el.x || 0,
        y: el.y || 0,
        frameId: el.frameId || null,
      });
    }
  }

  const orderedTop = sortOutlineByReadingOrder(topNodes);

  const flat = [];
  for (const node of orderedTop) {
    flat.push(node);
    if (node.kind === "frame") {
      const kids = sortOutlineByReadingOrder(
        childrenByFrame.get(node.elementId) || []
      );
      for (const child of kids) {
        flat.push({
          ...child,
          depth: child.kind === "table" ? 1 : Math.min(3, child.level),
        });
      }
    }
  }

  return flat;
}

/**
 * Builds the scroll target passed to Excalidraw's `api.scrollToContent`.
 * - For frames and tables: returns the whole element directly.
 * - For Markdown headings inside a text element: returns a single-line target
 *   computed from the LIVE `targetElement` geometry (`x`, `y`, `fontSize`,
 *   `lineHeight`, `angle`) so moving or resizing text never scrolls to stale coordinates.
 */
export function resolveOutlineScrollTarget(item, targetElement) {
  if (!item || !targetElement) return null;
  if (
    item.kind === "frame" ||
    item.kind === "table" ||
    !Number.isFinite(item.lineIndex)
  ) {
    return targetElement;
  }

  const liveFontSize = Number(targetElement.fontSize);
  const liveLineHeightFactor = Number(targetElement.lineHeight);
  const lineH = Math.max(
    1,
    Number.isFinite(liveFontSize) && liveFontSize > 0
      ? liveFontSize *
          (Number.isFinite(liveLineHeightFactor) && liveLineHeightFactor > 0
            ? liveLineHeightFactor
            : 1.25)
      : Number(item.lineHeight) || 25
  );
  const w = Math.max(1, targetElement.width || 320);
  const baseX = Number.isFinite(targetElement.x)
    ? targetElement.x
    : Number.isFinite(item.x)
      ? item.x
      : 0;
  const baseY = Number.isFinite(targetElement.y)
    ? targetElement.y + item.lineIndex * lineH
    : Number.isFinite(item.y)
      ? item.y
      : 0;
  const angle = targetElement.angle || 0;

  if (Math.abs(angle) > 0.001) {
    const cx = (targetElement.x || 0) + w / 2;
    const cy = (targetElement.y || 0) + (targetElement.height || lineH) / 2;
    const lx = baseX + w / 2 - cx;
    const ly = baseY + lineH / 2 - cy;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rx = cx + lx * cos - ly * sin;
    const ry = cy + lx * sin + ly * cos;
    return {
      ...targetElement,
      x: rx - w / 2,
      y: ry - lineH / 2,
      width: w,
      height: lineH,
      angle: 0,
    };
  }

  return {
    ...targetElement,
    x: baseX,
    y: baseY,
    width: w,
    height: lineH,
  };
}

export function jumpToOutlineItem(api, item) {
  if (!api || !item) return null;
  const elements = api.getSceneElements();
  const target = elements.find((el) => el.id === item.elementId && !el.isDeleted);
  if (!target) return null;
  const scrollTarget = resolveOutlineScrollTarget(item, target);
  if (!scrollTarget) return null;
  api.updateScene({
    appState: {
      selectedElementIds: { [target.id]: true },
    },
  });
  api.scrollToContent(scrollTarget, {
    fitToViewport: false,
    animate: true,
    duration: 280,
  });
  return scrollTarget;
}

export function createDefaultNoteAnchorSpec({
  id,
  isZh = true,
  cjkFont = "lxgw-wenkai",
  fontFamily = 5,
  isDark = false,
  x = NOTE_ANCHOR_X,
  y = NOTE_ANCHOR_Y,
  showBorder = getDefaultNoteBorderVisible(),
} = {}) {
  const placeholder = isZh ? NOTE_PLACEHOLDER_ZH : NOTE_PLACEHOLDER_EN;
  return {
    type: "text",
    id: id || `note_${Date.now().toString(36)}`,
    x,
    y,
    width: 560,
    height: 30,
    text: placeholder,
    originalText: placeholder,
    fontSize: 20,
    fontFamily: Number(fontFamily) || 5,
    textAlign: "left",
    verticalAlign: "top",
    strokeColor: isDark ? NOTE_PLACEHOLDER_COLOR_DARK : NOTE_PLACEHOLDER_COLOR_LIGHT,
    lineHeight: 1.3,
    autoResize: true,
    customData: {
      isNoteAnchor: true,
      isPlaceholder: true,
      pinned: true,
      pinnedX: x,
      pinnedY: y,
      showBorder: Boolean(showBorder),
      cjkFont,
    },
  };
}

/** customData for a copy of the note box: same styling, no anchor behaviour. */
export function withoutNoteAnchor(customData) {
  const { isNoteAnchor, isPlaceholder, pinned, pinnedX, pinnedY, showBorder, ...rest } =
    customData || {};
  return rest;
}

/**
 * Keeps elements with `customData.pinned === true` anchored at `(pinnedX, pinnedY)`
 * so accidental canvas drags won't displace the starting note box, while infinite
 * canvas panning/zooming (which updates scrollX/scrollY) stays completely free.
 */
export function enforcePinnedPositions(elements) {
  if (!Array.isArray(elements) || elements.length === 0) {
    return { changed: false, elements };
  }
  let changed = false;
  const takenPins = new Set();
  const next = elements.map((el) => {
    if (!el || el.isDeleted || !el.customData?.pinned) return el;
    const px = el.customData.pinnedX;
    const py = el.customData.pinnedY;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return el;
    // A duplicated or pasted note would snap exactly onto the original and look like
    // nothing happened: let copies be ordinary, movable text.
    if (takenPins.has(`${px},${py}`)) {
      changed = true;
      return { ...el, customData: withoutNoteAnchor(el.customData) };
    }
    takenPins.add(`${px},${py}`);
    if (Math.abs((el.x || 0) - px) <= 0.5 && Math.abs((el.y || 0) - py) <= 0.5) {
      return el;
    }
    changed = true;
    return {
      ...el,
      x: px,
      y: py,
    };
  });
  return { changed, elements: changed ? next : elements };
}
