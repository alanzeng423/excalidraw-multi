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

export function compareSlugOwnerPriority(a, b) {
  const aTs = Number(a?.slugUpdatedAt) || Number.MAX_SAFE_INTEGER;
  const bTs = Number(b?.slugUpdatedAt) || Number.MAX_SAFE_INTEGER;
  if (aTs !== bTs) return aTs - bTs;

  const aCreated = Number(a?.createdAt) || 0;
  const bCreated = Number(b?.createdAt) || 0;
  if (aCreated !== bCreated) return aCreated - bCreated;

  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

/**
 * Deterministically resolves custom slug collisions across all live boards.
 * - A slug that shadows another live board's immutable ID is always cleared.
 * - When multiple boards claim the same slug (case-insensitive), the earliest
 *   established owner (slugUpdatedAt asc, createdAt asc, id asc) keeps it;
 *   other boards fall back to their immutable ID (`slug: ""`) with a strictly
 *   higher `slugUpdatedAt` so all devices converge cleanly.
 */
export function resolveSlugCollisions(boards) {
  const list = Array.isArray(boards) ? boards.filter(Boolean) : [];
  const liveIdsLower = new Set(
    list.map((b) => String(b.id || "").toLowerCase()).filter(Boolean)
  );
  const sorted = [...list].sort(compareSlugOwnerPriority);
  const claimedByLower = new Map(); // lowerSlug -> { id, ts }
  const results = new Map();

  for (const item of sorted) {
    const id = String(item.id || "");
    const clean = typeof item.slug === "string" ? item.slug.trim() : "";
    const itemTs = Number(item.slugUpdatedAt) || 0;

    if (!clean) {
      results.set(id, { slug: "", cleared: false, nextSlugUpdatedAt: itemTs });
      continue;
    }

    const lower = clean.toLowerCase();
    const shadowsOtherId =
      liveIdsLower.has(lower) && lower !== id.toLowerCase();
    const existingOwner = claimedByLower.get(lower);

    if (shadowsOtherId || existingOwner) {
      const winnerTs = existingOwner?.ts || 0;
      const nextTs = Math.max(itemTs, winnerTs, 1) + 1;
      results.set(id, {
        slug: "",
        cleared: true,
        nextSlugUpdatedAt: nextTs,
      });
    } else {
      claimedByLower.set(lower, { id, ts: itemTs });
      results.set(id, {
        slug: clean,
        cleared: false,
        nextSlugUpdatedAt: itemTs,
      });
    }
  }

  return results;
}

export function findBoardByRef(boards, rawRef) {
  const ref = safeDecodeRef(rawRef).trim();
  if (!ref || !Array.isArray(boards)) return null;

  const byId = boards.find((b) => b && b.id === ref);
  if (byId) return byId;

  const lower = ref.toLowerCase();
  const slugMatches = boards.filter(
    (b) => b && typeof b.slug === "string" && b.slug && b.slug.toLowerCase() === lower
  );
  if (slugMatches.length === 0) return null;
  if (slugMatches.length === 1) return slugMatches[0];
  slugMatches.sort(compareSlugOwnerPriority);
  return slugMatches[0];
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

export function getBoardPath(boardOrId, allBoards = null) {
  if (!boardOrId) return "/";
  if (typeof boardOrId === "string") {
    return `/board/${encodeURIComponent(boardOrId)}`;
  }
  const slug = typeof boardOrId.slug === "string" ? boardOrId.slug.trim() : "";
  if (slug && (!Array.isArray(allBoards) || !isSlugTaken(allBoards, slug, boardOrId.id))) {
    return `/board/${encodeURIComponent(slug)}`;
  }
  return boardOrId.id ? `/board/${encodeURIComponent(boardOrId.id)}` : "/";
}
