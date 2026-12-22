import { describe, expect, it, vi } from "vitest";

import { PasteItemSchema, type PasteItem } from "@pasteboard-pro/core";
import {
  createFullDragItemCache,
  HISTORY_PREVIEW_BOUNDARY,
  isPreviewPossiblyTruncated,
  markPreviewTruncated,
  populateDragDataTransfer,
  writeSourceDragData,
} from "../src/drag-content";

function item(overrides: Partial<PasteItem> = {}): PasteItem {
  return PasteItemSchema.parse({
    id: "item-1",
    kind: "text",
    sourceDeviceId: "device-1",
    copiedAt: "2026-07-17T00:00:00.000Z",
    updatedAt: "2026-07-17T00:00:00.000Z",
    contentFingerprint: "fingerprint-1",
    payload: { revision: "revision-1" },
    pinned: false,
    fieldClocks: {},
    ...overrides,
  });
}

function transfer(): {
  setData: (format: string, data: string) => void;
  effectAllowed: string;
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    setData(format, data) {
      values.set(format, data);
    },
    effectAllowed: "none",
    values,
  };
}

describe("source clipboard drag data", () => {
  it("exposes the original plain text to external drop targets", () => {
    const dataTransfer = transfer();

    writeSourceDragData(
      item({ payload: { revision: "revision-1", text: "actual source text" } }),
      dataTransfer,
    );

    expect(dataTransfer.values).toEqual(
      new Map([
        ["application/x-pasteboard-pro-item", "item-1"],
        ["text/plain", "actual source text"],
      ]),
    );
    expect(dataTransfer.effectAllowed).toBe("copy");
  });

  it("provides both plain and rich source formats for rich text", () => {
    const dataTransfer = transfer();

    writeSourceDragData(
      item({
        kind: "rich_text",
        payload: {
          revision: "revision-1",
          text: "plain source",
          html: "<strong>rich source</strong>",
        },
      }),
      dataTransfer,
    );

    expect(dataTransfer.values.get("text/plain")).toBe("plain source");
    expect(dataTransfer.values.get("text/html")).toBe("<strong>rich source</strong>");
  });

  it("does not turn image or file records into internal links", () => {
    for (const clipboardItem of [
      item({
        id: "image-1",
        kind: "image",
        payload: {
          revision: "revision-image",
          text: "https://example.test/image",
          blobId: "blob-image",
        },
      }),
      item({
        id: "files-1",
        kind: "files",
        payload: {
          revision: "revision-files",
          text: "https://example.test/files",
          filePaths: ["/tmp/report.pdf"],
        },
      }),
    ]) {
      const dataTransfer = transfer();
      writeSourceDragData(clipboardItem, dataTransfer);

      expect(dataTransfer.values).toEqual(
        new Map([["application/x-pasteboard-pro-item", clipboardItem.id]]),
      );
      expect(dataTransfer.effectAllowed).toBe("copy");
    }
  });

  it("detects truncated previews at the 4096 boundary or via explicit truncation markers", () => {
    const shortItem = item({ payload: { revision: "r1", text: "short" } });
    const exactBoundaryText = item({
      payload: { revision: "r1", text: "a".repeat(HISTORY_PREVIEW_BOUNDARY) },
    });
    const surrogateBoundaryHtml = item({
      kind: "html",
      payload: {
        revision: "r1",
        text: "preview",
        html: "<p>" + "x".repeat(HISTORY_PREVIEW_BOUNDARY - 4),
      },
    });
    const fullLegacyText = item({
      payload: { revision: "r1", text: "z".repeat(HISTORY_PREVIEW_BOUNDARY + 500) },
    });
    const markedItem = item({ payload: { revision: "r1", text: "marked" } });
    markPreviewTruncated(markedItem);
    const imageItem = item({
      kind: "image",
      payload: { revision: "r1", text: "x".repeat(HISTORY_PREVIEW_BOUNDARY), blobId: "b1" },
    });

    expect(isPreviewPossiblyTruncated(shortItem)).toBe(false);
    expect(isPreviewPossiblyTruncated(exactBoundaryText)).toBe(true);
    expect(isPreviewPossiblyTruncated(surrogateBoundaryHtml)).toBe(true);
    expect(isPreviewPossiblyTruncated(fullLegacyText)).toBe(false);
    expect(isPreviewPossiblyTruncated(markedItem)).toBe(true);
    expect(isPreviewPossiblyTruncated(imageItem)).toBe(false);
  });

  it("caches prefetched full items by (id, revision) with bounded LRU eviction and dedupes in-flight loads", async () => {
    const cache = createFullDragItemCache(2);
    const makePreview = (id: string, revision = "r1") =>
      item({
        id,
        contentFingerprint: `fp-${id}`,
        payload: { revision, text: "a".repeat(HISTORY_PREVIEW_BOUNDARY) },
      });
    const makeFull = (id: string, revision = "r1") =>
      item({
        id,
        contentFingerprint: `fp-${id}`,
        payload: { revision, text: `full-${id}-${revision}-${"b".repeat(5_000)}` },
      });

    let resolveFirst!: (value: unknown) => void;
    const fetcher = vi.fn(
      (id: string) =>
        id === "item-a"
          ? new Promise((resolve) => { resolveFirst = resolve; })
          : Promise.resolve(makeFull(id)),
    );

    const pA = makePreview("item-a");
    const firstA = cache.prefetch(pA, fetcher);
    const secondA = cache.prefetch(pA, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("item-a", "fp-item-a");
    resolveFirst(makeFull("item-a"));
    await Promise.all([firstA, secondA]);

    const pB = makePreview("item-b");
    const pC = makePreview("item-c");
    await cache.prefetch(pB, fetcher);
    // Touch item-a so item-b becomes least recently used before inserting item-c.
    expect(cache.get(pA)?.payload.text).toContain("full-item-a-r1");
    await cache.prefetch(pC, fetcher);

    expect(cache.size).toBe(2);
    expect(cache.get(pA)).toBeDefined();
    expect(cache.get(pB)).toBeUndefined();
    expect(cache.get(pC)).toBeDefined();

    // Changing revision misses the cache instead of serving stale content.
    expect(cache.get(makePreview("item-a", "r2"))).toBeUndefined();
  });

  it("blocks truncated external drag until full content is cached, then writes complete text and HTML", async () => {
    const cache = createFullDragItemCache(4);
    const preview = item({
      id: "rich-long",
      kind: "rich_text",
      payload: {
        revision: "rev-1",
        text: "p".repeat(HISTORY_PREVIEW_BOUNDARY),
        html: "<div>" + "h".repeat(HISTORY_PREVIEW_BOUNDARY - 5),
      },
    });
    const full = item({
      id: "rich-long",
      kind: "rich_text",
      payload: {
        revision: "rev-1",
        text: "p".repeat(6_000) + "-END",
        html: "<div>" + "h".repeat(6_000) + "</div>",
      },
    });

    const blockedTransfer = transfer();
    expect(populateDragDataTransfer(preview, blockedTransfer, { cache, canPrefetch: true })).toBe(false);
    expect(blockedTransfer.values.size).toBe(0);

    // Failed fetch does not poison the cache.
    const flakyFetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(full);
    await expect(cache.prefetch(preview, flakyFetch)).resolves.toBeUndefined();
    expect(populateDragDataTransfer(preview, transfer(), { cache, canPrefetch: true })).toBe(false);

    await expect(cache.prefetch(preview, flakyFetch)).resolves.toEqual(full);
    const readyTransfer = transfer();
    expect(populateDragDataTransfer(preview, readyTransfer, { cache, canPrefetch: true })).toBe(true);
    expect(readyTransfer.values.get("text/plain")).toBe(full.payload.text);
    expect(readyTransfer.values.get("text/html")).toBe(full.payload.html);
  });
});
