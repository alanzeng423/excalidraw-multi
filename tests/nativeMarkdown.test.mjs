import test from "node:test";
import assert from "node:assert/strict";
import {
  balanceWrappedLines,
  formatOrderedMarker,
  getOrderedPrefixEm,
  measureBlockWidth,
  measureLineWidth,
  parseInlineSpans,
  parseMarkdownLine,
  wrapMarkdownText,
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

function createMockMeasureCtx() {
  return {
    font: "20px Excalifont",
    measureText(str) {
      const m = String(this.font || "").match(/(\d+(?:\.\d+)?)px/);
      const fs = m ? parseFloat(m[1]) : 20;
      let width = 0;
      for (const ch of String(str || "")) {
        if (/[\u4e00-\u9fff]/.test(ch)) width += fs;
        else if (ch === " ") width += fs * 0.35;
        else width += fs * 0.58;
      }
      return { width };
    },
  };
}

test("Inline color/highlight tags never trigger code-block width inflation or split mid-tag on wrap", () => {
  const ctx = createMockMeasureCtx();
  const fontStr = "20px Excalifont, Xiaolai, sans-serif";

  // 1. Single-character measurement must NEVER add +82px for `{`, `}`, `=`
  assert.ok(measureLineWidth(ctx, "{", fontStr, false) < 20);
  assert.ok(measureLineWidth(ctx, "}", fontStr, false) < 20);
  assert.ok(measureLineWidth(ctx, "=", fontStr, false) < 20);

  // 2. Color/highlight tags measure strictly by visible content width
  const plainGoodW = measureLineWidth(ctx, "Good", fontStr, false);
  const greenGoodW = measureLineWidth(ctx, "{c:green}Good{/c}", fontStr, false);
  assert.equal(greenGoodW, plainGoodW);

  // 3. Exact screenshot repro: oval inner width ~140px with `{c:green}Good{/c}\nAfter played CS2 with Friends`
  const ovalText = "{c:green}Good{/c}\nAfter played CS2 with Friends";
  const wrappedOval = wrapMarkdownText(ctx, ovalText, fontStr, 145, false);
  const ovalLines = wrappedOval.split("\n");
  assert.equal(ovalLines[0], "{c:green}Good{/c}");
  assert.equal(ovalLines.length, 4); // Good / After played / CS2 with / Friends
  const goodSpans = parseInlineSpans(ovalLines[0]);
  assert.equal(goodSpans.length, 1);
  assert.equal(goodSpans[0].text, "Good");
  assert.equal(goodSpans[0].color, "#2f9e44");

  // 4. Long colored English text wraps cleanly at word boundaries without ever breaking `{c:green}` or `{/c}`
  const longColored = "{c:green}Good morning everyone{/c}";
  const wrappedLong = wrapMarkdownText(ctx, longColored, fontStr, 110, false);
  const longLines = wrappedLong.split("\n");
  assert.ok(longLines.length >= 2);
  const balancedLong = balanceWrappedLines(longLines);
  for (const l of balancedLong) {
    const spans = parseInlineSpans(l);
    assert.equal(spans.some((s) => s.text.includes("{") || s.text.includes("}")), false);
    assert.ok(spans.every((s) => s.color === "#2f9e44"));
  }
  assert.equal(
    balancedLong.map((l) => parseInlineSpans(l).map((s) => s.text).join("")).join(" "),
    "Good morning everyone"
  );

  // 5. Long unbroken word inside `{c:red}...{/c}` breaks visible chars only, preserving atomic tags
  const longWord = "{c:red}Supercalifragilistic{/c}";
  const wrappedWord = wrapMarkdownText(ctx, longWord, fontStr, 100, false);
  const balancedWord = balanceWrappedLines(wrappedWord.split("\n"));
  assert.ok(balancedWord.length >= 2);
  for (const l of balancedWord) {
    const spans = parseInlineSpans(l);
    assert.equal(spans.some((s) => s.text.includes("{") || s.text.includes("}")), false);
    assert.ok(spans.every((s) => s.color === "#e03131"));
  }
  assert.equal(
    balancedWord.map((l) => parseInlineSpans(l).map((s) => s.text).join("")).join(""),
    "Supercalifragilistic"
  );

  // 6. CJK text inside `{bg:yellow}...{/bg}` wraps smoothly per character without breaking tags
  const cjkHl = "{bg:yellow}今天和朋友一起打游戏很开心{/bg}";
  const wrappedCjk = wrapMarkdownText(ctx, cjkHl, fontStr, 110, false);
  const balancedCjk = balanceWrappedLines(wrappedCjk.split("\n"));
  assert.ok(balancedCjk.length >= 2);
  for (const l of balancedCjk) {
    const spans = parseInlineSpans(l);
    assert.equal(spans.some((s) => s.text.includes("{") || s.text.includes("}")), false);
    assert.ok(spans.every((s) => Boolean(s.highlight)));
  }

  // 7. Real fenced code blocks still get full code-card width via measureBlockWidth
  const codeLines = ["```js", "const x = { a: 1 };", "```"];
  const blockW = measureBlockWidth(ctx, codeLines, fontStr, false);
  assert.ok(blockW >= 220);
});

test("#18: wrapped italic and inline code keep their style and hide delimiters", () => {
  const ctx = createMockMeasureCtx();
  const fontStr = "20px Excalifont, Xiaolai, sans-serif";
  const visible = (lines) =>
    lines.map((l) => parseInlineSpans(l).map((s) => s.text).join("")).join(" ");

  for (const [input, flag] of [
    ["*Good morning everyone*", "italic"],
    ["`Good morning everyone`", "code"],
    ["say *Good morning everyone* now", "italic"],
    ["say `Good morning everyone` now", "code"],
  ]) {
    // Wide control: one line, styled, no delimiters
    const wide = balanceWrappedLines(wrapMarkdownText(ctx, input, fontStr, 500, false).split("\n"));
    assert.equal(wide.length, 1, input);

    const narrow = balanceWrappedLines(
      wrapMarkdownText(ctx, input, fontStr, 110, false).split("\n")
    );
    assert.ok(narrow.length >= 3, `${input} wraps: ${JSON.stringify(narrow)}`);
    assert.equal(visible(narrow), visible(wide), `${input}: ${JSON.stringify(narrow)}`);
    const words = new Set(["Good", "morning", "everyone"]);
    for (const l of narrow) {
      for (const s of parseInlineSpans(l)) {
        assert.equal(/[*`]/.test(s.text), false, `${input}: delimiter in ${JSON.stringify(s)}`);
        if (words.has(s.text.trim())) assert.equal(Boolean(s[flag]), true, `${input}: ${JSON.stringify(s)}`);
      }
    }
  }
});

test("#18: balancer carries italic / code across lines without touching bold or lists", () => {
  assert.deepEqual(balanceWrappedLines(["前缀*斜体", "继续*结束"]), ["前缀*斜体*", "*继续*结束"]);
  assert.deepEqual(balanceWrappedLines(["a `code", "more` b"]), ["a `code`", "`more` b"]);
  // `*` inside carried code is literal
  assert.deepEqual(balanceWrappedLines(["`a*b", "c*d`"]), ["`a*b`", "`c*d`"]);
  // Bold inside italic is not mistaken for the italic closer
  assert.deepEqual(balanceWrappedLines(["*x **y**", "z*"]), ["*x **y***", "*z*"]);
  // List markers and lone asterisks are untouched
  assert.deepEqual(balanceWrappedLines(["* item one", "* item two"]), ["* item one", "* item two"]);
  assert.deepEqual(balanceWrappedLines(["2 * 3 = 6", "ok"]), ["2 * 3 = 6", "ok"]);
});
