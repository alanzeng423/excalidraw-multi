/**
 * Sizes text whose content or font changed while it was not being edited, the same way
 * Excalidraw does when leaving its editor: wrap again from the original text, then
 * measure, then place the result inside the shape.
 */
import { getElementFontFamilyStr } from "./cjkFonts.js";
import {
  getNativeMarkdownEnabled,
  measureNativeTextBox,
  wrapElementText,
} from "./nativeMarkdown.js";

const BOUND_TEXT_PADDING = 5;

const isLinear = (container) => container.type === "arrow" || container.type === "line";

/** The area of a container that bound text may use (mirrors Excalidraw's own numbers). */
export function getBoundTextArea(container, textEl) {
  if (!container) return null;
  const w = Math.abs(container.width || 0);
  const h = Math.abs(container.height || 0);
  if (isLinear(container)) {
    return { kind: "linear", maxWidth: Math.max(0.7 * w, (textEl?.fontSize || 20) * 11) };
  }
  let inset = { x: 0, y: 0 };
  let inner = { w, h };
  if (container.type === "ellipse") {
    inset = { x: (w / 2) * (1 - Math.SQRT2 / 2), y: (h / 2) * (1 - Math.SQRT2 / 2) };
    inner = { w: Math.round((w / 2) * Math.SQRT2), h: Math.round((h / 2) * Math.SQRT2) };
  } else if (container.type === "diamond") {
    inset = { x: w / 4, y: h / 4 };
    inner = { w: Math.round(w / 2), h: Math.round(h / 2) };
  }
  return {
    kind: "shape",
    innerLeft: container.x + BOUND_TEXT_PADDING + inset.x,
    innerTop: container.y + BOUND_TEXT_PADDING + inset.y,
    maxWidth: Math.max(16, inner.w - BOUND_TEXT_PADDING * 2),
    maxHeight: Math.max(0, inner.h - BOUND_TEXT_PADDING * 2),
  };
}

function containerHeightFor(type, textHeight) {
  const height = Math.ceil(textHeight) + BOUND_TEXT_PADDING * 2;
  if (type === "ellipse") return Math.round((height / Math.SQRT2) * 2);
  if (type === "diamond") return 2 * height;
  return height;
}

const alignOffset = (align, room) =>
  align === "center" || align === "middle" ? room / 2 : align === "right" || align === "bottom" ? room : 0;

function fitText(el, container) {
  const originalText = el.originalText ?? el.text ?? "";
  const fontFamilyStr = getElementFontFamilyStr(el);
  const area = getBoundTextArea(container, el);
  const fixedWidth = !container && el.autoResize === false;
  const wrapWidth = area ? area.maxWidth : fixedWidth ? el.width : null;

  let text = originalText;
  if (wrapWidth && getNativeMarkdownEnabled()) {
    text = wrapElementText(el, originalText, wrapWidth, fontFamilyStr);
  } else if (wrapWidth) {
    text = el.text ?? originalText;
  }
  const size = measureNativeTextBox(
    text,
    el.fontSize || 20,
    fontFamilyStr,
    el.lineHeight || 1.25,
    originalText
  );
  const width = fixedWidth ? el.width : area ? Math.min(size.width, area.maxWidth) : size.width;
  const height = size.height;

  if (area?.kind !== "shape") {
    const y = container ? el.y + (el.height - height) / 2 : el.y;
    const align = container ? "center" : el.textAlign;
    return { el: { text, width, height, x: el.x + alignOffset(align, el.width - width), y } };
  }

  let target = container;
  let box = area;
  if (height > area.maxHeight) {
    target = { ...container, height: containerHeightFor(container.type, height) };
    box = getBoundTextArea(target, el);
  }
  return {
    el: {
      text,
      width,
      height,
      x: box.innerLeft + alignOffset(el.textAlign, box.maxWidth - width),
      y: box.innerTop + alignOffset(el.verticalAlign, box.maxHeight - height),
    },
    containerHeight: target.height,
  };
}

const touch = (el) => ({
  ...el,
  version: (el.version || 0) + 1,
  versionNonce: Math.floor(Math.random() * 2147483647),
  updated: Date.now(),
});

/**
 * `update(el)` returns the changed text element, or null to leave it alone. Returns the
 * full element list with those elements and their containers refitted.
 */
export function refitTextElements(elements, update) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const changed = new Map();
  for (const el of elements) {
    if (!el || el.isDeleted || el.type !== "text") continue;
    const next = update(el);
    if (!next) continue;
    const container = (next.containerId && byId.get(next.containerId)) || null;
    const fit = fitText(next, container);
    changed.set(el.id, touch({ ...next, ...fit.el }));
    if (container) {
      changed.set(
        container.id,
        touch({ ...container, height: fit.containerHeight ?? container.height })
      );
    }
  }
  return changed.size ? elements.map((el) => changed.get(el.id) || el) : elements;
}
