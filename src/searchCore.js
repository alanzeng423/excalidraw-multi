/**
 * Pure full-text indexing, tokenization, ranking, and snippet-highlighting helpers
 * for Cross-Board Global Search (Cmd+K / Ctrl+K).
 */

import { stripInlineMarkdown } from "./outlineCore.js";

// Bump when the shape of stored docs changes so cached indexes get rebuilt.
export const SEARCH_INDEX_VERSION = 2;
// Long text is split into overlapping chunks rather than truncated, so every
// part of a paragraph stays searchable. The overlap keeps terms that straddle a
// chunk boundary findable.
const MAX_ITEM_TEXT_LEN = 600;
const CHUNK_OVERLAP = 48;
// Safety valve for pathological boards; hitting it marks the doc `truncated`.
const MAX_ITEMS_PER_BOARD = 5000;

function compactWhitespace(str) {
  return String(str ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSearchText(str, maxLen = MAX_ITEM_TEXT_LEN, overlap = CHUNK_OVERLAP) {
  const s = compactWhitespace(str);
  if (s.length <= maxLen) return s ? [s] : [];
  const chunks = [];
  let start = 0;
  while (start < s.length) {
    let end = Math.min(s.length, start + maxLen);
    if (end < s.length) {
      // Prefer breaking at a space in the last fifth of the chunk.
      const space = s.lastIndexOf(" ", end);
      if (space > start + maxLen * 0.8) end = space;
    }
    chunks.push(s.slice(start, end).trim());
    if (end >= s.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks.filter(Boolean);
}

function truncateText(str, maxLen = MAX_ITEM_TEXT_LEN) {
  const s = compactWhitespace(str);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

/**
 * Extracts a compact searchable document from a board's metadata and Excalidraw scene.
 * Safe to store in IndexedDB alongside boards (contains no binary assets).
 */
export function extractBoardSearchDoc(boardMeta, scene) {
  const boardId = String(boardMeta?.id || "");
  const elements = Array.isArray(scene?.elements) ? scene.elements : [];
  const items = [];
  let truncated = false;

  const pushItem = (item) => {
    const chunks = splitSearchText(item.text);
    const first = items.length;
    chunks.forEach((text, part) => {
      if (items.length >= MAX_ITEMS_PER_BOARD) {
        truncated = true;
        return;
      }
      // Continuation chunks point at the first chunk so search can merge them.
      items.push(part === 0 ? { ...item, text } : { ...item, text, partOf: first });
    });
  };

  for (const el of elements) {
    if (!el || el.isDeleted) continue;

    // 1. Frames
    if (el.type === "frame" || el.type === "magicframe") {
      const name = compactWhitespace(el.name || "");
      if (name) {
        pushItem({
          elementId: el.id,
          kind: "frame",
          text: name,
          x: Number(el.x) || 0,
          y: Number(el.y) || 0,
        });
      }
      continue;
    }

    // 2. Native text boxes & shape-bound text
    if (el.type === "text") {
      if (el.customData?.isPlaceholder) continue;
      const raw = String(el.originalText ?? el.text ?? "").replace(/\r\n?/g, "\n");
      if (!raw.trim()) continue;

      const lines = raw.split("\n");
      const lineStep = (Number(el.fontSize) || 20) * (Number(el.lineHeight) || 1.25);
      let inCodeFence = false;
      let paraBuf = [];
      let paraStartLine = 0;

      const flushPara = () => {
        if (paraBuf.length === 0) return;
        const joined = compactWhitespace(paraBuf.join(" "));
        if (joined) {
          pushItem({
            elementId: el.id,
            kind: "text",
            text: joined,
            lineIndex: paraStartLine,
            x: Number(el.x) || 0,
            y: (Number(el.y) || 0) + paraStartLine * lineStep,
            lineHeight: lineStep,
          });
        }
        paraBuf = [];
      };

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (/^```/.test(trimmed)) {
          inCodeFence = !inCodeFence;
          continue;
        }
        if (!trimmed) {
          flushPara();
          continue;
        }

        if (!inCodeFence) {
          const hm = line.match(/^(#{1,3})\s+(.+)$/);
          if (hm) {
            flushPara();
            const headingText = stripInlineMarkdown(hm[2]);
            if (headingText) {
              pushItem({
                elementId: el.id,
                kind: "heading",
                level: hm[1].length,
                text: headingText,
                lineIndex: i,
                x: Number(el.x) || 0,
                y: (Number(el.y) || 0) + i * lineStep,
                lineHeight: lineStep,
              });
            }
            continue;
          }
        }

        const cleanedLine = inCodeFence ? trimmed : stripInlineMarkdown(trimmed);
        if (!cleanedLine) continue;

        if (paraBuf.length === 0) {
          paraStartLine = i;
        }
        paraBuf.push(cleanedLine);

        // Keep individual chunks crisp so snippets & line jumps stay accurate
        if (paraBuf.join(" ").length >= 160) {
          flushPara();
        }
      }
      flushPara();
      continue;
    }

    // 3. Canvas Markdown Cards
    if (
      el.type === "embeddable" &&
      (el.customData?.type === "markdown" || el.link?.startsWith("markdown://"))
    ) {
      const md = String(el.customData?.markdown || "").replace(/\r\n?/g, "\n");
      if (!md.trim()) continue;
      const lines = md.split("\n");
      let chunk = [];
      const flushMd = () => {
        if (chunk.length === 0) return;
        const text = compactWhitespace(chunk.join(" "));
        if (text) {
          pushItem({
            elementId: el.id,
            kind: "markdown",
            text,
            x: Number(el.x) || 0,
            y: Number(el.y) || 0,
          });
        }
        chunk = [];
      };

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || /^```/.test(trimmed) || /^\|?[\s-:|]+\|?$/.test(trimmed)) {
          flushMd();
          continue;
        }
        const cleaned = stripInlineMarkdown(
          trimmed
            .replace(/^#{1,6}\s+/, "")
            .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
            .replace(/^[-*+]\s+/, "")
            .replace(/^>\s+/, "")
        );
        if (!cleaned) continue;
        chunk.push(cleaned);
        if (chunk.join(" ").length >= 160) {
          flushMd();
        }
      }
      flushMd();
      continue;
    }

    // 4. Interactive Table Cards
    if (
      el.type === "embeddable" &&
      (el.customData?.type === "table" || el.link?.startsWith("table://"))
    ) {
      const rows = Array.isArray(el.customData?.table?.rows)
        ? el.customData.table.rows
        : [];
      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;
        const cells = [];
        for (const cell of row) {
          if (cell?.mergedInto) continue;
          const rawCell = typeof cell === "string" ? cell : cell?.text || "";
          const cleanCell = compactWhitespace(stripInlineMarkdown(rawCell));
          if (cleanCell) cells.push(cleanCell);
        }
        if (cells.length > 0) {
          pushItem({
            elementId: el.id,
            kind: "table",
            rowIndex: r,
            text: cells.join(" · "),
            x: Number(el.x) || 0,
            y: Number(el.y) || 0,
          });
        }
      }
    }
  }

  return {
    boardId,
    title: String(boardMeta?.title || "Untitled"),
    slug: String(boardMeta?.slug || ""),
    folderId: boardMeta?.folderId || null,
    updatedAt: Number(boardMeta?.updatedAt) || 0,
    indexedAt: Date.now(),
    version: SEARCH_INDEX_VERSION,
    truncated,
    items,
  };
}

/**
 * Splits a search query into normalized lowercase terms.
 */
export function tokenizeSearchQuery(query) {
  return String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * Builds an array of `{ text, match }` highlight segments centered around the first match.
 */
export function buildHighlightedSnippet(rawText, terms, maxLen = 110) {
  const text = compactWhitespace(rawText);
  if (!text) return [];
  if (!Array.isArray(terms) || terms.length === 0) {
    return [{ text: truncateText(text, maxLen), match: false }];
  }

  const lower = text.toLowerCase();
  let firstHit = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (firstHit === -1 || idx < firstHit)) {
      firstHit = idx;
    }
  }

  let start = 0;
  let end = text.length;
  if (text.length > maxLen) {
    if (firstHit === -1) {
      end = maxLen;
    } else {
      const lead = Math.floor(maxLen * 0.32);
      start = Math.max(0, firstHit - lead);
      end = Math.min(text.length, start + maxLen);
      if (end - start < maxLen) {
        start = Math.max(0, end - maxLen);
      }
    }
  }

  const sliced =
    (start > 0 ? "…" : "") +
    text.slice(start, end) +
    (end < text.length ? "…" : "");

  // Collect non-overlapping highlight intervals
  const slicedLower = sliced.toLowerCase();
  const spans = [];
  for (const term of terms) {
    if (!term) continue;
    let pos = 0;
    while (pos < slicedLower.length) {
      const idx = slicedLower.indexOf(term, pos);
      if (idx === -1) break;
      spans.push([idx, idx + term.length]);
      pos = idx + term.length;
    }
  }

  if (spans.length === 0) {
    return [{ text: sliced, match: false }];
  }

  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const [s, e] of spans) {
    if (merged.length === 0 || s > merged[merged.length - 1][1]) {
      merged.push([s, e]);
    } else if (e > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = e;
    }
  }

  const segments = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) {
      segments.push({ text: sliced.slice(cursor, s), match: false });
    }
    segments.push({ text: sliced.slice(s, e), match: true });
    cursor = e;
  }
  if (cursor < sliced.length) {
    segments.push({ text: sliced.slice(cursor), match: false });
  }
  return segments;
}

function buildFolderPathMap(folders) {
  const byId = new Map((folders || []).map((f) => [f.id, f]));
  const cache = new Map();
  const resolve = (fid) => {
    if (!fid || !byId.has(fid)) return "";
    if (cache.has(fid)) return cache.get(fid);
    const parts = [];
    const seen = new Set();
    let cur = byId.get(fid);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    const path = parts.join(" / ");
    cache.set(fid, path);
    return path;
  };
  return resolve;
}

const KIND_WEIGHT = {
  board: 100,
  frame: 78,
  heading: 72,
  markdown: 54,
  table: 52,
  text: 48,
};

/**
 * Searches indexed workspace board documents and returns ranked, snippet-highlighted hits.
 */
export function searchWorkspaceDocs(
  docs,
  query,
  {
    folders = [],
    activeBoardId = null,
    kindFilter = "all", // all | board | text | markdown | table | frame
    maxPerBoard = 4,
    limit = 48,
  } = {}
) {
  const resolveFolder = buildFolderPathMap(folders);
  const terms = tokenizeSearchQuery(query);
  const list = Array.isArray(docs) ? docs : [];

  // Empty query -> recent boards quick-switcher
  if (terms.length === 0) {
    return [...list]
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, Math.min(limit, 16))
      .map((doc) => ({
        id: `board:${doc.boardId}`,
        boardId: doc.boardId,
        boardTitle: doc.title || "Untitled",
        boardSlug: doc.slug || "",
        folderPath: resolveFolder(doc.folderId),
        updatedAt: Number(doc.updatedAt) || 0,
        isCurrentBoard: Boolean(activeBoardId && doc.boardId === activeBoardId),
        kind: "board",
        elementId: null,
        snippet: [{ text: doc.title || "Untitled", match: false }],
        itemCount: Array.isArray(doc.items) ? doc.items.length : 0,
        score: doc.boardId === activeBoardId ? 10 : 1,
      }));
  }

  const results = [];

  for (const doc of list) {
    const title = String(doc.title || "Untitled");
    const slug = String(doc.slug || "");
    const titleLower = title.toLowerCase();
    const slugLower = slug.toLowerCase();
    const folderPath = resolveFolder(doc.folderId);
    const folderLower = folderPath.toLowerCase();
    const boardBonus = activeBoardId && doc.boardId === activeBoardId ? 6 : 0;

    // 1. Check board-level title / slug / folder match
    const titleMatchedTerms = terms.filter(
      (t) => titleLower.includes(t) || slugLower.includes(t) || folderLower.includes(t)
    );
    const allTermsInTitle = titleMatchedTerms.length === terms.length;

    if (allTermsInTitle && (kindFilter === "all" || kindFilter === "board")) {
      let score = KIND_WEIGHT.board + boardBonus;
      const joinedQuery = terms.join(" ");
      if (titleLower === joinedQuery) score += 40;
      else if (titleLower.startsWith(joinedQuery)) score += 24;
      else if (titleLower.includes(joinedQuery)) score += 12;

      results.push({
        id: `board:${doc.boardId}`,
        boardId: doc.boardId,
        boardTitle: title,
        boardSlug: slug,
        folderPath,
        updatedAt: Number(doc.updatedAt) || 0,
        isCurrentBoard: Boolean(activeBoardId && doc.boardId === activeBoardId),
        kind: "board",
        elementId: null,
        snippet: buildHighlightedSnippet(title, terms, 90),
        score,
      });
    }

    if (kindFilter === "board") continue;

    // 2. Check element-level items inside the board
    const itemHits = [];
    for (let idx = 0; idx < (doc.items || []).length; idx += 1) {
      const item = doc.items[idx];
      if (!item?.text) continue;

      if (kindFilter !== "all") {
        if (kindFilter === "text") {
          if (item.kind !== "text" && item.kind !== "heading") continue;
        } else if (item.kind !== kindFilter) {
          continue;
        }
      }

      const itemLower = item.text.toLowerCase();
      let matchedInItem = 0;
      let allMatchedCombined = true;

      for (const t of terms) {
        const inItem = itemLower.includes(t);
        if (inItem) {
          matchedInItem += 1;
        } else if (
          !titleLower.includes(t) &&
          !slugLower.includes(t) &&
          !folderLower.includes(t)
        ) {
          allMatchedCombined = false;
          break;
        }
      }

      if (!allMatchedCombined || matchedInItem === 0) continue;

      let score = (KIND_WEIGHT[item.kind] || 45) + boardBonus;
      if (matchedInItem === terms.length) score += 20;
      const joinedQuery = terms.join(" ");
      if (itemLower === joinedQuery) score += 25;
      else if (itemLower.startsWith(joinedQuery)) score += 14;
      else if (itemLower.includes(joinedQuery)) score += 8;

      itemHits.push({
        id: `hit:${doc.boardId}:${item.elementId}:${idx}`,
        boardId: doc.boardId,
        boardTitle: title,
        boardSlug: slug,
        folderPath,
        updatedAt: Number(doc.updatedAt) || 0,
        isCurrentBoard: Boolean(activeBoardId && doc.boardId === activeBoardId),
        kind: item.kind,
        level: item.level || null,
        elementId: item.elementId,
        lineIndex: item.lineIndex,
        x: item.x,
        y: item.y,
        lineHeight: item.lineHeight,
        snippet: buildHighlightedSnippet(item.text, terms, 112),
        score,
        itemKey: item.partOf ?? idx,
      });
    }

    // Overlapping chunks of one paragraph can both match; keep the best one.
    const bestByItem = new Map();
    for (const hit of itemHits) {
      const prev = bestByItem.get(hit.itemKey);
      if (!prev || hit.score > prev.score) bestByItem.set(hit.itemKey, hit);
    }
    itemHits.length = 0;
    for (const hit of bestByItem.values()) {
      delete hit.itemKey;
      itemHits.push(hit);
    }
    itemHits.sort((a, b) => b.score - a.score);
    const capped = itemHits.slice(0, maxPerBoard);
    if (capped.length > 0 && itemHits.length > maxPerBoard) {
      capped[capped.length - 1].extraBoardMatches = itemHits.length - maxPerBoard;
    }
    results.push(...capped);
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  return results.slice(0, limit);
}
