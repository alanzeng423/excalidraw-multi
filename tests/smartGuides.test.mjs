import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMatchedSizeElements,
  collectReferenceBoxes,
  computeDragGuides,
  computeResizeGuides,
  getElementBox,
} from "../src/smartGuidesCore.js";

test("computeDragGuides detects edge/center alignment and horizontal/vertical equal spacing", () => {
  const refBoxes = collectReferenceBoxes([
    { id: "a", type: "rectangle", x: 100, y: 100, width: 120, height: 80 },
    { id: "c", type: "rectangle", x: 420, y: 100, width: 120, height: 80 },
  ]);

  // Dragging B to center between A (right=220) and C (left=420):
  // available span = 200, B width = 120 => equal gap = 40 => target left = 260
  const activeBox = getElementBox({
    id: "b",
    type: "rectangle",
    x: 262,
    y: 101,
    width: 120,
    height: 80,
  });

  const res = computeDragGuides(activeBox, refBoxes, 6);
  // Horizontal top/center/bottom alignment lines detected
  assert.ok(
    res.alignmentLines.some(
      (l) => l.orientation === "horizontal" && Math.abs(l.y - 100) < 1
    )
  );
  // Equal spacing detects two 40px horizontal gaps and snaps dx = -2
  assert.equal(res.spacingGuides.length, 2);
  assert.equal(res.spacingGuides[0].distance, 40);
  assert.equal(res.spacingGuides[1].distance, 40);
  assert.equal(res.dx, -2);
});

test("computeResizeGuides matches equal width/height and preserves anchored edge", () => {
  const refBoxes = collectReferenceBoxes([
    { id: "ref1", type: "rectangle", x: 50, y: 50, width: 240, height: 120 },
  ]);

  // Case 1: Dragging right edge of box B (left anchored at 360) from width 180 -> 237 (within 6px of 240)
  const anchorRightDrag = getElementBox({
    id: "b",
    type: "rectangle",
    x: 360,
    y: 260,
    width: 180,
    height: 90,
  });
  const resizingRight = getElementBox({
    id: "b",
    type: "rectangle",
    x: 360,
    y: 260,
    width: 237,
    height: 90,
  });

  const resW = computeResizeGuides(resizingRight, refBoxes, 6, {
    anchorBox: anchorRightDrag,
  });
  assert.equal(resW.sizeGuides.length, 1);
  assert.equal(resW.sizeGuides[0].axis, "width");
  assert.equal(resW.sizeGuides[0].value, 240);
  assert.equal(resW.sizeGuides[0].boxes.length, 2); // active + matched ref1
  assert.equal(resW.snapBox.left, 360);
  assert.equal(resW.snapBox.width, 240);
  assert.equal(resW.snapBox.height, 90);

  // Case 2: Dragging left edge (right anchored at 540) to width 243 -> snaps to 240 keeping right at 540
  const resizingLeft = getElementBox({
    id: "b",
    type: "rectangle",
    x: 297,
    y: 260,
    width: 243,
    height: 118,
  });
  const resBoth = computeResizeGuides(resizingLeft, refBoxes, 6, {
    anchorBox: anchorRightDrag,
  });
  assert.equal(resBoth.sizeGuides.length, 2);
  assert.equal(resBoth.snapBox.width, 240);
  assert.equal(resBoth.snapBox.left, 300); // 540 - 240
  assert.equal(resBoth.snapBox.height, 120);
  assert.equal(resBoth.snapBox.top, 260);
});

test("buildMatchedSizeElements unifies width/height/both and re-centers bound text", () => {
  const elements = [
    { id: "r1", type: "rectangle", x: 100, y: 100, width: 240, height: 100 },
    {
      id: "r2",
      type: "rectangle",
      x: 400,
      y: 100,
      width: 160,
      height: 140,
      boundElements: [{ id: "t2", type: "text" }],
    },
    {
      id: "t2",
      type: "text",
      containerId: "r2",
      x: 440,
      y: 155,
      width: 80,
      height: 30,
      verticalAlign: "middle",
    },
    { id: "r3", type: "rectangle", x: 700, y: 100, width: 100, height: 60, locked: true },
  ];

  const selected = { r1: true, r2: true, r3: true };

  // Match Width -> r2 expands to 240; locked r3 stays untouched; t2 re-centers at 400 + (240-80)/2 = 480
  const wRes = buildMatchedSizeElements(elements, selected, "width", 1000);
  assert.equal(wRes.changed, true);
  assert.equal(wRes.targetWidth, 240);
  const r2W = wRes.elements.find((e) => e.id === "r2");
  const t2W = wRes.elements.find((e) => e.id === "t2");
  const r3W = wRes.elements.find((e) => e.id === "r3");
  assert.equal(r2W.width, 240);
  assert.equal(r2W.height, 140);
  assert.equal(t2W.x, 480);
  assert.equal(r3W.width, 100);

  // Match Both -> r1 & r2 both become 240 x 140
  const bothRes = buildMatchedSizeElements(elements, selected, "both", 2000);
  assert.equal(bothRes.changed, true);
  assert.equal(bothRes.elements.find((e) => e.id === "r1").width, 240);
  assert.equal(bothRes.elements.find((e) => e.id === "r1").height, 140);
  assert.equal(bothRes.elements.find((e) => e.id === "r2").width, 240);
  assert.equal(bothRes.elements.find((e) => e.id === "r2").height, 140);
});
