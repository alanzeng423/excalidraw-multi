/**
 * Clipboard behaviour for text boxes selected on the canvas.
 *
 * Excalidraw puts its element JSON in text/plain, so copying a text box and pasting it
 * into a chat or a document yields a wall of JSON. When only text is selected we expose
 * the actual text and carry the elements in a private flavour for pasting back here.
 */
import { withoutNoteAnchor } from "./outlineCore.js";

export const BOARD_ELEMENTS_MIME = "application/x-board-elements+json";

/** Selected elements when the selection is purely standalone text, else null. */
export function getCopyableTextElements(elements, appState) {
  if (!appState || appState.editingTextElement) return null;
  const ids = appState.selectedElementIds || {};
  const selected = (elements || []).filter((el) => el && !el.isDeleted && ids[el.id]);
  if (selected.length === 0) return null;
  if (selected.some((el) => el.type !== "text" || el.containerId)) return null;
  // The empty note's hint isn't content
  if (selected.some((el) => el.customData?.isPlaceholder)) return null;
  return selected;
}

/** Reading order: top to bottom, then left to right. */
export function joinElementsText(elements) {
  return [...elements]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((el) => el.originalText ?? el.text ?? "")
    .join("\n\n");
}

export function buildElementsPayload(elements) {
  const copies = elements.map((el) =>
    el.customData?.isNoteAnchor ? { ...el, customData: withoutNoteAnchor(el.customData) } : el
  );
  return JSON.stringify({ type: "excalidraw/clipboard", elements: copies, files: {} });
}

/** First y at or below `box.y` where the box doesn't cover existing content. */
export function findFreeY(box, obstacles, gap = 24) {
  const sorted = [...obstacles].sort((a, b) => a.y - b.y);
  let y = box.y;
  let moved = true;
  while (moved) {
    moved = false;
    for (const o of sorted) {
      const overlaps =
        box.x < o.x + o.width &&
        box.x + box.width > o.x &&
        y < o.y + o.height &&
        y + box.height > o.y;
      if (overlaps) {
        y = o.y + o.height + gap;
        moved = true;
      }
    }
  }
  return y;
}
