/**
 * Pure helpers for homepage board filtering, selection pruning, and batch-action
 * target resolution so boards that leave the current view are always deselected
 * and excluded from destructive/batch operations.
 */

export function isBoardVisibleInScope(board, folders, scope) {
  if (!board) return false;
  const activeFolder = scope?.activeFolder ?? "all";
  const q = String(scope?.query || "").trim().toLowerCase();
  const isTrashed = Boolean(board.trashedAt);

  if (activeFolder === "trash") {
    if (!isTrashed) return false;
    if (q) {
      return (board.title || "").toLowerCase().includes(q);
    }
    return true;
  }

  if (isTrashed) return false;

  if (q) {
    return (board.title || "").toLowerCase().includes(q);
  }
  if (activeFolder === "all") return true;

  const folderIds = new Set(
    (Array.isArray(folders) ? folders : []).map((f) => f.id)
  );
  if (activeFolder === "unfiled") {
    return !board.folderId || !folderIds.has(board.folderId);
  }
  return board.folderId === activeFolder;
}

export function filterVisibleBoards(boards, folders, activeFolder, query = "") {
  const list = Array.isArray(boards) ? boards : [];
  const scope = { activeFolder, query };
  return list.filter((b) => isBoardVisibleInScope(b, folders, scope));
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

export function formatTrashBoardsConfirm(targetBoards, isZh) {
  const list = Array.isArray(targetBoards) ? targetBoards : [];
  if (list.length === 0) return null;

  const titleOf = (b) => b?.title || (isZh ? "未命名画板" : "Untitled");

  if (list.length === 1) {
    const t = titleOf(list[0]);
    return isZh
      ? `确定将画板「${t}」移入回收站吗？30 天内可随时还原。`
      : `Move "${t}" to Trash? You can restore it within 30 days.`;
  }

  const shown = list.slice(0, MAX_CONFIRM_TITLES).map((b) => `· ${titleOf(b)}`);
  const remaining = list.length - shown.length;
  if (remaining > 0) {
    shown.push(
      isZh ? `…以及其余 ${remaining} 个画板` : `…and ${remaining} more`
    );
  }

  const header = isZh
    ? `确定将选中的 ${list.length} 个画板移入回收站吗？30 天内可随时还原。`
    : `Move ${list.length} selected boards to Trash? You can restore them within 30 days.`;
  return `${header}\n\n${shown.join("\n")}`;
}

/**
 * Coordinates scoped board deletion across confirmation and atomic storage delete.
 * If another tab or sync moves/renames a target while the confirmation dialog is open,
 * the atomic `deleteInScope` transaction refuses to delete stale targets (`stale: true`),
 * and this loop refreshes and re-confirms with the updated visible target list
 * (or cancels cleanly if none remain).
 */
export async function executeScopedBoardDelete({
  candidateIds,
  scope,
  isZh = true,
  confirmFn,
  formatConfirmFn = formatDeleteBoardsConfirm,
  loadSnapshot,
  deleteInScope,
  onSnapshot,
  maxAttempts = 3,
}) {
  let pendingIds = Array.from(new Set((candidateIds || []).filter(Boolean)));
  if (pendingIds.length === 0) {
    return { deletedIds: [], cancelled: false, staleAborted: false };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { boards, folders } = await loadSnapshot();
    const visible = filterVisibleBoards(
      boards,
      folders,
      scope?.activeFolder ?? "all",
      scope?.query ?? ""
    );
    const targets = resolveVisibleTargets(pendingIds, visible);
    onSnapshot?.({ boards, folders, visible, targets });

    if (targets.length === 0) {
      return { deletedIds: [], cancelled: false, staleAborted: attempt > 0 };
    }

    const msg = formatConfirmFn(targets, isZh);
    if (!msg || !confirmFn(msg)) {
      return { deletedIds: [], cancelled: true, staleAborted: false };
    }

    const targetIds = targets.map((b) => b.id);
    const res = await deleteInScope(targetIds, {
      activeFolder: scope?.activeFolder ?? "all",
      query: scope?.query ?? "",
      requireAllMatch: true,
    });

    if (res?.stale) {
      pendingIds = targetIds;
      continue;
    }

    const deletedIds = Array.isArray(res?.deletedIds) ? res.deletedIds : [];
    return { deletedIds, cancelled: false, staleAborted: false };
  }

  return { deletedIds: [], cancelled: false, staleAborted: true };
}
