import test from "node:test";
import assert from "node:assert/strict";
import {
  balanceWrappedLines,
  formatOrderedMarker,
  getOrderedPrefixEm,
  parseInlineSpans,
  parseMarkdownLine,
} from "../src/nativeMarkdown.js";

test("Bug #3 regression: wrapped bold opening at line end never produces stray ****", () => {
  const rawLines = [
    "我有一堆尝试过的，",
    "但是只是入门的**",
    "项目(Skills)**",
  ];
  const balanced = balanceWrappedLines(rawLines);
  assert.deepEqual(balanced, [
    "我有一堆尝试过的，",
    "但是只是入门的",
    "**项目(Skills)**",
  ]);

  const line1Spans = parseInlineSpans(balanced[1]);
  assert.equal(line1Spans.length, 1);
  assert.equal(line1Spans[0].text, "但是只是入门的");
  assert.equal(line1Spans[0].bold, false);

  const line2Spans = parseInlineSpans(balanced[2]);
  assert.equal(line2Spans.length, 1);
  assert.equal(line2Spans[0].text, "项目(Skills)");
  assert.equal(line2Spans[0].bold, true);
});

test("Bug #3 regression: stranded closing delimiters, ~~ / == / ***, nested tags, and wrap spaces", () => {
  // Closing ** stranded at start of next line
  const strandedClose = balanceWrappedLines(["这是**加粗文字", "**后面的内容"]);
  assert.deepEqual(strandedClose, ["这是**加粗文字**", "后面的内容"]);
  assert.equal(parseInlineSpans(strandedClose[1])[0].text, "后面的内容");

  // Strikethrough & highlight split right after opening delimiter
  assert.deepEqual(balanceWrappedLines(["前缀~~", "删除词~~"]), [
    "前缀",
    "~~删除词~~",
  ]);
  assert.deepEqual(balanceWrappedLines(["前缀==", "高亮词=="]), [
    "前缀",
    "==高亮词==",
  ]);

  // Bold+italic *** split across lines
  const boldItalic = balanceWrappedLines(["前缀***", "粗斜体***"]);
  assert.deepEqual(boldItalic, ["前缀", "***粗斜体***"]);
  const biSpans = parseInlineSpans(boldItalic[1]);
  assert.equal(biSpans[0].text, "粗斜体");
  assert.equal(biSpans[0].bold, true);
  assert.equal(biSpans[0].italic, true);

  // Nested color + bold split across lines
  const nested = balanceWrappedLines(["普通{c:red}红字**", "加粗红字**{/c}"]);
  assert.deepEqual(nested, [
    "普通{c:red}红字{/c}",
    "{c:red}**加粗红字**{/c}",
  ]);

  // Trailing/leading spaces around wrap boundaries do not leak literal **
  const trailSpace = balanceWrappedLines(["这是**hello ", "world**结束"]);
  assert.deepEqual(trailSpace, ["这是**hello** ", "**world**结束"]);
  const ts0 = parseInlineSpans(trailSpace[0]);
  assert.equal(ts0.some((s) => s.text.includes("*")), false);
  assert.equal(ts0.find((s) => s.text === "hello")?.bold, true);

  const leadSpace = balanceWrappedLines(["这是**hello", " world**结束"]);
  assert.deepEqual(leadSpace, ["这是**hello**", " **world**结束"]);
  const ls1 = parseInlineSpans(leadSpace[1]);
  assert.equal(ls1.some((s) => s.text.includes("*")), false);
  assert.equal(ls1.find((s) => s.text === "world")?.bold, true);
});

test("Feature #3: formatOrderedMarker cycles 1. -> a. -> i. across indent levels", () => {
  // Level 0 & 3 & 6: decimal
  assert.equal(formatOrderedMarker(1, 0), "1.");
  assert.equal(formatOrderedMarker(12, 0), "12.");
  assert.equal(formatOrderedMarker(2, 3), "2.");
  assert.equal(formatOrderedMarker(3, 6), "3.");

  // Level 1 & 4: lower-alpha (including >26 Excel-style aa., ab.)
  assert.equal(formatOrderedMarker(1, 1), "a.");
  assert.equal(formatOrderedMarker(2, 1), "b.");
  assert.equal(formatOrderedMarker(26, 1), "z.");
  assert.equal(formatOrderedMarker(27, 1), "aa.");
  assert.equal(formatOrderedMarker(28, 1), "ab.");
  assert.equal(formatOrderedMarker(3, 4), "c.");

  // Level 2 & 5: lower-roman
  assert.equal(formatOrderedMarker(1, 2), "i.");
  assert.equal(formatOrderedMarker(2, 2), "ii.");
  assert.equal(formatOrderedMarker(3, 2), "iii.");
  assert.equal(formatOrderedMarker(4, 2), "iv.");
  assert.equal(formatOrderedMarker(8, 2), "viii.");
  assert.equal(formatOrderedMarker(9, 2), "ix.");
  assert.equal(formatOrderedMarker(14, 5), "xiv.");
});

test("Bug #1 & Feature #3: ordered prefix em matches Canvas 1.25em base and widens for long markers", () => {
  assert.equal(getOrderedPrefixEm("1."), 1.25);
  assert.equal(getOrderedPrefixEm("a."), 1.25);
  assert.equal(getOrderedPrefixEm("i."), 1.25);
  assert.ok(getOrderedPrefixEm("viii.") > getOrderedPrefixEm("1."));
  assert.ok(getOrderedPrefixEm("10.") > 1.25);

  const parsed = parseMarkdownLine("    3. 三级项");
  assert.equal(parsed.kind, "ordered");
  assert.equal(parsed.indent, 2);
  assert.equal(parsed.orderNum, 3);
  assert.equal(formatOrderedMarker(parsed.orderNum, parsed.indent), "iii.");
});
