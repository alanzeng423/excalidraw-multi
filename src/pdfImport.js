import * as pdfjsLib from "pdfjs-dist";
import {
  buildPdfCanvasElements,
  buildPdfDocumentParams,
  computePdfRenderScale,
  PDF_MAX_CANVAS_AREA,
  PDF_MAX_CANVAS_SIDE,
} from "./pdfCore.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.js";

// ~2.5 MiB binary threshold in base64 DataURL length before falling back from lossless PNG to high-quality WebP/JPEG
const MAX_PNG_DATAURL_LENGTH = 3_400_000;

function createAbortError() {
  return new DOMException("PDF import cancelled", "AbortError");
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function isRenderCancelError(err) {
  return (
    err?.name === "AbortError" ||
    err?.name === "RenderingCancelledException" ||
    err instanceof pdfjsLib.RenderingCancelledException
  );
}

async function assertPageImagesDecoded(page, pageNumber, isZh, signal) {
  if (typeof page?.getOperatorList !== "function") return;
  throwIfAborted(signal);
  const opList = await page.getOperatorList();
  throwIfAborted(signal);
  const fnArray = opList?.fnArray || [];
  const argsArray = opList?.argsArray || [];
  const paintImgOp = pdfjsLib.OPS?.paintImageXObject ?? 85;
  const paintImgRepeatOp = pdfjsLib.OPS?.paintImageXObjectRepeat ?? 88;
  const failedIds = new Set();

  for (let i = 0; i < fnArray.length; i += 1) {
    const op = fnArray[i];
    if (op !== paintImgOp && op !== paintImgRepeatOp) continue;
    const objId = argsArray[i]?.[0];
    if (typeof objId !== "string" || !objId) continue;
    const store = objId.startsWith("g_") ? page.commonObjs : page.objs;
    if (!store || typeof store.has !== "function" || !store.has(objId)) continue;
    try {
      const data = store.get(objId);
      if (data == null) failedIds.add(objId);
    } catch {
      failedIds.add(objId);
    }
  }

  if (failedIds.size > 0) {
    throw new Error(
      isZh
        ? `第 ${pageNumber} 页有 ${failedIds.size} 张内嵌图片无法解码（可能缺少解码器或图片数据损坏），已中止导入以避免生成空白页。`
        : `Page ${pageNumber} contains ${failedIds.size} embedded image(s) that could not be decoded; import aborted to avoid blank pages.`
    );
  }
}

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

export async function inspectPdfFile(file, options = {}) {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument(
    buildPdfDocumentParams(new Uint8Array(buf), options)
  );
  // In PDF.js 6 only the loading task can tear down the worker; the document
  // proxy has no destroy(). Hand callers a disposer and clean up on failure.
  const dispose = () => {
    loadingTask.destroy().catch(() => {});
  };
  let pdfDoc;
  let vp;
  try {
    pdfDoc = await loadingTask.promise;
    const firstPage = await pdfDoc.getPage(1);
    vp = firstPage.getViewport({ scale: 1 });
    firstPage.cleanup();
  } catch (err) {
    dispose();
    throw err;
  }
  return {
    pdfDoc,
    dispose,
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
  throwIfAborted(signal);

  const targets =
    Array.isArray(pageNumbers) && pageNumbers.length > 0
      ? pageNumbers
      : Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);

  const renderedPages = [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  let activeRenderTask = null;

  const onAbort = () => {
    try {
      activeRenderTask?.cancel?.();
    } catch {}
  };
  if (signal && typeof signal.addEventListener === "function") {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    for (let i = 0; i < targets.length; i += 1) {
      throwIfAborted(signal);

      const pageNumber = targets[i];
      onProgress?.({ current: i + 1, total: targets.length, pageNumber });

      const page = await pdfDoc.getPage(pageNumber);
      try {
        throwIfAborted(signal);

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

        throwIfAborted(signal);
        activeRenderTask = page.render({
          canvasContext: ctx,
          viewport,
          background: "#ffffff",
        });

        try {
          await activeRenderTask.promise;
        } catch (err) {
          if (signal?.aborted || isRenderCancelError(err)) {
            throw createAbortError();
          }
          throw err;
        } finally {
          activeRenderTask = null;
        }

        throwIfAborted(signal);
        await assertPageImagesDecoded(page, pageNumber, isZh, signal);
        throwIfAborted(signal);

        const { mimeType, dataURL } = encodeCanvasPage(canvas);
        throwIfAborted(signal);

        renderedPages.push({
          pageNumber,
          width: baseVp.width,
          height: baseVp.height,
          mimeType,
          dataURL,
        });
      } finally {
        try {
          page.cleanup?.();
        } catch {}
      }

      // Yield to browser paint loop so progress UI & Cancel stay responsive
      await new Promise((r) => setTimeout(r, 0));
      throwIfAborted(signal);
    }

    throwIfAborted(signal);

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
  } finally {
    activeRenderTask = null;
    if (signal && typeof signal.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort);
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}
