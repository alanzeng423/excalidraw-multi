import rough from "roughjs";
import {
  TOKEN_COLORS,
  getCodeLangLabel,
  normalizeCodeLang,
  tokenizeCode,
} from "./codeHighlight.js";

const STORAGE_KEY = "excalidraw-multi:native-md";

const HEADING_SCALES = { 1: 1.38, 2: 1.22, 3: 1.1 };
const CODE_FONT = "Cascadia, ui-monospace, SFMono-Regular, Menlo, monospace";

export const TEXT_COLOR_PALETTE = [
  { id: "red", hex: "#e03131", zh: "红", en: "Red" },
  { id: "orange", hex: "#f08c00", zh: "橙", en: "Orange" },
  { id: "green", hex: "#2f9e44", zh: "绿", en: "Green" },
  { id: "blue", hex: "#1971c2", zh: "蓝", en: "Blue" },
  { id: "purple", hex: "#6741d9", zh: "紫", en: "Purple" },
  { id: "pink", hex: "#c2255c", zh: "粉", en: "Pink" },
  { id: "gray", hex: "#868e96", zh: "灰", en: "Gray" },
];

export const HIGHLIGHT_COLOR_PALETTE = [
  {
    id: "yellow",
    swatch: "#ffe066",
    fill: "rgba(255, 224, 102, 0.56)",
    zh: "黄高亮",
    en: "Yellow highlight",
  },
  {
    id: "red",
    swatch: "#ffc9c9",
    fill: "rgba(255, 180, 180, 0.55)",
    zh: "红高亮",
    en: "Red highlight",
  },
  {
    id: "orange",
    swatch: "#ffd8a8",
    fill: "rgba(255, 200, 140, 0.55)",
    zh: "橙高亮",
    en: "Orange highlight",
  },
  {
    id: "green",
    swatch: "#b2f2bb",
    fill: "rgba(160, 238, 175, 0.56)",
    zh: "绿高亮",
    en: "Green highlight",
  },
  {
    id: "blue",
    swatch: "#a5d8ff",
    fill: "rgba(155, 212, 255, 0.56)",
    zh: "蓝高亮",
    en: "Blue highlight",
  },
  {
    id: "purple",
    swatch: "#e5dbff",
    fill: "rgba(216, 200, 255, 0.6)",
    zh: "紫高亮",
    en: "Purple highlight",
  },
];

const TEXT_COLOR_MAP = Object.fromEntries([
  ...TEXT_COLOR_PALETTE.map((c) => [c.id, c.hex]),
  ["yellow", "#e6a800"],
  ["black", "#1e1e1e"],
  ["white", "#ffffff"],
]);

const HIGHLIGHT_COLOR_MAP = Object.fromEntries([
  ...HIGHLIGHT_COLOR_PALETTE.map((c) => [c.id, c.fill]),
  ["pink", "rgba(252, 194, 215, 0.56)"],
  ["gray", "rgba(206, 212, 218, 0.55)"],
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function hexToRgba(hex, alpha) {
  let h = hex.slice(1);
  if (h.length === 3) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  if (h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = +(parseInt(h.slice(6, 8), 16) / 255).toFixed(3);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function resolveTextColor(token) {
  const key = String(token || "").trim().toLowerCase();
  if (!key) return null;
  if (TEXT_COLOR_MAP[key]) return TEXT_COLOR_MAP[key];
  if (HEX_COLOR_RE.test(key)) return key;
  return null;
}

export function resolveHighlightColor(token) {
  const key = String(token || "").trim().toLowerCase();
  if (!key) return null;
  if (HIGHLIGHT_COLOR_MAP[key]) return HIGHLIGHT_COLOR_MAP[key];
  if (HEX_COLOR_RE.test(key)) return hexToRgba(key, 0.46);
  return null;
}

function readInitialEnabled() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function parseFontString(fontStr) {
  const m = String(fontStr || "").match(
    /(?:^|\s)(\d+(?:\.\d+)?)px\s+(.+)$/
  );
  if (!m) return { fontSize: 20, fontFamily: "Excalifont, Xiaolai, sans-serif" };
  return { fontSize: parseFloat(m[1]), fontFamily: m[2].trim() };
}

function buildCtxFont(fontSize, fontFamily, { bold, italic, code }) {
  const size = code ? fontSize * 0.88 : fontSize;
  const family = code ? CODE_FONT : fontFamily;
  const style = italic && !code ? "italic " : "";
  const weight = bold && !code ? "700 " : "";
  return `${style}${weight}${size}px ${family}`;
}

function findMatchingTagClose(input, startIdx, openTagRe, closeTag) {
  let depth = 1;
  let pos = startIdx;
  while (pos < input.length) {
    const nextClose = input.indexOf(closeTag, pos);
    if (nextClose === -1) return -1;
    // Check if another matching open tag appears before nextClose
    const slice = input.slice(pos, nextClose);
    const openMatch = slice.match(openTagRe);
    if (openMatch && openMatch.index !== undefined) {
      depth += 1;
      pos = pos + openMatch.index + openMatch[0].length;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    pos = nextClose + closeTag.length;
  }
  return -1;
}

export function parseInlineSpans(input, baseStyle = {}) {
  const spans = [];
  const push = (text, style) => {
    if (!text) return;
    const merged = {
      bold: Boolean(baseStyle.bold || style.bold),
      italic: Boolean(baseStyle.italic || style.italic),
      strike: Boolean(baseStyle.strike || style.strike),
      code: Boolean(baseStyle.code || style.code),
      color: style.color ?? baseStyle.color ?? null,
      highlight: style.highlight ?? baseStyle.highlight ?? null,
    };
    const prev = spans[spans.length - 1];
    if (
      prev &&
      prev.bold === merged.bold &&
      prev.italic === merged.italic &&
      prev.strike === merged.strike &&
      prev.code === merged.code &&
      prev.color === merged.color &&
      prev.highlight === merged.highlight
    ) {
      prev.text += text;
    } else {
      spans.push({ text, ...merged });
    }
  };

  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    // 1. Backslash escape for markdown / tag punctuation
    if (ch === "\\" && i + 1 < len && /[\\*_~=`#>\-\[\]{}]/.test(input[i + 1])) {
      push(input[i + 1], {});
      i += 2;
      continue;
    }

    // 2. Inline code `...`
    if (ch === "`") {
      const end = input.indexOf("`", i + 1);
      if (end > i + 1) {
        push(input.slice(i + 1, end), { code: true });
        i = end + 1;
        continue;
      }
    }

    // 3. Inline text color {c:red}...{/c} or {color:#e03131}...{/color}
    if (ch === "{") {
      const colorOpen = input
        .slice(i)
        .match(/^\{(c|color):([a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/);
      if (colorOpen) {
        const tag = colorOpen[1];
        const resolved = resolveTextColor(colorOpen[2]);
        if (resolved) {
          const openLen = colorOpen[0].length;
          const closeTag = `{/${tag}}`;
          const openRe = new RegExp(
            `\\{${tag}:(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\\}`
          );
          const end = findMatchingTagClose(input, i + openLen, openRe, closeTag);
          if (end >= i + openLen) {
            const inner = parseInlineSpans(input.slice(i + openLen, end), {
              ...baseStyle,
              color: resolved,
            });
            for (const s of inner) push(s.text, s);
            i = end + closeTag.length;
            continue;
          }
        }
      }

      // 4. Inline highlight color {bg:blue}...{/bg} or {hl:#a5d8ff}...{/hl}
      const bgOpen = input
        .slice(i)
        .match(/^\{(bg|hl):([a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/);
      if (bgOpen) {
        const tag = bgOpen[1];
        const resolved = resolveHighlightColor(bgOpen[2]);
        if (resolved) {
          const openLen = bgOpen[0].length;
          const closeTag = `{/${tag}}`;
          const openRe = new RegExp(
            `\\{${tag}:(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\\}`
          );
          const end = findMatchingTagClose(input, i + openLen, openRe, closeTag);
          if (end >= i + openLen) {
            const inner = parseInlineSpans(input.slice(i + openLen, end), {
              ...baseStyle,
              highlight: resolved,
            });
            for (const s of inner) push(s.text, s);
            i = end + closeTag.length;
            continue;
          }
        }
      }
    }

    // 5. Bold + Italic ***...***
    if (
      input.startsWith("***", i) &&
      i + 3 < len &&
      !/\s/.test(input[i + 3])
    ) {
      const end = input.indexOf("***", i + 3);
      if (end > i + 3 && !/\s/.test(input[end - 1])) {
        const inner = parseInlineSpans(input.slice(i + 3, end), {
          ...baseStyle,
          bold: true,
          italic: true,
        });
        for (const s of inner) push(s.text, s);
        i = end + 3;
        continue;
      }
    }

    // 6. Bold **...**
    if (
      input.startsWith("**", i) &&
      i + 2 < len &&
      !/\s/.test(input[i + 2])
    ) {
      const end = input.indexOf("**", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        const inner = parseInlineSpans(input.slice(i + 2, end), {
          ...baseStyle,
          bold: true,
        });
        for (const s of inner) push(s.text, s);
        i = end + 2;
        continue;
      }
    }

    // 7. Strikethrough ~~...~~
    if (
      input.startsWith("~~", i) &&
      i + 2 < len &&
      !/\s/.test(input[i + 2])
    ) {
      const end = input.indexOf("~~", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        const inner = parseInlineSpans(input.slice(i + 2, end), {
          ...baseStyle,
          strike: true,
        });
        for (const s of inner) push(s.text, s);
        i = end + 2;
        continue;
      }
    }

    // 8. Default yellow highlight ==...==
    if (
      input.startsWith("==", i) &&
      i + 2 < len &&
      !/\s/.test(input[i + 2])
    ) {
      const end = input.indexOf("==", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        const inner = parseInlineSpans(input.slice(i + 2, end), {
          ...baseStyle,
          highlight: HIGHLIGHT_COLOR_MAP.yellow,
        });
        for (const s of inner) push(s.text, s);
        i = end + 2;
        continue;
      }
    }

    // 9. Italic *...* (strict: no adjacent whitespace so `2 * 3 * 4` won't match)
    if (
      ch === "*" &&
      input[i + 1] !== "*" &&
      i + 1 < len &&
      !/\s/.test(input[i + 1])
    ) {
      let end = -1;
      let search = i + 1;
      while (search < len) {
        const idx = input.indexOf("*", search);
        if (idx === -1) break;
        if (
          input[idx - 1] !== "\\" &&
          input[idx - 1] !== "*" &&
          input[idx + 1] !== "*" &&
          !/\s/.test(input[idx - 1])
        ) {
          end = idx;
          break;
        }
        search = idx + 1;
      }
      if (end > i + 1) {
        const inner = parseInlineSpans(input.slice(i + 1, end), {
          ...baseStyle,
          italic: true,
        });
        for (const s of inner) push(s.text, s);
        i = end + 1;
        continue;
      }
    }

    push(ch, {});
    i += 1;
  }

  return spans;
}

function computeIndentLevel(leadingWhitespace) {
  if (!leadingWhitespace) return 0;
  const expanded = leadingWhitespace.replace(/\t/g, "  ");
  return Math.min(6, Math.floor(expanded.length / 2));
}

export function parseMarkdownLine(rawLine, inheritedStyle = {}) {
  const line = String(rawLine ?? "");

  // Escaped leading block syntax (\#, \>, \-, \*)
  const escBlock = line.match(/^\\([#>\-*]\s.*)$/);
  if (escBlock) {
    return {
      kind: "normal",
      scale: 1,
      indent: 0,
      prefixType: null,
      spans: parseInlineSpans(escBlock[1], inheritedStyle),
    };
  }

  // Heading: # / ## / ###
  const heading = line.match(/^(#{1,3})\s+(.*)$/);
  if (heading) {
    const level = heading[1].length;
    return {
      kind: "heading",
      level,
      scale: HEADING_SCALES[level] || 1.1,
      indent: 0,
      prefixType: null,
      spans: parseInlineSpans(heading[2], { ...inheritedStyle, bold: true }),
    };
  }

  // Blockquote: > ...
  const quote = line.match(/^>\s?(.*)$/);
  if (quote) {
    return {
      kind: "quote",
      scale: 1,
      indent: 0,
      prefixType: "quote",
      spans: parseInlineSpans(quote[1], inheritedStyle),
    };
  }

  // Task list: - [ ] / - [x] (with optional leading spaces/tabs)
  const task = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
  if (task) {
    const indentLevel = computeIndentLevel(task[1]);
    return {
      kind: "task",
      scale: 1,
      indent: indentLevel,
      prefixType: task[2] === " " ? "task-unchecked" : "task-checked",
      spans: parseInlineSpans(task[3], inheritedStyle),
    };
  }

  // Unordered list: - ... / * ... / + ...
  const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
  if (bullet) {
    const indentLevel = computeIndentLevel(bullet[1]);
    return {
      kind: "bullet",
      scale: 1,
      indent: indentLevel,
      prefixType: "bullet",
      spans: parseInlineSpans(bullet[2], inheritedStyle),
    };
  }

  // Ordered list: 1. ... / 2. ... (with optional leading spaces/tabs)
  const ordered = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
  if (ordered) {
    const indentLevel = computeIndentLevel(ordered[1]);
    const orderNum = Math.max(1, parseInt(ordered[2], 10) || 1);
    return {
      kind: "ordered",
      scale: 1,
      indent: indentLevel,
      orderNum,
      prefixType: "ordered",
      spans: parseInlineSpans(ordered[3], inheritedStyle),
    };
  }

  return {
    kind: "normal",
    scale: 1,
    indent: 0,
    prefixType: null,
    spans: parseInlineSpans(line, inheritedStyle),
  };
}

const BLOCK_PREFIX_RE = /^(?:\s*[-*+]\s+(?:\[[ xX]\]\s+)?|\s*\d+\.\s+|#{1,3}\s+|>\s?)/;

/** Guesses which lines begin a paragraph when the unwrapped text is unknown. */
function inferLineStarts(lines) {
  return lines.map(
    (line, i) =>
      i === 0 || !line.trim() || !lines[i - 1].trim() || BLOCK_PREFIX_RE.test(line)
  );
}

/**
 * Tells, for every displayed line, whether it begins a paragraph of `originalText`
 * (true) or continues the paragraph above it after wrapping (false). Returns null
 * when the two texts do not belong together.
 */
export function mapLineStarts(lines, originalText) {
  if (originalText === null || originalText === undefined) return null;
  const visible = (value) => String(value ?? "").replace(/\s+/g, "");
  const paragraphs = String(originalText).replace(/\r\n?/g, "\n").split("\n");
  const starts = [];
  let li = 0;
  for (const paragraph of paragraphs) {
    if (li >= lines.length) return null;
    const want = visible(paragraph);
    let got = visible(lines[li]);
    starts.push(true);
    li += 1;
    while (got.length < want.length && li < lines.length) {
      got += visible(lines[li]);
      starts.push(false);
      li += 1;
    }
    if (got !== want) return null;
  }
  return li === lines.length ? starts : null;
}

/**
 * When Excalidraw wraps a single paragraph across multiple visual lines (e.g. inside
 * a shape container), an inline tag like `{c:red}long wrapped text{/c}` or `**bold text**`
 * may open on one line and close on a subsequent line. This helper balances those tags
 * per visual line so every wrapped line renders with the intended inline style without
 * producing empty delimiter pairs (such as `****`) or space-padded symmetric markers.
 *
 * `starts` marks the lines that begin a paragraph. Markdown markers never reach past
 * their own paragraph, so `- 2*3` / `- 4*5` stay two plain list items; only the explicit
 * `{c:..}` / `{bg:..}` tags may span several paragraphs.
 */
export function balanceWrappedLines(lines, starts = null) {
  if (!Array.isArray(lines) || lines.length <= 1) return lines;
  const joined = lines.join("\n");
  if (
    !joined.includes("{") &&
    !joined.includes("*") &&
    !joined.includes("`") &&
    !joined.includes("~~") &&
    !joined.includes("==")
  ) {
    return lines;
  }

  const lineStarts = starts || inferLineStarts(lines);
  const SYMMETRIC_TOKENS = ["***", "**", "~~", "==", "*"];
  const out = [];
  // Each item: { open, close, tag, symmetric, emitted }
  const openStack = [];
  let inCodeFence = false;

  const flushPendingOpens = (isWhitespace) => {
    let emittedStr = "";
    for (let s = 0; s < openStack.length; s += 1) {
      const item = openStack[s];
      if (item.emitted) continue;
      // Do not open symmetric tokens (**, ~~, ==, ***) right before whitespace,
      // because parseInlineSpans rejects leading space after symmetric openers.
      if (isWhitespace && item.symmetric) {
        break;
      }
      emittedStr += item.open;
      item.emitted = true;
    }
    return emittedStr;
  };

  for (let li = 0; li < lines.length; li += 1) {
    const raw = lines[li];
    if (/^\s*```/.test(raw)) {
      inCodeFence = !inCodeFence;
      out.push(raw);
      continue;
    }
    if (inCodeFence) {
      out.push(raw);
      continue;
    }
    const isStart = lineStarts[li] !== false;
    let paraEnd = li + 1;
    while (paraEnd < lines.length && lineStarts[paraEnd] === false) paraEnd += 1;
    const restOfPara = lines.slice(li + 1, paraEnd).join("\n");
    const remainingText = lines.slice(li + 1).join("\n");

    if (isStart) {
      for (let s = openStack.length - 1; s >= 0; s -= 1) {
        if (openStack[s].symmetric || openStack[s].code) openStack.splice(s, 1);
      }
    }
    const carriedTags = openStack.length > 0;

    // Reset per-line emission tracking for carried-over tags
    for (const item of openStack) {
      item.emitted = false;
    }

    // Reopened tags go after the list / heading marker, which must stay at line start
    let lineBuf = isStart ? raw.match(BLOCK_PREFIX_RE)?.[0] || "" : "";
    let i = lineBuf.length;
    const len = raw.length;
    while (i < len) {
      // Inside inline code carried over from an earlier line everything is
      // literal until the closing backtick.
      const top = openStack[openStack.length - 1];
      if (top?.code) {
        if (raw[i] === "`") {
          if (top.emitted) lineBuf += "`";
          openStack.pop();
        } else {
          lineBuf += flushPendingOpens(false);
          lineBuf += raw[i];
        }
        i += 1;
        continue;
      }
      if (raw[i] === "\\" && i + 1 < len) {
        lineBuf += flushPendingOpens(false);
        lineBuf += raw.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (raw[i] === "`") {
        const end = raw.indexOf("`", i + 1);
        if (end > i + 1) {
          lineBuf += flushPendingOpens(false);
          lineBuf += raw.slice(i, end + 1);
          i = end + 1;
          continue;
        }
        // Code span that wraps onto a later line
        if (end === -1 && i + 1 < len && restOfPara.includes("`")) {
          openStack.push({ open: "`", close: "`", tag: "`", symmetric: false, code: true, emitted: false });
          i += 1;
          continue;
        }
      }

      // Check closing tag against openStack (top-down)
      let matchedClose = false;
      for (let s = openStack.length - 1; s >= 0; s -= 1) {
        const item = openStack[s];
        const closeTok = item.close;
        // A lone `*` closes italic; `**` here is bold, not the italic closer.
        if (closeTok === "*" && (raw[i + 1] === "*" || raw[i - 1] === "*")) continue;
        if (raw.startsWith(closeTok, i)) {
          // If this tag was already emitted on this line, emit its closing delimiter.
          // Otherwise it closed before any content appeared on this line (e.g. closing
          // delimiter wrapped to line start), so drop both open & close cleanly.
          if (item.emitted) {
            lineBuf += closeTok;
          }
          openStack.splice(s, 1);
          i += closeTok.length;
          matchedClose = true;
          break;
        }
      }
      if (matchedClose) continue;

      // Check new opening tag {c:...}, {color:...}, {bg:...}, {hl:...}
      if (raw[i] === "{") {
        const m = raw
          .slice(i)
          .match(/^\{(c|color|bg|hl):([a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/);
        if (m) {
          const closeTok = `{/${m[1]}}`;
          const restOfLine = raw.slice(i + m[0].length);
          if (restOfLine.includes(closeTok) || remainingText.includes(closeTok)) {
            openStack.push({
              open: m[0],
              close: closeTok,
              tag: m[1],
              symmetric: false,
              tagSpan: true,
              emitted: false,
            });
            i += m[0].length;
            continue;
          }
        }
      }

      // Check symmetric tokens ***, **, ~~, ==
      let matchedSym = false;
      for (const tok of SYMMETRIC_TOKENS) {
        if (raw.startsWith(tok, i)) {
          const afterIdx = i + tok.length;
          // Allow opening either at end-of-line (wrapped right after delimiter)
          // or when followed by a non-whitespace character.
          const validStart =
            (afterIdx === len || !/\s/.test(raw[afterIdx])) &&
            (tok !== "*" || (raw[afterIdx] !== "*" && raw[i - 1] !== "*"));
          const restOfLine = raw.slice(afterIdx);
          if (
            validStart &&
            (restOfLine.includes(tok) || restOfPara.includes(tok))
          ) {
            openStack.push({
              open: tok,
              close: tok,
              tag: tok,
              symmetric: true,
              emitted: false,
            });
            i = afterIdx;
            matchedSym = true;
            break;
          }
        }
      }
      if (matchedSym) continue;

      const ch = raw[i];
      lineBuf += flushPendingOpens(/\s/.test(ch));
      lineBuf += ch;
      i += 1;
    }

    // A paragraph that fits on one line needs no balancing at all
    if (isStart && paraEnd === li + 1 && !carriedTags && openStack.every((it) => !it.tagSpan)) {
      openStack.length = 0;
      out.push(raw);
      continue;
    }

    const emittedOpen = openStack.filter((item) => item.emitted);
    if (emittedOpen.length > 0) {
      const suffix = [...emittedOpen]
        .reverse()
        .map((item) => item.close)
        .join("");
      const hasSymmetric = emittedOpen.some((item) => item.symmetric);
      if (hasSymmetric) {
        const wsMatch = lineBuf.match(/(\s+)$/);
        if (wsMatch) {
          const trailWs = wsMatch[1];
          lineBuf = lineBuf.slice(0, -trailWs.length) + suffix + trailWs;
        } else {
          lineBuf += suffix;
        }
      } else {
        lineBuf += suffix;
      }
    }
    out.push(lineBuf);
  }

  return out;
}

export function isMarkdownTableSeparator(line) {
  const s = String(line ?? "").trim();
  if (!s.includes("|") || !s.includes("-")) return false;
  const cells = splitMarkdownTableRow(s);
  return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function splitMarkdownTableRow(line) {
  let s = String(line ?? "").trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** A wrapped line keeps the look and indentation of the paragraph it belongs to. */
function parseContinuationLine(line, owner, aligned) {
  const base = aligned && owner ? owner : parseMarkdownLine("");
  return {
    ...base,
    continuation: true,
    spans: parseInlineSpans(line, base.kind === "heading" ? { bold: true } : {}),
  };
}

/**
 * `starts` (see mapLineStarts) keeps wrapped lines from being read as new list items or
 * headings. With `aligned: false` they are laid out flush left at the base size.
 */
export function parseMarkdownBlocks(lines, starts = null, { aligned = true } = {}) {
  const blocks = [];
  let owner = null;
  let i = 0;
  while (i < lines.length) {
    const line = String(lines[i] ?? "");

    if (starts?.[i] === false) {
      if (owner) owner.lineCount += 1;
      blocks.push({ type: "line", parsed: parseContinuationLine(line, owner?.parsed, aligned) });
      i += 1;
      continue;
    }

    // Fenced code block: ```lang ... ```
    const fenceOpen = line.match(/^\s*```([^\s`]*)\s*$/);
    if (fenceOpen) {
      const rawLang = fenceOpen[1] || "";
      const lang = normalizeCodeLang(rawLang);
      const codeLines = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const nextLine = String(lines[j] ?? "");
        if (/^\s*```\s*$/.test(nextLine)) {
          closed = true;
          j += 1;
          break;
        }
        codeLines.push(nextLine);
        j += 1;
      }
      if (codeLines.length === 0) codeLines.push("");
      blocks.push({ type: "codeblock", lang, rawLang, lines: codeLines, closed });
      i = j;
      continue;
    }

    if (
      i + 1 < lines.length &&
      line.includes("|") &&
      isMarkdownTableSeparator(lines[i + 1])
    ) {
      const headerRaw = splitMarkdownTableRow(line);
      const sepRaw = splitMarkdownTableRow(lines[i + 1]);
      const aligns = sepRaw.map((c) => {
        const l = c.startsWith(":");
        const r = c.endsWith(":");
        if (l && r) return "center";
        if (r) return "right";
        return "left";
      });
      const rawRows = [headerRaw];
      let j = i + 2;
      while (j < lines.length) {
        const nextLine = String(lines[j] ?? "");
        if (!nextLine.trim() || !nextLine.includes("|")) break;
        rawRows.push(splitMarkdownTableRow(nextLine));
        j += 1;
      }
      const colCount = Math.max(
        1,
        aligns.length,
        ...rawRows.map((r) => r.length)
      );
      while (aligns.length < colCount) aligns.push("left");
      const rows = rawRows.map((r, ri) => {
        const padded = [];
        for (let c = 0; c < colCount; c += 1) {
          padded.push(
            parseInlineSpans(r[c] ?? "", ri === 0 ? { bold: true } : {})
          );
        }
        return padded;
      });
      blocks.push({ type: "table", colCount, aligns, rows });
      i = j;
      continue;
    }

    owner = { type: "line", parsed: parseMarkdownLine(line), lineCount: 1 };
    blocks.push(owner);
    i += 1;
  }
  return blocks;
}

function findMarkdownTableRanges(lines) {
  const ranges = [];
  let i = 0;
  while (i < lines.length) {
    const line = String(lines[i] ?? "");
    if (
      i + 1 < lines.length &&
      line.includes("|") &&
      isMarkdownTableSeparator(lines[i + 1])
    ) {
      let j = i + 2;
      while (j < lines.length) {
        const nextLine = String(lines[j] ?? "");
        if (!nextLine.trim() || !nextLine.includes("|")) break;
        j += 1;
      }
      ranges.push({ start: i, end: j });
      i = j;
      continue;
    }
    i += 1;
  }
  return ranges;
}

export function hasMarkdownTable(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  return findMarkdownTableRanges(lines).length > 0;
}

function serializeMarkdownTableRow(cells) {
  return `| ${cells.map((c) => String(c ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
}

export function appendMarkdownTableRow(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const ranges = findMarkdownTableRanges(lines);
  if (ranges.length === 0) return String(text ?? "");
  const last = ranges[ranges.length - 1];
  let colCount = 1;
  for (let idx = last.start; idx < last.end; idx += 1) {
    colCount = Math.max(colCount, splitMarkdownTableRow(lines[idx]).length);
  }
  const emptyRow = serializeMarkdownTableRow(Array(colCount).fill(""));
  lines.splice(last.end, 0, emptyRow);
  return lines.join("\n");
}

export function appendMarkdownTableCol(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const ranges = findMarkdownTableRanges(lines);
  if (ranges.length === 0) return String(text ?? "");
  const last = ranges[ranges.length - 1];
  let colCount = 1;
  for (let idx = last.start; idx < last.end; idx += 1) {
    colCount = Math.max(colCount, splitMarkdownTableRow(lines[idx]).length);
  }
  for (let idx = last.start; idx < last.end; idx += 1) {
    const isSep = idx === last.start + 1;
    const cells = splitMarkdownTableRow(lines[idx]);
    while (cells.length < colCount) cells.push(isSep ? "---" : "");
    cells.push(isSep ? "---" : "");
    lines[idx] = serializeMarkdownTableRow(cells);
  }
  return lines.join("\n");
}

function measureSpansList(ctx, spans, fontSize, fontFamily) {
  let total = 0;
  const spanMetrics = [];
  for (const span of spans) {
    ctx.font = buildCtxFont(fontSize, fontFamily, span);
    const textWidth = ctx.measureText(span.text).width;
    const padX = span.code ? fontSize * 0.24 : span.highlight ? fontSize * 0.1 : 0;
    const width = textWidth + padX * 2;
    spanMetrics.push({ span, textWidth, padX, width });
    total += width;
  }
  return { totalWidth: total, spanMetrics };
}

function measureCodeBlock(ctx, block, fontSize) {
  const codeFontSize = Math.max(11, fontSize * 0.84);
  const codeLineH = codeFontSize * 1.48;
  const headerH = Math.max(22, codeFontSize * 1.65);
  const padX = Math.max(12, codeFontSize * 0.85);
  const padY = Math.max(10, codeFontSize * 0.65);
  const marginY = Math.max(4, fontSize * 0.22);
  const lineCount = Math.max(1, block.lines.length);
  const showLineNums = lineCount >= 2;
  const gutterW = showLineNums
    ? Math.max(26, String(lineCount).length * codeFontSize * 0.68 + 14)
    : 0;

  let maxLineW = 0;
  if (ctx) {
    const tokenLines = tokenizeCode(block.lines.join("\n"), block.lang);
    for (const lineTokens of tokenLines) {
      let lw = 0;
      for (const tok of lineTokens) {
        const isComment = tok.type === "comment";
        const isKw = tok.type === "keyword";
        ctx.font = `${isComment ? "italic " : ""}${isKw ? "600 " : ""}${codeFontSize}px ${CODE_FONT}`;
        lw += ctx.measureText(tok.text).width;
      }
      if (lw > maxLineW) maxLineW = lw;
    }
  } else {
    for (const line of block.lines) {
      const w = (line || " ").length * codeFontSize * 0.66;
      if (w > maxLineW) maxLineW = w;
    }
  }

  const totalWidth = Math.max(220, maxLineW + gutterW + padX * 2 + 24);
  const boxH = headerH + lineCount * codeLineH + padY * 2;
  const totalHeight = boxH + marginY * 2;

  return {
    codeFontSize,
    codeLineH,
    headerH,
    padX,
    padY,
    marginY,
    showLineNums,
    gutterW,
    boxH,
    totalWidth,
    totalHeight,
  };
}

function measureMarkdownTable(ctx, block, fontSize, fontFamily, lineHeightPx) {
  const padX = Math.max(8, fontSize * 0.55);
  const rowH = Math.max(lineHeightPx * 1.28, fontSize * 1.65);
  const colWidths = Array(block.colCount).fill(Math.max(56, fontSize * 3.2));
  const cellMetrics = [];

  for (let r = 0; r < block.rows.length; r += 1) {
    const rowM = [];
    for (let c = 0; c < block.colCount; c += 1) {
      const m = measureSpansList(ctx, block.rows[r][c], fontSize, fontFamily);
      rowM.push(m);
      const needed = m.totalWidth + padX * 2;
      if (needed > colWidths[c]) colWidths[c] = needed;
    }
    cellMetrics.push(rowM);
  }

  const totalWidth = colWidths.reduce((s, w) => s + w, 0);
  const marginY = Math.max(2, fontSize * 0.14);
  const totalHeight = block.rows.length * rowH + marginY * 2;
  return { colWidths, cellMetrics, rowH, padX, marginY, totalWidth, totalHeight };
}

const LIST_INDENT_STEP_EM = 1.15;

function toLowerAlpha(num) {
  let n = Math.max(1, Math.floor(num || 1));
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

const ROMAN_PAIRS = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function toLowerRoman(num) {
  let n = Math.max(1, Math.floor(num || 1));
  if (n >= 4000) return String(n);
  let out = "";
  for (const [val, sym] of ROMAN_PAIRS) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

/**
 * Formats an ordered list marker based on nesting level (3-level cycle symmetric
 * with unordered bullets • -> ◦ -> ▪):
 *  - indent % 3 === 0: 1. 2. 3.
 *  - indent % 3 === 1: a. b. c. ... z. aa. ab.
 *  - indent % 3 === 2: i. ii. iii. iv. ...
 */
export function formatOrderedMarker(orderNum, indent = 0) {
  const n = Math.max(1, Math.floor(Number(orderNum) || 1));
  const level = Math.max(0, Math.floor(Number(indent) || 0)) % 3;
  if (level === 1) return `${toLowerAlpha(n)}.`;
  if (level === 2) return `${toLowerRoman(n)}.`;
  return `${n}.`;
}

/**
 * Shared em-width estimate for an ordered marker so Canvas measurement and
 * LiveMarkdownEditor CSS padding stay closely aligned across `1.`, `a.`, `viii.`.
 */
export function getOrderedPrefixEm(label) {
  const s = String(label || "1.");
  let w = 0;
  for (const ch of s) {
    if (ch === "." || ch === "i" || ch === "l") w += 0.28;
    else if (ch === "m" || ch === "w") w += 0.78;
    else w += 0.54;
  }
  return Math.max(1.25, Number((w + 0.34).toFixed(2)));
}

function measureOrderedMarkerWidth(ctx, label, fontSize, fontFamily) {
  ctx.font = buildCtxFont(fontSize, fontFamily, {});
  return Math.max(fontSize * 1.25, ctx.measureText(label).width + fontSize * 0.34);
}

/** Width the canvas reserves for an ordered marker, so the editor can use the same one. */
export function measureOrderedMarker(label, fontSize, fontFamily) {
  return measureOrderedMarkerWidth(getMeasureCtx(), label, fontSize, fontFamily);
}

function getOrderedPrefixWidth(parsed, fontSize, ctx, fontFamily) {
  const label = formatOrderedMarker(parsed.orderNum, parsed.indent);
  if (ctx && fontFamily) return measureOrderedMarkerWidth(ctx, label, fontSize, fontFamily);
  return fontSize * getOrderedPrefixEm(label);
}

function getPrefixWidth(parsed, fontSize, ctx = null, fontFamily = null) {
  const indentPx = (parsed.indent || 0) * fontSize * LIST_INDENT_STEP_EM;
  if (parsed.prefixType === "quote") return indentPx + fontSize * 0.72;
  if (parsed.prefixType === "bullet") return indentPx + fontSize * 0.9;
  if (parsed.prefixType === "ordered") {
    return indentPx + getOrderedPrefixWidth(parsed, fontSize, ctx, fontFamily);
  }
  if (
    parsed.prefixType === "task-unchecked" ||
    parsed.prefixType === "task-checked"
  ) {
    return indentPx + fontSize * 1.15;
  }
  return indentPx;
}

function measureParsedLine(ctx, parsed, baseFontSize, fontFamily) {
  const fontSize = baseFontSize * parsed.scale;
  const prefixWidth = getPrefixWidth(parsed, fontSize, ctx, fontFamily);
  const { totalWidth, spanMetrics } = measureSpansList(
    ctx,
    parsed.spans,
    fontSize,
    fontFamily
  );
  return {
    fontSize,
    prefixWidth,
    totalWidth: prefixWidth + totalWidth,
    spanMetrics,
  };
}

export function measureLineWidth(ctx, line, fontStr, isTestEnv) {
  const { fontSize, fontFamily } = parseFontString(fontStr);
  const s = String(line ?? "");
  // Single-character fast path (used heavily by Excalidraw's character width cache $n)
  if (s.length <= 1) {
    ctx.font = buildCtxFont(fontSize, fontFamily, {});
    const w = ctx.measureText(s).width;
    return isTestEnv ? w * 10 : w;
  }
  if (/^\s*```/.test(s)) {
    const minW = Math.max(220, fontSize * 11);
    return isTestEnv ? minW * 10 : minW;
  }
  if (isMarkdownTableSeparator(s)) {
    return isTestEnv ? 10 : 1;
  }
  if (s.includes("|") && (s.trim().startsWith("|") || s.split("|").length >= 3)) {
    const cells = splitMarkdownTableRow(s);
    const padX = Math.max(8, fontSize * 0.55);
    let total = 0;
    for (const c of cells) {
      const m = measureSpansList(ctx, parseInlineSpans(c), fontSize, fontFamily);
      total += Math.max(Math.max(56, fontSize * 3.2), m.totalWidth + padX * 2);
    }
    return isTestEnv ? total * 10 : total;
  }
  const parsed = parseMarkdownLine(s);
  const { totalWidth } = measureParsedLine(ctx, parsed, fontSize, fontFamily);
  return isTestEnv ? totalWidth * 10 : totalWidth;
}

// Excalidraw measures the wrapped text without saying what it was wrapped from, so the
// wrapper remembers its recent results.
const WRAP_SOURCE_LIMIT = 300;
const wrapSources = new Map();
const wrapSourceKey = (lines) => lines.map((line) => line || " ").join("\n");

function rememberWrapSource(lines, originalText) {
  const key = wrapSourceKey(lines);
  wrapSources.delete(key);
  wrapSources.set(key, originalText);
  if (wrapSources.size > WRAP_SOURCE_LIMIT) {
    wrapSources.delete(wrapSources.keys().next().value);
  }
}

/** Blocks for measuring; text that never went through the wrapper has no wrapped lines. */
function parseBlocksForMeasure(lines, originalText = wrapSources.get(wrapSourceKey(lines))) {
  const starts = mapLineStarts(lines, originalText) || lines.map(() => true);
  return parseMarkdownBlocks(balanceWrappedLines(lines, starts), starts);
}

export function measureBlockWidth(ctx, lines, fontStr, isTestEnv) {
  const { fontSize, fontFamily } = parseFontString(fontStr);
  const blocks = parseBlocksForMeasure(lines);
  const baseLinePx = fontSize * 1.25;
  let maxW = 0;

  for (const block of blocks) {
    if (block.type === "codeblock") {
      const cm = measureCodeBlock(ctx, block, fontSize);
      if (cm.totalWidth > maxW) maxW = cm.totalWidth;
    } else if (block.type === "table") {
      const tm = measureMarkdownTable(ctx, block, fontSize, fontFamily, baseLinePx);
      if (tm.totalWidth > maxW) maxW = tm.totalWidth;
    } else {
      const m = measureParsedLine(ctx, block.parsed, fontSize, fontFamily);
      if (m.totalWidth > maxW) maxW = m.totalWidth;
    }
  }

  return isTestEnv ? maxW * 10 : maxW;
}

export function measureBlockHeight(lines, fontSize, lineHeight) {
  const baseLinePx = fontSize * lineHeight;
  const blocks = parseBlocksForMeasure(lines);
  let total = 0;
  for (const block of blocks) {
    if (block.type === "codeblock") {
      const cm = measureCodeBlock(null, block, fontSize);
      total += cm.totalHeight;
    } else if (block.type === "table") {
      const rowH = Math.max(baseLinePx * 1.28, fontSize * 1.65);
      const marginY = Math.max(2, fontSize * 0.14);
      total += block.rows.length * rowH + marginY * 2;
    } else {
      total += baseLinePx * block.parsed.scale;
    }
  }
  return total;
}

const WRAP_UNIT_RE =
  /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}][。．，、；：？！）》」』】〉!?,.;:]*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

function tokenizeInlineForWrap(input, baseStyle = {}) {
  const tokens = [];
  let i = 0;
  const len = input.length;

  const pushText = (raw, visible, style) => {
    if (!raw) return;
    tokens.push({
      kind: "text",
      raw,
      visible,
      style: {
        bold: Boolean(baseStyle.bold || style.bold),
        italic: Boolean(baseStyle.italic || style.italic),
        strike: Boolean(baseStyle.strike || style.strike),
        code: Boolean(baseStyle.code || style.code),
        color: style.color ?? baseStyle.color ?? null,
        highlight: style.highlight ?? baseStyle.highlight ?? null,
      },
    });
  };

  while (i < len) {
    const ch = input[i];

    // 1. Escaped markdown/tag punctuation (keep backslash glued to escaped char)
    if (ch === "\\" && i + 1 < len && /[\\*_~=`#>\-\[\]{}]/.test(input[i + 1])) {
      pushText(input.slice(i, i + 2), input[i + 1], {});
      i += 2;
      continue;
    }

    // 2. Inline code `...` (keep backticks intact around code content)
    if (ch === "`") {
      const end = input.indexOf("`", i + 1);
      if (end > i + 1) {
        const inner = input.slice(i + 1, end);
        tokens.push({ kind: "open", raw: "`" });
        pushText(inner, inner, { code: true });
        tokens.push({ kind: "close", raw: "`" });
        i = end + 1;
        continue;
      }
    }

    // 3. Inline color {c:...}...{/c} or {color:...}...{/color}
    if (ch === "{") {
      const colorOpen = input
        .slice(i)
        .match(/^\{(c|color):([a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/);
      if (colorOpen) {
        const tag = colorOpen[1];
        const resolved = resolveTextColor(colorOpen[2]);
        if (resolved) {
          const openLen = colorOpen[0].length;
          const closeTag = `{/${tag}}`;
          const openRe = new RegExp(
            `\\{${tag}:(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\\}`
          );
          const end = findMatchingTagClose(input, i + openLen, openRe, closeTag);
          if (end >= i + openLen) {
            tokens.push({ kind: "open", raw: colorOpen[0] });
            tokens.push(
              ...tokenizeInlineForWrap(input.slice(i + openLen, end), {
                ...baseStyle,
                color: resolved,
              })
            );
            tokens.push({ kind: "close", raw: closeTag });
            i = end + closeTag.length;
            continue;
          }
        }
      }

      // 4. Inline highlight {bg:...}...{/bg} or {hl:...}...{/hl}
      const bgOpen = input
        .slice(i)
        .match(/^\{(bg|hl):([a-zA-Z]+|#[0-9a-fA-F]{3,8})\}/);
      if (bgOpen) {
        const tag = bgOpen[1];
        const resolved = resolveHighlightColor(bgOpen[2]);
        if (resolved) {
          const openLen = bgOpen[0].length;
          const closeTag = `{/${tag}}`;
          const openRe = new RegExp(
            `\\{${tag}:(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8})\\}`
          );
          const end = findMatchingTagClose(input, i + openLen, openRe, closeTag);
          if (end >= i + openLen) {
            tokens.push({ kind: "open", raw: bgOpen[0] });
            tokens.push(
              ...tokenizeInlineForWrap(input.slice(i + openLen, end), {
                ...baseStyle,
                highlight: resolved,
              })
            );
            tokens.push({ kind: "close", raw: closeTag });
            i = end + closeTag.length;
            continue;
          }
        }
      }
    }

    // 5. Bold + Italic ***...***
    if (input.startsWith("***", i) && i + 3 < len && !/\s/.test(input[i + 3])) {
      const end = input.indexOf("***", i + 3);
      if (end > i + 3 && !/\s/.test(input[end - 1])) {
        tokens.push({ kind: "open", raw: "***" });
        tokens.push(
          ...tokenizeInlineForWrap(input.slice(i + 3, end), {
            ...baseStyle,
            bold: true,
            italic: true,
          })
        );
        tokens.push({ kind: "close", raw: "***" });
        i = end + 3;
        continue;
      }
    }

    // 6. Bold **...**
    if (input.startsWith("**", i) && i + 2 < len && !/\s/.test(input[i + 2])) {
      const end = input.indexOf("**", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        tokens.push({ kind: "open", raw: "**" });
        tokens.push(
          ...tokenizeInlineForWrap(input.slice(i + 2, end), {
            ...baseStyle,
            bold: true,
          })
        );
        tokens.push({ kind: "close", raw: "**" });
        i = end + 2;
        continue;
      }
    }

    // 7. Strikethrough ~~...~~
    if (input.startsWith("~~", i) && i + 2 < len && !/\s/.test(input[i + 2])) {
      const end = input.indexOf("~~", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        tokens.push({ kind: "open", raw: "~~" });
        tokens.push(
          ...tokenizeInlineForWrap(input.slice(i + 2, end), {
            ...baseStyle,
            strike: true,
          })
        );
        tokens.push({ kind: "close", raw: "~~" });
        i = end + 2;
        continue;
      }
    }

    // 8. Yellow highlight ==...==
    if (input.startsWith("==", i) && i + 2 < len && !/\s/.test(input[i + 2])) {
      const end = input.indexOf("==", i + 2);
      if (end > i + 2 && !/\s/.test(input[end - 1])) {
        tokens.push({ kind: "open", raw: "==" });
        tokens.push(
          ...tokenizeInlineForWrap(input.slice(i + 2, end), {
            ...baseStyle,
            highlight: HIGHLIGHT_COLOR_MAP.yellow,
          })
        );
        tokens.push({ kind: "close", raw: "==" });
        i = end + 2;
        continue;
      }
    }

    // 9. Italic *...*
    if (
      ch === "*" &&
      input[i + 1] !== "*" &&
      i + 1 < len &&
      !/\s/.test(input[i + 1])
    ) {
      let end = -1;
      let search = i + 1;
      while (search < len) {
        const idx = input.indexOf("*", search);
        if (idx === -1) break;
        if (
          input[idx - 1] !== "\\" &&
          input[idx - 1] !== "*" &&
          input[idx + 1] !== "*" &&
          !/\s/.test(input[idx - 1])
        ) {
          end = idx;
          break;
        }
        search = idx + 1;
      }
      if (end > i + 1) {
        tokens.push({ kind: "open", raw: "*" });
        tokens.push(
          ...tokenizeInlineForWrap(input.slice(i + 1, end), {
            ...baseStyle,
            italic: true,
          })
        );
        tokens.push({ kind: "close", raw: "*" });
        i = end + 1;
        continue;
      }
    }

    // Batch plain characters until the next potential syntax trigger
    let j = i + 1;
    while (
      j < len &&
      input[j] !== "\\" &&
      input[j] !== "`" &&
      input[j] !== "{" &&
      input[j] !== "*" &&
      input[j] !== "~" &&
      input[j] !== "="
    ) {
      j += 1;
    }
    const chunk = input.slice(i, j);
    pushText(chunk, chunk, {});
    i = j;
  }

  return tokens;
}

function splitParagraphPrefixForWrap(para) {
  const escBlock = para.match(/^\\([#>\-*]\s.*)$/);
  if (escBlock) {
    return {
      prefixRaw: "\\",
      bodyRaw: escBlock[1],
      scale: 1,
      baseStyle: {},
      prefixWidthMeta: { indent: 0, prefixType: null },
    };
  }
  const heading = para.match(/^(#{1,3}\s+)(.*)$/);
  if (heading) {
    const level = heading[1].trim().length;
    return {
      prefixRaw: heading[1],
      bodyRaw: heading[2],
      scale: HEADING_SCALES[level] || 1.1,
      baseStyle: { bold: true },
      prefixWidthMeta: { indent: 0, prefixType: null },
    };
  }
  const quote = para.match(/^(>\s?)(.*)$/);
  if (quote) {
    return {
      prefixRaw: quote[1],
      bodyRaw: quote[2],
      scale: 1,
      baseStyle: {},
      prefixWidthMeta: { indent: 0, prefixType: "quote" },
    };
  }
  const task = para.match(/^(\s*[-*+]\s+\[([ xX])\]\s+)(.*)$/);
  if (task) {
    const leadWs = task[1].match(/^(\s*)/)?.[1] || "";
    return {
      prefixRaw: task[1],
      bodyRaw: task[3],
      scale: 1,
      baseStyle: {},
      prefixWidthMeta: {
        indent: computeIndentLevel(leadWs),
        prefixType: task[2] === " " ? "task-unchecked" : "task-checked",
      },
    };
  }
  const bullet = para.match(/^(\s*[-*+]\s+)(.*)$/);
  if (bullet) {
    const leadWs = bullet[1].match(/^(\s*)/)?.[1] || "";
    return {
      prefixRaw: bullet[1],
      bodyRaw: bullet[2],
      scale: 1,
      baseStyle: {},
      prefixWidthMeta: {
        indent: computeIndentLevel(leadWs),
        prefixType: "bullet",
      },
    };
  }
  const ordered = para.match(/^(\s*)(\d+)(\.\s+)(.*)$/);
  if (ordered) {
    return {
      prefixRaw: `${ordered[1]}${ordered[2]}${ordered[3]}`,
      bodyRaw: ordered[4],
      scale: 1,
      baseStyle: {},
      prefixWidthMeta: {
        indent: computeIndentLevel(ordered[1]),
        orderNum: Math.max(1, parseInt(ordered[2], 10) || 1),
        prefixType: "ordered",
      },
    };
  }
  return {
    prefixRaw: "",
    bodyRaw: para,
    scale: 1,
    baseStyle: {},
    prefixWidthMeta: { indent: 0, prefixType: null },
  };
}

function measureUnitVisualWidth(ctx, visible, style, fontSize, fontFamily, mult) {
  if (!visible) return 0;
  ctx.font = buildCtxFont(fontSize, fontFamily, style);
  return ctx.measureText(visible).width * mult;
}

/**
 * Markdown-aware wrapper used by Excalidraw's `wrapText` (`en`) when Native Markdown
 * is enabled. Measures visible rendered widths (ignoring zero-width tags like
 * `{c:green}`, `{/c}`, `{bg:yellow}`, `{/bg}`, `**`, `==`, `~~`) and keeps every
 * tag token atomic so wrapping inside shapes never breaks inline syntax apart.
 */
export function wrapMarkdownText(ctx, rawText, fontStr, maxWidth, isTestEnv = false) {
  const text = String(rawText ?? "");
  if (!Number.isFinite(maxWidth) || maxWidth < 0) return text;

  const { fontSize, fontFamily } = parseFontString(fontStr);
  const mult = isTestEnv ? 10 : 1;
  const paragraphs = text.split("\n");
  const outLines = [];
  let inCodeFence = false;

  for (let pi = 0; pi < paragraphs.length; pi += 1) {
    const para = paragraphs[pi];
    if (/^\s*```/.test(para)) {
      inCodeFence = !inCodeFence;
      outLines.push(para);
      continue;
    }
    if (inCodeFence) {
      outLines.push(para);
      continue;
    }
    if (
      isMarkdownTableSeparator(para) ||
      (para.includes("|") && (para.trim().startsWith("|") || para.split("|").length >= 3))
    ) {
      outLines.push(para);
      continue;
    }
    if (measureLineWidth(ctx, para, fontStr, isTestEnv) <= maxWidth) {
      outLines.push(para);
      continue;
    }

    const { prefixRaw, bodyRaw, scale, baseStyle, prefixWidthMeta } =
      splitParagraphPrefixForWrap(para);
    const effFontSize = fontSize * scale;
    const prefixW =
      getPrefixWidth(prefixWidthMeta, effFontSize, ctx, fontFamily) * mult;
    const tokens = tokenizeInlineForWrap(bodyRaw, baseStyle);

    // Build breakable units with zero-width open/close tags glued cleanly onto visible text
    const units = [];
    let pendingOpen = "";

    for (const tok of tokens) {
      if (tok.kind === "open") {
        pendingOpen += tok.raw;
        continue;
      }
      if (tok.kind === "close") {
        const tagPayload = pendingOpen + tok.raw;
        pendingOpen = "";
        if (units.length > 0) {
          units[units.length - 1].trailingTags += tagPayload;
        } else {
          pendingOpen = tagPayload;
        }
        continue;
      }

      // Escaped single char like \* stays atomic
      if (tok.raw !== tok.visible && tok.visible.length === 1) {
        const w = measureUnitVisualWidth(
          ctx,
          tok.visible,
          tok.style,
          effFontSize,
          fontFamily,
          mult
        );
        units.push({
          leadingTags: pendingOpen,
          bodyRaw: tok.raw,
          visible: tok.visible,
          trailingTags: "",
          style: tok.style,
          isSpace: false,
          width: w,
          atomic: true,
        });
        pendingOpen = "";
        continue;
      }

      const parts = tok.visible.match(WRAP_UNIT_RE) || [tok.visible];
      for (const part of parts) {
        const isSpace = /^\s+$/.test(part);
        const w = measureUnitVisualWidth(
          ctx,
          part,
          tok.style,
          effFontSize,
          fontFamily,
          mult
        );
        units.push({
          leadingTags: isSpace ? "" : pendingOpen,
          bodyRaw: part,
          visible: part,
          trailingTags: "",
          style: tok.style,
          isSpace,
          width: w,
          atomic: false,
        });
        if (!isSpace) pendingOpen = "";
      }
    }

    if (pendingOpen) {
      if (units.length > 0) {
        units[units.length - 1].trailingTags += pendingOpen;
      } else {
        outLines.push(prefixRaw + pendingOpen);
        continue;
      }
    }

    const wrappedParaLines = [];
    let curUnits = [];
    let curW = 0;

    // Wrapped lines line up with the text after the marker, as they do while editing
    const getAvailWidth = () => Math.max(1, maxWidth - prefixW);

    const flushLine = () => {
      // Trim trailing whitespace while strictly preserving any closing tags attached to it
      let trailingPreservedTags = "";
      while (curUnits.length > 0 && curUnits[curUnits.length - 1].isSpace) {
        const popped = curUnits.pop();
        trailingPreservedTags =
          popped.leadingTags + popped.trailingTags + trailingPreservedTags;
      }
      const lineStr =
        (wrappedParaLines.length === 0 ? prefixRaw : "") +
        curUnits
          .map((u) => `${u.leadingTags}${u.bodyRaw}${u.trailingTags}`)
          .join("") +
        trailingPreservedTags;
      wrappedParaLines.push(lineStr);
      curUnits = [];
      curW = 0;
    };

    for (const unit of units) {
      const avail = getAvailWidth();
      if (unit.isSpace) {
        if (curUnits.length > 0 || unit.leadingTags || unit.trailingTags) {
          curUnits.push(unit);
          curW += unit.width;
        }
        continue;
      }

      if (curUnits.length === 0 || curW + unit.width <= avail) {
        if (curUnits.length === 0 && unit.width > avail && !unit.atomic) {
          // Single unbroken visible word exceeds container width: break only its visible chars,
          // keeping leading/trailing markdown tags strictly intact on the outer pieces.
          const chars = Array.from(unit.visible);
          let piece = "";
          let pieceW = 0;
          let isFirstPiece = true;
          for (let ci = 0; ci < chars.length; ci += 1) {
            const ch = chars[ci];
            const cw = measureUnitVisualWidth(
              ctx,
              ch,
              unit.style,
              effFontSize,
              fontFamily,
              mult
            );
            const limit = getAvailWidth();
            if (piece && pieceW + cw > limit) {
              curUnits.push({
                leadingTags: isFirstPiece ? unit.leadingTags : "",
                bodyRaw: piece,
                visible: piece,
                trailingTags: "",
                style: unit.style,
                isSpace: false,
                width: pieceW,
              });
              curW = pieceW;
              flushLine();
              piece = ch;
              pieceW = cw;
              isFirstPiece = false;
            } else {
              piece += ch;
              pieceW += cw;
            }
          }
          if (piece) {
            curUnits.push({
              leadingTags: isFirstPiece ? unit.leadingTags : "",
              bodyRaw: piece,
              visible: piece,
              trailingTags: unit.trailingTags,
              style: unit.style,
              isSpace: false,
              width: pieceW,
            });
            curW = pieceW;
          }
        } else {
          curUnits.push(unit);
          curW += unit.width;
        }
        continue;
      }

      // Doesn't fit on current line: flush and place on next line (splitting if still wider than maxWidth)
      flushLine();
      const nextAvail = getAvailWidth();
      if (unit.width > nextAvail && !unit.atomic) {
        const chars = Array.from(unit.visible);
        let piece = "";
        let pieceW = 0;
        let isFirstPiece = true;
        for (let ci = 0; ci < chars.length; ci += 1) {
          const ch = chars[ci];
          const cw = measureUnitVisualWidth(
            ctx,
            ch,
            unit.style,
            effFontSize,
            fontFamily,
            mult
          );
          const limit = getAvailWidth();
          if (piece && pieceW + cw > limit) {
            curUnits.push({
              leadingTags: isFirstPiece ? unit.leadingTags : "",
              bodyRaw: piece,
              visible: piece,
              trailingTags: "",
              style: unit.style,
              isSpace: false,
              width: pieceW,
            });
            curW = pieceW;
            flushLine();
            piece = ch;
            pieceW = cw;
            isFirstPiece = false;
          } else {
            piece += ch;
            pieceW += cw;
          }
        }
        if (piece) {
          curUnits.push({
            leadingTags: isFirstPiece ? unit.leadingTags : "",
            bodyRaw: piece,
            visible: piece,
            trailingTags: unit.trailingTags,
            style: unit.style,
            isSpace: false,
            width: pieceW,
          });
          curW = pieceW;
        }
      } else {
        curUnits.push(unit);
        curW = unit.width;
      }
    }

    if (curUnits.length > 0 || wrappedParaLines.length === 0) {
      flushLine();
    }
    outLines.push(...wrappedParaLines);
  }

  if (outLines.length > paragraphs.length) rememberWrapSource(outLines, text);
  return outLines.join("\n");
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawSpansOnCanvas(ctx, spanMetrics, startX, baselineY, fontSize, fontFamilyStr, strokeColor) {
  const codeBg = "rgba(105, 101, 219, 0.12)";
  let x = startX;
  for (const { span, textWidth, padX, width } of spanMetrics) {
    if (span.highlight) {
      ctx.fillStyle = span.highlight;
      drawRoundedRect(
        ctx,
        x,
        baselineY - fontSize * 0.86,
        width,
        fontSize * 1.12,
        fontSize * 0.18
      );
      ctx.fill();
    } else if (span.code) {
      ctx.fillStyle = codeBg;
      drawRoundedRect(
        ctx,
        x,
        baselineY - fontSize * 0.82,
        width,
        fontSize * 1.06,
        fontSize * 0.22
      );
      ctx.fill();
    }

    const inkColor = span.color || strokeColor;
    ctx.font = buildCtxFont(fontSize, fontFamilyStr, span);
    ctx.fillStyle = inkColor;
    const textX = x + padX;

    ctx.fillText(span.text, textX, baselineY);
    if (span.bold && !span.code) {
      ctx.fillText(
        span.text,
        textX + Math.max(0.45, fontSize * 0.028),
        baselineY
      );
    }

    if (span.strike) {
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = Math.max(1.1, fontSize * 0.075);
      ctx.beginPath();
      const sy = baselineY - fontSize * 0.3;
      ctx.moveTo(textX, sy);
      ctx.lineTo(textX + textWidth, sy);
      ctx.stroke();
    }

    x += width;
  }
}

/**
 * Boxes saved before wrapped lines were aligned with their marker were broken for the
 * full width, so indenting them now could push text out of the box.
 */
function fitsElementBox(ctx, blocks, element, fontFamilyStr, lineHeightPx) {
  const slack = element.fontSize * 0.3;
  let checkHeight = false;
  let height = 0;
  for (const block of blocks) {
    if (block.type === "codeblock") {
      height += measureCodeBlock(null, block, element.fontSize).totalHeight;
    } else if (block.type === "table") {
      height += measureMarkdownTable(
        ctx,
        block,
        element.fontSize,
        fontFamilyStr,
        lineHeightPx
      ).totalHeight;
    } else {
      const { parsed } = block;
      height += lineHeightPx * parsed.scale;
      if (!parsed.continuation) continue;
      if (parsed.scale !== 1) checkHeight = true;
      const { prefixWidth, totalWidth } = measureParsedLine(
        ctx,
        parsed,
        element.fontSize,
        fontFamilyStr
      );
      if (
        (prefixWidth > 0 || parsed.scale !== 1) &&
        totalWidth > element.width + slack
      ) {
        return false;
      }
    }
  }
  return !checkHeight || height <= element.height + slack;
}

function layoutElementBlocks(ctx, element, rawLines, fontFamilyStr, lineHeightPx) {
  const starts = mapLineStarts(rawLines, element.originalText);
  const lines = balanceWrappedLines(rawLines, starts);
  const blocks = parseMarkdownBlocks(lines, starts);
  if (
    !starts?.includes(false) ||
    fitsElementBox(ctx, blocks, element, fontFamilyStr, lineHeightPx)
  ) {
    return blocks;
  }
  return parseMarkdownBlocks(lines, starts, { aligned: false });
}

function getAlignedStartX(element, contentWidth) {
  if (element.textAlign === "center") return (element.width - contentWidth) / 2;
  if (element.textAlign === "right") return element.width - contentWidth;
  return 0;
}

/**
 * Baseline inside a line box, placed the way browsers lay out text: ascent, descent and
 * the space above the text are whole pixels. Without that, text jumps by up to a pixel
 * when it goes in or out of edit mode.
 */
function getBaselineOffset(ctx, fontSize, lineH, fontFamilyStr, fallback) {
  ctx.font = buildCtxFont(fontSize, fontFamilyStr, {});
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText("x");
  if (!Number.isFinite(ascent) || !Number.isFinite(descent)) return fallback(fontSize, lineH);
  const up = Math.round(ascent);
  return up + Math.floor((lineH - up - Math.round(descent)) / 2);
}

/** One bar for the whole quoted paragraph, including its wrapped lines. */
function getQuoteBarRect(ctx, element, blocks, index, cursorY, lineH, fontFamilyStr) {
  const { lineCount = 1 } = blocks[index];
  let startX = Infinity;
  for (let i = index; i < index + lineCount; i += 1) {
    const { totalWidth } = measureParsedLine(
      ctx,
      blocks[i].parsed,
      element.fontSize,
      fontFamilyStr
    );
    startX = Math.min(startX, getAlignedStartX(element, totalWidth));
  }
  return {
    x: startX + element.fontSize * 0.08,
    y: cursorY + lineH * 0.12,
    width: Math.max(2.5, element.fontSize * 0.13),
    height: lineH * (lineCount - 0.24),
  };
}

const QUOTE_ALPHA = 0.78;

function drawCanvasText(ctx, element, rawLines, opts) {
  const { fontFamilyStr, lineHeightPx, baselineOffset } = opts;
  const blocks = layoutElementBlocks(ctx, element, rawLines, fontFamilyStr, lineHeightPx);
  const quoteBarColor = "#6965db";
  const accentFill = "#6965db";

  let cursorY = 0;

  for (const [blockIndex, block] of blocks.entries()) {
    if (block.type === "codeblock") {
      const fontSize = element.fontSize;
      const cm = measureCodeBlock(ctx, block, fontSize);
      const boxW = Math.max(cm.totalWidth, element.width);
      let boxX = 0;
      if (element.textAlign === "center") {
        boxX = (element.width - boxW) / 2;
      } else if (element.textAlign === "right") {
        boxX = element.width - boxW;
      }
      const boxY = cursorY + cm.marginY;
      const radius = 6;

      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";

      // Code card background & border
      drawRoundedRect(ctx, boxX, boxY, boxW, cm.boxH, radius);
      ctx.fillStyle = "#f6f8fa";
      ctx.fill();

      // Header bar clipped inside card
      ctx.save();
      drawRoundedRect(ctx, boxX, boxY, boxW, cm.boxH, radius);
      ctx.clip();
      ctx.fillStyle = "#eef1f5";
      ctx.fillRect(boxX, boxY, boxW, cm.headerH);
      ctx.strokeStyle = "rgba(31, 35, 40, 0.1)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(boxX, boxY + cm.headerH);
      ctx.lineTo(boxX + boxW, boxY + cm.headerH);
      ctx.stroke();

      // Language label in header
      const langLabel = getCodeLangLabel(block.lang);
      const labelFs = Math.max(10, cm.codeFontSize * 0.78);
      ctx.font = `600 ${labelFs}px ${CODE_FONT}`;
      ctx.fillStyle = "#57606a";
      ctx.fillText(
        langLabel,
        boxX + cm.padX,
        boxY + cm.headerH * 0.68
      );

      // Tokenized syntax-highlighted code lines
      const tokenLines = tokenizeCode(block.lines.join("\n"), block.lang);
      const codeStartX = boxX + cm.padX + cm.gutterW;
      for (let li = 0; li < tokenLines.length; li += 1) {
        const lineTop = boxY + cm.headerH + cm.padY + li * cm.codeLineH;
        const baselineY = lineTop + cm.codeFontSize * 0.96;

        if (cm.showLineNums) {
          ctx.font = `${cm.codeFontSize * 0.88}px ${CODE_FONT}`;
          ctx.fillStyle = "#9aa2ac";
          const numStr = String(li + 1);
          const numW = ctx.measureText(numStr).width;
          ctx.fillText(
            numStr,
            boxX + cm.padX + cm.gutterW - 12 - numW,
            baselineY
          );
        }

        let tx = codeStartX;
        for (const tok of tokenLines[li]) {
          const isComment = tok.type === "comment";
          const isKw = tok.type === "keyword";
          ctx.font = `${isComment ? "italic " : ""}${isKw ? "600 " : ""}${cm.codeFontSize}px ${CODE_FONT}`;
          ctx.fillStyle = TOKEN_COLORS[tok.type] || TOKEN_COLORS.plain;
          ctx.fillText(tok.text, tx, baselineY);
          tx += ctx.measureText(tok.text).width;
        }
      }
      ctx.restore();

      // Subtle card outline
      drawRoundedRect(ctx, boxX, boxY, boxW, cm.boxH, radius);
      ctx.strokeStyle = "rgba(31, 35, 40, 0.16)";
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.restore();
      cursorY += cm.totalHeight;
      continue;
    }

    if (block.type === "table") {
      const fontSize = element.fontSize;
      const tm = measureMarkdownTable(
        ctx,
        block,
        fontSize,
        fontFamilyStr,
        lineHeightPx
      );
      let tableX = 0;
      if (element.textAlign === "center") {
        tableX = (element.width - tm.totalWidth) / 2;
      } else if (element.textAlign === "right") {
        tableX = element.width - tm.totalWidth;
      }
      const tableY = cursorY + tm.marginY;
      const tableH = block.rows.length * tm.rowH;
      const showOuter = element.customData?.tableOuterBorder !== false;
      const strokeColor =
        element.strokeColor && element.strokeColor !== "transparent"
          ? element.strokeColor
          : "#1e1e1e";
      const baseWidth = Math.max(1.1, Math.min(2.4, fontSize * 0.075));
      const roughness = Number.isFinite(element.roughness) ? element.roughness : 1;
      const seed = (element.seed || 1) + 73;
      const rc = roughness > 0 && ctx.canvas ? rough.canvas(ctx.canvas) : null;

      ctx.save();
      ctx.textAlign = "left";

      // Sharp-cornered header fill (matching interactive TableCard)
      ctx.fillStyle = "rgba(105, 101, 219, 0.08)";
      ctx.fillRect(tableX, tableY, tm.totalWidth, tm.rowH);

      // Native Excalidraw roughjs (or crisp architect) table lines
      const drawSeg = (x1, y1, x2, y2, sw, alpha = 0.72) => {
        if (rc) {
          rc.line(x1, y1, x2, y2, {
            stroke: strokeColor,
            strokeWidth: sw,
            roughness: roughness * 0.72,
            bowing: 0.7,
            seed,
            disableMultiStroke: true,
          });
        } else {
          ctx.save();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = sw;
          ctx.globalAlpha = (ctx.globalAlpha ?? 1) * alpha;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.restore();
        }
      };

      // Internal horizontal dividers (header separator emphasized)
      for (let r = 1; r < block.rows.length; r += 1) {
        const ly = tableY + r * tm.rowH;
        const isHeaderEdge = r === 1;
        drawSeg(
          tableX,
          ly,
          tableX + tm.totalWidth,
          ly,
          isHeaderEdge ? Math.max(1.5, baseWidth * 1.25) : baseWidth,
          isHeaderEdge ? 0.9 : 0.72
        );
      }

      // Internal vertical dividers
      let cx = tableX;
      for (let c = 0; c < block.colCount - 1; c += 1) {
        cx += tm.colWidths[c];
        drawSeg(cx, tableY, cx, tableY + tableH, baseWidth, 0.72);
      }

      // Outer sharp-cornered border (toggleable via customData.tableOuterBorder)
      if (showOuter) {
        const outerSw = Math.max(1.4, baseWidth * 1.15);
        if (rc) {
          rc.rectangle(tableX, tableY, tm.totalWidth, tableH, {
            stroke: strokeColor,
            strokeWidth: outerSw,
            roughness: roughness * 0.78,
            bowing: 0.7,
            seed,
            disableMultiStroke: true,
          });
        } else {
          ctx.save();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = outerSw;
          ctx.globalAlpha = (ctx.globalAlpha ?? 1) * 0.88;
          ctx.strokeRect(tableX, tableY, tm.totalWidth, tableH);
          ctx.restore();
        }
      }

      // Cell rich text
      for (let r = 0; r < block.rows.length; r += 1) {
        const cellTop = tableY + r * tm.rowH;
        const baselineY = cellTop + baselineOffset(fontSize, tm.rowH);
        let cellX = tableX;
        for (let c = 0; c < block.colCount; c += 1) {
          const cw = tm.colWidths[c];
          const cm = tm.cellMetrics[r][c];
          const align = block.aligns[c] || "left";
          let sx = cellX + tm.padX;
          if (align === "center") {
            sx = cellX + (cw - cm.totalWidth) / 2;
          } else if (align === "right") {
            sx = cellX + cw - tm.padX - cm.totalWidth;
          }
          drawSpansOnCanvas(
            ctx,
            cm.spanMetrics,
            sx,
            baselineY,
            fontSize,
            fontFamilyStr,
            element.strokeColor
          );
          cellX += cw;
        }
      }

      ctx.restore();
      cursorY += tm.totalHeight;
      continue;
    }

    const parsed = block.parsed;
    const lineH = lineHeightPx * parsed.scale;
    const { fontSize, prefixWidth, totalWidth, spanMetrics } =
      measureParsedLine(ctx, parsed, element.fontSize, fontFamilyStr);
    const baselineY =
      cursorY + getBaselineOffset(ctx, fontSize, lineH, fontFamilyStr, baselineOffset);

    const startX = getAlignedStartX(element, totalWidth);
    const marker = parsed.continuation ? null : parsed.prefixType;

    ctx.save();
    ctx.textAlign = "left";
    const indentLevel = parsed.indent || 0;
    const indentPx = indentLevel * fontSize * LIST_INDENT_STEP_EM;

    if (parsed.prefixType === "quote") {
      ctx.globalAlpha = (ctx.globalAlpha ?? 1) * QUOTE_ALPHA;
    }

    // Draw block prefix decoration
    if (marker === "quote") {
      const bar = getQuoteBarRect(
        ctx,
        element,
        blocks,
        blockIndex,
        cursorY,
        lineH,
        fontFamilyStr
      );
      ctx.fillStyle = quoteBarColor;
      drawRoundedRect(ctx, bar.x, bar.y, bar.width, bar.height, 2);
      ctx.fill();
    } else if (marker === "bullet") {
      const cx = startX + indentPx + fontSize * 0.36;
      const cy = baselineY - fontSize * 0.3;
      const r = Math.max(2, fontSize * 0.14);
      if (indentLevel % 3 === 1) {
        // Level 1: hollow circle ◦
        ctx.strokeStyle = element.strokeColor;
        ctx.lineWidth = Math.max(1.2, fontSize * 0.075);
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.05, 0, Math.PI * 2);
        ctx.stroke();
      } else if (indentLevel % 3 === 2) {
        // Level 2: small square ▪
        const sq = r * 1.75;
        ctx.fillStyle = element.strokeColor;
        ctx.fillRect(cx - sq / 2, cy - sq / 2, sq, sq);
      } else {
        // Level 0: solid dot •
        ctx.fillStyle = element.strokeColor;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (marker === "ordered") {
      ctx.font = buildCtxFont(fontSize, fontFamilyStr, {});
      ctx.fillStyle = element.strokeColor;
      ctx.fillText(
        formatOrderedMarker(parsed.orderNum, parsed.indent),
        startX + indentPx,
        baselineY
      );
    } else if (marker === "task-unchecked" || marker === "task-checked") {
      const boxSize = fontSize * 0.74;
      const bx = startX + indentPx + fontSize * 0.1;
      const by = baselineY - boxSize * 0.88;
      if (marker === "task-checked") {
        ctx.fillStyle = accentFill;
        drawRoundedRect(ctx, bx, by, boxSize, boxSize, boxSize * 0.22);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = Math.max(1.5, fontSize * 0.1);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(bx + boxSize * 0.22, by + boxSize * 0.52);
        ctx.lineTo(bx + boxSize * 0.43, by + boxSize * 0.73);
        ctx.lineTo(bx + boxSize * 0.78, by + boxSize * 0.28);
        ctx.stroke();
      } else {
        ctx.strokeStyle = element.strokeColor;
        ctx.lineWidth = Math.max(1.2, fontSize * 0.08);
        drawRoundedRect(ctx, bx, by, boxSize, boxSize, boxSize * 0.22);
        ctx.stroke();
      }
    }

    drawSpansOnCanvas(
      ctx,
      spanMetrics,
      startX + prefixWidth,
      baselineY,
      fontSize,
      fontFamilyStr,
      element.strokeColor
    );

    ctx.restore();
    cursorY += lineH;
  }
}

let measureCanvas = null;
function getMeasureCtx() {
  if (!measureCanvas) {
    measureCanvas = document.createElement("canvas");
  }
  return measureCanvas.getContext("2d");
}

function appendSpansToSvg(
  doc,
  svgNS,
  group,
  spanMetrics,
  startX,
  baselineY,
  fontSize,
  fontFamilyStr,
  strokeColor,
  direction,
  isQuote = false
) {
  const codeBg = "rgba(105, 101, 219, 0.12)";
  let x = startX;
  for (const { span, padX, width } of spanMetrics) {
    if (span.highlight || span.code) {
      const bg = doc.createElementNS(svgNS, "rect");
      bg.setAttribute("x", String(x));
      bg.setAttribute(
        "y",
        String(baselineY - fontSize * (span.code && !span.highlight ? 0.82 : 0.86))
      );
      bg.setAttribute("width", String(width));
      bg.setAttribute(
        "height",
        String(fontSize * (span.code && !span.highlight ? 1.06 : 1.12))
      );
      bg.setAttribute("rx", String(fontSize * 0.2));
      bg.setAttribute("fill", span.highlight || codeBg);
      group.appendChild(bg);
    }

    const inkColor = span.color || strokeColor;
    const t = doc.createElementNS(svgNS, "text");
    t.textContent = span.text;
    t.setAttribute("x", String(x + padX));
    t.setAttribute("y", String(baselineY));
    t.setAttribute("font-family", span.code ? CODE_FONT : fontFamilyStr);
    t.setAttribute("font-size", `${span.code ? fontSize * 0.88 : fontSize}px`);
    t.setAttribute("fill", inkColor);
    t.setAttribute("text-anchor", "start");
    t.setAttribute("style", "white-space: pre;");
    t.setAttribute("direction", direction || "ltr");
    t.setAttribute("dominant-baseline", "alphabetic");
    if (isQuote) t.setAttribute("opacity", String(QUOTE_ALPHA));
    if (span.bold && !span.code) t.setAttribute("font-weight", "700");
    if (span.italic && !span.code) t.setAttribute("font-style", "italic");
    if (span.strike) t.setAttribute("text-decoration", "line-through");
    group.appendChild(t);

    x += width;
  }
}

function appendSvgText(doc, svgNS, group, element, rawLines, opts) {
  const { fontFamilyStr, lineHeightPx, baselineOffset, direction } = opts;
  const ctx = getMeasureCtx();
  const blocks = layoutElementBlocks(ctx, element, rawLines, fontFamilyStr, lineHeightPx);
  const accentFill = "#6965db";

  let cursorY = 0;

  for (const [blockIndex, block] of blocks.entries()) {
    if (block.type === "codeblock") {
      const fontSize = element.fontSize;
      const cm = measureCodeBlock(ctx, block, fontSize);
      const boxW = cm.totalWidth;
      let boxX = 0;
      if (element.textAlign === "center") {
        boxX = (element.width - boxW) / 2;
      } else if (element.textAlign === "right") {
        boxX = element.width - boxW;
      }
      const boxY = cursorY + cm.marginY;
      const radius = 6;

      // Card background
      const bgRect = doc.createElementNS(svgNS, "rect");
      bgRect.setAttribute("x", String(boxX));
      bgRect.setAttribute("y", String(boxY));
      bgRect.setAttribute("width", String(boxW));
      bgRect.setAttribute("height", String(cm.boxH));
      bgRect.setAttribute("rx", String(radius));
      bgRect.setAttribute("fill", "#f6f8fa");
      bgRect.setAttribute("stroke", "rgba(31, 35, 40, 0.16)");
      bgRect.setAttribute("stroke-width", "1.1");
      group.appendChild(bgRect);

      // Header fill + separator
      const headRect = doc.createElementNS(svgNS, "rect");
      headRect.setAttribute("x", String(boxX + 0.5));
      headRect.setAttribute("y", String(boxY + 0.5));
      headRect.setAttribute("width", String(Math.max(0, boxW - 1)));
      headRect.setAttribute("height", String(cm.headerH));
      headRect.setAttribute("rx", String(radius));
      headRect.setAttribute("fill", "#eef1f5");
      group.appendChild(headRect);

      const headLine = doc.createElementNS(svgNS, "line");
      headLine.setAttribute("x1", String(boxX));
      headLine.setAttribute("y1", String(boxY + cm.headerH));
      headLine.setAttribute("x2", String(boxX + boxW));
      headLine.setAttribute("y2", String(boxY + cm.headerH));
      headLine.setAttribute("stroke", "rgba(31, 35, 40, 0.1)");
      headLine.setAttribute("stroke-width", "1");
      group.appendChild(headLine);

      const labelFs = Math.max(10, cm.codeFontSize * 0.78);
      const langText = doc.createElementNS(svgNS, "text");
      langText.textContent = getCodeLangLabel(block.lang);
      langText.setAttribute("x", String(boxX + cm.padX));
      langText.setAttribute("y", String(boxY + cm.headerH * 0.68));
      langText.setAttribute("font-family", CODE_FONT);
      langText.setAttribute("font-size", `${labelFs}px`);
      langText.setAttribute("font-weight", "600");
      langText.setAttribute("fill", "#57606a");
      group.appendChild(langText);

      const tokenLines = tokenizeCode(block.lines.join("\n"), block.lang);
      const codeStartX = boxX + cm.padX + cm.gutterW;
      for (let li = 0; li < tokenLines.length; li += 1) {
        const lineTop = boxY + cm.headerH + cm.padY + li * cm.codeLineH;
        const baselineY = lineTop + cm.codeFontSize * 0.96;

        if (cm.showLineNums) {
          const numText = doc.createElementNS(svgNS, "text");
          numText.textContent = String(li + 1);
          numText.setAttribute("x", String(boxX + cm.padX + cm.gutterW - 12));
          numText.setAttribute("y", String(baselineY));
          numText.setAttribute("text-anchor", "end");
          numText.setAttribute("font-family", CODE_FONT);
          numText.setAttribute("font-size", `${cm.codeFontSize * 0.88}px`);
          numText.setAttribute("fill", "#9aa2ac");
          group.appendChild(numText);
        }

        let tx = codeStartX;
        for (const tok of tokenLines[li]) {
          const isComment = tok.type === "comment";
          const isKw = tok.type === "keyword";
          ctx.font = `${isComment ? "italic " : ""}${isKw ? "600 " : ""}${cm.codeFontSize}px ${CODE_FONT}`;
          const t = doc.createElementNS(svgNS, "text");
          t.textContent = tok.text;
          t.setAttribute("x", String(tx));
          t.setAttribute("y", String(baselineY));
          t.setAttribute("font-family", CODE_FONT);
          t.setAttribute("font-size", `${cm.codeFontSize}px`);
          t.setAttribute("fill", TOKEN_COLORS[tok.type] || TOKEN_COLORS.plain);
          t.setAttribute("style", "white-space: pre;");
          t.setAttribute("dominant-baseline", "alphabetic");
          if (isComment) t.setAttribute("font-style", "italic");
          if (isKw) t.setAttribute("font-weight", "600");
          group.appendChild(t);
          tx += ctx.measureText(tok.text).width;
        }
      }

      cursorY += cm.totalHeight;
      continue;
    }

    if (block.type === "table") {
      const fontSize = element.fontSize;
      const tm = measureMarkdownTable(
        ctx,
        block,
        fontSize,
        fontFamilyStr,
        lineHeightPx
      );
      let tableX = 0;
      if (element.textAlign === "center") {
        tableX = (element.width - tm.totalWidth) / 2;
      } else if (element.textAlign === "right") {
        tableX = element.width - tm.totalWidth;
      }
      const tableY = cursorY + tm.marginY;
      const tableH = block.rows.length * tm.rowH;
      const showOuter = element.customData?.tableOuterBorder !== false;
      const strokeColor =
        element.strokeColor && element.strokeColor !== "transparent"
          ? element.strokeColor
          : "#1e1e1e";
      const baseWidth = Math.max(1.1, Math.min(2.4, fontSize * 0.075));
      const roughness = Number.isFinite(element.roughness) ? element.roughness : 1;
      const seed = (element.seed || 1) + 73;
      const gen = roughness > 0 ? rough.generator() : null;

      const headerBg = doc.createElementNS(svgNS, "rect");
      headerBg.setAttribute("x", String(tableX));
      headerBg.setAttribute("y", String(tableY));
      headerBg.setAttribute("width", String(tm.totalWidth));
      headerBg.setAttribute("height", String(tm.rowH));
      headerBg.setAttribute("fill", "rgba(105, 101, 219, 0.08)");
      group.appendChild(headerBg);

      const appendRough = (drawable, sw) => {
        for (const p of gen.toPaths(drawable)) {
          const path = doc.createElementNS(svgNS, "path");
          path.setAttribute("d", p.d);
          path.setAttribute("fill", p.fill || "none");
          path.setAttribute("stroke", p.stroke || strokeColor);
          path.setAttribute("stroke-width", String(p.strokeWidth || sw));
          path.setAttribute("stroke-linecap", "round");
          path.setAttribute("stroke-linejoin", "round");
          group.appendChild(path);
        }
      };

      const appendSeg = (x1, y1, x2, y2, sw, opacity) => {
        if (gen) {
          appendRough(
            gen.line(x1, y1, x2, y2, {
              stroke: strokeColor,
              strokeWidth: sw,
              roughness: roughness * 0.72,
              bowing: 0.7,
              seed,
              disableMultiStroke: true,
            }),
            sw
          );
        } else {
          const line = doc.createElementNS(svgNS, "line");
          line.setAttribute("x1", String(x1));
          line.setAttribute("y1", String(y1));
          line.setAttribute("x2", String(x2));
          line.setAttribute("y2", String(y2));
          line.setAttribute("stroke", strokeColor);
          line.setAttribute("stroke-opacity", String(opacity));
          line.setAttribute("stroke-width", String(sw));
          group.appendChild(line);
        }
      };

      for (let r = 1; r < block.rows.length; r += 1) {
        const ly = tableY + r * tm.rowH;
        const isHeaderEdge = r === 1;
        appendSeg(
          tableX,
          ly,
          tableX + tm.totalWidth,
          ly,
          isHeaderEdge ? Math.max(1.5, baseWidth * 1.25) : baseWidth,
          isHeaderEdge ? 0.9 : 0.72
        );
      }

      let cx = tableX;
      for (let c = 0; c < block.colCount - 1; c += 1) {
        cx += tm.colWidths[c];
        appendSeg(cx, tableY, cx, tableY + tableH, baseWidth, 0.72);
      }

      if (showOuter) {
        const outerSw = Math.max(1.4, baseWidth * 1.15);
        if (gen) {
          appendRough(
            gen.rectangle(tableX, tableY, tm.totalWidth, tableH, {
              stroke: strokeColor,
              strokeWidth: outerSw,
              roughness: roughness * 0.78,
              bowing: 0.7,
              seed,
              disableMultiStroke: true,
            }),
            outerSw
          );
        } else {
          const outer = doc.createElementNS(svgNS, "rect");
          outer.setAttribute("x", String(tableX));
          outer.setAttribute("y", String(tableY));
          outer.setAttribute("width", String(tm.totalWidth));
          outer.setAttribute("height", String(tableH));
          outer.setAttribute("fill", "none");
          outer.setAttribute("stroke", strokeColor);
          outer.setAttribute("stroke-opacity", "0.88");
          outer.setAttribute("stroke-width", String(outerSw));
          group.appendChild(outer);
        }
      }

      for (let r = 0; r < block.rows.length; r += 1) {
        const cellTop = tableY + r * tm.rowH;
        const baselineY = cellTop + baselineOffset(fontSize, tm.rowH);
        let cellX = tableX;
        for (let c = 0; c < block.colCount; c += 1) {
          const cw = tm.colWidths[c];
          const cm = tm.cellMetrics[r][c];
          const align = block.aligns[c] || "left";
          let sx = cellX + tm.padX;
          if (align === "center") {
            sx = cellX + (cw - cm.totalWidth) / 2;
          } else if (align === "right") {
            sx = cellX + cw - tm.padX - cm.totalWidth;
          }
          appendSpansToSvg(
            doc,
            svgNS,
            group,
            cm.spanMetrics,
            sx,
            baselineY,
            fontSize,
            fontFamilyStr,
            element.strokeColor,
            direction
          );
          cellX += cw;
        }
      }

      cursorY += tm.totalHeight;
      continue;
    }

    const parsed = block.parsed;
    const lineH = lineHeightPx * parsed.scale;
    const { fontSize, prefixWidth, totalWidth, spanMetrics } =
      measureParsedLine(ctx, parsed, element.fontSize, fontFamilyStr);
    const baselineY =
      cursorY + getBaselineOffset(ctx, fontSize, lineH, fontFamilyStr, baselineOffset);

    const startX = getAlignedStartX(element, totalWidth);
    const marker = parsed.continuation ? null : parsed.prefixType;

    const indentLevel = parsed.indent || 0;
    const indentPx = indentLevel * fontSize * LIST_INDENT_STEP_EM;

    if (marker === "quote") {
      const rect = getQuoteBarRect(
        ctx,
        element,
        blocks,
        blockIndex,
        cursorY,
        lineH,
        fontFamilyStr
      );
      const bar = doc.createElementNS(svgNS, "rect");
      bar.setAttribute("x", String(rect.x));
      bar.setAttribute("y", String(rect.y));
      bar.setAttribute("width", String(rect.width));
      bar.setAttribute("height", String(rect.height));
      bar.setAttribute("rx", "2");
      bar.setAttribute("fill", accentFill);
      bar.setAttribute("opacity", String(QUOTE_ALPHA));
      group.appendChild(bar);
    } else if (marker === "bullet") {
      const cx = startX + indentPx + fontSize * 0.36;
      const cy = baselineY - fontSize * 0.3;
      const r = Math.max(2, fontSize * 0.14);
      if (indentLevel % 3 === 1) {
        const ring = doc.createElementNS(svgNS, "circle");
        ring.setAttribute("cx", String(cx));
        ring.setAttribute("cy", String(cy));
        ring.setAttribute("r", String(r * 1.05));
        ring.setAttribute("fill", "none");
        ring.setAttribute("stroke", element.strokeColor);
        ring.setAttribute("stroke-width", String(Math.max(1.2, fontSize * 0.075)));
        group.appendChild(ring);
      } else if (indentLevel % 3 === 2) {
        const sq = r * 1.75;
        const rect = doc.createElementNS(svgNS, "rect");
        rect.setAttribute("x", String(cx - sq / 2));
        rect.setAttribute("y", String(cy - sq / 2));
        rect.setAttribute("width", String(sq));
        rect.setAttribute("height", String(sq));
        rect.setAttribute("fill", element.strokeColor);
        group.appendChild(rect);
      } else {
        const dot = doc.createElementNS(svgNS, "circle");
        dot.setAttribute("cx", String(cx));
        dot.setAttribute("cy", String(cy));
        dot.setAttribute("r", String(r));
        dot.setAttribute("fill", element.strokeColor);
        group.appendChild(dot);
      }
    } else if (marker === "ordered") {
      const numEl = doc.createElementNS(svgNS, "text");
      numEl.setAttribute("x", String(startX + indentPx));
      numEl.setAttribute("y", String(baselineY));
      numEl.setAttribute("font-family", fontFamilyStr);
      numEl.setAttribute("font-size", `${fontSize}px`);
      numEl.setAttribute("fill", element.strokeColor);
      numEl.setAttribute("text-anchor", "start");
      numEl.setAttribute("style", "white-space: pre;");
      numEl.textContent = formatOrderedMarker(parsed.orderNum, parsed.indent);
      group.appendChild(numEl);
    } else if (marker === "task-unchecked" || marker === "task-checked") {
      const boxSize = fontSize * 0.74;
      const bx = startX + indentPx + fontSize * 0.1;
      const by = baselineY - boxSize * 0.88;
      const rect = doc.createElementNS(svgNS, "rect");
      rect.setAttribute("x", String(bx));
      rect.setAttribute("y", String(by));
      rect.setAttribute("width", String(boxSize));
      rect.setAttribute("height", String(boxSize));
      rect.setAttribute("rx", String(boxSize * 0.22));
      if (marker === "task-checked") {
        rect.setAttribute("fill", accentFill);
        group.appendChild(rect);
        const check = doc.createElementNS(svgNS, "path");
        check.setAttribute(
          "d",
          `M ${bx + boxSize * 0.22} ${by + boxSize * 0.52} L ${
            bx + boxSize * 0.43
          } ${by + boxSize * 0.73} L ${bx + boxSize * 0.78} ${
            by + boxSize * 0.28
          }`
        );
        check.setAttribute("fill", "none");
        check.setAttribute("stroke", "#ffffff");
        check.setAttribute("stroke-width", String(Math.max(1.5, fontSize * 0.1)));
        check.setAttribute("stroke-linecap", "round");
        check.setAttribute("stroke-linejoin", "round");
        group.appendChild(check);
      } else {
        rect.setAttribute("fill", "none");
        rect.setAttribute("stroke", element.strokeColor);
        rect.setAttribute("stroke-width", String(Math.max(1.2, fontSize * 0.08)));
        group.appendChild(rect);
      }
    }

    appendSpansToSvg(
      doc,
      svgNS,
      group,
      spanMetrics,
      startX + prefixWidth,
      baselineY,
      fontSize,
      fontFamilyStr,
      element.strokeColor,
      direction,
      parsed.prefixType === "quote"
    );

    cursorY += lineH;
  }
}

/** `originalText` is needed only when `text` has already been wrapped. */
export function measureNativeTextBox(text, fontSize, fontFamilyStr, lineHeight, originalText) {
  const ctx = getMeasureCtx();
  const rawLines = String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const enabled = Boolean(globalThis.__EXCALIDRAW_MD__?.enabled);
  const fontStr = `${fontSize}px ${fontFamilyStr}`;
  const baseLinePx = fontSize * lineHeight;

  let width = 0;
  let height = 0;
  if (enabled) {
    for (const block of parseBlocksForMeasure(rawLines, originalText)) {
      if (block.type === "codeblock") {
        const cm = measureCodeBlock(ctx, block, fontSize);
        width = Math.max(width, cm.totalWidth);
        height += cm.totalHeight;
      } else if (block.type === "table") {
        const tm = measureMarkdownTable(ctx, block, fontSize, fontFamilyStr, baseLinePx);
        width = Math.max(width, tm.totalWidth);
        height += tm.totalHeight;
      } else {
        const m = measureParsedLine(ctx, block.parsed, fontSize, fontFamilyStr);
        width = Math.max(width, m.totalWidth);
        height += baseLinePx * block.parsed.scale;
      }
    }
  } else {
    for (const line of rawLines) {
      ctx.font = fontStr;
      width = Math.max(width, ctx.measureText(line || " ").width);
      height += baseLinePx;
    }
  }
  return { width: Math.max(width, fontSize * 0.5), height };
}

/** Wraps text exactly the way the patched Excalidraw does for fixed-width boxes. */
export function wrapElementText(element, text, maxWidth, fontFamilyStr) {
  return wrapMarkdownText(
    getMeasureCtx(),
    text,
    `${element.fontSize || 20}px ${fontFamilyStr}`,
    maxWidth
  );
}

export function getNativeMarkdownEnabled() {
  return Boolean(globalThis.__EXCALIDRAW_MD__?.enabled);
}

export function setNativeMarkdownEnabled(enabled) {
  const next = Boolean(enabled);
  if (globalThis.__EXCALIDRAW_MD__) {
    globalThis.__EXCALIDRAW_MD__.enabled = next;
  }
  try {
    localStorage.setItem(STORAGE_KEY, String(next));
  } catch {}
  return next;
}

export function initNativeMarkdown() {
  if (globalThis.__EXCALIDRAW_MD__) return globalThis.__EXCALIDRAW_MD__;
  const bridge = {
    enabled: readInitialEnabled(),
    liveEdit: true,
    measureLineWidth,
    measureBlockWidth,
    measureBlockHeight,
    wrapMarkdownText,
    drawCanvasText,
    appendSvgText,
  };
  globalThis.__EXCALIDRAW_MD__ = bridge;
  return bridge;
}
