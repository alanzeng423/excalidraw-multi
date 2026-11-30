import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBlockFormat,
  applyFormatToWholeText,
} from "../src/textFormatting.js";

test("Body (normal) converts mixed heading + normal lines into all plain body text", () => {
  const input = "# 会议纪要\n周一开会";
  const result = applyFormatToWholeText(input, {
    type: "block",
    kind: "normal",
    force: true,
  });
  assert.equal(result, "会议纪要\n周一开会");
});

test("Body (normal) strips headings regardless of which line holds the heading", () => {
  const input = "普通开头\n## 二级标题\n### 三级标题";
  const result = applyFormatToWholeText(input, {
    type: "block",
    kind: "normal",
    force: true,
  });
  assert.equal(result, "普通开头\n二级标题\n三级标题");
});

test("Body (normal) works on a partial multi-line selection without promoting plain lines", () => {
  const input = "# 会议纪要\n周一开会\n## 行动项";
  // Select first two lines only ("# 会议纪要\n周一开会")
  const end = "# 会议纪要\n周一开会".length;
  const res = applyBlockFormat(input, 0, end, "normal", { force: true });
  assert.equal(res.text, "会议纪要\n周一开会\n## 行动项");
});

test("Heading picker with force=true sets all selected lines to target heading without toggling off", () => {
  const mixed = "# 会议纪要\n周一开会";
  assert.equal(
    applyFormatToWholeText(mixed, { type: "block", kind: "h1", force: true }),
    "# 会议纪要\n# 周一开会"
  );

  // Clicking H1 again when already H1 stays H1 (idempotent)
  assert.equal(
    applyFormatToWholeText("# 会议纪要", { type: "block", kind: "h1", force: true }),
    "# 会议纪要"
  );

  // Switching H1 + normal to H2 converts both lines to H2
  assert.equal(
    applyFormatToWholeText(mixed, { type: "block", kind: "h2", force: true }),
    "## 会议纪要\n## 周一开会"
  );
});

test("Cell inline highlight toggles ==text== cleanly without affecting plain content", () => {
  const highlighted = applyFormatToWholeText("重点事项", {
    type: "highlight",
    color: "yellow",
  });
  assert.equal(highlighted, "==重点事项==");

  const unhighlighted = applyFormatToWholeText(highlighted, {
    type: "highlight",
    color: "yellow",
  });
  assert.equal(unhighlighted, "重点事项");
});
