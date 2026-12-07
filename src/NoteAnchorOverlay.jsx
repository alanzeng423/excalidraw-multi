import { useEffect, useRef, useState } from "react";
import { computeNoteBorderScreenRect } from "./outlineCore";

/**
 * Lightweight OneNote-style subtle gray border rendered over the default note
 * anchor text box (pointer-events: none, zero impact on exports or hit-testing).
 *
 * Updates arrive imperatively via `busRef` so canvas panning/zooming/typing
 * never causes parent BoardCanvas re-renders.
 */
export default function NoteAnchorOverlay({ busRef, isDark = false }) {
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

  if (!payload?.note || !payload?.viewport) return null;
  const rect = computeNoteBorderScreenRect(payload.note, payload.viewport);
  if (!rect) return null;

  const isRotated = Math.abs(rect.angle) > 0.001;
  return (
    <div className="note-anchor-border-layer" aria-hidden="true">
      <div
        className={`note-anchor-frame ${isDark ? "is-dark" : ""} ${
          payload.editing ? "is-editing" : payload.selected ? "is-selected" : ""
        } ${payload.note.customData?.isPlaceholder ? "is-placeholder" : ""}`}
        style={{
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
          borderRadius: `${rect.borderRadius}px`,
          transform: isRotated ? `rotate(${rect.angle}rad)` : undefined,
        }}
      >
        <div
          className="note-anchor-frame-top"
          style={{ height: `${rect.headerHeight}px` }}
        >
          <span className="note-anchor-frame-grip" />
        </div>
      </div>
    </div>
  );
}
