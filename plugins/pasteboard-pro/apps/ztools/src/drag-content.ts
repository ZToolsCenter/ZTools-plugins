import { PasteItemSchema, type PasteItem } from "@pasteboard-pro/core";

/** Preview length boundary enforced by HistorySearchIndex. */
export const HISTORY_PREVIEW_BOUNDARY = 4_096;

/** Upper bound for cached full clipboard records awaiting drag-and-drop. */
export const MAX_DRAG_ITEM_CACHE_SIZE = 16;

const PREVIEW_TRUNCATION_MIN_LENGTH = HISTORY_PREVIEW_BOUNDARY - 1;
const truncatedPreviewItems = new WeakSet<PasteItem>();

/** Subset of browser DataTransfer used when writing external clipboard drag payloads. */
export type DragDataTransfer = {
  setData(format: string, data: string): void;
  effectAllowed: string;
};

/** Preload fetcher signature used to hydrate truncated preview cards with full records. */
export type HistoryItemFetcher = (itemId: string, fingerprint?: string) => Promise<unknown>;

/** Bounded LRU cache for prefetched full clipboard items keyed by `(id, revision)`. */
export type FullDragItemCache = Readonly<{
  readonly size: number;
  get(item: PasteItem): PasteItem | undefined;
  prefetch(item: PasteItem, fetcher?: HistoryItemFetcher): Promise<PasteItem | undefined>;
  clear(): void;
}>;

/**
 * Inspect an unparsed paged history entry for an explicit truncation flag from the worker.
 * @example hasTruncatedPreviewFlag({ previewTruncated: true })
 */
export function hasTruncatedPreviewFlag(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { previewTruncated?: unknown }).previewTruncated === true
  );
}

/**
 * Record that a parsed PasteItem came from a truncated card preview without mutating its shape.
 * @example markPreviewTruncated(parsedItem)
 */
export function markPreviewTruncated(item: PasteItem): void {
  truncatedPreviewItems.add(item);
}

/**
 * Check whether an item carries an explicit worker truncation marker.
 * @example isPreviewExplicitlyTruncated(cardItem)
 */
export function isPreviewExplicitlyTruncated(item: PasteItem): boolean {
  return truncatedPreviewItems.has(item) || hasTruncatedPreviewFlag(item);
}

function isAtPreviewBoundary(value: string | undefined): boolean {
  return (
    value !== undefined &&
    value.length >= PREVIEW_TRUNCATION_MIN_LENGTH &&
    value.length <= HISTORY_PREVIEW_BOUNDARY
  );
}

/**
 * Detect whether a card item's draggable text/HTML preview may be truncated at the 4096 boundary.
 * @example if (isPreviewPossiblyTruncated(item)) void prefetchFullDragItem(item)
 */
export function isPreviewPossiblyTruncated(item: PasteItem): boolean {
  if (item.kind === "image" || item.payload.filePaths !== undefined) {
    return false;
  }
  if (isPreviewExplicitlyTruncated(item)) {
    return true;
  }
  if (isAtPreviewBoundary(item.payload.text) || isAtPreviewBoundary(item.payload.html)) {
    return true;
  }
  return item.payload.text === undefined && isAtPreviewBoundary(item.ocrText);
}

function dragCacheKey(item: PasteItem): string {
  return `${item.id}\0${item.payload.revision}`;
}

/**
 * Create a bounded LRU cache of full PasteItems keyed by `(item.id, item.payload.revision)`.
 * @example const cache = createFullDragItemCache(16)
 */
export function createFullDragItemCache(maxSize = MAX_DRAG_ITEM_CACHE_SIZE): FullDragItemCache {
  const entries = new Map<string, PasteItem>();
  const inFlight = new Map<string, Promise<PasteItem | undefined>>();

  function get(item: PasteItem): PasteItem | undefined {
    const key = dragCacheKey(item);
    const cached = entries.get(key);
    if (cached === undefined) {
      return undefined;
    }
    entries.delete(key);
    entries.set(key, cached);
    return cached;
  }

  function store(key: string, fullItem: PasteItem): void {
    entries.delete(key);
    entries.set(key, fullItem);
    while (entries.size > maxSize) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  async function prefetch(
    item: PasteItem,
    fetcher: HistoryItemFetcher | undefined = window.pasteboardPro?.getHistoryItem,
  ): Promise<PasteItem | undefined> {
    if (!isPreviewPossiblyTruncated(item)) {
      return item;
    }
    const existing = get(item);
    if (existing !== undefined) {
      return existing;
    }
    if (fetcher === undefined) {
      return undefined;
    }

    const key = dragCacheKey(item);
    const pending = inFlight.get(key);
    if (pending !== undefined) {
      return pending;
    }

    let fetchPromise: Promise<unknown>;
    try {
      fetchPromise = Promise.resolve(fetcher(item.id, item.contentFingerprint));
    } catch (error) {
      fetchPromise = Promise.reject(error);
    }

    const request = fetchPromise
      .then((raw) => {
        if (raw === undefined || raw === null) return undefined;
        const parsed = PasteItemSchema.safeParse(raw);
        if (!parsed.success) return undefined;
        const resolved = parsed.data;
        if (resolved.id !== item.id || resolved.payload.revision !== item.payload.revision) {
          return undefined;
        }
        store(key, resolved);
        return resolved;
      })
      .catch(() => undefined)
      .finally(() => {
        if (inFlight.get(key) === request) {
          inFlight.delete(key);
        }
      });

    inFlight.set(key, request);
    return request;
  }

  function clear(): void {
    entries.clear();
    inFlight.clear();
  }

  return {
    get size(): number {
      return entries.size;
    },
    get,
    prefetch,
    clear,
  };
}

const defaultFullDragItemCache = createFullDragItemCache(MAX_DRAG_ITEM_CACHE_SIZE);

/**
 * Look up a prefetched full PasteItem in the default bounded drag cache.
 * @example const cached = getCachedFullDragItem(item)
 */
export function getCachedFullDragItem(item: PasteItem): PasteItem | undefined {
  return defaultFullDragItemCache.get(item);
}

/**
 * Prefetch and cache a truncated PasteItem's full text/HTML via preload `getHistoryItem`.
 * @example void prefetchFullDragItem(item)
 */
export function prefetchFullDragItem(
  item: PasteItem,
  fetcher?: HistoryItemFetcher,
): Promise<PasteItem | undefined> {
  return defaultFullDragItemCache.prefetch(item, fetcher);
}

/**
 * Clear all cached full drag records and in-flight prefetch trackers.
 * @example clearFullDragItemCache()
 */
export function clearFullDragItemCache(): void {
  defaultFullDragItemCache.clear();
}

/**
 * Populate DataTransfer for a card drag using cached full content when available.
 * Returns `false` when the preview is truncated and full content is not yet cached.
 * @example if (!populateDragDataTransfer(item, event.dataTransfer)) event.preventDefault()
 */
export function populateDragDataTransfer(
  item: PasteItem,
  dataTransfer: DragDataTransfer,
  options?: Readonly<{ cache?: FullDragItemCache; canPrefetch?: boolean }>,
): boolean {
  if (item.kind === "image" || item.payload.filePaths !== undefined) {
    writeSourceDragData(item, dataTransfer);
    return true;
  }
  const cache = options?.cache ?? defaultFullDragItemCache;
  const cached = cache.get(item);
  if (cached !== undefined) {
    writeSourceDragData(cached, dataTransfer);
    return true;
  }
  const canPrefetch = options?.canPrefetch ?? window.pasteboardPro?.getHistoryItem !== undefined;
  if (isPreviewPossiblyTruncated(item) && (canPrefetch || isPreviewExplicitlyTruncated(item))) {
    return false;
  }
  writeSourceDragData(item, dataTransfer);
  return true;
}

export function writeSourceDragData(
  item: PasteItem,
  dataTransfer: DragDataTransfer,
): void {
  dataTransfer.setData("application/x-pasteboard-pro-item", item.id);
  if (item.kind === "image" || item.payload.filePaths !== undefined) {
    dataTransfer.effectAllowed = "copy";
    return;
  }

  const text = item.payload.text ?? item.ocrText;
  if (text !== undefined) {
    dataTransfer.setData("text/plain", text);
  }
  if (item.payload.html !== undefined) {
    dataTransfer.setData("text/html", item.payload.html);
  }
  dataTransfer.effectAllowed = "copy";
}
