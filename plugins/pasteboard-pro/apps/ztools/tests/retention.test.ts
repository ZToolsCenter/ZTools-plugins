import { describe, expect, it, vi } from "vitest";

import type { PasteItem } from "@pasteboard-pro/core";

import {
  executeRetentionPrune,
  type RetentionBlobStore,
} from "../preload/retention";
import type {
  CanonicalClipboardRecord,
  ZToolsCanonicalClipboardStore,
} from "../preload/clipboard-store";

const record = (
  id: string,
  copiedAt: string,
  options: {
    pinned?: boolean;
    pinboardId?: string;
    blobBytes?: number;
    pluginBlobId?: string;
    imagePath?: string;
  } = {},
): CanonicalClipboardRecord => {
  const item: PasteItem = {
    id,
    kind: options.pluginBlobId === undefined ? "text" : "image",
    sourceDeviceId: "device",
    copiedAt,
    updatedAt: copiedAt,
    contentFingerprint: `fp:${id}`,
    payload:
      options.pluginBlobId === undefined
        ? { revision: `rev:${id}`, text: id }
        : {
            revision: `rev:${id}`,
            blobId: options.pluginBlobId,
            mediaType: "image/png",
          },
    ...(options.pinboardId === undefined
      ? {}
      : { pinboardId: options.pinboardId }),
    pinned: options.pinned ?? false,
    fieldClocks: {},
  };
  return {
    item,
    origin: {
      host: "ztools",
      hostItemId: `host:${id}`,
      hostType: options.pluginBlobId === undefined ? "text" : "image",
      ...(options.blobBytes === undefined
        ? {}
        : { blobBytes: options.blobBytes }),
      ...(options.pluginBlobId === undefined
        ? {}
        : {
            pluginBlobId: options.pluginBlobId,
            imagePath: options.imagePath ?? `/plugin-blobs/${options.pluginBlobId}.png`,
          }),
    },
  };
};

describe("retention executor", () => {
  it("deletes planned metadata and owned blobs while preserving Pinboards", async () => {
    const records = [
      record("expired", "2026-01-01T00:00:00Z", {
        blobBytes: 40,
        pluginBlobId: "blob-expired",
      }),
      record("protected", "2026-01-01T00:00:00Z", {
        pinboardId: "board-work",
        blobBytes: 90,
        pluginBlobId: "blob-protected",
      }),
      record("recent", "2026-07-15T00:00:00Z", {
        blobBytes: 20,
        pinned: true,
      }),
    ];
    const deleteRecords = vi.fn(async () => ({
      deletedIds: ["expired"],
      failures: [],
    }));
    const store = {
      listRecords: async () => records,
      deleteRecords,
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    await expect(
      executeRetentionPrune(
        store,
        { days: 90, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
        blobStore,
      ),
    ).resolves.toEqual({
      plannedIds: ["expired"],
      deletedIds: ["expired"],
      metadataFailures: [],
      blobFailures: [],
      remainingBlobBytes: 110,
      overBudget: true,
    });
    expect(deleteRecords).toHaveBeenCalledWith(["expired"]);
    expect(blobStore.delete).toHaveBeenCalledWith({
      blobId: "blob-expired",
      filePath: "/plugin-blobs/blob-expired.png",
    });
    expect(blobStore.delete).not.toHaveBeenCalledWith(
      expect.objectContaining({ blobId: "blob-protected" }),
    );
  });

  it("keeps a content-addressed blob while another record still references it", async () => {
    const expired = record("expired", "2026-01-01T00:00:00Z", {
      blobBytes: 40,
      pluginBlobId: "blob-shared",
    });
    const protectedRecord = record("protected", "2026-01-01T00:00:00Z", {
      pinned: true,
      blobBytes: 40,
      pluginBlobId: "blob-shared",
    });
    const store = {
      listRecords: async () => [expired, protectedRecord],
      deleteRecords: async () => ({ deletedIds: ["expired"], failures: [] }),
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = { delete: vi.fn(async () => undefined) };

    await executeRetentionPrune(
      store,
      { days: 1, maxBlobBytes: 0, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(blobStore.delete).not.toHaveBeenCalled();
  });

  it("does not delete a blob when metadata deletion fails", async () => {
    const expired = record("expired", "2026-01-01T00:00:00Z", {
      blobBytes: 40,
      pluginBlobId: "blob-expired",
    });
    const store = {
      listRecords: async () => [expired],
      deleteRecords: async () => ({
        deletedIds: [],
        failures: [{ id: "expired", error: "database conflict" }],
      }),
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    const result = await executeRetentionPrune(
      store,
      { days: 1, maxBlobBytes: 0, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(result.metadataFailures).toEqual([
      { id: "expired", error: "database conflict" },
    ]);
    expect(blobStore.delete).not.toHaveBeenCalled();
  });

  it("keeps plain-text records intact and skips deletion when protected attachments alone exceed budget", async () => {
    const records = [
      record("protected-image", "2026-07-10T00:00:00Z", {
        pinned: true,
        blobBytes: 150,
        pluginBlobId: "blob-pinned",
      }),
      record("plain-text-1", "2026-07-11T00:00:00Z"),
      record("plain-text-2", "2026-07-15T00:00:00Z"),
    ];
    const deleteRecords = vi.fn(async () => ({ deletedIds: [], failures: [] }));
    const store = {
      listRecords: async () => records,
      deleteRecords,
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    await expect(
      executeRetentionPrune(
        store,
        { days: 90, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
        blobStore,
      ),
    ).resolves.toEqual({
      plannedIds: [],
      deletedIds: [],
      metadataFailures: [],
      blobFailures: [],
      remainingBlobBytes: 150,
      overBudget: true,
    });
    expect(deleteRecords).not.toHaveBeenCalled();
    expect(blobStore.delete).not.toHaveBeenCalled();
  });

  it("does not evict an unprotected alias of a protected blob or double-count shared physical bytes", async () => {
    const records = [
      record("unprotected-alias", "2026-07-10T00:00:00Z", {
        blobBytes: 80,
        pluginBlobId: "blob-shared",
      }),
      record("protected-alias", "2026-07-15T00:00:00Z", {
        pinned: true,
        blobBytes: 80,
        pluginBlobId: "blob-shared",
      }),
      record("unprotected-own", "2026-07-12T00:00:00Z", {
        blobBytes: 40,
        pluginBlobId: "blob-own",
      }),
    ];
    const deleteRecords = vi.fn(async (ids: readonly string[]) => ({
      deletedIds: [...ids],
      failures: [],
    }));
    const store = {
      listRecords: async () => records,
      deleteRecords,
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    const result = await executeRetentionPrune(
      store,
      { days: 90, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(result).toEqual({
      plannedIds: ["unprotected-own"],
      deletedIds: ["unprotected-own"],
      metadataFailures: [],
      blobFailures: [],
      remainingBlobBytes: 80,
      overBudget: false,
    });
    expect(deleteRecords).toHaveBeenCalledWith(["unprotected-own"]);
    expect(blobStore.delete).toHaveBeenCalledTimes(1);
    expect(blobStore.delete).toHaveBeenCalledWith({
      blobId: "blob-own",
      filePath: "/plugin-blobs/blob-own.png",
    });
  });

  it("deletes a shared orphaned physical blob only once when multiple aliases expire", async () => {
    const records = [
      record("expired-a", "2026-01-01T00:00:00Z", {
        blobBytes: 60,
        pluginBlobId: "blob-shared-expired",
      }),
      record("expired-b", "2026-01-02T00:00:00Z", {
        blobBytes: 60,
        pluginBlobId: "blob-shared-expired",
      }),
    ];
    const store = {
      listRecords: async () => records,
      deleteRecords: async (ids: readonly string[]) => ({
        deletedIds: [...ids],
        failures: [],
      }),
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    const result = await executeRetentionPrune(
      store,
      { days: 30, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(result.deletedIds).toEqual(["expired-a", "expired-b"]);
    expect(result.remainingBlobBytes).toBe(0);
    expect(result.overBudget).toBe(false);
    expect(blobStore.delete).toHaveBeenCalledTimes(1);
    expect(blobStore.delete).toHaveBeenCalledWith({
      blobId: "blob-shared-expired",
      filePath: "/plugin-blobs/blob-shared-expired.png",
    });
  });

  it("avoids double-counting shared bytes when metadata deletion fails for an expired alias", async () => {
    const records = [
      record("expired-alias", "2026-01-01T00:00:00Z", {
        blobBytes: 70,
        pluginBlobId: "blob-shared",
      }),
      record("protected-alias", "2026-01-01T00:00:00Z", {
        pinned: true,
        blobBytes: 70,
        pluginBlobId: "blob-shared",
      }),
    ];
    const store = {
      listRecords: async () => records,
      deleteRecords: async () => ({
        deletedIds: [],
        failures: [{ id: "expired-alias", error: "conflict" }],
      }),
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => undefined),
    };

    const result = await executeRetentionPrune(
      store,
      { days: 30, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(result.remainingBlobBytes).toBe(70);
    expect(result.overBudget).toBe(false);
    expect(blobStore.delete).not.toHaveBeenCalled();
  });

  it("persists failed blob unlinks into the reclaim ledger and drains pending ledger entries", async () => {
    const expired = record("expired-fail", "2026-01-01T00:00:00Z", {
      blobBytes: 50,
      pluginBlobId: "blob-retry",
    });
    const recordPendingBlobReclaim = vi.fn(async () => undefined);
    const reclaimPendingBlobs = vi.fn(async () => ({ reclaimed: 0, deferred: 0, failures: [] }));
    const store = {
      listRecords: async () => [expired],
      deleteRecords: async () => ({ deletedIds: ["expired-fail"], failures: [] }),
      recordPendingBlobReclaim,
      reclaimPendingBlobs,
    } as unknown as ZToolsCanonicalClipboardStore;
    const blobStore: RetentionBlobStore = {
      delete: vi.fn(async () => { throw new Error("EBUSY"); }),
    };

    const result = await executeRetentionPrune(
      store,
      { days: 30, maxBlobBytes: 100, now: "2026-07-16T00:00:00Z" },
      blobStore,
    );

    expect(result.blobFailures).toEqual([
      { id: "expired-fail", blobId: "blob-retry", error: "EBUSY" },
    ]);
    expect(recordPendingBlobReclaim).toHaveBeenCalledWith([
      { blobId: "blob-retry", filePath: "/plugin-blobs/blob-retry.png" },
    ]);
    expect(reclaimPendingBlobs).toHaveBeenCalledWith(blobStore);
  });
});
