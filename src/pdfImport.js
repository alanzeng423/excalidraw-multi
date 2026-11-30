import * as pdfjsLib from "pdfjs-dist";
import { buildPdfCanvasElements } from "./pdfCore";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";

const MAX_CANVAS_SIDE = 3200;

function encodeCanvasPage(canvas) {
  try {
    const webp = canvas.toDataURL("image/webp", 0.9);
    if (webp && webp.startsWith("data:image/webp")) {
      return { mimeType: "image/webp", dataURL: webp };
    }
  } catch {}
  return {
    mimeType: "image/jpeg",
    dataURL: canvas.toDataURL("image/jpeg", 0.92),
  };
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
    scale = 1.5,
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
    const clampedScale = Math.min(
      scale,
      MAX_CANVAS_SIDE / Math.max(baseVp.width, baseVp.height, 1)
    );
    const viewport = page.getViewport({ scale: clampedScale });

    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    // Paint clean white paper background so pages remain crisp in Dark Mode too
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
