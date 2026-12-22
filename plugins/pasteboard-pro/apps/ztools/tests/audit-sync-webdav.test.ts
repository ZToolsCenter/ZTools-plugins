import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import { PasteItemSchema, PinboardSchema, type PasteItem } from "@pasteboard-pro/core";
import type { Tombstone } from "@pasteboard-pro/sync-protocol";

import {
  createCheckedZToolsDocumentDatabase,
  type RawZToolsDocumentDatabase,
} from "../preload/clipboard-document-database";
import { ZToolsCanonicalClipboardStore } from "../preload/clipboard-store";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import {
  createWebDavVaultClient,
  MemorySyncQueue,
  type WebDavRequest,
  type WebDavResponse,
  type WebDavTransport,
} from "../preload/sync";
import { ZToolsSyncEntityRepository } from "../preload/sync-repository";
import { syncZToolsVault } from "../preload/sync-runtime";

const TEST_ARTIFACTS_ROOT = fileURLToPath(
  new URL("../../../artifacts/audit-sync-tests", import.meta.url),
);

async function tempRoot(prefix: string): Promise<string> {
  await mkdir(TEST_ARTIFACTS_ROOT, { recursive: true });
  return mkdtemp(path.join(TEST_ARTIFACTS_ROOT, `${prefix}-`));
}

/**
 * Models the real ZTools native DB contract where missing documents return
 * `null` (never throwing 404) and `put`/`remove` return confirmed acks.
 */
function createNullMissingRawDatabase() {
  const docs = new Map<string, Record<string, unknown>>();
  let revCounter = 0;
  let recordAllDocsCalls = 0;
  const removeCalls: unknown[] = [];

  const raw: RawZToolsDocumentDatabase = {
    async get(id: string) {
      const found = docs.get(id);
      return found === undefined ? null : structuredClone(found);
    },
    async put(document: Record<string, unknown>) {
      const id = String(document._id);
      const existing = docs.get(id);
      if (existing !== undefined && document._rev !== existing._rev) {
        return { id, error: true, name: "conflict", message: "conflict" };
      }
      revCounter += 1;
      const rev = `${revCounter}-native`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(key?: string | string[]) {
      if (key === "pasteboard-pro:record:") {
        recordAllDocsCalls += 1;
      }
      const all = [...docs.values()];
      if (typeof key === "string") {
        return all
          .filter((doc) => typeof doc._id === "string" && doc._id.startsWith(key))
          .map((doc) => structuredClone(doc));
      }
      if (Array.isArray(key)) {
        const wanted = new Set(key);
        return all
          .filter((doc) => typeof doc._id === "string" && wanted.has(doc._id))
          .map((doc) => structuredClone(doc));
      }
      return all.map((doc) => structuredClone(doc));
    },
    async remove(document: unknown) {
      removeCalls.push(structuredClone(document));
      const id =
        typeof document === "string"
          ? document
          : typeof document === "object" && document !== null && "_id" in document
            ? String((document as { _id: unknown })._id)
            : "";
      if (id.length === 0) {
        return { id: "", error: true, name: "bad_request", message: "missing id" };
      }
      if (!docs.has(id)) {
        return { id, error: true, name: "not_found", message: "missing" };
      }
      docs.delete(id);
      return { ok: true, id };
    },
  };

  return {
    raw,
    checked: createCheckedZToolsDocumentDatabase(raw),
    removeCalls,
    getRecordAllDocsCalls: () => recordAllDocsCalls,
    resetRecordAllDocsCalls: () => {
      recordAllDocsCalls = 0;
    },
  };
}

function createStrictWebDavServer(vaultRoot = "/PasteboardPro/v1/") {
  const collections = new Set<string>([vaultRoot]);
  const files = new Map<string, { body: Uint8Array; etag: string }>();
  const requests: Array<{ method: WebDavRequest["method"]; path: string }> = [];
  let rev = 0;

  const transport: WebDavTransport = async (
    request: WebDavRequest,
  ): Promise<WebDavResponse> => {
    const pathname = new URL(request.url).pathname;
    requests.push({ method: request.method, path: pathname });
    if (request.method === "MKCOL") {
      const normalized = pathname.endsWith("/") ? pathname : `${pathname}/`;
      if (collections.has(normalized)) {
        return { status: 405, headers: new Headers(), body: new Uint8Array() };
      }
      const parent = normalized.slice(0, normalized.slice(0, -1).lastIndexOf("/") + 1);
      if (!collections.has(parent)) {
        return { status: 409, headers: new Headers(), body: new Uint8Array() };
      }
      collections.add(normalized);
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
    const parent = pathname.slice(0, pathname.lastIndexOf("/") + 1);
    if (!collections.has(parent)) {
      return { status: 409, headers: new Headers(), body: new Uint8Array() };
    }
    if (request.headers["if-none-match"] === "*" && existing !== undefined) {
      return { status: 412, headers: new Headers(), body: new Uint8Array() };
    }
    if (
      request.headers["if-match"] !== undefined &&
      request.headers["if-match"] !== existing?.etag
    ) {
      return { status: 412, headers: new Headers(), body: new Uint8Array() };
    }
    rev += 1;
    const etag = `"${rev}"`;
    files.set(pathname, { body: new Uint8Array(request.body ?? []), etag });
    return { status: 201, headers: new Headers({ etag }), body: new Uint8Array() };
  };

  return { transport, requests };
}

describe("WebDAV sync audit integration (checked DB, strict MKCOL, merge, O(1) blobs)", () => {
  it("applies live entities and deleted-pinboard tombstones on checked DB where missing docs return null", async () => {
    const db = createNullMissingRawDatabase();
    const repository = new ZToolsSyncEntityRepository(db.checked, "host-b");
    const liveItem = PasteItemSchema.parse(historyFixture[0]);
    const liveBoard = PinboardSchema.parse({
      id: "board-live",
      name: "Live Board",
      color: "#3366FF",
      orderKey: "a0",
      createdAt: "2026-07-15T00:00:00.000Z",
      updatedAt: "2026-07-15T00:00:00.000Z",
      fieldClocks: { name: { wallMs: 100, counter: 0, deviceId: "host-a" } },
    });
    const missingBoardTombstone: Tombstone = {
      id: "board-never-existed",
      entityType: "pinboard",
      deleted: true,
      deletedAt: "2026-07-15T01:00:00.000Z",
      sourceDeviceId: "host-a",
      clock: { wallMs: 200, counter: 0, deviceId: "host-a" },
    };

    // Previously called remove(undefined) -> CheckedDatabaseError(500) on missing tombstone / pinboard.
    await expect(
      repository.applyEntities([liveItem, liveBoard, missingBoardTombstone]),
    ).resolves.toHaveLength(3);

    expect(db.removeCalls).toEqual([]);
    const entities = await repository.listEntities();
    expect(entities.some((entity) => entity.id === liveItem.id)).toBe(true);
    expect(entities.some((entity) => entity.id === liveBoard.id)).toBe(true);
    expect(
      entities.some(
        (entity) => "deleted" in entity && entity.id === missingBoardTombstone.id,
      ),
    ).toBe(true);
  });

  it("syncs text->url reclassification with urlMeta, deleted pinboards, and O(1) blob lookups over strict MKCOL WebDAV", async () => {
    const root = await tempRoot("e2e");
    try {
      const server = createStrictWebDavServer();
      const key = new Uint8Array(32).fill(11);
      const clientFor = () =>
        createWebDavVaultClient({
          baseUrl: "https://dav.example.com/PasteboardPro/v1/",
          credentials: async () => ({ username: "alice", password: "dav-password" }),
          queue: new MemorySyncQueue(),
          transport: server.transport,
        });

      const dbA = createNullMissingRawDatabase();
      const dbB = createNullMissingRawDatabase();
      const repoA = new ZToolsSyncEntityRepository(
        dbA.checked,
        "host-a",
        path.join(root, "blobs-a"),
      );
      const repoB = new ZToolsSyncEntityRepository(
        dbB.checked,
        "host-b",
        path.join(root, "blobs-b"),
      );
      const storeA = new ZToolsCanonicalClipboardStore(dbA.checked, {
        deviceId: "host-a",
      });
      const pinboardsA = new ZToolsPinboardStore(dbA.checked, {
        deviceId: "host-a",
        idFactory: () => "board-1",
        now: () => Date.parse("2026-07-16T00:00:00Z"),
      });

      // Seed 1 text item, 1 pinboard, and 6 distinct image blobs on Host A.
      const baseText = PasteItemSchema.parse(historyFixture[0]);
      await storeA.put({
        item: baseText,
        origin: { host: "sync", remoteAvailable: true },
      });
      const board = await pinboardsA.create("Reading", "#3366FF");

      const imageTemplate = PasteItemSchema.parse(historyFixture[1]);
      for (let index = 0; index < 6; index += 1) {
        const stored = await repoA.storeLocalBlob(
          new Uint8Array([index + 1, 2, 3, 4, 5, 6, 7, 8]),
          "image/png",
        );
        const imageItem: PasteItem = PasteItemSchema.parse({
          ...imageTemplate,
          id: `img-${index}`,
          contentFingerprint: `fp-img-${index}`,
          payload: {
            revision: `rev-img-${index}`,
            blobId: stored.id,
            mediaType: "image/png",
          },
        });
        await storeA.put({
          item: imageItem,
          origin: {
            host: "sync",
            remoteAvailable: true,
            imagePath: stored.imagePath,
            blobBytes: stored.blobBytes,
            pluginBlobId: stored.id,
          },
        });
      }

      // Sync A -> WebDAV (strict MKCOL) and verify O(1) record scan count across 6 blobs.
      dbA.resetRecordAllDocsCalls();
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoA }),
      ).resolves.toMatchObject({ state: "success" });
      expect(dbA.getRecordAllDocsCalls()).toBe(1);

      // Sync WebDAV -> B on real checked DB (missing tombstones return null).
      dbB.resetRecordAllDocsCalls();
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoB }),
      ).resolves.toMatchObject({ state: "success" });
      expect(dbB.getRecordAllDocsCalls()).toBe(1);

      // Host B edits the text item into a URL with urlMeta, while Host A deletes the pinboard.
      const reclassified: PasteItem = PasteItemSchema.parse({
        ...baseText,
        kind: "url",
        title: "Pasteboard Docs",
        updatedAt: "2026-07-17T00:00:00.000Z",
        payload: {
          revision: "rev-url-edited",
          text: "https://example.com/pasteboard",
          urlMeta: {
            title: "Pasteboard Docs",
            hostname: "example.com",
            favicon: "data:image/png;base64,AA==",
          },
        },
        fieldClocks: {
          ...baseText.fieldClocks,
          payload: { wallMs: 2_000_000_000_000, counter: 0, deviceId: "host-b" },
          title: { wallMs: 2_000_000_000_000, counter: 1, deviceId: "host-b" },
        },
      });
      await repoB.applyEntities([reclassified]);
      await pinboardsA.delete(board.id);

      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoB }),
      ).resolves.toMatchObject({ state: "success" });
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoA }),
      ).resolves.toMatchObject({ state: "success" });
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoB }),
      ).resolves.toMatchObject({ state: "success" });

      // Host A must receive reclassified URL + urlMeta, and Host B must have pinboard deleted.
      const itemOnA = (await repoA.listEntities()).find(
        (entity): entity is PasteItem => "kind" in entity && entity.id === baseText.id,
      );
      expect(itemOnA?.kind).toBe("url");
      expect(itemOnA?.payload.urlMeta).toEqual({
        title: "Pasteboard Docs",
        hostname: "example.com",
        favicon: "data:image/png;base64,AA==",
      });
      const pinboardsOnB = await new ZToolsPinboardStore(dbB.checked, {
        deviceId: "host-b",
      }).list();
      expect(pinboardsOnB).toEqual([]);

      // No-op sync on Host A must issue 0 entity/blob GETs and 0 PUTs.
      server.requests.length = 0;
      dbA.resetRecordAllDocsCalls();
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoA }),
      ).resolves.toMatchObject({ state: "success", uploadedObjects: 0 });
      expect(
        server.requests.filter(
          (entry) => entry.method === "GET" && !entry.path.endsWith("/index.enc"),
        ),
      ).toEqual([]);
      expect(server.requests.filter((entry) => entry.method === "PUT")).toEqual([]);
      expect(dbA.getRecordAllDocsCalls()).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("binds imagePath onto newly synced record B when shared blob bytes already exist locally via record A", async () => {
    const root = await tempRoot("shared-blob");
    try {
      const server = createStrictWebDavServer();
      const key = new Uint8Array(32).fill(19);
      const clientFor = () =>
        createWebDavVaultClient({
          baseUrl: "https://dav.example.com/PasteboardPro/v1/",
          credentials: async () => ({ username: "alice", password: "dav-password" }),
          queue: new MemorySyncQueue(),
          transport: server.transport,
        });

      const dbA = createNullMissingRawDatabase();
      const dbB = createNullMissingRawDatabase();
      const repoA = new ZToolsSyncEntityRepository(dbA.checked, "host-a", path.join(root, "a"));
      const repoB = new ZToolsSyncEntityRepository(dbB.checked, "host-b", path.join(root, "b"));
      const storeA = new ZToolsCanonicalClipboardStore(dbA.checked, { deviceId: "host-a" });
      const storeB = new ZToolsCanonicalClipboardStore(dbB.checked, { deviceId: "host-b" });

      const sharedBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 99]);
      const storedOnA = await repoA.storeLocalBlob(sharedBytes, "image/png");
      const storedOnB = await repoB.storeLocalBlob(sharedBytes, "image/png");
      const template = PasteItemSchema.parse(historyFixture[1]);
      const recordA: PasteItem = PasteItemSchema.parse({
        ...template,
        id: "img-shared-a",
        contentFingerprint: "fp-shared-a",
        payload: { revision: "rev-a", blobId: storedOnA.id, mediaType: "image/png" },
      });
      const recordB: PasteItem = PasteItemSchema.parse({
        ...template,
        id: "img-shared-b",
        contentFingerprint: "fp-shared-b",
        payload: { revision: "rev-b", blobId: storedOnA.id, mediaType: "image/png" },
      });

      for (const item of [recordA, recordB]) {
        await storeA.put({
          item,
          origin: {
            host: "sync",
            remoteAvailable: true,
            imagePath: storedOnA.imagePath,
            blobBytes: storedOnA.blobBytes,
            pluginBlobId: storedOnA.id,
          },
        });
      }
      await storeB.put({
        item: recordA,
        origin: {
          host: "sync",
          remoteAvailable: true,
          imagePath: storedOnB.imagePath,
          blobBytes: storedOnB.blobBytes,
          pluginBlobId: storedOnB.id,
        },
      });

      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoA }),
      ).resolves.toMatchObject({ state: "success" });

      server.requests.length = 0;
      await expect(
        syncZToolsVault({ client: clientFor(), key, repository: repoB }),
      ).resolves.toMatchObject({ state: "success" });

      const importedB = await storeB.findRecordByItemId("img-shared-b");
      expect(importedB?.origin).toMatchObject({
        host: "sync",
        remoteAvailable: true,
        imagePath: storedOnB.imagePath,
        pluginBlobId: storedOnB.id,
      });
      expect(await readFile(importedB!.origin.imagePath!)).toEqual(Buffer.from(sharedBytes));
      expect(
        server.requests.filter((entry) => entry.method === "GET" && entry.path.includes("/blob/")),
      ).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
