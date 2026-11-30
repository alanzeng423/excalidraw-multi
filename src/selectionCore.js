/**
 * Pure helpers for homepage board filtering, selection pruning, and batch-action
 * target resolution so boards that leave the current view are always deselected
 * and excluded from destructive/batch operations.
 */

export function filterVisibleBoards(boards, folders, activeFolder, query = "") {
  const list = Array.isArray(boards) ? boards : [];
  const q = String(query || "").trim().toLowerCase();
  if (q) {
    return list.filter((b) => (b.title || "").toLowerCase().includes(q));
  }
  if (activeFolder === "all") return list;

  const folderIds = new Set((Array.isArray(folders) ? folders : []).map((f) => f.id));
  if (activeFolder === "unfiled") {
    return list.filter((b) => !b.folderId || !folderIds.has(b.folderId));
  }
  return list.filter((b) => b.folderId === activeFolder);
}

/**
 * Intersect a selection Set with the IDs of currently visible boards.
 * Returns the original Set instance unchanged if every selected ID is still visible.
 */
export function pruneSelectionToVisible(selectedIds, visibleBoards) {
  if (!selectedIds || selectedIds.size === 0) return selectedIds;
  const visibleSet = new Set((visibleBoards || []).map((b) => b.id));
  let changed = false;
  for (const id of selectedIds) {
    if (!visibleSet.has(id)) {
      changed = true;
      break;
    }
  }
  if (!changed) return selectedIds;
  const next = new Set();
  for (const id of selectedIds) {
    if (visibleSet.has(id)) next.add(id);
  }
  return next;
}

/**
 * Deduplicate candidate IDs and resolve them strictly against currently visible boards.
 * Any ID not present in `visibleBoards` is dropped.
 */
export function resolveVisibleTargets(ids, visibleBoards) {
  const byId = new Map((visibleBoards || []).map((b) => [b.id, b]));
  const seen = new Set();
  const targets = [];
  for (const id of ids || []) {
    if (!id || seen.has(id)) continue;
    const board = byId.get(id);
    if (!board) continue;
    seen.add(id);
    targets.push(board);
  }
  return targets;
}

const MAX_CONFIRM_TITLES = 6;

/**
 * Build a confirmation prompt listing the actual target board titles to be deleted.
 */
export function formatDeleteBoardsConfirm(targetBoards, isZh) {
  const list = Array.isArray(targetBoards) ? targetBoards : [];
  if (list.length === 0) return null;

  const titleOf = (b) => b?.title || (isZh ? "未命名画板" : "Untitled");

  if (list.length === 1) {
    const t = titleOf(list[0]);
    return isZh
      ? `确定删除画板「${t}」吗？此操作无法撤销。`
      : `Delete "${t}"? This cannot be undone.`;
  }

  const shown = list.slice(0, MAX_CONFIRM_TITLES).map((b) => `· ${titleOf(b)}`);
  const remaining = list.length - shown.length;
  if (remaining > 0) {
    shown.push(
      isZh ? `…以及其余 ${remaining} 个画板` : `…and ${remaining} more`
    );
  }

  const header = isZh
    ? `确定删除选中的 ${list.length} 个画板吗？此操作无法撤销。`
    : `Delete ${list.length} selected boards? This cannot be undone.`;
  return `${header}\n\n${shown.join("\n")}`;
}
