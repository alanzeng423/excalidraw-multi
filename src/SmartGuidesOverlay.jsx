import { useEffect, useRef, useState } from "react";

/**
 * PowerPoint-style Smart Guides SVG overlay rendered directly over the
 * Excalidraw canvas (pointer-events: none, zero interference with editing).
 *
 * Updates arrive imperatively via `busRef` so dragging/resizing never triggers
 * re-renders of the parent BoardCanvas / <Excalidraw> tree.
 */
export default function SmartGuidesOverlay({
  busRef,
  isDark = false,
  isZh = true,
}) {
  const [payload, setPayload] = useState(null);
  const sigRef = useRef("");

  useEffect(() => {
    if (!busRef) return;
    busRef.current = {
      update(nextPayload, sig) {
        if (sig && sig === sigRef.current) return;
        sigRef.current = sig || "";
        setPayload(nextPayload);
      },
      clear() {
        if (sigRef.current === "") return;
        sigRef.current = "";
        setPayload(null);
      },
    };
    return () => {
      busRef.current = null;
    };
  }, [busRef]);

  if (!payload?.guides || !payload?.viewport) return null;
  const {
    alignmentLines = [],
    spacingGuides = [],
    sizeGuides = [],
    linearGuide = null,
    snapBox = null,
    fading = false,
  } = payload.guides;

  if (
    alignmentLines.length === 0 &&
    spacingGuides.length === 0 &&
    sizeGuides.length === 0 &&
    !linearGuide
  ) {
    return null;
  }

  const zoom = payload.viewport.zoom || 1;
  const scrollX = payload.viewport.scrollX || 0;
  const scrollY = payload.viewport.scrollY || 0;

  const sx = (cx) => (cx + scrollX) * zoom;
  const sy = (cy) => (cy + scrollY) * zoom;

  const stroke = isDark ? "#ff6b6b" : "#ef4444";
  const pillBg = isDark ? "rgba(32, 22, 26, 0.94)" : "rgba(255, 245, 245, 0.96)";
  const pillBorder = isDark
    ? "rgba(255, 107, 107, 0.55)"
    : "rgba(239, 68, 68, 0.45)";
  const pillText = isDark ? "#ffd1d1" : "#c92a2a";

  const axisStroke = isDark ? "#4ade80" : "#16a34a";
  const axisPillBg = isDark
    ? "rgba(18, 34, 24, 0.94)"
    : "rgba(240, 253, 244, 0.96)";
  const axisPillBorder = isDark
    ? "rgba(74, 222, 128, 0.55)"
    : "rgba(22, 163, 74, 0.45)";
  const axisPillText = isDark ? "#bbf7d0" : "#15803d";

  const measurePillWidth = (text) => {
    let w = 14;
    for (const ch of String(text || "")) {
      w += ch.charCodeAt(0) > 127 ? 11.5 : 6.8;
    }
    return Math.max(34, Math.ceil(w));
  };

  const renderDoubleArrowH = (key, x1, x2, y, label) => {
    const lx1 = Math.min(x1, x2);
    const lx2 = Math.max(x1, x2);
    const len = lx2 - lx1;
    if (len < 6) return null;
    const mx = (lx1 + lx2) / 2;
    const arrow = Math.min(5, len * 0.25);
    const pillW = measurePillWidth(label);
    return (
      <g key={key}>
        <line x1={lx1} y1={y - 5} x2={lx1} y2={y + 5} stroke={stroke} strokeWidth="1.25" />
        <line x1={lx2} y1={y - 5} x2={lx2} y2={y + 5} stroke={stroke} strokeWidth="1.25" />
        <line x1={lx1 + 1} y1={y} x2={lx2 - 1} y2={y} stroke={stroke} strokeWidth="1.35" />
        <polyline
          points={`${lx1 + arrow},${y - 3.2} ${lx1 + 1},${y} ${lx1 + arrow},${y + 3.2}`}
          fill="none"
          stroke={stroke}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={`${lx2 - arrow},${y - 3.2} ${lx2 - 1},${y} ${lx2 - arrow},${y + 3.2}`}
          fill="none"
          stroke={stroke}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {label && (
          <g transform={`translate(${mx}, ${y - 12})`}>
            <rect
              x={-pillW / 2}
              y={-9}
              width={pillW}
              height={17}
              rx={4}
              fill={pillBg}
              stroke={pillBorder}
              strokeWidth="1"
            />
            <text
              x={0}
              y={2.5}
              textAnchor="middle"
              fill={pillText}
              fontSize="10.5"
              fontWeight="600"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {label}
            </text>
          </g>
        )}
      </g>
    );
  };

  const renderDoubleArrowV = (key, x, y1, y2, label) => {
    const ly1 = Math.min(y1, y2);
    const ly2 = Math.max(y1, y2);
    const len = ly2 - ly1;
    if (len < 6) return null;
    const my = (ly1 + ly2) / 2;
    const arrow = Math.min(5, len * 0.25);
    const pillW = measurePillWidth(label);
    return (
      <g key={key}>
        <line x1={x - 5} y1={ly1} x2={x + 5} y2={ly1} stroke={stroke} strokeWidth="1.25" />
        <line x1={x - 5} y1={ly2} x2={x + 5} y2={ly2} stroke={stroke} strokeWidth="1.25" />
        <line x1={x} y1={ly1 + 1} x2={x} y2={ly2 - 1} stroke={stroke} strokeWidth="1.35" />
        <polyline
          points={`${x - 3.2},${ly1 + arrow} ${x},${ly1 + 1} ${x + 3.2},${ly1 + arrow}`}
          fill="none"
          stroke={stroke}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={`${x - 3.2},${ly2 - arrow} ${x},${ly2 - 1} ${x + 3.2},${ly2 - arrow}`}
          fill="none"
          stroke={stroke}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {label && (
          <g transform={`translate(${x + pillW / 2 + 7}, ${my})`}>
            <rect
              x={-pillW / 2}
              y={-8.5}
              width={pillW}
              height={17}
              rx={4}
              fill={pillBg}
              stroke={pillBorder}
              strokeWidth="1"
            />
            <text
              x={0}
              y={3}
              textAnchor="middle"
              fill={pillText}
              fontSize="10.5"
              fontWeight="600"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {label}
            </text>
          </g>
        )}
      </g>
    );
  };

  return (
    <svg
      className={`smart-guides-overlay ${fading ? "is-fading" : ""}`}
      aria-hidden="true"
    >
      {snapBox && !fading && (
        <rect
          x={sx(snapBox.left)}
          y={sy(snapBox.top)}
          width={Math.max(1, snapBox.width * zoom)}
          height={Math.max(1, snapBox.height * zoom)}
          fill="none"
          stroke={stroke}
          strokeWidth="1.25"
          strokeDasharray="4 3"
          opacity="0.65"
        />
      )}

      {alignmentLines.map((line, i) => {
        if (line.orientation === "vertical") {
          const x = sx(line.x);
          const y1 = sy(line.y1) - 10;
          const y2 = sy(line.y2) + 10;
          return (
            <g key={`al-v-${i}`}>
              <line
                x1={x}
                y1={y1}
                x2={x}
                y2={y2}
                stroke={stroke}
                strokeWidth={line.kind === "center" ? "1.35" : "1.15"}
                strokeDasharray="5 4"
                opacity="0.92"
              />
              <circle cx={x} cy={sy(line.y1)} r="2.2" fill={stroke} />
              <circle cx={x} cy={sy(line.y2)} r="2.2" fill={stroke} />
            </g>
          );
        }
        const y = sy(line.y);
        const x1 = sx(line.x1) - 10;
        const x2 = sx(line.x2) + 10;
        return (
          <g key={`al-h-${i}`}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke={stroke}
              strokeWidth={line.kind === "center" ? "1.35" : "1.15"}
              strokeDasharray="5 4"
              opacity="0.92"
            />
            <circle cx={sx(line.x1)} cy={y} r="2.2" fill={stroke} />
            <circle cx={sx(line.x2)} cy={y} r="2.2" fill={stroke} />
          </g>
        );
      })}

      {spacingGuides.map((seg, i) => {
        const label = `${seg.distance}`;
        if (seg.orientation === "horizontal") {
          return renderDoubleArrowH(
            `sp-h-${i}`,
            sx(seg.x1),
            sx(seg.x2),
            sy(seg.y),
            label
          );
        }
        return renderDoubleArrowV(
          `sp-v-${i}`,
          sx(seg.x),
          sy(seg.y1),
          sy(seg.y2),
          label
        );
      })}

      {sizeGuides.map((sg, i) =>
        sg.boxes.map((box, j) => {
          const isActive = j === 0;
          if (sg.axis === "width") {
            const y = sy(box.bottom) + 14;
            const label = isActive
              ? isZh
                ? `等宽 ${sg.value}`
                : `W ${sg.value}`
              : `${sg.value}`;
            return renderDoubleArrowH(
              `sz-w-${i}-${j}`,
              sx(box.left),
              sx(box.right),
              y,
              label
            );
          }
          const x = sx(box.right) + 14;
          const label = isActive
            ? isZh
              ? `等高 ${sg.value}`
              : `H ${sg.value}`
            : `${sg.value}`;
          return renderDoubleArrowV(
            `sz-h-${i}-${j}`,
            x,
            sy(box.top),
            sy(box.bottom),
            label
          );
        })
      )}
      {linearGuide && (() => {
        const gl = linearGuide.guideLine;
        const badge = linearGuide.badgeAnchor;
        const isH = linearGuide.orientation === "horizontal";
        const label = isH
          ? isZh
            ? "水平 0°"
            : "Horizontal 0°"
          : isZh
            ? "竖直 90°"
            : "Vertical 90°";
        const pillW = measurePillWidth(label) + 4;
        const bx = sx(badge.x) + pillW / 2 + 12;
        const by = sy(badge.y);
        return (
          <g key="linear-axis-guide">
            <line
              x1={sx(gl.x1)}
              y1={sy(gl.y1)}
              x2={sx(gl.x2)}
              y2={sy(gl.y2)}
              stroke={axisStroke}
              strokeWidth="1.35"
              strokeDasharray="5 4"
              opacity="0.92"
            />
            <circle
              cx={sx(linearGuide.anchorPoint.x)}
              cy={sy(linearGuide.anchorPoint.y)}
              r="2.6"
              fill={axisStroke}
            />
            <circle
              cx={sx(linearGuide.snappedMovingPoint.x)}
              cy={sy(linearGuide.snappedMovingPoint.y)}
              r="2.6"
              fill={axisStroke}
            />
            <g transform={`translate(${bx}, ${by})`}>
              <rect
                x={-pillW / 2}
                y={-9.5}
                width={pillW}
                height={19}
                rx={5}
                fill={axisPillBg}
                stroke={axisPillBorder}
                strokeWidth="1"
              />
              <text
                x={0}
                y={3.5}
                textAnchor="middle"
                fill={axisPillText}
                fontSize="10.5"
                fontWeight="600"
                fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif"
              >
                {label}
              </text>
            </g>
          </g>
        );
      })()}
    </svg>
  );
}
