/**
 * Pure helpers for custom board URL slugs (/board/<slug>).
 * Internal immutable board `id` remains the storage & WebDAV index key,
 * while optional `slug` provides a friendly, customizable URL alias.
 */

export const RESERVED_SLUGS = new Set([
  "new",
  "share",
  "api",
  "board",
  "boards",
  "admin",
  "settings",
  "login",
  "index",
  "home",
]);

export function normalizeBoardSlug(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { valid: true, slug: "" };
  }

  let slug = trimmed
    .replace(/\s+/g, "-")
    .replace(/[\\/?#%&=+:*"<>|^\x00-\x1f]/g, "")
    .replace(/[A-Z]/g, (ch) => ch.toLowerCase())
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");

  if (slug.length > 64) {
    slug = slug.slice(0, 64).replace(/[-_]+$/g, "");
  }

  if (!slug) {
    return { valid: false, error: "invalid", slug: "" };
  }

  if (RESERVED_SLUGS.has(slug.toLowerCase())) {
    return { valid: false, error: "reserved", slug };
  }

  return { valid: true, slug };
}

export function safeDecodeRef(rawRef) {
  const s = String(rawRef ?? "");
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function findBoardByRef(boards, rawRef) {
  const ref = safeDecodeRef(rawRef).trim();
  if (!ref || !Array.isArray(boards)) return null;

  const byId = boards.find((b) => b && b.id === ref);
  if (byId) return byId;

  const lower = ref.toLowerCase();
  return (
    boards.find(
      (b) => b && typeof b.slug === "string" && b.slug && b.slug.toLowerCase() === lower
    ) || null
  );
}

export function isSlugTaken(boards, slug, excludeBoardId) {
  const clean = String(slug ?? "").trim().toLowerCase();
  if (!clean || !Array.isArray(boards)) return false;
  return boards.some((b) => {
    if (!b || b.id === excludeBoardId) return false;
    if (String(b.id || "").toLowerCase() === clean) return true;
    if (typeof b.slug === "string" && b.slug.toLowerCase() === clean) return true;
    return false;
  });
}

export function getBoardPath(boardOrId) {
  if (!boardOrId) return "/";
  if (typeof boardOrId === "string") {
    return `/board/${encodeURIComponent(boardOrId)}`;
  }
  const ref = boardOrId.slug || boardOrId.id;
  return ref ? `/board/${encodeURIComponent(ref)}` : "/";
}
