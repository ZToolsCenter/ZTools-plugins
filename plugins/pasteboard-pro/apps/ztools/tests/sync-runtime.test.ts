import { describe, expect, it } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import { PasteItemSchema, type PasteItem } from "@pasteboard-pro/core";

import {
  MAX_VAULT_INDEX_BYTES,
  MemorySyncQueue,
  VaultSyncError,
  createWebDavVaultClient,
  type WebDavRequest,
  type WebDavResponse,
  type WebDavTransport,
} from "../preload/sync";
import { encryptVaultIndex } from "../preload/sync-vault-objects";
import {
  syncZToolsVault,
  type SyncBlob,
  type SyncEntity,
  type SyncEntityRepository,
} from "../preload/sync-runtime";
import type { SyncedWindowPreferences } from "../preload/window-preferences";

class MemoryRepository implements SyncEntityRepository {
  private readonly blobs = new Map<string, SyncBlob>();

  constructor(private entities: SyncEntity[], blobs: readonly SyncBlob[] = []) {
    for (const blob of blobs) this.blobs.set(blob.id, structuredClone(blob));
  }

  async listEntities(): Promise<SyncEntity[]> {
    return structuredClone(this.entities);
  }

  async applyEntities(entities: readonly SyncEntity[]): Promise<void> {
    const keyOf = (entity: SyncEntity): string => {
      if ("deleted" in entity) return `${entity.entityType}\0${entity.id}`;
      if ("entityType" in entity) return `${entity.entityType}\0${entity.id}`;
      return `${"kind" in entity ? "paste_item" : "pinboard"}\0${entity.id}`;
    };
    const merged = new Map(
      this.entities.map((entity) => [keyOf(entity), structuredClone(entity)] as const),
    );
    for (const entity of entities) {
      merged.set(keyOf(entity), structuredClone(entity));
    }
    this.entities = [...merged.values()];
  }

  async readBlob(blobId: string): Promise<SyncBlob | undefined> {
    const blob = this.blobs.get(blobId);
    return blob === undefined ? undefined : structuredClone(blob);
  }

  async writeBlob(blob: SyncBlob): Promise<void> {
    this.blobs.set(blob.id, structuredClone(blob));
  }

  item(): PasteItem {
    const item = this.entities.find((entity) => "kind" in entity);
    if (item === undefined || !("kind" in item)) throw new Error("missing item");
    return structuredClone(item);
  }

  replaceItem(item: PasteItem): void {
    this.entities = [structuredClone(item)];
  }

  blob(blobId: string): SyncBlob | undefined {
    const blob = this.blobs.get(blobId);
    return blob === undefined ? undefined : structuredClone(blob);
  }

  preferences(): SyncedWindowPreferences | undefined {
    const value = this.entities.find(
      (entity): entity is SyncedWindowPreferences =>
        "entityType" in entity && entity.entityType === "window_preferences",
    );
    return value === undefined ? undefined : structuredClone(value);
  }
}

function webDavMemoryTransport(): WebDavTransport {
  const files = new Map<string, { body: Uint8Array; etag: string }>();
  const collections = new Set<string>();
  let revision = 0;
  return async (request: WebDavRequest): Promise<WebDavResponse> => {
    const path = new URL(request.url).pathname;
    if (request.method === "MKCOL") {
      if (collections.has(path)) {
        return { status: 405, headers: new Headers(), body: new Uint8Array() };
      }
      collections.add(path);
      return { status: 201, headers: new Headers(), body: new Uint8Array() };
    }
    const existing = files.get(path);
    if (request.method === "GET") {
      return {
        status: existing === undefined ? 404 : 200,
        headers: new Headers(existing === undefined ? {} : { etag: existing.etag }),
        body: existing?.body ?? new Uint8Array(),
      };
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
    revision += 1;
    const etag = `"${revision}"`;
    files.set(path, { body: new Uint8Array(request.body ?? []), etag });
    return { status: 204, headers: new Headers({ etag }), body: new Uint8Array() };
  };
}

describe("ZTools encrypted vault runtime", () => {
  it("round-trips records and preserves concurrent field edits across two hosts", async () => {
    const transport = webDavMemoryTransport();
    const client = () =>
      createWebDavVaultClient({
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "alice", password: "dav-secret" }),
        queue: new MemorySyncQueue(),
        transport,
      });
    const key = new Uint8Array(32).fill(1);
    const hostA = new MemoryRepository([PasteItemSchema.parse(historyFixture[0])]);
    const hostB = new MemoryRepository([]);

    await expect(
      syncZToolsVault({ client: client(), key, repository: hostA }),
    ).resolves.toMatchObject({ state: "success" });
    await expect(
      syncZToolsVault({ client: client(), key, repository: hostB }),
    ).resolves.toMatchObject({ state: "success" });
    expect(hostB.item()).toEqual(hostA.item());

    const a = hostA.item();
    hostA.replaceItem({
      ...a,
      title: "A title",
      updatedAt: "2026-07-16T12:00:00.000Z",
      fieldClocks: {
        ...a.fieldClocks,
        title: { wallMs: 2_000_000_000_000, counter: 0, deviceId: "host-a" },
      },
    });
    const b = hostB.item();
    hostB.replaceItem({
      ...b,
      ocrText: "B OCR",
      updatedAt: "2026-07-16T12:00:01.000Z",
      fieldClocks: {
        ...b.fieldClocks,
        ocrText: { wallMs: 2_000_000_000_001, counter: 0, deviceId: "host-b" },
      },
    });

    await syncZToolsVault({ client: client(), key, repository: hostA });
    await syncZToolsVault({ client: client(), key, repository: hostB });
    await syncZToolsVault({ client: client(), key, repository: hostA });

    expect(hostA.item()).toMatchObject({ title: "A title", ocrText: "B OCR" });
    expect(hostB.item()).toMatchObject({ title: "A title", ocrText: "B OCR" });
  });

  it("classifies a different vault key without overwriting the remote index", async () => {
    const memoryTransport = webDavMemoryTransport();
    let putCount = 0;
    const transport: WebDavTransport = async (request) => {
      if (request.method === "PUT") putCount += 1;
      return await memoryTransport(request);
    };
    const client = () =>
      createWebDavVaultClient({
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "alice", password: "dav-secret" }),
        queue: new MemorySyncQueue(),
        transport,
      });
    await syncZToolsVault({
      client: client(),
      key: new Uint8Array(32).fill(1),
      repository: new MemoryRepository([PasteItemSchema.parse(historyFixture[0])]),
    });
    const writesBeforeWrongKey = putCount;

    await expect(
      syncZToolsVault({
        client: client(),
        key: new Uint8Array(32).fill(2),
        repository: new MemoryRepository([]),
      }),
    ).resolves.toMatchObject({ state: "wrong_password" });
    expect(putCount).toBe(writesBeforeWrongKey);
  });

  it("round-trips encrypted blob bytes across hosts", async () => {
    const transport = webDavMemoryTransport();
    const client = () =>
      createWebDavVaultClient({
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "alice", password: "dav-secret" }),
        queue: new MemorySyncQueue(),
        transport,
      });
    const key = new Uint8Array(32).fill(3);
    const item = PasteItemSchema.parse(historyFixture[1]);
    const blob: SyncBlob = {
      id: item.payload.blobId!,
      mediaType: item.payload.mediaType!,
      bytes: new Uint8Array([0, 255, 4, 8, 15, 16, 23, 42]),
    };
    const hostA = new MemoryRepository([item], [blob]);
    const hostB = new MemoryRepository([]);

    await expect(
      syncZToolsVault({ client: client(), key, repository: hostA }),
    ).resolves.toMatchObject({ state: "success" });
    await expect(
      syncZToolsVault({ client: client(), key, repository: hostB }),
    ).resolves.toMatchObject({ state: "success" });

    expect(hostB.blob(blob.id)).toEqual(blob);
    expect(hostB.item()).toEqual(item);
  });

  it("round-trips local appearance preferences through the encrypted vault", async () => {
    const transport = webDavMemoryTransport();
    const client = () =>
      createWebDavVaultClient({
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "alice", password: "dav-secret" }),
        queue: new MemorySyncQueue(),
        transport,
      });
    const preferences: SyncedWindowPreferences = {
      id: "window",
      entityType: "window_preferences",
      settings: {
        dockEdge: "bottom",
        uiVersion: "modern",
        multiPasteMode: "batch",
        theme: {
          accentColor: "#345678",
          background: {
            type: "image",
            imageDataUrl: "data:image/png;base64,iVBORw==",
          },
        },
      },
      updatedAt: "2026-08-25T08:00:00.000Z",
      sourceDeviceId: "host-a",
      clock: { wallMs: 1_777_104_000_000, counter: 0, deviceId: "host-a" },
    };
    const hostA = new MemoryRepository([preferences]);
    const hostB = new MemoryRepository([]);

    await syncZToolsVault({ client: client(), key: new Uint8Array(32).fill(4), repository: hostA });
    await syncZToolsVault({ client: client(), key: new Uint8Array(32).fill(4), repository: hostB });

    expect(hostB.preferences()).toEqual(preferences);
  });

  it("performs 0 entity/blob GETs and 0 PUTs on a no-op sync round and never double-PUTs entities", async () => {
    const baseTransport = webDavMemoryTransport();
    const requests: Array<{ method: WebDavRequest["method"]; path: string }> = [];
    const transport: WebDavTransport = async (request) => {
      requests.push({ method: request.method, path: new URL(request.url).pathname });
      return await baseTransport(request);
    };
    const client = () =>
      createWebDavVaultClient({
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "alice", password: "dav-secret" }),
        queue: new MemorySyncQueue(),
        transport,
      });
    const key = new Uint8Array(32).fill(9);
    const textItem = PasteItemSchema.parse(historyFixture[0]);
    const imageItem = PasteItemSchema.parse(historyFixture[1]);
    const blob: SyncBlob = {
      id: imageItem.payload.blobId!,
      mediaType: imageItem.payload.mediaType!,
      bytes: new Uint8Array([10, 20, 30, 40]),
    };
    const hostA = new MemoryRepository([textItem, imageItem], [blob]);

    // Round 1: initial upload — each entity and blob MUST be PUT exactly once (+1 index.enc).
    await expect(
      syncZToolsVault({ client: client(), key, repository: hostA }),
    ).resolves.toMatchObject({ state: "success", uploadedObjects: 3 });
    const round1Puts = requests.filter((entry) => entry.method === "PUT");
    expect(round1Puts).toHaveLength(4); // 2 entities + 1 blob + 1 index.enc
    expect(new Set(round1Puts.map((entry) => entry.path)).size).toBe(4);

    // Round 2: no-op sync — 0 entity/blob GETs and 0 PUTs (only 1 GET index.enc).
    requests.length = 0;
    await expect(
      syncZToolsVault({ client: client(), key, repository: hostA }),
    ).resolves.toMatchObject({ state: "success", uploadedObjects: 0 });
    const entityGets = requests.filter(
      (entry) => entry.method === "GET" && !entry.path.endsWith("/index.enc"),
    );
    const allPuts = requests.filter((entry) => entry.method === "PUT");
    expect(entityGets).toEqual([]);
    expect(allPuts).toEqual([]);

    // Round 3: edit only 1 of 2 items — only the edited item is downloaded/uploaded.
    const hostB = new MemoryRepository([textItem, imageItem], [blob]);
    const editedText: PasteItem = {
      ...textItem,
      title: "Updated title",
      updatedAt: "2026-07-17T00:00:00.000Z",
      fieldClocks: {
        ...textItem.fieldClocks,
        title: { wallMs: 2_500_000_000_000, counter: 0, deviceId: "host-b" },
      },
    };
    await hostB.applyEntities([editedText]);
    requests.length = 0;
    await expect(
      syncZToolsVault({ client: client(), key, repository: hostB }),
    ).resolves.toMatchObject({ state: "success", uploadedObjects: 1 });
    // Unchanged image item and blob must NOT be fetched or re-uploaded.
    const round3ObjectGets = requests.filter(
      (entry) => entry.method === "GET" && !entry.path.endsWith("/index.enc"),
    );
    const round3Puts = requests.filter((entry) => entry.method === "PUT");
    expect(round3ObjectGets).toHaveLength(1);
    expect(round3ObjectGets[0]!.path).toContain(encodeURIComponent(textItem.id));
    expect(round3Puts).toHaveLength(2); // 1 updated entity + 1 index.enc
  });

  it("enforces the symmetric 16 MiB cap on index.enc uploads before PUT and preserves previous remote index", async () => {
    const key = new Uint8Array(32).fill(9);
    const thirteenMibJson = JSON.stringify({
      version: 1,
      objects: [{ padding: "x".repeat(13 * 1_024 * 1_024) }],
    });
    expect(() => encryptVaultIndex(thirteenMibJson, key)).toThrow(VaultSyncError);
    expect(() => encryptVaultIndex(thirteenMibJson, key)).toThrow(/16 MiB/);

    const previousBody = new TextEncoder().encode("previous-valid-index");
    let currentRemote = previousBody;
    const putUrls: string[] = [];
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: new MemorySyncQueue(),
      transport: async (request) => {
        if (request.method === "GET") {
          return { status: 200, headers: new Headers({ etag: '"etag-prev"' }), body: currentRemote };
        }
        if (request.method === "PUT") {
          putUrls.push(request.url);
          currentRemote = new Uint8Array(request.body ?? []);
        }
        return { status: 201, headers: new Headers({ etag: '"etag-next"' }), body: new Uint8Array() };
      },
    });

    const result = await client.syncEncryptedVault({
      objects: [],
      buildIndex: () => new Uint8Array(MAX_VAULT_INDEX_BYTES + 1),
    });

    expect(result.state).toBe("corrupted");
    expect(putUrls).toEqual([]);
    expect(currentRemote).toEqual(previousBody);
  });

  it("aborts cleanly on mid-download config switch without calling applyEntities or writeBlob", async () => {
    const baseTransport = webDavMemoryTransport();
    const key = new Uint8Array(32).fill(15);
    const textItem = PasteItemSchema.parse(historyFixture[0]);
    const imageItem = PasteItemSchema.parse(historyFixture[1]);
    const blob: SyncBlob = {
      id: imageItem.payload.blobId!,
      mediaType: imageItem.payload.mediaType!,
      bytes: new Uint8Array([7, 8, 9, 10]),
    };

    const seedClient = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "dav-secret" }),
      queue: new MemorySyncQueue(),
      transport: baseTransport,
    });
    await expect(
      syncZToolsVault({
        client: seedClient,
        key,
        repository: new MemoryRepository([textItem, imageItem], [blob]),
      }),
    ).resolves.toMatchObject({ state: "success" });

    // Case 1: Config switches during first remote entity download -> no second GET, no applyEntities, no writeBlob, no PUTs.
    let entityCurrent = true;
    const entityRequests: Array<{ method: WebDavRequest["method"]; path: string }> = [];
    const clientEntity = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "dav-secret" }),
      queue: new MemorySyncQueue(),
      transport: async (request) => {
        const pathname = new URL(request.url).pathname;
        entityRequests.push({ method: request.method, path: pathname });
        const result = await baseTransport(request);
        if (request.method === "GET" && !pathname.endsWith("/index.enc")) {
          entityCurrent = false;
        }
        return result;
      },
    });
    const hostEntity = new MemoryRepository([]);
    let entityApplyCalls = 0;
    let entityWriteBlobCalls = 0;
    const guardedEntityRepo: SyncEntityRepository = {
      listEntities: () => hostEntity.listEntities(),
      applyEntities: async (entities) => {
        entityApplyCalls += 1;
        await hostEntity.applyEntities(entities);
      },
      readBlob: (id) => hostEntity.readBlob(id),
      writeBlob: async (nextBlob) => {
        entityWriteBlobCalls += 1;
        await hostEntity.writeBlob(nextBlob);
      },
    };
    const entityResult = await syncZToolsVault({
      client: clientEntity,
      key,
      repository: guardedEntityRepo,
      shouldContinue: async () => entityCurrent,
    });
    expect(entityResult.state).toBe("partial");
    expect(
      entityRequests.filter(
        (entry) => entry.method === "GET" && !entry.path.endsWith("/index.enc"),
      ),
    ).toHaveLength(1);
    expect(entityRequests.filter((entry) => entry.method === "PUT")).toEqual([]);
    expect(entityApplyCalls).toBe(0);
    expect(entityWriteBlobCalls).toBe(0);
    expect(await hostEntity.listEntities()).toEqual([]);

    // Case 2: Config switches during remote blob download -> writeBlob is never called and local blobs remain untouched.
    let blobCurrent = true;
    const blobRequests: Array<{ method: WebDavRequest["method"]; path: string }> = [];
    const clientBlob = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "dav-secret" }),
      queue: new MemorySyncQueue(),
      transport: async (request) => {
        const pathname = new URL(request.url).pathname;
        blobRequests.push({ method: request.method, path: pathname });
        const result = await baseTransport(request);
        if (request.method === "GET" && pathname.includes("/blob/")) {
          blobCurrent = false;
        }
        return result;
      },
    });
    const hostBlob = new MemoryRepository([textItem, imageItem]);
    let blobWriteCalls = 0;
    const guardedBlobRepo: SyncEntityRepository = {
      listEntities: () => hostBlob.listEntities(),
      applyEntities: (entities) => hostBlob.applyEntities(entities),
      readBlob: (id) => hostBlob.readBlob(id),
      writeBlob: async (nextBlob) => {
        blobWriteCalls += 1;
        await hostBlob.writeBlob(nextBlob);
      },
    };
    const blobResult = await syncZToolsVault({
      client: clientBlob,
      key,
      repository: guardedBlobRepo,
      shouldContinue: async () => blobCurrent,
    });
    expect(blobResult.state).toBe("partial");
    expect(blobWriteCalls).toBe(0);
    expect(hostBlob.blob(blob.id)).toBeUndefined();
    expect(blobRequests.filter((entry) => entry.method === "PUT")).toEqual([]);
  });
});
