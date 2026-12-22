import { describe, expect, it, vi } from "vitest";

import { clearClipboardHistory } from "../preload/clear-history";
import {
  advanceHistoryClearBoundary,
  readHistoryClearBoundary,
} from "../preload/history-clear-boundary";
import {
  hasHistoryClearIdentity,
  historyClearIdentity,
  MAX_HISTORY_CLEAR_IDENTITIES,
} from "../preload/history-clear-identity";
import type {
  HistoryClearBoundary,
  HostCursor,
  ZToolsDocumentDatabase,
} from "../preload/clipboard-store-types";

const emptyHost = { getHistory: async () => ({ items: [], total: 0 }) };

function makeMemoryDatabase(): Readonly<{
  database: ZToolsDocumentDatabase;
  docs: Map<string, Record<string, unknown>>;
}> {
  const docs = new Map<string, Record<string, unknown>>();
  let revCounter = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      const id = String(document._id);
      const current = docs.get(id);
      if (
        (current !== undefined && document._rev !== current._rev) ||
        (current === undefined && document._rev !== undefined)
      ) {
        throw { status: 409 };
      }
      revCounter += 1;
      const rev = `mem-${revCounter}`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
  };
  return { database, docs };
}

function makeBoundary(...cursors: HostCursor[]): HistoryClearBoundary {
  const through = cursors.reduce((max, item) =>
    item.timestamp > max.timestamp || (item.timestamp === max.timestamp && item.id > max.id)
      ? item
      : max,
  );
  return {
    through: { ...through },
    clearedIdentities: [...new Set(cursors.map(historyClearIdentity))].sort(),
  };
}

describe("clear clipboard history", () => {
  it("deletes every record, owned blob, and current system clipboard", async () => {
    const records = [
      {
        item: { id: "image-1" },
        origin: {
          pluginBlobId: "blob-shared",
          imagePath: "/plugin/blobs/shared.png",
        },
      },
      {
        item: { id: "image-2" },
        origin: {
          pluginBlobId: "blob-shared",
          imagePath: "/plugin/blobs/shared.png",
        },
      },
      { item: { id: "text-1" }, origin: {} },
    ];
    const store = {
      setImageRetryBoundary: vi.fn(async () => undefined),
      listRecords: vi.fn(async () => records),
      deleteRecords: vi.fn(async () => ({
        deletedIds: records.map((record) => record.item.id),
        failures: [],
      })),
    };
    const blobStore = { delete: vi.fn(async () => undefined) };
    const systemClipboard = { clear: vi.fn() };

    await expect(
      clearClipboardHistory(store as never, blobStore, systemClipboard, emptyHost),
    ).resolves.toEqual({ deleted: 3, failed: 0, blobFailures: 0 });
    expect(blobStore.delete).toHaveBeenCalledTimes(1);
    expect(systemClipboard.clear).toHaveBeenCalledOnce();
    expect(store.setImageRetryBoundary).toHaveBeenCalledWith(undefined);
  });

  it("preserves a blob still referenced by a record that failed to delete", async () => {
    const records = [
      {
        item: { id: "deleted" },
        origin: { pluginBlobId: "blob-shared", imagePath: "/plugin/shared.png" },
      },
      {
        item: { id: "failed" },
        origin: { pluginBlobId: "blob-shared", imagePath: "/plugin/shared.png" },
      },
    ];
    const store = {
      setImageRetryBoundary: vi.fn(async () => undefined),
      listRecords: vi.fn(async () => records),
      deleteRecords: vi.fn(async () => ({
        deletedIds: ["deleted"],
        failures: [{ id: "failed", error: "conflict" }],
      })),
    };
    const blobStore = { delete: vi.fn(async () => undefined) };
    const systemClipboard = { clear: vi.fn() };

    await expect(
      clearClipboardHistory(store as never, blobStore, systemClipboard, emptyHost),
    ).resolves.toEqual({ deleted: 1, failed: 1, blobFailures: 0 });
    expect(blobStore.delete).not.toHaveBeenCalled();
    expect(systemClipboard.clear).toHaveBeenCalledOnce();
    expect(store.setImageRetryBoundary).toHaveBeenCalledWith(undefined);
  });
  it("stops clearing when retry progress reset is not confirmed", async () => {
    const failure = new Error("progress reset failed");
    const store = {
      setImageRetryBoundary: vi.fn(async () => { throw failure; }),
      listRecords: vi.fn(async () => []),
      deleteRecords: vi.fn(),
    };
    const systemClipboard = { clear: vi.fn() };
    await expect(clearClipboardHistory(store as never, { delete: vi.fn() }, systemClipboard, emptyHost)).rejects.toBe(failure);
    expect(store.listRecords).not.toHaveBeenCalled();
    expect(store.deleteRecords).not.toHaveBeenCalled();
    expect(systemClipboard.clear).not.toHaveBeenCalled();
  });

  it("merges host and retry boundaries exceeding 100k without failing clear", async () => {
    const hostItems = Array.from({ length: MAX_HISTORY_CLEAR_IDENTITIES }, (_, i) => ({
      id: `host-${String(i).padStart(6, "0")}`,
      timestamp: 10_000 + i,
    }));
    const host = {
      async getHistory(page: number, pageSize: number) {
        const start = (page - 1) * pageSize;
        return {
          items: hostItems.slice(start, start + pageSize),
          total: hostItems.length,
        };
      },
    };
    const retryCursor: HostCursor = { id: "retry-overflow-item", timestamp: 999_999 };
    const retryBoundary = makeBoundary(retryCursor);
    const { database } = makeMemoryDatabase();
    const deviceId = "device-clear-100k";
    const store = {
      imageRetries: {
        readClearBoundary: vi.fn(async () => retryBoundary),
        clear: vi.fn(async () => undefined),
      },
      advanceHistoryClearBoundary: vi.fn(async (boundary: HistoryClearBoundary) => {
        await advanceHistoryClearBoundary(database, deviceId, boundary);
      }),
      setImageRetryBoundary: vi.fn(async () => undefined),
      listRecords: vi.fn(async () => []),
      deleteRecords: vi.fn(async () => ({ deletedIds: [], failures: [] })),
    };
    const systemClipboard = { clear: vi.fn() };

    await expect(
      clearClipboardHistory(store as never, { delete: vi.fn() }, systemClipboard, host),
    ).resolves.toEqual({ deleted: 0, failed: 0, blobFailures: 0 });
    expect(systemClipboard.clear).toHaveBeenCalledOnce();

    const stored = await readHistoryClearBoundary(database, deviceId);
    expect(stored?.through).toEqual(retryCursor);
    expect(stored?.clearedIdentities).toHaveLength(MAX_HISTORY_CLEAR_IDENTITIES + 1);
    expect(hasHistoryClearIdentity(stored!.clearedIdentities, retryCursor)).toBe(true);
    expect(hasHistoryClearIdentity(stored!.clearedIdentities, hostItems[0]!)).toBe(true);
  }, 30_000);

  it("rolls across multiple shards, deduplicates repeated clears, and survives 409 conflicts", async () => {
    const { database, docs } = makeMemoryDatabase();
    const deviceId = "device-sharded";
    const shardCapacity = 3;

    const batch1 = [
      { id: "a", timestamp: 1 },
      { id: "b", timestamp: 2 },
      { id: "c", timestamp: 3 },
    ];
    const batch2 = [
      { id: "d", timestamp: 4 },
      { id: "e", timestamp: 5 },
      { id: "f", timestamp: 6 },
    ];
    const batch3 = [
      { id: "g", timestamp: 7 },
      { id: "h", timestamp: 8 },
    ];

    await advanceHistoryClearBoundary(database, deviceId, makeBoundary(...batch1), { shardCapacity });
    await advanceHistoryClearBoundary(database, deviceId, makeBoundary(...batch2), { shardCapacity });
    await advanceHistoryClearBoundary(database, deviceId, makeBoundary(...batch3), { shardCapacity });

    const shardCountBeforeRepeat = [...docs.keys()].filter((key) => key.includes(":shard:")).length;
    expect(shardCountBeforeRepeat).toBeGreaterThanOrEqual(2);

    // Repeating already-sharded items must NOT create duplicate shards
    await advanceHistoryClearBoundary(database, deviceId, makeBoundary(...batch1), { shardCapacity });
    const shardCountAfterRepeat = [...docs.keys()].filter((key) => key.includes(":shard:")).length;
    expect(shardCountAfterRepeat).toBe(shardCountBeforeRepeat);

    const assembled = await readHistoryClearBoundary(database, deviceId);
    expect(assembled?.through).toEqual({ id: "h", timestamp: 8 });
    expect(assembled?.clearedIdentities).toHaveLength(8);
    for (const cursor of [...batch1, ...batch2, ...batch3]) {
      expect(hasHistoryClearIdentity(assembled!.clearedIdentities, cursor)).toBe(true);
    }

    // Simulated 409 conflict on primary document during rollover
    const concurrent = { id: "concurrent-i", timestamp: 9 };
    const challenger = { id: "challenger-j", timestamp: 10 };
    const originalPut = database.put.bind(database);
    let injectOnce = true;
    const conflictingDb: ZToolsDocumentDatabase = {
      ...database,
      async put(document) {
        const id = String(document._id);
        if (injectOnce && !id.includes(":shard:")) {
          injectOnce = false;
          await advanceHistoryClearBoundary(database, deviceId, makeBoundary(concurrent), { shardCapacity });
        }
        return originalPut(document);
      },
    };
    await advanceHistoryClearBoundary(conflictingDb, deviceId, makeBoundary(challenger), { shardCapacity });
    const afterConflict = await readHistoryClearBoundary(database, deviceId);
    expect(afterConflict?.through).toEqual(challenger);
    expect(afterConflict?.clearedIdentities).toHaveLength(10);
    expect(hasHistoryClearIdentity(afterConflict!.clearedIdentities, concurrent)).toBe(true);
    expect(hasHistoryClearIdentity(afterConflict!.clearedIdentities, challenger)).toBe(true);
  });
});
