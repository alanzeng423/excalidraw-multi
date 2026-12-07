/**
 * Pure, Node-testable helpers for PDF import:
 * - File type detection
 * - Page range parsing ("1-5, 8, 10-12")
 * - Multi-page layout calculation (vertical / horizontal / grid)
 * - Building Excalidraw image + optional outline heading element specs
 */

export function isPdfFile(file) {
  if (!file) return false;
  if (file.type === "application/pdf") return true;
  return /\.pdf$/i.test(String(file.name || ""));
}

export function stripPdfExtension(fileName, fallback = "PDF") {
  const clean = String(fileName || "")
    .replace(/\.pdf$/i, "")
    .trim();
  return clean || fallback;
}

/**
 * Parse a human page range string such as "1-3, 5, 7-9" against totalPages.
 * Empty string or "all" selects every page 1..totalPages.
 */
export function parsePageRange(raw, totalPages) {
  const max = Math.max(0, Math.floor(Number(totalPages) || 0));
  if (max === 0) {
    return { valid: false, pages: [], error: "empty_pdf" };
  }

  const trimmed = String(raw ?? "").trim();
  if (!trimmed || /^all$/i.test(trimmed)) {
    return {
      valid: true,
      pages: Array.from({ length: max }, (_, i) => i + 1),
      error: null,
    };
  }

  const normalized = trimmed.replace(/[，、；;]/g, ",");
  const parts = normalized
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return { valid: false, pages: [], error: "invalid_syntax" };
  }

  const picked = new Set();
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+)\s*[-–—~]\s*(\d+)$/);
    if (rangeMatch) {
      let a = Number(rangeMatch[1]);
      let b = Number(rangeMatch[2]);
      if (a < 1 || b < 1 || a > max || b > max) {
        return { valid: false, pages: [], error: "out_of_range" };
      }
      if (a > b) [a, b] = [b, a];
      for (let p = a; p <= b; p += 1) picked.add(p);
      continue;
    }

    if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p < 1 || p > max) {
        return { valid: false, pages: [], error: "out_of_range" };
      }
      picked.add(p);
      continue;
    }

    return { valid: false, pages: [], error: "invalid_syntax" };
  }

  const pages = Array.from(picked).sort((a, b) => a - b);
  return pages.length > 0
    ? { valid: true, pages, error: null }
    : { valid: false, pages: [], error: "invalid_syntax" };
}

export const PDF_MAX_CANVAS_SIDE = 4096;
export const PDF_MAX_CANVAS_AREA = 16_000_000;

export function buildPdfDocumentParams(data, overrides = {}) {
  return {
    data,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
    iccUrl: "/pdfjs/iccs/",
    ...overrides,
  };
}

/**
 * Clamp requested PDF rasterization scale against both max edge length and total
 * pixel area (aligned with Excalidraw's ~16.7M px offscreen element cache limit).
 */
export function computePdfRenderScale(
  baseWidth,
  baseHeight,
  requestedScale = 3,
  { maxSide = PDF_MAX_CANVAS_SIDE, maxArea = PDF_MAX_CANVAS_AREA } = {}
) {
  const w = Math.max(1, Number(baseWidth) || 595);
  const h = Math.max(1, Number(baseHeight) || 842);
  const req = Math.max(0.5, Number(requestedScale) || 3);
  const bySide = maxSide / Math.max(w, h);
  const byArea = Math.sqrt(maxArea / (w * h));
  return Math.min(req, bySide, byArea);
}

/**
 * Compute canvas placement for rendered PDF pages.
 * Each input item has `{ pageNumber, width, height }`.
 */
export function computePdfPageLayout(
  pagesMeta,
  {
    layout = "vertical",
    startX = 72,
    startY = 120,
    targetWidth = 720,
    maxHeight = 1040,
    gap = 32,
    labelGap = 0,
    gridCols = 3,
  } = {}
) {
  if (!Array.isArray(pagesMeta) || pagesMeta.length === 0) return [];

  const sized = pagesMeta.map((p) => {
    const rawW = Math.max(1, Number(p.width) || 595);
    const rawH = Math.max(1, Number(p.height) || 842);
    const scale = Math.min(targetWidth / rawW, maxHeight / rawH);
    return {
      ...p,
      displayWidth: Math.round(rawW * scale),
      displayHeight: Math.round(rawH * scale),
    };
  });

  if (layout === "horizontal") {
    let cursorX = Math.round(startX);
    const topY = Math.round(startY + labelGap);
    return sized.map((p) => {
      const placed = {
        ...p,
        x: cursorX,
        y: topY,
        width: p.displayWidth,
        height: p.displayHeight,
      };
      cursorX += p.displayWidth + gap;
      return placed;
    });
  }

  if (layout === "grid") {
    const cols = Math.max(1, Math.floor(gridCols));
    const colWidth = Math.max(...sized.map((p) => p.displayWidth));
    const placed = [];
    let cursorY = Math.round(startY + labelGap);

    for (let rowStart = 0; rowStart < sized.length; rowStart += cols) {
      const rowItems = sized.slice(rowStart, rowStart + cols);
      let rowMaxH = 0;
      for (let c = 0; c < rowItems.length; c += 1) {
        const p = rowItems[c];
        const x = Math.round(
          startX + c * (colWidth + gap) + (colWidth - p.displayWidth) / 2
        );
        placed.push({
          ...p,
          x,
          y: cursorY,
          width: p.displayWidth,
          height: p.displayHeight,
        });
        if (p.displayHeight > rowMaxH) rowMaxH = p.displayHeight;
      }
      cursorY += rowMaxH + gap + labelGap;
    }
    return placed;
  }

  // Default: vertical stack (OneNote / GoodNotes style)
  const maxW = Math.max(...sized.map((p) => p.displayWidth));
  let cursorY = Math.round(startY + labelGap);
  return sized.map((p) => {
    const x = Math.round(startX + (maxW - p.displayWidth) / 2);
    const placed = {
      ...p,
      x,
      y: cursorY,
      width: p.displayWidth,
      height: p.displayHeight,
    };
    cursorY += p.displayHeight + gap + labelGap;
    return placed;
  });
}

/**
 * Build Excalidraw element specs and BinaryFiles map from rendered PDF pages.
 */
export function buildPdfCanvasElements(
  renderedPages,
  {
    fileName = "document.pdf",
    layout = "vertical",
    startX = 72,
    startY = 120,
    locked = true,
    addPageHeadings = false,
    isZh = true,
    isDark = false,
    cjkFont = "lxgw-wenkai",
    fontFamily = 5,
    idPrefix = "pdf",
    now = Date.now(),
  } = {}
) {
  const labelGap = addPageHeadings ? 38 : 0;
  const placed = computePdfPageLayout(renderedPages, {
    layout,
    startX,
    startY,
    targetWidth: layout === "grid" ? 560 : 720,
    maxHeight: layout === "grid" ? 820 : 1040,
    gap: 32,
    labelGap,
    gridCols: 3,
  });

  const elementSpecs = [];
  const files = {};
  let firstElementId = null;

  for (const page of placed) {
    const fileId = `${idPrefix}_f_${page.pageNumber}_${now.toString(36)}`;
    const imgId = `${idPrefix}_p_${page.pageNumber}_${now.toString(36)}`;
    if (!firstElementId) firstElementId = imgId;

    files[fileId] = {
      id: fileId,
      mimeType: page.mimeType || "image/png",
      dataURL: page.dataURL,
      created: now,
      lastRetrieved: now,
    };

    if (addPageHeadings) {
      const headingText = isZh
        ? `### 第 ${page.pageNumber} 页`
        : `### Page ${page.pageNumber}`;
      elementSpecs.push({
        type: "text",
        id: `${idPrefix}_h_${page.pageNumber}_${now.toString(36)}`,
        x: page.x,
        y: page.y - 30,
        width: 180,
        height: 24,
        text: headingText,
        originalText: headingText,
        fontSize: 16,
        fontFamily: Number(fontFamily) || 5,
        textAlign: "left",
        verticalAlign: "top",
        strokeColor: isDark ? "#a8a5ff" : "#5b57d6",
        lineHeight: 1.25,
        autoResize: true,
        locked: false,
        customData: {
          cjkFont,
          source: "pdf-heading",
          fileName,
          pageNumber: page.pageNumber,
        },
      });
    }

    elementSpecs.push({
      type: "image",
      id: imgId,
      x: page.x,
      y: page.y,
      width: page.width,
      height: page.height,
      fileId,
      status: "saved",
      scale: [1, 1],
      strokeColor: "transparent",
      backgroundColor: "transparent",
      locked: Boolean(locked),
      customData: {
        source: "pdf",
        fileName,
        pageNumber: page.pageNumber,
      },
    });
  }

  return {
    elementSpecs,
    files,
    firstElementId,
    renderedCount: placed.length,
  };
}
