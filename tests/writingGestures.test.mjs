import test from "node:test";
import assert from "node:assert/strict";
import { attachWritingGestures } from "../src/writingGestures.js";

function setup() {
  const state = {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    offsetLeft: 0,
    offsetTop: 0,
    activeTool: { type: "freedraw" },
  };
  const api = {
    getAppState: () => state,
    updateScene: ({ appState }) => Object.assign(state, appState),
  };
  const frames = [];
  const target = new EventTarget();
  const detach = attachWritingGestures(api, {
    target,
    requestFrame: (cb) => frames.push(cb),
    cancelFrame: () => {},
    now: () => 10_000,
    isCanvasTarget: () => true,
  });
  const fire = (type, pointerId, x, y, pointerType = "touch") => {
    const e = new Event(type, { cancelable: true });
    Object.assign(e, { pointerId, clientX: x, clientY: y, pointerType });
    target.dispatchEvent(e);
  };
  const flush = () => {
    while (frames.length) frames.shift()();
  };
  return { state, fire, flush, detach };
}

function panThenPinch({ flushBeforeSecondFinger }) {
  const { state, fire, flush, detach } = setup();
  fire("pointerdown", 1, 100, 100);
  fire("pointermove", 1, 160, 100);
  if (flushBeforeSecondFinger) flush();
  fire("pointerdown", 2, 260, 100);
  flush();
  assert.equal(state.scrollX, 60, "pan is displayed");
  fire("pointermove", 2, 262, 100);
  flush();
  detach();
  return state;
}

test("adding a finger while a pan frame is queued does not snap back (#19)", () => {
  const control = panThenPinch({ flushBeforeSecondFinger: true });
  const raced = panThenPinch({ flushBeforeSecondFinger: false });
  assert.ok(Math.abs(control.scrollX - 56.86) < 0.05, `control ${control.scrollX}`);
  assert.ok(Math.abs(raced.scrollX - control.scrollX) < 1e-9, `raced ${raced.scrollX}`);
  assert.equal(raced.zoom.value, control.zoom.value);
});

test("lifting a finger while a pinch frame is queued keeps the viewport (#19)", () => {
  const { state, fire, flush, detach } = setup();
  fire("pointerdown", 1, 100, 100);
  fire("pointerdown", 2, 300, 100);
  fire("pointermove", 2, 500, 100); // zoom in, frame still queued
  fire("pointerup", 2, 500, 100);
  flush();
  const afterPinch = { scrollX: state.scrollX, zoom: state.zoom.value };
  assert.ok(afterPinch.zoom > 1.9, "pinch applied");
  fire("pointermove", 1, 100, 100); // finger 1 hasn't moved: no jump
  flush();
  assert.equal(state.zoom.value, afterPinch.zoom);
  assert.ok(Math.abs(state.scrollX - afterPinch.scrollX) < 1e-9, `${state.scrollX}`);
  fire("pointermove", 1, 140, 100);
  flush();
  assert.ok(Math.abs(state.scrollX - (afterPinch.scrollX + 40 / afterPinch.zoom)) < 1e-9);
  detach();
});

test("touches while the pen is down are ignored", () => {
  const { state, fire, flush, detach } = setup();
  fire("pointerdown", 9, 50, 50, "pen");
  fire("pointerdown", 1, 100, 100);
  fire("pointermove", 1, 200, 100);
  flush();
  assert.equal(state.scrollX, 0);
  detach();
});
