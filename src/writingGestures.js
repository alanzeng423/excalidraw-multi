import {
  distance,
  isFingerGestureTool,
  midpoint,
  panScroll,
  pinchState,
  withPendingViewport,
} from "./penCore.js";

// Ignore finger touches this long after the Pencil lifts (palm rejection).
export const PALM_GRACE_MS = 450;

function defaultIsCanvasTarget(target) {
  return (
    typeof HTMLCanvasElement !== "undefined" &&
    target instanceof HTMLCanvasElement &&
    Boolean(target.closest(".excalidraw"))
  );
}

/**
 * iPad writing mode: finger touches on the canvas never reach Excalidraw
 * (so they can never draw, select or zoom by accident). Instead one finger
 * pans and two fingers pan + pinch-zoom. Touches while the Pencil is down —
 * or shortly after it lifts — are swallowed and ignored (palm rejection).
 */
export function attachWritingGestures(api, {
  target = window,
  requestFrame = (cb) => requestAnimationFrame(cb),
  cancelFrame = (id) => cancelAnimationFrame(id),
  now = () => performance.now(),
  isCanvasTarget = defaultIsCanvasTarget,
} = {}) {
  const touches = new Map(); // pointerId -> { x, y } (client coords)
  let penDown = false;
  let lastPenUp = 0;
  let gesture = null;
  let raf = 0;
  let pending = null;

  const flush = () => {
    raf = 0;
    if (!pending) return;
    const patch = pending;
    pending = null;
    api.updateScene({ appState: patch });
  };
  const schedule = (patch) => {
    pending = patch;
    if (!raf) raf = requestFrame(flush);
  };

  const rel = (st, p) => ({
    x: p.x - (st.offsetLeft || 0),
    y: p.y - (st.offsetTop || 0),
  });

  // (Re)baseline the gesture whenever the set of fingers changes. Start from
  // the latest *queued* viewport too: a pan frame may still be pending when a
  // finger lands or lifts, and rebasing from the committed state would snap
  // the canvas back.
  const baseline = () => {
    gesture = null;
    if (penDown || now() - lastPenUp < PALM_GRACE_MS) return;
    const st = withPendingViewport(api.getAppState(), pending);
    const pts = [...touches.values()];
    if (pts.length === 1) {
      gesture = {
        type: "pan",
        origin: pts[0],
        start: { scrollX: st.scrollX, scrollY: st.scrollY, zoom: st.zoom.value },
      };
    } else if (pts.length === 2) {
      gesture = {
        type: "pinch",
        start: {
          center: rel(st, midpoint(pts[0], pts[1])),
          distance: distance(pts[0], pts[1]),
          zoom: st.zoom.value,
          scrollX: st.scrollX,
          scrollY: st.scrollY,
        },
      };
    }
  };

  const shouldTakeOver = (e) => {
    if (e.pointerType !== "touch" || !isCanvasTarget(e.target)) return false;
    const st = api.getAppState();
    if (st.viewModeEnabled || st.editingTextElement) return false;
    return isFingerGestureTool(st.activeTool?.type);
  };

  const swallow = (e) => {
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  };

  const onDown = (e) => {
    if (e.pointerType === "pen") {
      penDown = true;
      gesture = null;
      return;
    }
    if (!shouldTakeOver(e)) return;
    swallow(e);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    baseline();
  };

  const onMove = (e) => {
    if (!touches.has(e.pointerId)) return;
    swallow(e);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture) return;
    const st = withPendingViewport(api.getAppState(), pending);
    if (gesture.type === "pan" && touches.size === 1) {
      const p = touches.values().next().value;
      schedule(
        panScroll(gesture.start, p.x - gesture.origin.x, p.y - gesture.origin.y)
      );
    } else if (gesture.type === "pinch" && touches.size === 2) {
      const [a, b] = [...touches.values()];
      const next = pinchState(gesture.start, {
        center: rel(st, midpoint(a, b)),
        distance: distance(a, b),
      });
      schedule({
        zoom: { value: next.zoom },
        scrollX: next.scrollX,
        scrollY: next.scrollY,
      });
    }
  };

  const onUp = (e) => {
    if (e.pointerType === "pen") {
      penDown = false;
      lastPenUp = now();
      return;
    }
    if (!touches.has(e.pointerId)) return;
    swallow(e);
    touches.delete(e.pointerId);
    baseline();
  };

  // Safari fires its own GestureEvents for two-finger pinches; Excalidraw
  // would zoom around the last pointer position. Block them while we own
  // the touches.
  const onSafariGesture = (e) => {
    if (touches.size === 0) return;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  };

  const opts = { capture: true, passive: false };
  target.addEventListener("pointerdown", onDown, opts);
  target.addEventListener("pointermove", onMove, opts);
  target.addEventListener("pointerup", onUp, opts);
  target.addEventListener("pointercancel", onUp, opts);
  target.addEventListener("gesturestart", onSafariGesture, opts);
  target.addEventListener("gesturechange", onSafariGesture, opts);
  target.addEventListener("gestureend", onSafariGesture, opts);
  return () => {
    cancelFrame(raf);
    target.removeEventListener("pointerdown", onDown, opts);
    target.removeEventListener("pointermove", onMove, opts);
    target.removeEventListener("pointerup", onUp, opts);
    target.removeEventListener("pointercancel", onUp, opts);
    target.removeEventListener("gesturestart", onSafariGesture, opts);
    target.removeEventListener("gesturechange", onSafariGesture, opts);
    target.removeEventListener("gestureend", onSafariGesture, opts);
  };
}
