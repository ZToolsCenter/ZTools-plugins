import type { HybridClock } from "@pasteboard-pro/core";
import type {
  CanonicalClipboardRecord,
  UrlMetadataUpdateGuard,
  ZToolsCanonicalClipboardStore,
} from "./clipboard-store";
import type { ZToolsWindowPreferencesStore } from "./window-preferences";
import { fetchUrlMetadata, shouldFetchUrlMetadata } from "./url-metadata-service";
import { detachDatabaseCommitLock } from "./clipboard-write-coordinator";
import { storedRecord } from "./clipboard-record-codec";

export type UrlMetadataSchedulerOptions = Readonly<{
  store: ZToolsCanonicalClipboardStore;
  windowPreferencesStore: ZToolsWindowPreferencesStore;
  onItemUpdated?: (docId?: string) => void;
  fetchDelayMs?: number;
}>;

type QueueEntry = Readonly<{
  itemId: string;
  url: string;
  guard: UrlMetadataUpdateGuard;
}>;

const MAX_QUEUE_SIZE = 64;
const MAX_PROCESSED_ITEMS = 2048;
const RECORD_DOCUMENT_PREFIX = "pasteboard-pro:record:";

function recordDocumentIdFor(
  store: ZToolsCanonicalClipboardStore,
  record: CanonicalClipboardRecord | undefined,
): string | undefined {
  if (record === undefined) return undefined;
  const cachedId = store.getRecordDocumentId?.(record.item.id);
  if (cachedId !== undefined) return cachedId;
  const fingerprint = record.item?.contentFingerprint;
  return typeof fingerprint === "string" && fingerprint.length > 0
    ? `${RECORD_DOCUMENT_PREFIX}${fingerprint}`
    : undefined;
}

function buildRecordGuard(record: CanonicalClipboardRecord, url: string): UrlMetadataUpdateGuard {
  const titleClock: HybridClock | undefined = record.item.fieldClocks.title;
  return {
    expectedUrl: url,
    expectedPayloadRevision: record.item.payload.revision,
    expectedContentFingerprint: record.item.contentFingerprint,
    expectedTitle: record.item.title,
    expectedTitleClock: titleClock === undefined ? undefined : { ...titleClock },
    preserveCustomTitle: true,
  };
}

function wasMetadataUpdateDiscarded(
  entry: QueueEntry,
  updated: CanonicalClipboardRecord | undefined,
): boolean {
  if (updated === undefined) return true;
  const payload = updated.item?.payload;
  if (payload === undefined) return false;
  if (
    entry.guard.expectedUrl !== undefined &&
    payload.text?.trim() !== entry.guard.expectedUrl
  ) {
    return true;
  }
  if (
    entry.guard.expectedPayloadRevision !== undefined &&
    payload.revision !== entry.guard.expectedPayloadRevision
  ) {
    return true;
  }
  if (
    entry.guard.expectedContentFingerprint !== undefined &&
    updated.item.contentFingerprint !== entry.guard.expectedContentFingerprint
  ) {
    return true;
  }
  return false;
}

export class UrlMetadataScheduler {
  private readonly queue: QueueEntry[] = [];
  private readonly queuedItemIds = new Set<string>();
  private readonly processedItemIds = new Set<string>();
  private onItemUpdatedCallback?: (docId?: string) => void;
  private isProcessing = false;
  private isScanning = false;
  private isDestroyed = false;
  private delayTimer: ReturnType<typeof setTimeout> | undefined;
  private resolveDelay: (() => void) | undefined;
  private readonly fetchDelayMs: number;

  constructor(private readonly options: UrlMetadataSchedulerOptions) {
    this.fetchDelayMs = options.fetchDelayMs ?? 350;
  }

  setOnItemUpdated(callback: (docId?: string) => void): void {
    this.onItemUpdatedCallback = callback;
  }

  /**
   * Skip existing metadata and leave non-fetchable records out of the deduplication set.
   * @example scheduler.enqueueRecord(record);
   */
  enqueueRecord(record: CanonicalClipboardRecord): void {
    const { id, payload } = record.item;

    if (
      this.isDestroyed ||
      !payload.text ||
      payload.urlMeta?.title ||
      payload.urlMeta?.favicon ||
      this.queuedItemIds.has(id) ||
      this.processedItemIds.has(id)
    ) {
      return;
    }

    const trimmed = payload.text.trim();
    if (shouldFetchUrlMetadata(trimmed)) {
      this.enqueueValidated(id, trimmed, buildRecordGuard(record, trimmed));
    }
  }

  /**
   * Only queue fetchable URLs, without remembering rejected input.
   * @example scheduler.enqueue("item-1", "https://example.org");
   */
  enqueue(itemId: string, rawUrl: string): void {
    if (this.isDestroyed || this.queuedItemIds.has(itemId) || this.processedItemIds.has(itemId)) {
      return;
    }

    const trimmed = rawUrl.trim();

    if (shouldFetchUrlMetadata(trimmed)) {
      this.enqueueValidated(itemId, trimmed, {
        expectedUrl: trimmed,
        preserveCustomTitle: true,
      });
    }
  }

  /**
   * Retain at most the latest 2048 distinct IDs in insertion order.
   * @example this.markProcessed("item-1");
   */
  private markProcessed(itemId: string): void {
    this.processedItemIds.add(itemId);
    if (this.processedItemIds.size > MAX_PROCESSED_ITEMS) {
      const oldest = this.processedItemIds.values().next().value;

      if (oldest !== undefined) {
        this.processedItemIds.delete(oldest);
      }
    }
  }

  private enqueueValidated(
    itemId: string,
    url: string,
    guard: UrlMetadataUpdateGuard,
  ): void {
    // Bound memory if rapid copying occurs
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      const dropped = this.queue.shift();
      if (dropped) {
        this.queuedItemIds.delete(dropped.itemId);
        this.markProcessed(dropped.itemId);
      }
    }

    this.queuedItemIds.add(itemId);
    this.queue.push({ itemId, url, guard });
    detachDatabaseCommitLock(() => {
      void this.processQueue();
    });
  }

  private waitForNextFetch(): Promise<void> {
    return new Promise((resolve) => {
      this.resolveDelay = resolve;
      this.delayTimer = globalThis.setTimeout(() => {
        this.delayTimer = undefined;
        this.resolveDelay = undefined;
        resolve();
      }, this.fetchDelayMs);
      (this.delayTimer as unknown as { unref?: () => void }).unref?.();
    });
  }

  /**
   * Check preferences before any network work; leave skipped entries retryable.
   * @example await this.processQueue();
   */
  private async processQueue(): Promise<void> {
    if (this.isProcessing || this.isDestroyed || this.queue.length === 0) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0 && !this.isDestroyed) {
        const entry = this.queue.shift();
        if (!entry) break;
        let fetchEnabled = false;

        try {
          const preferences = await this.options.windowPreferencesStore.get();

          fetchEnabled = preferences.fetchUrlMetadata !== false;
        } catch {
          // Unknown preferences must not authorize sending clipboard URLs.
        }

        if (this.isDestroyed || !fetchEnabled) {
          this.queue.length = 0;
          this.queuedItemIds.clear();
          break;
        }

        this.queuedItemIds.delete(entry.itemId);
        this.markProcessed(entry.itemId);

        try {
          const metadata = await fetchUrlMetadata(entry.url);
          if (this.isDestroyed) break;
          if (metadata && (metadata.title || metadata.favicon || metadata.hostname)) {
            const updated = await this.options.store.updateItemUrlMetadata(
              entry.itemId,
              metadata,
              entry.guard,
            );
            if (this.isDestroyed) break;
            if (wasMetadataUpdateDiscarded(entry, updated)) continue;
            const docId = recordDocumentIdFor(this.options.store, updated);
            this.options.onItemUpdated?.(docId);
            this.onItemUpdatedCallback?.(docId);
          }
        } catch {
          if (this.isDestroyed) break;
          // Failures should never disrupt or crash the app
        }

        // Delay between fetches to avoid network/CPU spikes
        if (this.queue.length > 0 && !this.isDestroyed) {
          await this.waitForNextFetch();
          if (this.isDestroyed) break;
        }
      }
    } finally {
      this.isProcessing = false;
    }
  }

  async scanHistoricalItems(maxCount = 50): Promise<number> {
    if (this.isDestroyed || this.isScanning) return 0;
    this.isScanning = true;

    try {
      try {
        const preferences = await this.options.windowPreferencesStore.get();
        if (this.isDestroyed || preferences.fetchUrlMetadata === false) {
          return 0;
        }
      } catch {
        return 0;
      }

      let enqueuedCount = 0;
      try {
        const documents = await this.options.store.readHistoryDocuments();
        if (this.isDestroyed) return 0;
        for (let index = 0; index < documents.length; index += 1) {
          if (this.isDestroyed || enqueuedCount >= maxCount) break;
          if (index > 0 && index % 200 === 0) {
            await new Promise<void>((resolve) => {
              const timer = globalThis.setTimeout(resolve, 0);
              (timer as unknown as { unref?: () => void }).unref?.();
            });
            if (this.isDestroyed) break;
          }

          const record = storedRecord(documents[index]);
          if (!record) continue;

          const item = record.item;
          if (this.queuedItemIds.has(item.id) || this.processedItemIds.has(item.id)) continue;

          const text = item.payload.text?.trim() ?? "";
          if (text.length === 0) continue;

          const hasMeta = Boolean(item.payload.urlMeta?.title || item.payload.urlMeta?.favicon);
          if (!hasMeta && shouldFetchUrlMetadata(text)) {
            this.enqueueValidated(item.id, text, buildRecordGuard(record, text));
            enqueuedCount += 1;
          }
        }
      } catch (error) {
        console.warn("[pasteboard-pro] url metadata historical scan failed", error);
      }

      return enqueuedCount;
    } finally {
      this.isScanning = false;
    }
  }

  destroy(): void {
    this.isDestroyed = true;
    this.queue.length = 0;
    this.queuedItemIds.clear();
    if (this.delayTimer !== undefined) {
      globalThis.clearTimeout(this.delayTimer);
      this.delayTimer = undefined;
    }
    if (this.resolveDelay !== undefined) {
      const resolve = this.resolveDelay;
      this.resolveDelay = undefined;
      resolve();
    }
  }
}
