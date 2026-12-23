/**
 * Paragraph wrapping for free text boxes.
 *
 * Excalidraw's auto-sizing text never wraps, so one long paragraph used to become a
 * single line thousands of pixels wide. Once a paragraph outgrows a readable measure
 * the box switches to a fixed width and wraps from there on.
 */
import { isMarkdownTableSeparator } from "./nativeMarkdown.js";

const MEASURE_EMS = 36;
const MIN_EMS = 16;
const RIGHT_MARGIN_PX = 32;

/** Widest a paragraph may grow, in scene units. */
export function getAutoWrapCap({
  fontSize = 20,
  x = 0,
  scrollX = 0,
  zoom = 1,
  viewportWidth = 0,
} = {}) {
  const ideal = fontSize * MEASURE_EMS;
  if (!viewportWidth) return ideal;
  const room = (viewportWidth - RIGHT_MARGIN_PX) / zoom - (x + scrollX);
  return Math.round(Math.max(fontSize * MIN_EMS, Math.min(ideal, room)));
}

/** Separates wrappable paragraphs from tables and code, which must keep their width. */
export function splitWrappable(text) {
  const lines = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const paragraphs = [];
  const rigid = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*```/.test(lines[i])) {
      rigid.push(lines[i]);
      i += 1;
      while (i < lines.length) {
        rigid.push(lines[i]);
        i += 1;
        if (/^\s*```\s*$/.test(lines[i - 1])) break;
      }
    } else if (lines[i].includes("|") && isMarkdownTableSeparator(lines[i + 1] ?? "")) {
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rigid.push(lines[i]);
        i += 1;
      }
    } else {
      paragraphs.push(lines[i]);
      i += 1;
    }
  }
  return { paragraphs, rigid };
}

/**
 * Decides whether a text element should start (or keep) wrapping.
 * `measure(text)` returns the natural width. Returns a patch, or null for "leave as is".
 */
export function planAutoWrap(el, text, { cap, measure }) {
  if (!el || el.type !== "text" || el.containerId || Math.abs(el.angle || 0) > 0.001) return null;
  if (el.customData?.isPlaceholder) return null;
  const wrapped = Boolean(el.customData?.autoWrap);
  // A fixed width we didn't set is the user's own sizing
  if (el.autoResize === false && !wrapped) return null;

  const { paragraphs, rigid } = splitWrappable(text);
  const rigidWidth = rigid.length > 0 ? Math.ceil(measure(rigid.join("\n"))) : 0;

  if (el.autoResize === false) {
    return rigidWidth > el.width + 0.5 ? { width: rigidWidth } : null;
  }
  if (measure(paragraphs.join("\n")) <= cap) return null;

  const width = Math.max(cap, rigidWidth);
  const grow = (el.width || 0) - width;
  const x =
    el.textAlign === "center" ? el.x + grow / 2 : el.textAlign === "right" ? el.x + grow : el.x;
  return {
    width,
    x,
    autoResize: false,
    customData: { ...(el.customData || {}), autoWrap: true },
  };
}

const MERMAID_RE =
  /^(?:%%\{[\s\S]*?\}%%\s*)?(?:---[\s\S]*?---\s*)?(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|C4\w+|mindmap|timeline|zenuml|sankey|xychart|block)\b/;

/**
 * True when text pasted on the canvas should become one text box instead of
 * Excalidraw's default of one element per line.
 */
export function shouldPasteAsSingleText(data) {
  const text = data?.text;
  if (!text || data.elements || data.spreadsheet || data.errorMessage) return false;
  const lines = text
    .split(/\r\n?|\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2 || MERMAID_RE.test(text.trim())) return false;
  // A list of links keeps Excalidraw's embed handling
  return !lines.every((l) => /^https?:\/\/\S+$/.test(l));
}
