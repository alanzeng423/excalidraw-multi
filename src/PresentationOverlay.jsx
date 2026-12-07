import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeFrameScreenRect } from "./presentationCore";

const LASER_TRAIL_MS = 650;

export default function PresentationOverlay({
  api,
  allFrames,
  initialFrameId = null,
  boardTitle,
  isDark,
  isZh,
  readOnly,
  onMoveFrame,
  onToggleFrameHidden,
  onOpenPdfExport,
  onExit,
}) {
  const visibleSlides = useMemo(
    () => (allFrames || []).filter((f) => !f.hidden),
    [allFrames]
  );

  const [currentIdx, setCurrentIdx] = useState(() => {
    if (initialFrameId) {
      const found = visibleSlides.findIndex((s) => s.id === initialFrameId);
      if (found >= 0) return found;
    }
    return 0;
  });
  const [laserOn, setLaserOn] = useState(false);
  const [matteOn, setMatteOn] = useState(true);
  const [gridOpen, setGridOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== "undefined" && Boolean(document.fullscreenElement)
  );
  const [hudVisible, setHudVisible] = useState(true);

  const savedViewRef = useRef(null);
  const hudTimerRef = useRef(null);
  const matteMaskRectRef = useRef(null);
  const matteBorderRectRef = useRef(null);
  const laserCanvasRef = useRef(null);
  const laserPointsRef = useRef([]);
  const laserDrawingRef = useRef(false);
  const laserRafRef = useRef(null);
  const touchStartRef = useRef(null);
  const hudVisibleRef = useRef(true);
  hudVisibleRef.current = hudVisible;

  const safeIdx =
    visibleSlides.length > 0
      ? Math.max(0, Math.min(visibleSlides.length - 1, currentIdx))
      : 0;
  const activeSlide = visibleSlides[safeIdx] || null;

  // Keep index in bounds if frames change
  useEffect(() => {
    if (currentIdx !== safeIdx) setCurrentIdx(safeIdx);
  }, [currentIdx, safeIdx]);

  // Save current viewport & frameRendering on enter; restore on exit
  useEffect(() => {
    if (!api) return;
    const appState = api.getAppState?.() || {};
    savedViewRef.current = {
      scrollX: appState.scrollX,
      scrollY: appState.scrollY,
      zoom: appState.zoom,
      frameRendering: appState.frameRendering
        ? { ...appState.frameRendering }
        : { enabled: true, name: true, outline: true, clip: true },
    };

    api.updateFrameRendering?.({
      enabled: true,
      name: false,
      outline: false,
      clip: true,
    });
    api.updateScene?.({
      appState: {
        selectedElementIds: {},
        selectedGroupIds: {},
        activeEmbeddable: null,
      },
    });

    // Trigger resize so Excalidraw remeasures full viewport after sidebar hides
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });

    return () => {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
      const prev = savedViewRef.current;
      if (prev && api) {
        api.updateFrameRendering?.(prev.frameRendering);
        api.updateScene?.({
          appState: {
            scrollX: prev.scrollX,
            scrollY: prev.scrollY,
            zoom: prev.zoom,
          },
        });
      }
    };
  }, [api]);

  const focusSlide = useCallback(
    (slide, animate = true) => {
      if (!api || !slide?.element) return;
      const latest =
        api
          .getSceneElements?.()
          .find((el) => el && !el.isDeleted && el.id === slide.id) ||
        slide.element;
      api.scrollToContent(latest, {
        fitToViewport: true,
        viewportZoomFactor: 0.94,
        animate,
        duration: animate ? 320 : 0,
      });
    },
    [api]
  );

  // Focus active slide whenever slide changes or viewport resizes
  useEffect(() => {
    if (!activeSlide) return;
    const id1 = requestAnimationFrame(() => {
      focusSlide(activeSlide, true);
    });
    const onResize = () => {
      focusSlide(activeSlide, false);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(id1);
      window.removeEventListener("resize", onResize);
    };
  }, [activeSlide?.id, focusSlide]);

  // Live 60fps spotlight matte tracking active slide rect via DOM refs (zero React re-renders)
  useEffect(() => {
    if (!api || !activeSlide || !matteOn) return;

    const updateMatte = () => {
      const rectEl = matteMaskRectRef.current;
      const borderEl = matteBorderRectRef.current;
      if (!rectEl) return;
      const appState = api.getAppState?.();
      const latest =
        api
          .getSceneElements?.()
          .find((el) => el && !el.isDeleted && el.id === activeSlide.id) ||
        activeSlide.element;
      const box = computeFrameScreenRect(latest, appState);
      if (!box) return;
      rectEl.setAttribute("x", String(box.left));
      rectEl.setAttribute("y", String(box.top));
      rectEl.setAttribute("width", String(box.width));
      rectEl.setAttribute("height", String(box.height));
      if (borderEl) {
        borderEl.setAttribute("x", String(box.left));
        borderEl.setAttribute("y", String(box.top));
        borderEl.setAttribute("width", String(box.width));
        borderEl.setAttribute("height", String(box.height));
      }
    };

    updateMatte();
    const unsubScroll = api.onScrollChange?.(() => updateMatte());
    const poll = setInterval(updateMatte, 32);
    window.addEventListener("resize", updateMatte);
    return () => {
      unsubScroll?.();
      clearInterval(poll);
      window.removeEventListener("resize", updateMatte);
    };
  }, [api, activeSlide?.id, matteOn]);

  // Auto-hide HUD after 3.2s of pointer inactivity
  const bumpHud = useCallback(() => {
    setHudVisible(true);
    clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => {
      setHudVisible(false);
    }, 3200);
  }, []);

  useEffect(() => {
    bumpHud();
    const onMove = () => bumpHud();
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      clearTimeout(hudTimerRef.current);
      window.removeEventListener("pointermove", onMove);
    };
  }, [bumpHud]);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const goNext = useCallback(() => {
    bumpHud();
    setCurrentIdx((i) => Math.min(visibleSlides.length - 1, i + 1));
  }, [visibleSlides.length, bumpHud]);

  const goPrev = useCallback(() => {
    bumpHud();
    setCurrentIdx((i) => Math.max(0, i - 1));
  }, [bumpHud]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (gridOpen) setGridOpen(false);
        else onExit();
        return;
      }
      if (gridOpen) return;

      if (
        e.key === "ArrowRight" ||
        e.key === "ArrowDown" ||
        e.key === "PageDown" ||
        e.key === " "
      ) {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowUp" ||
        e.key === "PageUp" ||
        e.key === "Backspace"
      ) {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (e.key === "Home") {
        e.preventDefault();
        bumpHud();
        setCurrentIdx(0);
      } else if (e.key === "End") {
        e.preventDefault();
        bumpHud();
        setCurrentIdx(Math.max(0, visibleSlides.length - 1));
      } else if (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        bumpHud();
        setLaserOn((v) => !v);
      } else if (e.key.toLowerCase() === "g" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        bumpHud();
        setGridOpen((v) => !v);
      } else if (e.key.toLowerCase() === "m" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        bumpHud();
        setMatteOn((v) => !v);
      } else if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key >= "1" && e.key <= "9" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = Number(e.key) - 1;
        if (target < visibleSlides.length) {
          e.preventDefault();
          bumpHud();
          setCurrentIdx(target);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    gridOpen,
    onExit,
    goNext,
    goPrev,
    bumpHud,
    visibleSlides.length,
    toggleFullscreen,
  ]);

  // Laser Pointer Canvas Loop
  useEffect(() => {
    const canvas = laserCanvasRef.current;
    if (!canvas || !laserOn) {
      laserPointsRef.current = [];
      if (laserRafRef.current) cancelAnimationFrame(laserRafRef.current);
      return;
    }

    const syncSize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
    };
    syncSize();
    window.addEventListener("resize", syncSize);

    const drawLoop = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      const now = performance.now();
      const pts = laserPointsRef.current.filter((p) => now - p.t < LASER_TRAIL_MS);
      laserPointsRef.current = pts;

      if (pts.length > 1) {
        for (let i = 1; i < pts.length; i += 1) {
          const prev = pts[i - 1];
          const cur = pts[i];
          if (cur.break) continue;
          const age = (now - cur.t) / LASER_TRAIL_MS;
          const alpha = Math.max(0, 1 - age);
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.strokeStyle = `rgba(239, 68, 68, ${alpha * 0.85})`;
          ctx.lineWidth = Math.max(1.5, 5.5 * alpha);
          ctx.lineCap = "round";
          ctx.shadowColor = "rgba(239, 68, 68, 0.7)";
          ctx.shadowBlur = 10 * alpha;
          ctx.stroke();
        }
      }

      const head = pts[pts.length - 1];
      if (head) {
        const age = (now - head.t) / LASER_TRAIL_MS;
        const alpha = Math.max(0, 1 - age * 0.8);
        ctx.save();
        ctx.beginPath();
        ctx.arc(head.x, head.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 82, 82, ${alpha})`;
        ctx.shadowColor = "rgba(239, 68, 68, 0.95)";
        ctx.shadowBlur = 16;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(head.x, head.y, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.fill();
        ctx.restore();
      }

      laserRafRef.current = requestAnimationFrame(drawLoop);
    };

    laserRafRef.current = requestAnimationFrame(drawLoop);
    return () => {
      window.removeEventListener("resize", syncSize);
      if (laserRafRef.current) cancelAnimationFrame(laserRafRef.current);
    };
  }, [laserOn]);

  const handleLaserPointerDown = (e) => {
    if (!laserOn) return;
    laserDrawingRef.current = true;
    laserPointsRef.current.push({
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      break: true,
    });
  };

  const handleLaserPointerMove = (e) => {
    if (!laserOn) return;
    laserPointsRef.current.push({
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      break: !laserDrawingRef.current,
    });
  };

  const handleLaserPointerUp = () => {
    laserDrawingRef.current = false;
  };

  // Touch swipe navigation & tap-to-toggle HUD on mobile/tablet
  // Attached on window because .present-layer uses pointer-events: none over the canvas
  useEffect(() => {
    const onTouchStart = (e) => {
      if (laserOn || gridOpen || e.touches.length !== 1) {
        touchStartRef.current = null;
        return;
      }
      const target = e.target;
      if (
        target instanceof Element &&
        target.closest(
          ".present-hud, .present-drawer, .present-drawer-backdrop, .present-side-nav, .present-empty-card, button, a, input"
        )
      ) {
        touchStartRef.current = null;
        return;
      }
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        t: Date.now(),
      };
    };

    const onTouchMove = (e) => {
      if (e.touches.length > 1) {
        touchStartRef.current = null;
      }
    };

    const onTouchEnd = (e) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start || laserOn || gridOpen || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      const dt = Date.now() - start.t;
      if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.35 && dt < 900) {
        if (dx < 0) goNext();
        else goPrev();
      } else if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && dt < 320) {
        if (hudVisibleRef.current) {
          clearTimeout(hudTimerRef.current);
          setHudVisible(false);
        } else {
          bumpHud();
        }
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [laserOn, gridOpen, goNext, goPrev, bumpHud]);

  const progressPct =
    visibleSlides.length > 1
      ? ((safeIdx + 1) / visibleSlides.length) * 100
      : 100;

  return (
    <div className={`present-layer ${isDark ? "is-dark" : ""}`}>
      {/* Spotlight Matte outside active Frame */}
      {matteOn && activeSlide && (
        <svg className="present-matte" aria-hidden="true">
          <defs>
            <mask id="present-frame-cutout">
              <rect x="0" y="0" width="100%" height="100%" fill="white" />
              <rect
                ref={matteMaskRectRef}
                x="0"
                y="0"
                width="0"
                height="0"
                rx="10"
                fill="black"
              />
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            width="100%"
            height="100%"
            fill={isDark ? "rgba(8, 8, 12, 0.84)" : "rgba(18, 20, 28, 0.72)"}
            mask="url(#present-frame-cutout)"
          />
          <rect
            ref={matteBorderRectRef}
            x="0"
            y="0"
            width="0"
            height="0"
            rx="10"
            fill="none"
            stroke={isDark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.28)"}
            strokeWidth="1.5"
          />
        </svg>
      )}

      {/* Laser Pointer Canvas */}
      {laserOn && (
        <canvas
          ref={laserCanvasRef}
          className="present-laser-canvas"
          onPointerDown={handleLaserPointerDown}
          onPointerMove={handleLaserPointerMove}
          onPointerUp={handleLaserPointerUp}
          onPointerLeave={handleLaserPointerUp}
        />
      )}

      {/* Subtle top progress bar */}
      <div className="present-progress-track" aria-hidden="true">
        <div
          className="present-progress-fill"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Empty slides notice */}
      {visibleSlides.length === 0 && (
        <div className="present-empty-card">
          <h3>{isZh ? "当前没有可演示的画框（Frame）" : "No visible Frames to present"}</h3>
          <p>
            {isZh
              ? "在画布上按 F 键添加画框（Frame）作为幻灯片页面，或在下方总览中取消隐藏。"
              : "Press F on the canvas to draw Frames as slides, or unhide frames in the overview."}
          </p>
          <button type="button" className="tool-btn primary" onClick={onExit}>
            {isZh ? "返回编辑" : "Back to canvas"}
          </button>
        </div>
      )}

      {/* Side edge click arrows (visible when HUD active) */}
      {visibleSlides.length > 1 && (
        <>
          <button
            type="button"
            className={`present-side-nav is-prev ${hudVisible ? "is-visible" : ""}`}
            disabled={safeIdx <= 0}
            aria-label={isZh ? "上一页" : "Previous slide"}
            onClick={goPrev}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            className={`present-side-nav is-next ${hudVisible ? "is-visible" : ""}`}
            disabled={safeIdx >= visibleSlides.length - 1}
            aria-label={isZh ? "下一页" : "Next slide"}
            onClick={goNext}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </>
      )}

      {/* Floating Bottom Glass HUD */}
      <div
        className={`present-hud ${hudVisible || gridOpen ? "is-visible" : ""}`}
        onPointerEnter={() => {
          clearTimeout(hudTimerRef.current);
          setHudVisible(true);
        }}
        onPointerLeave={bumpHud}
      >
        <div className="present-hud-group">
          <button
            type="button"
            className="present-hud-btn"
            disabled={safeIdx <= 0}
            title={isZh ? "上一页 (←)" : "Previous (←)"}
            onClick={goPrev}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            className="present-hud-counter"
            title={isZh ? "幻灯片总览与排序 (G)" : "Slide overview (G)"}
            onClick={() => setGridOpen((v) => !v)}
          >
            <strong>
              {visibleSlides.length > 0 ? `${safeIdx + 1} / ${visibleSlides.length}` : "0 / 0"}
            </strong>
            <span className="present-hud-title">
              {activeSlide?.name || boardTitle || ""}
            </span>
          </button>
          <button
            type="button"
            className="present-hud-btn"
            disabled={safeIdx >= visibleSlides.length - 1}
            title={isZh ? "下一页 (→ / Space)" : "Next (→ / Space)"}
            onClick={goNext}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </div>

        <span className="present-hud-sep" aria-hidden="true" />

        <div className="present-hud-group">
          <button
            type="button"
            className={`present-hud-btn ${laserOn ? "is-active is-laser" : ""}`}
            title={isZh ? "激光笔 (L)" : "Laser pointer (L)"}
            onClick={() => setLaserOn((v) => !v)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
            </svg>
            <span>{isZh ? "激光笔" : "Laser"}</span>
          </button>

          <button
            type="button"
            className={`present-hud-btn ${matteOn ? "is-active" : ""}`}
            title={isZh ? "画框聚光遮罩 (M)" : "Frame spotlight matte (M)"}
            onClick={() => setMatteOn((v) => !v)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <rect x="7" y="7" width="10" height="10" rx="1" />
            </svg>
            <span>{isZh ? "遮罩" : "Matte"}</span>
          </button>

          <button
            type="button"
            className={`present-hud-btn ${gridOpen ? "is-active" : ""}`}
            title={isZh ? "幻灯片目录与排序 (G)" : "Slide deck overview (G)"}
            onClick={() => setGridOpen((v) => !v)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
            <span>{isZh ? "总览" : "Slides"}</span>
          </button>

          <button
            type="button"
            className="present-hud-btn"
            title={isZh ? "按画框导出 PDF" : "Export slides as PDF"}
            onClick={onOpenPdfExport}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <path d="M14 2v6h6" />
              <path d="M12 18v-6M9 15l3 3 3-3" />
            </svg>
            <span>PDF</span>
          </button>

          <button
            type="button"
            className={`present-hud-btn ${isFullscreen ? "is-active" : ""}`}
            title={isZh ? "全屏切换 (F)" : "Toggle fullscreen (F)"}
            onClick={toggleFullscreen}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {isFullscreen ? (
                <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
              ) : (
                <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
              )}
            </svg>
          </button>
        </div>

        <span className="present-hud-sep" aria-hidden="true" />

        <button
          type="button"
          className="present-hud-btn is-exit"
          title={isZh ? "退出演示 (Esc)" : "Exit presentation (Esc)"}
          onClick={onExit}
        >
          <span>{isZh ? "退出" : "Exit"}</span>
        </button>
      </div>

      {/* Slide Overview & Reorder Drawer */}
      {gridOpen && (
        <div
          className="present-drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setGridOpen(false);
          }}
        >
          <div className={`island present-drawer ${isDark ? "theme-dark" : ""}`}>
            <div className="present-drawer-head">
              <div>
                <h4>{isZh ? "幻灯片目录与顺序" : "Slide Deck Order"}</h4>
                <p>
                  {isZh
                    ? `共 ${allFrames.length} 个画框，${visibleSlides.length} 页参与演示与 PDF 导出`
                    : `${visibleSlides.length} of ${allFrames.length} frames active in presentation & PDF`}
                </p>
              </div>
              <button
                type="button"
                className="tile-icon-btn"
                aria-label={isZh ? "关闭" : "Close"}
                onClick={() => setGridOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="present-slide-list">
              {allFrames.map((f, idx) => {
                const visIdx = visibleSlides.findIndex((s) => s.id === f.id);
                const isCurrent = activeSlide?.id === f.id;
                return (
                  <div
                    key={f.id}
                    className={`present-slide-row ${isCurrent ? "is-current" : ""} ${
                      f.hidden ? "is-hidden" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="present-slide-main"
                      disabled={f.hidden}
                      onClick={() => {
                        if (visIdx >= 0) {
                          setCurrentIdx(visIdx);
                          setGridOpen(false);
                        }
                      }}
                    >
                      <span className="present-slide-num">
                        {f.hidden ? "—" : f.slideNumber}
                      </span>
                      <span className="present-slide-name">{f.name}</span>
                      <span className="present-slide-dim">
                        {Math.round(f.width)}×{Math.round(f.height)}
                      </span>
                    </button>
                    {!readOnly && (
                      <div className="present-slide-actions">
                        <button
                          type="button"
                          className="present-mini-btn"
                          disabled={idx === 0}
                          title={isZh ? "上移" : "Move up"}
                          onClick={() => onMoveFrame?.(f.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="present-mini-btn"
                          disabled={idx === allFrames.length - 1}
                          title={isZh ? "下移" : "Move down"}
                          onClick={() => onMoveFrame?.(f.id, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className={`present-mini-btn ${f.hidden ? "is-off" : ""}`}
                          title={
                            f.hidden
                              ? isZh
                                ? "在演示中显示"
                                : "Show slide"
                              : isZh
                                ? "在演示中隐藏"
                                : "Hide slide"
                          }
                          onClick={() => onToggleFrameHidden?.(f.id)}
                        >
                          {f.hidden ? (isZh ? "隐藏" : "Off") : isZh ? "显示" : "On"}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
