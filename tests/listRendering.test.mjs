import test from "node:test";
import assert from "node:assert/strict";

function measure(font, str) {
  const fs = parseFloat(String(font).match(/(\d+(?:\.\d+)?)px/)?.[1] || "20");
  let width = 0;
  for (const ch of String(str || "")) {
    width += /[一-鿿]/.test(ch) ? fs : ch === " " ? fs * 0.35 : fs * 0.58;
  }
  return width;
}

function createCtx() {
  const calls = [];
  const target = {
    font: "20px Test",
    measureText(str) {
      return { width: measure(this.font, str) };
    },
    fillText(text, x, y) {
      calls.push({ op: "text", text, x, y, font: this.font });
    },
    arc(x, y, r) {
      calls.push({ op: "arc", x, y, r });
    },
  };
  const ctx = new Proxy(target, {
    get: (obj, key) => (key in obj ? obj[key] : key === "calls" ? calls : () => {}),
    set: (obj, key, value) => ((obj[key] = value), true),
  });
  return ctx;
}

globalThis.document ??= { createElement: () => ({ getContext: () => createCtx() }) };
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };

const {
  balanceWrappedLines,
  initNativeMarkdown,
  mapLineStarts,
  measureBlockHeight,
  measureBlockWidth,
  parseMarkdownBlocks,
  wrapMarkdownText,
} = await import("../src/nativeMarkdown.js");
const { markdownToHtml } = await import("../src/richMarkdownDom.js");
const { refitTextElements } = await import("../src/textRefit.js");
const bridge = initNativeMarkdown();
bridge.enabled = true;

const FONT = "20px Test";
const canvasKinds = (text) => {
  const lines = text.split("\n");
  const starts = mapLineStarts(lines, text);
  return parseMarkdownBlocks(balanceWrappedLines(lines, starts), starts).map((b) => b.parsed.kind);
};
const editorKinds = (text) =>
  [...markdownToHtml(text).matchAll(/data-block="(\w+)"/g)].map((m) => m[1]);
const visible = (blocks) => blocks.map((b) => b.parsed.spans.map((s) => s.text).join(""));

function draw(element) {
  const ctx = createCtx();
  bridge.drawCanvasText(ctx, element, element.text.split("\n"), {
    fontFamilyStr: "Test",
    lineHeightPx: 25,
    baselineOffset: (fs, lh) => (lh + fs * 0.6) / 2,
  });
  return ctx.calls;
}

const textElement = (originalText, props = {}) => {
  const text = props.maxWidth
    ? wrapMarkdownText(createCtx(), originalText, FONT, props.maxWidth)
    : originalText;
  const lines = text.split("\n");
  return {
    type: "text",
    text,
    originalText,
    fontSize: 20,
    lineHeight: 1.25,
    textAlign: "left",
    strokeColor: "#1e1e1e",
    width: props.maxWidth || measureBlockWidth(createCtx(), lines, FONT),
    height: measureBlockHeight(lines, 20, 1.25),
    ...props,
  };
};

test("list items with stray * == ~~ ` keep their marker on the canvas", () => {
  for (const text of [
    "- 2*3\n- 4*5",
    "1. a*b\n2. c*d",
    "1. 判断 a==b\n2. 再判断 c==d",
    "1. 约~~5\n2. 约~~6",
    "- **重点\n- 第二**条",
    "- it`s\n- that`s",
    "1. 价格*\n2. 数量*\n3. 合计",
    "* 一*\n* *二*",
    "- a**2\n- b**2",
  ]) {
    assert.deepEqual(canvasKinds(text), editorKinds(text), text);
    assert.ok(canvasKinds(text).every((k) => k === "bullet" || k === "ordered"), text);
    const lines = text.split("\n");
    assert.deepEqual(balanceWrappedLines(lines, mapLineStarts(lines, text)), lines, text);
    // Also without the original text to compare with
    assert.deepEqual(balanceWrappedLines(lines), lines, text);
  }
});

test("a color tag spanning several items colors each one and keeps the markers", () => {
  const text = "- {c:red}红\n- 继续{/c}\n- 完";
  const lines = text.split("\n");
  assert.deepEqual(balanceWrappedLines(lines, mapLineStarts(lines, text)), [
    "- {c:red}红{/c}",
    "- {c:red}继续{/c}",
    "- 完",
  ]);
  assert.deepEqual(editorKinds(text), ["bullet", "bullet", "bullet"]);
  assert.equal(markdownToHtml(text).match(/data-md-color="red"/g).length, 2);
});

test("wrapped lines are recognized as part of their paragraph", () => {
  const original = "- 一二三四五六七八\n\n正文 hello world\n1. 短";
  assert.deepEqual(
    mapLineStarts(["- 一二三四", "五六七八", " ", "正文 hello", "world", "1. 短"], original),
    [true, false, true, true, false, true]
  );
  assert.equal(mapLineStarts(["完全不同"], original), null);
  assert.equal(mapLineStarts(["a", "b"], undefined), null);
});

test("a wrapped line that looks like a list item or heading is not turned into one", () => {
  const text = "1. 说明 - 计划 2. 其他 # 井号";
  for (let width = 60; width <= 240; width += 10) {
    const lines = wrapMarkdownText(createCtx(), text, FONT, width).split("\n");
    const starts = mapLineStarts(lines, text);
    assert.ok(starts, String(width));
    const blocks = parseMarkdownBlocks(balanceWrappedLines(lines, starts), starts);
    assert.equal(blocks.filter((b) => !b.parsed.continuation).length, 1);
    assert.ok(blocks.every((b) => b.parsed.kind === "ordered"));
    assert.equal(visible(blocks).join("").replace(/\s/g, ""), "说明-计划2.其他#井号");
  }
});

test("wrapped list lines fit the box and start under the text of the first line", () => {
  const el = textElement("- 一二三四五六七八九十一二三四五\n- 短", { maxWidth: 140 });
  const calls = draw(el);
  const texts = calls.filter((c) => c.op === "text");
  assert.ok(texts.length > 3);
  assert.equal(new Set(texts.map((c) => c.x)).size, 1);
  assert.equal(texts[0].x, 18);
  for (const c of texts) assert.ok(c.x + measure(c.font, c.text) <= 140, c.text);
  assert.equal(calls.filter((c) => c.op === "arc").length, 2, "one dot per item");
});

test("wrapped headings keep their size, in drawing and in the measured height", () => {
  const el = textElement("# 一二三四五六七八\n正文", { maxWidth: 140 });
  assert.equal(el.text.split("\n").length, 3);
  assert.ok(Math.abs(el.height - 25 * (1.38 * 2 + 1)) < 0.01);
  const sizes = draw(el)
    .filter((c) => c.op === "text")
    .map((c) => parseFloat(c.font.match(/([\d.]+)px/)[1]).toFixed(1));
  assert.deepEqual([...new Set(sizes)], ["27.6", "20.0"]);
});

test("boxes wrapped by an earlier version are never drawn outside their width", () => {
  const el = textElement("- 一二三四五六七八九十一二三", { width: 140, height: 50 });
  el.text = "- 一二三四五六\n七八九十一二三";
  const texts = draw(el).filter((c) => c.op === "text");
  assert.deepEqual(texts.map((c) => c.x), [18, 0]);
});

test("changing text outside the editor wraps it again inside its shape or fixed width", () => {
  const shape = { id: "s", type: "rectangle", x: 100, y: 50, width: 170, height: 60 };
  const bound = {
    ...textElement("图形里的一段比较长的文字需要换行"),
    id: "t",
    containerId: "s",
    textAlign: "center",
    verticalAlign: "middle",
    x: 0,
    y: 0,
  };
  const fixed = { ...textElement("一二三四五六七八九十"), id: "f", x: 5, y: 5, width: 100, autoResize: false };
  const free = { ...textElement("一二三四五六七八九十"), id: "n", x: 5, y: 5, autoResize: true };
  const out = refitTextElements([shape, bound, fixed, free], (el) => {
    const next = `1. ${el.originalText}`;
    return { ...el, text: next, originalText: next };
  });
  const get = (id) => out.find((el) => el.id === id);

  const lines = get("t").text.split("\n");
  assert.ok(lines.length > 1);
  assert.ok(get("t").width <= 160);
  assert.ok(get("t").x >= 105);
  assert.ok(get("s").height >= get("t").height + 10, "shape grows with its text");
  assert.ok(get("t").y >= 55);

  assert.equal(get("f").width, 100);
  assert.ok(get("f").text.split("\n").length > 1);
  assert.equal(get("n").text, "1. 一二三四五六七八九十");

  const same = [shape, bound];
  assert.equal(refitTextElements(same, () => null), same);
});
