import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasteItemSchema, type PasteItem } from "@pasteboard-pro/core";
import { mergePasteItem, type Tombstone } from "@pasteboard-pro/sync-protocol";
import { listPendingReclaimBlobs } from "../preload/blob-reclaim-ledger";
import { clearClipboardHistory } from "../preload/clear-history";
import { mirrorHostHistory } from "../preload/clipboard-history-mirror";
import { normalizeHostClipboardItem } from "../preload/clipboard-host-normalization";
import {
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type HostClipboardApi,
  type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { MirroredImagePersistenceError } from "../preload/mirrored-image";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import { defaultPrivacySettings } from "../preload/privacy";
import { rememberRecord, takeRecordChanges } from "../preload/record-index";
import { executeRetentionPrune } from "../preload/retention";
import {
  createWebDavVaultClient,
  MemorySyncQueue,
  type WebDavRequest,
  type WebDavResponse,
  type WebDavTransport,
} from "../preload/sync";
import { ZToolsSyncEntityRepository } from "../preload/sync-repository";
import { syncZToolsVault } from "../preload/sync-runtime";
import { UrlMetadataScheduler } from "../preload/url-metadata-scheduler";
import * as urlService from "../preload/url-metadata-service";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { executeCoordinatorHistoryMirror } from "../preload/ztools-coordinator-helpers";

function createStrictDatabase(
  hooks: Readonly<{
    beforePut?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
    overridePutAck?: (doc: Record<string, unknown>, ack: Record<string, unknown>) => unknown;
    onGet?: (id: string) => void;
  }> = {},
) {
  const docs = new Map<string, Record<string, unknown>>();
  let revCounter = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      hooks.onGet?.(id);
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      await hooks.beforePut?.(document, docs);
      const id = String(document._id);
      const current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) throw { status: 409 };
      const rev = `${++revCounter}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      const ack = { ok: true, id, rev };
      return hooks.overridePutAck !== undefined ? hooks.overridePutAck(document, ack) : ack;
    },
    async allDocs(options) {
      const start = String(options.startkey ?? "");
      const end = String(options.endkey ?? "\uffff");
      return {
        rows: [...docs.entries()]
          .filter(([id]) => id >= start && id <= end)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, doc]) => ({ id, doc: structuredClone(doc) })),
      };
    },
    async remove(document) {
      const id = String((document as { _id: unknown })._id);
      if (!docs.has(id)) throw { status: 404 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revCounter}-del` };
    },
  };
  return { database, docs };
}

function makeHost(items: readonly unknown[]): HostClipboardApi {
  return {
    async getHistory(page, pageSize) {
      return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length };
    },
  };
}

function makeWebDavMemoryTransport(onRequest?: (req: WebDavRequest) => Promise<void> | void): WebDavTransport {
  const files = new Map<string, { body: Uint8Array; etag: string }>();
  const collections = new Set<string>();
  let rev = 0;
  return async (request): Promise<WebDavResponse> => {
    await onRequest?.(request);
    const pathname = new URL(request.url).pathname;
    if (request.method === "MKCOL") {
      if (collections.has(pathname)) return { status: 405, headers: new Headers(), body: new Uint8Array() };
      collections.add(pathname);
      return { status: 201, headers: new Headers(), body: new Uint8Array() };
    }
    const existing = files.get(pathname);
    if (request.method === "GET") {
      return {
        status: existing === undefined ? 404 : 200,
        headers: new Headers(existing === undefined ? {} : { etag: existing.etag }),
        body: existing?.body ?? new Uint8Array(),
      };
    }
    if ((request.headers["if-none-match"] === "*" && existing !== undefined) ||
        (request.headers["if-match"] !== undefined && request.headers["if-match"] !== existing?.etag)) {
      return { status: 412, headers: new Headers(), body: new Uint8Array() };
    }
    const etag = `"${++rev}"`;
    files.set(pathname, { body: new Uint8Array(request.body ?? []), etag });
    return { status: 204, headers: new Headers({ etag }), body: new Uint8Array() };
  };
}

const tempRoots: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), `pbp-w2-${prefix}-`));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) await rm(tempRoots.pop()!, { recursive: true, force: true });
});

describe("Wave 2A — Storage, Mirror, Sync & Blob Reclaim Fixes", () => {
  it("P1 #4: edited text A->B does not hijack re-copy of A, keeps merge compatibility, and deduplicates re-copy of B", async () => {
    const { database } = createStrictDatabase();
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => (now += 10) });

    const rowA1 = { id: "copy-a1", type: "text", timestamp: 1_000, content: "Original A" };
    await expect(mirrorHostHistory(makeHost([rowA1]), store, { deviceId: "dev-a" })).resolves.toMatchObject({ imported: 1 });
    const original = (await store.findRecordByItemId("ztools:copy-a1"))!;

    const edited = await store.updateTextItem("ztools:copy-a1", "Edited B", "Title B");
    expect(edited.item.id).toBe("ztools:copy-a1");
    expect(edited.item.contentFingerprint).toBe(original.item.contentFingerprint);
    expect(mergePasteItem(original.item, edited.item).payload.text).toBe("Edited B");

    const rowA2 = { id: "copy-a2", type: "text", timestamp: 2_000, content: "Original A" };
    await expect(mirrorHostHistory(makeHost([rowA2, rowA1]), store, { deviceId: "dev-a" })).resolves.toMatchObject({ imported: 1 });
    expect((await store.findRecordByItemId("ztools:copy-a1"))?.item.payload.text).toBe("Edited B");
    expect((await store.findRecordByItemId("ztools:copy-a2"))?.item.payload.text).toBe("Original A");

    const promotedB: string[] = [];
    const rowB = { id: "copy-b", type: "text", timestamp: 3_000, content: "Edited B" };
    await expect(mirrorHostHistory(makeHost([rowB, rowA2, rowA1]), store, {
      deviceId: "dev-a", onDuplicatePromoted: (record) => { promotedB.push(record.item.id); },
    })).resolves.toMatchObject({ imported: 0 });
    expect(promotedB).toEqual(["ztools:copy-a1"]);

    const promotedA: string[] = [];
    const rowA3 = { id: "copy-a3", type: "text", timestamp: 4_000, content: "Original A" };
    await expect(mirrorHostHistory(makeHost([rowA3, rowB, rowA2, rowA1]), store, {
      deviceId: "dev-a", onDuplicatePromoted: (record) => { promotedA.push(record.item.id); },
    })).resolves.toMatchObject({ imported: 0 });
    expect(promotedA).toEqual(["ztools:copy-a2"]);
  });

  it("P1 #5: cross-device identical text entities coexist under entity-ID docs and delete/remove independently", async () => {
    const { database } = createStrictDatabase();
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => (now += 10) });
    const repo = new ZToolsSyncEntityRepository(database, "dev-a");

    const localRec = normalizeHostClipboardItem({ id: "same-1", type: "text", timestamp: 1_000, content: "Identical" }, "dev-a")!;
    await store.put(localRec);
    const remoteItem = PasteItemSchema.parse({ ...localRec.item, id: "ztools:same-remote", sourceDeviceId: "dev-b", title: "Remote Copy" });

    await repo.applyEntities([remoteItem]);
    expect((await store.listRecords()).map((r) => r.item.id).sort()).toEqual(["ztools:same-1", "ztools:same-remote"]);

    // Speculative legacy fingerprint cache must not hide entity-keyed docs.
    rememberRecord(database, "ztools:same-remote", `pasteboard-pro:record:${remoteItem.contentFingerprint}`);
    expect((await store.findRecordByItemId("ztools:same-remote"))?.item.title).toBe("Remote Copy");

    expect(await store.deleteRecords(["ztools:same-remote"])).toEqual({ deletedIds: ["ztools:same-remote"], failures: [] });
    expect((await store.findRecordByItemId("ztools:same-1"))?.item.payload.text).toBe("Identical");
    expect(await store.findRecordByItemId("ztools:same-remote")).toBeUndefined();

    const synced1 = PasteItemSchema.parse({ ...localRec.item, id: "sync:x1", sourceDeviceId: "dev-x", title: "X1" });
    const synced2 = PasteItemSchema.parse({ ...localRec.item, id: "sync:y1", sourceDeviceId: "dev-y", title: "Y1" });
    await store.putSyncedItem(synced1);
    await store.putSyncedItem(synced2);
    expect((await store.findRecordByItemId("sync:x1"))?.item.title).toBe("X1");
    expect((await store.findRecordByItemId("sync:y1"))?.item.title).toBe("Y1");
    await store.removeSyncedItem("sync:x1");
    expect(await store.findRecordByItemId("sync:x1")).toBeUndefined();
    expect((await store.findRecordByItemId("sync:y1"))?.item.title).toBe("Y1");
  });

  it("P1 #6: vault sync preserves newer local edits/tombstones across network fetch phase and 409 conflicts", async () => {
    const { database: dbA } = createStrictDatabase();
    const { database: dbB } = createStrictDatabase();
    let nowA = 2_000_000_000_000;
    const storeA = new ZToolsCanonicalClipboardStore(dbA, { deviceId: "dev-a", now: () => (nowA += 100) });
    const repoA = new ZToolsSyncEntityRepository(dbA, "dev-a");
    const repoB = new ZToolsSyncEntityRepository(dbB, "dev-b");
    const key = new Uint8Array(32).fill(21);

    const base = normalizeHostClipboardItem({ id: "race-1", type: "text", timestamp: 1_900_000_000_000, content: "Base" }, "dev-a")!;
    const cleared = normalizeHostClipboardItem({ id: "race-2", type: "text", timestamp: 1_900_000_000_500, content: "To Clear" }, "dev-a")!;
    await storeA.put(base);
    await storeA.put(cleared);

    let mutateMidFetch = false;
    const transport = makeWebDavMemoryTransport(async (request) => {
      if (mutateMidFetch && request.method === "GET" && new URL(request.url).pathname.includes("/objects/")) {
        mutateMidFetch = false;
        await storeA.updateItemTitle("ztools:race-1", "Fresh Local Title");
        await storeA.deleteRecords(["ztools:race-2"]);
      }
    });
    const client = () => createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "pw" }),
      queue: new MemorySyncQueue(),
      transport,
    });

    await syncZToolsVault({ client: client(), key, repository: repoA });
    await syncZToolsVault({ client: client(), key, repository: repoB });

    const remoteEdit1 = PasteItemSchema.parse({
      ...base.item, title: "Stale Remote Title", ocrText: "Remote OCR", updatedAt: new Date(1_950_000_000_000).toISOString(),
      fieldClocks: {
        ...base.item.fieldClocks,
        title: { wallMs: 1_950_000_000_000, counter: 0, deviceId: "dev-b" },
        ocrText: { wallMs: 1_950_000_000_000, counter: 0, deviceId: "dev-b" },
      },
    });
    const remoteEdit2 = PasteItemSchema.parse({
      ...cleared.item, title: "Should Stay Deleted", updatedAt: new Date(1_950_000_000_000).toISOString(),
      fieldClocks: { ...cleared.item.fieldClocks, title: { wallMs: 1_950_000_000_000, counter: 0, deviceId: "dev-b" } },
    });
    await repoB.applyEntities([remoteEdit1, remoteEdit2]);
    await syncZToolsVault({ client: client(), key, repository: repoB });

    mutateMidFetch = true;
    await expect(syncZToolsVault({ client: client(), key, repository: repoA })).resolves.toMatchObject({ state: "success" });

    const after1 = await storeA.findRecordByItemId("ztools:race-1");
    expect(after1?.item.title).toBe("Fresh Local Title");
    expect(after1?.item.ocrText).toBe("Remote OCR");
    expect(await storeA.findRecordByItemId("ztools:race-2")).toBeUndefined();

    // Direct 409 conflict during applyEntities re-merges instead of clobbering concurrent local edit.
    let inject409 = false;
    const conflictDb = createStrictDatabase({
      beforePut(doc, docs) {
        const id = String(doc._id);
        if (inject409 && id.startsWith("pasteboard-pro:record:")) {
          inject409 = false;
          const existing = docs.get(id) as { record: CanonicalClipboardRecord; _rev: string } | undefined;
          if (existing !== undefined) {
            const concurrentItem: PasteItem = {
              ...existing.record.item,
              title: "409 Concurrent Local Title",
              fieldClocks: {
                ...existing.record.item.fieldClocks,
                title: { wallMs: 2_500_000_000_000, counter: 5, deviceId: "dev-a" },
              },
            };
            docs.set(id, { ...existing, _rev: "99-raced", record: { ...existing.record, item: concurrentItem } });
          }
        }
      },
    });
    const conflictStore = new ZToolsCanonicalClipboardStore(conflictDb.database, { deviceId: "dev-a" });
    const conflictRepo = new ZToolsSyncEntityRepository(conflictDb.database, "dev-a");
    await conflictStore.put(base);
    inject409 = true;
    await conflictRepo.applyEntities([remoteEdit1]);
    const mergedAfter409 = await conflictStore.findRecordByItemId("ztools:race-1");
    expect(mergedAfter409?.item.title).toBe("409 Concurrent Local Title");
    expect(mergedAfter409?.item.ocrText).toBe("Remote OCR");
  });

  it("P1 #10: missing failed host image transitions to source_unavailable without blocking cursor, retention, or sync", async () => {
    const { database } = createStrictDatabase();
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-img" });
    await store.setCursor({ id: "init", timestamp: 1 });

    const brokenImage = { id: "evicted-img", type: "image", timestamp: 500, imagePath: "/missing/evicted.png" };
    const healthy1 = { id: "txt-1", type: "text", timestamp: 600, content: "Healthy 1" };
    const healthy2 = { id: "txt-2", type: "text", timestamp: 700, content: "Healthy 2" };
    const runRetentionIfDue = vi.fn(async () => undefined);
    const scheduleVaultSync = vi.fn(async () => ({ enabled: true, status: { state: "idle", pendingObjects: 0 } }) as never);
    const services = {
      database, store,
      privacyStore: { get: vi.fn(async () => structuredClone(defaultPrivacySettings)) },
      listOrderStore: { promoteAllScope: vi.fn(async () => undefined) },
      syncRepository: { storeLocalBlob: vi.fn() },
      dataPaths: { blobRoot: "/tmp/blobs" },
    };
    const ztools = { getNativeId: () => "dev-img", clipboard: makeHost([brokenImage, healthy1]) };

    await expect(executeCoordinatorHistoryMirror({
      isCurrent: () => true, ztools: ztools as never, window: new EventTarget() as unknown as Window,
      services: services as never, runRetentionIfDue, broadcastHistoryChanged: vi.fn(),
      scheduleVaultSync, reportSynchronizationError: vi.fn(),
    })).rejects.toBeInstanceOf(MirroredImagePersistenceError);

    expect(await store.findRecordByItemId("ztools:txt-1")).toBeDefined();
    expect(runRetentionIfDue).toHaveBeenCalledTimes(1);
    expect(scheduleVaultSync).toHaveBeenCalledTimes(1);

    const result2 = await executeCoordinatorHistoryMirror({
      isCurrent: () => true, ztools: { ...ztools, clipboard: makeHost([healthy2, healthy1]) } as never,
      window: new EventTarget() as unknown as Window, services: services as never,
      runRetentionIfDue, broadcastHistoryChanged: vi.fn(), scheduleVaultSync, reportSynchronizationError: vi.fn(),
    });
    expect(result2).toMatchObject({ imported: 1 });
    expect(await store.getCursor()).toEqual({ id: "txt-2", timestamp: 700 });
    expect(await store.imageRetries.readSummary()).toMatchObject({ pending: 0, failed: 1, total: 1 });
    expect(await store.imageRetries.readActionableSummary()).toMatchObject({ pending: 0, failed: 0, total: 0 });
    expect(await store.imageRetries.readDetailedSummary()).toMatchObject({ sourceUnavailable: 1, actionableTotal: 0 });
    expect(runRetentionIfDue).toHaveBeenCalledTimes(2);
    expect(scheduleVaultSync).toHaveBeenCalledTimes(2);
  });

  it("P2 #18: async URL metadata discards stale fetches after text edit and preserves custom user titles", async () => {
    const { database } = createStrictDatabase();
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-url", now: () => (now += 100) });

    const recEdited = normalizeHostClipboardItem({ id: "url-edit", type: "text", timestamp: 1_000, content: "https://example.org/old" }, "dev-url")!;
    const recRenamed = normalizeHostClipboardItem({ id: "url-rename", type: "text", timestamp: 2_000, content: "https://example.org/keep" }, "dev-url")!;
    await store.put(recEdited);
    await store.put(recRenamed);

    let resolveEdited!: (meta: { title: string; hostname: string; favicon: string }) => void;
    let resolveRenamed!: (meta: { title: string; hostname: string; favicon: string }) => void;
    vi.spyOn(urlService, "fetchUrlMetadata").mockImplementation((url) =>
      new Promise((resolve) => {
        if (url === "https://example.org/old") resolveEdited = resolve;
        else resolveRenamed = resolve;
      }),
    );

    const onUpdated = vi.fn();
    const scheduler = new UrlMetadataScheduler({
      store,
      windowPreferencesStore: { get: async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true }) } as never,
      onItemUpdated: onUpdated,
      fetchDelayMs: 1,
    });
    scheduler.enqueueRecord(recEdited);
    scheduler.enqueueRecord(recRenamed);
    await vi.waitFor(() => expect(resolveEdited).toBeTypeOf("function"));

    await store.updateTextItem("ztools:url-edit", "Completely edited local note", "Edited Note");
    await store.updateItemTitle("ztools:url-rename", "My Custom Bookmark");
    takeRecordChanges(database);

    resolveEdited({ title: "Stale Page", hostname: "example.org", favicon: "https://example.org/old.ico" });
    await vi.waitFor(() => expect(resolveRenamed).toBeTypeOf("function"));
    resolveRenamed({ title: "Fetched Title", hostname: "example.org", favicon: "https://example.org/keep.ico" });
    await vi.waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));

    const afterEdited = (await store.findRecordByItemId("ztools:url-edit"))!;
    expect(afterEdited.item.payload.text).toBe("Completely edited local note");
    expect(afterEdited.item.title).toBe("Edited Note");
    expect(afterEdited.item.payload.urlMeta).toBeUndefined();

    const afterRenamed = (await store.findRecordByItemId("ztools:url-rename"))!;
    expect(afterRenamed.item.title).toBe("My Custom Bookmark");
    expect(afterRenamed.item.payload.urlMeta).toEqual({
      title: "Fetched Title", hostname: "example.org", favicon: "https://example.org/keep.ico",
    });
    scheduler.destroy();
  });

  it("P2 #19: persistent pending-reclaim blob ledger tracks rotation, remote tombstones, and failed unlinks with safe GC", async () => {
    const blobRoot = await makeTempDir("reclaim");
    await mkdir(blobRoot, { recursive: true });
    const { database } = createStrictDatabase();
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-blob", now: () => (now += 100) });
    const repo = new ZToolsSyncEntityRepository(database, "dev-blob", blobRoot);

    const blobOld = await repo.storeLocalBlob(new Uint8Array([1, 2, 3, 4]), "image/png");
    const blobNew = await repo.storeLocalBlob(new Uint8Array([5, 6, 7, 8]), "image/png");
    const blobTombstoned = await repo.storeLocalBlob(new Uint8Array([9, 10, 11, 12]), "image/png");
    const blobClearFail = await repo.storeLocalBlob(new Uint8Array([13, 14, 15, 16]), "image/png");
    const makeImg = (id: string, blob: typeof blobOld): CanonicalClipboardRecord => ({
      item: PasteItemSchema.parse({
        id, kind: "image", sourceDeviceId: "dev-blob", copiedAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z", contentFingerprint: `fp-${id}`,
        payload: { revision: `sha256:${blob.id.slice(5)}`, blobId: blob.id, mediaType: "image/png" },
        pinned: false, fieldClocks: { payload: { wallMs: 1_000, counter: 0, deviceId: "dev-blob" } },
      }),
      origin: { host: "sync", remoteAvailable: true, imagePath: blob.imagePath, blobBytes: blob.blobBytes, pluginBlobId: blob.id },
    });

    await store.put(makeImg("img-1", blobOld));
    await store.put(makeImg("img-2", blobOld));
    await store.updateImagePayload("img-1", {
      blobId: blobNew.id, revision: `sha256:${blobNew.id.slice(5)}`,
      imagePath: blobNew.imagePath, blobBytes: blobNew.blobBytes, mediaType: "image/png",
    });
    expect(await listPendingReclaimBlobs(database)).toEqual([
      expect.objectContaining({ blobId: blobOld.id, filePath: blobOld.imagePath }),
    ]);

    await executeRetentionPrune(store, { days: 90, maxBlobBytes: 1_000_000, now: "2026-07-02T00:00:00.000Z" }, {
      delete: (blob) => repo.deleteLocalBlob(blob),
    });
    expect(await readFile(blobOld.imagePath)).toEqual(Buffer.from([1, 2, 3, 4]));

    await store.put(makeImg("img-3", blobTombstoned));
    const tombstone: Tombstone = {
      id: "img-3", entityType: "paste_item", deleted: true, deletedAt: "2026-07-02T00:00:00.000Z",
      sourceDeviceId: "dev-remote", clock: { wallMs: 5_000, counter: 0, deviceId: "dev-remote" },
    };
    await repo.applyEntities([tombstone]);
    await expect(stat(blobTombstoned.imagePath)).rejects.toMatchObject({ code: "ENOENT" });

    await store.put(makeImg("img-4", blobClearFail));
    let failOnce = true;
    const clearResult = await clearClipboardHistory(
      store,
      {
        delete: async (blob) => {
          if (failOnce && blob.blobId === blobClearFail.id) {
            failOnce = false;
            throw new Error("EBUSY");
          }
          await repo.deleteLocalBlob(blob);
        },
      },
      { clear: vi.fn() },
      makeHost([]),
    );
    expect(clearResult.blobFailures).toBe(1);
    expect(await listPendingReclaimBlobs(database)).toEqual([
      expect.objectContaining({ blobId: blobClearFail.id, filePath: blobClearFail.imagePath }),
    ]);
    await expect(stat(blobOld.imagePath)).rejects.toMatchObject({ code: "ENOENT" });

    await executeRetentionPrune(store, { days: 90, maxBlobBytes: 1_000_000, now: "2026-07-03T00:00:00.000Z" }, {
      delete: (blob) => repo.deleteLocalBlob(blob),
    });
    await expect(stat(blobClearFail.imagePath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await listPendingReclaimBlobs(database)).toEqual([]);
  });

  it("Wave 1 nit (pinboard-store): skips fallback get and conditional rollback when put ACK omits rev", async () => {
    const getIds: string[] = [];
    let failTarget = false;
    const { database } = createStrictDatabase({
      onGet: (id) => { getIds.push(id); },
      beforePut(doc) {
        if (failTarget && doc._id === "pasteboard-pro:pinboard:board-new") throw new Error("target create failed");
      },
      overridePutAck(doc, ack) {
        return failTarget && doc._id === "pasteboard-pro:pinboard:board-1" ? { ok: true, id: doc._id } : ack;
      },
    });
    let now = Date.parse("2026-07-19T00:00:00.000Z");
    const store = new ZToolsPinboardStore(database, { deviceId: "dev-a", idFactory: () => "board-new", now: () => now++ });
    await store.putSynced({
      id: "board-1", name: "One", color: "#111111", orderKey: "a",
      createdAt: "2026-07-17T00:00:00.000Z", updatedAt: "2026-07-17T00:00:00.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
    });
    await store.putSynced({
      id: "board-2", name: "Two", color: "#222222", orderKey: "a",
      createdAt: "2026-07-17T00:00:01.000Z", updatedAt: "2026-07-17T00:00:01.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
    });

    getIds.length = 0;
    failTarget = true;
    await expect(store.create("Three", "#333333")).rejects.toThrow("target create failed");
    expect(getIds.filter((id) => id === "pasteboard-pro:pinboard:board-1")).toHaveLength(1);
    const boards = await store.list();
    expect(boards.find((b) => b.id === "board-1")?.orderKey).not.toBe("a");
    expect(boards.find((b) => b.id === "board-2")?.orderKey).toBe("a");
  });
});
