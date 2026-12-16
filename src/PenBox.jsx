import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  MAX_PENS,
  MAX_PEN_OPACITY,
  MAX_PEN_WIDTH,
  MIN_PEN_OPACITY,
  MIN_PEN_WIDTH,
  PEN_COLOR_SWATCHES,
  createPenId,
  loadActivePenId,
  loadPens,
  movePen,
  normalizePen,
  penFromAppState,
  penToAppState,
  saveActivePenId,
  savePens,
} from "./penCore";

const PEN_TOOLS = new Set(["freedraw", "eraser"]);

function PenIcon({ kind, color }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };
  if (kind === "highlighter") {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="1.6">
        <path d="M5 21h7" className="pen-ink" stroke={color} strokeWidth="3.2" opacity="0.7" />
        <path d="M9 17l-2-2 8.5-8.5 4 4L11 19z" />
        <path d="M7 15l-2.5 2.5 2 2L9 17" />
      </svg>
    );
  }
  if (kind === "marker") {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="1.6">
        <path d="M4 21c3-1 5-1 7-1" className="pen-ink" stroke={color} strokeWidth="3" />
        <path d="M8 16l-1.5-1.5 9-9a2.1 2.1 0 013 3l-9 9z" />
        <path d="M6.5 14.5L5 19l4.5-1.5" />
      </svg>
    );
  }
  if (kind === "gel") {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="1.6">
        <path d="M4 21c2.5-.6 4.5-.6 6.5-.2" className="pen-ink" stroke={color} strokeWidth="2.2" />
        <path d="M14.5 4.5l5 5L9 20l-5 1 1-5z" />
        <path d="M12.5 6.5l5 5" />
      </svg>
    );
  }
  return (
    <svg {...common} stroke="currentColor" strokeWidth="1.6">
      <path d="M3.5 21c2.5-.4 4.5-.4 6.5 0" className="pen-ink" stroke={color} strokeWidth="1.8" />
      <path d="M12 3l6 6-7.5 7.5L5 18l1.5-5.5z" />
      <path d="M9.6 12.4a1.4 1.4 0 102-2" />
      <path d="M6.5 12.5l5 5" />
    </svg>
  );
}

function EraserIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 20H8.5l-4.2-4.2a1.8 1.8 0 010-2.6L13 4.5a1.8 1.8 0 012.6 0l4.9 4.9a1.8 1.8 0 010 2.6L12.5 20" />
      <path d="M9 9.5l6.5 6.5" />
    </svg>
  );
}

function WritingIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="3" width="13" height="18" rx="2" />
      <path d="M7 8h6M7 11.5h4" />
      <path d="M20.5 8.5l-5.5 9-2 1 .3-2.2 5.5-9z" />
    </svg>
  );
}

function PenEditor({ pen, pens, isZh, onChange, onMove, onDelete, onClose }) {
  const idx = pens.findIndex((p) => p.id === pen.id);
  const previewWidth = Math.min(28, Math.max(1.2, pen.width * 2.4));
  return (
    <div
      className="pen-editor"
      role="dialog"
      aria-label={isZh ? "编辑笔" : "Edit pen"}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="pen-editor-row">
        <input
          className="pen-editor-name"
          value={pen.name}
          maxLength={12}
          onChange={(e) => onChange({ ...pen, name: e.target.value })}
          aria-label={isZh ? "名称" : "Name"}
        />
        <div className="pen-editor-kinds">
          {[
            ["fountain", isZh ? "钢笔" : "Fountain"],
            ["gel", isZh ? "中性笔" : "Gel"],
            ["marker", isZh ? "马克笔" : "Marker"],
            ["highlighter", isZh ? "荧光笔" : "Highlighter"],
          ].map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              title={label}
              className={`pen-editor-kind ${pen.kind === kind ? "active" : ""}`}
              onClick={() => onChange({ ...pen, kind })}
            >
              <PenIcon kind={kind} color={pen.color} />
            </button>
          ))}
        </div>
      </div>

      <svg className="pen-editor-preview" viewBox="0 0 220 40" aria-hidden="true">
        <path
          d="M10 26 C 40 6, 60 34, 90 20 S 140 8, 160 22 S 200 30, 210 16"
          fill="none"
          stroke={pen.color}
          strokeOpacity={pen.opacity / 100}
          strokeWidth={previewWidth}
          strokeLinecap="round"
        />
      </svg>

      <div className="pen-editor-label">{isZh ? "颜色" : "Color"}</div>
      <div className="pen-editor-swatches">
        {PEN_COLOR_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            className={`pen-swatch ${pen.color === c ? "active" : ""}`}
            style={{ background: c }}
            onClick={() => onChange({ ...pen, color: c })}
            aria-label={c}
          />
        ))}
        <label className="pen-swatch pen-swatch-custom" title={isZh ? "自定义颜色" : "Custom color"}>
          <input
            type="color"
            value={pen.color.length === 7 ? pen.color : "#1e1e1e"}
            onChange={(e) => onChange({ ...pen, color: e.target.value })}
          />
        </label>
      </div>

      <div className="pen-editor-label">
        {isZh ? "粗细" : "Width"}
        <span>{pen.width}</span>
      </div>
      <input
        type="range"
        className="pen-editor-range"
        min={MIN_PEN_WIDTH}
        max={MAX_PEN_WIDTH}
        step={0.5}
        value={pen.width}
        onChange={(e) => onChange({ ...pen, width: Number(e.target.value) })}
      />

      <div className="pen-editor-label">
        {isZh ? "透明度" : "Opacity"}
        <span>{pen.opacity}%</span>
      </div>
      <input
        type="range"
        className="pen-editor-range"
        min={MIN_PEN_OPACITY}
        max={MAX_PEN_OPACITY}
        step={5}
        value={pen.opacity}
        onChange={(e) => onChange({ ...pen, opacity: Number(e.target.value) })}
      />

      <div className="pen-editor-actions">
        <button type="button" disabled={idx <= 0} onClick={() => onMove(-1)}>
          {isZh ? "左移" : "Left"}
        </button>
        <button type="button" disabled={idx >= pens.length - 1} onClick={() => onMove(1)}>
          {isZh ? "右移" : "Right"}
        </button>
        <button
          type="button"
          className="danger"
          disabled={pens.length <= 1}
          onClick={onDelete}
        >
          {isZh ? "删除" : "Delete"}
        </button>
        <button type="button" className="primary" onClick={onClose}>
          {isZh ? "完成" : "Done"}
        </button>
      </div>
    </div>
  );
}

/**
 * GoodNotes-style pen box. Shown under Excalidraw's toolbar while the pen or
 * eraser is active (always, in writing mode). Pens are per-device presets of
 * stroke color / width / opacity; whenever the freedraw tool is active the
 * current item style mirrors the selected pen, and the previous shape style is
 * restored when leaving the pen.
 */
export default function PenBox({ api, isZh, isDark, writingMode, onToggleWritingMode }) {
  const [pens, setPens] = useState(loadPens);
  const [activeId, setActiveId] = useState(() => loadActivePenId(loadPens()));
  const [toolType, setToolType] = useState(() => api?.getAppState()?.activeTool?.type);
  const [editingId, setEditingId] = useState(null);
  const [pos, setPos] = useState(null);
  const boxRef = useRef(null);

  const pensRef = useRef(pens);
  const activeIdRef = useRef(activeId);
  pensRef.current = pens;
  activeIdRef.current = activeId;

  const commitPens = useCallback((next) => {
    pensRef.current = next;
    setPens(next);
    savePens(next);
  }, []);

  const selectPenId = useCallback((id) => {
    activeIdRef.current = id;
    setActiveId(id);
    saveActivePenId(id);
  }, []);

  // Keep Excalidraw's current item style and the selected pen in sync.
  useEffect(() => {
    if (!api) return;
    let prevTool = api.getAppState().activeTool?.type;
    let shapeStyle = null; // style to restore when leaving the pen
    let applying = false; // pen style sent but not observed yet

    const activePen = () =>
      pensRef.current.find((p) => p.id === activeIdRef.current) || pensRef.current[0];

    const applyPen = () => {
      const pen = activePen();
      if (!pen) return;
      applying = true;
      api.updateScene({ appState: penToAppState(pen) });
    };

    const onEnterPen = (st) => {
      shapeStyle = {
        currentItemStrokeColor: st.currentItemStrokeColor,
        currentItemStrokeWidth: st.currentItemStrokeWidth,
        currentItemOpacity: st.currentItemOpacity,
      };
      applyPen();
    };

    if (prevTool === "freedraw") onEnterPen(api.getAppState());

    const unsubscribe = api.onChange((_els, st) => {
      if (!st) return;
      const tool = st.activeTool?.type;
      if (tool !== prevTool) {
        const wasPen = PEN_TOOLS.has(prevTool);
        const isPen = PEN_TOOLS.has(tool);
        prevTool = tool;
        setToolType(tool);
        if (tool === "freedraw" && !wasPen) {
          onEnterPen(st);
          return;
        }
        if (tool === "freedraw") {
          applyPen();
          return;
        }
        if (wasPen && !isPen && shapeStyle) {
          const restore = shapeStyle;
          shapeStyle = null;
          applying = false;
          api.updateScene({ appState: restore });
          return;
        }
      }
      if (tool !== "freedraw") return;
      const pen = activePen();
      if (!pen) return;
      const edited = penFromAppState(pen, st);
      if (applying) {
        if (!edited) applying = false;
        return;
      }
      // The user changed color / width / opacity in the properties panel
      // while writing: that edits the current pen.
      if (edited) {
        commitPens(pensRef.current.map((p) => (p.id === pen.id ? edited : p)));
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [api, commitPens]);

  const visible = writingMode || PEN_TOOLS.has(toolType);

  // Position just below Excalidraw's main toolbar.
  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const stage = boxRef.current?.parentElement;
      const bar =
        document.querySelector(".excalidraw .App-toolbar-container") ||
        document.querySelector(".excalidraw .App-toolbar");
      if (!stage || !bar) return;
      const s = stage.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const top = b.bottom - s.top + 8;
      let left = b.left + b.width / 2 - s.left; // center (box is translateX(-50%))
      const own = boxRef.current?.querySelector(".pen-box-bar");
      const bw = own?.offsetWidth || 0;
      const bh = own?.offsetHeight || 0;
      // Don't cover Excalidraw's floating properties panel (when not docked).
      const panel = document.querySelector(".excalidraw .App-menu__left");
      if (panel && bw) {
        const pr = panel.getBoundingClientRect();
        const boxTop = s.top + top;
        const boxLeft = s.left + left - bw / 2;
        if (
          pr.width > 0 &&
          pr.right > s.left &&
          pr.top < boxTop + bh &&
          pr.bottom > boxTop &&
          boxLeft < pr.right + 8
        ) {
          left = pr.right + 8 - s.left + bw / 2;
        }
      }
      if (bw) left = Math.max(bw / 2 + 8, Math.min(left, s.width - bw / 2 - 8));
      const next = { top: Math.round(top), left: Math.round(left) };
      setPos((prev) =>
        prev && prev.top === next.top && prev.left === next.left ? prev : next
      );
    };
    place();
    const id = setTimeout(place, 200);
    window.addEventListener("resize", place);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (ro && boxRef.current?.parentElement) ro.observe(boxRef.current.parentElement);
    return () => {
      clearTimeout(id);
      window.removeEventListener("resize", place);
      ro?.disconnect();
    };
  }, [visible, toolType, pens.length, writingMode]);

  useEffect(() => {
    if (!visible) setEditingId(null);
  }, [visible]);

  if (!api) return null;

  const pickPen = (pen) => {
    if (pen.id === activeIdRef.current && toolType === "freedraw") {
      setEditingId((cur) => (cur === pen.id ? null : pen.id));
      return;
    }
    setEditingId(null);
    selectPenId(pen.id);
    if (api.getAppState().activeTool?.type === "freedraw") {
      api.updateScene({ appState: penToAppState(pen) });
    } else {
      api.setActiveTool({ type: "freedraw" });
    }
  };

  const updatePen = (next) => {
    const pen = normalizePen(next) || next;
    const merged = { ...pen, name: next.name };
    commitPens(pensRef.current.map((p) => (p.id === merged.id ? merged : p)));
    if (merged.id === activeIdRef.current && api.getAppState().activeTool?.type === "freedraw") {
      api.updateScene({ appState: penToAppState(merged) });
    }
  };

  const addPen = () => {
    const base = pensRef.current.find((p) => p.id === activeIdRef.current) || pensRef.current[0];
    const pen = { ...base, id: createPenId(pensRef.current), name: isZh ? "新笔" : "New pen" };
    commitPens([...pensRef.current, pen]);
    selectPenId(pen.id);
    if (api.getAppState().activeTool?.type === "freedraw") {
      api.updateScene({ appState: penToAppState(pen) });
    } else {
      api.setActiveTool({ type: "freedraw" });
    }
    setEditingId(pen.id);
  };

  const deletePen = (id) => {
    const next = pensRef.current.filter((p) => p.id !== id);
    if (!next.length) return;
    commitPens(next);
    if (activeIdRef.current === id) {
      selectPenId(next[0].id);
      if (api.getAppState().activeTool?.type === "freedraw") {
        api.updateScene({ appState: penToAppState(next[0]) });
      }
    }
    setEditingId(null);
  };

  const editingPen = pens.find((p) => p.id === editingId);

  return (
    <div
      ref={boxRef}
      className={`pen-box ${isDark ? "is-dark" : ""} ${visible ? "" : "is-hidden"}`}
      style={pos ? { top: pos.top, left: pos.left } : undefined}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {visible && (
        <>
          <div className="pen-box-bar" role="toolbar" aria-label={isZh ? "笔盒" : "Pens"}>
            <button
              type="button"
              className={`pen-box-btn pen-box-writing ${writingMode ? "active" : ""}`}
              onClick={onToggleWritingMode}
              title={
                isZh
                  ? "书写模式：Apple Pencil 书写，手指拖动 / 双指缩放"
                  : "Writing mode: Pencil writes, finger pans / pinch zooms"
              }
              aria-pressed={writingMode}
            >
              <WritingIcon />
              <span className="pen-box-writing-label">{isZh ? "书写" : "Write"}</span>
            </button>
            <span className="pen-box-sep" />
            {pens.map((pen) => {
              const active = pen.id === activeId && toolType === "freedraw";
              return (
                <button
                  key={pen.id}
                  type="button"
                  className={`pen-box-btn pen-chip ${active ? "active" : ""}`}
                  onClick={() => pickPen(pen)}
                  title={`${pen.name} · ${pen.width}${active ? (isZh ? "（再点一次编辑）" : " (tap again to edit)") : ""}`}
                >
                  <PenIcon kind={pen.kind} color={pen.color} />
                  <span
                    className="pen-chip-dot"
                    style={{
                      background: pen.color,
                      opacity: Math.max(0.35, pen.opacity / 100),
                      height: Math.min(8, Math.max(2, pen.width * 0.9)),
                    }}
                  />
                </button>
              );
            })}
            {pens.length < MAX_PENS && (
              <button
                type="button"
                className="pen-box-btn pen-box-add"
                onClick={addPen}
                title={isZh ? "添加笔" : "Add pen"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            )}
            <span className="pen-box-sep" />
            <button
              type="button"
              className={`pen-box-btn ${toolType === "eraser" ? "active" : ""}`}
              onClick={() => {
                setEditingId(null);
                api.setActiveTool({ type: "eraser" });
              }}
              title={isZh ? "橡皮（整笔擦除）" : "Eraser"}
            >
              <EraserIcon />
            </button>
          </div>
          {editingPen && (
            <PenEditor
              pen={editingPen}
              pens={pens}
              isZh={isZh}
              onChange={updatePen}
              onMove={(delta) => commitPens(movePen(pensRef.current, editingPen.id, delta))}
              onDelete={() => deletePen(editingPen.id)}
              onClose={() => setEditingId(null)}
            />
          )}
        </>
      )}
    </div>
  );
}
