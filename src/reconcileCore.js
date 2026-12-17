/**
 * Pure conflict-free reconciliation, delta extraction, trash retention,
 * and version-snapshot retention helpers for multi-device sync.
 */

export const DEFAULT_TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const DEFAULT_AUTO_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_MAX_AUTO_SNAPSHOTS = 20;

/**
 * Commutative deterministic winner between two versions of the same Excalidraw element.
 * Both devices running `pickWinningElement(a, b)` and `pickWinningElement(b, a)`
 * always converge to the exact same element.
 */
export function pickWinningElement(a, b) {
  if (!a) return b;
  if (!b) return a;

  const verA = Number(a.version) || 0;
  const verB = Number(b.version) || 0;
  if (verA !== verB) {
    return verA > verB ? a : b;
  }

  const nonceA = Number(a.versionNonce) || 0;
  const nonceB = Number(b.versionNonce) || 0;
  if (nonceA !== nonceB) {
    // Lower versionNonce wins deterministically (matches Excalidraw's tie-breaker direction)
    return nonceA < nonceB ? a : b;
  }

  const updA = Number(a.updated) || 0;
  const updB = Number(b.updated) || 0;
  if (updA !== updB) {
    return updA > updB ? a : b;
  }

  if (Boolean(a.isDeleted) !== Boolean(b.isDeleted)) {
    return a.isDeleted ? a : b;
  }

  return a;
}

/**
 * Reconciles `localElements` and `remoteElements` at the element level.
 *
 * Options:
 * - `protectedIds`: Set<string> of element IDs actively being dragged/resized/edited
 *   right now in the live canvas; local versions win temporarily so user input never jumps.
 *
 * Returns `{ elements, changedFromLocal, appliedRemoteIds }`.
 */
export function reconcileElements(
  localElements,
  remoteElements,
  { protectedIds = null } = {}
) {
  const localList = Array.isArray(localElements) ? localElements.filter(Boolean) : [];
  const remoteList = Array.isArray(remoteElements) ? remoteElements.filter(Boolean) : [];

  if (remoteList.length === 0) {
    return {
      elements: localList,
      changedFromLocal: false,
      appliedRemoteIds: [],
    };
  }
  if (localList.length === 0) {
    return {
      elements: remoteList.slice(),
      changedFromLocal: remoteList.length > 0,
      appliedRemoteIds: remoteList.map((el) => el.id),
    };
  }

  const remoteById = new Map();
  for (const el of remoteList) {
    if (!el?.id) continue;
    const prev = remoteById.get(el.id);
    remoteById.set(el.id, prev ? pickWinningElement(prev, el) : el);
  }

  const merged = [];
  const seen = new Set();
  const appliedRemoteIds = [];
  let changedFromLocal = false;

  for (const localEl of localList) {
    if (!localEl?.id) continue;
    seen.add(localEl.id);
    const remoteEl = remoteById.get(localEl.id);
    if (!remoteEl) {
      merged.push(localEl);
      continue;
    }

    if (protectedIds && protectedIds.has(localEl.id)) {
      merged.push(localEl);
      continue;
    }

    const winner = pickWinningElement(localEl, remoteEl);
    if (winner === remoteEl && !areElementVersionsEqual(localEl, remoteEl)) {
      merged.push(remoteEl);
      appliedRemoteIds.push(remoteEl.id);
      changedFromLocal = true;
    } else {
      merged.push(localEl);
    }
  }

  for (const remoteEl of remoteList) {
    if (!remoteEl?.id || seen.has(remoteEl.id)) continue;
    seen.add(remoteEl.id);
    const winningRemote = remoteById.get(remoteEl.id);
    merged.push(winningRemote);
    appliedRemoteIds.push(winningRemote.id);
    changedFromLocal = true;
  }

  // If every element carries Excalidraw fractional `index` strings, sort deterministically by `index`.
  // Otherwise preserve stable local+remote insertion order.
  if (merged.length > 1 && merged.every((el) => typeof el.index === "string" && el.index.length > 0)) {
    merged.sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : a.id.localeCompare(b.id)));
  }

  return {
    elements: merged,
    changedFromLocal,
    appliedRemoteIds,
  };
}

export function areElementVersionsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    (Number(a.version) || 0) === (Number(b.version) || 0) &&
    (Number(a.versionNonce) || 0) === (Number(b.versionNonce) || 0) &&
    Boolean(a.isDeleted) === Boolean(b.isDeleted)
  );
}

/**
 * Extracts only the elements that changed compared to a watermark map
 * (`{ [elementId]: { version, versionNonce, isDeleted } }`).
 */
export function diffElementsForPush(elements, syncedWatermark = {}) {
  const list = Array.isArray(elements) ? elements : [];
  const changed = [];
  for (const el of list) {
    if (!el?.id) continue;
    const prev = syncedWatermark?.[el.id];
    const ver = Number(el.version) || 0;
    const nonce = Number(el.versionNonce) || 0;
    const deleted = Boolean(el.isDeleted);
    if (
      !prev ||
      ver !== (Number(prev.version) || 0) ||
      nonce !== (Number(prev.versionNonce) || 0) ||
      deleted !== Boolean(prev.isDeleted)
    ) {
      changed.push(el);
    }
  }
  return changed;
}

/**
 * Builds a compact element-version watermark object for persistence / incremental diffing.
 */
export function buildElementWatermark(elements) {
  const out = {};
  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el?.id) continue;
    out[el.id] = {
      version: Number(el.version) || 0,
      versionNonce: Number(el.versionNonce) || 0,
      isDeleted: Boolean(el.isDeleted),
    };
  }
  return out;
}

/**
 * Computes a deterministic signature of visible/live elements so we avoid creating
 * duplicate snapshots when nothing meaningful changed.
 */
export function computeElementsSignature(elements) {
  const live = (Array.isArray(elements) ? elements : [])
    .filter((el) => el && !el.isDeleted)
    .map((el) => `${el.id}:${el.version || 0}:${el.versionNonce || 0}`)
    .sort();
  return `${live.length}|${live.join(",")}`;
}

/**
 * Field-level LWW merge for board metadata (title, slug, folder, trash status, timestamps)
 * plus permanent-delete tombstone resolution.
 */
export function mergeBoardMeta(localMeta, remoteMeta, localTomb = null, remoteTomb = null) {
  const localDeletedAt = !localMeta && localTomb ? Number(localTomb.deletedAt) || 0 : 0;
  const remoteDeletedAt = !remoteMeta && remoteTomb ? Number(remoteTomb.deletedAt) || 0 : 0;

  const getActivityTs = (m) => {
    if (!m) return 0;
    return Math.max(
      Number(m.contentUpdatedAt ?? m.updatedAt ?? 0) || 0,
      Number(m.titleUpdatedAt ?? 0) || 0,
      Number(m.folderUpdatedAt ?? 0) || 0,
      Number(m.slugUpdatedAt ?? 0) || 0,
      Number(m.trashUpdatedAt ?? 0) || 0
    );
  };

  const localTs = getActivityTs(localMeta);
  const remoteTs = getActivityTs(remoteMeta);
  const maxTomb = Math.max(localDeletedAt, remoteDeletedAt);

  if (maxTomb > 0 && maxTomb >= Math.max(localTs, remoteTs)) {
    return {
      deleted: true,
      deletedAt: maxTomb,
      meta: null,
    };
  }

  if (!localMeta && !remoteMeta) {
    return { deleted: false, deletedAt: 0, meta: null };
  }
  if (!localMeta) {
    return { deleted: false, deletedAt: 0, meta: { ...remoteMeta } };
  }
  if (!remoteMeta) {
    return { deleted: false, deletedAt: 0, meta: { ...localMeta } };
  }

  const pickField = (localVal, localFieldTs, remoteVal, remoteFieldTs) => {
    if (remoteFieldTs > localFieldTs) return { val: remoteVal, ts: remoteFieldTs };
    if (localFieldTs > remoteFieldTs) return { val: localVal, ts: localFieldTs };
    // Deterministic tie-breaker when timestamps equal
    const lStr = String(localVal ?? "");
    const rStr = String(remoteVal ?? "");
    return rStr > lStr ? { val: remoteVal, ts: remoteFieldTs } : { val: localVal, ts: localFieldTs };
  };

  const lTitleTs = Number(localMeta.titleUpdatedAt ?? localMeta.updatedAt ?? 0) || 0;
  const rTitleTs = Number(remoteMeta.titleUpdatedAt ?? remoteMeta.updatedAt ?? 0) || 0;
  const titlePick = pickField(localMeta.title || "Untitled", lTitleTs, remoteMeta.title || "Untitled", rTitleTs);

  const lSlugTs = Number(localMeta.slugUpdatedAt ?? (localMeta.slug ? localMeta.updatedAt : 0)) || 0;
  const rSlugTs = Number(remoteMeta.slugUpdatedAt ?? (remoteMeta.slug ? remoteMeta.updatedAt : 0)) || 0;
  const slugPick = pickField(localMeta.slug || "", lSlugTs, remoteMeta.slug || "", rSlugTs);

  const lFolderTs = Number(localMeta.folderUpdatedAt ?? (localMeta.folderId ? localMeta.updatedAt : 0)) || 0;
  const rFolderTs = Number(remoteMeta.folderUpdatedAt ?? (remoteMeta.folderId ? remoteMeta.updatedAt : 0)) || 0;
  const folderPick = pickField(localMeta.folderId || null, lFolderTs, remoteMeta.folderId || null, rFolderTs);

  const lTrashTs = Number(localMeta.trashUpdatedAt ?? (localMeta.trashedAt ? localMeta.trashedAt : 0)) || 0;
  const rTrashTs = Number(remoteMeta.trashUpdatedAt ?? (remoteMeta.trashedAt ? remoteMeta.trashedAt : 0)) || 0;
  let trashedAt = null;
  let trashUpdatedAt = Math.max(lTrashTs, rTrashTs);
  if (rTrashTs > lTrashTs) {
    trashedAt = remoteMeta.trashedAt || null;
  } else if (lTrashTs > rTrashTs) {
    trashedAt = localMeta.trashedAt || null;
  } else {
    trashedAt = localMeta.trashedAt || remoteMeta.trashedAt || null;
  }

  const contentUpdatedAt = Math.max(
    Number(localMeta.contentUpdatedAt ?? localMeta.updatedAt ?? 0) || 0,
    Number(remoteMeta.contentUpdatedAt ?? remoteMeta.updatedAt ?? 0) || 0
  );
  const createdAt =
    Math.min(
      ...[localMeta.createdAt, remoteMeta.createdAt].filter((n) => Number.isFinite(n) && n > 0)
    ) || contentUpdatedAt || Date.now();

  const merged = {
    id: localMeta.id || remoteMeta.id,
    title: titlePick.val,
    createdAt,
    updatedAt: contentUpdatedAt || createdAt,
    contentUpdatedAt: contentUpdatedAt || createdAt,
    titleUpdatedAt: titlePick.ts || createdAt,
  };

  if (slugPick.val) merged.slug = slugPick.val;
  if (slugPick.ts > 0) merged.slugUpdatedAt = slugPick.ts;
  if (folderPick.val) merged.folderId = folderPick.val;
  if (folderPick.ts > 0) merged.folderUpdatedAt = folderPick.ts;
  if (trashedAt) merged.trashedAt = trashedAt;
  if (trashUpdatedAt > 0) merged.trashUpdatedAt = trashUpdatedAt;

  return { deleted: false, deletedAt: 0, meta: merged };
}

/**
 * Checks if a soft-deleted (trashed) board has exceeded the retention period (default 30 days).
 */
export function isTrashExpired(meta, now = Date.now(), retentionMs = DEFAULT_TRASH_RETENTION_MS) {
  const trashedAt = Number(meta?.trashedAt) || 0;
  if (!trashedAt) return false;
  return now - trashedAt >= retentionMs;
}

/**
 * Determines whether a new automatic version snapshot should be created.
 */
export function shouldCreateAutoSnapshot({
  currentSignature,
  latestSnapshot,
  now = Date.now(),
  minIntervalMs = DEFAULT_AUTO_SNAPSHOT_INTERVAL_MS,
  force = false,
}) {
  if (!currentSignature || currentSignature.startsWith("0|")) {
    return false;
  }
  if (!latestSnapshot) {
    return true;
  }
  if (latestSnapshot.signature === currentSignature) {
    return false;
  }
  if (force) {
    return true;
  }
  return now - (Number(latestSnapshot.createdAt) || 0) >= minIntervalMs;
}

/**
 * Keeps all manual (pinned/named) snapshots plus the newest `maxAuto` automatic snapshots.
 * Returns `{ kept, prunedIds }`.
 */
export function pruneSnapshots(snapshots, maxAuto = DEFAULT_MAX_AUTO_SNAPSHOTS) {
  const sorted = [...(Array.isArray(snapshots) ? snapshots : [])].sort(
    (a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
  );
  const kept = [];
  const prunedIds = [];
  let autoCount = 0;
  for (const snap of sorted) {
    if (snap.manual) {
      kept.push(snap);
      continue;
    }
    if (autoCount < maxAuto) {
      kept.push(snap);
      autoCount += 1;
    } else {
      prunedIds.push(snap.id);
    }
  }
  return { kept, prunedIds };
}

/**
 * Builds the new elements array when restoring a historical snapshot so that
 * element-level reconciliation propagates the restoration cleanly to all synced devices:
 *  - Every element present in the snapshot gets `version = max(snap.version, cur.version) + 1`
 *  - Any element currently alive that was absent from the snapshot becomes a tombstone
 *    (`isDeleted: true`) with `version = cur.version + 1`
 */
export function buildRestoredElements(currentElements, snapshotElements, now = Date.now()) {
  const curById = new Map();
  for (const el of Array.isArray(currentElements) ? currentElements : []) {
    if (el?.id) curById.set(el.id, el);
  }

  const nextNonce = () => Math.floor(Math.random() * 2147483647);
  const snapIds = new Set();
  const result = [];

  for (const rawSnap of Array.isArray(snapshotElements) ? snapshotElements : []) {
    if (!rawSnap?.id) continue;
    snapIds.add(rawSnap.id);
    const cur = curById.get(rawSnap.id);
    const baseVer = Math.max(Number(rawSnap.version) || 0, Number(cur?.version) || 0);
    result.push({
      ...rawSnap,
      isDeleted: Boolean(rawSnap.isDeleted),
      version: baseVer + 1,
      versionNonce: nextNonce(),
      updated: now,
    });
  }

  for (const cur of curById.values()) {
    if (snapIds.has(cur.id)) continue;
    if (cur.isDeleted) {
      result.push(cur);
    } else {
      result.push({
        ...cur,
        isDeleted: true,
        version: (Number(cur.version) || 0) + 1,
        versionNonce: nextNonce(),
        updated: now,
      });
    }
  }

  return result;
}


/** File ids referenced by live image elements. */
export function collectImageFileIds(elements) {
  const ids = new Set();
  for (const el of Array.isArray(elements) ? elements : []) {
    if (el && !el.isDeleted && el.type === "image" && el.fileId) ids.add(el.fileId);
  }
  return [...ids];
}

/** Keeps only well-formed `{ fileId: blobHash }` entries. */
export function sanitizeFileRefs(fileRefs) {
  const out = {};
  if (!fileRefs || typeof fileRefs !== "object") return out;
  for (const [fileId, hash] of Object.entries(fileRefs)) {
    if (fileId && typeof hash === "string" && hash) out[fileId] = hash;
  }
  return out;
}

/**
 * `{ fileId: blobHash }` for images a snapshot needs that this device lacks and
 * whose blob the snapshot recorded.
 */
export function missingSnapshotFileRefs(elements, fileRefs, haveFiles) {
  const refs = sanitizeFileRefs(fileRefs);
  const missing = {};
  for (const fileId of collectImageFileIds(elements)) {
    if (haveFiles?.[fileId]) continue;
    if (refs[fileId]) missing[fileId] = refs[fileId];
  }
  return missing;
}
