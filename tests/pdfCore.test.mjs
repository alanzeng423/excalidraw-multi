import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPdfCanvasElements,
  computePdfPageLayout,
  computePdfRenderScale,
  isPdfFile,
  parsePageRange,
  stripPdfExtension,
} from "../src/pdfCore.js";
import { extractBoardOutline } from "../src/outlineCore.js";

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
