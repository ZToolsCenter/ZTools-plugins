import type { DockEdge } from "@pasteboard-pro/design-tokens";
import { timelineRange } from "./virtual-timeline";

export const FLOATING_GRID_COLUMNS = 3;
export const FLOATING_GRID_GAP_PX = 12;
export const FLOATING_CARD_HEIGHT_EXPANDED = 186;
export const FLOATING_CARD_HEIGHT_COMPACT = 136;

export const DOCK_EDGE_OPTIONS: readonly (readonly [DockEdge, string])[] = [
  ["bottom", "下方"],
  ["top", "上方"],
  ["left", "左侧"],
  ["right", "右侧"],
  ["floating", "悬浮"],
];

export const DOCK_EDGE_HINT =
  "贴边模式会在鼠标所在屏幕边缘弹出；选择「悬浮」则直接嵌在 ZTools 主悬浮框内以多列网格显示。";

const FLOATING_DATASET_KEY = "pbZtoolsFloating";
const HOST_SEARCH_EVENT = "pasteboard-pro:host-search";

let applyingHostSearch = false;

/**
 * Detects whether the current page is running inside the ZTools main window
 * (neither `?shelf=1` external dock nor `?panel=...` auxiliary dialog).
 */
export function detectEmbeddedFloatingWindow(params: URLSearchParams): boolean {
  return params.get("shelf") !== "1" && params.get("panel") === null;
}

export function setEmbeddedFloatingDataset(active: boolean): void {
  const dataset = typeof document === "undefined" ? undefined : document.documentElement?.dataset;
  if (dataset === undefined) return;
  if (active) {
    dataset[FLOATING_DATASET_KEY] = "true";
  } else {
    delete dataset[FLOATING_DATASET_KEY];
  }
}

export function isEmbeddedFloatingActive(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement?.dataset?.[FLOATING_DATASET_KEY] === "true"
  );
}

export function floatingGridCardHeight(compact: boolean): number {
  return compact ? FLOATING_CARD_HEIGHT_COMPACT : FLOATING_CARD_HEIGHT_EXPANDED;
}

export function floatingGridRange(
  count: number,
  stride: number,
  offset: number,
  viewport: number,
): Readonly<{ start: number; end: number }> {
  const rows = Math.ceil(count / FLOATING_GRID_COLUMNS);
  const rowRange = timelineRange(rows, stride, offset, viewport);
  return {
    start: rowRange.start * FLOATING_GRID_COLUMNS,
    end: Math.min(count, rowRange.end * FLOATING_GRID_COLUMNS),
  };
}

export function floatingGridContentStyle(
  count: number,
  stride: number,
  gap: number,
): Record<string, string> {
  const rows = Math.ceil(count / FLOATING_GRID_COLUMNS);
  const height = Math.max(0, rows * stride - gap);
  return { height: `${height}px`, width: "100%" };
}

export function floatingGridSlotStyle(
  index: number,
  stride: number,
): Record<string, string> {
  const row = Math.floor(index / FLOATING_GRID_COLUMNS);
  const col = index % FLOATING_GRID_COLUMNS;
  const totalGap = (FLOATING_GRID_COLUMNS - 1) * FLOATING_GRID_GAP_PX;
  return {
    top: `${row * stride}px`,
    left: `calc(${col} * ((100% - ${totalGap}px) / ${FLOATING_GRID_COLUMNS} + ${FLOATING_GRID_GAP_PX}px))`,
    width: `calc((100% - ${totalGap}px) / ${FLOATING_GRID_COLUMNS})`,
  };
}

export function floatingGridLoadMoreThreshold(count: number, stride: number): number {
  return (Math.ceil(count / FLOATING_GRID_COLUMNS) - 5) * stride;
}

export function floatingGridRowIndex(index: number): number {
  return Math.floor(index / FLOATING_GRID_COLUMNS);
}

/**
 * Binds ZTools host sub-input search events to the Paste query state with
 * re-entrancy protection so Chinese IME composition is never interrupted.
 */
export function bindEmbeddedHostSearch(
  getQuery: () => string,
  updateQuery: (value: string) => void,
  hostWindow: Window = window,
): () => void {
  const onHostSearch = (event: Event): void => {
    const detail = (event as CustomEvent<{ text?: unknown } | undefined>).detail;
    const text = typeof detail?.text === "string" ? detail.text : "";
    if (getQuery() === text) return;
    applyingHostSearch = true;
    try {
      updateQuery(text);
    } finally {
      applyingHostSearch = false;
    }
  };
  hostWindow.addEventListener(HOST_SEARCH_EVENT, onHostSearch);
  return () => {
    hostWindow.removeEventListener(HOST_SEARCH_EVENT, onHostSearch);
  };
}

export function syncQueryToHostSearch(text: string): void {
  if (!isEmbeddedFloatingActive() || applyingHostSearch) return;
  try {
    window.pasteboardPro?.syncHostSearch?.(text);
  } catch {
    // Ignore hosts without sub-input syncing.
  }
}

export function focusEmbeddedHostSearch(): boolean {
  if (!isEmbeddedFloatingActive()) return false;
  if (typeof window.pasteboardPro?.focusHostSearch !== "function") return false;
  try {
    window.pasteboardPro.focusHostSearch();
    return true;
  } catch {
    return false;
  }
}
