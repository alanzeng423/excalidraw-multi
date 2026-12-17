import { createStore, del, delMany, get, getMany, keys, set } from "idb-keyval";
import { findBoardByRef, isSlugTaken, normalizeBoardSlug } from "./slugCore";
import { isBoardVisibleInScope } from "./selectionCore";
import { extractBoardSearchDoc, SEARCH_INDEX_VERSION } from "./searchCore";
import { DEVICE_APP_STATE_KEYS } from "./penCore";
import {
  DEFAULT_MAX_AUTO_SNAPSHOTS,
  DEFAULT_TRASH_RETENTION_MS,
  buildRestoredElements,
  computeElementsSignature,
  isTrashExpired,
  pruneSnapshots,
  reconcileElements,
  shouldCreateAutoSnapshot,
} from "./reconcileCore";

const store = createStore("excalidraw-multi", "kv");

export const channel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("excalidraw-multi")
    : null;

const localListeners = new Set();

export function onStorageEvent(fn) {
  localListeners.add(fn);
  return () => localListeners.delete(fn);
}

const metaKey = (id) => `meta:${id}`;
const sceneKey = (id) => `scene:${id}`;
const filesKey = (id) => `files:${id}`;
const tombstoneKey = (id) => `tombstone:${id}`;
const folderKey = (id) => `folder:${id}`;
const folderTombstoneKey = (id) => `folder-tombstone:${id}`;
const snapIndexKey = (boardId) => `snap-index:${boardId}`;
const snapDataKey = (boardId, snapId) => `snap-data:${boardId}:${snapId}`;
const searchIndexKey = (boardId) => `search-index:${boardId}`;
const LIBRARY_KEY = "library:items";
const SYNC_CREDS_KEY = "sync:credentials";
const SYNC_WATERMARKS_KEY = "sync:watermarks";

export async function loadLibraryData() {
  const saved = await get(LIBRARY_KEY, store);
  if (!saved || !Array.isArray(saved.libraryItems)) {
    return { libraryItems: [], updatedAt: 0 };
  }
  return {
    libraryItems: saved.libraryItems,
    updatedAt: Number(saved.updatedAt) || 0,
  };
}

export async function saveLibraryData(libraryItems, updatedAt = Date.now()) {
  const record = {
    libraryItems: Array.isArray(libraryItems) ? libraryItems : [],
    updatedAt,
  };
  await set(LIBRARY_KEY, record, store);
  notify("library");
  return record;
}

export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 10);
}

export async function listAllBoardMetas() {
  const metaKeys = (await keys(store)).filter(
    (k) => typeof k === "string" && k.startsWith("meta:")
  );
  return (await getMany(metaKeys, store))
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function listBoards() {
  const all = await listAllBoardMetas();
  return all.filter((b) => !b.trashedAt);
}

export async function listTrashedBoards() {
  const all = await listAllBoardMetas();
  return all
    .filter((b) => Boolean(b.trashedAt))
    .sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
}

export async function listTombstones() {
  const tKeys = (await keys(store)).filter(
    (k) => typeof k === "string" && k.startsWith("tombstone:")
  );
  return (await getMany(tKeys, store)).filter(Boolean);
}

export async function listFolders() {
  const fKeys = (await keys(store)).filter(
    (k) => typeof k === "string" && k.startsWith("folder:")
  );
  return (await getMany(fKeys, store))
    .filter(Boolean)
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-CN") || a.createdAt - b.createdAt);
}

export async function listFolderTombstones() {
  const tKeys = (await keys(store)).filter(
    (k) => typeof k === "string" && k.startsWith("folder-tombstone:")
  );
  return (await getMany(tKeys, store)).filter(Boolean);
}

export async function createFolder(name, parentId = null, id = newId()) {
  const cleanName = (name || "").trim() || "未命名文件夹";
  const now = Date.now();
  const folder = {
    id,
    name: cleanName,
    parentId: parentId || null,
    createdAt: now,
    updatedAt: now,
  };
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(folder, folderKey(id));
        objectStore.delete(folderTombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
  return folder;
}

export function renameFolder(id, name) {
  const cleanName = (name || "").trim();
  if (!cleanName) return Promise.resolve(false);
  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        const req = objectStore.get(folderKey(id));
        req.onsuccess = () => {
          if (!req.result) return resolve(false);
          objectStore.put(
            { ...req.result, name: cleanName, updatedAt: Date.now() },
            folderKey(id)
          );
          resolve(true);
          notify("list");
        };
        req.onerror = () => reject(req.error);
      })
  );
}

export async function deleteFolder(id) {
  const [folders, boards] = await Promise.all([listFolders(), listBoards()]);
  const target = folders.find((f) => f.id === id);
  if (!target) return false;
  const fallbackParentId = target.parentId || null;
  const now = Date.now();

  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.delete(folderKey(id));
        objectStore.put({ id, deletedAt: now }, folderTombstoneKey(id));

        // Promote child folders & boards to parent folder so nothing is lost
        for (const f of folders) {
          if (f.parentId === id) {
            objectStore.put(
              { ...f, parentId: fallbackParentId, updatedAt: now },
              folderKey(f.id)
            );
          }
        }
        for (const b of boards) {
          if (b.folderId === id) {
            const contentUpdatedAt = b.contentUpdatedAt ?? b.updatedAt ?? b.createdAt ?? now;
            const titleUpdatedAt = b.titleUpdatedAt ?? b.updatedAt ?? b.createdAt ?? now;
            objectStore.put(
              {
                ...b,
                folderId: fallbackParentId,
                contentUpdatedAt,
                titleUpdatedAt,
                folderUpdatedAt: now,
              },
              metaKey(b.id)
            );
          }
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
  return true;
}

export async function upsertFolderFromRemote(folder) {
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(folder, folderKey(folder.id));
        objectStore.delete(folderTombstoneKey(folder.id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
}

export async function deleteFolderFromRemote(id, deletedAt) {
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.delete(folderKey(id));
        objectStore.put({ id, deletedAt }, folderTombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
}

export function moveBoard(id, folderId = null) {
  return moveBoards([id], folderId).then((count) => count > 0);
}

export function moveBoards(ids, folderId = null) {
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
  if (uniqueIds.length === 0) return Promise.resolve(0);
  const nextFolderId = folderId || null;
  const now = Date.now();
  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        let changed = 0;
        for (const id of uniqueIds) {
          const req = objectStore.get(metaKey(id));
          req.onsuccess = () => {
            if (!req.result) return;
            if ((req.result.folderId || null) === nextFolderId) return;
            const contentUpdatedAt =
              req.result.contentUpdatedAt ?? req.result.updatedAt ?? req.result.createdAt ?? now;
            const titleUpdatedAt =
              req.result.titleUpdatedAt ?? req.result.updatedAt ?? req.result.createdAt ?? now;
            objectStore.put(
              {
                ...req.result,
                folderId: nextFolderId,
                contentUpdatedAt,
                titleUpdatedAt,
                folderUpdatedAt: now,
              },
              metaKey(id)
            );
            changed += 1;
          };
        }
        objectStore.transaction.oncomplete = () => {
          if (changed > 0) notify("list");
          resolve(changed);
        };
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
}

export async function deleteBoards(ids, scope = null) {
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
  const hasScope = Boolean(scope && typeof scope === "object");
  if (uniqueIds.length === 0) {
    return hasScope ? { deletedIds: [], skippedIds: [], stale: false } : 0;
  }
  const deletedAt = Date.now();
  const result = await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        let txResult = { deletedIds: [], skippedIds: [], stale: false };

        const commitDeletes = (targetIds, skippedIds = [], stale = false) => {
          txResult = { deletedIds: targetIds, skippedIds, stale };
          if (stale) return;
          for (const id of targetIds) {
            objectStore.delete(metaKey(id));
            objectStore.delete(sceneKey(id));
            objectStore.delete(filesKey(id));
            objectStore.delete(snapIndexKey(id));
            objectStore.delete(searchIndexKey(id));
            objectStore.put({ id, deletedAt }, tombstoneKey(id));
          }
        };

        if (!hasScope) {
          commitDeletes(uniqueIds, [], false);
        } else {
          const needFolders =
            !String(scope.query || "").trim() && scope.activeFolder === "unfiled";

          const verifyAndDelete = (folders) => {
            const metas = new Map();
            let pending = uniqueIds.length;
            for (const id of uniqueIds) {
              const req = objectStore.get(metaKey(id));
              req.onsuccess = () => {
                metas.set(id, req.result || null);
                pending -= 1;
                if (pending === 0) {
                  const matchedIds = [];
                  const skippedIds = [];
                  for (const cid of uniqueIds) {
                    const meta = metas.get(cid);
                    if (meta && isBoardVisibleInScope(meta, folders, scope)) {
                      matchedIds.push(cid);
                    } else {
                      skippedIds.push(cid);
                    }
                  }
                  if (scope.requireAllMatch && skippedIds.length > 0) {
                    commitDeletes([], skippedIds, true);
                  } else {
                    commitDeletes(matchedIds, skippedIds, false);
                  }
                }
              };
              req.onerror = () => reject(req.error);
            }
          };

          if (needFolders && typeof IDBKeyRange !== "undefined") {
            const folders = [];
            const cursorReq = objectStore.openCursor(
              IDBKeyRange.bound("folder:", "folder:\uffff")
            );
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor) {
                if (cursor.value) folders.push(cursor.value);
                cursor.continue();
              } else {
                verifyAndDelete(folders);
              }
            };
            cursorReq.onerror = () => reject(cursorReq.error);
          } else {
            verifyAndDelete([]);
          }
        }

        objectStore.transaction.oncomplete = () => resolve(txResult);
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  if (result.deletedIds.length > 0) {
    cleanupOrphanSnapshotData(result.deletedIds).catch(() => {});
    for (const id of result.deletedIds) notify("deleted", id);
    notify("list");
  }
  return hasScope ? result : result.deletedIds.length;
}

async function cleanupOrphanSnapshotData(boardIds) {
  if (!Array.isArray(boardIds) || boardIds.length === 0) return;
  const prefixes = boardIds.map((id) => `snap-data:${id}:`);
  const allKeys = await keys(store);
  const toDel = allKeys.filter(
    (k) => typeof k === "string" && prefixes.some((p) => k.startsWith(p))
  );
  if (toDel.length > 0) {
    await delMany(toDel, store);
  }
}

export async function trashBoards(ids, scope = null) {
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
  const hasScope = Boolean(scope && typeof scope === "object");
  if (uniqueIds.length === 0) {
    return hasScope ? { deletedIds: [], skippedIds: [], stale: false } : 0;
  }
  const now = Date.now();
  const result = await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        let txResult = { deletedIds: [], skippedIds: [], stale: false };

        const commitTrash = (targetIds, skippedIds = [], stale = false, metas = null) => {
          txResult = { deletedIds: targetIds, skippedIds, stale };
          if (stale) return;
          for (const id of targetIds) {
            const applyTrash = (meta) => {
              if (!meta || meta.trashedAt) return;
              const contentUpdatedAt =
                meta.contentUpdatedAt ?? meta.updatedAt ?? meta.createdAt ?? now;
              const titleUpdatedAt =
                meta.titleUpdatedAt ?? meta.updatedAt ?? meta.createdAt ?? now;
              objectStore.put(
                {
                  ...meta,
                  contentUpdatedAt,
                  titleUpdatedAt,
                  trashedAt: now,
                  trashUpdatedAt: now,
                },
                metaKey(id)
              );
            };
            if (metas) {
              applyTrash(metas.get(id));
            } else {
              const req = objectStore.get(metaKey(id));
              req.onsuccess = () => applyTrash(req.result);
            }
          }
        };

        if (!hasScope) {
          commitTrash(uniqueIds, [], false, null);
        } else {
          const needFolders =
            !String(scope.query || "").trim() && scope.activeFolder === "unfiled";

          const verifyAndTrash = (folders) => {
            const metas = new Map();
            let pending = uniqueIds.length;
            for (const id of uniqueIds) {
              const req = objectStore.get(metaKey(id));
              req.onsuccess = () => {
                metas.set(id, req.result || null);
                pending -= 1;
                if (pending === 0) {
                  const matchedIds = [];
                  const skippedIds = [];
                  for (const cid of uniqueIds) {
                    const meta = metas.get(cid);
                    if (meta && isBoardVisibleInScope(meta, folders, scope)) {
                      matchedIds.push(cid);
                    } else {
                      skippedIds.push(cid);
                    }
                  }
                  if (scope.requireAllMatch && skippedIds.length > 0) {
                    commitTrash([], skippedIds, true, metas);
                  } else {
                    commitTrash(matchedIds, skippedIds, false, metas);
                  }
                }
              };
              req.onerror = () => reject(req.error);
            }
          };

          if (needFolders && typeof IDBKeyRange !== "undefined") {
            const folders = [];
            const cursorReq = objectStore.openCursor(
              IDBKeyRange.bound("folder:", "folder:\uffff")
            );
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor) {
                if (cursor.value) folders.push(cursor.value);
                cursor.continue();
              } else {
                verifyAndTrash(folders);
              }
            };
            cursorReq.onerror = () => reject(cursorReq.error);
          } else {
            verifyAndTrash([]);
          }
        }

        objectStore.transaction.oncomplete = () => resolve(txResult);
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );

  if (result.deletedIds.length > 0) {
    for (const id of result.deletedIds) notify("trashed", id);
    notify("list");
  }
  return hasScope ? result : result.deletedIds.length;
}

export function trashBoard(id) {
  return trashBoards([id]).then((count) => count > 0);
}

export async function restoreBoards(ids) {
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
  if (uniqueIds.length === 0) return 0;
  const now = Date.now();
  const count = await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        let restored = 0;
        for (const id of uniqueIds) {
          const req = objectStore.get(metaKey(id));
          req.onsuccess = () => {
            if (!req.result || !req.result.trashedAt) return;
            const next = { ...req.result, trashUpdatedAt: now };
            delete next.trashedAt;
            objectStore.put(next, metaKey(id));
            restored += 1;
          };
        }
        objectStore.transaction.oncomplete = () => resolve(restored);
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  if (count > 0) {
    for (const id of uniqueIds) notify("restored", id);
    notify("list");
  }
  return count;
}

export function restoreBoard(id) {
  return restoreBoards([id]).then((count) => count > 0);
}

export async function emptyTrash() {
  const trashed = await listTrashedBoards();
  if (trashed.length === 0) return 0;
  return deleteBoards(trashed.map((b) => b.id));
}

export async function purgeExpiredTrash(retentionMs = DEFAULT_TRASH_RETENTION_MS) {
  const trashed = await listTrashedBoards();
  const now = Date.now();
  const expiredIds = trashed
    .filter((b) => isTrashExpired(b, now, retentionMs))
    .map((b) => b.id);
  if (expiredIds.length === 0) return 0;
  return deleteBoards(expiredIds);
}

export const getBoardMeta = (id) => get(metaKey(id), store);

export async function resolveBoardByRef(ref) {
  if (!ref) return null;
  const direct = await get(metaKey(ref), store);
  if (direct) return direct;
  const boards = await listBoards();
  return findBoardByRef(boards, ref);
}

export async function updateBoardSlug(id, rawSlug) {
  const norm = normalizeBoardSlug(rawSlug);
  if (!norm.valid) {
    return { ok: false, error: norm.error || "invalid" };
  }
  const boards = await listBoards();
  if (norm.slug && isSlugTaken(boards, norm.slug, id)) {
    return { ok: false, error: "taken" };
  }

  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        const req = objectStore.get(metaKey(id));
        req.onsuccess = () => {
          if (!req.result) return resolve({ ok: false, error: "not_found" });
          const now = Date.now();
          const contentUpdatedAt =
            req.result.contentUpdatedAt ??
            req.result.updatedAt ??
            req.result.createdAt ??
            now;
          const titleUpdatedAt =
            req.result.titleUpdatedAt ??
            req.result.updatedAt ??
            req.result.createdAt ??
            now;
          const next = {
            ...req.result,
            contentUpdatedAt,
            titleUpdatedAt,
            slugUpdatedAt: now,
          };
          if (norm.slug) {
            next.slug = norm.slug;
          } else {
            delete next.slug;
          }
          objectStore.put(next, metaKey(id));
          resolve({ ok: true, slug: norm.slug, meta: next });
          notify("list", id);
        };
        req.onerror = () => reject(req.error);
      })
  );
}

export async function createBoard(title = "Untitled", id = newId(), folderId = null) {
  const now = Date.now();
  const meta = {
    id,
    title,
    ...(folderId ? { folderId, folderUpdatedAt: now } : {}),
    createdAt: now,
    updatedAt: now,
    contentUpdatedAt: now,
    titleUpdatedAt: now,
  };
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(meta, metaKey(id));
        objectStore.delete(tombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
  return meta;
}

export async function createBoardWithData(
  title,
  scene,
  files,
  id = newId(),
  folderId = null
) {
  const now = Date.now();
  const meta = {
    id,
    title: title || "Untitled",
    ...(folderId ? { folderId, folderUpdatedAt: now } : {}),
    createdAt: now,
    updatedAt: now,
    contentUpdatedAt: now,
    titleUpdatedAt: now,
  };
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(meta, metaKey(id));
        objectStore.delete(tombstoneKey(id));
        if (scene) {
          objectStore.put(scene, sceneKey(id));
          objectStore.put(extractBoardSearchDoc(meta, scene), searchIndexKey(id));
        }
        if (files && Object.keys(files).length > 0) {
          objectStore.put(files, filesKey(id));
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list");
  return meta;
}

export function ensureBoard(id, title = "Untitled") {
  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        const req = objectStore.get(metaKey(id));
        req.onsuccess = () => {
          if (req.result) return resolve(req.result);
          const now = Date.now();
          const meta = {
            id,
            title,
            createdAt: now,
            updatedAt: now,
            contentUpdatedAt: now,
            titleUpdatedAt: now,
          };
          objectStore.put(meta, metaKey(id));
          objectStore.delete(tombstoneKey(id));
          resolve(meta);
          notify("list");
        };
        req.onerror = () => reject(req.error);
      })
  );
}

export function renameBoard(id, title) {
  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        const req = objectStore.get(metaKey(id));
        req.onsuccess = () => {
          if (!req.result) return resolve(false);
          const now = Date.now();
          const contentUpdatedAt =
            req.result.contentUpdatedAt ?? req.result.updatedAt ?? req.result.createdAt ?? now;
          objectStore.put(
            {
              ...req.result,
              title,
              contentUpdatedAt,
              titleUpdatedAt: now,
            },
            metaKey(id)
          );
          resolve(true);
          notify("list", id);
        };
        req.onerror = () => reject(req.error);
      })
  );
}

export async function deleteBoard(id) {
  const deletedAt = Date.now();
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.delete(metaKey(id));
        objectStore.delete(sceneKey(id));
        objectStore.delete(filesKey(id));
        objectStore.delete(snapIndexKey(id));
        objectStore.delete(searchIndexKey(id));
        objectStore.put({ id, deletedAt }, tombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  cleanupOrphanSnapshotData([id]).catch(() => {});
  notify("deleted", id);
}

export async function upsertBoardMetaFromRemote(meta) {
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(meta, metaKey(meta.id));
        objectStore.delete(tombstoneKey(meta.id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list", meta.id);
}

export async function upsertBoardFromRemote(meta, scene, files) {
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(meta, metaKey(meta.id));
        objectStore.delete(tombstoneKey(meta.id));
        if (scene) {
          objectStore.put(scene, sceneKey(meta.id));
          objectStore.put(extractBoardSearchDoc(meta, scene), searchIndexKey(meta.id));
        }
        if (files && Object.keys(files).length > 0) {
          objectStore.put(files, filesKey(meta.id));
        } else {
          objectStore.delete(filesKey(meta.id));
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("list", meta.id);
  notify("saved", meta.id);
}

export async function deleteBoardFromRemote(id, deletedAt) {
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.delete(metaKey(id));
        objectStore.delete(sceneKey(id));
        objectStore.delete(filesKey(id));
        objectStore.delete(snapIndexKey(id));
        objectStore.delete(searchIndexKey(id));
        objectStore.put({ id, deletedAt }, tombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  cleanupOrphanSnapshotData([id]).catch(() => {});
  notify("deleted", id);
  notify("list", id);
}

/**
 * Reconciles incremental remote element updates, optional appState, and newly
 * downloaded binary files into local IndexedDB without overwriting newer local edits.
 */
export async function applyRemoteBoardDelta(
  boardId,
  { remoteElements = [], remoteAppState = null, remoteFiles = null } = {}
) {
  const { scene: localScene, files: localFiles } = await loadBoard(boardId);
  const localElements = Array.isArray(localScene?.elements) ? localScene.elements : [];

  const rec = reconcileElements(localElements, remoteElements);
  const nextAppState = remoteAppState
    ? { ...(localScene?.appState || {}), ...stripAppState(remoteAppState) }
    : localScene?.appState || {};

  let filesChanged = false;
  const mergedFiles = { ...(localFiles || {}) };
  if (remoteFiles && typeof remoteFiles === "object") {
    for (const [fid, fObj] of Object.entries(remoteFiles)) {
      if (fObj && !mergedFiles[fid]) {
        mergedFiles[fid] = fObj;
        filesChanged = true;
      }
    }
  }

  if (!rec.changedFromLocal && !remoteAppState && !filesChanged && localScene) {
    return { changed: false, elements: localElements, files: mergedFiles };
  }

  const nextScene = {
    elements: rec.elements,
    appState: nextAppState,
  };

  const boardMeta = (await get(metaKey(boardId), store)) || { id: boardId };
  const searchDoc = extractBoardSearchDoc(boardMeta, nextScene);

  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(nextScene, sceneKey(boardId));
        objectStore.put(searchDoc, searchIndexKey(boardId));
        if (filesChanged || Object.keys(mergedFiles).length > 0) {
          objectStore.put(mergedFiles, filesKey(boardId));
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );

  notify("remote-sync", boardId);
  notify("list", boardId);
  return {
    changed: true,
    elements: rec.elements,
    appliedRemoteIds: rec.appliedRemoteIds,
    appState: nextAppState,
    files: mergedFiles,
  };
}

// ─── Board Version History Snapshots ─────────────────────────────────────────

export async function listBoardSnapshots(boardId) {
  const list = await get(snapIndexKey(boardId), store);
  if (!Array.isArray(list)) return [];
  return [...list].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

export async function loadBoardSnapshotData(boardId, snapshotId) {
  const data = await get(snapDataKey(boardId, snapshotId), store);
  return data || null;
}

export async function createBoardSnapshot(
  boardId,
  {
    elements = [],
    appState = {},
    label = "",
    manual = false,
    force = false,
    id = null,
    createdAt = Date.now(),
  } = {}
) {
  const list = await listBoardSnapshots(boardId);
  const signature = computeElementsSignature(elements);
  const latest = list[0] || null;

  if (!manual) {
    const ok = shouldCreateAutoSnapshot({
      currentSignature: signature,
      latestSnapshot: latest,
      now: createdAt,
      force,
    });
    if (!ok) {
      return { created: false, snapshot: null, prunedIds: [] };
    }
  }

  const snapId = id || `snap_${createdAt.toString(36)}_${newId().slice(0, 5)}`;
  const liveCount = (Array.isArray(elements) ? elements : []).filter(
    (el) => el && !el.isDeleted
  ).length;

  const snapMeta = {
    id: snapId,
    boardId,
    createdAt,
    label: String(label || "").trim().slice(0, 80),
    manual: Boolean(manual),
    elementCount: liveCount,
    signature,
  };

  const snapPayload = {
    elements: Array.isArray(elements) ? elements : [],
    appState: stripAppState(appState || {}),
  };

  const { kept, prunedIds } = pruneSnapshots(
    [snapMeta, ...list.filter((s) => s.id !== snapId)],
    DEFAULT_MAX_AUTO_SNAPSHOTS
  );

  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(snapPayload, snapDataKey(boardId, snapId));
        objectStore.put(kept, snapIndexKey(boardId));
        for (const pid of prunedIds) {
          objectStore.delete(snapDataKey(boardId, pid));
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );

  notify("snapshots", boardId);
  return { created: true, snapshot: snapMeta, data: snapPayload, prunedIds };
}

export async function upsertBoardSnapshotFromRemote(meta, data) {
  if (!meta?.id || !meta?.boardId || !data) return;
  const list = await listBoardSnapshots(meta.boardId);
  const existing = list.find((s) => s.id === meta.id);
  const nextMeta = {
    id: meta.id,
    boardId: meta.boardId,
    createdAt: Number(meta.createdAt) || Date.now(),
    label: String(meta.label || ""),
    manual: Boolean(meta.manual),
    elementCount: Number(meta.elementCount) || 0,
    signature: meta.signature || computeElementsSignature(data.elements || []),
  };
  const { kept, prunedIds } = pruneSnapshots(
    [nextMeta, ...list.filter((s) => s.id !== meta.id)],
    DEFAULT_MAX_AUTO_SNAPSHOTS
  );

  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(data, snapDataKey(meta.boardId, meta.id));
        objectStore.put(kept, snapIndexKey(meta.boardId));
        for (const pid of prunedIds) {
          objectStore.delete(snapDataKey(meta.boardId, pid));
        }
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );

  if (!existing) notify("snapshots", meta.boardId);
}

export async function deleteBoardSnapshot(boardId, snapshotId) {
  const list = await listBoardSnapshots(boardId);
  const next = list.filter((s) => s.id !== snapshotId);
  if (next.length === list.length) return false;
  await store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        objectStore.put(next, snapIndexKey(boardId));
        objectStore.delete(snapDataKey(boardId, snapshotId));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("snapshots", boardId);
  return true;
}

export async function restoreBoardSnapshot(boardId, snapshotId, backupLabel = "Before restore") {
  const snapData = await loadBoardSnapshotData(boardId, snapshotId);
  if (!snapData) return null;

  const { scene: currentScene, files: currentFiles } = await loadBoard(boardId);
  const currentElements = Array.isArray(currentScene?.elements) ? currentScene.elements : [];

  // Save a safety snapshot of the pre-restore state so restore itself is reversible
  if (currentElements.some((el) => el && !el.isDeleted)) {
    await createBoardSnapshot(boardId, {
      elements: currentElements,
      appState: currentScene?.appState || {},
      label: backupLabel,
      manual: false,
      force: true,
    });
  }

  const now = Date.now();
  const restoredElements = buildRestoredElements(currentElements, snapData.elements || [], now);
  const nextScene = {
    elements: restoredElements,
    appState: {
      ...(currentScene?.appState || {}),
      ...stripAppState(snapData.appState || {}),
    },
  };

  await saveBoard(boardId, nextScene, currentFiles, true);
  notify("remote-sync", boardId);
  return { scene: nextScene, files: currentFiles };
}

// ─── Cloud Sync Local Credentials & Watermarks (IndexedDB, CryptoKey-safe) ───

export async function loadSyncCredentials() {
  return (await get(SYNC_CREDS_KEY, store)) || null;
}

export async function saveSyncCredentials(creds) {
  await set(SYNC_CREDS_KEY, creds, store);
  notify("sync-config");
  return creds;
}

export async function clearSyncCredentials() {
  await del(SYNC_CREDS_KEY, store);
  await del(SYNC_WATERMARKS_KEY, store);
  notify("sync-config");
}

export async function loadSyncWatermarks() {
  const saved = await get(SYNC_WATERMARKS_KEY, store);
  return (
    saved || {
      boards: {},
      uploadedBlobs: {},
      fileHashMap: {},
      entityVersions: {},
    }
  );
}

export async function saveSyncWatermarks(watermarks) {
  await set(SYNC_WATERMARKS_KEY, watermarks, store);
  return watermarks;
}

export async function loadBoard(id) {
  const [scene, files] = await getMany([sceneKey(id), filesKey(id)], store);
  return { scene: scene || null, files: files || {} };
}

export function saveBoard(id, scene, files, touch = true) {
  return store(
    "readwrite",
    (objectStore) =>
      new Promise((resolve, reject) => {
        const req = objectStore.get(metaKey(id));
        req.onsuccess = () => {
          if (!req.result) return resolve(false);
          let nextMeta = req.result;
          if (touch) {
            const now = Date.now();
            const titleUpdatedAt =
              req.result.titleUpdatedAt ?? req.result.updatedAt ?? req.result.createdAt ?? now;
            nextMeta = {
              ...req.result,
              updatedAt: now,
              contentUpdatedAt: now,
              titleUpdatedAt,
            };
            objectStore.put(nextMeta, metaKey(id));
          }
          objectStore.put(scene, sceneKey(id));
          objectStore.put(extractBoardSearchDoc(nextMeta, scene), searchIndexKey(id));
          if (files) {
            objectStore.put(files, filesKey(id));
          }
          resolve(true);
        };
        req.onerror = () => reject(req.error);
      })
  ).then((saved) => {
    if (saved) notify("saved", id);
    return saved;
  });
}

/**
 * Loads full-text search documents for all active (non-trashed) boards.
 * Automatically backfills any unindexed or stale pre-existing boards on demand.
 */
export async function loadWorkspaceSearchIndex() {
  const [boards, folders] = await Promise.all([listBoards(), listFolders()]);
  if (boards.length === 0) {
    return { docs: [], boards, folders };
  }

  const cached = await getMany(
    boards.map((b) => searchIndexKey(b.id)),
    store
  );

  const missingBoards = [];
  const docById = new Map();

  for (let i = 0; i < boards.length; i += 1) {
    const meta = boards[i];
    const doc = cached[i];
    const stale =
      !doc ||
      !Array.isArray(doc.items) ||
      doc.version !== SEARCH_INDEX_VERSION ||
      (Number(doc.indexedAt) || 0) < (Number(meta.contentUpdatedAt) || 0);
    if (stale) {
      missingBoards.push(meta);
    } else {
      docById.set(meta.id, {
        ...doc,
        title: meta.title || "Untitled",
        slug: meta.slug || "",
        folderId: meta.folderId || null,
        updatedAt: Number(meta.updatedAt) || 0,
      });
    }
  }

  if (missingBoards.length > 0) {
    const scenes = await getMany(
      missingBoards.map((b) => sceneKey(b.id)),
      store
    );
    const toPersist = [];
    for (let i = 0; i < missingBoards.length; i += 1) {
      const meta = missingBoards[i];
      const scene = scenes[i] || null;
      const built = extractBoardSearchDoc(meta, scene);
      docById.set(meta.id, built);
      toPersist.push([searchIndexKey(meta.id), built]);
    }
    if (toPersist.length > 0) {
      await store(
        "readwrite",
        (objectStore) =>
          new Promise((resolve, reject) => {
            for (const [k, v] of toPersist) {
              objectStore.put(v, k);
            }
            objectStore.transaction.oncomplete = () => resolve();
            objectStore.transaction.onerror = () =>
              reject(objectStore.transaction.error);
          })
      ).catch(() => {});
    }
  }

  const docs = boards.map((b) => docById.get(b.id)).filter(Boolean);
  return { docs, boards, folders };
}

function notify(type, id) {
  const payload = { type, id };
  for (const fn of localListeners) {
    try {
      fn(payload);
    } catch {}
  }
  try {
    channel?.postMessage(payload);
  } catch {}
}

const TRANSIENT_APP_STATE_KEYS = [
  "collaborators",
  // Per-device (Apple Pencil present?) — kept in localStorage, never synced.
  ...DEVICE_APP_STATE_KEYS,
  "openDialog",
  "openMenu",
  "openPopup",
  "openSidebar",
  "contextMenu",
  "editingTextElement",
  "editingElement",
  "newElement",
  "resizingElement",
  "multiElement",
  "selectionElement",
  "draggingElement",
  "editingLinearElement",
  "selectedLinearElement",
  "isResizing",
  "isRotating",
  "cursorButton",
  "pasteDialog",
  "toast",
  "errorMessage",
  "isLoading",
  "snapLines",
  "originSnapOffset",
  "activeEmbeddable",
  "fileHandle",
  "width",
  "height",
  "offsetTop",
  "offsetLeft",
  "startBoundElement",
  "suggestedBindings",
  "frameToHighlight",
  "elementsToHighlight",
  "userToFollow",
  "followedBy",
  "searchMatches",
  "showHyperlinkPopup",
  "isCropping",
  "croppingElementId",
  "viewModeEnabled",
  "hoveredElementIds",
  "selectedGroupIds",
  "editingGroupId",
  "previousSelectedElementIds",
  "shouldCacheIgnoreZoom",
];

export function stripAppState(appState) {
  const clean = {};
  for (const [key, value] of Object.entries(appState)) {
    if (
      !TRANSIENT_APP_STATE_KEYS.includes(key) &&
      typeof value !== "function"
    ) {
      clean[key] = value;
    }
  }
  return clean;
}
