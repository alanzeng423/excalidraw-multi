import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAad,
  computeBlobHash,
  decryptBlobBytes,
  decryptJson,
  deriveVaultKeys,
  encryptBlobBytes,
  encryptJson,
  generateSyncKey,
  parseSyncKey,
} from "../src/syncCrypto.js";
import {
  buildElementWatermark,
  buildRestoredElements,
  collectImageFileIds,
  computeElementsSignature,
  diffElementsForPush,
  isTrashExpired,
  mergeBoardMeta,
  missingSnapshotFileRefs,
  pickWinningElement,
  pruneSnapshots,
  reconcileElements,
  sanitizeFileRefs,
  shouldCreateAutoSnapshot,
} from "../src/reconcileCore.js";
import {
  filterVisibleBoards,
  formatTrashBoardsConfirm,
} from "../src/selectionCore.js";

test("Sync Key generation, validation, and HKDF non-extractable key derivation", async () => {
  const key = generateSyncKey();
  assert.ok(key.startsWith("emk1_"));
  assert.equal(key.length, 48);

  const parsed = parseSyncKey(`  ${key}\n`);
  assert.equal(parsed.normalized, key);
  assert.equal(parsed.rawBytes.length, 32);

  assert.throws(() => parseSyncKey("bad_key"), /Invalid Sync Key/);
  assert.throws(() => parseSyncKey("emk1_tooshort"), /Invalid Sync Key/);

  const d1 = await deriveVaultKeys(key);
  const d2 = await deriveVaultKeys(key);
  assert.equal(d1.vaultId, d2.vaultId);
  assert.equal(d1.authToken, d2.authToken);
  assert.equal(d1.authHash, d2.authHash);
  assert.equal(d1.allowedVaultEntry, `${d1.vaultId}:${d1.authHash}`);
  assert.equal(d1.encKey.extractable, false);
  assert.equal(d1.blobIdKey.extractable, false);
  assert.notEqual(d1.vaultId, d1.authToken);
  assert.notEqual(d1.authToken, d1.authHash);
});

test("AES-GCM JSON & binary blob encryption bind AAD and reject cross-board replay", async () => {
  const keyA = await deriveVaultKeys(generateSyncKey());
  const keyB = await deriveVaultKeys(generateSyncKey());

  const aadEl1 = buildAad.element(keyA.vaultId, "board-1", "el-1");
  const aadEl2 = buildAad.element(keyA.vaultId, "board-2", "el-1");
  const payload = { id: "el-1", type: "text", text: "机密架构笔记 #标题" };

  const packet = await encryptJson(keyA.encKey, payload, aadEl1);
  assert.ok(packet.startsWith("v1."));
  assert.ok(!packet.includes("机密"));

  const decrypted = await decryptJson(keyA.encKey, packet, aadEl1);
  assert.deepEqual(decrypted, payload);

  // Replaying the same ciphertext under another board's AAD or wrong vault key must fail
  await assert.rejects(() => decryptJson(keyA.encKey, packet, aadEl2));
  await assert.rejects(() => decryptJson(keyB.encKey, packet, aadEl1));

  // Keyed HMAC blob deduplication is deterministic within a vault and unlinkable across vaults
  const sampleBytes = new Uint8Array([1, 2, 3, 4, 255, 128, 0, 42]);
  const hashA1 = await computeBlobHash(keyA.blobIdKey, sampleBytes);
  const hashA2 = await computeBlobHash(keyA.blobIdKey, sampleBytes);
  const hashB = await computeBlobHash(keyB.blobIdKey, sampleBytes);
  assert.equal(hashA1, hashA2);
  assert.notEqual(hashA1, hashB);

  const blobAad = buildAad.blob(keyA.vaultId, hashA1);
  const encBlob = await encryptBlobBytes(keyA.encKey, sampleBytes, blobAad);
  const decBlob = await decryptBlobBytes(keyA.encKey, encBlob, blobAad);
  assert.deepEqual(decBlob, sampleBytes);
  await assert.rejects(() =>
    decryptBlobBytes(keyA.encKey, encBlob, buildAad.blob(keyA.vaultId, hashB))
  );
});

test("Element-level reconciliation merges disjoint offline edits without full-board overwrite and is commutative", () => {
  const sharedV1 = { id: "s1", type: "rectangle", version: 1, versionNonce: 500, x: 0 };
  const sharedV3 = { id: "s1", type: "rectangle", version: 3, versionNonce: 200, x: 40 };
  const tieA = { id: "tie", type: "text", version: 2, versionNonce: 100, text: "A" };
  const tieB = { id: "tie", type: "text", version: 2, versionNonce: 900, text: "B" };
  const onlyDeviceA = { id: "a1", type: "text", version: 1, versionNonce: 11, text: "Laptop note" };
  const onlyDeviceB = { id: "b1", type: "ellipse", version: 1, versionNonce: 22, x: 200 };

  const deviceA = [sharedV1, tieA, onlyDeviceA];
  const deviceB = [sharedV3, tieB, onlyDeviceB];

  const mergedAB = reconcileElements(deviceA, deviceB);
  const mergedBA = reconcileElements(deviceB, deviceA);

  const mapAB = new Map(mergedAB.elements.map((e) => [e.id, e]));
  const mapBA = new Map(mergedBA.elements.map((e) => [e.id, e]));

  assert.equal(mapAB.size, 4);
  assert.equal(mapBA.size, 4);
  assert.equal(mapAB.get("s1").version, 3);
  assert.equal(mapBA.get("s1").version, 3);
  assert.equal(mapAB.get("tie").text, "A");
  assert.equal(mapBA.get("tie").text, "A");
  assert.equal(mapAB.get("a1").text, "Laptop note");
  assert.equal(mapBA.get("a1").text, "Laptop note");
  assert.equal(mapAB.get("b1").x, 200);
  assert.equal(mapBA.get("b1").x, 200);

  // Commutative check for pickWinningElement
  assert.equal(pickWinningElement(tieA, tieB), tieA);
  assert.equal(pickWinningElement(tieB, tieA), tieA);

  // Protected actively-edited element stays local while other remote changes apply
  const protectedRes = reconcileElements(deviceA, deviceB, {
    protectedIds: new Set(["s1"]),
  });
  const mapProt = new Map(protectedRes.elements.map((e) => [e.id, e]));
  assert.equal(mapProt.get("s1").version, 1);
  assert.equal(mapProt.get("b1").x, 200);
});

test("diffElementsForPush sends only modified elements against watermark", () => {
  const els = [
    { id: "e1", version: 1, versionNonce: 10, isDeleted: false },
    { id: "e2", version: 4, versionNonce: 20, isDeleted: false },
    { id: "e3", version: 2, versionNonce: 30, isDeleted: false },
  ];
  const wm = buildElementWatermark(els);
  assert.deepEqual(diffElementsForPush(els, wm), []);

  const updated = [
    els[0],
    { ...els[1], version: 5, versionNonce: 99 },
    els[2],
    { id: "e4", version: 1, versionNonce: 44, isDeleted: false },
  ];
  const diff = diffElementsForPush(updated, wm);
  assert.deepEqual(
    diff.map((e) => e.id),
    ["e2", "e4"]
  );
});

test("Trash soft-delete visibility, LWW trash/restore merge, and 30-day expiration", () => {
  const folders = [{ id: "f1", name: "Work", parentId: null }];
  const boards = [
    { id: "b1", title: "Active Board", folderId: "f1", updatedAt: 100 },
    { id: "b2", title: "Trashed Board", folderId: "f1", updatedAt: 200, trashedAt: 1000, trashUpdatedAt: 1000 },
  ];

  assert.deepEqual(
    filterVisibleBoards(boards, folders, "all", "").map((b) => b.id),
    ["b1"]
  );
  assert.deepEqual(
    filterVisibleBoards(boards, folders, "f1", "").map((b) => b.id),
    ["b1"]
  );
  assert.deepEqual(
    filterVisibleBoards(boards, folders, "trash", "").map((b) => b.id),
    ["b2"]
  );
  assert.ok(formatTrashBoardsConfirm([boards[0]], true).includes("回收站"));

  // Device A trashes at t=1000, Device B restores at t=2000 -> restore wins
  const mergedRestore = mergeBoardMeta(
    { id: "b1", title: "Doc", createdAt: 10, updatedAt: 500, trashedAt: 1000, trashUpdatedAt: 1000 },
    { id: "b1", title: "Doc Renamed", titleUpdatedAt: 1500, createdAt: 10, updatedAt: 500, trashUpdatedAt: 2000 }
  );
  assert.equal(mergedRestore.deleted, false);
  assert.equal(mergedRestore.meta.trashedAt, undefined);
  assert.equal(mergedRestore.meta.title, "Doc Renamed");

  // Permanent tombstone newer than all edits wins
  const mergedTomb = mergeBoardMeta(
    { id: "b1", title: "Doc", createdAt: 10, updatedAt: 500, trashUpdatedAt: 1000 },
    null,
    null,
    { id: "b1", deletedAt: 3000 }
  );
  assert.equal(mergedTomb.deleted, true);

  // 30-day retention check
  const DAY = 24 * 60 * 60 * 1000;
  assert.equal(isTrashExpired({ trashedAt: 1000 }, 1000 + 29 * DAY), false);
  assert.equal(isTrashExpired({ trashedAt: 1000 }, 1000 + 30 * DAY), true);
});

test("Snapshots throttle, prune retention, and sync-safe restore beats newer remote versions", () => {
  const v1Els = [
    { id: "keep", type: "rectangle", version: 2, versionNonce: 10, x: 10, isDeleted: false },
  ];
  const v10Els = [
    { id: "keep", type: "rectangle", version: 10, versionNonce: 20, x: 500, isDeleted: false },
    { id: "extra", type: "text", version: 4, versionNonce: 30, text: "Added later", isDeleted: false },
  ];

  const sig1 = computeElementsSignature(v1Els);
  const sig10 = computeElementsSignature(v10Els);
  assert.notEqual(sig1, sig10);

  assert.equal(
    shouldCreateAutoSnapshot({
      currentSignature: sig1,
      latestSnapshot: { signature: sig1, createdAt: 1000 },
      now: 1000 + 20 * 60 * 1000,
    }),
    false
  );
  assert.equal(
    shouldCreateAutoSnapshot({
      currentSignature: sig10,
      latestSnapshot: { signature: sig1, createdAt: 1000 },
      now: 1000 + 5 * 60 * 1000,
    }),
    false
  );
  assert.equal(
    shouldCreateAutoSnapshot({
      currentSignature: sig10,
      latestSnapshot: { signature: sig1, createdAt: 1000 },
      now: 1000 + 10 * 60 * 1000,
    }),
    true
  );

  // Prune keeps all manual milestones + newest 20 auto snapshots
  const snaps = [
    { id: "m1", manual: true, createdAt: 1 },
    ...Array.from({ length: 24 }, (_, i) => ({
      id: `a${i}`,
      manual: false,
      createdAt: 100 + i,
    })),
  ];
  const pruned = pruneSnapshots(snaps, 20);
  assert.equal(pruned.kept.length, 21);
  assert.ok(pruned.kept.some((s) => s.id === "m1"));
  assert.equal(pruned.prunedIds.length, 4);

  // Sync-safe restore bumps restored elements above current versions and tombstones extra elements
  const restored = buildRestoredElements(v10Els, v1Els, 9999);
  const reconciledWithOldCloud = reconcileElements(v10Els, restored);
  const byId = new Map(reconciledWithOldCloud.elements.map((e) => [e.id, e]));
  assert.equal(byId.get("keep").x, 10);
  assert.equal(byId.get("keep").version, 11);
  assert.equal(byId.get("extra").isDeleted, true);
  assert.equal(byId.get("extra").version, 5);
});

test("#15: snapshot file refs cover live images and restore fetches only what is missing", () => {
  const elements = [
    { id: "img1", type: "image", fileId: "f1" },
    { id: "img2", type: "image", fileId: "f2" },
    { id: "img3", type: "image", fileId: "f3", isDeleted: true },
    { id: "img4", type: "image", fileId: "f1" },
    { id: "r", type: "rectangle" },
  ];
  assert.deepEqual(collectImageFileIds(elements).sort(), ["f1", "f2"]);
  assert.deepEqual(sanitizeFileRefs({ f1: "h1", f2: 5, "": "x", f3: "" }), { f1: "h1" });
  // Fresh device: has nothing; snapshot recorded both blobs -> fetch both
  assert.deepEqual(missingSnapshotFileRefs(elements, { f1: "h1", f2: "h2" }, {}), { f1: "h1", f2: "h2" });
  // Device that already caches f1 only fetches f2
  assert.deepEqual(missingSnapshotFileRefs(elements, { f1: "h1", f2: "h2" }, { f1: {} }), { f2: "h2" });
  // Old snapshots without refs degrade gracefully
  assert.deepEqual(missingSnapshotFileRefs(elements, undefined, {}), {});
});
