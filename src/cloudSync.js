import {
  mergeLibraryItems,
  restoreLibraryItems,
} from "@excalidraw/excalidraw";
import {
  applyRemoteBoardDelta,
  clearSyncCredentials,
  deleteBoardFromRemote,
  deleteFolderFromRemote,
  listAllBoardMetas,
  listFolderTombstones,
  listFolders,
  listTombstones,
  loadBoard,
  loadBoardSnapshotData,
  loadLibraryData,
  loadSyncCredentials,
  loadSyncWatermarks,
  saveLibraryData,
  saveSyncCredentials,
  saveSyncWatermarks,
  stripAppState,
  upsertBoardMetaFromRemote,
  upsertBoardSnapshotFromRemote,
  upsertFolderFromRemote,
} from "./storage";
import {
  buildAad,
  computeBlobHash,
  decryptBlobBytes,
  decryptJson,
  deriveVaultKeys,
  encryptBlobBytes,
  encryptJson,
  generateSyncKey,
} from "./syncCrypto";
import {
  buildElementWatermark,
  collectImageFileIds,
  diffElementsForPush,
  mergeBoardMeta,
  missingSnapshotFileRefs,
  sanitizeFileRefs,
} from "./reconcileCore";
import { createSyncQueue } from "./syncQueue";

const MAX_ELEMENTS_PER_PUSH = 220;

let activeCreds = null;
let syncState = {
  initialized: false,
  enabled: false,
  status: "off", // off | connecting | live | syncing | offline | error
  vaultId: "",
  allowedVaultEntry: "",
  lastSeq: 0,
  lastSyncAt: 0,
  r2Enabled: false,
  error: "",
  stats: null,
};

const listeners = new Set();
const syncQueue = createSyncQueue();
let pushTimer = null;
let ws = null;
let wsPingTimer = null;
let wsReconnectTimer = null;
let wsBackoffMs = 1500;
let wsStopped = false;
let lifecycleHooked = false;

function emitState(patch = {}) {
  syncState = { ...syncState, ...patch };
  const snapshot = { ...syncState };
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {}
  }
}

export function getCloudSyncState() {
  return { ...syncState };
}

export function onCloudSyncState(fn) {
  listeners.add(fn);
  try {
    fn({ ...syncState });
  } catch {}
  return () => listeners.delete(fn);
}

export { generateSyncKey };

function makeClientId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function authHeaders(creds, extra = {}) {
  return {
    "X-Sync-Vault": creds.vaultId,
    Authorization: `Bearer ${creds.authToken}`,
    ...extra,
  };
}

export async function fetchCloudSyncServerInfo() {
  const res = await fetch("/api/sync/info", { method: "GET" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `Failed to inspect sync server (HTTP ${res.status})`);
  }
  return body;
}

export async function testCloudSyncVault(syncKeyStr) {
  const derived = await deriveVaultKeys(syncKeyStr);
  const res = await fetch("/api/sync/status", {
    method: "GET",
    headers: authHeaders(derived),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) {
    const err = new Error(body.error || `Cloud sync check failed (HTTP ${res.status})`);
    err.code = body.code || `HTTP_${res.status}`;
    err.status = res.status;
    err.vaultId = derived.vaultId;
    err.allowedVaultEntry = derived.allowedVaultEntry;
    throw err;
  }
  return { derived, status: body };
}

export async function enableCloudSync(syncKeyStr) {
  const { derived, status } = await testCloudSyncVault(syncKeyStr);
  const creds = {
    enabled: true,
    vaultId: derived.vaultId,
    authToken: derived.authToken,
    authHash: derived.authHash,
    allowedVaultEntry: derived.allowedVaultEntry,
    encKey: derived.encKey,
    blobIdKey: derived.blobIdKey,
    clientId: makeClientId(),
    lastSeq: 0,
    lastSyncAt: 0,
    updatedAt: Date.now(),
  };

  await saveSyncCredentials(creds);
  activeCreds = creds;
  emitState({
    initialized: true,
    enabled: true,
    status: "syncing",
    vaultId: creds.vaultId,
    allowedVaultEntry: creds.allowedVaultEntry,
    lastSeq: 0,
    r2Enabled: Boolean(status.r2Enabled),
    error: "",
    stats: status,
  });

  hookBrowserLifecycle();
  const result = await syncCloudNow({ forceFull: true });
  startWebSocket();
  return { result, status, allowedVaultEntry: creds.allowedVaultEntry };
}

export async function disableCloudSync() {
  stopWebSocket();
  clearTimeout(pushTimer);
  pushTimer = null;
  activeCreds = null;
  await clearSyncCredentials();
  emitState({
    initialized: true,
    enabled: false,
    status: "off",
    vaultId: "",
    allowedVaultEntry: "",
    lastSeq: 0,
    lastSyncAt: 0,
    error: "",
    stats: null,
  });
}

function hookBrowserLifecycle() {
  if (lifecycleHooked || typeof window === "undefined") return;
  lifecycleHooked = true;

  window.addEventListener("online", () => {
    if (!activeCreds?.enabled) return;
    syncCloudNow().catch(() => {});
    startWebSocket();
  });

  window.addEventListener("offline", () => {
    if (!activeCreds?.enabled) return;
    emitState({ status: "offline" });
  });

  document.addEventListener("visibilitychange", () => {
    if (!activeCreds?.enabled) return;
    if (document.visibilityState === "visible") {
      syncCloudNow().catch(() => {});
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        startWebSocket();
      }
    }
  });
}

let initPromise = null;

export async function initCloudSync() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const creds = await loadSyncCredentials();
    if (!creds || !creds.enabled || !creds.encKey || !creds.blobIdKey) {
      emitState({ initialized: true, enabled: false, status: "off" });
      return false;
    }
    activeCreds = creds;
    emitState({
      initialized: true,
      enabled: true,
      status: navigator.onLine === false ? "offline" : "connecting",
      vaultId: creds.vaultId,
      allowedVaultEntry: creds.allowedVaultEntry || `${creds.vaultId}:${creds.authHash}`,
      lastSeq: Number(creds.lastSeq) || 0,
      lastSyncAt: Number(creds.lastSyncAt) || 0,
      error: "",
    });
    hookBrowserLifecycle();
    syncCloudNow().catch(() => {});
    startWebSocket();
    return true;
  })();
  return initPromise;
}

function stopWebSocket() {
  wsStopped = true;
  if (wsPingTimer) {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
  }
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (ws) {
    try {
      ws.close(1000, "Stopped");
    } catch {}
    ws = null;
  }
}

async function startWebSocket() {
  if (!activeCreds?.enabled || typeof window === "undefined") return;
  if (navigator.onLine === false) {
    emitState({ status: "offline" });
    return;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  wsStopped = false;
  clearTimeout(wsReconnectTimer);
  wsReconnectTimer = null;

  const creds = activeCreds;
  let ticket;
  try {
    const res = await fetch("/api/sync/ws-ticket", {
      method: "POST",
      headers: authHeaders(creds, { "Content-Type": "application/json" }),
      body: JSON.stringify({ clientId: creds.clientId }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok || !body.ticket) {
      throw new Error(body.error || `WS ticket failed (${res.status})`);
    }
    ticket = body.ticket;
  } catch (err) {
    if (!wsStopped && activeCreds?.enabled) {
      scheduleWsReconnect();
    }
    return;
  }

  if (wsStopped || !activeCreds?.enabled) return;

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${proto}//${window.location.host}/api/sync/ws?vault=${encodeURIComponent(
    creds.vaultId
  )}&ticket=${encodeURIComponent(ticket)}`;

  let sock;
  try {
    sock = new WebSocket(wsUrl);
  } catch {
    scheduleWsReconnect();
    return;
  }
  ws = sock;

  sock.addEventListener("open", () => {
    wsBackoffMs = 1500;
    if (syncState.status !== "syncing") {
      emitState({ status: "live", error: "" });
    }
    clearInterval(wsPingTimer);
    wsPingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          // Plain "ping" string is answered at the edge via DO setWebSocketAutoResponse
          // without waking the Durable Object from hibernation!
          ws.send("ping");
        } catch {}
      }
    }, 28_000);
  });

  sock.addEventListener("message", (evt) => {
    if (evt.data === "pong") return;
    let msg;
    try {
      msg = JSON.parse(typeof evt.data === "string" ? evt.data : "");
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ready" || msg.type === "sync_notify") {
      const serverSeq = Number(msg.seq) || 0;
      const localSeq = Number(activeCreds?.lastSeq) || 0;
      if (serverSeq > localSeq) {
        syncCloudNow({ pullOnly: true }).catch(() => {});
      }
    }
  });

  sock.addEventListener("close", () => {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
    if (ws === sock) ws = null;
    if (!wsStopped && activeCreds?.enabled) {
      emitState({ status: navigator.onLine === false ? "offline" : "connecting" });
      scheduleWsReconnect();
    }
  });

  sock.addEventListener("error", () => {
    // close handler triggers reconnect
  });
}

function scheduleWsReconnect() {
  if (wsStopped || !activeCreds?.enabled) return;
  if (navigator.onLine === false) return;
  clearTimeout(wsReconnectTimer);
  wsReconnectTimer = setTimeout(() => {
    startWebSocket();
  }, wsBackoffMs);
  wsBackoffMs = Math.min(30_000, Math.round(wsBackoffMs * 1.8));
}

function entitySignature(obj, deletedAt = 0) {
  if (deletedAt > 0 && !obj) return `del:${deletedAt}`;
  if (!obj) return "";
  return JSON.stringify(obj);
}

async function ensureBlobsUploaded(creds, watermarks, files) {
  const fileBlobRefs = {};
  if (!files || typeof files !== "object") return fileBlobRefs;

  const entries = Object.entries(files).filter(([, v]) => v && typeof v === "object");
  if (entries.length === 0) return fileBlobRefs;

  const pendingPayloads = new Map(); // hash -> Uint8Array (plaintext UTF-8)
  const hashesToCheck = [];

  for (const [fileId, fileObj] of entries) {
    let hash = watermarks.fileHashMap?.[fileId];
    let plainBytes = null;
    if (!hash) {
      plainBytes = new TextEncoder().encode(JSON.stringify(fileObj));
      hash = await computeBlobHash(creds.blobIdKey, plainBytes);
      watermarks.fileHashMap[fileId] = hash;
    }
    fileBlobRefs[fileId] = hash;

    if (!watermarks.uploadedBlobs?.[hash]) {
      if (!plainBytes) {
        plainBytes = new TextEncoder().encode(JSON.stringify(fileObj));
      }
      pendingPayloads.set(hash, plainBytes);
      hashesToCheck.push(hash);
    }
  }

  if (hashesToCheck.length === 0) return fileBlobRefs;

  const uniqueHashes = Array.from(new Set(hashesToCheck));
  const checkRes = await fetch("/api/sync/blobs/check", {
    method: "POST",
    headers: authHeaders(creds, { "Content-Type": "application/json" }),
    body: JSON.stringify({ hashes: uniqueHashes }),
  });
  const checkBody = await checkRes.json().catch(() => ({}));
  if (!checkRes.ok || !checkBody.ok) {
    throw new Error(checkBody.error || `Blob check failed (${checkRes.status})`);
  }

  for (const existingHash of checkBody.existing || []) {
    watermarks.uploadedBlobs[existingHash] = true;
  }

  for (const missingHash of checkBody.missing || []) {
    const plainBytes = pendingPayloads.get(missingHash);
    if (!plainBytes) continue;
    const cipherBytes = await encryptBlobBytes(
      creds.encKey,
      plainBytes,
      buildAad.blob(creds.vaultId, missingHash)
    );
    const putRes = await fetch(`/api/sync/blobs/${encodeURIComponent(missingHash)}`, {
      method: "PUT",
      headers: authHeaders(creds, { "Content-Type": "application/octet-stream" }),
      body: cipherBytes,
    });
    const putBody = await putRes.json().catch(() => ({}));
    if (!putRes.ok || !putBody.ok) {
      throw new Error(putBody.error || `Blob upload failed (${putRes.status})`);
    }
    watermarks.uploadedBlobs[missingHash] = true;
  }

  return fileBlobRefs;
}

async function fetchMissingBlobsForBoard(creds, watermarks, boardId, fileBlobRefs) {
  if (!fileBlobRefs || typeof fileBlobRefs !== "object") return null;
  const { files: localFiles } = await loadBoard(boardId);
  const downloaded = {};
  let any = false;

  for (const [fileId, blobHash] of Object.entries(fileBlobRefs)) {
    if (!blobHash || localFiles?.[fileId]) continue;
    const res = await fetch(`/api/sync/blobs/${encodeURIComponent(blobHash)}`, {
      method: "GET",
      headers: authHeaders(creds),
    });
    if (!res.ok) continue;
    const buf = await res.arrayBuffer();
    const plainBytes = await decryptBlobBytes(
      creds.encKey,
      new Uint8Array(buf),
      buildAad.blob(creds.vaultId, blobHash)
    );
    const fileObj = JSON.parse(new TextDecoder().decode(plainBytes));
    downloaded[fileId] = fileObj;
    watermarks.fileHashMap[fileId] = blobHash;
    watermarks.uploadedBlobs[blobHash] = true;
    any = true;
  }

  return any ? downloaded : null;
}

async function pullIncremental(creds, watermarks) {
  let cursor = Number(creds.lastSeq) || 0;
  let pulledEntities = 0;
  let pulledElements = 0;
  let hasMore = true;

  const [localBoards, localTombstones, localFolders, localFolderTombstones] =
    await Promise.all([
      listAllBoardMetas(),
      listTombstones(),
      listFolders(),
      listFolderTombstones(),
    ]);
  const localBoardMap = new Map(localBoards.map((b) => [b.id, b]));
  const localTombMap = new Map(localTombstones.map((t) => [t.id, t]));
  const localFolderMap = new Map(localFolders.map((f) => [f.id, f]));
  const localFolderTombMap = new Map(localFolderTombstones.map((t) => [t.id, t]));

  const remoteElementsByBoard = new Map();
  const remoteAppStateByBoard = new Map();

  while (hasMore) {
    const res = await fetch(`/api/sync/pull?since=${encodeURIComponent(String(cursor))}`, {
      method: "GET",
      headers: authHeaders(creds),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      const err = new Error(body.error || `Sync pull failed (${res.status})`);
      err.code = body.code;
      throw err;
    }

    // 1. Entities (board_meta, folder, library)
    for (const item of body.entities || []) {
      const eKey = `${item.kind}:${item.id}`;
      if (item.kind === "board_meta") {
        let remoteMeta = null;
        if (item.cipher) {
          remoteMeta = await decryptJson(
            creds.encKey,
            item.cipher,
            buildAad.entity(creds.vaultId, "board_meta", item.id)
          );
        }
        const remoteTomb = !remoteMeta && item.deletedAt > 0
          ? { id: item.id, deletedAt: item.deletedAt }
          : null;
        const merged = mergeBoardMeta(
          localBoardMap.get(item.id) || null,
          remoteMeta,
          localTombMap.get(item.id) || null,
          remoteTomb
        );
        if (merged.deleted) {
          await deleteBoardFromRemote(item.id, merged.deletedAt);
          localBoardMap.delete(item.id);
          localTombMap.set(item.id, { id: item.id, deletedAt: merged.deletedAt });
          watermarks.entityVersions[eKey] = entitySignature(null, merged.deletedAt);
          delete watermarks.boards[item.id];
          pulledEntities += 1;
        } else if (merged.meta) {
          await upsertBoardMetaFromRemote(merged.meta);
          localBoardMap.set(item.id, merged.meta);
          localTombMap.delete(item.id);
          // Mark watermark ONLY if merged equals remoteMeta (otherwise local changes will be pushed next!)
          if (remoteMeta && entitySignature(merged.meta) === entitySignature(remoteMeta)) {
            watermarks.entityVersions[eKey] = entitySignature(merged.meta);
          }
          pulledEntities += 1;
        }
      } else if (item.kind === "folder") {
        let remoteFolder = null;
        if (item.cipher) {
          remoteFolder = await decryptJson(
            creds.encKey,
            item.cipher,
            buildAad.entity(creds.vaultId, "folder", item.id)
          );
        }
        const lf = localFolderMap.get(item.id) || null;
        const lt = localFolderTombMap.get(item.id) || null;
        const localTs = lf ? Number(lf.updatedAt) || 0 : lt ? Number(lt.deletedAt) || 0 : 0;
        const remoteTs = remoteFolder
          ? Number(remoteFolder.updatedAt) || item.updatedAt
          : item.deletedAt;

        if (remoteTs >= localTs) {
          if (!remoteFolder && item.deletedAt > 0) {
            await deleteFolderFromRemote(item.id, item.deletedAt);
            localFolderMap.delete(item.id);
            localFolderTombMap.set(item.id, { id: item.id, deletedAt: item.deletedAt });
            watermarks.entityVersions[eKey] = entitySignature(null, item.deletedAt);
          } else if (remoteFolder) {
            await upsertFolderFromRemote(remoteFolder);
            localFolderMap.set(item.id, remoteFolder);
            localFolderTombMap.delete(item.id);
            watermarks.entityVersions[eKey] = entitySignature(remoteFolder);
          }
          pulledEntities += 1;
        }
      } else if (item.kind === "library" && item.cipher) {
        const remoteLib = await decryptJson(
          creds.encKey,
          item.cipher,
          buildAad.entity(creds.vaultId, "library", item.id)
        );
        const localLib = await loadLibraryData();
        const remoteItems = restoreLibraryItems(remoteLib?.libraryItems || [], "published");
        const merged = mergeLibraryItems(localLib.libraryItems || [], remoteItems);
        const remoteTs = Number(remoteLib?.updatedAt) || item.updatedAt;
        if (remoteTs >= (localLib.updatedAt || 0) || merged.length !== localLib.libraryItems.length) {
          const nextTs = Math.max(remoteTs, localLib.updatedAt || 0);
          await saveLibraryData(merged, nextTs);
          if (merged.length === remoteItems.length) {
            watermarks.entityVersions[eKey] = `lib:${nextTs}:${merged.length}`;
          }
          pulledEntities += 1;
        }
      }
    }

    // 2. Collect board elements
    for (const elRow of body.elements || []) {
      const el = await decryptJson(
        creds.encKey,
        elRow.cipher,
        buildAad.element(creds.vaultId, elRow.boardId, elRow.elementId)
      );
      if (!remoteElementsByBoard.has(elRow.boardId)) {
        remoteElementsByBoard.set(elRow.boardId, []);
      }
      remoteElementsByBoard.get(elRow.boardId).push(el);
      pulledElements += 1;
    }

    // 3. Collect board appStates + fileBlobRefs
    for (const stRow of body.appStates || []) {
      const parsed = await decryptJson(
        creds.encKey,
        stRow.cipher,
        buildAad.appState(creds.vaultId, stRow.boardId)
      );
      remoteAppStateByBoard.set(stRow.boardId, {
        updatedAt: stRow.updatedAt,
        appState: parsed?.appState || null,
        fileBlobRefs: parsed?.fileBlobRefs || null,
      });
    }

    cursor = Number(body.nextSince) || cursor;
    hasMore = Boolean(body.hasMore);
  }

  // Apply collected element & appState deltas per board atomically
  const affectedBoardIds = new Set([
    ...remoteElementsByBoard.keys(),
    ...remoteAppStateByBoard.keys(),
  ]);

  for (const boardId of affectedBoardIds) {
    // Skip permanently deleted boards
    if (localTombMap.has(boardId) && !localBoardMap.has(boardId)) continue;

    const remoteElements = remoteElementsByBoard.get(boardId) || [];
    const stInfo = remoteAppStateByBoard.get(boardId) || null;
    const remoteFiles = stInfo?.fileBlobRefs
      ? await fetchMissingBlobsForBoard(creds, watermarks, boardId, stInfo.fileBlobRefs)
      : null;

    const applied = await applyRemoteBoardDelta(boardId, {
      remoteElements,
      remoteAppState: stInfo?.appState || null,
      remoteFiles,
    });

    if (!watermarks.boards[boardId]) {
      watermarks.boards[boardId] = { elements: {}, appStateSig: "" };
    }
    // Update watermarks for all pulled elements so we don't echo them back on push
    for (const rEl of remoteElements) {
      if (!rEl?.id) continue;
      const curInBoard = (applied.elements || []).find((e) => e.id === rEl.id);
      if (
        curInBoard &&
        (Number(curInBoard.version) || 0) === (Number(rEl.version) || 0) &&
        (Number(curInBoard.versionNonce) || 0) === (Number(rEl.versionNonce) || 0)
      ) {
        watermarks.boards[boardId].elements[rEl.id] = {
          version: Number(rEl.version) || 0,
          versionNonce: Number(rEl.versionNonce) || 0,
          isDeleted: Boolean(rEl.isDeleted),
        };
      }
    }
    if (stInfo?.appState && applied.appState) {
      watermarks.boards[boardId].appStateSig = JSON.stringify({
        appState: stripAppState(applied.appState),
        fileBlobRefs: stInfo.fileBlobRefs || {},
      });
    }
  }

  creds.lastSeq = Math.max(Number(creds.lastSeq) || 0, cursor);
  return { pulledEntities, pulledElements, seq: creds.lastSeq };
}

async function pushIncremental(creds, watermarks, { forceFull = false } = {}) {
  const [boards, tombstones, folders, folderTombstones, lib] = await Promise.all([
    listAllBoardMetas(),
    listTombstones(),
    listFolders(),
    listFolderTombstones(),
    loadLibraryData(),
  ]);

  const entitiesToPush = [];
  const pendingEntityWatermarks = [];

  // 1. Board metas & tombstones
  for (const b of boards) {
    const key = `board_meta:${b.id}`;
    const sig = entitySignature(b);
    if (!forceFull && watermarks.entityVersions[key] === sig) continue;
    const cipher = await encryptJson(
      creds.encKey,
      b,
      buildAad.entity(creds.vaultId, "board_meta", b.id)
    );
    const updatedAt = Math.max(
      Number(b.contentUpdatedAt ?? b.updatedAt ?? 0) || 0,
      Number(b.titleUpdatedAt ?? 0) || 0,
      Number(b.folderUpdatedAt ?? 0) || 0,
      Number(b.slugUpdatedAt ?? 0) || 0,
      Number(b.trashUpdatedAt ?? 0) || 0
    );
    entitiesToPush.push({
      kind: "board_meta",
      id: b.id,
      updatedAt,
      deletedAt: 0,
      cipher,
    });
    pendingEntityWatermarks.push([key, sig]);
  }

  const liveBoardIds = new Set(boards.map((b) => b.id));
  for (const t of tombstones) {
    if (liveBoardIds.has(t.id)) continue;
    const key = `board_meta:${t.id}`;
    const sig = entitySignature(null, t.deletedAt);
    if (!forceFull && watermarks.entityVersions[key] === sig) continue;
    entitiesToPush.push({
      kind: "board_meta",
      id: t.id,
      updatedAt: 0,
      deletedAt: Number(t.deletedAt) || Date.now(),
      cipher: null,
    });
    pendingEntityWatermarks.push([key, sig]);
  }

  // 2. Folders & folder tombstones
  for (const f of folders) {
    const key = `folder:${f.id}`;
    const sig = entitySignature(f);
    if (!forceFull && watermarks.entityVersions[key] === sig) continue;
    const cipher = await encryptJson(
      creds.encKey,
      f,
      buildAad.entity(creds.vaultId, "folder", f.id)
    );
    entitiesToPush.push({
      kind: "folder",
      id: f.id,
      updatedAt: Number(f.updatedAt) || Date.now(),
      deletedAt: 0,
      cipher,
    });
    pendingEntityWatermarks.push([key, sig]);
  }

  const liveFolderIds = new Set(folders.map((f) => f.id));
  for (const ft of folderTombstones) {
    if (liveFolderIds.has(ft.id)) continue;
    const key = `folder:${ft.id}`;
    const sig = entitySignature(null, ft.deletedAt);
    if (!forceFull && watermarks.entityVersions[key] === sig) continue;
    entitiesToPush.push({
      kind: "folder",
      id: ft.id,
      updatedAt: 0,
      deletedAt: Number(ft.deletedAt) || Date.now(),
      cipher: null,
    });
    pendingEntityWatermarks.push([key, sig]);
  }

  // 3. Library
  const libKey = "library:main";
  const libSig = `lib:${lib.updatedAt}:${lib.libraryItems.length}`;
  if ((lib.updatedAt > 0 || lib.libraryItems.length > 0) && (forceFull || watermarks.entityVersions[libKey] !== libSig)) {
    const cipher = await encryptJson(
      creds.encKey,
      lib,
      buildAad.entity(creds.vaultId, "library", "main")
    );
    entitiesToPush.push({
      kind: "library",
      id: "main",
      updatedAt: lib.updatedAt || Date.now(),
      deletedAt: 0,
      cipher,
    });
    pendingEntityWatermarks.push([libKey, libSig]);
  }

  // 4. Incremental board elements + deduplicated blobs + appStates
  const allElementEntries = []; // { boardId, rawEl, encryptedItem }
  const appStatesToPush = [];
  const pendingAppStateSigs = [];

  for (const b of boards) {
    const { scene, files } = await loadBoard(b.id);
    if (!scene) continue;

    const boardWm = watermarks.boards[b.id] || { elements: {}, appStateSig: "" };
    const changedEls = diffElementsForPush(
      scene.elements || [],
      forceFull ? {} : boardWm.elements
    );

    // Collect only files referenced by live elements (prevents uploading orphaned unused images)
    const usedFileIds = new Set(
      (scene.elements || [])
        .filter((el) => el && !el.isDeleted && el.fileId)
        .map((el) => el.fileId)
    );
    const activeFiles = {};
    for (const fid of usedFileIds) {
      if (files?.[fid]) activeFiles[fid] = files[fid];
    }

    const fileBlobRefs = await ensureBlobsUploaded(creds, watermarks, activeFiles);

    for (const el of changedEls) {
      const cipher = await encryptJson(
        creds.encKey,
        el,
        buildAad.element(creds.vaultId, b.id, el.id)
      );
      allElementEntries.push({
        boardId: b.id,
        rawEl: el,
        encryptedItem: {
          elementId: el.id,
          version: Number(el.version) || 0,
          versionNonce: Number(el.versionNonce) || 0,
          isDeleted: Boolean(el.isDeleted),
          updatedAt: Number(el.updated) || Date.now(),
          cipher,
        },
      });
    }

    const cleanState = stripAppState(scene.appState || {});
    const stateObj = { appState: cleanState, fileBlobRefs };
    const stateSig = JSON.stringify(stateObj);
    if (forceFull || boardWm.appStateSig !== stateSig) {
      const cipher = await encryptJson(
        creds.encKey,
        stateObj,
        buildAad.appState(creds.vaultId, b.id)
      );
      appStatesToPush.push({
        boardId: b.id,
        updatedAt: Number(b.contentUpdatedAt ?? b.updatedAt) || Date.now(),
        cipher,
      });
      pendingAppStateSigs.push([b.id, stateSig]);
    }
  }

  if (
    entitiesToPush.length === 0 &&
    allElementEntries.length === 0 &&
    appStatesToPush.length === 0
  ) {
    return { pushedEntities: 0, pushedElements: 0, hasConflicts: false };
  }

  let hasConflicts = false;
  let totalPushedElements = 0;

  // Send in bounded batches so even huge initial migrations stay fast & safe
  const chunks = [];
  if (allElementEntries.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < allElementEntries.length; i += MAX_ELEMENTS_PER_PUSH) {
      chunks.push(allElementEntries.slice(i, i + MAX_ELEMENTS_PER_PUSH));
    }
  }

  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    const isFirst = idx === 0;
    const isLast = idx === chunks.length - 1;

    const batchMap = new Map();
    for (const item of chunk) {
      if (!batchMap.has(item.boardId)) batchMap.set(item.boardId, []);
      batchMap.get(item.boardId).push(item.encryptedItem);
    }

    const elementBatches = Array.from(batchMap.entries()).map(([boardId, elements]) => ({
      boardId,
      elements,
    }));

    const res = await fetch("/api/sync/push", {
      method: "POST",
      headers: authHeaders(creds, { "Content-Type": "application/json" }),
      body: JSON.stringify({
        clientId: creds.clientId,
        entities: isFirst ? entitiesToPush : [],
        elementBatches,
        appStates: isLast ? appStatesToPush : [],
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      const err = new Error(body.error || `Sync push failed (${res.status})`);
      err.code = body.code;
      throw err;
    }

    const serverPrevSeq = Number(body.prevSeq) || 0;
    const localSeqBefore = Number(creds.lastSeq) || 0;
    if (body.conflictCount > 0 || serverPrevSeq > localSeqBefore) {
      hasConflicts = true;
    } else if (body.seq) {
      creds.lastSeq = Math.max(localSeqBefore, Number(body.seq) || 0);
    }

    // Commit watermarks for this acknowledged chunk
    if (isFirst) {
      for (const [k, sig] of pendingEntityWatermarks) {
        watermarks.entityVersions[k] = sig;
      }
    }
    for (const item of chunk) {
      if (!watermarks.boards[item.boardId]) {
        watermarks.boards[item.boardId] = { elements: {}, appStateSig: "" };
      }
      watermarks.boards[item.boardId].elements[item.rawEl.id] = {
        version: Number(item.rawEl.version) || 0,
        versionNonce: Number(item.rawEl.versionNonce) || 0,
        isDeleted: Boolean(item.rawEl.isDeleted),
      };
      totalPushedElements += 1;
    }
    if (isLast) {
      for (const [bid, sig] of pendingAppStateSigs) {
        if (!watermarks.boards[bid]) {
          watermarks.boards[bid] = { elements: {}, appStateSig: "" };
        }
        watermarks.boards[bid].appStateSig = sig;
      }
    }
  }

  return {
    pushedEntities: entitiesToPush.length,
    pushedElements: totalPushedElements,
    hasConflicts,
  };
}

export async function syncCloudNow({ forceFull = false, pullOnly = false } = {}) {
  if (!activeCreds?.enabled) {
    const loaded = await loadSyncCredentials();
    if (!loaded?.enabled) return null;
    activeCreds = loaded;
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    emitState({ status: "offline" });
    return null;
  }

  return syncQueue.run({ forceFull, pullOnly }, runSyncOnce, syncCloudNow);
}

async function runSyncOnce({ forceFull, pullOnly }) {
  emitState({ status: "syncing", error: "" });

  try {
    const creds = activeCreds;
    const watermarks = await loadSyncWatermarks();

    // 1. Always pull remote changes first so local merges cleanly before pushing
    const pullRes = await pullIncremental(creds, watermarks);

    // 2. Push local deltas (unless pullOnly)
    let pushRes = { pushedEntities: 0, pushedElements: 0, hasConflicts: false };
    if (!pullOnly) {
      pushRes = await pushIncremental(creds, watermarks, { forceFull });
      // If server rejected any stale element/entity, pull immediately to converge
      if (pushRes.hasConflicts) {
        await pullIncremental(creds, watermarks);
      }
    }

    const now = Date.now();
    creds.lastSyncAt = now;
    await saveSyncWatermarks(watermarks);
    await saveSyncCredentials(creds);

    emitState({
      status: ws && ws.readyState === WebSocket.OPEN ? "live" : "connecting",
      lastSeq: creds.lastSeq,
      lastSyncAt: now,
      error: "",
    });

    return {
      ...pullRes,
      ...pushRes,
      timestamp: now,
    };
  } catch (err) {
    emitState({
      status: "error",
      error: err?.message || String(err),
    });
    throw err;
  }
}

export function scheduleCloudSync(delayMs = 1200) {
  if (!activeCreds?.enabled) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    syncCloudNow().catch(() => {});
  }, delayMs);
}

/**
 * Uploads a single newly created board snapshot to Cloud Sync (best-effort).
 */
// Watermarks copy for side paths (snapshots/restore) that must not race the
// main sync loop's own watermark writes; the cache it fills is just discarded.
async function scratchWatermarks() {
  const wm = (await loadSyncWatermarks()) || {};
  return {
    ...wm,
    fileHashMap: { ...(wm.fileHashMap || {}) },
    uploadedBlobs: { ...(wm.uploadedBlobs || {}) },
  };
}

/**
 * Uploads (if needed) the images a snapshot uses and returns their
 * `{ fileId: blobHash }` map, so the milestone can restore them on a device
 * that never saw those images in the live board.
 */
async function buildSnapshotFileRefs(creds, boardId, elements) {
  const ids = collectImageFileIds(elements);
  if (ids.length === 0) return {};
  const { files } = await loadBoard(boardId);
  const subset = {};
  for (const id of ids) if (files?.[id]) subset[id] = files[id];
  if (Object.keys(subset).length === 0) return {};
  return ensureBlobsUploaded(creds, await scratchWatermarks(), subset);
}

export async function pushBoardSnapshotToCloud(boardId, snapshotMeta, snapshotData) {
  if (!activeCreds?.enabled || !snapshotMeta || !snapshotData) return false;
  const creds = activeCreds;
  const elements = snapshotData.elements || [];
  const fileRefs = {
    // Refs recorded when this snapshot was pulled from the cloud (re-push case)
    ...sanitizeFileRefs(snapshotData.fileRefs),
    ...(await buildSnapshotFileRefs(creds, boardId, elements).catch(() => ({}))),
  };
  const payload = {
    label: snapshotMeta.label || "",
    elements,
    appState: stripAppState(snapshotData.appState || {}),
    fileRefs,
  };
  const cipher = await encryptJson(
    creds.encKey,
    payload,
    buildAad.snapshot(creds.vaultId, boardId, snapshotMeta.id)
  );
  const res = await fetch("/api/sync/push", {
    method: "POST",
    headers: authHeaders(creds, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      clientId: creds.clientId,
      snapshots: [
        {
          id: snapshotMeta.id,
          boardId,
          createdAt: snapshotMeta.createdAt,
          manual: snapshotMeta.manual,
          elementCount: snapshotMeta.elementCount,
          cipher,
        },
      ],
    }),
  });
  return res.ok;
}

/**
 * Deletes a snapshot from Cloud Sync (best-effort).
 */
export async function deleteBoardSnapshotFromCloud(snapshotId) {
  if (!activeCreds?.enabled || !snapshotId) return false;
  const creds = activeCreds;
  const res = await fetch("/api/sync/push", {
    method: "POST",
    headers: authHeaders(creds, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      clientId: creds.clientId,
      deletedSnapshotIds: [snapshotId],
    }),
  });
  return res.ok;
}

/**
 * Fetches cloud snapshots for a board and merges them into local IndexedDB.
 */
export async function pullBoardSnapshotsFromCloud(boardId) {
  if (!activeCreds?.enabled || !boardId) return false;
  const creds = activeCreds;
  const res = await fetch(`/api/sync/snapshots/${encodeURIComponent(boardId)}`, {
    method: "GET",
    headers: authHeaders(creds),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok || !Array.isArray(body.snapshots)) return false;

  for (const row of body.snapshots) {
    try {
      const dec = await decryptJson(
        creds.encKey,
        row.cipher,
        buildAad.snapshot(creds.vaultId, boardId, row.id)
      );
      await upsertBoardSnapshotFromRemote(
        {
          id: row.id,
          boardId,
          createdAt: row.createdAt,
          label: dec?.label || "",
          manual: Boolean(row.manual),
          elementCount: row.elementCount,
        },
        {
          elements: Array.isArray(dec?.elements) ? dec.elements : [],
          appState: dec?.appState || {},
          fileRefs: sanitizeFileRefs(dec?.fileRefs),
        }
      );
    } catch {}
  }
  return true;
}

/**
 * Before restoring or forking a snapshot, download images it references that
 * this device doesn't have (e.g. removed from the live board before this
 * device joined). Returns the number of files fetched.
 */
export async function ensureSnapshotFilesLocal(boardId, snapshotId) {
  if (!activeCreds?.enabled || !boardId || !snapshotId) return 0;
  const creds = activeCreds;
  const data = await loadBoardSnapshotData(boardId, snapshotId);
  if (!data) return 0;
  const { files } = await loadBoard(boardId);
  const missing = missingSnapshotFileRefs(data.elements, data.fileRefs, files);
  if (Object.keys(missing).length === 0) return 0;
  const downloaded = await fetchMissingBlobsForBoard(
    creds,
    await scratchWatermarks(),
    boardId,
    missing
  );
  if (!downloaded) return 0;
  await applyRemoteBoardDelta(boardId, { remoteFiles: downloaded });
  return Object.keys(downloaded).length;
}

export function resetBoardWatermark(boardId) {
  // Helper if ever needed to force re-diff of a board
  return loadSyncWatermarks().then((wm) => {
    if (wm.boards?.[boardId]) {
      delete wm.boards[boardId];
      return saveSyncWatermarks(wm);
    }
    return wm;
  });
}

export { buildElementWatermark };
