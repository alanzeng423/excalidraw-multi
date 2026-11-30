import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LATIN_FONT_FAMILY,
  getDefaultCjkFontId,
  getDefaultLatinFontFamily,
  onDefaultFontsChange,
  reloadDefaultFontsFromStorage,
  setDefaultCjkFontId,
  setDefaultLatinFontFamily,
} from "../src/cjkFonts.js";
import { createDefaultNoteAnchorSpec } from "../src/outlineCore.js";
import {
  findBoardByRef,
  getBoardPath,
  isSlugTaken,
  normalizeBoardSlug,
} from "../src/slugCore.js";

function installMockLocalStorage() {
  const map = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
  return () => {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  };
}

test("default Latin & CJK fonts persist to localStorage and notify listeners", () => {
  const restore = installMockLocalStorage();
  try {
    reloadDefaultFontsFromStorage();
    assert.equal(getDefaultLatinFontFamily(), DEFAULT_LATIN_FONT_FAMILY);
    assert.equal(getDefaultCjkFontId(), "lxgw-wenkai");

    const events = [];
    const unsub = onDefaultFontsChange((snap) => events.push(snap));

    assert.equal(setDefaultLatinFontFamily(6), 6);
    assert.equal(setDefaultCjkFontId("dengxian"), "dengxian");
    // Invalid IDs are safely ignored
    assert.equal(setDefaultLatinFontFamily(9999), 6);
    assert.equal(setDefaultCjkFontId("nonexistent"), "dengxian");

    unsub();
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], { cjkFontId: "dengxian", latinFontFamily: 6 });

    // Reloading from storage restores persisted values
    const reloaded = reloadDefaultFontsFromStorage();
    assert.deepEqual(reloaded, { cjkFontId: "dengxian", latinFontFamily: 6 });

    const noteSpec = createDefaultNoteAnchorSpec({
      cjkFont: getDefaultCjkFontId(),
      fontFamily: getDefaultLatinFontFamily(),
    });
    assert.equal(noteSpec.fontFamily, 6);
    assert.equal(noteSpec.customData.cjkFont, "dengxian");
  } finally {
    restore();
    reloadDefaultFontsFromStorage();
  }
});

test("normalizeBoardSlug cleans spaces, uppercase, symbols, and rejects reserved slugs", () => {
  assert.deepEqual(normalizeBoardSlug(""), { valid: true, slug: "" });
  assert.deepEqual(normalizeBoardSlug("   "), { valid: true, slug: "" });
  assert.deepEqual(normalizeBoardSlug("  Q4 Product Roadmap! "), {
    valid: true,
    slug: "q4-product-roadmap!",
  });
  assert.deepEqual(normalizeBoardSlug("My/Bad?Slug#1"), {
    valid: true,
    slug: "mybadslug1",
  });
  assert.deepEqual(normalizeBoardSlug("架构设计 2026"), {
    valid: true,
    slug: "架构设计-2026",
  });
  assert.equal(normalizeBoardSlug("///???").valid, false);
  assert.equal(normalizeBoardSlug("share").valid, false);
  assert.equal(normalizeBoardSlug("share").error, "reserved");
  assert.equal(normalizeBoardSlug("API").error, "reserved");
});

test("findBoardByRef, isSlugTaken, and getBoardPath handle IDs and custom slugs", () => {
  const boards = [
    { id: "abc123", title: "Home", slug: "roadmap-2026" },
    { id: "def456", title: "中文板", slug: "会议纪要" },
    { id: "ghi789", title: "Plain" },
  ];

  // Exact ID always matches first
  assert.equal(findBoardByRef(boards, "abc123")?.id, "abc123");
  // Case-insensitive slug match
  assert.equal(findBoardByRef(boards, "ROADMAP-2026")?.id, "abc123");
  // Encoded Unicode slug match
  assert.equal(
    findBoardByRef(boards, encodeURIComponent("会议纪要"))?.id,
    "def456"
  );
  assert.equal(findBoardByRef(boards, "unknown"), null);

  // Uniqueness checks against both slugs and existing board IDs
  assert.equal(isSlugTaken(boards, "roadmap-2026", "abc123"), false);
  assert.equal(isSlugTaken(boards, "ROADMAP-2026", "def456"), true);
  assert.equal(isSlugTaken(boards, "ghi789", "abc123"), true);
  assert.equal(isSlugTaken(boards, "brand-new", "abc123"), false);

  assert.equal(getBoardPath(boards[0]), "/board/roadmap-2026");
  assert.equal(getBoardPath(boards[2]), "/board/ghi789");
  assert.equal(
    getBoardPath(boards[1]),
    `/board/${encodeURIComponent("会议纪要")}`
  );
});
