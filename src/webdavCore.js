import { resolveSlugCollisions } from "./slugCore.js";

function encodeBasicAuth(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

export function normalizeBaseUrl(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) throw new Error("Server URL is required.");
  const u = new URL(trimmed);
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  return u.toString();
}

function cleanFolderSegments(folder) {
  return (folder || "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
}

function joinUrl(base, ...segments) {
  const root = normalizeBaseUrl(base);
  const encoded = segments
    .flatMap((s) => s.split("/"))
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return encoded ? `${root}${encoded}` : root;
}

export async function davFetch(config, targetUrl, options = {}, fetchFn = fetch) {
  const method = (options.method || "GET").toUpperCase();
  const headers = {
    Authorization: encodeBasicAuth(config.username || "", config.password || ""),
    ...(options.headers || {}),
  };

  if (config.useProxy) {
    return fetchFn("/api/webdav", {
      method: "POST",
      headers: {
        ...headers,
        "X-WebDAV-URL": targetUrl,
        "X-WebDAV-Method": method,
      },
      body: options.body,
    });
  }

  return fetchFn(targetUrl, {
    method,
    headers,
    body: options.body,
  });
}

export async function formatDavError(res, context) {
  if (res.status === 401) {
    return `${context}: Authentication failed (401). Check your username and password.`;
  }
  if (res.status === 403) {
    return `${context}: Access forbidden (403). Check WebDAV permissions or path.`;
  }
  if (res.status === 429 || res.status === 503) {
    return `${context}: Rate limited by server (${res.status}). Try again shortly.`;
  }
  const text = await res.text().catch(() => "");
  const snippet = text.replace(/<[^>]+>/g, " ").trim().slice(0, 140);
  return `${context}: HTTP ${res.status}${snippet ? ` — ${snippet}` : ""}`;
}

export async function ensureDirectories(config, fetchFn = fetch) {
  const base = normalizeBaseUrl(config.url);
  const segments = [...cleanFolderSegments(config.folder), "boards"];
  const built = [];

  for (const seg of segments) {
    built.push(seg);
    const dirUrl = `${joinUrl(base, ...built)}/`;
    const res = await davFetch(config, dirUrl, { method: "MKCOL" }, fetchFn);
    if (
      res.status === 200 ||
      res.status === 201 ||
      res.status === 204 ||
      res.status === 405
    ) {
      continue;
    }
    throw new Error(await formatDavError(res, `Create folder /${built.join("/")}`));
  }
}

const WINDOWS_RESERVED_BASES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeDavFileBase(title, fallbackId = "board") {
  let base = String(title ?? "")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .trim();

  if (base.length > 80) {
    base = base.slice(0, 80).replace(/\.+$/, "").trim();
  }
  if (!base) {
    base = String(fallbackId || "board");
  }
  if (WINDOWS_RESERVED_BASES.test(base)) {
    base = `${base}_${String(fallbackId || "board").slice(0, 6)}`;
  }
  return base;
}

export function resolveRemoteBoardFileName(
  title,
  id,
  usedLowerNames,
  useTitleFilename = false
) {
  const safeId = String(id || "board");
  const defaultName = `${safeId}.excalidraw`;
  if (!useTitleFilename) {
    usedLowerNames?.add(defaultName.toLowerCase());
    return defaultName;
  }

  const base = sanitizeDavFileBase(title, safeId);
  const candidates = [
    `${base}.excalidraw`,
    `${base}-${safeId.slice(0, 6)}.excalidraw`,
    `${base}-${safeId}.excalidraw`,
  ];

  for (const cand of candidates) {
    const key = cand.toLowerCase();
    if (!usedLowerNames || !usedLowerNames.has(key)) {
      usedLowerNames?.add(key);
      return cand;
    }
  }

  let seq = 2;
  while (true) {
    const cand = `${base}-${safeId}-${seq}.excalidraw`;
    const key = cand.toLowerCase();
    if (!usedLowerNames.has(key)) {
      usedLowerNames.add(key);
      return cand;
    }
    seq += 1;
  }
}

export function getRemotePaths(config) {
  const base = normalizeBaseUrl(config.url);
  const folderSegs = cleanFolderSegments(config.folder);
  const indexUrl = joinUrl(base, ...folderSegs, "index.json");
  const foldersUrl = joinUrl(base, ...folderSegs, "folders.json");
  const libraryUrl = joinUrl(base, ...folderSegs, "library.excalidrawlib");
  const boardFileUrl = (fileName) =>
    joinUrl(base, ...folderSegs, "boards", fileName);
  const boardUrl = (id) => boardFileUrl(`${id}.excalidraw`);
  return { indexUrl, foldersUrl, libraryUrl, boardUrl, boardFileUrl };
}

function getContentTs(entry) {
  if (!entry) return 0;
  return Number(entry.contentUpdatedAt ?? entry.updatedAt ?? 0) || 0;
}

function getTitleTs(entry) {
  if (!entry) return 0;
  return Number(entry.titleUpdatedAt ?? entry.updatedAt ?? 0) || 0;
}

function getSlugTs(entry) {
  if (!entry) return 0;
  if (entry.slugUpdatedAt !== undefined && entry.slugUpdatedAt !== null) {
    return Number(entry.slugUpdatedAt) || 0;
  }
  return entry.slug ? Number(entry.updatedAt || 0) || 0 : 0;
}

function getLocalFolderTs(entry) {
  if (!entry) return 0;
  if (entry.folderUpdatedAt !== undefined && entry.folderUpdatedAt !== null) {
    return Number(entry.folderUpdatedAt) || 0;
  }
  return entry.folderId ? Number(entry.updatedAt || 0) || 0 : 0;
}

export async function runWebDAVSync(config, { fetchFn = fetch, storage, library }) {
  await ensureDirectories(config, fetchFn);
  const { indexUrl, foldersUrl, libraryUrl, boardUrl, boardFileUrl } =
    getRemotePaths(config);
  const useTitleFilename = Boolean(config.useTitleFilename);

  // 1a. Fetch remote index.json (preserving unknown top-level keys for forward compat)
  let remoteIndexRaw = {};
  let remoteIndex = { version: 1, boards: {}, libraryUpdatedAt: 0 };
  let remoteIndexExists = false;
  const idxRes = await davFetch(config, indexUrl, { method: "GET" }, fetchFn);
  if (idxRes.status === 200) {
    remoteIndexExists = true;
    try {
      const parsed = await idxRes.json();
      if (parsed && typeof parsed === "object") {
        remoteIndexRaw = { ...parsed };
        if (parsed.boards && typeof parsed.boards === "object") {
          remoteIndex = {
            version: 1,
            boards: { ...parsed.boards },
            libraryUpdatedAt: Number(parsed.libraryUpdatedAt) || 0,
          };
        }
      }
    } catch {
      remoteIndexRaw = {};
      remoteIndex = { version: 1, boards: {}, libraryUpdatedAt: 0 };
    }
  } else if (idxRes.status !== 404) {
    throw new Error(await formatDavError(idxRes, "Read index.json"));
  }

  // 1b. Fetch isolated remote folders.json (immune to legacy clients rewriting index.json)
  let remoteFoldersRaw = {};
  let remoteFoldersMap = {};
  let remoteBoardFolders = {};
  let remoteFoldersExists = false;
  const fldRes = await davFetch(config, foldersUrl, { method: "GET" }, fetchFn);
  if (fldRes.status === 200) {
    remoteFoldersExists = true;
    try {
      const parsed = await fldRes.json();
      if (parsed && typeof parsed === "object") {
        remoteFoldersRaw = { ...parsed };
        if (parsed.folders && typeof parsed.folders === "object") {
          remoteFoldersMap = { ...parsed.folders };
        }
        if (parsed.boardFolders && typeof parsed.boardFolders === "object") {
          remoteBoardFolders = { ...parsed.boardFolders };
        }
      }
    } catch {
      remoteFoldersRaw = {};
      remoteFoldersMap = {};
      remoteBoardFolders = {};
    }
  } else if (fldRes.status !== 404) {
    throw new Error(await formatDavError(fldRes, "Read folders.json"));
  }

  // Smooth one-time migration seed from legacy index.json.folders / boards[].folderId
  let foldersDirty = false;
  if (remoteIndexRaw.folders && typeof remoteIndexRaw.folders === "object") {
    for (const [fid, fEntry] of Object.entries(remoteIndexRaw.folders)) {
      if (!remoteFoldersMap[fid] && fEntry && typeof fEntry === "object") {
        remoteFoldersMap[fid] = fEntry;
        foldersDirty = true;
      }
    }
  }
  for (const [bid, bEntry] of Object.entries(remoteIndex.boards || {})) {
    if (
      !remoteBoardFolders[bid] &&
      bEntry &&
      typeof bEntry === "object" &&
      !bEntry.deletedAt &&
      bEntry.folderId
    ) {
      remoteBoardFolders[bid] = {
        folderId: bEntry.folderId,
        updatedAt: Number(bEntry.folderUpdatedAt ?? bEntry.updatedAt ?? 0) || 0,
      };
      foldersDirty = true;
    }
  }

  // 2. Load local boards, folders & tombstones
  const [localBoards, localTombstones, localFolders, localFolderTombstones] =
    await Promise.all([
      storage.listBoards(),
      storage.listTombstones(),
      storage.listFolders(),
      storage.listFolderTombstones(),
    ]);
  const localMap = new Map(localBoards.map((b) => [b.id, b]));
  const tombstoneMap = new Map(localTombstones.map((t) => [t.id, t]));
  const localFolderMap = new Map(localFolders.map((f) => [f.id, f]));
  const folderTombMap = new Map(localFolderTombstones.map((t) => [t.id, t]));

  const allIds = new Set([
    ...localMap.keys(),
    ...tombstoneMap.keys(),
    ...Object.keys(remoteIndex.boards || {}),
  ]);
  const allFolderIds = new Set([
    ...localFolderMap.keys(),
    ...folderTombMap.keys(),
    ...Object.keys(remoteFoldersMap || {}),
  ]);

  const nextRemoteBoards = { ...(remoteIndex.boards || {}) };
  const nextRemoteFolders = { ...(remoteFoldersMap || {}) };
  const nextRemoteBoardFolders = { ...(remoteBoardFolders || {}) };
  let pulled = 0;
  let pushed = 0;
  let deletedLocal = 0;
  let deletedRemote = 0;
  let indexDirty = !remoteIndexExists;

  // 2.5 Two-way LWW merge for folders (stored exclusively in folders.json)
  for (const fid of allFolderIds) {
    const lf = localFolderMap.get(fid) || null;
    const lt = folderTombMap.get(fid) || null;
    const rf = remoteFoldersMap?.[fid] || null;

    const localTs = lf ? lf.updatedAt || 0 : lt ? lt.deletedAt || 0 : 0;
    const localDeleted = !lf && Boolean(lt);
    const remoteTs = rf
      ? rf.deletedAt
        ? rf.deletedAt
        : rf.updatedAt || 0
      : 0;
    const remoteDeleted = Boolean(rf?.deletedAt);

    if (rf && remoteTs > localTs) {
      if (remoteDeleted) {
        await storage.deleteFolderFromRemote(fid, remoteTs);
      } else {
        await storage.upsertFolderFromRemote({
          id: fid,
          name: rf.name || "Untitled",
          parentId: rf.parentId || null,
          createdAt: rf.createdAt || remoteTs,
          updatedAt: rf.updatedAt || remoteTs,
        });
      }
    } else if ((lf || lt) && localTs > remoteTs) {
      if (localDeleted) {
        nextRemoteFolders[fid] = { id: fid, deletedAt: localTs };
      } else if (lf) {
        nextRemoteFolders[fid] = {
          id: lf.id,
          name: lf.name,
          parentId: lf.parentId || null,
          createdAt: lf.createdAt,
          updatedAt: lf.updatedAt,
        };
      }
      foldersDirty = true;
    }
  }

  // 3. Field-level two-way LWW merge per board:
  //    - Drawing content (.excalidraw) compares contentUpdatedAt ONLY
  //    - Title compares titleUpdatedAt independently (never uploads stale scene!)
  //    - Custom slug compares slugUpdatedAt independently
  //    - Folder assignment compares folderUpdatedAt via isolated folders.json
  //    - Crash-safe remote filename migration:
  //      * Never delete or overwrite a file still referenced by the last committed
  //        index.json for another board before committing a new index.json.
  //      * Conflicting destinations / filename swaps stage to distinct paths first,
  //        commit index.json, then promote to the final clean filenames, commit
  //        index.json again, and only clean up unreferenced files after commit.
  const committedOwners = new Map(); // lowerFileName -> boardId
  for (const [bid, entry] of Object.entries(remoteIndex.boards || {})) {
    if (!entry || entry.deletedAt) continue;
    const fn = entry.fileName || `${bid}.excalidraw`;
    committedOwners.set(fn.toLowerCase(), bid);
  }

  const livePlans = [];
  const pendingDeletesAfterCommit = new Set();

  for (const id of allIds) {
    const localBoard = localMap.get(id) || null;
    const localTomb = tombstoneMap.get(id) || null;
    const remoteEntry = remoteIndex.boards?.[id] || null;
    const remoteFolderEntry = remoteBoardFolders?.[id] || null;

    const localDeleted = !localBoard && Boolean(localTomb);
    const localDeletedAt = localDeleted ? Number(localTomb.deletedAt) || 0 : 0;
    const remoteDeleted = Boolean(remoteEntry?.deletedAt);
    const remoteDeletedAt = remoteDeleted ? Number(remoteEntry.deletedAt) || 0 : 0;

    const localContentTs = getContentTs(localBoard);
    const localTitleTs = getTitleTs(localBoard);
    const localSlugTs = getSlugTs(localBoard);
    const localFolderTs = getLocalFolderTs(localBoard);

    const remoteContentTs = remoteDeleted ? 0 : getContentTs(remoteEntry);
    const remoteTitleTs = remoteDeleted ? 0 : getTitleTs(remoteEntry);
    const remoteSlugTs = remoteDeleted ? 0 : getSlugTs(remoteEntry);
    const remoteFolderTs = remoteFolderEntry
      ? Number(remoteFolderEntry.updatedAt) || 0
      : 0;

    // 3a. Handle tombstones (delete wins over older content; newer content revives)
    if (remoteDeleted && (!localBoard || remoteDeletedAt >= localContentTs)) {
      if (localBoard || !localTomb || remoteDeletedAt > localDeletedAt) {
        await storage.deleteBoardFromRemote(id, remoteDeletedAt);
        deletedLocal += 1;
      }
      continue;
    }

    if (localDeleted && (!remoteEntry || remoteDeleted || localDeletedAt >= remoteContentTs)) {
      if (remoteEntry && !remoteDeleted) {
        const remoteFileName = remoteEntry.fileName || `${id}.excalidraw`;
        pendingDeletesAfterCommit.add(remoteFileName);
        nextRemoteBoards[id] = { id, deletedAt: localDeletedAt };
        deletedRemote += 1;
        indexDirty = true;
      }
      if (nextRemoteBoardFolders[id]) {
        delete nextRemoteBoardFolders[id];
        foldersDirty = true;
      }
      continue;
    }

    // 3b. Live board metadata resolution (content, title, slug, folder independently)
    const hasLiveLocal = Boolean(localBoard);
    const hasLiveRemote = Boolean(remoteEntry && !remoteDeleted);
    if (!hasLiveLocal && !hasLiveRemote) continue;

    // Resolve winning title
    let mergedTitle;
    let mergedTitleTs;
    let titleFromRemote = false;
    let titleToRemote = false;
    if (hasLiveRemote && (!hasLiveLocal || remoteTitleTs > localTitleTs)) {
      mergedTitle = remoteEntry.title || "Untitled";
      mergedTitleTs = remoteTitleTs;
      titleFromRemote = true;
    } else if (hasLiveLocal && (!hasLiveRemote || localTitleTs > remoteTitleTs)) {
      mergedTitle = localBoard.title || "Untitled";
      mergedTitleTs = localTitleTs;
      titleToRemote = true;
    } else {
      mergedTitle = localBoard?.title || remoteEntry?.title || "Untitled";
      mergedTitleTs = Math.max(localTitleTs, remoteTitleTs);
    }

    // Resolve winning custom slug
    const localSlug = localBoard?.slug || "";
    const remoteSlug = remoteEntry?.slug || "";
    let mergedSlug = localSlug;
    let mergedSlugTs = localSlugTs;
    let slugFromRemote = false;
    let slugToRemote = false;
    if (hasLiveRemote && (!hasLiveLocal || remoteSlugTs > localSlugTs)) {
      mergedSlug = remoteSlug;
      mergedSlugTs = remoteSlugTs;
      slugFromRemote = localSlug !== mergedSlug || (mergedSlugTs > 0 && mergedSlugTs !== localSlugTs);
    } else if (hasLiveLocal && (!hasLiveRemote || localSlugTs > remoteSlugTs)) {
      mergedSlug = localSlug;
      mergedSlugTs = localSlugTs;
      slugToRemote = Boolean(localSlug || remoteSlug || localSlugTs > 0);
    } else {
      mergedSlug = localSlug || remoteSlug || "";
      mergedSlugTs = Math.max(localSlugTs, remoteSlugTs);
    }

    // Resolve winning folder assignment (isolated in folders.json)
    const localFolderId = localBoard?.folderId || null;
    const remoteFolderId = remoteFolderEntry?.folderId || null;
    let mergedFolderId = localFolderId;
    let mergedFolderTs = localFolderTs;
    let folderFromRemote = false;
    let folderToRemote = false;
    if (remoteFolderEntry && remoteFolderTs > localFolderTs) {
      mergedFolderId = remoteFolderId;
      mergedFolderTs = remoteFolderTs;
      folderFromRemote = true;
    } else if (
      hasLiveLocal &&
      (localFolderTs > remoteFolderTs ||
        (localFolderId && !remoteFolderEntry))
    ) {
      mergedFolderId = localFolderId;
      mergedFolderTs = localFolderTs || localContentTs || Date.now();
      folderToRemote = true;
    } else {
      mergedFolderId = localFolderId ?? remoteFolderId ?? null;
      mergedFolderTs = Math.max(localFolderTs, remoteFolderTs);
    }

    let contentAction = "equal";
    if (hasLiveRemote && (!hasLiveLocal || remoteContentTs > localContentTs)) {
      contentAction = "pull";
    } else if (hasLiveLocal && (!hasLiveRemote || localContentTs > remoteContentTs)) {
      contentAction = "push";
    }

    const mergedContentTs =
      contentAction === "pull"
        ? remoteContentTs
        : contentAction === "push"
          ? localContentTs
          : Math.max(localContentTs, remoteContentTs);

    const createdAt =
      Math.min(
        ...[localBoard?.createdAt, remoteEntry?.createdAt].filter(
          (n) => Number.isFinite(n) && n > 0
        )
      ) || mergedContentTs || Date.now();

    const currentRemoteFileName =
      hasLiveRemote && remoteEntry.fileName
        ? remoteEntry.fileName
        : `${id}.excalidraw`;

    livePlans.push({
      id,
      localBoard,
      remoteEntry,
      hasLiveLocal,
      hasLiveRemote,
      mergedTitle,
      mergedTitleTs,
      titleFromRemote,
      titleToRemote,
      mergedSlug,
      mergedSlugTs,
      slugFromRemote,
      slugToRemote,
      mergedFolderId,
      mergedFolderTs,
      folderFromRemote,
      folderToRemote,
      contentAction,
      mergedContentTs,
      createdAt,
      currentRemoteFileName,
      desiredFileName: currentRemoteFileName,
      pulledScene: null,
      pulledFiles: null,
      uploadPayload: null,
    });
  }

  // 3b.5 Deterministically resolve any custom slug collisions across live boards
  //      (e.g. two offline devices picked the same slug for different boards)
  const slugResolutions = resolveSlugCollisions(
    livePlans.map((p) => ({
      id: p.id,
      slug: p.mergedSlug,
      slugUpdatedAt: p.mergedSlugTs,
      createdAt: p.createdAt,
    }))
  );
  for (const plan of livePlans) {
    const res = slugResolutions.get(plan.id);
    if (res?.cleared) {
      plan.mergedSlug = "";
      plan.mergedSlugTs = res.nextSlugUpdatedAt;
      plan.slugFromRemote = true;
      plan.slugToRemote = true;
    }
  }

  // 3c. Deterministically assign target remote filenames across all live boards
  livePlans.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const usedLowerNames = new Set();
  for (const plan of livePlans) {
    if (useTitleFilename) {
      plan.desiredFileName = resolveRemoteBoardFileName(
        plan.mergedTitle,
        plan.id,
        usedLowerNames,
        true
      );
    } else if (plan.hasLiveRemote && plan.remoteEntry?.fileName) {
      // Preserve existing titled remote file when this device uses default ID mode
      plan.desiredFileName = plan.remoteEntry.fileName;
      usedLowerNames.add(plan.desiredFileName.toLowerCase());
    } else {
      plan.desiredFileName = resolveRemoteBoardFileName(
        plan.mergedTitle,
        plan.id,
        usedLowerNames,
        false
      );
    }
  }

  const fetchRemoteBoardPayload = async (plan) => {
    let res = await davFetch(
      config,
      boardFileUrl(plan.currentRemoteFileName),
      { method: "GET" },
      fetchFn
    );
    if (
      res.status === 404 &&
      plan.currentRemoteFileName !== `${plan.id}.excalidraw`
    ) {
      res = await davFetch(config, boardUrl(plan.id), { method: "GET" }, fetchFn);
    }
    return res;
  };

  // 3d. Phase 1 I/O: perform all GETs (pulls & migration reads) BEFORE any PUT
  for (const plan of livePlans) {
    const needsRenameMigration =
      useTitleFilename &&
      plan.hasLiveRemote &&
      plan.desiredFileName !== plan.currentRemoteFileName;
    plan.needsRenameMigration = needsRenameMigration;

    if (plan.contentAction === "pull") {
      const res = await fetchRemoteBoardPayload(plan);
      if (res.status === 200) {
        const payload = await res.json();
        plan.pulledScene = {
          elements: Array.isArray(payload?.elements) ? payload.elements : [],
          appState: storage.stripAppState(payload?.appState || {}),
        };
        plan.pulledFiles =
          payload?.files && typeof payload.files === "object"
            ? payload.files
            : {};
        pulled += 1;
        if (needsRenameMigration) {
          plan.uploadPayload = {
            scene: plan.pulledScene,
            files: plan.pulledFiles,
          };
        }
      } else if (res.status !== 404) {
        throw new Error(await formatDavError(res, `Download board ${plan.id}`));
      }
    } else if (plan.contentAction === "push") {
      const { scene, files } = await storage.loadBoard(plan.id);
      plan.uploadPayload = { scene, files };
    } else if (needsRenameMigration) {
      const { scene, files } = await storage.loadBoard(plan.id);
      if (scene) {
        plan.uploadPayload = { scene, files };
      } else {
        const res = await fetchRemoteBoardPayload(plan);
        if (res.status === 200) {
          const payload = await res.json();
          plan.uploadPayload = {
            scene: {
              elements: Array.isArray(payload?.elements) ? payload.elements : [],
              appState: storage.stripAppState(payload?.appState || {}),
            },
            files:
              payload?.files && typeof payload.files === "object"
                ? payload.files
                : {},
          };
        } else if (res.status !== 404) {
          throw new Error(await formatDavError(res, `Read board ${plan.id} for rename`));
        }
      }
    }
  }

  // 3e. Phase 2 I/O: upload to non-conflicting paths first (staging any
  //     destination still referenced by another board in the committed index)
  const reservedStagingLower = new Set([
    ...committedOwners.keys(),
    ...usedLowerNames,
  ]);
  const pickStagingFileName = (plan) => {
    const base = sanitizeDavFileBase(plan.mergedTitle, plan.id);
    const shortId = String(plan.id || "board").slice(0, 6);
    const candidates = [
      `${base}-${shortId}.excalidraw`,
      `${base}-stage-${shortId}.excalidraw`,
      `${base}-stage-${plan.id}.excalidraw`,
    ];
    for (const cand of candidates) {
      const key = cand.toLowerCase();
      if (!reservedStagingLower.has(key)) {
        reservedStagingLower.add(key);
        return cand;
      }
    }
    let seq = 2;
    while (true) {
      const cand = `${base}-stage-${plan.id}-${seq}.excalidraw`;
      const key = cand.toLowerCase();
      if (!reservedStagingLower.has(key)) {
        reservedStagingLower.add(key);
        return cand;
      }
      seq += 1;
    }
  };

  const buildExcalidrawBody = (uploadPayload) => {
    const { scene, files } = uploadPayload;
    return JSON.stringify({
      type: "excalidraw",
      version: 2,
      source:
        typeof window !== "undefined" ? window.location.origin : "excalidraw-multi",
      elements: scene?.elements || [],
      appState: storage.stripAppState(scene?.appState || {}),
      files: files || {},
    });
  };

  const uploadBoardFile = async (fileName, body, boardId) => {
    const putRes = await davFetch(
      config,
      boardFileUrl(fileName),
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/vnd.excalidraw+json; charset=utf-8",
        },
        body,
      },
      fetchFn
    );
    if (!putRes.ok && putRes.status !== 201 && putRes.status !== 204) {
      throw new Error(await formatDavError(putRes, `Upload board ${boardId}`));
    }
  };

  const stagedPlans = [];
  for (const plan of livePlans) {
    let committedFileName = plan.desiredFileName;

    if (plan.uploadPayload) {
      const existingOwner = committedOwners.get(plan.desiredFileName.toLowerCase());
      const conflictsWithCommitted =
        Boolean(existingOwner) && existingOwner !== plan.id;

      plan.uploadBody = buildExcalidrawBody(plan.uploadPayload);

      if (conflictsWithCommitted) {
        committedFileName = pickStagingFileName(plan);
        plan.stagedFileName = committedFileName;
        stagedPlans.push(plan);
      }

      await uploadBoardFile(committedFileName, plan.uploadBody, plan.id);

      if (plan.contentAction === "push") {
        pushed += 1;
      }
      if (
        plan.hasLiveRemote &&
        plan.currentRemoteFileName.toLowerCase() !== committedFileName.toLowerCase()
      ) {
        pendingDeletesAfterCommit.add(plan.currentRemoteFileName);
      }
      indexDirty = true;
    }

    // Build merged board metadata
    const mergedMeta = {
      id: plan.id,
      title: plan.mergedTitle,
      ...(plan.mergedSlug ? { slug: plan.mergedSlug } : {}),
      ...(plan.mergedSlugTs > 0 ? { slugUpdatedAt: plan.mergedSlugTs } : {}),
      ...(plan.mergedFolderId ? { folderId: plan.mergedFolderId } : {}),
      createdAt: plan.createdAt,
      updatedAt: plan.mergedContentTs || plan.createdAt,
      contentUpdatedAt: plan.mergedContentTs || plan.createdAt,
      titleUpdatedAt: plan.mergedTitleTs || plan.createdAt,
      ...(plan.mergedFolderTs > 0 ? { folderUpdatedAt: plan.mergedFolderTs } : {}),
    };

    // Persist locally if scene OR metadata updated from remote
    if (plan.pulledScene) {
      await storage.upsertBoardFromRemote(
        mergedMeta,
        plan.pulledScene,
        plan.pulledFiles
      );
    } else if (
      plan.hasLiveLocal &&
      (plan.titleFromRemote || plan.folderFromRemote || plan.slugFromRemote)
    ) {
      await storage.upsertBoardMetaFromRemote(mergedMeta);
    }

    // Persist index.json entry if content, title, slug, or filename changed
    const fileNameChanged =
      plan.uploadPayload &&
      (committedFileName !== (plan.remoteEntry?.fileName || `${plan.id}.excalidraw`));
    if (
      plan.contentAction === "push" ||
      plan.titleToRemote ||
      plan.slugToRemote ||
      plan.needsRenameMigration ||
      fileNameChanged
    ) {
      const preservedRemote =
        plan.remoteEntry && !plan.remoteEntry.deletedAt
          ? { ...plan.remoteEntry }
          : {};
      delete preservedRemote.deletedAt;
      if (plan.mergedSlug) {
        preservedRemote.slug = plan.mergedSlug;
      } else {
        delete preservedRemote.slug;
      }
      if (plan.mergedSlugTs > 0) {
        preservedRemote.slugUpdatedAt = plan.mergedSlugTs;
      }
      if (committedFileName !== `${plan.id}.excalidraw`) {
        preservedRemote.fileName = committedFileName;
      } else {
        delete preservedRemote.fileName;
      }
      nextRemoteBoards[plan.id] = {
        ...preservedRemote,
        id: plan.id,
        title: plan.mergedTitle,
        createdAt: plan.createdAt,
        updatedAt: plan.mergedContentTs || plan.createdAt,
        contentUpdatedAt: plan.mergedContentTs || plan.createdAt,
        titleUpdatedAt: plan.mergedTitleTs || plan.createdAt,
      };
      indexDirty = true;
    }

    // Persist board folder assignment exclusively in folders.json
    if (plan.folderToRemote) {
      nextRemoteBoardFolders[plan.id] = {
        folderId: plan.mergedFolderId,
        updatedAt: plan.mergedFolderTs,
      };
      foldersDirty = true;
    }
  }

  // 4. Two-way sync for Excalidraw library (library.excalidrawlib)
  let nextLibraryUpdatedAt = remoteIndex.libraryUpdatedAt || 0;
  let librarySynced = false;

  if (library) {
    const localLib = await storage.loadLibraryData();
    const localLibItems = localLib.libraryItems || [];
    const localLibTs = localLib.updatedAt || 0;
    const remoteLibTs = remoteIndex.libraryUpdatedAt || 0;

    if (remoteLibTs > localLibTs) {
      const libRes = await davFetch(config, libraryUrl, { method: "GET" }, fetchFn);
      if (libRes.status === 200) {
        let remoteItems = [];
        try {
          const parsed = await libRes.json();
          const raw = parsed?.libraryItems || parsed?.library || [];
          remoteItems = library.restoreLibraryItems(raw, "published");
        } catch {
          remoteItems = [];
        }
        const merged = library.mergeLibraryItems(localLibItems, remoteItems);
        const remoteIdSet = new Set(remoteItems.map((it) => it.id));
        const localAdded = merged.some((it) => !remoteIdSet.has(it.id));

        if (localAdded) {
          const now = Date.now();
          await storage.saveLibraryData(merged, now);
          const putLib = await davFetch(
            config,
            libraryUrl,
            {
              method: "PUT",
              headers: {
                "Content-Type": "application/vnd.excalidrawlib+json; charset=utf-8",
              },
              body: library.serializeLibraryAsJSON(merged),
            },
            fetchFn
          );
          if (!putLib.ok && putLib.status !== 201 && putLib.status !== 204) {
            throw new Error(await formatDavError(putLib, "Upload library"));
          }
          nextLibraryUpdatedAt = now;
          indexDirty = true;
        } else {
          await storage.saveLibraryData(merged, remoteLibTs);
        }
        librarySynced = true;
      } else if (libRes.status !== 404) {
        throw new Error(await formatDavError(libRes, "Download library"));
      }
    } else if (localLibTs > remoteLibTs && (localLibItems.length > 0 || remoteLibTs > 0)) {
      const putLib = await davFetch(
        config,
        libraryUrl,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/vnd.excalidrawlib+json; charset=utf-8",
          },
          body: library.serializeLibraryAsJSON(localLibItems),
        },
        fetchFn
      );
      if (!putLib.ok && putLib.status !== 201 && putLib.status !== 204) {
        throw new Error(await formatDavError(putLib, "Upload library"));
      }
      nextLibraryUpdatedAt = localLibTs;
      indexDirty = true;
      librarySynced = true;
    }
  }

  // 5a. Write isolated folders.json whenever folders or board folder assignments changed
  const hasAnyFolderData =
    Object.keys(nextRemoteFolders).length > 0 ||
    Object.keys(nextRemoteBoardFolders).length > 0;
  if (foldersDirty || (!remoteFoldersExists && hasAnyFolderData)) {
    const putFld = await davFetch(
      config,
      foldersUrl,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(
          {
            ...remoteFoldersRaw,
            version: 1,
            updatedAt: Date.now(),
            folders: nextRemoteFolders,
            boardFolders: nextRemoteBoardFolders,
          },
          null,
          2
        ),
      },
      fetchFn
    );
    if (!putFld.ok && putFld.status !== 201 && putFld.status !== 204) {
      throw new Error(await formatDavError(putFld, "Save folders.json"));
    }
  }

  const commitIndexJson = async () => {
    const putIdx = await davFetch(
      config,
      indexUrl,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(
          {
            ...remoteIndexRaw,
            version: 1,
            updatedAt: Date.now(),
            libraryUpdatedAt: nextLibraryUpdatedAt,
            boards: nextRemoteBoards,
          },
          null,
          2
        ),
      },
      fetchFn
    );
    if (!putIdx.ok && putIdx.status !== 201 && putIdx.status !== 204) {
      throw new Error(await formatDavError(putIdx, "Save index.json"));
    }
  };

  // 5b. Commit 1: write merged index.json BEFORE deleting or overwriting any
  //     file referenced by the previously committed index.json
  if (indexDirty) {
    await commitIndexJson();
  }

  // 5c. Promote staged files (from conflicting destinations / swaps) to their
  //     clean target filenames now that Commit 1 no longer points at them,
  //     then commit index.json again before deleting staging files.
  if (stagedPlans.length > 0) {
    for (const plan of stagedPlans) {
      await uploadBoardFile(plan.desiredFileName, plan.uploadBody, plan.id);
      const entry = nextRemoteBoards[plan.id];
      if (entry && !entry.deletedAt) {
        if (plan.desiredFileName !== `${plan.id}.excalidraw`) {
          entry.fileName = plan.desiredFileName;
        } else {
          delete entry.fileName;
        }
      }
      if (plan.stagedFileName) {
        pendingDeletesAfterCommit.add(plan.stagedFileName);
      }
    }
    await commitIndexJson();
  }

  // 5d. Post-commit cleanup: delete stale old / tombstoned / staged remote files
  //     ONLY after the updated index.json has been confirmed on the server.
  if (pendingDeletesAfterCommit.size > 0) {
    const activeFinalLower = new Set();
    for (const entry of Object.values(nextRemoteBoards)) {
      if (!entry || entry.deletedAt) continue;
      const fn = entry.fileName || `${entry.id}.excalidraw`;
      activeFinalLower.add(fn.toLowerCase());
    }
    for (const oldFile of pendingDeletesAfterCommit) {
      if (activeFinalLower.has(oldFile.toLowerCase())) continue;
      try {
        await davFetch(
          config,
          boardFileUrl(oldFile),
          { method: "DELETE" },
          fetchFn
        );
      } catch {}
    }
  }

  return {
    pulled,
    pushed,
    deletedLocal,
    deletedRemote,
    librarySynced,
    timestamp: Date.now(),
  };
}
