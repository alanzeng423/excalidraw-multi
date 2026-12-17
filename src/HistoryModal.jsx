import { useCallback, useEffect, useRef, useState } from "react";
import { exportToSvg } from "@excalidraw/excalidraw";
import {
  createBoardSnapshot,
  createBoardWithData,
  deleteBoardSnapshot,
  listBoardSnapshots,
  loadBoard,
  loadBoardSnapshotData,
  restoreBoardSnapshot,
  stripAppState,
} from "./storage";
import {
  deleteBoardSnapshotFromCloud,
  ensureSnapshotFilesLocal,
  pullBoardSnapshotsFromCloud,
  pushBoardSnapshotToCloud,
  scheduleCloudSync,
} from "./cloudSync";
import { scheduleAutoSync } from "./webdav";

function formatSnapTime(ts, isZh) {
  if (!ts) return "";
  return new Date(ts).toLocaleString(isZh ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export default function HistoryModal({
  boardId,
  boardTitle,
  api,
  isZh = true,
  dark = false,
  onRestored,
  onForkedBoard,
  onClose,
}) {
  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedData, setSelectedData] = useState(null);
  const [previewState, setPreviewState] = useState("idle"); // idle | loading | ready | empty
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const previewHostRef = useRef(null);

  const loadList = useCallback(async () => {
    const list = await listBoardSnapshots(boardId);
    setSnapshots(list);
    setSelectedId((prev) =>
      prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || null
    );
  }, [boardId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      await loadList();
      if (cancelled) return;
      setLoading(false);
      // Merge any cloud snapshots in background
      const pulled = await pullBoardSnapshotsFromCloud(boardId).catch(() => false);
      if (!cancelled && pulled) {
        await loadList();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId, loadList]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      setSelectedData(null);
      setPreviewState("empty");
      if (previewHostRef.current) previewHostRef.current.replaceChildren();
      return;
    }

    setPreviewState("loading");
    (async () => {
      const [data, { files }] = await Promise.all([
        loadBoardSnapshotData(boardId, selectedId),
        loadBoard(boardId),
      ]);
      if (cancelled) return;
      setSelectedData(data);
      const liveEls = (data?.elements || []).filter((el) => el && !el.isDeleted);
      if (liveEls.length === 0) {
        setPreviewState("empty");
        if (previewHostRef.current) previewHostRef.current.replaceChildren();
        return;
      }
      try {
        const svg = await exportToSvg({
          elements: liveEls,
          appState: {
            ...(data?.appState || {}),
            exportWithDarkMode: dark,
            exportBackground: false,
          },
          files: files || api?.getFiles?.() || null,
          exportPadding: 20,
        });
        if (cancelled) return;
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        svg.classList.add("preview-svg");
        if (previewHostRef.current) {
          previewHostRef.current.replaceChildren(svg);
        }
        setPreviewState("ready");
      } catch {
        if (!cancelled) setPreviewState("empty");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [boardId, selectedId, dark, api]);

  const handleCreateMilestone = async (e) => {
    e?.preventDefault();
    if (!api || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = stripAppState(api.getAppState());
      const res = await createBoardSnapshot(boardId, {
        elements,
        appState,
        label: label.trim() || (isZh ? "手动里程碑" : "Manual milestone"),
        manual: true,
        force: true,
      });
      if (res.created && res.snapshot) {
        setLabel("");
        await loadList();
        setSelectedId(res.snapshot.id);
        pushBoardSnapshotToCloud(boardId, res.snapshot, res.data).catch(() => {});
        setFeedback({
          ok: true,
          text: isZh ? "已保存当前版本里程碑" : "Milestone snapshot saved",
        });
      }
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedId || restoring) return;
    const msg = isZh
      ? "确定恢复到此历史版本吗？恢复前会自动为当前画布保留一份备份快照。"
      : "Restore this historical version? A safety backup of the current canvas will be saved first.";
    if (!confirm(msg)) return;

    setRestoring(true);
    setFeedback(null);
    try {
      // Fetch images this version needs but this device never had (best-effort).
      await ensureSnapshotFilesLocal(boardId, selectedId).catch(() => 0);
      const res = await restoreBoardSnapshot(
        boardId,
        selectedId,
        isZh ? "恢复前自动备份" : "Auto-backup before restore"
      );
      if (res?.scene) {
        onRestored?.(res.scene, res.files);
        scheduleCloudSync(500);
        scheduleAutoSync(2000);
        onClose();
      }
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || String(err) });
      setRestoring(false);
    }
  };

  const handleForkAsNewBoard = async () => {
    if (!selectedData) return;
    setRestoring(true);
    try {
      await ensureSnapshotFilesLocal(boardId, selectedId).catch(() => 0);
      const { files } = await loadBoard(boardId);
      const snap = snapshots.find((s) => s.id === selectedId);
      const suffix = snap?.label
        ? snap.label
        : formatSnapTime(snap?.createdAt, isZh);
      const created = await createBoardWithData(
        `${boardTitle || "Board"} (${suffix})`,
        {
          elements: selectedData.elements || [],
          appState: stripAppState(selectedData.appState || {}),
        },
        files || {}
      );
      scheduleCloudSync(800);
      scheduleAutoSync(2000);
      onClose();
      onForkedBoard?.(created.id);
    } catch (err) {
      setFeedback({ ok: false, text: err?.message || String(err) });
      setRestoring(false);
    }
  };

  const handleDeleteSnap = async (snapId, e) => {
    e.stopPropagation();
    const ok = await deleteBoardSnapshot(boardId, snapId);
    if (ok) {
      deleteBoardSnapshotFromCloud(snapId).catch(() => {});
      await loadList();
    }
  };

  const activeSnap = snapshots.find((s) => s.id === selectedId) || null;

  return (
    <div
      className={`modal-backdrop ${dark ? "theme-dark" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "版本历史快照" : "Version history"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="island modal-card history-modal">
        <div className="modal-head">
          <div>
            <h3>{isZh ? "版本历史快照" : "Version history"}</h3>
            <p className="modal-sub">
              {isZh
                ? "自动留档最近 20 个编辑节点，并支持无限手动里程碑；恢复前自动备份当前状态"
                : "Auto-saves recent 20 edit checkpoints plus unlimited manual milestones; auto-backs up before restore"}
            </p>
          </div>
          <button
            className="tile-icon-btn"
            type="button"
            aria-label={isZh ? "关闭" : "Close"}
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form className="history-milestone-bar" onSubmit={handleCreateMilestone}>
          <input
            type="text"
            className="history-label-input"
            placeholder={
              isZh ? "输入里程碑备注（如：评审定稿 v1）…" : "Milestone label (e.g. Review v1)…"
            }
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <button
            type="submit"
            className="tool-btn primary"
            disabled={saving || !api}
          >
            {saving
              ? isZh
                ? "保存中…"
                : "Saving…"
              : isZh
                ? "+ 保存当前里程碑"
                : "+ Save milestone"}
          </button>
        </form>

        <div className="history-layout">
          <div className="history-list" role="listbox">
            {loading ? (
              <div className="history-empty">{isZh ? "加载历史版本中…" : "Loading snapshots…"}</div>
            ) : snapshots.length === 0 ? (
              <div className="history-empty">
                {isZh
                  ? "暂无历史快照。编辑画板每隔 10 分钟或切离页面时会自动保存，也可以点击上方立即保存里程碑。"
                  : "No snapshots yet. Auto-snapshots are captured every 10 minutes of edits or you can save a milestone above."}
              </div>
            ) : (
              snapshots.map((snap) => (
                <div
                  key={snap.id}
                  role="option"
                  tabIndex={0}
                  aria-selected={snap.id === selectedId}
                  className={`history-row ${snap.id === selectedId ? "active" : ""}`}
                  onClick={() => setSelectedId(snap.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedId(snap.id);
                    }
                  }}
                >
                  <div className="history-row-main">
                    <div className="history-row-top">
                      <span className={`history-badge ${snap.manual ? "is-manual" : ""}`}>
                        {snap.manual
                          ? isZh
                            ? "里程碑"
                            : "Pinned"
                          : isZh
                            ? "自动"
                            : "Auto"}
                      </span>
                      <span className="history-time">
                        {formatSnapTime(snap.createdAt, isZh)}
                      </span>
                    </div>
                    {snap.label && <div className="history-label">{snap.label}</div>}
                    <div className="history-meta">
                      {isZh
                        ? `${snap.elementCount || 0} 个元素`
                        : `${snap.elementCount || 0} elements`}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="tile-icon-btn danger history-del-btn"
                    title={isZh ? "删除此快照" : "Delete snapshot"}
                    aria-label={isZh ? "删除此快照" : "Delete snapshot"}
                    onClick={(e) => handleDeleteSnap(snap.id, e)}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="history-preview-pane">
            <div className={`history-preview-stage ${previewState}`}>
              <div className="preview-canvas" ref={previewHostRef} />
              {previewState === "loading" && (
                <div className="history-preview-placeholder">
                  {isZh ? "渲染预览中…" : "Rendering preview…"}
                </div>
              )}
              {previewState === "empty" && (
                <div className="history-preview-placeholder">
                  {selectedId
                    ? isZh
                      ? "此版本画布为空"
                      : "Empty canvas snapshot"
                    : isZh
                      ? "在左侧选择一个版本以预览"
                      : "Select a snapshot to preview"}
                </div>
              )}
            </div>

            {activeSnap && (
              <div className="history-preview-actions">
                <button
                  type="button"
                  className="tool-btn outline"
                  disabled={restoring || !selectedData}
                  onClick={handleForkAsNewBoard}
                >
                  {isZh ? "另存为新画板" : "Save as new board"}
                </button>
                <button
                  type="button"
                  className="tool-btn primary"
                  disabled={restoring || !selectedData}
                  onClick={handleRestore}
                >
                  {restoring
                    ? isZh
                      ? "恢复中…"
                      : "Restoring…"
                    : isZh
                      ? "恢复此版本"
                      : "Restore version"}
                </button>
              </div>
            )}
          </div>
        </div>

        {feedback && (
          <div className={`modal-feedback ${feedback.ok ? "ok" : "err"}`}>
            {feedback.text}
          </div>
        )}
      </div>
    </div>
  );
}
