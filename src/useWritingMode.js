import { useEffect } from "react";
import { loadDevicePenMode, saveDevicePenMode } from "./penCore";
import { attachWritingGestures } from "./writingGestures";

export function useWritingModeGestures(api, enabled) {
  useEffect(() => {
    if (!api || !enabled) return;
    return attachWritingGestures(api);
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
