import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasteItemSchema, PinboardSchema, type Pinboard } from "@pasteboard-pro/core";
import type { Tombstone } from "@pasteboard-pro/sync-protocol";
import { mirrorHostHistory, MirrorImageRetryPendingError } from "../preload/clipboard-history-mirror";
import { normalizeHostClipboardItem } from "../preload/clipboard-host-normalization";
import { deleteRecords } from "../preload/clipboard-record-groups";
import {
  ZToolsCanonicalClipboardStore, type CanonicalClipboardRecord,
  type HostClipboardApi, type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { localizeMirroredImage } from "../preload/mirrored-image";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import { rollbackPinboardTombstone } from "../preload/pinboard-tombstone";
import { createWebDavVaultClient, MemorySyncQueue, type WebDavTransport } from "../preload/sync";
import { readBoundedImageBytes, writeVerifiedSyncBlobFile } from "../preload/sync-blob-files";
import { commitSyncedPinboard } from "../preload/sync-entity-commit";
import { ZToolsSyncEntityRepository } from "../preload/sync-repository";
import { syncZToolsVault } from "../preload/sync-runtime";

type DocMap = Map<string, Record<string, unknown>>;
type DbHooks = Readonly<{
  afterGet?: (id: string, doc: Record<string, unknown>, docs: DocMap) => Promise<void> | void;
  beforePut?: (doc: Record<string, unknown>, docs: DocMap) => Promise<unknown> | unknown;
  beforeRemove?: (doc: Record<string, unknown>, docs: DocMap) => Promise<unknown> | unknown;
  omitPutRev?: boolean;
}>;

function createStrictDb(hooks: DbHooks = {}) {
  const docs: DocMap = new Map();
  const getCalls: string[] = [];
  let revSeq = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      getCalls.push(id);
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      const snapshot = structuredClone(found);
      await hooks.afterGet?.(id, snapshot, docs);
      return snapshot;
    },
    async put(document) {
      const override = await hooks.beforePut?.(document, docs);
      if (override !== undefined) return override;
      const id = String(document._id), current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) throw { status: 409 };
      const rev = `${++revSeq}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return hooks.omitPutRev ? { ok: true, id } : { ok: true, id, rev };
    },
    async allDocs(options) {
      const start = String(options.startkey ?? ""), end = String(options.endkey ?? "\uffff");
      return {
        rows: [...docs.entries()].filter(([id]) => id >= start && id <= end)
          .sort(([a], [b]) => a.localeCompare(b)).map(([id, doc]) => ({ id, doc: structuredClone(doc) })),
      };
    },
    async remove(document) {
      const env = document as Record<string, unknown>;
      const override = await hooks.beforeRemove?.(env, docs);
      if (override !== undefined) return override;
      const id = String(env._id), current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (env._rev !== undefined && env._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revSeq}-del` };
    },
  };
  return { database, docs, getCalls };
}

const makeHost = (items: readonly unknown[]): HostClipboardApi => ({
  async getHistory(page, pageSize) {
    return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length };
  },
});

function makeWebDavTransport(): WebDavTransport {
  const files = new Map<string, { body: Uint8Array; etag: string }>(), collections = new Set<string>();
  let rev = 0;
  return async (request) => {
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

const makePinboard = (id: string, name = "Initial"): Pinboard => PinboardSchema.parse({
  id, name, color: "#111111", orderKey: "a0",
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  fieldClocks: {
    name: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
    color: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
    orderKey: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
  },
});

const tempRoots: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), `pbp-w2p4-${prefix}-`));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) await rm(tempRoots.pop()!, { recursive: true, force: true });
});

describe("Wave 2 Pass 4 — Final Storage, Mirror, Sync & Pinboard Fixes", () => {
  it("P0: deleteRecords uses single verified read rev without re-reading and rolls back tombstone on post-read race", async () => {
    let mutateAfterFirstReadDocId: string | undefined;
    let getsForTargetBeforeRemove = 0;
    const { database, docs, getCalls } = createStrictDb({
      afterGet(id, _snapshot, map) {
        if (mutateAfterFirstReadDocId !== undefined && id === mutateAfterFirstReadDocId) {
          mutateAfterFirstReadDocId = undefined;
          const current = map.get(id) as { record: CanonicalClipboardRecord; _rev: string };
          map.set(id, {
            ...current, _rev: "99-edited-between-reads",
            record: { ...current.record, item: PasteItemSchema.parse({ ...current.record.item, title: "Concurrently Edited" }) },
          });
        }
      },
      beforeRemove(env) {
        if (String(env._id).startsWith("pasteboard-pro:record:")) {
          getsForTargetBeforeRemove = getCalls.filter((id) => id === env._id).length;
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => 5_000 });
    await store.put(normalizeHostClipboardItem({ id: "single-read", type: "text", timestamp: 1_000, content: "Keep" }, "dev-a")!);
    const docId = (await store.findRecordDocumentByItemId("ztools:single-read"))!.documentId;
    getCalls.length = 0;
    mutateAfterFirstReadDocId = docId;

    const result = await store.deleteRecords(["ztools:single-read"]);
    expect(getsForTargetBeforeRemove).toBe(1);
    expect(result.deletedIds).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect((await store.findRecordByItemId("ztools:single-read"))?.item.title).toBe("Concurrently Edited");
    expect(docs.has("pasteboard-pro:tombstone:paste_item:ztools:single-read")).toBe(false);
  });

  it("P0 (Pass 4): deleteRecords rejects rev-less or blank-rev located documents without calling remove or persisting a tombstone", async () => {
    const { database, docs } = createStrictDb();
    const removeSpy = vi.spyOn(database, "remove");
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => 6_000 });
    const record = normalizeHostClipboardItem({ id: "no-rev-item", type: "text", timestamp: 1_000, content: "Keep safe" }, "dev-a")!;
    await store.put(record);
    const docId = (await store.findRecordDocumentByItemId("ztools:no-rev-item"))!.documentId;
    const tombstoneId = "pasteboard-pro:tombstone:paste_item:ztools:no-rev-item";

    // Strip _rev from stored doc so findRecordDocumentByItemId returns located with rev: undefined.
    const { _rev: _removedRev, ...revlessDoc } = docs.get(docId)!;
    docs.set(docId, revlessDoc);
    const storeResult = await store.deleteRecords(["ztools:no-rev-item"]);
    expect(storeResult.deletedIds).toEqual([]);
    expect(storeResult.failures).toEqual([
      { id: "ztools:no-rev-item", error: expect.stringMatching(/revision/i) },
    ]);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(docs.has(tombstoneId)).toBe(false);
    expect(docs.has(docId)).toBe(true);

    // Direct deleteRecords with empty/whitespace located.rev or fallback getOptionalDocument without _rev also rejects cleanly.
    const basePort = {
      deviceId: "dev-a",
      validTimestamp: () => 6_000,
      findRecordByItemId: async () => record,
      listRecords: async () => [record],
      put: async () => undefined,
      database,
      recordDocumentId: () => docId,
    };
    for (const badRev of [undefined, "", "   "] as const) {
      const res = await deleteRecords(
        {
          ...basePort,
          findRecordDocument: async () => ({
            documentId: docId,
            record,
            ...(badRev === undefined ? {} : { rev: badRev }),
          }),
        },
        ["ztools:no-rev-item"],
      );
      expect(res.deletedIds).toEqual([]);
      expect(res.failures).toEqual([
        { id: "ztools:no-rev-item", error: expect.stringMatching(/revision/i) },
      ]);
    }
    const fallbackRes = await deleteRecords(basePort, ["ztools:no-rev-item"]);
    expect(fallbackRes.deletedIds).toEqual([]);
    expect(fallbackRes.failures).toEqual([
      { id: "ztools:no-rev-item", error: expect.stringMatching(/revision/i) },
    ]);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(docs.has(tombstoneId)).toBe(false);
    expect(docs.has(docId)).toBe(true);
  });

  it("P1 #1: pinboard strict CAS requires expectedRev (no silent re-read) and treats non-throwing 409 acks as conflicts", async () => {
    let putAckOverride: unknown, removeAckOverride: unknown;
    const { database, docs, getCalls } = createStrictDb({
      beforePut(doc, map) {
        if (putAckOverride === undefined || doc._id !== "pasteboard-pro:pinboard:pb-cas") return undefined;
        const ack = putAckOverride;
        putAckOverride = undefined;
        const cur = map.get(String(doc._id)) as { pinboard: Pinboard; _rev: string } | undefined;
        if (cur !== undefined) {
          map.set(String(doc._id), {
            ...cur, _rev: "40-concurrent",
            pinboard: {
              ...cur.pinboard, name: "Concurrent Rename",
              fieldClocks: { ...cur.pinboard.fieldClocks, name: { wallMs: 8_000, counter: 0, deviceId: "dev-local" } },
            },
          });
        }
        return ack;
      },
      beforeRemove(env) {
        if (removeAckOverride === undefined || env._id !== "pasteboard-pro:pinboard:pb-cas") return undefined;
        const ack = removeAckOverride;
        removeAckOverride = undefined;
        return ack;
      },
    });
    const store = new ZToolsPinboardStore(database, { deviceId: "dev-local", now: () => 2_000 });
    const pb = makePinboard("pb-cas");
    expect((await store.putSynced(pb)).rev).toBeDefined();

    getCalls.length = 0;
    await expect(store.putSynced(pb, { existed: true })).rejects.toMatchObject({ status: 409 });
    await expect(store.putSynced(pb, { existed: true, rev: "   " })).rejects.toMatchObject({ status: 409 });
    await expect(store.putSynced(pb, { existed: true, rev: "stale-rev" })).rejects.toMatchObject({ status: 409 });
    await expect(store.removeSynced("pb-cas", { documentId: "pasteboard-pro:pinboard:pb-cas" })).rejects.toMatchObject({ status: 409 });
    await expect(store.removeSynced("pb-cas", { existed: true })).rejects.toMatchObject({ status: 409 });
    expect(getCalls).toEqual([]);
    await expect(store.removeSynced("pb-cas", { documentId: "pasteboard-pro:pinboard:pb-cas", rev: "stale-rev" })).rejects.toMatchObject({ status: 409 });

    putAckOverride = { ok: false, status: 409 };
    const merged = await commitSyncedPinboard({
      database, pinboards: store,
      pinboard: { ...pb, color: "#22AA88", fieldClocks: { ...pb.fieldClocks, color: { wallMs: 4_000, counter: 0, deviceId: "dev-remote" } } },
    });
    expect(merged).toMatchObject({ kind: "pinboard", pinboard: { name: "Concurrent Rename", color: "#22AA88" } });

    const latestRev = String(docs.get("pasteboard-pro:pinboard:pb-cas")?._rev);
    removeAckOverride = { error: true, name: "conflict" };
    await expect(store.removeSynced("pb-cas", { documentId: "pasteboard-pro:pinboard:pb-cas", rev: latestRev })).rejects.toMatchObject({ status: 409 });
    expect(docs.has("pasteboard-pro:pinboard:pb-cas")).toBe(true);
  });

  it("P1 #2: rollbackPinboardTombstone skips rollback immediately when writtenRevision is undefined", async () => {
    const tombstoneId = "pasteboard-pro:tombstone:pinboard:pb-norev";
    const tombstone: Tombstone = {
      id: "pb-norev", entityType: "pinboard", deleted: true,
      deletedAt: "2026-07-01T00:00:00.000Z", sourceDeviceId: "dev-a",
      clock: { wallMs: 5_000, counter: 0, deviceId: "dev-a" },
    };
    const { database, docs, getCalls } = createStrictDb({
      omitPutRev: true,
      beforeRemove(env) {
        if (env._id === "pasteboard-pro:pinboard:pb-norev") throw new Error("remove failed");
        return undefined;
      },
    });
    docs.set(tombstoneId, { _id: tombstoneId, _rev: "1-tomb", type: "pasteboard-pro-tombstone", tombstone });

    await rollbackPinboardTombstone(database, tombstoneId, undefined, undefined, tombstone);
    expect(getCalls).toEqual([]);
    expect(docs.has(tombstoneId)).toBe(true);

    docs.delete(tombstoneId);
    const store = new ZToolsPinboardStore(database, { deviceId: "dev-a", idFactory: () => "pb-norev", now: () => 5_000 });
    await store.create("No Rev Board", "#112233");
    await expect(store.delete("pb-norev")).rejects.toThrow("remove failed");
    expect(docs.has(tombstoneId)).toBe(true);
  });

  it("P1 #3: mirrorHostHistory only completes imageRetries and advances cursor when putIfAbsent returns true", async () => {
    const dir = await makeTempDir("p1-3"), blobRoot = path.join(dir, "blobs"), sourcePath = path.join(dir, "source.png");
    await writeFile(sourcePath, Buffer.from("healthy-png-data"));
    const { database } = createStrictDb();
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-m" });
    await store.setCursor({ id: "init", timestamp: 1 });
    const raw = { id: "img-race", type: "image", timestamp: 500, imagePath: sourcePath };
    const prepare = (_raw: unknown, record: CanonicalClipboardRecord) => localizeMirroredImage(record, {
      readFile: readBoundedImageBytes,
      storeLocalBlob: async (bytes, mediaType) => {
        const blob = await writeVerifiedSyncBlobFile(blobRoot, bytes, mediaType);
        return { id: `blob-${blob.digest}`, imagePath: blob.filePath, blobBytes: blob.byteLength };
      },
    });

    const putSpy = vi.spyOn(store, "putIfAbsent").mockResolvedValueOnce(false);
    await expect(mirrorHostHistory(makeHost([raw]), store, { deviceId: "dev-m", prepareRecord: prepare }))
      .rejects.toBeInstanceOf(MirrorImageRetryPendingError);
    expect((await store.imageRetries.readActionableSummary()).total).toBe(1);
    expect(await store.getCursor()).toEqual({ id: "init", timestamp: 1 });

    await store.put(await prepare(raw, normalizeHostClipboardItem(raw, "dev-m")!));
    vi.spyOn(store, "updateRecordByItemId").mockResolvedValueOnce(undefined);
    putSpy.mockResolvedValueOnce(false);
    await expect(mirrorHostHistory(makeHost([raw]), store, {
      deviceId: "dev-m", reconcilePersistedImage: async () => false, prepareRecord: prepare,
    })).rejects.toBeInstanceOf(MirrorImageRetryPendingError);
    expect((await store.imageRetries.readActionableSummary()).total).toBe(1);
    expect(await store.getCursor()).toEqual({ id: "init", timestamp: 1 });

    vi.spyOn(store, "updateRecordByItemId").mockResolvedValueOnce(undefined);
    putSpy.mockResolvedValueOnce(true);
    await expect(mirrorHostHistory(makeHost([raw]), store, {
      deviceId: "dev-m", reconcilePersistedImage: async () => false, prepareRecord: prepare,
    })).resolves.toMatchObject({ imported: 1, skipped: 0 });
    expect((await store.imageRetries.readActionableSummary()).total).toBe(0);
    expect(await store.getCursor()).toEqual({ id: "img-race", timestamp: 500 });
  });

  it("P2: 409 re-merge where local image beats remote tombstone invalidates blobLookup so blob uploads in same sync round", async () => {
    const rootA = await makeTempDir("p2-a"), rootB = await makeTempDir("p2-b");
    let winningRecord: CanonicalClipboardRecord | undefined, injectDocId: string | undefined;
    const { database: dbA } = createStrictDb({
      beforeRemove(env, map) {
        if (injectDocId !== undefined && env._id === injectDocId && winningRecord !== undefined) {
          injectDocId = undefined;
          map.set(String(env._id), { _id: env._id, _rev: "88-winning-image", type: "pasteboard-pro-record", record: structuredClone(winningRecord) });
        }
        return undefined;
      },
    });
    const { database: dbB } = createStrictDb();
    const storeA = new ZToolsCanonicalClipboardStore(dbA, { deviceId: "dev-a", now: () => 1_000 });
    const storeB = new ZToolsCanonicalClipboardStore(dbB, { deviceId: "dev-b", now: () => 2_000 });
    const repoA = new ZToolsSyncEntityRepository(dbA, "dev-a", rootA), repoB = new ZToolsSyncEntityRepository(dbB, "dev-b", rootB);
    const key = new Uint8Array(32).fill(55), transport = makeWebDavTransport();
    const client = () => createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "u", password: "p" }),
      queue: new MemorySyncQueue(), transport,
    });

    const baseRecord = normalizeHostClipboardItem({ id: "img-win", type: "text", timestamp: 1_000, content: "Original" }, "dev-a")!;
    await storeA.put(baseRecord);
    await syncZToolsVault({ client: client(), key, repository: repoA });
    await syncZToolsVault({ client: client(), key, repository: repoB });
    await storeB.deleteRecords(["ztools:img-win"]);
    await syncZToolsVault({ client: client(), key, repository: repoB });

    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const storedBlob = await repoA.storeLocalBlob(imageBytes, "image/png");
    winningRecord = {
      item: PasteItemSchema.parse({
        ...baseRecord.item, kind: "image", updatedAt: new Date(9_000).toISOString(),
        payload: { revision: `sha256:${storedBlob.id.slice(5)}`, blobId: storedBlob.id, mediaType: "image/png" },
        fieldClocks: {
          ...baseRecord.item.fieldClocks,
          kind: { wallMs: 9_000, counter: 1, deviceId: "dev-a" },
          payload: { wallMs: 9_000, counter: 1, deviceId: "dev-a" },
        },
      }),
      origin: { host: "sync", remoteAvailable: true, imagePath: storedBlob.imagePath, blobBytes: storedBlob.blobBytes, pluginBlobId: storedBlob.id },
    };
    injectDocId = (await storeA.findRecordDocumentByItemId("ztools:img-win"))!.documentId;

    await expect(syncZToolsVault({ client: client(), key, repository: repoA })).resolves.toMatchObject({ state: "success" });
    await expect(syncZToolsVault({ client: client(), key, repository: repoB })).resolves.toMatchObject({ state: "success" });

    const syncedOnB = await storeB.findRecordByItemId("ztools:img-win");
    expect(syncedOnB?.item.kind).toBe("image");
    expect(syncedOnB?.item.payload.blobId).toBe(storedBlob.id);
    expect(new Uint8Array(await readFile(syncedOnB!.origin.imagePath!))).toEqual(imageBytes);
  });
});
