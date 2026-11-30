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

export function getRemotePaths(config) {
  const base = normalizeBaseUrl(config.url);
  const folderSegs = cleanFolderSegments(config.folder);
  const indexUrl = joinUrl(base, ...folderSegs, "index.json");
  const foldersUrl = joinUrl(base, ...folderSegs, "folders.json");
  const libraryUrl = joinUrl(base, ...folderSegs, "library.excalidrawlib");
  const boardUrl = (id) =>
    joinUrl(base, ...folderSegs, "boards", `${id}.excalidraw`);
  return { indexUrl, foldersUrl, libraryUrl, boardUrl };
}

function getContentTs(entry) {
  if (!entry) return 0;
  return Number(entry.contentUpdatedAt ?? entry.updatedAt ?? 0) || 0;
}

function getTitleTs(entry) {
  if (!entry) return 0;
  return Number(entry.titleUpdatedAt ?? entry.updatedAt ?? 0) || 0;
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
  const { indexUrl, foldersUrl, libraryUrl, boardUrl } = getRemotePaths(config);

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
  //    - Folder assignment compares folderUpdatedAt via isolated folders.json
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
    const localFolderTs = getLocalFolderTs(localBoard);

    const remoteContentTs = remoteDeleted ? 0 : getContentTs(remoteEntry);
    const remoteTitleTs = remoteDeleted ? 0 : getTitleTs(remoteEntry);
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
        const delRes = await davFetch(
          config,
          boardUrl(id),
          { method: "DELETE" },
          fetchFn
        );
        if (
          delRes.status !== 200 &&
          delRes.status !== 204 &&
          delRes.status !== 404
        ) {
          throw new Error(await formatDavError(delRes, `Delete remote ${id}`));
        }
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

    // 3b. Live board merge (content, title, folder resolved independently!)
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

    // Resolve winning drawing content (.excalidraw file)
    let pulledScene = null;
    let pulledFiles = null;
    let mergedContentTs = Math.max(localContentTs, remoteContentTs);

    if (hasLiveRemote && (!hasLiveLocal || remoteContentTs > localContentTs)) {
      const res = await davFetch(config, boardUrl(id), { method: "GET" }, fetchFn);
      if (res.status === 200) {
        const payload = await res.json();
        pulledScene = {
          elements: Array.isArray(payload?.elements) ? payload.elements : [],
          appState: storage.stripAppState(payload?.appState || {}),
        };
        pulledFiles =
          payload?.files && typeof payload.files === "object"
            ? payload.files
            : {};
        mergedContentTs = remoteContentTs;
        pulled += 1;
      } else if (res.status !== 404) {
        throw new Error(await formatDavError(res, `Download board ${id}`));
      }
    } else if (hasLiveLocal && (!hasLiveRemote || localContentTs > remoteContentTs)) {
      const { scene, files } = await storage.loadBoard(id);
      const excalidrawFile = {
        type: "excalidraw",
        version: 2,
        source:
          typeof window !== "undefined" ? window.location.origin : "excalidraw-multi",
        elements: scene?.elements || [],
        appState: storage.stripAppState(scene?.appState || {}),
        files: files || {},
      };
      const putRes = await davFetch(
        config,
        boardUrl(id),
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/vnd.excalidraw+json; charset=utf-8",
          },
          body: JSON.stringify(excalidrawFile),
        },
        fetchFn
      );
      if (!putRes.ok && putRes.status !== 201 && putRes.status !== 204) {
        throw new Error(await formatDavError(putRes, `Upload board ${id}`));
      }
      mergedContentTs = localContentTs;
      pushed += 1;
      indexDirty = true;
    }

    // Build merged board metadata
    const createdAt =
      Math.min(
        ...[localBoard?.createdAt, remoteEntry?.createdAt].filter(
          (n) => Number.isFinite(n) && n > 0
        )
      ) || mergedContentTs || Date.now();

    const mergedMeta = {
      id,
      title: mergedTitle,
      ...(mergedFolderId ? { folderId: mergedFolderId } : {}),
      createdAt,
      updatedAt: mergedContentTs || createdAt,
      contentUpdatedAt: mergedContentTs || createdAt,
      titleUpdatedAt: mergedTitleTs || createdAt,
      ...(mergedFolderTs > 0 ? { folderUpdatedAt: mergedFolderTs } : {}),
    };

    // Persist locally if scene OR metadata updated from remote
    if (pulledScene) {
      await storage.upsertBoardFromRemote(mergedMeta, pulledScene, pulledFiles);
    } else if (hasLiveLocal && (titleFromRemote || folderFromRemote)) {
      await storage.upsertBoardMetaFromRemote(mergedMeta);
    }

    // Persist index.json entry if content or title pushed to remote
    if (
      (hasLiveLocal && (!hasLiveRemote || localContentTs > remoteContentTs)) ||
      titleToRemote
    ) {
      const preservedRemote =
        remoteEntry && !remoteDeleted ? { ...remoteEntry } : {};
      delete preservedRemote.deletedAt;
      nextRemoteBoards[id] = {
        ...preservedRemote,
        id,
        title: mergedTitle,
        createdAt,
        updatedAt: mergedContentTs || createdAt,
        contentUpdatedAt: mergedContentTs || createdAt,
        titleUpdatedAt: mergedTitleTs || createdAt,
      };
      indexDirty = true;
    }

    // Persist board folder assignment exclusively in folders.json
    if (folderToRemote) {
      nextRemoteBoardFolders[id] = {
        folderId: mergedFolderId,
        updatedAt: mergedFolderTs,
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

  // 5b. Write merged index.json if anything changed (preserving unknown fields!)
  if (indexDirty) {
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
