import assert from "node:assert/strict";
import test from "node:test";
import {
  buildElementsPayload,
  findFreeY,
  getCopyableTextElements,
  joinElementsText,
} from "../src/canvasClipboard.js";
import { createEditHistory } from "../src/liveEditorDom.js";
import { enforcePinnedPositions } from "../src/outlineCore.js";
import {
  getAutoWrapCap,
  planAutoWrap,
  shouldPasteAsSingleText,
  splitWrappable,
} from "../src/textAutoWrap.js";

// 10 units per character, widest line wins
const measure = (t) => Math.max(...t.split("\n").map((l) => l.length * 10));
const text = (over = {}) => ({
  id: "t1",
  type: "text",
  x: 0,
  y: 0,
  width: 100,
  autoResize: true,
  textAlign: "left",
  ...over,
});

test("auto wrap cap follows font size and stays inside the viewport", () => {
  assert.equal(getAutoWrapCap({ fontSize: 20 }), 720);
  assert.equal(getAutoWrapCap({ fontSize: 20, x: 72, viewportWidth: 1200 }), 720);
  assert.equal(getAutoWrapCap({ fontSize: 20, x: 700, viewportWidth: 1200 }), 468);
  assert.equal(getAutoWrapCap({ fontSize: 20, x: 1150, viewportWidth: 1200 }), 320);
});

test("planAutoWrap only touches text that outgrew the cap", () => {
  const long = "x".repeat(100);
  assert.equal(planAutoWrap(text(), "short", { cap: 720, measure }), null);
  assert.equal(planAutoWrap(text({ containerId: "r" }), long, { cap: 720, measure }), null);
  assert.equal(planAutoWrap(text({ autoResize: false }), long, { cap: 720, measure }), null);

  const plan = planAutoWrap(text(), long, { cap: 720, measure });
  assert.equal(plan.width, 720);
  assert.equal(plan.autoResize, false);
  assert.equal(plan.customData.autoWrap, true);

  const centered = planAutoWrap(text({ textAlign: "center", x: 0, width: 1000 }), long, {
    cap: 720,
    measure,
  });
  assert.equal(centered.x, 140);
});

test("tables and code keep their width when wrapping", () => {
  const table = `| ${"a".repeat(90)} | b |\n| --- | --- |\n| 1 | 2 |`;
  assert.equal(planAutoWrap(text(), table, { cap: 720, measure }), null);
  const mixed = `${"x".repeat(100)}\n${table}`;
  assert.ok(planAutoWrap(text(), mixed, { cap: 720, measure }).width > 900);

  const wrapped = text({ autoResize: false, width: 720, customData: { autoWrap: true } });
  assert.ok(planAutoWrap(wrapped, mixed, { cap: 720, measure }).width > 900);

  const { paragraphs, rigid } = splitWrappable("a\n```js\nlong code\n```\nb");
  assert.deepEqual(paragraphs, ["a", "b"]);
  assert.equal(rigid.length, 3);
});

test("multi-line paste becomes one text box except for embeds, charts and diagrams", () => {
  assert.equal(shouldPasteAsSingleText({ text: "# a\n- b" }), true);
  assert.equal(shouldPasteAsSingleText({ text: "one line" }), false);
  assert.equal(shouldPasteAsSingleText({ text: "a\nb", elements: [] }), false);
  assert.equal(shouldPasteAsSingleText({ text: "a\t1\nb\t2", spreadsheet: {} }), false);
  assert.equal(shouldPasteAsSingleText({ text: "flowchart TD\nA-->B" }), false);
  assert.equal(shouldPasteAsSingleText({ text: "https://a.com\nhttps://b.com" }), false);
});

test("copying text boxes yields their text in reading order", () => {
  const a = text({ id: "a", y: 100, text: "第二", originalText: "第二" });
  const b = text({ id: "b", y: 0, text: "wrap\nped", originalText: "wrapped" });
  const rect = { id: "r", type: "rectangle" };
  const pick = (ids, extra = {}) =>
    getCopyableTextElements([a, b, rect], {
      selectedElementIds: Object.fromEntries(ids.map((i) => [i, true])),
      ...extra,
    });
  assert.equal(joinElementsText(pick(["a", "b"])), "wrapped\n\n第二");
  assert.equal(pick(["a", "r"]), null);
  assert.equal(pick([]), null);
  assert.equal(pick(["a"], { editingTextElement: a }), null);
});

test("copies of the pinned note are ordinary movable text", () => {
  const note = text({
    x: 72,
    y: 112,
    customData: { isNoteAnchor: true, pinned: true, pinnedX: 72, pinnedY: 112, cjkFont: "k" },
  });
  const [copy] = JSON.parse(buildElementsPayload([note])).elements;
  assert.deepEqual(copy.customData, { cjkFont: "k" });

  const { elements } = enforcePinnedPositions([note, { ...note, id: "dup", x: 82, y: 122 }]);
  assert.equal(elements[0].x, 72);
  assert.deepEqual([elements[1].x, elements[1].y], [82, 122]);
  assert.deepEqual(elements[1].customData, { cjkFont: "k" });
});

test("new tables land below existing content", () => {
  const box = { x: 0, y: 100, width: 100, height: 50 };
  assert.equal(findFreeY(box, []), 100);
  assert.equal(findFreeY(box, [{ x: 500, y: 100, width: 50, height: 50 }]), 100);
  assert.equal(
    findFreeY(box, [
      { x: 0, y: 200, width: 100, height: 50 },
      { x: 0, y: 90, width: 100, height: 60 },
    ]),
    274
  );
});

test("edit history merges typing but keeps structural steps apart", () => {
  const h = createEditHistory();
  h.reset("", "s0");
  h.record("a", "s0", "s1", "type", 0);
  h.record("ab", "s1", "s2", "type", 100);
  h.record("ab|", "s2", "s3", null, 150);
  h.record("ab|c", "s3", "s4", "type", 200);
  assert.deepEqual(h.undo(), { html: "ab|", sel: "s3" });
  assert.deepEqual(h.undo(), { html: "ab", sel: "s2" });
  assert.deepEqual(h.undo(), { html: "", sel: "s0" });
  assert.equal(h.undo(), null);
  assert.deepEqual(h.redo(), { html: "ab", sel: "s2" });
  h.record("abX", "s2", "s5", "type", 5000);
  assert.equal(h.redo(), null);
});
