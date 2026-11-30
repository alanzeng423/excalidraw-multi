import test from "node:test";
import assert from "node:assert/strict";
import {
  extractBoardOutline,
  stripInlineMarkdown,
  enforcePinnedPositions,
  createDefaultNoteAnchorSpec,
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
