import { createStore, delMany, get, getMany, keys, set } from "idb-keyval";
import { findBoardByRef, isSlugTaken, normalizeBoardSlug } from "./slugCore";
import { isBoardVisibleInScope } from "./selectionCore";

const store = createStore("excalidraw-multi", "kv");

export const channel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("excalidraw-multi")
    : null;

const metaKey = (id) => `meta:${id}`;
const sceneKey = (id) => `scene:${id}`;
const filesKey = (id) => `files:${id}`;
const tombstoneKey = (id) => `tombstone:${id}`;
const folderKey = (id) => `folder:${id}`;
const folderTombstoneKey = (id) => `folder-tombstone:${id}`;
const LIBRARY_KEY = "library:items";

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

export async function listBoards() {
  const metaKeys = (await keys(store)).filter(
    (k) => typeof k === "string" && k.startsWith("meta:")
  );
  return (await getMany(metaKeys, store))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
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
    for (const id of result.deletedIds) notify("deleted", id);
    notify("list");
  }
  return hasScope ? result : result.deletedIds.length;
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
        if (scene) objectStore.put(scene, sceneKey(id));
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
        objectStore.put({ id, deletedAt }, tombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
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
        if (scene) objectStore.put(scene, sceneKey(meta.id));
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
        objectStore.put({ id, deletedAt }, tombstoneKey(id));
        objectStore.transaction.oncomplete = () => resolve();
        objectStore.transaction.onerror = () =>
          reject(objectStore.transaction.error);
      })
  );
  notify("deleted", id);
  notify("list", id);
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
          if (touch) {
            const now = Date.now();
            const titleUpdatedAt =
              req.result.titleUpdatedAt ?? req.result.updatedAt ?? req.result.createdAt ?? now;
            objectStore.put(
              {
                ...req.result,
                updatedAt: now,
                contentUpdatedAt: now,
                titleUpdatedAt,
              },
              metaKey(id)
            );
          }
          objectStore.put(scene, sceneKey(id));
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

function notify(type, id) {
  try {
    channel?.postMessage({ type, id });
  } catch {}
}

const TRANSIENT_APP_STATE_KEYS = [
  "collaborators",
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
