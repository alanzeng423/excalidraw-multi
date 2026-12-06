/**
 * Pure helpers for Frame Presentation Mode (ordering, visibility, viewport matte,
 * element collection) and PDF page geometry calculation.
 */

const ROW_BAND_PX = 80;

function compareReadingOrder(a, b) {
  const dy = (a.y || 0) - (b.y || 0);
  if (Math.abs(dy) > ROW_BAND_PX) return dy;
  const dx = (a.x || 0) - (b.x || 0);
  if (Math.abs(dx) > 1) return dx;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

export function isFrameElement(el) {
  return Boolean(
    el && !el.isDeleted && (el.type === "frame" || el.type === "magicframe")
  );
}

/**
 * Extracts frames from scene elements ordered by explicit `customData.slideOrder`
 * (when present) followed by natural reading order (top-to-bottom rows, left-to-right).
 */
export function extractOrderedFrames(
  elements,
  { isZh = true, includeHidden = true } = {}
) {
  const frames = (Array.isArray(elements) ? elements : []).filter(isFrameElement);

  const sorted = [...frames].sort((a, b) => {
    const ao = a.customData?.slideOrder;
    const bo = b.customData?.slideOrder;
    const aHas = Number.isFinite(ao);
    const bHas = Number.isFinite(bo);
    if (aHas && bHas && ao !== bo) return ao - bo;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    return compareReadingOrder(a, b);
  });

  let visibleIdx = 0;
  const result = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const el = sorted[i];
    const hidden = Boolean(el.customData?.slideHidden);
    if (!includeHidden && hidden) continue;
    if (!hidden) visibleIdx += 1;
    const fallbackName = isZh
      ? `画框 ${i + 1}`
      : `Slide ${i + 1}`;
    result.push({
      id: el.id,
      element: el,
      name: (el.name || "").trim() || fallbackName,
      rawName: (el.name || "").trim(),
      hidden,
      orderIndex: i,
      slideNumber: hidden ? null : visibleIdx,
      x: Number(el.x) || 0,
      y: Number(el.y) || 0,
      width: Math.max(1, Number(el.width) || 1),
      height: Math.max(1, Number(el.height) || 1),
    });
  }

  return result;
}

/**
 * Updates `customData.slideOrder` across all frames in `allElements` according to
 * `orderedFrameIds`, bumping Excalidraw `version` & `versionNonce` so element-level
 * Cloud Sync and Undo/Redo track the reorder cleanly.
 */
export function reorderFramesInScene(
  allElements,
  orderedFrameIds,
  { now = Date.now(), nonceFn = () => Math.floor(Math.random() * 2147483647) } = {}
) {
  if (!Array.isArray(allElements)) return [];
  const orderMap = new Map();
  let nextIdx = 0;
  for (const fid of orderedFrameIds || []) {
    if (fid && !orderMap.has(fid)) {
      orderMap.set(fid, nextIdx);
      nextIdx += 1;
    }
  }

  // Append any remaining live frames not listed in orderedFrameIds in their existing order
  const remaining = extractOrderedFrames(allElements, { includeHidden: true })
    .map((f) => f.id)
    .filter((id) => !orderMap.has(id));
  for (const fid of remaining) {
    orderMap.set(fid, nextIdx);
    nextIdx += 1;
  }

  let changed = false;
  const next = allElements.map((el) => {
    if (!isFrameElement(el) || !orderMap.has(el.id)) return el;
    const targetOrder = orderMap.get(el.id);
    if (el.customData?.slideOrder === targetOrder) return el;
    changed = true;
    return {
      ...el,
      version: (Number(el.version) || 0) + 1,
      versionNonce: nonceFn(),
      updated: now,
      customData: {
        ...(el.customData || {}),
        slideOrder: targetOrder,
      },
    };
  });

  return changed ? next : allElements;
}

/**
 * Moves a single frame one step earlier (-1) or later (+1) in slide order.
 */
export function moveFrameSlide(allElements, frameId, delta, opts) {
  const ordered = extractOrderedFrames(allElements, { includeHidden: true });
  const ids = ordered.map((f) => f.id);
  const idx = ids.indexOf(frameId);
  if (idx === -1) return allElements;
  const target = Math.max(0, Math.min(ids.length - 1, idx + delta));
  if (target === idx) return allElements;
  ids.splice(idx, 1);
  ids.splice(target, 0, frameId);
  return reorderFramesInScene(allElements, ids, opts);
}

/**
 * Toggles `customData.slideHidden` on a specific frame element (sync-safe).
 */
export function toggleFrameHiddenInScene(
  allElements,
  frameId,
  forcedHidden = null,
  { now = Date.now(), nonceFn = () => Math.floor(Math.random() * 2147483647) } = {}
) {
  if (!Array.isArray(allElements)) return [];
  let changed = false;
  const next = allElements.map((el) => {
    if (!isFrameElement(el) || el.id !== frameId) return el;
    const nextHidden =
      typeof forcedHidden === "boolean"
        ? forcedHidden
        : !Boolean(el.customData?.slideHidden);
    if (Boolean(el.customData?.slideHidden) === nextHidden) return el;
    changed = true;
    const nextCustom = { ...(el.customData || {}) };
    if (nextHidden) nextCustom.slideHidden = true;
    else delete nextCustom.slideHidden;
    return {
      ...el,
      version: (Number(el.version) || 0) + 1,
      versionNonce: nonceFn(),
      updated: now,
      customData: nextCustom,
    };
  });
  return changed ? next : allElements;
}

/**
 * Collects live elements belonging to a Frame for slide export:
 * - The frame itself
 * - Elements with `frameId === frame.id`
 * - Unframed elements whose bounding-box center lies inside the frame
 * - Bound text elements whose container was selected
 */
export function collectElementsForFrame(allElements, frame) {
  if (!frame || !Array.isArray(allElements)) return [];
  const live = allElements.filter((el) => el && !el.isDeleted);
  const fLeft = Number(frame.x) || 0;
  const fTop = Number(frame.y) || 0;
  const fRight = fLeft + Math.max(1, Number(frame.width) || 1);
  const fBottom = fTop + Math.max(1, Number(frame.height) || 1);

  const selectedIds = new Set([frame.id]);

  for (const el of live) {
    if (el.id === frame.id) continue;
    if (el.type === "frame" || el.type === "magicframe") continue;
    if (el.frameId === frame.id) {
      selectedIds.add(el.id);
      continue;
    }
    if (!el.frameId && !el.containerId) {
      const cx = (Number(el.x) || 0) + (Number(el.width) || 0) / 2;
      const cy = (Number(el.y) || 0) + (Number(el.height) || 0) / 2;
      if (cx >= fLeft && cx <= fRight && cy >= fTop && cy <= fBottom) {
        selectedIds.add(el.id);
      }
    }
  }

  // Pull in any bound text/labels whose container is inside the frame
  for (const el of live) {
    if (el.containerId && selectedIds.has(el.containerId)) {
      selectedIds.add(el.id);
    }
  }

  return live.filter((el) => selectedIds.has(el.id));
}

/**
 * Computes screen-space rectangle of a frame given Excalidraw's appState.
 */
export function computeFrameScreenRect(frame, appState) {
  if (!frame || !appState) return null;
  const zoom = Number(appState.zoom?.value) || 1;
  const scrollX = Number(appState.scrollX) || 0;
  const scrollY = Number(appState.scrollY) || 0;
  return {
    left: ((Number(frame.x) || 0) + scrollX) * zoom,
    top: ((Number(frame.y) || 0) + scrollY) * zoom,
    width: Math.max(1, (Number(frame.width) || 1) * zoom),
    height: Math.max(1, (Number(frame.height) || 1) * zoom),
  };
}

export const PDF_PAGE_PRESETS = {
  auto: { id: "auto", zh: "自适应画框尺寸", en: "Match slide size" },
  "16:9": {
    id: "16:9",
    zh: "16:9 演示文稿",
    en: "16:9 Widescreen",
    widthPt: 960,
    heightPt: 540,
  },
  "a4-landscape": {
    id: "a4-landscape",
    zh: "A4 横向",
    en: "A4 Landscape",
    widthPt: 841.89,
    heightPt: 595.28,
  },
  "a4-portrait": {
    id: "a4-portrait",
    zh: "A4 纵向",
    en: "A4 Portrait",
    widthPt: 595.28,
    heightPt: 841.89,
  },
  "letter-landscape": {
    id: "letter-landscape",
    zh: "Letter 横向",
    en: "Letter Landscape",
    widthPt: 792,
    heightPt: 612,
  },
};

/**
 * Computes PDF page size (in points, 1 pt = 1/72 in) and centered content draw box.
 */
export function resolvePdfPageLayout(
  contentWidthPx,
  contentHeightPx,
  { pageSize = "auto", marginPt = 16 } = {}
) {
  const cw = Math.max(1, Number(contentWidthPx) || 1);
  const ch = Math.max(1, Number(contentHeightPx) || 1);
  const margin = Math.max(0, Number(marginPt) || 0);

  const preset = PDF_PAGE_PRESETS[pageSize];
  if (!preset || pageSize === "auto") {
    // Map CSS pixels at 96dpi -> 72dpi PDF points (0.75 factor), clamped to sensible PDF range
    const rawW = cw * 0.75;
    const rawH = ch * 0.75;
    const maxDim = 2400; // avoid excessively large PDF pages (> 33 inches)
    const minDim = 240;
    let scale = 1;
    if (Math.max(rawW, rawH) > maxDim) {
      scale = maxDim / Math.max(rawW, rawH);
    } else if (Math.max(rawW, rawH) < minDim) {
      scale = minDim / Math.max(rawW, rawH);
    }
    const drawW = Math.round(rawW * scale * 100) / 100;
    const drawH = Math.round(rawH * scale * 100) / 100;
    return {
      pageWidthPt: Math.round((drawW + margin * 2) * 100) / 100,
      pageHeightPt: Math.round((drawH + margin * 2) * 100) / 100,
      drawX: margin,
      drawY: margin,
      drawW,
      drawH,
    };
  }

  const pageWidthPt = preset.widthPt;
  const pageHeightPt = preset.heightPt;
  const availW = Math.max(20, pageWidthPt - margin * 2);
  const availH = Math.max(20, pageHeightPt - margin * 2);
  const fitScale = Math.min(availW / cw, availH / ch);
  const drawW = Math.round(cw * fitScale * 100) / 100;
  const drawH = Math.round(ch * fitScale * 100) / 100;
  const drawX = Math.round(((pageWidthPt - drawW) / 2) * 100) / 100;
  const drawY = Math.round(((pageHeightPt - drawH) / 2) * 100) / 100;

  return {
    pageWidthPt,
    pageHeightPt,
    drawX,
    drawY,
    drawW,
    drawH,
  };
}
