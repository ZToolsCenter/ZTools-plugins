import { mkdir, mkdtemp, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasteItemSchema, PinboardSchema, type PasteItem, type Pinboard } from "@pasteboard-pro/core";
import type { Tombstone } from "@pasteboard-pro/sync-protocol";
import { BLOB_RECLAIM_LEDGER_DOCUMENT_ID, listPendingReclaimBlobs } from "../preload/blob-reclaim-ledger";
import { mirrorHostHistory } from "../preload/clipboard-history-mirror";
import { normalizeHostClipboardItem } from "../preload/clipboard-host-normalization";
import { entityRecordDocumentId } from "../preload/clipboard-record-identity";
import { writeCanonicalRecordDocument } from "../preload/clipboard-record-persistence";
import {
  ZToolsCanonicalClipboardStore, type CanonicalClipboardRecord,
  type HostClipboardApi, type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { historyClearIdentity } from "../preload/history-clear-identity";
import { reconcilePersistedMirrorImage } from "../preload/mirror-image-reconciliation";
import { MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES, MirrorImageRetryJournal } from "../preload/mirror-image-retry-journal";
import { localizeMirroredImage, MirroredImagePersistenceError } from "../preload/mirrored-image";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import { createWebDavVaultClient, MemorySyncQueue, type WebDavTransport } from "../preload/sync";
import { readBoundedImageBytes, writeVerifiedSyncBlobFile } from "../preload/sync-blob-files";
import { commitSyncedPinboard } from "../preload/sync-entity-commit";
import { ZToolsSyncEntityRepository } from "../preload/sync-repository";
import { syncZToolsVault } from "../preload/sync-runtime";

type DocMap = Map<string, Record<string, unknown>>;
type StrictDbHooks = Readonly<{
  beforePut?: (doc: Record<string, unknown>, docs: DocMap) => Promise<void> | void;
  beforeRemove?: (doc: Record<string, unknown>, docs: DocMap) => Promise<void> | void;
}>;

function createStrictDb(hooks: StrictDbHooks = {}) {
  const docs: DocMap = new Map();
  let revSeq = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      await hooks.beforePut?.(document, docs);
      const id = String(document._id), current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) throw { status: 409 };
      const rev = `${++revSeq}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(options) {
      const start = String(options.startkey ?? ""), end = String(options.endkey ?? "\uffff");
      return { rows: [...docs.entries()].filter(([id]) => id >= start && id <= end).sort(([a], [b]) => a.localeCompare(b)).map(([id, doc]) => ({ id, doc: structuredClone(doc) })) };
    },
    async remove(document) {
      const env = document as Record<string, unknown>;
      await hooks.beforeRemove?.(env, docs);
      const id = String(env._id), current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (env._rev !== undefined && env._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revSeq}-del` };
    },
  };
  return { database, docs };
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
      return { status: existing === undefined ? 404 : 200, headers: new Headers(existing === undefined ? {} : { etag: existing.etag }), body: existing?.body ?? new Uint8Array() };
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

const makePinboard = (id: string): Pinboard => PinboardSchema.parse({
  id, name: "Initial", color: "#111111", orderKey: "a0",
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  fieldClocks: {
    name: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
    color: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
    orderKey: { wallMs: 1_000, counter: 0, deviceId: "dev-local" },
  },
});

const tempRoots: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), `pbp-w2p3-${prefix}-`));
  tempRoots.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) await rm(tempRoots.pop()!, { recursive: true, force: true });
});

describe("Wave 2A Pass 3 — Storage, Mirror, Sync & Pinboard Audit Fixes", () => {
  it("P0 #1: writeAt always verifies entity ownership and never overwrites a foreign entity on 409 or entity-id clash", async () => {
    let hijackLegacyDocId: string | undefined;
    const recA = normalizeHostClipboardItem({ id: "ent-a", type: "text", timestamp: 1_000, content: "Shared" }, "dev-a")!;
    const recB: CanonicalClipboardRecord = {
      ...recA, item: PasteItemSchema.parse({ ...recA.item, id: "ztools:ent-b", title: "Foreign Owner B" }),
    };
    const { database, docs } = createStrictDb({
      beforePut(doc, map) {
        if (hijackLegacyDocId !== undefined && doc._id === hijackLegacyDocId) {
          hijackLegacyDocId = undefined;
          map.set(String(doc._id), { _id: doc._id, _rev: "90-foreign", type: "pasteboard-pro-record", record: structuredClone(recB) });
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => 5_000 });
    await store.put(recA);
    const legacyDocId = (await store.findRecordDocumentByItemId("ztools:ent-a"))!.documentId;

    hijackLegacyDocId = legacyDocId;
    await store.put({ ...recA, item: PasteItemSchema.parse({ ...recA.item, title: "Updated A" }) });
    expect((docs.get(legacyDocId)?.record as CanonicalClipboardRecord).item.id).toBe("ztools:ent-b");
    expect((await store.findRecordByItemId("ztools:ent-b"))?.item.title).toBe("Foreign Owner B");
    const locatedA = await store.findRecordDocumentByItemId("ztools:ent-a");
    expect(locatedA?.documentId).toBe(entityRecordDocumentId("ztools:ent-a"));
    expect(locatedA?.record.item.title).toBe("Updated A");

    const foreignAtEntityId = entityRecordDocumentId("ztools:ent-c");
    const recC: CanonicalClipboardRecord = { ...recA, item: PasteItemSchema.parse({ ...recA.item, id: "ztools:ent-c" }) };
    docs.set(foreignAtEntityId, { _id: foreignAtEntityId, _rev: "5-foreign", type: "pasteboard-pro-record", record: structuredClone(recB) });
    await expect(
      writeCanonicalRecordDocument({ database, record: recC, preferEntityKey: true, now: () => 6_000 }),
    ).rejects.toThrow(/owned by another clipboard entity/i);
    expect((docs.get(foreignAtEntityId)?.record as CanonicalClipboardRecord).item.id).toBe("ztools:ent-b");
  });

  it("P0 #2: deleteRecords binds remove strictly to the first verified _rev and rolls back tombstone on 409", async () => {
    let pinConcurrentlyDocId: string | undefined;
    const { database, docs } = createStrictDb({
      beforeRemove(env, map) {
        if (pinConcurrentlyDocId !== undefined && env._id === pinConcurrentlyDocId) {
          pinConcurrentlyDocId = undefined;
          const cur = map.get(String(env._id)) as { record: CanonicalClipboardRecord; _rev: string };
          map.set(String(env._id), {
            ...cur, _rev: "44-pinned",
            record: { ...cur.record, item: PasteItemSchema.parse({ ...cur.record.item, pinboardId: "board-protected", pinboardOrderKey: "a0" }) },
          });
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => 10_000 });
    await store.put(normalizeHostClipboardItem({ id: "protect-me", type: "text", timestamp: 1_000, content: "Keep" }, "dev-a")!);
    pinConcurrentlyDocId = (await store.findRecordDocumentByItemId("ztools:protect-me"))!.documentId;

    const result = await store.deleteRecords(["ztools:protect-me"]);
    expect(result.deletedIds).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect((await store.findRecordByItemId("ztools:protect-me"))?.item.pinboardId).toBe("board-protected");
    expect(docs.has("pasteboard-pro:tombstone:paste_item:ztools:protect-me")).toBe(false);
  });

  it("P1 #1: mirror dedup promotion uses CAS updateRecordByItemId, preserving edits and aborting on concurrent A->B", async () => {
    let raceMode: "none" | "title-edit" | "content-edit" = "none";
    const { database } = createStrictDb({
      beforePut(doc, map) {
        const id = String(doc._id);
        if (raceMode === "none" || !id.startsWith("pasteboard-pro:record:")) return;
        const cur = map.get(id) as { record: CanonicalClipboardRecord; _rev: string } | undefined;
        if (cur === undefined) return;
        const mode = raceMode;
        raceMode = "none";
        map.set(id, mode === "title-edit"
          ? { ...cur, _rev: "20-title", record: { ...cur.record, item: { ...cur.record.item, title: "Concurrent Title" } } }
          : { ...cur, _rev: "21-body", record: { ...cur.record, item: { ...cur.record.item, title: "Edited B", payload: { revision: "rev-b", text: "Edited B" } } } });
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-m", now: () => 20_000 });
    await mirrorHostHistory(makeHost([{ id: "c1", type: "text", timestamp: 1_000, content: "Content A" }]), store, { deviceId: "dev-m" });

    const promoted1: CanonicalClipboardRecord[] = [];
    raceMode = "title-edit";
    await expect(mirrorHostHistory(makeHost([{ id: "c2", type: "text", timestamp: 2_000, content: "Content A" }]), store, {
      deviceId: "dev-m", onDuplicatePromoted: (rec) => { promoted1.push(rec); },
    })).resolves.toMatchObject({ imported: 0, skipped: 1 });
    expect(promoted1[0]?.item.title).toBe("Concurrent Title");
    expect((await store.findRecordByItemId("ztools:c1"))?.activityAt).toBe(new Date(2_000).toISOString());

    const promoted2: CanonicalClipboardRecord[] = [];
    raceMode = "content-edit";
    await expect(mirrorHostHistory(makeHost([{ id: "c3", type: "text", timestamp: 3_000, content: "Content A" }]), store, {
      deviceId: "dev-m", onDuplicatePromoted: (rec) => { promoted2.push(rec); },
    })).resolves.toMatchObject({ imported: 1, skipped: 0 });
    expect(promoted2).toEqual([]);
    expect((await store.findRecordByItemId("ztools:c1"))?.item.payload.text).toBe("Edited B");
    expect((await store.findRecordByItemId("ztools:c3"))?.item.payload.text).toBe("Content A");
  });

  it("P1 #2: commitSyncedPinboard binds initial put and tombstone-wins remove to verified _rev and re-merges on 409", async () => {
    let renameOnPut = false, renameOnRemove = false;
    const { database, docs } = createStrictDb({
      beforePut(doc, map) {
        if (renameOnPut && doc._id === "pasteboard-pro:pinboard:pb-1") {
          renameOnPut = false;
          const cur = map.get(String(doc._id)) as { pinboard: Pinboard; _rev: string };
          map.set(String(doc._id), { ...cur, _rev: "50-renamed", pinboard: { ...cur.pinboard, name: "Concurrent Local Rename",
            fieldClocks: { ...cur.pinboard.fieldClocks, name: { wallMs: 5_000, counter: 0, deviceId: "dev-local" } } } });
        }
      },
      beforeRemove(env, map) {
        if (renameOnRemove && env._id === "pasteboard-pro:pinboard:pb-2") {
          renameOnRemove = false;
          const cur = map.get(String(env._id)) as { pinboard: Pinboard; _rev: string };
          map.set(String(env._id), { ...cur, _rev: "60-revived", pinboard: { ...cur.pinboard, name: "Winning Local Rename Over Tombstone",
            fieldClocks: { ...cur.pinboard.fieldClocks, name: { wallMs: 9_000, counter: 0, deviceId: "dev-local" } } } });
        }
      },
    });
    const pinboards = new ZToolsPinboardStore(database, { deviceId: "dev-local", now: () => 2_000 });
    const pb1 = makePinboard("pb-1"), pb2 = makePinboard("pb-2");
    await pinboards.putSynced(pb1);
    renameOnPut = true;
    const res1 = await commitSyncedPinboard({ database, pinboards, pinboard: { ...pb1, color: "#22AA88",
      fieldClocks: { ...pb1.fieldClocks, color: { wallMs: 4_000, counter: 0, deviceId: "dev-remote" } } } });
    expect(res1).toMatchObject({ kind: "pinboard", pinboard: { name: "Concurrent Local Rename", color: "#22AA88" } });

    await pinboards.putSynced(pb2);
    docs.set("pasteboard-pro:tombstone:pinboard:pb-2", {
      _id: "pasteboard-pro:tombstone:pinboard:pb-2", _rev: "1-tomb", type: "pasteboard-pro-tombstone",
      tombstone: { id: "pb-2", entityType: "pinboard", deleted: true, deletedAt: new Date(3_000).toISOString(),
        sourceDeviceId: "dev-remote", clock: { wallMs: 3_000, counter: 0, deviceId: "dev-remote" } } satisfies Tombstone,
    });
    renameOnRemove = true;
    expect((await commitSyncedPinboard({ database, pinboards, pinboard: pb2 })).kind).toBe("pinboard");
    expect((await pinboards.list()).find((b) => b.id === "pb-2")?.name).toBe("Winning Local Rename Over Tombstone");
    expect(docs.has("pasteboard-pro:tombstone:pinboard:pb-2")).toBe(false);
  });

  it("P1 #3-groups: restoreRecords uses per-record CAS, preserving concurrent edits and skipping deleted/reassigned items", async () => {
    let raceEditDocId: string | undefined;
    const { database } = createStrictDb({
      beforePut(doc, map) {
        if (raceEditDocId !== undefined && doc._id === raceEditDocId) {
          raceEditDocId = undefined;
          const cur = map.get(String(doc._id)) as { record: CanonicalClipboardRecord; _rev: string };
          map.set(String(doc._id), { ...cur, _rev: "88-text-edit",
            record: { ...cur.record, item: { ...cur.record.item, title: "Cross-Window Edit", payload: { revision: "rev-cw", text: "Fresh cross-window text" } } } });
        }
      },
    });
    let now = 50_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-g", now: () => (now += 10) });
    const r1 = await store.createTextItem("One", "Title 1", "board-orig");
    const r2 = await store.createTextItem("Two", "Title 2", "board-orig");
    const r3 = await store.createTextItem("Three", "Title 3", "board-orig");
    await store.assignToPinboard([r1.item.id, r2.item.id, r3.item.id], undefined);
    await store.assignToPinboard([r2.item.id], "board-other");
    await store.deleteRecords([r3.item.id]);

    raceEditDocId = (await store.findRecordDocumentByItemId(r1.item.id))!.documentId;
    await store.restoreRecords([r1, r2, r3]);
    expect((await store.findRecordByItemId(r1.item.id))?.item).toMatchObject({
      pinboardId: "board-orig", title: "Cross-Window Edit", payload: { text: "Fresh cross-window text" },
    });
    expect((await store.findRecordByItemId(r2.item.id))?.item.pinboardId).toBe("board-other");
    expect(await store.findRecordByItemId(r3.item.id)).toBeUndefined();
  });

  it("P1 #4: rollbackPinboardTombstone is conditional on exact written _rev and never undoes a newer concurrent deletion", async () => {
    const tombstoneId = "pasteboard-pro:tombstone:pinboard:pb-race";
    const newerTombstone: Tombstone = {
      id: "pb-race", entityType: "pinboard", deleted: true, deletedAt: "2026-09-01T00:00:00.000Z",
      sourceDeviceId: "other-window", clock: { wallMs: 9_999_999_999_999, counter: 2, deviceId: "other-window" },
    };
    let mode: "pre-get" | "late-409" = "pre-get";
    const { database, docs } = createStrictDb({
      beforeRemove(env, map) {
        if (env._id === "pasteboard-pro:pinboard:pb-race") {
          if (mode === "pre-get") map.set(tombstoneId, { _id: tombstoneId, _rev: "99-newer", type: "pasteboard-pro-tombstone", tombstone: newerTombstone });
          throw new Error("disk busy");
        }
        if (mode === "late-409" && env._id === tombstoneId) {
          map.set(tombstoneId, { _id: tombstoneId, _rev: "100-late", type: "pasteboard-pro-tombstone", tombstone: newerTombstone });
        }
      },
    });
    const store = new ZToolsPinboardStore(database, { deviceId: "win-1", idFactory: () => "pb-race", now: () => 5_000 });
    await store.create("Race", "#334455");

    await expect(store.delete("pb-race")).rejects.toThrow("disk busy");
    expect(docs.get(tombstoneId)).toMatchObject({ _rev: "99-newer", tombstone: newerTombstone });
    docs.delete(tombstoneId);
    mode = "late-409";
    await expect(store.delete("pb-race")).rejects.toThrow("disk busy");
    expect(docs.get(tombstoneId)).toMatchObject({ _rev: "100-late", tombstone: newerTombstone });
  });

  it("P1 #5: mirror re-persists from host source instead of completing/advancing cursor when reconcilePersistedImage returns false", async () => {
    const dir = await makeTempDir("p1-5"), blobRoot = path.join(dir, "blobs"), sourcePath = path.join(dir, "source.png");
    await writeFile(sourcePath, Buffer.from("healthy-host-png-bytes"));
    const { database } = createStrictDb();
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-img" });
    await store.setCursor({ id: "init", timestamp: 1 });
    const raw = { id: "img-repair", type: "image", timestamp: 500, imagePath: sourcePath };
    const prepare = (_raw: unknown, record: CanonicalClipboardRecord) => localizeMirroredImage(record, {
      readFile: readBoundedImageBytes,
      storeLocalBlob: async (bytes, mediaType) => {
        const blob = await writeVerifiedSyncBlobFile(blobRoot, bytes, mediaType);
        return { id: `blob-${blob.digest}`, imagePath: blob.filePath, blobBytes: blob.byteLength };
      },
    });
    await store.imageRetries.observe({ id: "img-repair", timestamp: 500 });
    await store.imageRetries.begin({ id: "img-repair", timestamp: 500 });
    const initial = await prepare(raw, normalizeHostClipboardItem(raw, "dev-img")!);
    await store.put(initial);
    await store.updateItemTitle("ztools:img-repair", "Custom Image Title");
    await unlink(initial.origin.imagePath!);
    const reconcile = (cursor: { id: string; timestamp: number }) =>
      reconcilePersistedMirrorImage(store, cursor, "dev-img", blobRoot);

    await expect(mirrorHostHistory(makeHost([raw]), store, {
      deviceId: "dev-img", reconcilePersistedImage: reconcile,
      prepareRecord: async () => { throw new MirroredImagePersistenceError("image-read-failed"); },
    })).rejects.toMatchObject({ code: "image-read-failed" });
    expect(await store.getCursor()).toEqual({ id: "init", timestamp: 1 });
    expect((await store.imageRetries.readActionableSummary()).total).toBe(1);

    await expect(mirrorHostHistory(makeHost([raw]), store, {
      deviceId: "dev-img", reconcilePersistedImage: reconcile, prepareRecord: prepare,
    })).resolves.toMatchObject({ imported: 1, skipped: 0 });
    expect(await reconcile({ id: "img-repair", timestamp: 500 })).toBe(true);
    expect((await store.findRecordByItemId("ztools:img-repair"))?.item.title).toBe("Custom Image Title");
    expect((await store.imageRetries.readActionableSummary()).total).toBe(0);
    expect(await store.getCursor()).toEqual({ id: "img-repair", timestamp: 500 });
  });

  it("P2 #1: deleteRecords registers managed blobs in reclaim ledger write-ahead BEFORE removeDocument", async () => {
    const blobRoot = await makeTempDir("p2-1");
    await mkdir(blobRoot, { recursive: true });
    let ledgerRecordedBeforeRemove = false;
    const { database } = createStrictDb({
      beforeRemove(env, map) {
        if (String(env._id).startsWith("pasteboard-pro:record:")) {
          const ledger = map.get(BLOB_RECLAIM_LEDGER_DOCUMENT_ID) as { entries?: unknown[] } | undefined;
          ledgerRecordedBeforeRemove = (ledger?.entries?.length ?? 0) > 0;
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-del", now: () => 30_000 });
    const repo = new ZToolsSyncEntityRepository(database, "dev-del", blobRoot);
    const stored = await repo.storeLocalBlob(new Uint8Array([9, 8, 7, 6]), "image/png");
    await store.put({
      item: PasteItemSchema.parse({
        id: "ztools:del-img", kind: "image", sourceDeviceId: "dev-del", copiedAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z", contentFingerprint: "fp-del-img",
        payload: { revision: `sha256:${stored.id.slice(5)}`, blobId: stored.id, mediaType: "image/png" },
        pinned: false, fieldClocks: { payload: { wallMs: 1_000, counter: 0, deviceId: "dev-del" } },
      }),
      origin: { host: "sync", remoteAvailable: true, imagePath: stored.imagePath, blobBytes: stored.blobBytes, pluginBlobId: stored.id },
    });
    expect(await store.deleteRecords(["ztools:del-img"])).toEqual({ deletedIds: ["ztools:del-img"], failures: [] });
    expect(ledgerRecordedBeforeRemove).toBe(true);
    expect(await listPendingReclaimBlobs(database)).toEqual([expect.objectContaining({ blobId: stored.id, filePath: stored.imagePath })]);
    await store.reclaimPendingBlobs({ delete: (b) => repo.deleteLocalBlob(b) });
    await expect(stat(stored.imagePath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await listPendingReclaimBlobs(database)).toEqual([]);
  });

  it("P2 #2: sync-runtime uploads and indexes the real 409 re-merged entities returned by applyEntities in the same round", async () => {
    let injectItem409 = false, injectBoard409 = false;
    const { database: dbA } = createStrictDb({
      beforePut(doc, map) {
        const id = String(doc._id);
        if (injectItem409 && id.startsWith("pasteboard-pro:record:")) {
          injectItem409 = false;
          const cur = map.get(id) as { record: CanonicalClipboardRecord; _rev: string } | undefined;
          if (cur !== undefined) {
            const winningItem: PasteItem = { ...cur.record.item, title: "409 Winning Local Title",
              fieldClocks: { ...cur.record.item.fieldClocks, title: { wallMs: 9_000_000_000_000, counter: 1, deviceId: "dev-a" } } };
            map.set(id, { ...cur, _rev: "77-item-409", record: { ...cur.record, item: winningItem } });
          }
        }
        if (injectBoard409 && id === "pasteboard-pro:pinboard:pb-sync") {
          injectBoard409 = false;
          const cur = map.get(id) as { pinboard: Pinboard; _rev: string } | undefined;
          if (cur !== undefined) {
            map.set(id, { ...cur, _rev: "78-board-409", pinboard: { ...cur.pinboard, name: "409 Winning Local Board",
              fieldClocks: { ...cur.pinboard.fieldClocks, name: { wallMs: 9_000_000_000_000, counter: 1, deviceId: "dev-a" } } } });
          }
        }
      },
    });
    const { database: dbB } = createStrictDb();
    const storeA = new ZToolsCanonicalClipboardStore(dbA, { deviceId: "dev-a" });
    const pinA = new ZToolsPinboardStore(dbA, { deviceId: "dev-a", idFactory: () => "pb-sync", now: () => 1_000 });
    const repoA = new ZToolsSyncEntityRepository(dbA, "dev-a"), repoB = new ZToolsSyncEntityRepository(dbB, "dev-b");
    const storeB = new ZToolsCanonicalClipboardStore(dbB, { deviceId: "dev-b" });
    const pinB = new ZToolsPinboardStore(dbB, { deviceId: "dev-b", now: () => 1_000 });
    const key = new Uint8Array(32).fill(77), transport = makeWebDavTransport();
    const client = () => createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/", credentials: async () => ({ username: "u", password: "p" }),
      queue: new MemorySyncQueue(), transport,
    });
    await storeA.put(normalizeHostClipboardItem({ id: "sync-item", type: "text", timestamp: 1_000, content: "Sync Body" }, "dev-a")!);
    await pinA.create("Origin Board", "#112233");
    await syncZToolsVault({ client: client(), key, repository: repoA });
    await syncZToolsVault({ client: client(), key, repository: repoB });
    const bItem = (await storeB.findRecordByItemId("ztools:sync-item"))!.item, bBoard = (await pinB.list())[0]!;
    await repoB.applyEntities([
      PasteItemSchema.parse({ ...bItem, ocrText: "Remote OCR", title: "Older Remote Title", updatedAt: new Date(2_000).toISOString(),
        fieldClocks: { ...bItem.fieldClocks, ocrText: { wallMs: 2_000, counter: 0, deviceId: "dev-b" }, title: { wallMs: 2_000, counter: 0, deviceId: "dev-b" } } }),
      PinboardSchema.parse({ ...bBoard, color: "#998877", name: "Older Remote Board", updatedAt: new Date(2_000).toISOString(),
        fieldClocks: { ...bBoard.fieldClocks, color: { wallMs: 2_000, counter: 0, deviceId: "dev-b" }, name: { wallMs: 2_000, counter: 0, deviceId: "dev-b" } } }),
    ]);
    await syncZToolsVault({ client: client(), key, repository: repoB });
    injectItem409 = true;
    injectBoard409 = true;
    await expect(syncZToolsVault({ client: client(), key, repository: repoA })).resolves.toMatchObject({ state: "success" });
    await expect(syncZToolsVault({ client: client(), key, repository: repoB })).resolves.toMatchObject({ state: "success" });
    expect((await storeB.findRecordByItemId("ztools:sync-item"))?.item).toMatchObject({ title: "409 Winning Local Title", ocrText: "Remote OCR" });
    expect((await pinB.list()).find((b) => b.id === "pb-sync")).toMatchObject({ name: "409 Winning Local Board", color: "#998877" });
  });

  it("P3: MirrorImageRetryJournal records unavailableAt and evicts terminal entries in strict FIFO order (fallback updatedAt)", async () => {
    let clock = 10_000;
    const { database, docs } = createStrictDb();
    const journal = new MirrorImageRetryJournal(database, "dev-fifo", Promise.resolve(), () => clock);
    const firstUnavailable = { id: "newer-cursor-older-terminal", timestamp: 99_999 };
    await journal.observe(firstUnavailable);
    await journal.markMissingFailedAsUnavailable(new Set());
    expect(([...docs.values()][0] as { entries: Array<Record<string, unknown>> }).entries[0]?.unavailableAt).toBe(10_000);
    clock = 20_000;
    for (let i = 0; i < MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES; i += 1) {
      await journal.observe({ id: `later-terminal-${String(i).padStart(4, "0")}`, timestamp: 10 + i });
    }
    await journal.markMissingFailedAsUnavailable(new Set());
    const afterPrune = [...docs.values()][0] as { entries: Array<{ cursor: { id: string } }> };
    expect(afterPrune.entries).toHaveLength(MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES);
    expect(afterPrune.entries.some((e) => e.cursor.id === firstUnavailable.id)).toBe(false);
    expect(afterPrune.entries.some((e) => e.cursor.id === "later-terminal-0000")).toBe(true);
    const docKey = [...docs.keys()][0]!, rawDoc = docs.get(docKey) as { entries: Array<Record<string, unknown>> };
    const keepLegacy = { id: "legacy-newer-updated", timestamp: 5 }, evictLegacy = { id: "legacy-older-updated", timestamp: 500_000 };
    const seeded = [
      ...rawDoc.entries.slice(0, MAX_MIRROR_IMAGE_SOURCE_UNAVAILABLE_ENTRIES - 1),
      { identity: historyClearIdentity(keepLegacy), cursor: keepLegacy, state: "source_unavailable", attempts: 1, updatedAt: 30_000 },
      { identity: historyClearIdentity(evictLegacy), cursor: evictLegacy, state: "source_unavailable", attempts: 1, updatedAt: 5_000 },
    ].sort((a, b) => (String(a.identity) < String(b.identity) ? -1 : 1));
    docs.set(docKey, { ...rawDoc, _rev: "500-seeded", entries: seeded });
    await journal.observe({ id: "trigger-prune", timestamp: 600_000 });
    const afterFallback = docs.get(docKey) as { entries: Array<{ cursor: { id: string } }> };
    expect(afterFallback.entries.some((e) => e.cursor.id === evictLegacy.id)).toBe(false);
    expect(afterFallback.entries.some((e) => e.cursor.id === keepLegacy.id)).toBe(true);
  });
});
