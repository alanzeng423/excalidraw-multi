/**
 * Pure geometry, snapping, and batch size-matching engine for
 * PowerPoint-style Smart Guides on Excalidraw canvases:
 *  - Drag alignment guides (left / center / right, top / middle / bottom)
 *  - Multi-block equal spacing guides (horizontal & vertical gaps with distance)
 *  - Resize / draw equal-width & equal-height guides + exact snap targets
 *  - Batch multi-select Match Width / Match Height / Match Size
 */

const STORAGE_KEY = "excalidraw-multi:smart-guides";

const ELIGIBLE_GUIDE_TYPES = new Set([
  "rectangle",
  "diamond",
  "ellipse",
  "image",
  "frame",
  "magicframe",
  "embeddable",
  "text",
]);

const RESIZABLE_BLOCK_TYPES = new Set([
  "rectangle",
  "diamond",
  "ellipse",
  "image",
  "frame",
  "magicframe",
  "embeddable",
]);

export function getSmartGuidesEnabled() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch {}
  return true; // Enabled by default
}

export function setSmartGuidesEnabled(enabled) {
  const next = Boolean(enabled);
  try {
    localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {}
  return next;
}

export function getElementBox(el) {
  if (!el) return null;
  const x1 = Number(el.x) || 0;
  const y1 = Number(el.y) || 0;
  const w = Number(el.width) || 0;
  const h = Number(el.height) || 0;
  const left = w >= 0 ? x1 : x1 + w;
  const right = w >= 0 ? x1 + w : x1;
  const top = h >= 0 ? y1 : y1 + h;
  const bottom = h >= 0 ? y1 + h : y1;
  const width = right - left;
  const height = bottom - top;
  return {
    id: el.id,
    left,
    right,
    top,
    bottom,
    width,
    height,
    cx: left + width / 2,
    cy: top + height / 2,
  };
}

export function getGroupBox(elements) {
  const boxes = (Array.isArray(elements) ? elements : [])
    .map(getElementBox)
    .filter((b) => b && (b.width > 0 || b.height > 0));
  if (boxes.length === 0) return null;
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const b of boxes) {
    if (b.left < left) left = b.left;
    if (b.right > right) right = b.right;
    if (b.top < top) top = b.top;
    if (b.bottom > bottom) bottom = b.bottom;
  }
  const width = right - left;
  const height = bottom - top;
  return {
    left,
    right,
    top,
    bottom,
    width,
    height,
    cx: left + width / 2,
    cy: top + height / 2,
  };
}

export function collectReferenceBoxes(
  elements,
  excludeIds = new Set(),
  viewportBox = null
) {
  const out = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el || el.isDeleted) continue;
    if (excludeIds.has(el.id)) continue;
    if (el.containerId) continue; // skip bound text inside shapes
    if (el.customData?.isPlaceholder) continue;
    if (!ELIGIBLE_GUIDE_TYPES.has(el.type)) continue;
    const box = getElementBox(el);
    if (!box || box.width < 2 || box.height < 2) continue;
    if (viewportBox) {
      const margin = 400;
      if (
        box.right < viewportBox.left - margin ||
        box.left > viewportBox.right + margin ||
        box.bottom < viewportBox.top - margin ||
        box.top > viewportBox.bottom + margin
      ) {
        continue;
      }
    }
    out.push(box);
  }
  return out;
}

function rangesOverlap(a1, a2, b1, b2, pad = 20) {
  return a1 <= b2 + pad && b1 <= a2 + pad;
}

function collectAlignmentGuides(activeBox, refBoxes, tol) {
  const lines = [];
  const xTargets = [
    { key: "left", val: activeBox.left },
    { key: "cx", val: activeBox.cx },
    { key: "right", val: activeBox.right },
  ];
  const yTargets = [
    { key: "top", val: activeBox.top },
    { key: "cy", val: activeBox.cy },
    { key: "bottom", val: activeBox.bottom },
  ];

  // Vertical guide lines (constant X)
  const vBuckets = new Map(); // roundedX -> { x, minY, maxY, kind }
  for (const ref of refBoxes) {
    const refXs = [
      { key: "left", val: ref.left },
      { key: "cx", val: ref.cx },
      { key: "right", val: ref.right },
    ];
    for (const ax of xTargets) {
      for (const rx of refXs) {
        if (Math.abs(ax.val - rx.val) <= tol) {
          const bucketKey = Math.round(rx.val * 2);
          const minY = Math.min(activeBox.top, ref.top);
          const maxY = Math.max(activeBox.bottom, ref.bottom);
          const prev = vBuckets.get(bucketKey);
          const kind = ax.key === "cx" && rx.key === "cx" ? "center" : "edge";
          if (!prev) {
            vBuckets.set(bucketKey, { x: rx.val, minY, maxY, kind });
          } else {
            prev.minY = Math.min(prev.minY, minY);
            prev.maxY = Math.max(prev.maxY, maxY);
            if (kind === "center") prev.kind = "center";
          }
        }
      }
    }
  }
  for (const g of vBuckets.values()) {
    lines.push({
      orientation: "vertical",
      x: g.x,
      y1: g.minY,
      y2: g.maxY,
      kind: g.kind,
    });
  }

  // Horizontal guide lines (constant Y)
  const hBuckets = new Map();
  for (const ref of refBoxes) {
    const refYs = [
      { key: "top", val: ref.top },
      { key: "cy", val: ref.cy },
      { key: "bottom", val: ref.bottom },
    ];
    for (const ay of yTargets) {
      for (const ry of refYs) {
        if (Math.abs(ay.val - ry.val) <= tol) {
          const bucketKey = Math.round(ry.val * 2);
          const minX = Math.min(activeBox.left, ref.left);
          const maxX = Math.max(activeBox.right, ref.right);
          const prev = hBuckets.get(bucketKey);
          const kind = ay.key === "cy" && ry.key === "cy" ? "center" : "edge";
          if (!prev) {
            hBuckets.set(bucketKey, { y: ry.val, minX, maxX, kind });
          } else {
            prev.minX = Math.min(prev.minX, minX);
            prev.maxX = Math.max(prev.maxX, maxX);
            if (kind === "center") prev.kind = "center";
          }
        }
      }
    }
  }
  for (const g of hBuckets.values()) {
    lines.push({
      orientation: "horizontal",
      y: g.y,
      x1: g.minX,
      x2: g.maxX,
      kind: g.kind,
    });
  }

  return lines;
}

function findEqualSpacingGuides(activeBox, refBoxes, threshold) {
  const spacingGuides = [];
  let bestSnapDx = null;
  let bestSnapDxDist = threshold + 1;
  let bestSnapDy = null;
  let bestSnapDyDist = threshold + 1;

  // 1. Horizontal equal spacing among row-overlapping blocks
  const rowRefs = refBoxes
    .filter((r) => rangesOverlap(activeBox.top, activeBox.bottom, r.top, r.bottom, 16))
    .sort((a, b) => a.left - b.left);

  if (rowRefs.length >= 2) {
    const leftNeighbors = rowRefs.filter((r) => r.right <= activeBox.left + threshold);
    const rightNeighbors = rowRefs.filter((r) => r.left >= activeBox.right - threshold);

    let bestH = null; // { err, dx, segments }

    // Pattern A: [L] -- [Active] -- [R]
    if (leftNeighbors.length > 0 && rightNeighbors.length > 0) {
      const L = leftNeighbors[leftNeighbors.length - 1];
      const R = rightNeighbors[0];
      const gap = (R.left - L.right - activeBox.width) / 2;
      if (gap >= 4) {
        const targetLeft = L.right + gap;
        const dx = targetLeft - activeBox.left;
        const err = Math.abs(dx);
        if (err <= threshold && (!bestH || err < bestH.err)) {
          const midY = (Math.max(activeBox.top, Math.min(L.top, R.top)) +
            Math.min(activeBox.bottom, Math.max(L.bottom, R.bottom))) / 2;
          const y = Number.isFinite(midY) ? midY : activeBox.cy;
          bestH = {
            err,
            dx,
            gap: Math.round(gap),
            segments: [
              { orientation: "horizontal", x1: L.right, x2: targetLeft, y, distance: Math.round(gap) },
              {
                orientation: "horizontal",
                x1: targetLeft + activeBox.width,
                x2: R.left,
                y,
                distance: Math.round(gap),
              },
            ],
          };
        }
      }
    }

    // Pattern B: [A] -- [B] -- [Active]
    if (leftNeighbors.length >= 2) {
      const A = leftNeighbors[leftNeighbors.length - 2];
      const B = leftNeighbors[leftNeighbors.length - 1];
      const gap = B.left - A.right;
      if (gap >= 4) {
        const targetLeft = B.right + gap;
        const dx = targetLeft - activeBox.left;
        const err = Math.abs(dx);
        if (err <= threshold && (!bestH || err < bestH.err)) {
          const y = activeBox.cy;
          bestH = {
            err,
            dx,
            gap: Math.round(gap),
            segments: [
              { orientation: "horizontal", x1: A.right, x2: B.left, y, distance: Math.round(gap) },
              { orientation: "horizontal", x1: B.right, x2: targetLeft, y, distance: Math.round(gap) },
            ],
          };
        }
      }
    }

    // Pattern C: [Active] -- [A] -- [B]
    if (rightNeighbors.length >= 2) {
      const A = rightNeighbors[0];
      const B = rightNeighbors[1];
      const gap = B.left - A.right;
      if (gap >= 4) {
        const targetLeft = A.left - gap - activeBox.width;
        const dx = targetLeft - activeBox.left;
        const err = Math.abs(dx);
        if (err <= threshold && (!bestH || err < bestH.err)) {
          const y = activeBox.cy;
          bestH = {
            err,
            dx,
            gap: Math.round(gap),
            segments: [
              {
                orientation: "horizontal",
                x1: targetLeft + activeBox.width,
                x2: A.left,
                y,
                distance: Math.round(gap),
              },
              { orientation: "horizontal", x1: A.right, x2: B.left, y, distance: Math.round(gap) },
            ],
          };
        }
      }
    }

    if (bestH) {
      bestSnapDx = bestH.dx;
      bestSnapDxDist = bestH.err;
      spacingGuides.push(...bestH.segments);
    }
  }

  // 2. Vertical equal spacing among column-overlapping blocks
  const colRefs = refBoxes
    .filter((r) => rangesOverlap(activeBox.left, activeBox.right, r.left, r.right, 16))
    .sort((a, b) => a.top - b.top);

  if (colRefs.length >= 2) {
    const topNeighbors = colRefs.filter((r) => r.bottom <= activeBox.top + threshold);
    const bottomNeighbors = colRefs.filter((r) => r.top >= activeBox.bottom - threshold);

    let bestV = null;

    // Pattern A: [T] / [Active] / [B]
    if (topNeighbors.length > 0 && bottomNeighbors.length > 0) {
      const T = topNeighbors[topNeighbors.length - 1];
      const B = bottomNeighbors[0];
      const gap = (B.top - T.bottom - activeBox.height) / 2;
      if (gap >= 4) {
        const targetTop = T.bottom + gap;
        const dy = targetTop - activeBox.top;
        const err = Math.abs(dy);
        if (err <= threshold && (!bestV || err < bestV.err)) {
          const x = activeBox.cx;
          bestV = {
            err,
            dy,
            gap: Math.round(gap),
            segments: [
              { orientation: "vertical", y1: T.bottom, y2: targetTop, x, distance: Math.round(gap) },
              {
                orientation: "vertical",
                y1: targetTop + activeBox.height,
                y2: B.top,
                x,
                distance: Math.round(gap),
              },
            ],
          };
        }
      }
    }

    // Pattern B: [A] / [B] / [Active]
    if (topNeighbors.length >= 2) {
      const A = topNeighbors[topNeighbors.length - 2];
      const B = topNeighbors[topNeighbors.length - 1];
      const gap = B.top - A.bottom;
      if (gap >= 4) {
        const targetTop = B.bottom + gap;
        const dy = targetTop - activeBox.top;
        const err = Math.abs(dy);
        if (err <= threshold && (!bestV || err < bestV.err)) {
          const x = activeBox.cx;
          bestV = {
            err,
            dy,
            gap: Math.round(gap),
            segments: [
              { orientation: "vertical", y1: A.bottom, y2: B.top, x, distance: Math.round(gap) },
              { orientation: "vertical", y1: B.bottom, y2: targetTop, x, distance: Math.round(gap) },
            ],
          };
        }
      }
    }

    // Pattern C: [Active] / [A] / [B]
    if (bottomNeighbors.length >= 2) {
      const A = bottomNeighbors[0];
      const B = bottomNeighbors[1];
      const gap = B.top - A.bottom;
      if (gap >= 4) {
        const targetTop = A.top - gap - activeBox.height;
        const dy = targetTop - activeBox.top;
        const err = Math.abs(dy);
        if (err <= threshold && (!bestV || err < bestV.err)) {
          const x = activeBox.cx;
          bestV = {
            err,
            dy,
            gap: Math.round(gap),
            segments: [
              {
                orientation: "vertical",
                y1: targetTop + activeBox.height,
                y2: A.top,
                x,
                distance: Math.round(gap),
              },
              { orientation: "vertical", y1: A.bottom, y2: B.top, x, distance: Math.round(gap) },
            ],
          };
        }
      }
    }

    if (bestV) {
      bestSnapDy = bestV.dy;
      bestSnapDyDist = bestV.err;
      spacingGuides.push(...bestV.segments);
    }
  }

  return {
    spacingGuides,
    snapDx: bestSnapDx,
    snapDxDist: bestSnapDxDist,
    snapDy: bestSnapDy,
    snapDyDist: bestSnapDyDist,
  };
}

/**
 * Compute alignment lines & equal-spacing rulers during element drag.
 */
export function computeDragGuides(activeBox, refBoxes, threshold = 6) {
  if (!activeBox || !Array.isArray(refBoxes) || refBoxes.length === 0) {
    return {
      alignmentLines: [],
      spacingGuides: [],
      sizeGuides: [],
      dx: 0,
      dy: 0,
    };
  }

  const tol = Math.max(1.5, Number(threshold) || 6);
  const alignmentLines = collectAlignmentGuides(activeBox, refBoxes, tol * 0.65);
  const spacing = findEqualSpacingGuides(activeBox, refBoxes, tol);

  return {
    alignmentLines,
    spacingGuides: spacing.spacingGuides,
    sizeGuides: [],
    dx: spacing.snapDx || 0,
    dy: spacing.snapDy || 0,
  };
}

/**
 * Compute PowerPoint-style equal-width / equal-height rulers + exact snap
 * dimensions while resizing an existing element or drawing a new block.
 */
export function computeResizeGuides(
  activeBox,
  refBoxes,
  threshold = 6,
  { anchorBox = null } = {}
) {
  if (!activeBox || !Array.isArray(refBoxes) || refBoxes.length === 0) {
    return {
      alignmentLines: [],
      spacingGuides: [],
      sizeGuides: [],
      snapBox: null,
    };
  }

  const tol = Math.max(1.5, Number(threshold) || 6);
  const changingW =
    !anchorBox || Math.abs(activeBox.width - anchorBox.width) > 0.5;
  const changingH =
    !anchorBox || Math.abs(activeBox.height - anchorBox.height) > 0.5;

  let matchedWidth = null;
  let matchedWidthRefs = [];
  if (changingW && activeBox.width >= 8) {
    let bestErr = tol + 0.001;
    for (const ref of refBoxes) {
      const err = Math.abs(ref.width - activeBox.width);
      if (err < bestErr) {
        bestErr = err;
        matchedWidth = ref.width;
      }
    }
    if (matchedWidth !== null) {
      matchedWidthRefs = refBoxes
        .filter((r) => Math.abs(r.width - matchedWidth) <= 0.75)
        .sort(
          (a, b) =>
            Math.hypot(a.cx - activeBox.cx, a.cy - activeBox.cy) -
            Math.hypot(b.cx - activeBox.cx, b.cy - activeBox.cy)
        )
        .slice(0, 3);
    }
  }

  let matchedHeight = null;
  let matchedHeightRefs = [];
  if (changingH && activeBox.height >= 8) {
    let bestErr = tol + 0.001;
    for (const ref of refBoxes) {
      const err = Math.abs(ref.height - activeBox.height);
      if (err < bestErr) {
        bestErr = err;
        matchedHeight = ref.height;
      }
    }
    if (matchedHeight !== null) {
      matchedHeightRefs = refBoxes
        .filter((r) => Math.abs(r.height - matchedHeight) <= 0.75)
        .sort(
          (a, b) =>
            Math.hypot(a.cx - activeBox.cx, a.cy - activeBox.cy) -
            Math.hypot(b.cx - activeBox.cx, b.cy - activeBox.cy)
        )
        .slice(0, 3);
    }
  }

  let nextLeft = activeBox.left;
  let nextTop = activeBox.top;
  let nextWidth = activeBox.width;
  let nextHeight = activeBox.height;

  if (matchedWidth !== null) {
    const leftFixed =
      !anchorBox ||
      Math.abs(activeBox.left - anchorBox.left) <=
        Math.abs(activeBox.right - anchorBox.right);
    nextWidth = matchedWidth;
    if (!leftFixed) {
      nextLeft = activeBox.right - matchedWidth;
    }
  }

  if (matchedHeight !== null) {
    const topFixed =
      !anchorBox ||
      Math.abs(activeBox.top - anchorBox.top) <=
        Math.abs(activeBox.bottom - anchorBox.bottom);
    nextHeight = matchedHeight;
    if (!topFixed) {
      nextTop = activeBox.bottom - matchedHeight;
    }
  }

  const snappedActiveBox = {
    id: activeBox.id,
    left: nextLeft,
    right: nextLeft + nextWidth,
    top: nextTop,
    bottom: nextTop + nextHeight,
    width: nextWidth,
    height: nextHeight,
    cx: nextLeft + nextWidth / 2,
    cy: nextTop + nextHeight / 2,
  };

  const sizeGuides = [];
  if (matchedWidth !== null && matchedWidthRefs.length > 0) {
    sizeGuides.push({
      axis: "width",
      value: Math.round(matchedWidth),
      boxes: [snappedActiveBox, ...matchedWidthRefs],
    });
  }
  if (matchedHeight !== null && matchedHeightRefs.length > 0) {
    sizeGuides.push({
      axis: "height",
      value: Math.round(matchedHeight),
      boxes: [snappedActiveBox, ...matchedHeightRefs],
    });
  }

  const alignmentLines = collectAlignmentGuides(snappedActiveBox, refBoxes, tol * 0.65);

  const hasSnap = matchedWidth !== null || matchedHeight !== null;
  return {
    alignmentLines,
    spacingGuides: [],
    sizeGuides,
    snapBox: hasSnap ? snappedActiveBox : null,
  };
}

/**
 * Filter selected elements that are eligible for one-click Match Width / Height / Size.
 */
export function getSelectedResizableBlocks(allElements, selectedElementIds) {
  if (!Array.isArray(allElements) || !selectedElementIds) return [];
  const out = [];
  for (const el of allElements) {
    if (!el || el.isDeleted) continue;
    if (!selectedElementIds[el.id]) continue;
    if (el.locked) continue;
    if (el.containerId) continue;
    if (!RESIZABLE_BLOCK_TYPES.has(el.type)) continue;
    out.push(el);
  }
  return out;
}

/**
 * Unify width, height, or both across 2+ selected blocks using the maximum
 * dimension among the selection so container labels never clip or overflow.
 * Also re-centers any bound text elements inside resized containers.
 */
export function buildMatchedSizeElements(
  allElements,
  selectedElementIds,
  mode = "width",
  now = Date.now()
) {
  const targets = getSelectedResizableBlocks(allElements, selectedElementIds);
  if (targets.length < 2) {
    return { changed: false, elements: allElements, targetWidth: null, targetHeight: null };
  }

  const maxWidth = Math.max(...targets.map((el) => Math.abs(el.width || 0)));
  const maxHeight = Math.max(...targets.map((el) => Math.abs(el.height || 0)));
  const applyW = mode === "width" || mode === "both";
  const applyH = mode === "height" || mode === "both";

  const targetIds = new Set(targets.map((el) => el.id));
  const updatedById = new Map();
  let changed = false;

  const pass1 = allElements.map((el) => {
    if (!el || el.isDeleted || !targetIds.has(el.id)) return el;
    const curW = Math.abs(el.width || 0);
    const curH = Math.abs(el.height || 0);
    const nextW = applyW ? maxWidth : curW;
    const nextH = applyH ? maxHeight : curH;
    if (Math.abs(nextW - curW) < 0.5 && Math.abs(nextH - curH) < 0.5) {
      return el;
    }
    changed = true;
    const updated = {
      ...el,
      width: nextW,
      height: nextH,
      version: (el.version || 0) + 1,
      versionNonce: Math.floor(Math.random() * 2147483647),
      updated: now,
    };
    updatedById.set(el.id, updated);
    return updated;
  });

  if (!changed) {
    return {
      changed: false,
      elements: allElements,
      targetWidth: applyW ? maxWidth : null,
      targetHeight: applyH ? maxHeight : null,
    };
  }

  // Re-center bound text labels inside any resized container shapes
  const finalElements = pass1.map((el) => {
    if (!el || el.isDeleted || el.type !== "text" || !el.containerId) return el;
    const container = updatedById.get(el.containerId);
    if (!container) return el;
    const pad = 10;
    const nextX = container.x + (container.width - (el.width || 0)) / 2;
    let nextY = container.y + (container.height - (el.height || 0)) / 2;
    if (el.verticalAlign === "top") nextY = container.y + pad;
    else if (el.verticalAlign === "bottom") {
      nextY = container.y + container.height - (el.height || 0) - pad;
    }
    return {
      ...el,
      x: nextX,
      y: nextY,
      version: (el.version || 0) + 1,
      versionNonce: Math.floor(Math.random() * 2147483647),
      updated: now,
    };
  });

  return {
    changed: true,
    elements: finalElements,
    targetWidth: applyW ? Math.round(maxWidth) : null,
    targetHeight: applyH ? Math.round(maxHeight) : null,
  };
}
