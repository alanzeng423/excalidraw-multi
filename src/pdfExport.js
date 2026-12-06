import { exportToCanvas, getCommonBounds } from "@excalidraw/excalidraw";
import { preloadSceneCjkFonts } from "./cjkFonts";
import { stripInlineMarkdown } from "./outlineCore";
import {
  collectElementsForFrame,
  extractOrderedFrames,
  resolvePdfPageLayout,
} from "./presentationCore";
import { buildPdfFromJpegPages } from "./pdfExportCore";

const MAX_CANVAS_EDGE_PX = 4096;

function canvasToJpegBytes(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error("Failed to encode canvas image as JPEG."));
          return;
        }
        try {
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        } catch (err) {
          reject(err);
        }
      },
      "image/jpeg",
      quality
    );
  });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Paints Canvas Markdown Cards (`embeddable` with `customData.type === "markdown"`)
 * onto the exported 2D canvas so Markdown notes appear cleanly in exported PDFs.
 */
function paintMarkdownCardsOnCanvas(
  ctx,
  elements,
  { originX, originY, scale, isDark }
) {
  const mdCards = elements.filter(
    (el) =>
      el &&
      !el.isDeleted &&
      el.type === "embeddable" &&
      (el.customData?.type === "markdown" || el.link?.startsWith("markdown://"))
  );
  if (mdCards.length === 0) return;

  for (const el of mdCards) {
    const x = (el.x - originX) * scale;
    const y = (el.y - originY) * scale;
    const w = Math.max(20, (el.width || 320) * scale);
    const h = Math.max(20, (el.height || 200) * scale);

    ctx.save();
    if (el.angle) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(el.angle);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }

    const radius = 10 * scale;
    drawRoundedRectPath(ctx, x, y, w, h, radius);
    const customBg =
      el.backgroundColor && el.backgroundColor !== "transparent"
        ? el.backgroundColor
        : null;
    ctx.fillStyle = customBg || (isDark ? "#1e1e26" : "#ffffff");
    ctx.fill();
    ctx.lineWidth = Math.max(1, 1.2 * scale);
    ctx.strokeStyle = isDark ? "#3e3e4e" : "#d4d4e0";
    ctx.stroke();

    ctx.clip();

    const padX = 16 * scale;
    const padY = 14 * scale;
    const maxW = Math.max(20, w - padX * 2);
    const textColor = isDark ? "#ececf4" : "#1e1e24";
    const mutedColor = isDark ? "#9e9eb4" : "#646478";
    const accentColor = "#6965db";

    const raw = String(el.customData?.markdown || "").replace(/\r\n?/g, "\n");
    const rawLines = raw.split("\n");
    let cy = y + padY;
    let inFence = false;

    for (const line of rawLines) {
      if (cy > y + h - padY) break;
      const trimmed = line.trim();
      if (/^```/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (!trimmed) {
        cy += 8 * scale;
        continue;
      }

      let fontSize = 13.5 * scale;
      let fontWeight = "400";
      let fontFamily =
        '"LXGW WenKai Screen", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      let color = textColor;
      let display = line;
      let indent = 0;

      if (inFence) {
        fontSize = 12 * scale;
        fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
        color = mutedColor;
        indent = 8 * scale;
      } else {
        const hm = line.match(/^(#{1,3})\s+(.+)$/);
        const tm = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
        const bm = line.match(/^\s*[-*+]\s+(.+)$/);
        const qm = line.match(/^\s*>\s+(.+)$/);
        if (hm) {
          const lvl = hm[1].length;
          fontSize = (lvl === 1 ? 20 : lvl === 2 ? 17 : 15) * scale;
          fontWeight = "700";
          display = stripInlineMarkdown(hm[2]);
        } else if (tm) {
          display = `${tm[1].toLowerCase() === "x" ? "☑" : "☐"} ${stripInlineMarkdown(tm[2])}`;
          indent = 6 * scale;
        } else if (bm) {
          display = `• ${stripInlineMarkdown(bm[1])}`;
          indent = 6 * scale;
        } else if (qm) {
          display = stripInlineMarkdown(qm[1]);
          color = mutedColor;
          indent = 12 * scale;
          ctx.fillStyle = accentColor;
          ctx.fillRect(x + padX, cy + 2 * scale, 2.5 * scale, fontSize * 1.1);
        } else {
          display = stripInlineMarkdown(line);
        }
      }

      ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
      ctx.fillStyle = color;
      ctx.textBaseline = "top";

      // Simple character-safe wrap (handles CJK & Latin equally well)
      let buf = "";
      const avail = Math.max(20, maxW - indent);
      const lineStep = fontSize * 1.42;
      for (const ch of display) {
        if (ctx.measureText(buf + ch).width > avail && buf.length > 0) {
          ctx.fillText(buf, x + padX + indent, cy);
          cy += lineStep;
          buf = ch;
          if (cy > y + h - padY) break;
        } else {
          buf += ch;
        }
      }
      if (buf && cy <= y + h - padY) {
        ctx.fillText(buf, x + padX + indent, cy);
        cy += lineStep;
      }
    }

    ctx.restore();
  }
}

function resolveBackgroundConfig(appState, themeMode) {
  const boardDark = appState?.theme === "dark";
  const isDark =
    themeMode === "dark" ? true : themeMode === "light" ? false : boardDark;

  let viewBackgroundColor = appState?.viewBackgroundColor || "#ffffff";
  if (themeMode === "light") {
    viewBackgroundColor = "#ffffff";
  } else if (themeMode === "dark") {
    viewBackgroundColor = "#ffffff"; // Excalidraw's dark export filter inverts #ffffff -> #121212
  }

  // Page outer margin color in PDF
  const pdfBgColor = isDark
    ? "#121212"
    : viewBackgroundColor && viewBackgroundColor !== "transparent"
      ? viewBackgroundColor
      : "#ffffff";

  return { isDark, viewBackgroundColor, pdfBgColor };
}

/**
 * Exports either selected Frames (one slide per page, with PDF bookmarks) or the full board
 * to a standards-compliant multi-page PDF binary.
 */
export async function exportBoardToPdf({
  elements,
  appState,
  files,
  title = "Board",
  mode = "frames", // "frames" | "full"
  frameIds = null, // optional ordered array of frame ids when mode === "frames"
  pageSize = "auto",
  scale = 2,
  marginPt = 16,
  themeMode = "canvas", // "canvas" | "light" | "dark"
  showFrameName = false,
  showFrameOutline = false,
  isZh = true,
  onProgress = null,
}) {
  const liveElements = (Array.isArray(elements) ? elements : []).filter(
    (el) => el && !el.isDeleted
  );
  if (liveElements.length === 0) {
    throw new Error(isZh ? "画板为空，无法导出 PDF。" : "Board is empty; nothing to export.");
  }

  // Ensure all CJK fonts referenced in the board are loaded before painting
  await preloadSceneCjkFonts(liveElements).catch(() => {});
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  const { isDark, viewBackgroundColor, pdfBgColor } = resolveBackgroundConfig(
    appState,
    themeMode
  );

  const pages = [];

  if (mode === "frames") {
    const allOrdered = extractOrderedFrames(liveElements, {
      isZh,
      includeHidden: true,
    });
    const byId = new Map(allOrdered.map((f) => [f.id, f]));
    const selectedFrames = Array.isArray(frameIds) && frameIds.length > 0
      ? frameIds.map((id) => byId.get(id)).filter(Boolean)
      : allOrdered.filter((f) => !f.hidden);

    if (selectedFrames.length === 0) {
      throw new Error(
        isZh
          ? "没有可导出的可见画框（Frame），请先勾选画框或切换到整板导出。"
          : "No visible Frames selected. Enable at least one Frame or switch to Full Board mode."
      );
    }

    for (let i = 0; i < selectedFrames.length; i += 1) {
      const slide = selectedFrames[i];
      onProgress?.({
        current: i + 1,
        total: selectedFrames.length,
        label: slide.name,
      });

      const frameElements = collectElementsForFrame(liveElements, slide.element);
      let usedScale = scale;

      const canvas = await exportToCanvas({
        elements: frameElements,
        appState: {
          ...(appState || {}),
          exportBackground: true,
          viewBackgroundColor,
          exportWithDarkMode: isDark,
          frameRendering: {
            enabled: true,
            name: Boolean(showFrameName),
            outline: Boolean(showFrameOutline),
            clip: true,
          },
        },
        files: files || {},
        exportPadding: 0,
        exportingFrame: slide.element,
        getDimensions: (w, h) => {
          const maxEdge = Math.max(1, w, h);
          const eff = Math.min(scale, MAX_CANVAS_EDGE_PX / maxEdge);
          usedScale = eff;
          return {
            width: Math.max(1, Math.round(w * eff)),
            height: Math.max(1, Math.round(h * eff)),
            scale: eff,
          };
        },
      });

      const ctx = canvas.getContext("2d");
      if (ctx) {
        paintMarkdownCardsOnCanvas(ctx, frameElements, {
          originX: slide.element.x || 0,
          originY: slide.element.y || 0,
          scale: usedScale,
          isDark,
        });
      }

      // Composite onto opaque canvas for crisp JPEG (no black alpha artifacts)
      const opaque = document.createElement("canvas");
      opaque.width = canvas.width;
      opaque.height = canvas.height;
      const octx = opaque.getContext("2d");
      octx.fillStyle = pdfBgColor;
      octx.fillRect(0, 0, opaque.width, opaque.height);
      octx.drawImage(canvas, 0, 0);

      const jpegBytes = await canvasToJpegBytes(opaque, 0.93);
      const layout = resolvePdfPageLayout(slide.width, slide.height, {
        pageSize,
        marginPt,
      });

      pages.push({
        jpegBytes,
        pixelWidth: opaque.width,
        pixelHeight: opaque.height,
        pageWidthPt: layout.pageWidthPt,
        pageHeightPt: layout.pageHeightPt,
        drawX: layout.drawX,
        drawY: layout.drawY,
        drawW: layout.drawW,
        drawH: layout.drawH,
        bgColor: pdfBgColor,
        bookmarkTitle: slide.name,
      });
    }
  } else {
    // Full board export as single high-DPI page
    onProgress?.({ current: 1, total: 1, label: title });

    const exportPadding = 24;
    const [minX, minY, maxX, maxY] = getCommonBounds(liveElements);
    const contentW = Math.max(1, maxX - minX + exportPadding * 2);
    const contentH = Math.max(1, maxY - minY + exportPadding * 2);
    let usedScale = scale;

    const canvas = await exportToCanvas({
      elements: liveElements,
      appState: {
        ...(appState || {}),
        exportBackground: true,
        viewBackgroundColor,
        exportWithDarkMode: isDark,
      },
      files: files || {},
      exportPadding,
      getDimensions: (w, h) => {
        const maxEdge = Math.max(1, w, h);
        const eff = Math.min(scale, MAX_CANVAS_EDGE_PX / maxEdge);
        usedScale = eff;
        return {
          width: Math.max(1, Math.round(w * eff)),
          height: Math.max(1, Math.round(h * eff)),
          scale: eff,
        };
      },
    });

    const ctx = canvas.getContext("2d");
    if (ctx) {
      paintMarkdownCardsOnCanvas(ctx, liveElements, {
        originX: minX - exportPadding,
        originY: minY - exportPadding,
        scale: usedScale,
        isDark,
      });
    }

    const opaque = document.createElement("canvas");
    opaque.width = canvas.width;
    opaque.height = canvas.height;
    const octx = opaque.getContext("2d");
    octx.fillStyle = pdfBgColor;
    octx.fillRect(0, 0, opaque.width, opaque.height);
    octx.drawImage(canvas, 0, 0);

    const jpegBytes = await canvasToJpegBytes(opaque, 0.93);
    const layout = resolvePdfPageLayout(contentW, contentH, {
      pageSize,
      marginPt,
    });

    pages.push({
      jpegBytes,
      pixelWidth: opaque.width,
      pixelHeight: opaque.height,
      pageWidthPt: layout.pageWidthPt,
      pageHeightPt: layout.pageHeightPt,
      drawX: layout.drawX,
      drawY: layout.drawY,
      drawW: layout.drawW,
      drawH: layout.drawH,
      bgColor: pdfBgColor,
      bookmarkTitle: title || "Board",
    });
  }

  return buildPdfFromJpegPages(pages, {
    title: title || "Excalidraw Board",
    creator: "excalidraw-multi",
  });
}

export function downloadPdfBytes(pdfBytes, filenameBase = "board") {
  const safeName = String(filenameBase || "board")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_")
    .slice(0, 120) || "board";
  const blob = new Blob([pdfBytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safeName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
