import test from "node:test";
import assert from "node:assert/strict";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  collectElementsForFrame,
  computeFrameScreenRect,
  extractOrderedFrames,
  moveFrameSlide,
  reorderFramesInScene,
  resolvePdfPageLayout,
  toggleFrameHiddenInScene,
} from "../src/presentationCore.js";
import {
  buildPdfFromJpegPages,
  encodePdfUnicodeHex,
  hexToPdfRgb,
} from "../src/pdfExportCore.js";

// Minimal valid 1x1 baseline JPEG bytes (FF D8 ... FF D9) for pdfjs-dist verification
const TINY_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  0x00, 0x03, 0x02, 0x02, 0x02, 0x02, 0x02, 0x03, 0x02, 0x02, 0x02, 0x03,
  0x03, 0x03, 0x03, 0x04, 0x06, 0x04, 0x04, 0x04, 0x04, 0x04, 0x08, 0x06,
  0x06, 0x05, 0x06, 0x09, 0x08, 0x0a, 0x0a, 0x09, 0x08, 0x09, 0x09, 0x0a,
  0x0c, 0x0f, 0x0c, 0x0a, 0x0b, 0x0e, 0x0b, 0x09, 0x09, 0x0d, 0x11, 0x0d,
  0x0e, 0x0f, 0x10, 0x10, 0x11, 0x10, 0x0a, 0x0c, 0x12, 0x13, 0x12, 0x10,
  0x13, 0x0f, 0x10, 0x10, 0x10, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x09, 0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  0xd2, 0xcf, 0x20, 0xff, 0xd9,
]);

test("extractOrderedFrames respects natural reading order, explicit slideOrder, and hidden filter", () => {
  const elements = [
    { id: "f3", type: "frame", name: "Summary", x: 100, y: 600, width: 800, height: 450, version: 1 },
    { id: "f2", type: "frame", name: "Architecture", x: 960, y: 120, width: 800, height: 450, version: 1 },
    { id: "f1", type: "frame", name: "Cover", x: 100, y: 100, width: 800, height: 450, version: 1 },
    { id: "f_del", type: "frame", name: "Deleted", x: 0, y: 0, width: 400, height: 300, isDeleted: true },
  ];

  // Reading order: f1 (y=100, x=100), f2 (y=120 within 80px band, x=960), f3 (y=600)
  const initial = extractOrderedFrames(elements);
  assert.deepEqual(
    initial.map((f) => [f.id, f.slideNumber]),
    [
      ["f1", 1],
      ["f2", 2],
      ["f3", 3],
    ]
  );

  // Move f3 earlier -> f1, f3, f2 with incremented versions for Cloud Sync safety
  const moved = moveFrameSlide(elements, "f3", -1, { now: 9999, nonceFn: () => 42 });
  assert.deepEqual(
    extractOrderedFrames(moved).map((f) => f.id),
    ["f1", "f3", "f2"]
  );
  const f3Updated = moved.find((el) => el.id === "f3");
  assert.equal(f3Updated.version, 2);
  assert.equal(f3Updated.versionNonce, 42);
  assert.equal(f3Updated.customData.slideOrder, 1);

  // Hide f3 -> slide numbers re-index to 1, null, 2
  const withHidden = toggleFrameHiddenInScene(moved, "f3", true, { now: 10000, nonceFn: () => 77 });
  assert.deepEqual(
    extractOrderedFrames(withHidden, { includeHidden: true }).map((f) => [f.id, f.hidden, f.slideNumber]),
    [
      ["f1", false, 1],
      ["f3", true, null],
      ["f2", false, 2],
    ]
  );
  assert.deepEqual(
    extractOrderedFrames(withHidden, { includeHidden: false }).map((f) => f.id),
    ["f1", "f2"]
  );

  // Reorder explicitly
  const reordered = reorderFramesInScene(withHidden, ["f2", "f1", "f3"]);
  assert.deepEqual(
    extractOrderedFrames(reordered, { includeHidden: true }).map((f) => f.id),
    ["f2", "f1", "f3"]
  );
});

test("Issue #12 regression: default slide order is invariant across all stacking permutations and preserves explicit slideOrder", () => {
  const A = { id: "A", type: "frame", name: "A", x: 200, y: 0, width: 80, height: 40 };
  const B = { id: "B", type: "frame", name: "B", x: 100, y: 60, width: 80, height: 40 };
  const C = { id: "C", type: "frame", name: "C", x: 0, y: 120, width: 80, height: 40 };

  const perms = [
    [A, B, C],
    [A, C, B],
    [B, A, C],
    [B, C, A],
    [C, A, B],
    [C, B, A],
  ];

  const orders = perms.map((seq) => extractOrderedFrames(seq).map((f) => f.id));
  for (const order of orders) {
    assert.deepEqual(order, orders[0]);
  }
  assert.deepEqual(orders[0], ["B", "A", "C"]);

  // Explicit slideOrder overrides natural order identically across all permutations
  const explicit = [
    { ...A, customData: { slideOrder: 2 } },
    { ...B, customData: { slideOrder: 0 } },
    { ...C, customData: { slideOrder: 1 } },
  ];
  const explicitPerms = [
    [explicit[0], explicit[1], explicit[2]],
    [explicit[2], explicit[0], explicit[1]],
    [explicit[1], explicit[2], explicit[0]],
  ];
  for (const seq of explicitPerms) {
    assert.deepEqual(
      extractOrderedFrames(seq).map((f) => f.id),
      ["B", "C", "A"]
    );
  }
});

test("collectElementsForFrame pulls frame children, overlapping unframed items, and bound text", () => {
  const f1 = { id: "f1", type: "frame", x: 0, y: 0, width: 500, height: 400 };
  const f2 = { id: "f2", type: "frame", x: 600, y: 0, width: 500, height: 400 };
  const all = [
    f1,
    f2,
    { id: "r1", type: "rectangle", x: 50, y: 50, width: 100, height: 60, frameId: "f1" },
    { id: "t1", type: "text", x: 60, y: 60, width: 80, height: 20, containerId: "r1" },
    // Unframed Markdown card overlapping inside f1
    { id: "md1", type: "embeddable", x: 180, y: 120, width: 200, height: 150, customData: { type: "markdown" } },
    // Belongs to f2 -> excluded
    { id: "r2", type: "rectangle", x: 650, y: 50, width: 100, height: 60, frameId: "f2" },
    // Deleted -> excluded
    { id: "d1", type: "text", x: 20, y: 20, width: 50, height: 20, frameId: "f1", isDeleted: true },
  ];

  const picked = collectElementsForFrame(all, f1);
  assert.deepEqual(
    picked.map((e) => e.id).sort(),
    ["f1", "md1", "r1", "t1"]
  );
});

test("computeFrameScreenRect and resolvePdfPageLayout calculate exact coordinates", () => {
  const rect = computeFrameScreenRect(
    { x: 100, y: 50, width: 800, height: 450 },
    { scrollX: -20, scrollY: 10, zoom: { value: 1.5 } }
  );
  assert.deepEqual(rect, { left: 120, top: 90, width: 1200, height: 675 });

  // Auto page size matches 16:9 slide aspect ratio cleanly with margins
  const autoLayout = resolvePdfPageLayout(1600, 900, { pageSize: "auto", marginPt: 20 });
  assert.equal(autoLayout.drawW, 1200);
  assert.equal(autoLayout.drawH, 675);
  assert.equal(autoLayout.pageWidthPt, 1240);
  assert.equal(autoLayout.pageHeightPt, 715);

  // Fixed A4 landscape centers content while preserving aspect ratio
  const a4 = resolvePdfPageLayout(1000, 1000, { pageSize: "a4-landscape", marginPt: 20 });
  assert.equal(a4.pageWidthPt, 841.89);
  assert.equal(a4.pageHeightPt, 595.28);
  assert.equal(a4.drawW, a4.drawH);
  assert.ok(a4.drawX > 20);
  assert.equal(a4.drawY, 20);
});

test("buildPdfFromJpegPages produces valid multi-page PDF with CJK bookmarks verified by pdfjs-dist", async () => {
  assert.equal(encodePdfUnicodeHex("封面"), "<FEFF5C019762>");
  assert.deepEqual(hexToPdfRgb("#ffffff"), [1, 1, 1]);
  assert.deepEqual(hexToPdfRgb("#000"), [0, 0, 0]);

  const pdfBytes = buildPdfFromJpegPages(
    [
      {
        jpegBytes: TINY_JPEG,
        pixelWidth: 1,
        pixelHeight: 1,
        pageWidthPt: 960,
        pageHeightPt: 540,
        drawX: 16,
        drawY: 16,
        drawW: 928,
        drawH: 508,
        bgColor: "#ffffff",
        bookmarkTitle: "第 1 页 · 架构总览",
      },
      {
        jpegBytes: TINY_JPEG,
        pixelWidth: 1,
        pixelHeight: 1,
        pageWidthPt: 841.89,
        pageHeightPt: 595.28,
        drawX: 20,
        drawY: 20,
        drawW: 801.89,
        drawH: 555.28,
        bgColor: "#121212",
        bookmarkTitle: "Slide 2: Details",
      },
    ],
    { title: "架构评审演示", creator: "excalidraw-multi" }
  );

  // Parse the generated PDF binary back with pdfjs-dist to verify full spec compliance
  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
  });
  const doc = await loadingTask.promise;

  assert.equal(doc.numPages, 2);

  const meta = await doc.getMetadata();
  assert.equal(meta.info.Title, "架构评审演示");
  assert.equal(meta.info.Creator, "excalidraw-multi");

  const page1 = await doc.getPage(1);
  const vp1 = page1.getViewport({ scale: 1 });
  assert.equal(Math.round(vp1.width), 960);
  assert.equal(Math.round(vp1.height), 540);

  const page2 = await doc.getPage(2);
  const vp2 = page2.getViewport({ scale: 1 });
  assert.equal(Math.round(vp2.width), 842);
  assert.equal(Math.round(vp2.height), 595);

  const outline = await doc.getOutline();
  assert.equal(outline.length, 2);
  assert.equal(outline[0].title, "第 1 页 · 架构总览");
  assert.equal(outline[1].title, "Slide 2: Details");

  await loadingTask.destroy();
});
