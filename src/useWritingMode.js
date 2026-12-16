import { useEffect } from "react";
import {
  distance,
  isFingerGestureTool,
  loadDevicePenMode,
  midpoint,
  panScroll,
  pinchState,
  saveDevicePenMode,
} from "./penCore";

// Ignore finger touches this long after the Pencil lifts (palm rejection).
const PALM_GRACE_MS = 450;

function isCanvasTarget(target) {
  return (
    target instanceof HTMLCanvasElement && Boolean(target.closest(".excalidraw"))
  );
}

/**
 * iPad writing mode: finger touches on the canvas never reach Excalidraw
 * (so they can never draw, select or zoom by accident). Instead one finger
 * pans and two fingers pan + pinch-zoom. Touches while the Pencil is down —
 * or shortly after it lifts — are swallowed and ignored (palm rejection).
 */
export function useWritingModeGestures(api, enabled) {
  useEffect(() => {
    if (!api || !enabled) return;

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
      if (!raf) raf = requestAnimationFrame(flush);
    };

    const rel = (st, p) => ({
      x: p.x - (st.offsetLeft || 0),
      y: p.y - (st.offsetTop || 0),
    });

    // (Re)baseline the gesture whenever the set of fingers changes.
    const baseline = () => {
      gesture = null;
      if (penDown || performance.now() - lastPenUp < PALM_GRACE_MS) return;
      const st = api.getAppState();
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
      const st = api.getAppState();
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
        lastPenUp = performance.now();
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
    window.addEventListener("pointerdown", onDown, opts);
    window.addEventListener("pointermove", onMove, opts);
    window.addEventListener("pointerup", onUp, opts);
    window.addEventListener("pointercancel", onUp, opts);
    window.addEventListener("gesturestart", onSafariGesture, opts);
    window.addEventListener("gesturechange", onSafariGesture, opts);
    window.addEventListener("gestureend", onSafariGesture, opts);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointerdown", onDown, opts);
      window.removeEventListener("pointermove", onMove, opts);
      window.removeEventListener("pointerup", onUp, opts);
      window.removeEventListener("pointercancel", onUp, opts);
      window.removeEventListener("gesturestart", onSafariGesture, opts);
      window.removeEventListener("gesturechange", onSafariGesture, opts);
      window.removeEventListener("gestureend", onSafariGesture, opts);
    };
  }, [api, enabled]);
}

/**
 * Pen mode is a property of the device (does it have an Apple Pencil?), not of
 * the board, so it is kept in localStorage instead of the synced scene.
 */
export function useDevicePenModePersistence(api) {
  useEffect(() => {
    if (!api) return;
    let last = loadDevicePenMode();
    return api.onChange((_els, appState) => {
      const penMode = Boolean(appState?.penMode);
      const penDetected = Boolean(appState?.penDetected);
      if (penMode === last.penMode && penDetected === last.penDetected) return;
      last = { penMode, penDetected };
      saveDevicePenMode(last);
    });
  }, [api]);
}

/**
 * Turning writing mode on forces pen mode and switches to the pen. If the user
 * switches pen mode off via Excalidraw's own toolbar toggle, writing mode
 * follows.
 */
export function useWritingModeSync(api, enabled, onDisable) {
  useEffect(() => {
    if (!api || !enabled) return;
    const st = api.getAppState();
    if (!st.penMode || !st.penDetected) {
      api.updateScene({ appState: { penMode: true, penDetected: true } });
    }
    const isIdleTool = (t) => t === "selection" || t === "hand";
    if (isIdleTool(st.activeTool?.type)) {
      api.setActiveTool({ type: "freedraw" });
    }
    // When a board is (re)loaded the async initialData can reset the tool to
    // selection after this effect ran; pick the pen again once, shortly after.
    const startedAt = performance.now();
    let reapplied = false;
    let seenOn = Boolean(api.getAppState().penMode);
    return api.onChange((_els, appState) => {
      if (!appState) return;
      if (
        !reapplied &&
        performance.now() - startedAt < 2000 &&
        isIdleTool(appState.activeTool?.type) &&
        !Object.keys(appState.selectedElementIds || {}).length
      ) {
        reapplied = true;
        requestAnimationFrame(() => api.setActiveTool({ type: "freedraw" }));
      }
      if (appState.penMode) {
        seenOn = true;
      } else if (seenOn) {
        onDisable();
      }
    });
  }, [api, enabled, onDisable]);
}
