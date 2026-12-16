import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PENS,
  DEVICE_APP_STATE_KEYS,
  MAX_PENS,
  clampPenWidth,
  clampPenOpacity,
  createPenId,
  isFingerGestureTool,
  loadActivePenId,
  loadDevicePenMode,
  loadPens,
  loadWritingMode,
  movePen,
  normalizePens,
  panScroll,
  penFromAppState,
  penToAppState,
  pinchState,
  saveActivePenId,
  saveDevicePenMode,
  savePens,
  saveWritingMode,
} from "../src/penCore.js";

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test("pens: defaults when storage is empty or corrupt", () => {
  const s = memoryStorage();
  assert.deepEqual(loadPens(s), DEFAULT_PENS.map((p) => ({ ...p })));
  s.setItem("excalidraw-multi:pens:v1", "{not json");
  assert.equal(loadPens(s).length, DEFAULT_PENS.length);
  s.setItem("excalidraw-multi:pens:v1", "[]");
  assert.equal(loadPens(s).length, DEFAULT_PENS.length);
});

test("pens: save/load round trip with normalization", () => {
  const s = memoryStorage();
  savePens(
    [
      { id: "a", name: "  A  ", kind: "marker", color: "#FF0000", width: 40, opacity: 3 },
      { id: "a", name: "", kind: "bogus", color: "red", width: "x", opacity: null },
    ],
    s
  );
  const pens = loadPens(s);
  assert.equal(pens.length, 2);
  assert.deepEqual(pens[0], { id: "a", name: "A", kind: "marker", color: "#ff0000", width: 12, opacity: 10 });
  assert.notEqual(pens[1].id, "a", "duplicate ids are made unique");
  assert.equal(pens[1].kind, "fountain");
  assert.equal(pens[1].color, "#1e1e1e");
  assert.equal(pens[1].width, 1);
  assert.equal(pens[1].opacity, 100);
});

test("pens: capped at MAX_PENS", () => {
  const many = Array.from({ length: MAX_PENS + 5 }, (_, i) => ({ id: `p${i}`, color: "#000000", width: 1 }));
  assert.equal(normalizePens(many).length, MAX_PENS);
});

test("clamping", () => {
  assert.equal(clampPenWidth(0.1), 0.5);
  assert.equal(clampPenWidth(1.26), 1.3);
  assert.equal(clampPenWidth(99), 12);
  assert.equal(clampPenOpacity(0), 10);
  assert.equal(clampPenOpacity(101), 100);
});

test("active pen id falls back to first pen", () => {
  const s = memoryStorage();
  const pens = loadPens(s);
  assert.equal(loadActivePenId(pens, s), pens[0].id);
  saveActivePenId("pen-highlighter", s);
  assert.equal(loadActivePenId(pens, s), "pen-highlighter");
  saveActivePenId("gone", s);
  assert.equal(loadActivePenId(pens, s), pens[0].id);
});

test("pen <-> appState", () => {
  const pen = DEFAULT_PENS[4];
  assert.deepEqual(penToAppState(pen), {
    currentItemStrokeColor: "#ffd43b",
    currentItemStrokeWidth: 6,
    currentItemOpacity: 35,
  });
  assert.equal(penFromAppState(pen, penToAppState(pen)), null);
  const edited = penFromAppState(pen, { ...penToAppState(pen), currentItemStrokeWidth: 8 });
  assert.equal(edited.width, 8);
  assert.equal(edited.id, pen.id);
});

test("createPenId / movePen", () => {
  const pens = DEFAULT_PENS.map((p) => ({ ...p }));
  const id = createPenId(pens);
  assert.ok(!pens.some((p) => p.id === id));
  const moved = movePen(pens, pens[1].id, -1);
  assert.equal(moved[0].id, pens[1].id);
  assert.equal(movePen(pens, pens[0].id, -1), pens, "out of range is a no-op");
});

test("writing mode and device pen mode persistence", () => {
  const s = memoryStorage();
  assert.equal(loadWritingMode(s), false);
  saveWritingMode(true, s);
  assert.equal(loadWritingMode(s), true);
  assert.deepEqual(loadDevicePenMode(s), { penMode: false, penDetected: false });
  saveDevicePenMode({ penMode: true, penDetected: true }, s);
  assert.deepEqual(loadDevicePenMode(s), { penMode: true, penDetected: true });
});

test("pen mode is device state, excluded from the synced board appState", async () => {
  assert.deepEqual([...DEVICE_APP_STATE_KEYS], ["penMode", "penDetected"]);
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../src/storage.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("const TRANSIENT_APP_STATE_KEYS"), src.indexOf("];", src.indexOf("const TRANSIENT_APP_STATE_KEYS")));
  assert.match(block, /\.\.\.DEVICE_APP_STATE_KEYS/);
});

test("finger gestures are taken over for drawing tools only", () => {
  assert.equal(isFingerGestureTool("freedraw"), true);
  assert.equal(isFingerGestureTool("eraser"), true);
  assert.equal(isFingerGestureTool("rectangle"), true);
  assert.equal(isFingerGestureTool("selection"), false);
  assert.equal(isFingerGestureTool("text"), false);
  assert.equal(isFingerGestureTool("hand"), false);
});

test("panScroll divides screen delta by zoom", () => {
  assert.deepEqual(panScroll({ scrollX: 10, scrollY: -5, zoom: 2 }, 40, -20), { scrollX: 30, scrollY: -15 });
});

test("pinchState keeps the scene point under the fingers", () => {
  const start = { center: { x: 300, y: 200 }, distance: 100, zoom: 1, scrollX: -50, scrollY: 20 };
  const sceneAt = (st, p) => ({ x: p.x / st.zoom - st.scrollX, y: p.y / st.zoom - st.scrollY });
  const anchor = sceneAt({ zoom: 1, scrollX: -50, scrollY: 20 }, start.center);

  const zoomed = pinchState(start, { center: { x: 300, y: 200 }, distance: 250 });
  assert.equal(zoomed.zoom, 2.5);
  const a1 = sceneAt(zoomed, { x: 300, y: 200 });
  assert.ok(Math.abs(a1.x - anchor.x) < 1e-9 && Math.abs(a1.y - anchor.y) < 1e-9);

  const moved = pinchState(start, { center: { x: 360, y: 150 }, distance: 100 });
  assert.equal(moved.zoom, 1);
  const a2 = sceneAt(moved, { x: 360, y: 150 });
  assert.ok(Math.abs(a2.x - anchor.x) < 1e-9 && Math.abs(a2.y - anchor.y) < 1e-9);

  assert.equal(pinchState(start, { center: start.center, distance: 1 }).zoom, 0.1, "clamped");
});
