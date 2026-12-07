import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMatchedSizeElements,
  buildSnappedLinearElement,
  collectReferenceBoxes,
  computeDragGuides,
  computeLinearAxisGuide,
  computeResizeGuides,
  getElementBox,
  resolveDrawAnchorPoint,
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

test("Feature #2: computeLinearAxisGuide detects horizontal/vertical dashed lines & ignores diagonals", () => {
  // Nearly horizontal dashed line drawn right-to-left (negative dx)
  const hLine = {
    id: "l1",
    type: "line",
    strokeStyle: "dashed",
    x: 300,
    y: 120,
    width: 200,
    height: 4,
    angle: 0,
    points: [
      [0, 0],
      [-200, 4],
    ],
  };
  const hGuide = computeLinearAxisGuide(hLine, { activePointIndex: 1, zoom: 1 });
  assert.ok(hGuide);
  assert.equal(hGuide.orientation, "horizontal");
  assert.equal(hGuide.angleDeg, 0);
  assert.equal(hGuide.canSnap, true);
  assert.equal(hGuide.needsSnap, true);
  assert.deepEqual(hGuide.snappedMovingPoint, { x: 100, y: 120 });
  // Badge anchor stays strictly on the right side (maxX = 300)
  assert.equal(hGuide.badgeAnchor.x, 300);

  // Nearly vertical line
  const vLine = {
    id: "l2",
    type: "line",
    strokeStyle: "dotted",
    x: 150,
    y: 80,
    width: 3,
    height: 180,
    angle: 0,
    points: [
      [0, 0],
      [-3, 180],
    ],
  };
  const vGuide = computeLinearAxisGuide(vLine, { activePointIndex: 1, zoom: 1 });
  assert.ok(vGuide);
  assert.equal(vGuide.orientation, "vertical");
  assert.equal(vGuide.angleDeg, 90);
  assert.deepEqual(vGuide.snappedMovingPoint, { x: 150, y: 260 });
  assert.equal(vGuide.badgeAnchor.x, 150);
  assert.equal(vGuide.badgeAnchor.y, 170);

  // Diagonal line returns null (uncluttered)
  const diag = {
    id: "l3",
    type: "line",
    x: 0,
    y: 0,
    width: 120,
    height: 90,
    angle: 0,
    points: [
      [0, 0],
      [120, 90],
    ],
  };
  assert.equal(computeLinearAxisGuide(diag, { zoom: 1 }), null);

  // Arrow with bound end protects binding by setting canSnap = false
  const boundArrow = {
    id: "a1",
    type: "arrow",
    x: 100,
    y: 100,
    width: 150,
    height: 2,
    angle: 0,
    endBinding: { elementId: "box1" },
    points: [
      [0, 0],
      [150, 2],
    ],
  };
  const aGuide = computeLinearAxisGuide(boundArrow, { activePointIndex: 1, zoom: 1 });
  assert.ok(aGuide);
  assert.equal(aGuide.canSnap, false);
});

test("Feature #2: buildSnappedLinearElement normalizes points[0] and getElementBox/collectReferenceBoxes handle axis lines", () => {
  // Snap end point (index 1)
  const line = {
    id: "l1",
    type: "line",
    x: 100,
    y: 200,
    width: 180,
    height: 4,
    points: [
      [0, 0],
      [180, 4],
    ],
    version: 3,
  };
  const snappedEnd = buildSnappedLinearElement(line, 1, { x: 280, y: 200 }, 5000);
  assert.equal(snappedEnd.x, 100);
  assert.equal(snappedEnd.y, 200);
  assert.deepEqual(snappedEnd.points, [
    [0, 0],
    [180, 0],
  ]);
  assert.equal(snappedEnd.width, 180);
  assert.equal(snappedEnd.height, 0);
  assert.equal(snappedEnd.version, 4);

  // Snap start point (index 0) -> points[0] stays [0,0], end point world coords stay fixed!
  const snappedStart = buildSnappedLinearElement(line, 0, { x: 100, y: 204 }, 6000);
  assert.equal(snappedStart.x, 100);
  assert.equal(snappedStart.y, 204);
  assert.deepEqual(snappedStart.points, [
    [0, 0],
    [180, 0],
  ]);
  assert.equal(snappedStart.height, 0);

  // Negative-direction line box spans [100, 300], not [300, 500]
  const negLine = {
    id: "neg",
    type: "line",
    x: 300,
    y: 100,
    width: 200,
    height: 0,
    angle: 0,
    points: [
      [0, 0],
      [-200, 0],
    ],
  };
  const negBox = getElementBox(negLine);
  assert.equal(negBox.left, 100);
  assert.equal(negBox.right, 300);

  // collectReferenceBoxes includes straight axis-aligned lines & excludes diagonals
  const diagLine = {
    id: "diag",
    type: "line",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    angle: 0,
    points: [
      [0, 0],
      [100, 100],
    ],
  };
  const refs = collectReferenceBoxes([negLine, diagLine]);
  assert.deepEqual(
    refs.map((r) => r.id),
    ["neg"]
  );
});

test("Issue #11 regression: equal-size snapping preserves the starting corner across all four draw directions", () => {
  const refBoxes = collectReferenceBoxes([
    { id: "ref", type: "rectangle", x: 500, y: 500, width: 100, height: 100 },
  ]);

  const origin = { x: 200, y: 200 };
  const cases = [
    {
      name: "down-right",
      end: { x: 297, y: 297 },
      expected: { left: 200, top: 200, right: 300, bottom: 300 },
    },
    {
      name: "up-left",
      end: { x: 103, y: 103 },
      expected: { left: 100, top: 100, right: 200, bottom: 200 },
    },
    {
      name: "up-right",
      end: { x: 297, y: 103 },
      expected: { left: 200, top: 100, right: 300, bottom: 200 },
    },
    {
      name: "down-left",
      end: { x: 103, y: 297 },
      expected: { left: 100, top: 200, right: 200, bottom: 300 },
    },
  ];

  for (const c of cases) {
    // Path 1: Normal Excalidraw sequence starting with a 0x0 frame at origin
    const zeroBox = getElementBox({
      id: "new_el",
      type: "rectangle",
      x: origin.x,
      y: origin.y,
      width: 0,
      height: 0,
    });
    const anchorFromZero = resolveDrawAnchorPoint(zeroBox);
    assert.deepEqual(anchorFromZero, origin, `${c.name}: 0x0 frame anchor`);

    const dragBox = getElementBox({
      id: "new_el",
      type: "rectangle",
      x: Math.min(origin.x, c.end.x),
      y: Math.min(origin.y, c.end.y),
      width: Math.abs(c.end.x - origin.x),
      height: Math.abs(c.end.y - origin.y),
    });
    const anchorAfterMove = resolveDrawAnchorPoint(dragBox, {
      prevAnchor: anchorFromZero,
      initialBox: zeroBox,
    });
    const guides = computeResizeGuides(dragBox, refBoxes, 6, {
      anchorPoint: anchorAfterMove,
    });
    assert.ok(guides.snapBox, `${c.name}: expected equal-size snap`);
    assert.equal(guides.snapBox.left, c.expected.left, `${c.name}: left`);
    assert.equal(guides.snapBox.top, c.expected.top, `${c.name}: top`);
    assert.equal(guides.snapBox.right, c.expected.right, `${c.name}: right`);
    assert.equal(guides.snapBox.bottom, c.expected.bottom, `${c.name}: bottom`);

    // Path 2: Single-frame fast drag with captured pointerDownScene (no 0x0 frame)
    const anchorFromPtr = resolveDrawAnchorPoint(dragBox, {
      pointerDownScene: origin,
    });
    const guidesPtr = computeResizeGuides(dragBox, refBoxes, 6, {
      anchorPoint: anchorFromPtr,
    });
    assert.equal(guidesPtr.snapBox.left, c.expected.left, `${c.name} ptr: left`);
    assert.equal(guidesPtr.snapBox.top, c.expected.top, `${c.name} ptr: top`);
  }

  // Path 3: Multi-frame stationary-edge fallback without pointerDownScene or 0x0 frame
  const step1 = getElementBox({
    id: "new_el",
    type: "rectangle",
    x: 185,
    y: 185,
    width: 15,
    height: 15,
  });
  const step2 = getElementBox({
    id: "new_el",
    type: "rectangle",
    x: 103,
    y: 103,
    width: 97,
    height: 97,
  });
  const anchorFallback = resolveDrawAnchorPoint(step2, {
    prevAnchor: resolveDrawAnchorPoint(step1, { initialBox: step1 }),
    initialBox: step1,
  });
  assert.deepEqual(anchorFallback, { x: 200, y: 200 });
  const guidesFallback = computeResizeGuides(step2, refBoxes, 6, {
    anchorPoint: anchorFallback,
  });
  assert.equal(guidesFallback.snapBox.left, 100);
  assert.equal(guidesFallback.snapBox.top, 100);
  assert.equal(guidesFallback.snapBox.right, 200);
  assert.equal(guidesFallback.snapBox.bottom, 200);
});
