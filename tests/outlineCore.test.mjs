import test from "node:test";
import assert from "node:assert/strict";
import {
  extractBoardOutline,
  stripInlineMarkdown,
  enforcePinnedPositions,
  createDefaultNoteAnchorSpec,
  computeNoteBorderScreenRect,
  getDefaultNoteBorderVisible,
  isNoteAnchorBorderVisible,
  setDefaultNoteBorderVisible,
  resolveOutlineScrollTarget,
  jumpToOutlineItem,
} from "../src/outlineCore.js";

test("stripInlineMarkdown cleans colors, highlights, bold, italic, and code markers", () => {
  assert.equal(
    stripInlineMarkdown("**项目规划** ==重点== {c:red}Q3{/c} `v2`"),
    "项目规划 重点 Q3 v2"
  );
});

test("extractBoardOutline collects H1-H3 headings, Frames, and Tables in reading order", () => {
  const elements = [
    {
      id: "t1",
      type: "text",
      x: 80,
      y: 90,
      fontSize: 20,
      lineHeight: 1.25,
      originalText: "# 产品方案\n普通正文\n## 背景\n```md\n# 代码里的注释不算标题\n```\n### 细节",
    },
    {
      id: "f1",
      type: "frame",
      name: "流程图区域",
      x: 100,
      y: 320,
    },
    {
      id: "t2",
      type: "text",
      x: 120,
      y: 350,
      frameId: "f1",
      originalText: "## 核心步骤",
    },
    {
      id: "tbl1",
      type: "embeddable",
      x: 120,
      y: 420,
      frameId: "f1",
      link: "table://card",
      customData: {
        type: "table",
        table: {
          colWidths: [140, 140],
          rows: [
            [{ text: "阶段" }, { text: "负责人" }],
            [{ text: "开发" }, { text: "Alan" }],
          ],
        },
      },
    },
    {
      id: "placeholder",
      type: "text",
      x: 72,
      y: 88,
      originalText: "# 占位不应入大纲",
      customData: { isNoteAnchor: true, isPlaceholder: true },
    },
    {
      id: "deleted_h",
      type: "text",
      isDeleted: true,
      x: 10,
      y: 10,
      originalText: "# 已删除标题",
    },
  ];

  const outline = extractBoardOutline(elements, { isZh: true });
  assert.deepEqual(
    outline.map((item) => ({
      kind: item.kind,
      text: item.text,
      depth: item.depth,
    })),
    [
      { kind: "h1", text: "产品方案", depth: 0 },
      { kind: "h2", text: "背景", depth: 1 },
      { kind: "h3", text: "细节", depth: 2 },
      { kind: "frame", text: "流程图区域", depth: 0 },
      { kind: "h2", text: "核心步骤", depth: 2 },
      { kind: "table", text: "阶段 · 负责人", depth: 1 },
    ]
  );
});

test("enforcePinnedPositions snaps dragged pinned note box back without touching unpinned elements", () => {
  const note = createDefaultNoteAnchorSpec({ id: "n1", x: 72, y: 88 });
  const moved = [
    { ...note, x: 240, y: 310 },
    { id: "r1", type: "rectangle", x: 500, y: 400 },
  ];

  const res = enforcePinnedPositions(moved);
  assert.equal(res.changed, true);
  assert.equal(res.elements[0].x, 72);
  assert.equal(res.elements[0].y, 88);
  assert.equal(res.elements[1].x, 500);
  assert.equal(res.elements[1].y, 400);

  // Unpinned note box is allowed to move freely
  const unpinned = [
    {
      ...note,
      x: 240,
      y: 310,
      customData: { ...note.customData, pinned: false },
    },
  ];
  const res2 = enforcePinnedPositions(unpinned);
  assert.equal(res2.changed, false);
  assert.equal(res2.elements[0].x, 240);
});

test("Issue #4 regression: clicking different headings in one long text box scrolls to each heading's own y position", () => {
  const filler = Array.from({ length: 100 }, (_, i) => `Body line ${i + 1}`);
  const longNote = {
    id: "note1",
    type: "text",
    x: 60,
    y: 25,
    width: 480,
    height: 2600,
    fontSize: 20,
    lineHeight: 1.25,
    angle: 0,
    originalText: ["# Section One", ...filler, "## Section Two"].join("\n"),
  };
  const frameEl = {
    id: "frame1",
    type: "frame",
    name: "Architecture",
    x: 700,
    y: 100,
    width: 600,
    height: 400,
  };
  const tableEl = {
    id: "tbl1",
    type: "embeddable",
    x: 700,
    y: 600,
    width: 420,
    height: 180,
    link: "table://card",
    customData: {
      type: "table",
      table: { colWidths: [120], rows: [[{ text: "Col A" }]] },
    },
  };

  const elements = [longNote, frameEl, tableEl];
  const outline = extractBoardOutline(elements, { isZh: false });
  const h1 = outline.find((o) => o.text === "Section One");
  const h2 = outline.find((o) => o.text === "Section Two");
  const frameItem = outline.find((o) => o.kind === "frame");
  const tableItem = outline.find((o) => o.kind === "table");

  assert.equal(h1.y, 25);
  assert.equal(h2.y, 25 + 101 * 25); // 2550

  const scrollCalls = [];
  const updateCalls = [];
  const mockApi = {
    getSceneElements: () => elements,
    updateScene: (patch) => updateCalls.push(patch),
    scrollToContent: (target, opts) => scrollCalls.push({ target, opts }),
  };

  jumpToOutlineItem(mockApi, h1);
  jumpToOutlineItem(mockApi, h2);
  jumpToOutlineItem(mockApi, frameItem);
  jumpToOutlineItem(mockApi, tableItem);

  assert.equal(scrollCalls.length, 4);
  // Headings scroll to their distinct single-line positions, not the whole text box
  assert.equal(scrollCalls[0].target.y, 25);
  assert.equal(scrollCalls[0].target.height, 25);
  assert.equal(scrollCalls[1].target.y, 2550);
  assert.equal(scrollCalls[1].target.height, 25);
  assert.notEqual(scrollCalls[0].target.y, scrollCalls[1].target.y);
  // Both still select the parent text element
  assert.deepEqual(updateCalls[0].appState.selectedElementIds, { note1: true });
  assert.deepEqual(updateCalls[1].appState.selectedElementIds, { note1: true });
  // Frame & Table retain whole-element navigation
  assert.equal(scrollCalls[2].target, frameEl);
  assert.equal(scrollCalls[3].target, tableEl);
  assert.equal(resolveOutlineScrollTarget(frameItem, frameEl), frameEl);
});

test("Issue #9 regression: Outline heading jump uses live moved and resized text geometry even with stale cached items", () => {
  const initialNote = {
    id: "note_live",
    type: "text",
    x: 10,
    y: 20,
    width: 300,
    height: 120,
    fontSize: 20,
    lineHeight: 1.25,
    angle: 0,
    originalText: "# Heading One\nBody line\n## Heading Two",
  };

  // Extract once (simulating Board's cached outlineItems when signature ignores geometry)
  const cachedOutline = extractBoardOutline([initialNote], { isZh: false });
  const staleH2 = cachedOutline.find((o) => o.text === "Heading Two");
  assert.equal(staleH2.x, 10);
  assert.equal(staleH2.y, 20 + 2 * 25); // 70

  // Move text box by (+1500, +2000) and double fontSize to 40 (lineH = 50) without refreshing outlineItems
  const movedAndResizedNote = {
    ...initialNote,
    x: 1510,
    y: 2020,
    width: 600,
    height: 240,
    fontSize: 40,
    lineHeight: 1.25,
  };

  const scrollCalls = [];
  const mockApi = {
    getSceneElements: () => [movedAndResizedNote],
    updateScene: () => {},
    scrollToContent: (target) => scrollCalls.push(target),
  };

  jumpToOutlineItem(mockApi, staleH2);
  assert.equal(scrollCalls.length, 1);
  assert.equal(scrollCalls[0].x, 1510);
  assert.equal(scrollCalls[0].y, 2020 + 2 * 50); // 2120 (live y + lineIndex * live lineH)
  assert.equal(scrollCalls[0].height, 50);
  assert.equal(scrollCalls[0].width, 600);
});

test("Feature #1: OneNote starting note border visibility preference & screen geometry", () => {
  const prevStorage = globalThis.localStorage;
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  try {
    assert.equal(getDefaultNoteBorderVisible(), true);
    const specDefault = createDefaultNoteAnchorSpec({ id: "n_def", x: 72, y: 112 });
    assert.equal(specDefault.customData.showBorder, true);
    assert.equal(isNoteAnchorBorderVisible(specDefault), true);

    // Legacy note anchor without showBorder field defaults to visible
    const legacy = {
      id: "n_old",
      type: "text",
      x: 72,
      y: 112,
      customData: { isNoteAnchor: true },
    };
    assert.equal(isNoteAnchorBorderVisible(legacy), true);

    // Toggling off hides border and persists default for new notes
    setDefaultNoteBorderVisible(false);
    assert.equal(getDefaultNoteBorderVisible(), false);
    const specHidden = createDefaultNoteAnchorSpec({ id: "n_hid" });
    assert.equal(specHidden.customData.showBorder, false);
    assert.equal(isNoteAnchorBorderVisible(specHidden), false);

    // Geometry adds OneNote padding and grows with tall multi-line text
    const rectPlaceholder = computeNoteBorderScreenRect(specDefault, {
      scrollX: 0,
      scrollY: 0,
      zoom: 1,
    });
    assert.equal(rectPlaceholder.left, 72 - 14);
    assert.equal(rectPlaceholder.top, 112 - 12);
    assert.ok(rectPlaceholder.height >= 132 + 24);

    const tallNote = {
      ...specDefault,
      width: 640,
      height: 400,
      customData: { ...specDefault.customData, isPlaceholder: false },
    };
    const rectZoomed = computeNoteBorderScreenRect(tallNote, {
      scrollX: 10,
      scrollY: 20,
      zoom: 1.5,
    });
    assert.equal(rectZoomed.left, (72 - 14 + 10) * 1.5);
    assert.equal(rectZoomed.width, (640 + 28) * 1.5);
    assert.equal(rectZoomed.height, (400 + 24) * 1.5);
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});
