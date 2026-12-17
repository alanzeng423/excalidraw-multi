import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHighlightedSnippet,
  extractBoardSearchDoc,
  searchWorkspaceDocs,
  tokenizeSearchQuery,
} from "../src/searchCore.js";

test("extractBoardSearchDoc indexes frames, headings, native text, markdown cards, and table cells", () => {
  const doc = extractBoardSearchDoc(
    {
      id: "b1",
      title: "系统架构设计",
      slug: "arch-v2",
      folderId: "f1",
      updatedAt: 1700000000000,
    },
    {
      elements: [
        { id: "fr1", type: "frame", name: "Cloudflare 同步层", x: 0, y: 0, width: 800, height: 500 },
        {
          id: "t_placeholder",
          type: "text",
          text: "双击此处开始输入笔记",
          customData: { isPlaceholder: true },
        },
        {
          id: "t1",
          type: "text",
          x: 40,
          y: 80,
          fontSize: 20,
          lineHeight: 1.3,
          originalText: "# 核心架构\n使用 ==Durable Objects== 与 {c:red}R2{/c} 存密文",
        },
        {
          id: "md1",
          type: "embeddable",
          x: 300,
          y: 120,
          customData: {
            type: "markdown",
            markdown: "## Sync Protocol\n- [x] WebSocket Hibernation\n- [ ] Key Rotation",
          },
        },
        {
          id: "tbl1",
          type: "embeddable",
          x: 600,
          y: 120,
          customData: {
            type: "table",
            table: {
              rows: [
                [{ text: "服务" }, { text: "免费额度" }],
                [{ text: "Cloudflare R2" }, { text: "10 GB 存储" }],
              ],
            },
          },
        },
        { id: "del1", type: "text", text: "已删除内容", isDeleted: true },
      ],
    }
  );

  assert.equal(doc.boardId, "b1");
  assert.equal(doc.title, "系统架构设计");
  // Placeholder and deleted elements excluded
  assert.ok(!doc.items.some((it) => it.text.includes("双击此处")));
  assert.ok(!doc.items.some((it) => it.text.includes("已删除")));

  const frameItem = doc.items.find((it) => it.kind === "frame");
  assert.equal(frameItem?.elementId, "fr1");
  assert.equal(frameItem?.text, "Cloudflare 同步层");

  const headingItem = doc.items.find((it) => it.kind === "heading");
  assert.equal(headingItem?.elementId, "t1");
  assert.equal(headingItem?.text, "核心架构");
  assert.equal(headingItem?.lineIndex, 0);

  const bodyItem = doc.items.find((it) => it.kind === "text");
  assert.equal(bodyItem?.elementId, "t1");
  assert.equal(bodyItem?.text, "使用 Durable Objects 与 R2 存密文");
  assert.equal(bodyItem?.lineIndex, 1);

  const mdItem = doc.items.find((it) => it.kind === "markdown");
  assert.equal(mdItem?.elementId, "md1");
  assert.ok(mdItem?.text.includes("WebSocket Hibernation"));

  const tblItems = doc.items.filter((it) => it.kind === "table");
  assert.equal(tblItems.length, 2);
  assert.ok(tblItems[1].text.includes("Cloudflare R2"));
  assert.ok(tblItems[1].text.includes("10 GB 存储"));
});

test("searchWorkspaceDocs supports CJK + English multi-term ranking, folder breadcrumbs, and filters", () => {
  const folders = [
    { id: "f_root", name: "工作", parentId: null },
    { id: "f_sub", name: "后端", parentId: "f_root" },
  ];

  const docA = extractBoardSearchDoc(
    { id: "bA", title: "Cloudflare 同步方案", slug: "cf-sync", folderId: "f_sub", updatedAt: 2000 },
    {
      elements: [
        { id: "h1", type: "text", originalText: "# R2 对象去重\n通过 HMAC-SHA256 实现内容寻址" },
        {
          id: "tb1",
          type: "embeddable",
          customData: {
            type: "table",
            table: { rows: [[{ text: "组件" }, { text: "R2 Bucket" }]] },
          },
        },
      ],
    }
  );

  const docB = extractBoardSearchDoc(
    { id: "bB", title: "前端渲染笔记", slug: "frontend", folderId: null, updatedAt: 3000 },
    {
      elements: [
        { id: "frB", type: "frame", name: "PDF 导出流程图" },
        { id: "txtB", type: "text", originalText: "使用 canvas 导出高清 PDF" },
      ],
    }
  );

  // Empty query returns recent boards sorted by updatedAt desc
  const recent = searchWorkspaceDocs([docA, docB], "", { folders });
  assert.deepEqual(
    recent.map((r) => r.boardId),
    ["bB", "bA"]
  );
  assert.equal(recent[1].folderPath, "工作 / 后端");

  // Multi-term cross-field query ("cloudflare r2") finds items in docA
  const hits = searchWorkspaceDocs([docA, docB], "Cloudflare R2", {
    folders,
    activeBoardId: "bB",
  });
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].boardId, "bA");
  assert.equal(hits[0].kind, "heading");
  assert.equal(hits[0].elementId, "h1");
  assert.equal(hits[0].folderPath, "工作 / 后端");

  // Kind filter restricts strictly to tables
  const tableOnly = searchWorkspaceDocs([docA, docB], "R2", {
    folders,
    kindFilter: "table",
  });
  assert.equal(tableOnly.length, 1);
  assert.equal(tableOnly[0].kind, "table");
  assert.equal(tableOnly[0].elementId, "tb1");

  // Kind filter restricts strictly to frames
  const frameOnly = searchWorkspaceDocs([docA, docB], "PDF", {
    folders,
    kindFilter: "frame",
  });
  assert.equal(frameOnly.length, 1);
  assert.equal(frameOnly[0].elementId, "frB");
});

test("tokenizeSearchQuery and buildHighlightedSnippet merge overlapping match spans", () => {
  assert.deepEqual(tokenizeSearchQuery("  Cloudflare   R2  "), ["cloudflare", "r2"]);

  const segs = buildHighlightedSnippet(
    "零知识端到端加密使用 Cloudflare R2 存储大图片和 PDF 页面",
    ["cloudflare", "r2", "pdf"],
    100
  );
  const matchedTexts = segs.filter((s) => s.match).map((s) => s.text);
  assert.deepEqual(matchedTexts, ["Cloudflare", "R2", "PDF"]);
  assert.equal(
    segs.map((s) => s.text).join(""),
    "零知识端到端加密使用 Cloudflare R2 存储大图片和 PDF 页面"
  );
});

test("#13: text deep inside a long paragraph or markdown line is still found", () => {
  const filler = "lorem ipsum dolor sit amet ".repeat(40); // ~1080 chars
  const doc = extractBoardSearchDoc(
    { id: "long", title: "Long", updatedAt: 1 },
    {
      elements: [
        { id: "t", type: "text", text: `${filler}zanzibarword tail`, x: 0, y: 0 },
        {
          id: "md",
          type: "embeddable",
          link: "markdown://x",
          customData: { type: "markdown", markdown: `${filler}quokkaterm end` },
          x: 0,
          y: 0,
        },
        { id: "cjk", type: "text", text: "字".repeat(1500) + "独角兽" + "字".repeat(10), x: 0, y: 0 },
      ],
    }
  );
  assert.equal(doc.truncated, false);
  for (const [q, id] of [["zanzibarword", "t"], ["quokkaterm", "md"], ["独角兽", "cjk"], ["tail", "t"]]) {
    const hits = searchWorkspaceDocs([doc], q).filter((h) => h.elementId);
    assert.equal(hits.length, 1, `${q}: ${hits.length} hits`);
    assert.equal(hits[0].elementId, id);
    assert.ok(hits[0].snippet.some((p) => p.match), `${q} highlighted`);
  }
  // A term matched by two overlapping chunks yields one hit, not two
  assert.equal(searchWorkspaceDocs([doc], "lorem").filter((h) => h.elementId === "t").length, 1);
});

test("#13: terms that straddle a chunk boundary are found", async () => {
  const { splitSearchText } = await import("../src/searchCore.js");
  const text = "a".repeat(590) + "boundaryterm" + "b".repeat(600);
  const chunks = splitSearchText(text);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.some((c) => c.includes("boundaryterm")));
  assert.equal(chunks.join("").replace(/\s/g, "").length >= text.length, true);
});

test("#13: a board with hundreds of notes indexes all of them", () => {
  const elements = [];
  for (let i = 0; i < 400; i += 1) {
    elements.push({ id: `n${i}`, type: "text", text: `note ${i}`, x: 0, y: i * 30 });
  }
  elements.push({ id: "target", type: "text", text: "needleword", x: 0, y: 0 });
  const doc = extractBoardSearchDoc({ id: "many", title: "Many", updatedAt: 1 }, { elements });
  const hits = searchWorkspaceDocs([doc], "needleword").filter((h) => h.elementId);
  assert.equal(hits.length, 1);
  assert.equal(doc.version, 2);
});
