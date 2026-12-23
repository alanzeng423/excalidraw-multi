/**
 * Selection-level helpers for the live Markdown editor: copy/cut serialisation,
 * multi-block delete, multi-block paste and undo snapshots.
 *
 * The editor mutates its own DOM (Enter, paste, block rules…), which the browser's
 * native clipboard and undo stack know nothing about, so all four live here.
 */
import {
  domToMarkdown,
  focusCodeBlockInput,
  getClosestCellEl,
  markdownToHtml,
  placeCaretIn,
  renumberOrderedLists,
  setLineBlockType,
} from "./richMarkdownDom.js";

/** Lossless in-app clipboard flavour; other apps read text/plain and text/html. */
export const LIVE_MARKDOWN_MIME = "text/x-board-markdown";

const EMPTY_LINE_HTML = `<div class="md-live-line" data-block="normal"><br></div>`;

const visibleText = (s) =>
  String(s ?? "")
    .replace(/​/g, "")
    .replace(/ /g, " ");

const isLine = (el) => Boolean(el?.classList?.contains("md-live-line"));

function getTopBlock(rootEl, node) {
  let cur = node;
  while (cur && cur.parentNode !== rootEl) cur = cur.parentNode;
  return cur || null;
}

/** Element that actually holds a line's editable content. */
function getLineHost(lineEl) {
  return lineEl?.querySelector?.(":scope > .md-live-task-body") || lineEl;
}

function isEmptyHost(host) {
  return visibleText(host?.textContent).length === 0;
}

function ensureLineBreak(host) {
  if (isEmptyHost(host)) host.innerHTML = "<br>";
}

function textBefore(scope, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(scope);
  r.setEnd(node, offset);
  return r.toString();
}

/**
 * Resolves a DOM range to block indices. `startInside` / `endInside` are false when
 * the boundary sits between blocks, i.e. the block at that end is fully covered.
 */
function resolveBlockSpan(rootEl, range) {
  const kids = Array.from(rootEl.childNodes);
  if (kids.length === 0) return null;
  const { startContainer, startOffset, endContainer, endOffset } = range;

  const startInside = startContainer !== rootEl;
  const endInside = endContainer !== rootEl;
  const si = startInside ? kids.indexOf(getTopBlock(rootEl, startContainer)) : startOffset;
  let ei = endInside ? kids.indexOf(getTopBlock(rootEl, endContainer)) : endOffset - 1;
  if (si < 0 || ei < si || si >= kids.length) return null;

  // Triple-click selects up to offset 0 of the following line: don't drag that line in.
  if (
    endInside &&
    ei > si &&
    isLine(kids[ei]) &&
    visibleText(textBefore(kids[ei], endContainer, endOffset)).length === 0
  ) {
    ei -= 1;
    return { kids, si, ei, startInside, endInside: false };
  }
  return { kids, si, ei, startInside, endInside };
}

function getSelectedCells(tableWrap, range) {
  return Array.from(tableWrap.querySelectorAll("th, td")).filter((cell) =>
    range.intersectsNode(cell)
  );
}

/** Clones a partial range, re-wrapping it in the inline formatting around it. */
function cloneInlineRange(range, host) {
  let content = range.cloneContents();
  let cur = range.commonAncestorContainer;
  if (cur.nodeType === 3) cur = cur.parentNode;
  while (cur && cur !== host && host.contains(cur)) {
    const shell = cur.cloneNode(false);
    shell.appendChild(content);
    content = shell;
    cur = cur.parentNode;
  }
  return content;
}

/**
 * Serialises the selection.
 *  - inside one line: `plain` is the visible text (no `**` noise in chat apps)
 *  - across lines: `plain` is Markdown source, so structure survives
 *  - across cells of one table: tab-separated, pastes into spreadsheets
 */
export function serializeSelection(rootEl, range) {
  if (!rootEl || !range || range.collapsed) return null;
  const span = resolveBlockSpan(rootEl, range);
  if (!span) return null;
  const { kids, si, ei, startInside, endInside } = span;
  const first = kids[si];

  if (si === ei && first.nodeType === 1) {
    if (first.getAttribute("data-md-table") === "1" && startInside && endInside) {
      const cells = getSelectedCells(first, range);
      if (cells.length > 1) {
        const rows = new Map();
        for (const cell of cells) {
          const row = rows.get(cell.parentElement) || [];
          row.push(visibleText(cell.textContent).replace(/[\t\n]/g, " ").trim());
          rows.set(cell.parentElement, row);
        }
        const tsv = Array.from(rows.values(), (r) => r.join("\t")).join("\n");
        return { plain: tsv, markdown: tsv, multiline: false };
      }
    }
    const cell = getClosestCellEl(range.startContainer, rootEl);
    if (isLine(first) || cell) {
      const host = cell || getLineHost(first);
      const r = range.cloneRange();
      if (!startInside || !host.contains(r.startContainer)) r.setStart(host, 0);
      if (!endInside || !host.contains(r.endContainer)) r.setEnd(host, host.childNodes.length);
      const holder = document.createElement("div");
      holder.appendChild(cloneInlineRange(r, host));
      return {
        plain: visibleText(holder.textContent),
        markdown: domToMarkdown(wrapAsLine(holder)),
        multiline: false,
      };
    }
  }

  const out = document.createElement("div");
  for (let i = si; i <= ei; i += 1) {
    const kid = kids[i];
    const cutsHead = i === si && startInside && isLine(kid);
    const cutsTail = i === ei && endInside && isLine(kid);
    const clone = kid.cloneNode(true);
    if (cutsHead || cutsTail) {
      const host = getLineHost(kid);
      const r = document.createRange();
      r.selectNodeContents(host);
      if (cutsHead && host.contains(range.startContainer)) {
        r.setStart(range.startContainer, range.startOffset);
      }
      if (cutsTail && host.contains(range.endContainer)) {
        r.setEnd(range.endContainer, range.endOffset);
      }
      const skippedText =
        cutsHead &&
        host.contains(range.startContainer) &&
        visibleText(textBefore(host, range.startContainer, range.startOffset)).length > 0;
      const holder = document.createElement("div");
      holder.appendChild(cloneInlineRange(r, host));
      if (skippedText) {
        // Copying from mid-line: the list/heading marker isn't part of the selection
        out.appendChild(wrapAsLine(holder).firstChild);
        continue;
      }
      getLineHost(clone).replaceChildren(...holder.childNodes);
    }
    out.appendChild(clone);
  }
  const markdown = domToMarkdown(out);
  return { plain: markdown, markdown, multiline: true };
}

function wrapAsLine(holder) {
  const root = document.createElement("div");
  const line = document.createElement("div");
  line.className = "md-live-line";
  line.setAttribute("data-block", "normal");
  line.append(...holder.childNodes);
  root.appendChild(line);
  return root;
}

function setCaret(node, offset) {
  const sel = window.getSelection();
  if (!sel) return;
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

/** Deletes the selection and joins the two edge lines, leaving the caret at the seam. */
export function deleteSelection(rootEl, range) {
  if (!rootEl || !range || range.collapsed) return false;
  const span = resolveBlockSpan(rootEl, range);
  if (!span) return false;
  const { kids, si, ei, startInside, endInside } = span;
  const first = kids[si];
  const last = kids[ei];

  if (si === ei) {
    if (first.nodeType === 1 && first.getAttribute("data-md-table") === "1" && startInside) {
      const cells = getSelectedCells(first, range);
      if (cells.length === 1) {
        range.deleteContents();
        ensureLineBreak(cells[0]);
      } else {
        for (const cell of cells) cell.innerHTML = "<br>";
      }
      if (cells[0]) placeCaretIn(cells[0], cells.length > 1);
      return true;
    }
    if (isLine(first)) {
      const host = getLineHost(first);
      const r = range.cloneRange();
      if (!startInside || !host.contains(r.startContainer)) r.setStart(host, 0);
      if (!endInside || !host.contains(r.endContainer)) r.setEnd(host, host.childNodes.length);
      r.deleteContents();
      if (isEmptyHost(host)) {
        host.innerHTML = "<br>";
        setCaret(host, 0);
      } else {
        setCaret(r.startContainer, r.startOffset);
      }
      return true;
    }
  }

  // Trailing remainder of the last line survives and is joined onto the first
  let tail = null;
  if (endInside && isLine(last)) {
    const host = getLineHost(last);
    const r = document.createRange();
    r.selectNodeContents(host);
    if (host.contains(range.endContainer)) r.setStart(range.endContainer, range.endOffset);
    tail = r.extractContents();
  } else if (endInside && last.nodeType === 1 && last.getAttribute("data-md-table") === "1") {
    for (const cell of getSelectedCells(last, range)) cell.innerHTML = "<br>";
  }

  let headHost = null;
  if (startInside && isLine(first)) {
    headHost = getLineHost(first);
    const r = document.createRange();
    r.selectNodeContents(headHost);
    if (headHost.contains(range.startContainer)) {
      r.setStart(range.startContainer, range.startOffset);
    }
    r.deleteContents();
  } else if (startInside && first.nodeType === 1 && first.getAttribute("data-md-table") === "1") {
    for (const cell of getSelectedCells(first, range)) cell.innerHTML = "<br>";
  }

  const keepFirst = startInside && (headHost || first.getAttribute?.("data-md-table") === "1");
  const keepLast = endInside && last.getAttribute?.("data-md-table") === "1";
  for (let i = si; i <= ei; i += 1) {
    if ((i === si && keepFirst) || (i === ei && keepLast)) continue;
    kids[i].remove();
  }

  if (!headHost) {
    const tmp = document.createElement("div");
    tmp.innerHTML = EMPTY_LINE_HTML;
    const line = tmp.firstElementChild;
    if (keepFirst) first.after(line);
    else rootEl.insertBefore(line, rootEl.childNodes[si] || null);
    headHost = line;
    headHost.replaceChildren();
  }

  const seam = headHost.childNodes.length;
  if (tail) headHost.appendChild(tail);
  if (isEmptyHost(headHost)) {
    headHost.innerHTML = "<br>";
    // Nothing left of a multi-line selection: don't leave a stray heading or bullet
    const line = headHost.closest(".md-live-line");
    if (line.getAttribute("data-block") !== "normal") setLineBlockType(line, "normal");
    setCaret(getLineHost(line), 0);
  } else {
    setCaret(headHost, Math.min(seam, headHost.childNodes.length));
  }
  renumberOrderedLists(rootEl);
  return true;
}

/** Inserts Markdown at a collapsed caret in a line, splitting that line when needed. */
export function insertMarkdownAtCaret(rootEl, markdown, htmlOptions = {}) {
  const sel = window.getSelection();
  if (!rootEl || !sel?.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const tmp = document.createElement("div");
  tmp.innerHTML = markdownToHtml(markdown, htmlOptions);
  const blocks = Array.from(tmp.children);
  if (blocks.length === 0) return false;

  const top = getTopBlock(rootEl, range.startContainer);
  const line = isLine(top) ? top : null;

  if (!line) {
    const ref = top || rootEl.lastChild;
    if (ref) ref.after(...blocks);
    else rootEl.append(...blocks);
    finishPaste(rootEl, blocks[blocks.length - 1], null);
    return true;
  }

  const host = getLineHost(line);
  const at = host.contains(range.startContainer) ? range : null;
  const tailRange = document.createRange();
  tailRange.selectNodeContents(host);
  if (at) tailRange.setStart(at.startContainer, at.startOffset);
  const tail = tailRange.extractContents();
  const tailHasText = visibleText(tail.textContent).length > 0;
  const headEmpty = isEmptyHost(host);

  // The first pasted line continues the current one when it is plain text, or when it
  // is the only line and lands inside existing text
  const lead = blocks[0];
  const leadIsPlain = isLine(lead) && lead.getAttribute("data-block") === "normal";
  const lineIsPlain = (line.getAttribute("data-block") || "normal") === "normal";
  const isInlinePaste = isLine(lead) && blocks.length === 1 && (!headEmpty || tailHasText);
  let lastBlock;
  if (isInlinePaste || (leadIsPlain && (!headEmpty || !lineIsPlain))) {
    if (headEmpty) host.replaceChildren();
    const nodes = Array.from(getLineHost(lead).childNodes).filter((n) => n.nodeName !== "BR");
    host.append(...nodes);
    blocks.shift();
    line.after(...blocks);
    lastBlock = blocks[blocks.length - 1] || line;
    ensureLineBreak(host);
  } else {
    line.after(...blocks);
    lastBlock = blocks[blocks.length - 1];
    if (headEmpty) line.remove();
  }

  finishPaste(rootEl, lastBlock, tailHasText ? tail : null);
  return true;
}

function finishPaste(rootEl, lastBlock, tail) {
  if (isLine(lastBlock)) {
    const host = getLineHost(lastBlock);
    if (isEmptyHost(host) && tail) host.replaceChildren();
    const seam = host.childNodes.length;
    if (tail) host.appendChild(tail);
    if (isEmptyHost(host)) placeCaretIn(host, true);
    else setCaret(host, tail ? seam : host.childNodes.length);
  } else {
    if (tail) {
      const line = document.createElement("div");
      line.className = "md-live-line";
      line.setAttribute("data-block", "normal");
      line.appendChild(tail);
      lastBlock.after(line);
    }
    if (lastBlock.getAttribute("data-md-codeblock") === "1") {
      focusCodeBlockInput(lastBlock, true);
    } else {
      const cells = lastBlock.querySelectorAll("th, td");
      placeCaretIn(cells[cells.length - 1] || lastBlock, false);
    }
  }
  renumberOrderedLists(rootEl);
}

// ---------------------------------------------------------------------------
// Undo snapshots
// ---------------------------------------------------------------------------

function describePoint(rootEl, node, offset) {
  const kids = Array.from(rootEl.childNodes);
  if (node === rootEl) {
    const atEnd = offset >= kids.length;
    return { block: Math.max(0, Math.min(offset, kids.length - 1)), cell: -1, at: atEnd ? Infinity : 0 };
  }
  const top = getTopBlock(rootEl, node);
  const block = kids.indexOf(top);
  if (block < 0) return null;
  const cellEl = getClosestCellEl(node, rootEl);
  const cell = cellEl ? Array.from(top.querySelectorAll("th, td")).indexOf(cellEl) : -1;
  return { block, cell, at: textBefore(cellEl || top, node, offset).length };
}

export function captureSelection(rootEl) {
  if (!rootEl) return null;
  const active = document.activeElement;
  if (active?.getAttribute?.("data-cb-input") === "1" && rootEl.contains(active)) {
    return {
      code: Array.from(rootEl.childNodes).indexOf(getTopBlock(rootEl, active)),
      start: active.selectionStart ?? 0,
      end: active.selectionEnd ?? 0,
    };
  }
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!rootEl.contains(r.startContainer) || !rootEl.contains(r.endContainer)) return null;
  return {
    start: describePoint(rootEl, r.startContainer, r.startOffset),
    end: describePoint(rootEl, r.endContainer, r.endOffset),
  };
}

function resolvePoint(rootEl, point) {
  const top = rootEl.childNodes[Math.min(point?.block ?? 0, rootEl.childNodes.length - 1)];
  if (!top || top.nodeType !== 1) return null;
  const cell = point.cell >= 0 ? top.querySelectorAll("th, td")[point.cell] : null;
  const scope = cell || getLineHost(top);
  if (isEmptyHost(scope)) return [scope, 0];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let left = point.at;
  let node = walker.nextNode();
  while (node) {
    if (left <= node.nodeValue.length) return [node, left];
    left -= node.nodeValue.length;
    const next = walker.nextNode();
    if (!next) return [node, node.nodeValue.length];
    node = next;
  }
  return [scope, 0];
}

export function restoreSelection(rootEl, saved) {
  if (!rootEl) return;
  if (saved && Number.isInteger(saved.code)) {
    const input = rootEl.childNodes[saved.code]?.querySelector?.('[data-cb-input="1"]');
    if (input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(saved.start, saved.end);
      return;
    }
  }
  rootEl.focus({ preventScroll: true });
  const start = saved?.start ? resolvePoint(rootEl, saved.start) : null;
  const end = saved?.end ? resolvePoint(rootEl, saved.end) : null;
  if (!start || !end) {
    placeCaretIn(getLineHost(rootEl.lastElementChild) || rootEl, false);
    return;
  }
  const sel = window.getSelection();
  const r = document.createRange();
  r.setStart(...start);
  r.setEnd(...end);
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** innerHTML that also carries live <textarea>/<select> values of code blocks. */
export function captureHtml(rootEl) {
  rootEl.querySelectorAll('[data-cb-input="1"]').forEach((ta) => {
    if (ta.textContent !== ta.value) ta.textContent = ta.value;
  });
  rootEl.querySelectorAll('[data-cb-lang="1"]').forEach((select) => {
    for (const opt of select.options) opt.toggleAttribute("selected", opt.value === select.value);
  });
  return rootEl.innerHTML;
}

/** No visible text and no table/code block, e.g. an empty heading. */
export function isEditorBlank(rootEl) {
  return (
    visibleText(rootEl.textContent).trim().length === 0 &&
    !rootEl.querySelector('[data-md-table="1"], [data-md-codeblock="1"]')
  );
}

/** Tiny undo stack; consecutive typing collapses into one step. */
export function createEditHistory({ mergeMs = 700, maxRunMs = 3000, limit = 200 } = {}) {
  let entries = [];
  let index = -1;
  let run = null;
  return {
    reset(html, sel) {
      entries = [{ html, before: sel, after: sel }];
      index = 0;
      run = null;
    },
    record(html, before, after, key = null, now = Date.now()) {
      if (index < 0 || entries[index].html === html) return false;
      const merge =
        key !== null &&
        run?.key === key &&
        run.index === index &&
        now - run.last < mergeMs &&
        now - run.start < maxRunMs;
      entries.length = index + 1;
      if (merge) {
        entries[index] = { ...entries[index], html, after };
        run.last = now;
        return true;
      }
      entries.push({ html, before, after });
      if (entries.length > limit) entries.shift();
      index = entries.length - 1;
      run = key === null ? null : { key, index, start: now, last: now };
      return true;
    },
    undo() {
      if (index <= 0) return null;
      const { before } = entries[index];
      index -= 1;
      run = null;
      return { html: entries[index].html, sel: before };
    },
    redo() {
      if (index >= entries.length - 1) return null;
      index += 1;
      run = null;
      return { html: entries[index].html, sel: entries[index].after };
    },
  };
}
