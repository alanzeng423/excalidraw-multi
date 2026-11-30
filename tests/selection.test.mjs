import test from "node:test";
import assert from "node:assert/strict";
import {
  filterVisibleBoards,
  pruneSelectionToVisible,
  resolveVisibleTargets,
  formatDeleteBoardsConfirm,
} from "../src/selectionCore.js";

test("selected board moved to another folder is pruned and excluded from batch delete", () => {
  const folders = [
    { id: "f1", name: "Folder 1", parentId: null },
    { id: "f2", name: "Folder 2", parentId: null },
  ];

  // Initial state in Tab 1: Folder 1 shows Board A and Board B; both are selected.
  const initialBoards = [
    { id: "a", title: "Board A", folderId: "f1" },
    { id: "b", title: "Board B", folderId: "f1" },
  ];
  const initialVisible = filterVisibleBoards(initialBoards, folders, "f1", "");
  assert.deepEqual(
    initialVisible.map((b) => b.id),
    ["a", "b"]
  );

  const selected = new Set(["a", "b"]);
  assert.equal(pruneSelectionToVisible(selected, initialVisible), selected);

  // Tab 2 moves Board B to Folder 2; Tab 1 refreshes without changing activeFolder ("f1").
  const refreshedBoards = [
    { id: "a", title: "Board A", folderId: "f1" },
    { id: "b", title: "Board B", folderId: "f2" },
  ];
  const refreshedVisible = filterVisibleBoards(refreshedBoards, folders, "f1", "");
  assert.deepEqual(
    refreshedVisible.map((b) => b.id),
    ["a"]
  );

  // Selection is pruned to only visible boards.
  const pruned = pruneSelectionToVisible(selected, refreshedVisible);
  assert.deepEqual(Array.from(pruned), ["a"]);

  // Even if stale IDs ["a", "b"] reach batch delete, only visible Board A is targeted.
  const targets = resolveVisibleTargets(["a", "b"], refreshedVisible);
  assert.deepEqual(
    targets.map((b) => b.id),
    ["a"]
  );

  // Confirmation shows only Board A and never mentions moved Board B.
  const zhMsg = formatDeleteBoardsConfirm(targets, true);
  assert.ok(zhMsg.includes("Board A"));
  assert.ok(!zhMsg.includes("Board B"));
});

test("selected board renamed out of search query or deleted elsewhere is excluded", () => {
  const folders = [];
  const before = [
    { id: "1", title: "Alpha Spec", folderId: null },
    { id: "2", title: "Alpha Notes", folderId: null },
  ];
  const selected = new Set(["1", "2"]);
  const visBefore = filterVisibleBoards(before, folders, "all", "alpha");
  assert.equal(pruneSelectionToVisible(selected, visBefore), selected);

  // Board 1 is renamed to "Beta Spec", Board 2 is deleted in another tab.
  const after = [{ id: "1", title: "Beta Spec", folderId: null }];
  const visAfter = filterVisibleBoards(after, folders, "all", "alpha");
  assert.deepEqual(visAfter, []);

  const pruned = pruneSelectionToVisible(selected, visAfter);
  assert.equal(pruned.size, 0);
  assert.deepEqual(resolveVisibleTargets(["1", "2"], visAfter), []);
  assert.equal(formatDeleteBoardsConfirm([], true), null);
});

test("multi-board delete confirmation lists actual target titles and truncates long lists", () => {
  const two = [
    { id: "a", title: "Architecture" },
    { id: "b", title: "Roadmap" },
  ];
  const msgZh = formatDeleteBoardsConfirm(two, true);
  assert.ok(msgZh.includes("2 个画板"));
  assert.ok(msgZh.includes("Architecture"));
  assert.ok(msgZh.includes("Roadmap"));

  const msgEn = formatDeleteBoardsConfirm(two, false);
  assert.ok(msgEn.includes("2 selected boards"));
  assert.ok(msgEn.includes("Architecture"));
  assert.ok(msgEn.includes("Roadmap"));

  const eight = Array.from({ length: 8 }, (_, i) => ({
    id: `b${i}`,
    title: `Board ${i + 1}`,
  }));
  const longZh = formatDeleteBoardsConfirm(eight, true);
  assert.ok(longZh.includes("Board 1"));
  assert.ok(longZh.includes("Board 6"));
  assert.ok(!longZh.includes("Board 7"));
  assert.ok(longZh.includes("其余 2 个画板"));

  const longEn = formatDeleteBoardsConfirm(eight, false);
  assert.ok(longEn.includes("Board 6"));
  assert.ok(longEn.includes("2 more"));
});
