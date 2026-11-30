import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveRemoteBoardFileName,
  runWebDAVSync,
  sanitizeDavFileBase,
} from "../src/webdavCore.js";

function createMockDavServer(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const log = [];

  const fetchFn = async (url, options = {}) => {
    const method = (options.method || "GET").toUpperCase();
    const pathname = decodeURIComponent(new URL(url).pathname);
    log.push(`${method} ${pathname}`);

    if (method === "MKCOL") {
      return new Response("", { status: 201 });
    }
    if (method === "GET") {
      if (!files.has(pathname)) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(files.get(pathname), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "PUT") {
      files.set(pathname, String(options.body ?? ""));
      return new Response("", { status: 201 });
    }
    if (method === "DELETE") {
      if (!files.has(pathname)) {
        return new Response("Not Found", { status: 404 });
      }
      files.delete(pathname);
      return new Response(null, { status: 204 });
    }
    return new Response("Method Not Allowed", { status: 405 });
  };

  return { files, log, fetchFn };
}

function createMemoryStorage({ boards = [], scenes = {}, tombstones = [] } = {}) {
  const boardMap = new Map(boards.map((b) => [b.id, { ...b }]));
  const sceneMap = new Map(Object.entries(scenes));
  const tombMap = new Map(tombstones.map((t) => [t.id, { ...t }]));

  return {
    boardMap,
    sceneMap,
    tombMap,
    storage: {
      listBoards: async () => Array.from(boardMap.values()),
      listTombstones: async () => Array.from(tombMap.values()),
      listFolders: async () => [],
      listFolderTombstones: async () => [],
      loadBoard: async (id) => ({
        scene: sceneMap.get(id) || { elements: [], appState: {} },
        files: {},
      }),
      upsertBoardFromRemote: async (meta, scene) => {
        boardMap.set(meta.id, { ...meta });
        tombMap.delete(meta.id);
        sceneMap.set(meta.id, scene);
      },
      upsertBoardMetaFromRemote: async (meta) => {
        boardMap.set(meta.id, { ...meta });
        tombMap.delete(meta.id);
      },
      deleteBoardFromRemote: async (id, deletedAt) => {
        boardMap.delete(id);
        sceneMap.delete(id);
        tombMap.set(id, { id, deletedAt });
      },
      upsertFolderFromRemote: async () => {},
      deleteFolderFromRemote: async () => {},
      loadLibraryData: async () => ({ libraryItems: [], updatedAt: 0 }),
      saveLibraryData: async () => {},
      stripAppState: (s) => ({ ...(s || {}) }),
    },
  };
}

const BASE_CONFIG = {
  url: "https://dav.example.test/dav/",
  username: "u",
  password: "p",
  folder: "excalidraw",
  useProxy: false,
  useTitleFilename: true,
};

test("sanitizeDavFileBase & resolveRemoteBoardFileName handle special chars and duplicates", () => {
  assert.equal(sanitizeDavFileBase("会议/纪要:2026*", "id1"), "会议_纪要_2026_");
  assert.equal(sanitizeDavFileBase("   ...   ", "id1"), "id1");
  assert.equal(sanitizeDavFileBase("CON", "id1"), "CON_id1");

  const used = new Set();
  assert.equal(
    resolveRemoteBoardFileName("产品规划", "aaa111", used, true),
    "产品规划.excalidraw"
  );
  assert.equal(
    resolveRemoteBoardFileName("产品规划", "bbb222", used, true),
    "产品规划-bbb222.excalidraw"
  );
  assert.equal(
    resolveRemoteBoardFileName("产品规划", "ccc333", new Set(), false),
    "ccc333.excalidraw"
  );
});

test("WebDAV sync saves files using board title, disambiguates duplicates, and syncs custom slug", async () => {
  const dav = createMockDavServer();
  const mem = createMemoryStorage({
    boards: [
      {
        id: "b1",
        title: "架构设计",
        slug: "arch-v1",
        slugUpdatedAt: 200,
        createdAt: 100,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 200,
      },
      {
        id: "b2",
        title: "架构设计",
        createdAt: 150,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 200,
      },
    ],
    scenes: {
      b1: { elements: [{ id: "e1", type: "text", text: "One" }], appState: {} },
      b2: { elements: [{ id: "e2", type: "text", text: "Two" }], appState: {} },
    },
  });

  await runWebDAVSync(BASE_CONFIG, {
    fetchFn: dav.fetchFn,
    storage: mem.storage,
  });

  assert.ok(dav.files.has("/dav/excalidraw/boards/架构设计.excalidraw"));
  assert.ok(dav.files.has("/dav/excalidraw/boards/架构设计-b2.excalidraw"));
  const idx = JSON.parse(dav.files.get("/dav/excalidraw/index.json"));
  assert.equal(idx.boards.b1.fileName, "架构设计.excalidraw");
  assert.equal(idx.boards.b1.slug, "arch-v1");
  assert.equal(idx.boards.b2.fileName, "架构设计-b2.excalidraw");

  // Second device (even with useTitleFilename: false) downloads titled files and slug cleanly
  const mem2 = createMemoryStorage();
  await runWebDAVSync(
    { ...BASE_CONFIG, useTitleFilename: false },
    { fetchFn: dav.fetchFn, storage: mem2.storage }
  );
  assert.equal(mem2.boardMap.get("b1")?.slug, "arch-v1");
  assert.equal(mem2.sceneMap.get("b1")?.elements?.[0]?.text, "One");
  assert.equal(mem2.sceneMap.get("b2")?.elements?.[0]?.text, "Two");
  // Secondary device with default setting did not delete or thrash titled files
  assert.ok(dav.files.has("/dav/excalidraw/boards/架构设计.excalidraw"));
});

test("WebDAV rename migrates file without overwriting newer remote content, and swaps safely", async () => {
  const dav = createMockDavServer({
    "/dav/excalidraw/index.json": JSON.stringify({
      version: 1,
      boards: {
        b1: {
          id: "b1",
          title: "Alpha",
          fileName: "Alpha.excalidraw",
          createdAt: 100,
          updatedAt: 500,
          contentUpdatedAt: 500, // Remote drawing is NEWER than local!
          titleUpdatedAt: 100,
        },
        b2: {
          id: "b2",
          title: "Beta",
          fileName: "Beta.excalidraw",
          createdAt: 110,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 110,
        },
      },
    }),
    "/dav/excalidraw/boards/Alpha.excalidraw": JSON.stringify({
      type: "excalidraw",
      elements: [{ id: "remote-newer", type: "text", text: "NEW REMOTE ART" }],
      appState: {},
      files: {},
    }),
    "/dav/excalidraw/boards/Beta.excalidraw": JSON.stringify({
      type: "excalidraw",
      elements: [{ id: "beta-art", type: "text", text: "BETA ART" }],
      appState: {},
      files: {},
    }),
  });

  // Local device swapped titles: b1 -> Beta, b2 -> Alpha (while b1 has STALE local scene)
  const mem = createMemoryStorage({
    boards: [
      {
        id: "b1",
        title: "Beta",
        createdAt: 100,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 600,
      },
      {
        id: "b2",
        title: "Alpha",
        createdAt: 110,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 600,
      },
    ],
    scenes: {
      b1: { elements: [{ id: "stale", type: "text", text: "STALE LOCAL" }], appState: {} },
      b2: { elements: [{ id: "beta-art", type: "text", text: "BETA ART" }], appState: {} },
    },
  });

  await runWebDAVSync(BASE_CONFIG, {
    fetchFn: dav.fetchFn,
    storage: mem.storage,
  });

  // b1 moved to Beta.excalidraw WITH THE NEWER REMOTE ART (not stale local!)
  const betaRemote = JSON.parse(dav.files.get("/dav/excalidraw/boards/Beta.excalidraw"));
  const alphaRemote = JSON.parse(dav.files.get("/dav/excalidraw/boards/Alpha.excalidraw"));
  assert.equal(betaRemote.elements[0].text, "NEW REMOTE ART");
  assert.equal(alphaRemote.elements[0].text, "BETA ART");
  assert.equal(mem.sceneMap.get("b1").elements[0].text, "NEW REMOTE ART");

  const idx = JSON.parse(dav.files.get("/dav/excalidraw/index.json"));
  assert.equal(idx.boards.b1.fileName, "Beta.excalidraw");
  assert.equal(idx.boards.b2.fileName, "Alpha.excalidraw");
});

test("WebDAV local delete removes titled remote file cleanly", async () => {
  const dav = createMockDavServer({
    "/dav/excalidraw/index.json": JSON.stringify({
      version: 1,
      boards: {
        b1: {
          id: "b1",
          title: "周报",
          fileName: "周报.excalidraw",
          createdAt: 100,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 200,
        },
      },
    }),
    "/dav/excalidraw/boards/周报.excalidraw": JSON.stringify({
      type: "excalidraw",
      elements: [],
      appState: {},
      files: {},
    }),
  });

  const mem = createMemoryStorage({
    tombstones: [{ id: "b1", deletedAt: 300 }],
  });

  const res = await runWebDAVSync(BASE_CONFIG, {
    fetchFn: dav.fetchFn,
    storage: mem.storage,
  });
  assert.equal(res.deletedRemote, 1);
  assert.equal(dav.files.has("/dav/excalidraw/boards/周报.excalidraw"), false);
});

test("WebDAV single board rename uploads new titled file and deletes stale old file", async () => {
  const dav = createMockDavServer({
    "/dav/excalidraw/index.json": JSON.stringify({
      version: 1,
      boards: {
        b1: {
          id: "b1",
          title: "旧标题",
          fileName: "旧标题.excalidraw",
          createdAt: 100,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 200,
        },
      },
    }),
    "/dav/excalidraw/boards/旧标题.excalidraw": JSON.stringify({
      type: "excalidraw",
      elements: [{ id: "e1", type: "text", text: "Keep me" }],
      appState: {},
      files: {},
    }),
  });

  const mem = createMemoryStorage({
    boards: [
      {
        id: "b1",
        title: "新标题",
        createdAt: 100,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 300,
      },
    ],
    scenes: {
      b1: { elements: [{ id: "e1", type: "text", text: "Keep me" }], appState: {} },
    },
  });

  await runWebDAVSync(BASE_CONFIG, {
    fetchFn: dav.fetchFn,
    storage: mem.storage,
  });

  assert.equal(dav.files.has("/dav/excalidraw/boards/新标题.excalidraw"), true);
  assert.equal(dav.files.has("/dav/excalidraw/boards/旧标题.excalidraw"), false);
  const idx = JSON.parse(dav.files.get("/dav/excalidraw/index.json"));
  assert.equal(idx.boards.b1.fileName, "新标题.excalidraw");
});

test("Issue #5 regression: failed index PUT during rename keeps Old.excalidraw intact for fresh clients", async () => {
  const dav = createMockDavServer({
    "/dav/excalidraw/index.json": JSON.stringify({
      version: 1,
      boards: {
        b1: {
          id: "b1",
          title: "Old",
          fileName: "Old.excalidraw",
          createdAt: 100,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 200,
        },
      },
    }),
    "/dav/excalidraw/boards/Old.excalidraw": JSON.stringify({
      type: "excalidraw",
      elements: [{ id: "e1", type: "text", text: "Important note" }],
      appState: {},
      files: {},
    }),
  });

  const mem = createMemoryStorage({
    boards: [
      {
        id: "b1",
        title: "New",
        createdAt: 100,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 300,
      },
    ],
    scenes: {
      b1: { elements: [{ id: "e1", type: "text", text: "Important note" }], appState: {} },
    },
  });

  // Simulate HTTP 503 on PUT index.json
  const failingFetch = async (url, options = {}) => {
    const method = (options.method || "GET").toUpperCase();
    const pathname = decodeURIComponent(new URL(url).pathname);
    if (method === "PUT" && pathname === "/dav/excalidraw/index.json") {
      return new Response("Service Unavailable", { status: 503 });
    }
    return dav.fetchFn(url, options);
  };

  await assert.rejects(
    () => runWebDAVSync(BASE_CONFIG, { fetchFn: failingFetch, storage: mem.storage }),
    /503/
  );

  // Old.excalidraw must STILL exist because index.json failed to commit!
  assert.equal(dav.files.has("/dav/excalidraw/boards/Old.excalidraw"), true);

  // A fresh client with empty local storage can still pull the board completely
  const freshClient = createMemoryStorage();
  const pullRes = await runWebDAVSync(
    { ...BASE_CONFIG, useTitleFilename: false },
    { fetchFn: dav.fetchFn, storage: freshClient.storage }
  );
  assert.equal(pullRes.pulled, 1);
  assert.equal(freshClient.boardMap.get("b1")?.title, "Old");
  assert.equal(
    freshClient.sceneMap.get("b1")?.elements?.[0]?.text,
    "Important note"
  );
});

test("Issue #5 regression: filename swap stages writes so 503 on Commit 1 or Commit 2 never corrupts committed index", async () => {
  const makeInitialServer = () =>
    createMockDavServer({
      "/dav/excalidraw/index.json": JSON.stringify({
        version: 1,
        boards: {
          b1: {
            id: "b1",
            title: "Alpha",
            fileName: "Alpha.excalidraw",
            createdAt: 100,
            updatedAt: 200,
            contentUpdatedAt: 200,
            titleUpdatedAt: 100,
          },
          b2: {
            id: "b2",
            title: "Beta",
            fileName: "Beta.excalidraw",
            createdAt: 110,
            updatedAt: 200,
            contentUpdatedAt: 200,
            titleUpdatedAt: 110,
          },
        },
      }),
      "/dav/excalidraw/boards/Alpha.excalidraw": JSON.stringify({
        type: "excalidraw",
        elements: [{ id: "a1", type: "text", text: "ALPHA ART" }],
        appState: {},
        files: {},
      }),
      "/dav/excalidraw/boards/Beta.excalidraw": JSON.stringify({
        type: "excalidraw",
        elements: [{ id: "b2", type: "text", text: "BETA ART" }],
        appState: {},
        files: {},
      }),
    });

  const makeSwapClient = () =>
    createMemoryStorage({
      boards: [
        {
          id: "b1",
          title: "Beta",
          createdAt: 100,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 500,
        },
        {
          id: "b2",
          title: "Alpha",
          createdAt: 110,
          updatedAt: 200,
          contentUpdatedAt: 200,
          titleUpdatedAt: 500,
        },
      ],
      scenes: {
        b1: { elements: [{ id: "a1", type: "text", text: "ALPHA ART" }], appState: {} },
        b2: { elements: [{ id: "b2", type: "text", text: "BETA ART" }], appState: {} },
      },
    });

  // Case A: Fail Commit 1 (first index.json PUT) with 503
  const dav1 = makeInitialServer();
  const mem1 = makeSwapClient();
  const failCommit1 = async (url, options = {}) => {
    const method = (options.method || "GET").toUpperCase();
    const pathname = decodeURIComponent(new URL(url).pathname);
    if (method === "PUT" && pathname === "/dav/excalidraw/index.json") {
      return new Response("Unavailable", { status: 503 });
    }
    return dav1.fetchFn(url, options);
  };
  await assert.rejects(
    () => runWebDAVSync(BASE_CONFIG, { fetchFn: failCommit1, storage: mem1.storage }),
    /503/
  );
  // Fresh client sees uncorrupted pre-swap committed state!
  const fresh1 = createMemoryStorage();
  await runWebDAVSync(
    { ...BASE_CONFIG, useTitleFilename: false },
    { fetchFn: dav1.fetchFn, storage: fresh1.storage }
  );
  assert.equal(fresh1.sceneMap.get("b1")?.elements?.[0]?.text, "ALPHA ART");
  assert.equal(fresh1.sceneMap.get("b2")?.elements?.[0]?.text, "BETA ART");

  // Case B: Allow Commit 1, fail Commit 2 (second index.json PUT) with 503
  const dav2 = makeInitialServer();
  const mem2 = makeSwapClient();
  let indexPutCount = 0;
  const failCommit2 = async (url, options = {}) => {
    const method = (options.method || "GET").toUpperCase();
    const pathname = decodeURIComponent(new URL(url).pathname);
    if (method === "PUT" && pathname === "/dav/excalidraw/index.json") {
      indexPutCount += 1;
      if (indexPutCount === 2) {
        return new Response("Unavailable", { status: 503 });
      }
    }
    return dav2.fetchFn(url, options);
  };
  await assert.rejects(
    () => runWebDAVSync(BASE_CONFIG, { fetchFn: failCommit2, storage: mem2.storage }),
    /503/
  );
  // Commit 1 pointed to staged files which are NOT deleted yet -> fresh client pulls both cleanly!
  const fresh2 = createMemoryStorage();
  await runWebDAVSync(
    { ...BASE_CONFIG, useTitleFilename: false },
    { fetchFn: dav2.fetchFn, storage: fresh2.storage }
  );
  assert.equal(fresh2.boardMap.get("b1")?.title, "Beta");
  assert.equal(fresh2.boardMap.get("b2")?.title, "Alpha");
  assert.equal(fresh2.sceneMap.get("b1")?.elements?.[0]?.text, "ALPHA ART");
  assert.equal(fresh2.sceneMap.get("b2")?.elements?.[0]?.text, "BETA ART");
});

test("Issue #6 regression: two offline devices picking the same custom slug converge to one unambiguous owner across A->B->A sync", async () => {
  const dav = createMockDavServer();

  // Device A has Board A with slug "notes" (earlier)
  const devA = createMemoryStorage({
    boards: [
      {
        id: "boardA",
        title: "Device A Notes",
        slug: "notes",
        slugUpdatedAt: 100,
        createdAt: 100,
        updatedAt: 100,
        contentUpdatedAt: 100,
        titleUpdatedAt: 100,
      },
    ],
    scenes: {
      boardA: { elements: [{ id: "eA", type: "text", text: "A" }], appState: {} },
    },
  });

  // Device B offline also chooses slug "notes" for Board B (later)
  const devB = createMemoryStorage({
    boards: [
      {
        id: "boardB",
        title: "Device B Notes",
        slug: "notes",
        slugUpdatedAt: 200,
        createdAt: 200,
        updatedAt: 200,
        contentUpdatedAt: 200,
        titleUpdatedAt: 200,
      },
    ],
    scenes: {
      boardB: { elements: [{ id: "eB", type: "text", text: "B" }], appState: {} },
    },
  });

  // Sync A -> B -> A
  await runWebDAVSync(BASE_CONFIG, { fetchFn: dav.fetchFn, storage: devA.storage });
  await runWebDAVSync(BASE_CONFIG, { fetchFn: dav.fetchFn, storage: devB.storage });
  await runWebDAVSync(BASE_CONFIG, { fetchFn: dav.fetchFn, storage: devA.storage });

  const idx = JSON.parse(dav.files.get("/dav/excalidraw/index.json"));
  assert.equal(idx.boards.boardA.slug, "notes");
  assert.equal(idx.boards.boardB.slug, undefined);

  assert.equal(devA.boardMap.get("boardA")?.slug, "notes");
  assert.equal(devA.boardMap.get("boardB")?.slug, undefined);
  assert.equal(devB.boardMap.get("boardA")?.slug, "notes");
  assert.equal(devB.boardMap.get("boardB")?.slug, undefined);
});
