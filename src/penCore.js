// Pen box presets, per-device pen/writing-mode preferences and touch-gesture
// math for iPad writing mode. Pure logic (no React / DOM) so it can be tested.

export const PENS_STORAGE_KEY = "excalidraw-multi:pens:v1";
export const ACTIVE_PEN_STORAGE_KEY = "excalidraw-multi:active-pen:v1";
export const WRITING_MODE_STORAGE_KEY = "excalidraw-multi:writing-mode:v1";
export const PEN_MODE_STORAGE_KEY = "excalidraw-multi:pen-mode:v1";

/** Excalidraw appState keys that describe the device, not the board. */
export const DEVICE_APP_STATE_KEYS = Object.freeze(["penMode", "penDetected"]);

export const MIN_PEN_WIDTH = 0.5;
export const MAX_PEN_WIDTH = 12;
export const MIN_PEN_OPACITY = 10;
export const MAX_PEN_OPACITY = 100;
export const MAX_PENS = 10;

export const PEN_KINDS = ["fountain", "gel", "marker", "highlighter"];

export const PEN_COLOR_SWATCHES = [
  "#1e1e1e",
  "#343a40",
  "#1971c2",
  "#0c8599",
  "#2f9e44",
  "#e03131",
  "#c2255c",
  "#f08c00",
  "#ffd43b",
  "#69db7c",
  "#74c0fc",
  "#b197fc",
];

export const DEFAULT_PENS = Object.freeze([
  { id: "pen-fountain", name: "钢笔", kind: "fountain", color: "#1e1e1e", width: 1, opacity: 100 },
  { id: "pen-gel", name: "中性笔", kind: "gel", color: "#1971c2", width: 1.5, opacity: 100 },
  { id: "pen-red", name: "红笔", kind: "fountain", color: "#e03131", width: 1, opacity: 100 },
  { id: "pen-marker", name: "马克笔", kind: "marker", color: "#1e1e1e", width: 3, opacity: 100 },
  { id: "pen-highlighter", name: "荧光笔", kind: "highlighter", color: "#ffd43b", width: 6, opacity: 35 },
]);

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function getStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function readJson(storage, key) {
  const s = getStorage(storage);
  if (!s) return undefined;
  try {
    const raw = s.getItem(key);
    return raw == null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(storage, key, value) {
  const s = getStorage(storage);
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {}
}

export function clampPenWidth(width) {
  const n = width == null || width === "" ? NaN : Number(width);
  if (!Number.isFinite(n)) return 1;
  const clamped = Math.min(MAX_PEN_WIDTH, Math.max(MIN_PEN_WIDTH, n));
  return Math.round(clamped * 10) / 10;
}

export function clampPenOpacity(opacity) {
  const n = opacity == null || opacity === "" ? NaN : Number(opacity);
  if (!Number.isFinite(n)) return 100;
  return Math.round(Math.min(MAX_PEN_OPACITY, Math.max(MIN_PEN_OPACITY, n)));
}

export function normalizePen(raw, fallbackId = "pen") {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallbackId;
  const name =
    typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 12) : "笔";
  const kind = PEN_KINDS.includes(raw.kind) ? raw.kind : "fountain";
  const color =
    typeof raw.color === "string" && HEX_COLOR_RE.test(raw.color.trim())
      ? raw.color.trim().toLowerCase()
      : "#1e1e1e";
  return {
    id,
    name,
    kind,
    color,
    width: clampPenWidth(raw.width),
    opacity: clampPenOpacity(raw.opacity),
  };
}

export function normalizePens(list) {
  if (!Array.isArray(list)) return DEFAULT_PENS.map((p) => ({ ...p }));
  const seen = new Set();
  const out = [];
  list.forEach((raw, i) => {
    if (out.length >= MAX_PENS) return;
    const pen = normalizePen(raw, `pen-${i}`);
    if (!pen) return;
    let id = pen.id;
    while (seen.has(id)) id = `${pen.id}-${out.length}`;
    seen.add(id);
    out.push({ ...pen, id });
  });
  return out.length ? out : DEFAULT_PENS.map((p) => ({ ...p }));
}

export function loadPens(storage) {
  return normalizePens(readJson(storage, PENS_STORAGE_KEY));
}

export function savePens(pens, storage) {
  writeJson(storage, PENS_STORAGE_KEY, normalizePens(pens));
}

export function loadActivePenId(pens, storage) {
  const id = readJson(storage, ACTIVE_PEN_STORAGE_KEY);
  if (typeof id === "string" && pens.some((p) => p.id === id)) return id;
  return pens[0]?.id ?? null;
}

export function saveActivePenId(id, storage) {
  writeJson(storage, ACTIVE_PEN_STORAGE_KEY, id);
}

export function loadWritingMode(storage) {
  return readJson(storage, WRITING_MODE_STORAGE_KEY) === true;
}

export function saveWritingMode(enabled, storage) {
  writeJson(storage, WRITING_MODE_STORAGE_KEY, Boolean(enabled));
}

/** Per-device Excalidraw pen mode ({ penMode, penDetected }); never synced with boards. */
export function loadDevicePenMode(storage) {
  const v = readJson(storage, PEN_MODE_STORAGE_KEY);
  return {
    penMode: Boolean(v?.penMode),
    penDetected: Boolean(v?.penDetected),
  };
}

export function saveDevicePenMode(state, storage) {
  writeJson(storage, PEN_MODE_STORAGE_KEY, {
    penMode: Boolean(state?.penMode),
    penDetected: Boolean(state?.penDetected),
  });
}

/** Excalidraw appState patch that makes new freedraw strokes use this pen. */
export function penToAppState(pen) {
  return {
    currentItemStrokeColor: pen.color,
    currentItemStrokeWidth: pen.width,
    currentItemOpacity: pen.opacity,
  };
}

/** Returns a copy of `pen` updated from Excalidraw's current item style, or null if unchanged. */
export function penFromAppState(pen, appState) {
  if (!pen || !appState) return null;
  const next = normalizePen({
    ...pen,
    color: appState.currentItemStrokeColor ?? pen.color,
    width: appState.currentItemStrokeWidth ?? pen.width,
    opacity: appState.currentItemOpacity ?? pen.opacity,
  });
  if (
    next.color === pen.color &&
    next.width === pen.width &&
    next.opacity === pen.opacity
  ) {
    return null;
  }
  return next;
}

export function createPenId(pens) {
  let n = pens.length + 1;
  let id = `pen-custom-${n}`;
  while (pens.some((p) => p.id === id)) id = `pen-custom-${++n}`;
  return id;
}

export function movePen(pens, id, delta) {
  const i = pens.findIndex((p) => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= pens.length) return pens;
  const next = pens.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

// ---------------------------------------------------------------------------
// Writing-mode touch gestures

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 30;

/** Tools for which writing mode takes over finger touches (pan / pinch). */
export function isFingerGestureTool(toolType) {
  return !["selection", "text", "image", "hand"].includes(toolType);
}

export function clampZoom(z) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** One-finger pan: screen delta (px) → new scroll (scene units). */
export function panScroll({ scrollX, scrollY, zoom }, dx, dy) {
  return { scrollX: scrollX + dx / zoom, scrollY: scrollY + dy / zoom };
}

/**
 * Two-finger pinch: keeps the scene point that was under the starting
 * midpoint under the current midpoint, while scaling zoom by the change in
 * finger distance. Points are viewport coords relative to the canvas.
 */
export function pinchState(start, current) {
  const zoom = clampZoom(start.zoom * (current.distance / (start.distance || 1)));
  const anchorX = start.center.x / start.zoom - start.scrollX;
  const anchorY = start.center.y / start.zoom - start.scrollY;
  return {
    zoom,
    scrollX: current.center.x / zoom - anchorX,
    scrollY: current.center.y / zoom - anchorY,
  };
}

export function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * The viewport a gesture should start from: the committed app state with any
 * not-yet-flushed scroll/zoom patch applied on top.
 */
export function withPendingViewport(appState, pending) {
  if (!pending) return appState;
  return {
    ...appState,
    scrollX: pending.scrollX ?? appState.scrollX,
    scrollY: pending.scrollY ?? appState.scrollY,
    zoom: pending.zoom ?? appState.zoom,
  };
}
