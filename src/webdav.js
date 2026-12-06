import {
  mergeLibraryItems,
  restoreLibraryItems,
  serializeLibraryAsJSON,
} from "@excalidraw/excalidraw";
import {
  deleteBoardFromRemote,
  deleteFolderFromRemote,
  listAllBoardMetas,
  listFolders,
  listFolderTombstones,
  listTombstones,
  loadBoard,
  loadLibraryData,
  saveLibraryData,
  stripAppState,
  upsertBoardFromRemote,
  upsertBoardMetaFromRemote,
  upsertFolderFromRemote,
} from "./storage";
import {
  davFetch,
  ensureDirectories,
  formatDavError,
  normalizeBaseUrl,
  runWebDAVSync,
} from "./webdavCore";
import { scheduleCloudSync } from "./cloudSync";

const CONFIG_KEY = "excalidraw-multi:webdav-config";
const LAST_SYNC_KEY = "excalidraw-multi:webdav-last-sync";

export const DEFAULT_WEBDAV_CONFIG = {
  enabled: false,
  url: "",
  username: "",
  password: "",
  folder: "excalidraw",
  useProxy: true,
  autoSync: true,
  useTitleFilename: false,
};

export function getWebDAVConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WEBDAV_CONFIG };
    return { ...DEFAULT_WEBDAV_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_WEBDAV_CONFIG };
  }
}

export function saveWebDAVConfig(config) {
  const next = { ...DEFAULT_WEBDAV_CONFIG, ...config };
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
  return next;
}

export function getLastSyncAt() {
  try {
    const val = Number(localStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

function setLastSyncAt(ts) {
  try {
    localStorage.setItem(LAST_SYNC_KEY, String(ts));
  } catch {}
}

export async function testWebDAVConnection(config) {
  const base = normalizeBaseUrl(config.url);
  if (!config.username?.trim() || !config.password?.trim()) {
    throw new Error("Username and password are required.");
  }

  const propfindBody =
    '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
  const res = await davFetch(config, base, {
    method: "PROPFIND",
    headers: {
      Depth: "0",
      "Content-Type": "application/xml; charset=utf-8",
    },
    body: propfindBody,
  });

  if (res.status !== 207 && res.status !== 200) {
    throw new Error(await formatDavError(res, "Connection test"));
  }

  await ensureDirectories(config);
  return { ok: true };
}

let inFlightSync = null;

export function syncWithWebDAV(overrideConfig) {
  if (inFlightSync) return inFlightSync;
  const config = overrideConfig || getWebDAVConfig();
  if (!config.url || !config.username || !config.password) {
    return Promise.reject(new Error("WebDAV is not configured."));
  }

  inFlightSync = runWebDAVSync(config, {
    storage: {
      listBoards: listAllBoardMetas,
      listTombstones,
      listFolders,
      listFolderTombstones,
      loadBoard,
      upsertBoardFromRemote,
      upsertBoardMetaFromRemote,
      deleteBoardFromRemote,
      upsertFolderFromRemote,
      deleteFolderFromRemote,
      loadLibraryData,
      saveLibraryData,
      stripAppState,
    },
    library: {
      mergeLibraryItems,
      restoreLibraryItems,
      serializeLibraryAsJSON,
    },
  })
    .then((res) => {
      setLastSyncAt(res.timestamp);
      return res;
    })
    .finally(() => {
      inFlightSync = null;
    });
  return inFlightSync;
}

let autoSyncTimer = null;
const autoSyncListeners = new Set();

export function onAutoSyncState(fn) {
  autoSyncListeners.add(fn);
  return () => autoSyncListeners.delete(fn);
}

function emitAutoSync(event) {
  for (const fn of autoSyncListeners) {
    try {
      fn(event);
    } catch {}
  }
}

export function scheduleAutoSync(delayMs = 4000) {
  scheduleCloudSync(Math.min(delayMs, 1200));
  const config = getWebDAVConfig();
  if (!config.enabled || !config.autoSync) return;
  clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(async () => {
    emitAutoSync({ state: "syncing" });
    try {
      const result = await syncWithWebDAV(config);
      emitAutoSync({ state: "synced", result });
    } catch (err) {
      emitAutoSync({ state: "error", error: err?.message || String(err) });
    }
  }, delayMs);
}
