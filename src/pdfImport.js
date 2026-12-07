import * as pdfjsLib from "pdfjs-dist";
import {
  buildPdfCanvasElements,
  computePdfRenderScale,
  PDF_MAX_CANVAS_AREA,
  PDF_MAX_CANVAS_SIDE,
} from "./pdfCore";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";

// ~2.5 MiB binary threshold in base64 DataURL length before falling back from lossless PNG to high-quality WebP/JPEG
const MAX_PNG_DATAURL_LENGTH = 3_400_000;

function encodeCanvasPage(canvas) {
  let png = "";
  try {
    png = canvas.toDataURL("image/png");
    if (png && png.startsWith("data:image/png") && png.length <= MAX_PNG_DATAURL_LENGTH) {
      return { mimeType: "image/png", dataURL: png };
    }
  } catch {}

  try {
    const webp = canvas.toDataURL("image/webp", 0.95);
    if (webp && webp.startsWith("data:image/webp")) {
      if (png && png.length <= webp.length) {
        return { mimeType: "image/png", dataURL: png };
      }
      return { mimeType: "image/webp", dataURL: webp };
    }
  } catch {}

  const jpeg = canvas.toDataURL("image/jpeg", 0.95);
  if (png && png.length <= jpeg.length) {
    return { mimeType: "image/png", dataURL: png };
  }
  return { mimeType: "image/jpeg", dataURL: jpeg };
}

export async function inspectPdfFile(file) {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
  });
  const pdfDoc = await loadingTask.promise;
  const firstPage = await pdfDoc.getPage(1);
  const vp = firstPage.getViewport({ scale: 1 });
  firstPage.cleanup();
  return {
    pdfDoc,
    numPages: pdfDoc.numPages,
    fileName: file.name || "document.pdf",
    firstPageSize: { width: vp.width, height: vp.height },
  };
}

export async function renderPdfPagesToExcalidraw(
  pdfDoc,
  {
    fileName = "document.pdf",
    pageNumbers,
    scale = 3,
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
    onProgress,
    signal,
  } = {}
) {
  const targets =
    Array.isArray(pageNumbers) && pageNumbers.length > 0
      ? pageNumbers
      : Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);

  const renderedPages = [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });

  for (let i = 0; i < targets.length; i += 1) {
    if (signal?.aborted) {
      throw new DOMException("PDF import cancelled", "AbortError");
    }

    const pageNumber = targets[i];
    onProgress?.({ current: i + 1, total: targets.length, pageNumber });

    const page = await pdfDoc.getPage(pageNumber);
    const baseVp = page.getViewport({ scale: 1 });
    const clampedScale = computePdfRenderScale(baseVp.width, baseVp.height, scale, {
      maxSide: PDF_MAX_CANVAS_SIDE,
      maxArea: PDF_MAX_CANVAS_AREA,
    });
    const viewport = page.getViewport({ scale: clampedScale });

    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    // Paint clean white paper background so pages remain crisp in Dark Mode too
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      background: "#ffffff",
    }).promise;

    const { mimeType, dataURL } = encodeCanvasPage(canvas);
    renderedPages.push({
      pageNumber,
      width: baseVp.width,
      height: baseVp.height,
      mimeType,
      dataURL,
    });

    page.cleanup();
    // Yield to browser paint loop so progress UI & Cancel stay responsive
    await new Promise((r) => setTimeout(r, 0));
  }

  canvas.width = 0;
  canvas.height = 0;

  return buildPdfCanvasElements(renderedPages, {
    fileName,
    layout,
    startX,
    startY,
    locked,
    addPageHeadings,
    isZh,
    isDark,
    cjkFont,
    fontFamily,
    idPrefix,
  });
}
