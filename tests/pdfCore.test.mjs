import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  buildPdfCanvasElements,
  buildPdfDocumentParams,
  computePdfPageLayout,
  computePdfRenderScale,
  isPdfFile,
  parsePageRange,
  stripPdfExtension,
} from "../src/pdfCore.js";
import { renderPdfPagesToExcalidraw } from "../src/pdfImport.js";
import {
  extractBoardOutline,
  resolveOutlineScrollTarget,
} from "../src/outlineCore.js";

test("isPdfFile and stripPdfExtension identify PDFs cleanly", () => {
  assert.equal(isPdfFile({ name: "report.PDF", type: "" }), true);
  assert.equal(isPdfFile({ name: "doc", type: "application/pdf" }), true);
  assert.equal(isPdfFile({ name: "board.excalidraw", type: "application/json" }), false);
  assert.equal(stripPdfExtension("架构评审.pdf"), "架构评审");
  assert.equal(stripPdfExtension(".pdf", "PDF"), "PDF");
});

test("parsePageRange parses ranges, Chinese commas, reversed bounds, and rejects invalid input", () => {
  assert.deepEqual(parsePageRange("", 4), {
    valid: true,
    pages: [1, 2, 3, 4],
    error: null,
  });
  assert.deepEqual(parsePageRange("1-3，5, 8-7", 10), {
    valid: true,
    pages: [1, 2, 3, 5, 7, 8],
    error: null,
  });
  assert.equal(parsePageRange("1-15", 10).error, "out_of_range");
  assert.equal(parsePageRange("0-2", 10).error, "out_of_range");
  assert.equal(parsePageRange("abc", 10).error, "invalid_syntax");
});

test("computePdfPageLayout positions pages for vertical, horizontal, and grid layouts", () => {
  const meta = [
    { pageNumber: 1, width: 600, height: 800 },
    { pageNumber: 2, width: 600, height: 800 },
    { pageNumber: 3, width: 600, height: 800 },
    { pageNumber: 4, width: 600, height: 800 },
  ];

  const vert = computePdfPageLayout(meta, {
    layout: "vertical",
    startX: 100,
    startY: 50,
    targetWidth: 600,
    gap: 20,
  });
  assert.equal(vert[0].y, 50);
  assert.equal(vert[1].y, 50 + 800 + 20);
  assert.equal(vert[0].x, vert[1].x);

  const horiz = computePdfPageLayout(meta, {
    layout: "horizontal",
    startX: 100,
    startY: 50,
    targetWidth: 600,
    gap: 20,
  });
  assert.equal(horiz[0].x, 100);
  assert.equal(horiz[1].x, 100 + 600 + 20);
  assert.equal(horiz[0].y, horiz[1].y);

  const grid = computePdfPageLayout(meta, {
    layout: "grid",
    startX: 100,
    startY: 50,
    targetWidth: 300,
    gap: 20,
    gridCols: 3,
  });
  assert.equal(grid[0].y, grid[2].y);
  assert.ok(grid[3].y > grid[0].y);
  assert.equal(grid[3].x, grid[0].x);
});

test("buildPdfCanvasElements produces locked images, BinaryFiles, and outline-compatible page headings", () => {
  const rendered = [
    {
      pageNumber: 1,
      width: 595,
      height: 842,
      mimeType: "image/webp",
      dataURL: "data:image/webp;base64,AAA",
    },
    {
      pageNumber: 2,
      width: 595,
      height: 842,
      mimeType: "image/webp",
      dataURL: "data:image/webp;base64,BBB",
    },
  ];

  const res = buildPdfCanvasElements(rendered, {
    fileName: "slides.pdf",
    locked: true,
    addPageHeadings: true,
    isZh: true,
    now: 1700000000000,
  });

  assert.equal(res.renderedCount, 2);
  assert.equal(Object.keys(res.files).length, 2);
  const images = res.elementSpecs.filter((el) => el.type === "image");
  assert.equal(images.length, 2);
  assert.equal(images[0].locked, true);
  assert.equal(images[0].customData.source, "pdf");

  // Page headings automatically integrate with the Board Outline!
  const outline = extractBoardOutline(res.elementSpecs, { isZh: true });
  assert.deepEqual(
    outline.map((o) => o.text),
    ["第 1 页", "第 2 页"]
  );
});

test("computePdfRenderScale preserves 3x/4x for standard pages and clamps giant pages safely", () => {
  // Standard A4 stays full 3x and 4x without premature clamping
  assert.equal(computePdfRenderScale(595, 842, 3), 3);
  assert.equal(computePdfRenderScale(595, 842, 4), 4);
  // 16:9 slide (960x540) reaches 4K at 4x
  assert.equal(computePdfRenderScale(960, 540, 4), 4);
  // Giant wide sheet clamps by maxSide (4096)
  const wideScale = computePdfRenderScale(1920, 1080, 4);
  assert.ok(Math.abs(wideScale * 1920 - 4096) < 0.01);
  // Giant square sheet clamps by maxArea (16M px)
  const squareScale = computePdfRenderScale(2000, 2000, 4);
  assert.ok(Math.abs(squareScale * 2000 - 4000) < 0.01);
});

test("Issue #8 regression: PDF page headings preserve negative y coordinates and distinct Outline targets", () => {
  const rendered = [1, 2, 3].map((pageNumber) => ({
    pageNumber,
    width: 595,
    height: 842,
    mimeType: "image/png",
    dataURL: `data:image/png;base64,P${pageNumber}`,
  }));

  const res = buildPdfCanvasElements(rendered, {
    fileName: "neg.pdf",
    layout: "vertical",
    startX: 40,
    startY: -2300,
    addPageHeadings: true,
    isZh: true,
    now: 1700000000000,
  });

  const images = res.elementSpecs.filter((el) => el.type === "image");
  const headings = res.elementSpecs.filter((el) => el.type === "text");
  assert.equal(images.length, 3);
  assert.equal(headings.length, 3);

  for (let i = 0; i < 3; i += 1) {
    assert.ok(images[i].y < 0, `expected negative image y for page ${i + 1}`);
    assert.equal(headings[i].y, images[i].y - 30);
    assert.notEqual(headings[i].y, 0);
  }

  const outline = extractBoardOutline(res.elementSpecs, { isZh: true });
  assert.equal(outline.length, 3);
  const resolvedYs = outline.map((item, idx) => {
    const target = resolveOutlineScrollTarget(item, headings[idx]);
    return target.y;
  });
  assert.deepEqual(
    resolvedYs,
    headings.map((h) => h.y)
  );
  assert.equal(new Set(resolvedYs).size, 3);
});

function withMockCanvas(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      if (tag !== "canvas") throw new Error(`Unexpected tag ${tag}`);
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
            fillStyle: "",
            fillRect() {},
          };
        },
        toDataURL(mime = "image/png") {
          return `data:${mime};base64,AAAA`;
        },
      };
    },
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    });
}

test("Issue #7 regression: cancelling PDF import during the final/only page aborts cleanly and cancels renderTask", async () => {
  await withMockCanvas(async () => {
    // Case 1: abort while the only page's render promise is still pending
    let cancelCalls = 0;
    let resolveRender;
    let cleanedUp = false;
    const mockPdfDoc = {
      numPages: 1,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
          render() {
            return {
              cancel() {
                cancelCalls += 1;
              },
              promise: new Promise((res) => {
                resolveRender = res;
              }),
            };
          },
          cleanup() {
            cleanedUp = true;
          },
        };
      },
    };

    const ac = new AbortController();
    const importPromise = renderPdfPagesToExcalidraw(mockPdfDoc, {
      pageNumbers: [1],
      signal: ac.signal,
    });

    // Wait until page.render() has been invoked
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    resolveRender();

    await assert.rejects(importPromise, (err) => err?.name === "AbortError");
    assert.equal(cancelCalls, 1);
    assert.equal(cleanedUp, true);

    // Case 2: renderTask resolves synchronously, abort happens during post-page yield
    const ac2 = new AbortController();
    const mockPdfDoc2 = {
      numPages: 1,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
          render() {
            queueMicrotask(() => ac2.abort());
            return {
              cancel() {},
              promise: Promise.resolve(),
            };
          },
          cleanup() {},
        };
      },
    };
    await assert.rejects(
      renderPdfPagesToExcalidraw(mockPdfDoc2, {
        pageNumbers: [1],
        signal: ac2.signal,
      }),
      (err) => err?.name === "AbortError"
    );
  });
});

// Minimal valid 8x8 solid red (RGB 220,20,20) JPEG 2000 raw codestream (169 bytes)
const RED_J2K_BYTES = Buffer.from(
  "/0//UQAvAAAAAAAIAAAACAAAAAAAAAAAAAAACAAAAAgAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEBBQQEAAD/XAAjIncedup26na8bwBvAG7iZ0xnTGdkUANQA1BFV9JX0ldh/2QAEQABS2FrYWR1LXY1LjIuMf+QAAoAAAAAAC4AAf+Tx+oGCIEax+QGByBsz7AIAb2AgICAgICAgICAgICAgID/2Q==",
  "base64"
);

function buildSingleJpxImagePdf(j2kBytes) {
  const chunks = [];
  let offset = 0;
  const offsets = [0];
  const pushStr = (s) => {
    const b = Buffer.from(s, "latin1");
    chunks.push(b);
    offset += b.length;
  };
  const pushBuf = (b) => {
    chunks.push(b);
    offset += b.length;
  };
  const startObj = (n) => {
    offsets[n] = offset;
    pushStr(`${n} 0 obj\n`);
  };

  pushStr("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n");
  startObj(1);
  pushStr("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  startObj(2);
  pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  startObj(3);
  pushStr(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 64 64] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
  );
  startObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length ${j2kBytes.length} >>\nstream\n`
  );
  pushBuf(j2kBytes);
  pushStr("\nendstream\nendobj\n");
  const content = "q 64 0 0 64 0 0 cm /Im0 Do Q\n";
  startObj(5);
  pushStr(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);

  const xrefPos = offset;
  pushStr("xref\n0 6\n0000000000 65535 f \n");
  for (let i = 1; i <= 5; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}

test("Issue #10 regression: buildPdfDocumentParams configures wasmUrl/iccUrl, JPX images decode non-white red pixels, and undecodable images throw", async () => {
  const defaultParams = buildPdfDocumentParams(new Uint8Array([1, 2, 3]));
  assert.equal(defaultParams.wasmUrl, "/pdfjs/wasm/");
  assert.equal(defaultParams.iccUrl, "/pdfjs/iccs/");
  assert.equal(defaultParams.cMapUrl, "/pdfjs/cmaps/");
  assert.equal(defaultParams.standardFontDataUrl, "/pdfjs/standard_fonts/");

  // Verify real pdfjs-dist decodes a JPEG 2000 (JPXDecode) red square when wasmUrl points to packaged wasm assets
  const pdfBytes = buildSingleJpxImagePdf(RED_J2K_BYTES);
  const wasmDir = `${path.resolve(process.cwd(), "node_modules/pdfjs-dist/wasm")}${path.sep}`;
  const iccDir = `${path.resolve(process.cwd(), "node_modules/pdfjs-dist/iccs")}${path.sep}`;

  const loadingTask = pdfjsLib.getDocument(
    buildPdfDocumentParams(pdfBytes, {
      cMapUrl: undefined,
      standardFontDataUrl: undefined,
      wasmUrl: wasmDir,
      iccUrl: iccDir,
      useSystemFonts: false,
      disableFontFace: true,
      isEvalSupported: false,
    })
  );
  const doc = await loadingTask.promise;
  const page = await doc.getPage(1);
  const opList = await page.getOperatorList();
  const imgOpIdx = opList.fnArray.findIndex(
    (op) => op === pdfjsLib.OPS.paintImageXObject
  );
  assert.ok(imgOpIdx >= 0, "expected paintImageXObject op in JPX PDF");
  const imgObjId = opList.argsArray[imgOpIdx][0];
  const decodedImg = await new Promise((resolve, reject) => {
    page.objs.get(imgObjId, resolve, reject);
  });
  assert.ok(decodedImg, "expected decoded JPX image data, not null");
  assert.equal(decodedImg.width, 8);
  assert.equal(decodedImg.height, 8);
  // Check pixel (0,0) is red (not dropped to blank white)
  const r = decodedImg.data[0];
  const g = decodedImg.data[1];
  const b = decodedImg.data[2];
  assert.ok(r > 180 && g < 60 && b < 60, `expected red JPX pixel, got rgb(${r},${g},${b})`);
  page.cleanup();
  await loadingTask.destroy();

  // Verify renderer does NOT silently report success if PDF.js resolves an image object to null
  await withMockCanvas(async () => {
    const failedImgDoc = {
      numPages: 1,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 200 * scale, height: 200 * scale }),
          render: () => ({ cancel() {}, promise: Promise.resolve() }),
          getOperatorList: async () => ({
            fnArray: [pdfjsLib.OPS.paintImageXObject],
            argsArray: [["img_p0_1"]],
          }),
          objs: {
            has: (id) => id === "img_p0_1",
            get: () => null,
          },
          cleanup() {},
        };
      },
    };
    await assert.rejects(
      renderPdfPagesToExcalidraw(failedImgDoc, { pageNumbers: [1], isZh: false }),
      /could not be decoded/i
    );
  });
});
