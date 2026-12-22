import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasteItemSchema } from "@pasteboard-pro/core";
import {
  BLOB_RECLAIM_LEDGER_DOCUMENT_ID,
  BlobReclaimLedgerCapacityError,
  listPendingReclaimBlobs,
  recordPendingReclaimBlobs,
} from "../preload/blob-reclaim-ledger";
import { clearClipboardHistory } from "../preload/clear-history";
import { mirrorHostHistory } from "../preload/clipboard-history-mirror";
import {
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type HostClipboardApi,
  type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import {
  MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES,
  MirrorImageRetryJournal,
} from "../preload/mirror-image-retry-journal";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import {
  createWebDavVaultClient,
  MemorySyncQueue,
  type WebDavRequest,
  type WebDavResponse,
  type WebDavTransport,
} from "../preload/sync";
import { SyncBlobStagingPool } from "../preload/sync-blob-staging";
import { ZToolsSyncEntityRepository } from "../preload/sync-repository";
import { syncZToolsVault } from "../preload/sync-runtime";

type StrictDbHooks = Readonly<{
  beforePut?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
  beforeRemove?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
}>;

function createStrictDb(hooks: StrictDbHooks = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  let revSeq = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      await hooks.beforePut?.(document, docs);
      const id = String(document._id);
      const current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) {
        throw { status: 409 };
      }
      const rev = `${++revSeq}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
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
      const env = document as Record<string, unknown>;
      await hooks.beforeRemove?.(env, docs);
      const id = String(env._id);
      const current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (env._rev !== undefined && env._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revSeq}-del` };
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

function makeWebDavTransport(onRequest?: (req: WebDavRequest) => Promise<void> | void): WebDavTransport {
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
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), `pbp-w2fix2-${prefix}-`));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) await rm(tempRoots.pop()!, { recursive: true, force: true });
});

describe("Wave 2A Review Fixes (Part 2: P1 #5, P1 #6, P1 #9, P2 #10)", () => {
  it("P1 #5: pinboard create/moveBetween serialize commits and merge/re-plan on 409 without overwriting renames", async () => {
    let injectRenameOnTarget: string | undefined;
    let injectOrderChangeOnTarget: string | undefined;
    const { database } = createStrictDb({
      beforePut(doc, map) {
        const id = String(doc._id);
        const current = map.get(id) as { pinboard: Record<string, unknown>; _rev: string } | undefined;
        if (current === undefined) return;
        if (injectRenameOnTarget === id) {
          injectRenameOnTarget = undefined;
          map.set(id, {
            ...current,
            _rev: "70-renamed",
            pinboard: {
              ...current.pinboard,
              name: "Concurrent Rename Preserved",
              fieldClocks: {
                ...(current.pinboard.fieldClocks as Record<string, unknown>),
                name: { wallMs: 9_000_000_000_000, counter: 1, deviceId: "win-2" },
              },
            },
          });
        } else if (injectOrderChangeOnTarget === id) {
          injectOrderChangeOnTarget = undefined;
          map.set(id, {
            ...current,
            _rev: "71-reordered",
            pinboard: { ...current.pinboard, orderKey: "b0" },
          });
        }
      },
    });
    let now = Date.parse("2026-07-20T00:00:00.000Z");
    let seq = 0;
    const store = new ZToolsPinboardStore(database, {
      deviceId: "dev-p",
      idFactory: () => `board-new-${++seq}`,
      now: () => (now += 10),
    });

    for (const [id, name, color] of [
      ["b1", "One", "#111111"],
      ["b2", "Two", "#222222"],
      ["b3", "Three", "#333333"],
    ] as const) {
      await store.putSynced({
        id, name, color, orderKey: "a",
        createdAt: "2026-07-19T00:00:00.000Z", updatedAt: "2026-07-19T00:00:00.000Z",
        fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "dev-p" } },
      });
    }

    injectRenameOnTarget = "pasteboard-pro:pinboard:b1";
    await store.create("Four", "#444444");
    const afterCreate = await store.list();
    expect(afterCreate.find((b) => b.id === "b1")?.name).toBe("Concurrent Rename Preserved");

    injectRenameOnTarget = "pasteboard-pro:pinboard:b3";
    const moved = await store.moveBetween("b3", undefined, "b1");
    expect(moved.name).toBe("Concurrent Rename Preserved");

    injectOrderChangeOnTarget = "pasteboard-pro:pinboard:b2";
    const replanned = await store.moveBetween("b2", "b3", "b1");
    expect(replanned.id).toBe("b2");
    const finalOrder = (await store.list()).map((b) => b.id);
    expect(finalOrder.indexOf("b3")).toBeLessThan(finalOrder.indexOf("b2"));
    expect(finalOrder.indexOf("b2")).toBeLessThan(finalOrder.indexOf("b1"));
  });

  it("P1 #6: unattempted pending & verified unpersisted attempted pending unblock cursor; terminal FIFO pruning prevents exhaustion", async () => {
    const { database } = createStrictDb();
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-j" });
    await store.setCursor({ id: "init", timestamp: 1 });

    await store.imageRetries.observe({ id: "deferred-0", timestamp: 100 });
    await store.imageRetries.observe({ id: "crashed-1", timestamp: 101 });
    await store.imageRetries.begin({ id: "crashed-1", timestamp: 101 });
    const healthy = { id: "txt-ok", type: "text", timestamp: 200, content: "Healthy after eviction" };
    await expect(
      mirrorHostHistory(makeHost([healthy]), store, {
        deviceId: "dev-j",
        reconcilePersistedImage: async () => false,
      }),
    ).resolves.toMatchObject({ imported: 1 });
    expect(await store.getCursor()).toEqual({ id: "txt-ok", timestamp: 200 });
    expect(await store.imageRetries.readDetailedSummary()).toMatchObject({
      pending: 0,
      sourceUnavailable: 2,
      actionableTotal: 0,
    });

    // Bounded FIFO pruning caps terminal source_unavailable entries and never blocks new admissions.
    const { database: db2 } = createStrictDb();
    const journal = new MirrorImageRetryJournal(db2, "dev-prune");
    const total = MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES + 25;
    for (let i = 0; i < total; i += 1) {
      await journal.observe({ id: `gone-${String(i).padStart(4, "0")}`, timestamp: 10 + i });
    }
    await journal.markMissingFailedAsUnavailable(new Set());
    const detailed = await journal.readDetailedSummary();
    expect(detailed.sourceUnavailable).toBe(MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES);
    expect(detailed.actionableTotal).toBe(0);
    const boundary = await journal.readClearBoundary();
    expect(boundary?.through).toEqual({
      id: `gone-${String(total - 1).padStart(4, "0")}`,
      timestamp: 10 + total - 1,
    });
    await expect(journal.observe({ id: "fresh-image", timestamp: 99_999 })).resolves.toBeUndefined();

    // Byte-pressure admission evicts oldest large terminal entries instead of rejecting new images.
    const { database: db3 } = createStrictDb();
    const bigJournal = new MirrorImageRetryJournal(db3, "dev-big");
    for (let i = 0; i < 245; i += 1) {
      await bigJournal.observe({ id: `big-${String(i).padStart(3, "0")}-${"x".repeat(4000)}`, timestamp: 10 + i });
    }
    await bigJournal.markMissingFailedAsUnavailable(new Set());
    await expect(
      bigJournal.observe({ id: `fresh-big-${"y".repeat(4000)}`, timestamp: 99_999 }),
    ).resolves.toBeUndefined();
    expect((await bigJournal.readActionableSummary()).pending).toBe(1);
  });

  it("P1 #9: bounded blob staging spills past memory budget and cleans up on completion, abort, and stale refs", async () => {
    const stageParent = await makeTempDir("stage");
    const pool = new SyncBlobStagingPool({ maxMemoryBytes: 1_000, stagingParentDir: stageParent });
    for (let i = 0; i < 5; i += 1) {
      await pool.stage({ id: `b-${i}`, mediaType: "image/png", bytes: new Uint8Array(600).fill(i + 1) });
      expect(pool.inMemoryBytes).toBeLessThanOrEqual(1_000);
    }
    expect(pool.inMemoryBytes).toBe(600);
    expect(pool.stagedFileCount).toBe(4);
    for (let i = 0; i < 5; i += 1) {
      const taken = await pool.take(`b-${i}`);
      expect(taken?.bytes).toEqual(new Uint8Array(600).fill(i + 1));
    }
    await pool.dispose();
    expect(await readdir(stageParent)).toEqual([]);

    const rootA = await makeTempDir("syncA");
    const rootB = await makeTempDir("syncB");
    const { database: dbA } = createStrictDb();
    const { database: dbB } = createStrictDb();
    const storeA = new ZToolsCanonicalClipboardStore(dbA, { deviceId: "dev-a" });
    const repoA = new ZToolsSyncEntityRepository(dbA, "dev-a", rootA);
    const repoB = new ZToolsSyncEntityRepository(dbB, "dev-b", rootB);
    const key = new Uint8Array(32).fill(42);
    const transport = makeWebDavTransport();
    const client = () => createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "u", password: "p" }),
      queue: new MemorySyncQueue(),
      transport,
    });

    for (let i = 0; i < 4; i += 1) {
      const stored = await repoA.storeLocalBlob(new Uint8Array(600).fill(i + 1), "image/png");
      await storeA.put({
        item: PasteItemSchema.parse({
          id: `img-${i}`, kind: "image", sourceDeviceId: "dev-a",
          copiedAt: `2026-07-0${i + 1}T00:00:00.000Z`, updatedAt: `2026-07-0${i + 1}T00:00:00.000Z`,
          contentFingerprint: `fp-img-${i}`,
          payload: { revision: `sha256:${stored.id.slice(5)}`, blobId: stored.id, mediaType: "image/png" },
          pinned: false, fieldClocks: { payload: { wallMs: 1_000 + i, counter: 0, deviceId: "dev-a" } },
        }),
        origin: { host: "sync", remoteAvailable: true, imagePath: stored.imagePath, blobBytes: stored.blobBytes, pluginBlobId: stored.id },
      });
    }
    await expect(syncZToolsVault({ client: client(), key, repository: repoA })).resolves.toMatchObject({ state: "success" });

    // Sync to B with strict 800-byte RAM budget (4 x 600B = 2400B -> 3 blobs spill to temp files).
    await expect(syncZToolsVault({
      client: client(), key, repository: repoB,
      maxPreDownloadBlobMemoryBytes: 800, blobStagingParentDir: stageParent,
    })).resolves.toMatchObject({ state: "success" });
    expect(await readdir(stageParent)).toEqual([]);
    const storeB = new ZToolsCanonicalClipboardStore(dbB, { deviceId: "dev-b" });
    expect((await storeB.listRecords()).every((r) => r.origin.imagePath !== undefined)).toBe(true);

    // Abort mid-blob-download cleans up all staged temp files!
    const rootC = await makeTempDir("syncC");
    const { database: dbC } = createStrictDb();
    const repoC = new ZToolsSyncEntityRepository(dbC, "dev-c", rootC);
    let objectGets = 0;
    const abortTransport = makeWebDavTransport((req) => {
      if (req.method === "GET" && new URL(req.url).pathname.includes("/objects/")) objectGets += 1;
    });
    const abortClient = () => createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "u", password: "p" }),
      queue: new MemorySyncQueue(),
      transport: abortTransport,
    });
    await syncZToolsVault({ client: abortClient(), key, repository: repoA });
    objectGets = 0;
    // 4 entities + 2 blobs = 6 object GETs -> abort mid-blob-download!
    await expect(syncZToolsVault({
      client: abortClient(), key, repository: repoC,
      shouldContinue: async () => objectGets < 6,
      maxPreDownloadBlobMemoryBytes: 200, blobStagingParentDir: stageParent,
    })).resolves.toMatchObject({ state: "partial" });
    expect(await readdir(stageParent)).toEqual([]);

    // Stale ref: writeBlob with zero live referencing records writes no orphan files in blobRoot.
    const orphanRoot = await makeTempDir("orphan");
    const { database: dbOrphan } = createStrictDb();
    const repoOrphan = new ZToolsSyncEntityRepository(dbOrphan, "dev-o", orphanRoot);
    await repoOrphan.writeBlob({ id: "blob-stale", mediaType: "image/png", bytes: new Uint8Array([1, 2, 3, 4]) });
    expect(await readdir(orphanRoot)).toEqual([]);
  });

  it("P2 #10: write-ahead blob reclaim ledger records before mutation/delete and enforces capacity with active reclaim", async () => {
    const blobRoot = await makeTempDir("wal");
    await mkdir(blobRoot, { recursive: true });
    let ledgerRecordedBeforeRecordPut = false;
    let ledgerRecordedBeforeRecordRemove = false;
    let failOnImagePut = false;
    const { database, docs } = createStrictDb({
      beforePut(doc, map) {
        const id = String(doc._id);
        if (id.startsWith("pasteboard-pro:record:")) {
          const ledger = map.get(BLOB_RECLAIM_LEDGER_DOCUMENT_ID) as { entries?: unknown[] } | undefined;
          if ((ledger?.entries?.length ?? 0) > 0) ledgerRecordedBeforeRecordPut = true;
          if (failOnImagePut) {
            failOnImagePut = false;
            throw new Error("simulated crash before record commit");
          }
        }
      },
      beforeRemove(env, map) {
        if (String(env._id).startsWith("pasteboard-pro:record:")) {
          const ledger = map.get(BLOB_RECLAIM_LEDGER_DOCUMENT_ID) as { entries?: unknown[] } | undefined;
          if ((ledger?.entries?.length ?? 0) > 0) ledgerRecordedBeforeRecordRemove = true;
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-wal" });
    const repo = new ZToolsSyncEntityRepository(database, "dev-wal", blobRoot);

    const blob1 = await repo.storeLocalBlob(new Uint8Array([1, 2, 3]), "image/png");
    const blob2 = await repo.storeLocalBlob(new Uint8Array([4, 5, 6]), "image/png");
    const blob3 = await repo.storeLocalBlob(new Uint8Array([7, 8, 9]), "image/png");
    const makeImg = (id: string, blob: typeof blob1): CanonicalClipboardRecord => ({
      item: PasteItemSchema.parse({
        id, kind: "image", sourceDeviceId: "dev-wal",
        copiedAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
        contentFingerprint: `fp-${id}`,
        payload: { revision: `sha256:${blob.id.slice(5)}`, blobId: blob.id, mediaType: "image/png" },
        pinned: false, fieldClocks: { payload: { wallMs: 1_000, counter: 0, deviceId: "dev-wal" } },
      }),
      origin: { host: "sync", remoteAvailable: true, imagePath: blob.imagePath, blobBytes: blob.blobBytes, pluginBlobId: blob.id },
    });

    await store.put(makeImg("wal-1", blob1));
    failOnImagePut = true;
    await expect(store.updateImagePayload("wal-1", {
      blobId: blob2.id, revision: `sha256:${blob2.id.slice(5)}`,
      imagePath: blob2.imagePath, blobBytes: blob2.blobBytes, mediaType: "image/png",
    })).rejects.toThrow();
    expect(ledgerRecordedBeforeRecordPut).toBe(true);
    expect(await listPendingReclaimBlobs(database)).toHaveLength(1);
    await store.reclaimPendingBlobs({ delete: (b) => repo.deleteLocalBlob(b) });
    expect(await readFile(blob1.imagePath)).toEqual(Buffer.from([1, 2, 3]));

    await store.put(makeImg("wal-2", blob3));
    docs.delete(BLOB_RECLAIM_LEDGER_DOCUMENT_ID);
    await store.removeSyncedItem("wal-2");
    expect(ledgerRecordedBeforeRecordRemove).toBe(true);
    expect(await listPendingReclaimBlobs(database)).toEqual([
      expect.objectContaining({ blobId: blob3.id, filePath: blob3.imagePath }),
    ]);

    const blob4 = await repo.storeLocalBlob(new Uint8Array([10, 11]), "image/png");
    await store.put(makeImg("wal-live", blob4));
    await recordPendingReclaimBlobs(database, [{ blobId: blob1.id, filePath: blob1.imagePath }], Date.now, { maxEntries: 2 });
    await recordPendingReclaimBlobs(
      database,
      [{ blobId: blob4.id, filePath: blob4.imagePath }],
      Date.now,
      { maxEntries: 2, reclaimBeforeReject: () => store.reclaimPendingBlobs({ delete: (b) => repo.deleteLocalBlob(b) }) },
    );
    await expect(stat(blob3.imagePath)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await listPendingReclaimBlobs(database)).map((e) => e.blobId).sort()).toEqual([blob1.id, blob4.id].sort());

    await expect(
      recordPendingReclaimBlobs(
        database,
        [{ blobId: blob2.id, filePath: blob2.imagePath }],
        Date.now,
        { maxEntries: 2, reclaimBeforeReject: () => store.reclaimPendingBlobs({ delete: (b) => repo.deleteLocalBlob(b) }) },
      ),
    ).rejects.toBeInstanceOf(BlobReclaimLedgerCapacityError);
    expect((await listPendingReclaimBlobs(database)).map((e) => e.blobId).sort()).toEqual([blob1.id, blob4.id].sort());

    const order: string[] = [];
    const origRecord = store.recordPendingBlobReclaim.bind(store);
    const origDelete = store.deleteRecords.bind(store);
    vi.spyOn(store, "recordPendingBlobReclaim").mockImplementation(async (blobs, opts) => {
      order.push("record");
      return origRecord(blobs, opts);
    });
    vi.spyOn(store, "deleteRecords").mockImplementation(async (ids) => {
      order.push("delete");
      return origDelete(ids);
    });
    await clearClipboardHistory(store, { delete: (b) => repo.deleteLocalBlob(b) }, { clear: vi.fn() }, makeHost([]));
    expect(order.slice(0, 2)).toEqual(["record", "delete"]);
  });
});
