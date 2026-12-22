import { pasteboardTokens } from "@pasteboard-pro/design-tokens";
import type { ShelfUiVersion } from "../preload/window-preferences";

const HORIZONTAL_TIMELINE_CHROME_PX = 46;
const VERTICAL_TIMELINE_CHROME_PX = 170;
const MIN_ESTIMATED_VIEWPORT_PX = 120;
const DEFAULT_ESTIMATED_VIEWPORT_PX = 800;

/** Initial card size estimate matching CSS tokens before the first DOM measure. */
export function estimateTimelineCardSize(
  uiVersion: ShelfUiVersion,
  vertical: boolean,
  compact: boolean,
): number {
  if (vertical) {
    if (uiVersion === "modern") return compact ? 180 : 270;
    return compact ? 108 : 142;
  }
  if (uiVersion === "modern") return compact ? 200 : 264;
  return compact
    ? pasteboardTokens.compactCardWidth
    : pasteboardTokens.expandedCardWidth;
}

/** Initial viewport extent estimate before the first DOM measure. */
export function estimateTimelineViewport(
  vertical: boolean,
  hostWindow: Readonly<{ innerWidth: number; innerHeight: number }> | undefined =
    typeof window === "undefined" ? undefined : window,
): number {
  if (hostWindow === undefined) return DEFAULT_ESTIMATED_VIEWPORT_PX;
  const extent = vertical ? hostWindow.innerHeight : hostWindow.innerWidth;
  if (extent <= 0) return DEFAULT_ESTIMATED_VIEWPORT_PX;
  const chrome = vertical ? VERTICAL_TIMELINE_CHROME_PX : HORIZONTAL_TIMELINE_CHROME_PX;
  return Math.max(Math.min(extent, MIN_ESTIMATED_VIEWPORT_PX), extent - chrome);
}

/** Fixed-size cards share a scroll axis in horizontal and vertical docks. */
export function timelineRange(
  count: number,
  stride: number,
  offset: number,
  viewport: number,
): Readonly<{ start: number; end: number }> {
  if (count === 0) return { start: 0, end: 0 };
  const first = Math.min(count - 1, Math.max(0, Math.floor(offset / stride)));
  const visibleEnd = Math.min(count, Math.max(first + 1, Math.ceil((offset + viewport) / stride)));
  const visibleCount = visibleEnd - first;
  // Keep 30–50 cards warm, sharing the buffer across both sides. A viewport
  // large enough to show more than 50 cards must still be covered completely.
  const size = Math.min(count, Math.max(visibleCount, Math.min(50, Math.max(30, visibleCount + 20))));
  const start = Math.max(0, Math.min(count - size, first - Math.floor((size - visibleCount) / 2)));
  return { start, end: start + size };
}

/** Bring even an unmounted keyboard target into view, without a DOM lookup. */
export function timelineFocusOffset(
  index: number,
  stride: number,
  cardSize: number,
  offset: number,
  viewport: number,
): number {
  const start = index * stride;
  if (start < offset) return start;
  if (start + cardSize > offset + viewport) {
    return cardSize > viewport ? start : Math.max(0, start + cardSize - viewport);
  }
  return offset;
}
