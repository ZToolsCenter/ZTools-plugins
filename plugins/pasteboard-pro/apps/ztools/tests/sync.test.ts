import { describe, expect, it } from "vitest";

import {
  MemorySyncQueue,
  createWebDavVaultClient,
  readLimitedResponseBody,
  type WebDavRequest,
  type WebDavResponse,
  type WebDavTransport,
} from "../preload/sync";
import { ZToolsSyncStore, defaultSyncSettings } from "../preload/sync-store";
import type { ZToolsDocumentDatabase } from "../preload/clipboard-store";

function response(status: number, body = "", etag?: string): WebDavResponse {
  return {
    status,
    headers: new Headers(etag === undefined ? {} : { etag }),
    body: new TextEncoder().encode(body),
  };
}

describe("PasteboardPro WebDAV sync", () => {
  it("stops reading an undeclared oversized response as soon as it crosses the limit", async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
      },
      cancel() {
        cancelled = true;
      },
    }));

    await expect(readLimitedResponseBody(response, 4)).rejects.toThrow(/141 MiB/);
    expect(cancelled).toBe(true);
  });

  it("requires HTTPS and never accepts credentials embedded in the URL", () => {
    expect(() =>
      createWebDavVaultClient({
        baseUrl: "http://dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "u", password: "p" }),
        transport: async () => response(200),
        queue: new MemorySyncQueue(),
      }),
    ).toThrow(/HTTPS/i);
    expect(() =>
      createWebDavVaultClient({
        baseUrl: "https://u:p@dav.example.com/PasteboardPro/v1/",
        credentials: async () => ({ username: "u", password: "p" }),
        transport: async () => response(200),
        queue: new MemorySyncQueue(),
      }),
    ).toThrow(/credentials/i);
  });

  it("re-pulls, merges, and retries three 412 conflicts before succeeding", async () => {
    const requests: WebDavRequest[] = [];
    let putCount = 0;
    const transport: WebDavTransport = async (request) => {
      requests.push(request);
      if (request.method === "GET") {
        return response(200, `remote-${putCount}`, `\"etag-${putCount}\"`);
      }
      putCount += 1;
      return putCount <= 3 ? response(412) : response(204, "", '"etag-final"');
    };
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/root/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      transport,
      queue: new MemorySyncQueue(),
    });

    const result = await client.syncEncryptedVault({
      objects: [],
      buildIndex: async (remote) =>
        new TextEncoder().encode(
          `${remote === undefined ? "empty" : new TextDecoder().decode(remote)}+local`,
        ),
    });

    expect(result).toMatchObject({ state: "success", retries: 3 });
    const puts = requests.filter((request) => request.method === "PUT");
    expect(puts).toHaveLength(4);
    expect(puts.map((request) => request.headers["if-match"])).toEqual([
      '"etag-0"',
      '"etag-1"',
      '"etag-2"',
      '"etag-3"',
    ]);
    expect(puts[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from("alice:secret").toString("base64")}`,
    );
  });

  it("queues encrypted immutable objects when the network is offline", async () => {
    const queue = new MemorySyncQueue();
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      transport: async () => {
        throw new TypeError("fetch failed");
      },
      queue,
    });

    const result = await client.syncEncryptedVault({
      objects: [
        {
          id: "item-1",
          path: "objects/item/item-1/rev-1.enc",
          body: new Uint8Array([1, 2, 3]),
        },
        {
          id: "item-2",
          path: "objects/item/item-2/rev-1.enc",
          body: new Uint8Array([4, 5, 6]),
        },
      ],
      buildIndex: async () => new Uint8Array([7]),
    });

    expect(result).toMatchObject({ state: "offline", pendingObjects: 2 });
    expect(await queue.listObjects()).toEqual([
      expect.objectContaining({ id: "item-1", bodyBase64: "AQID" }),
      expect.objectContaining({ id: "item-2", bodyBase64: "BAUG" }),
    ]);
    expect(JSON.stringify(await queue.listObjects())).not.toContain("secret");
  });

  it("reads public metadata and resolves create races inside the configured vault", async () => {
    const requests: WebDavRequest[] = [];
    let exists = false;
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/root/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: new MemorySyncQueue(),
      transport: async (request) => {
        requests.push(request);
        if (request.method === "GET") {
          return exists ? response(200, "metadata", '"vault"') : response(404);
        }
        exists = true;
        return response(412);
      },
    });

    await expect(client.readFile("vault.json")).resolves.toBeUndefined();
    await expect(
      client.putFileIfAbsent(
        "vault.json",
        new TextEncoder().encode("metadata"),
        "application/json",
      ),
    ).resolves.toBe("exists");
    await expect(client.readFile("vault.json")).resolves.toMatchObject({
      etag: '"vault"',
    });
    expect(
      requests.every((request) =>
        request.url.startsWith(
          "https://dav.example.com/root/PasteboardPro/v1/",
        ),
      ),
    ).toBe(true);
  });

  it("persists only non-secret sync settings and encrypted queued bytes", async () => {
    let document: Record<string, unknown> | undefined;
    const database: ZToolsDocumentDatabase = {
      async get() {
        if (document === undefined) throw { status: 404 };
        return structuredClone(document);
      },
      async put(next) {
        document = { ...structuredClone(next), _rev: "1-test" };
        return { ok: true };
      },
    };
    const store = new ZToolsSyncStore(database);
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    await store.enqueueObjects([
      { id: "item-1", path: "objects/item/item-1/rev.enc", body: new Uint8Array([1]) },
    ]);

    expect(await store.getSettings()).toMatchObject({ enabled: true, username: "alice", intervalMinutes: 60 });
    expect(await store.listObjects()).toEqual([
      expect.objectContaining({ id: "item-1", bodyBase64: "AQ==" }),
    ]);
    expect(JSON.stringify(document)).not.toMatch(/password|super-secret|syncPassword/i);
  });

  it("falls back to default 60 minutes interval for legacy sync documents", async () => {
    const database: ZToolsDocumentDatabase = {
      async get() {
        return {
          _id: "pasteboard-pro:settings:sync",
          type: "pasteboard-pro-sync-state",
          settings: {
            enabled: true,
            baseUrl: "https://dav.example.com/PasteboardPro/v1/",
            username: "bob",
            webdavCredentialAccount: "webdav",
            vaultKeyAccount: "vault-key",
            status: { state: "idle", pendingObjects: 0 },
          },
          queue: [],
          retryRequired: false,
        };
      },
      async put() { return { ok: true }; },
    };
    const store = new ZToolsSyncStore(database);
    const settings = await store.getSettings();
    expect(settings.intervalMinutes).toBe(60);
  });

  it("recursively creates missing parent collections via MKCOL with caching and in-flight deduplication", async () => {
    const collections = new Set<string>(["/PasteboardPro/v1/"]);
    const files = new Map<string, Uint8Array>();
    const mkcolPaths: string[] = [];

    const transport: WebDavTransport = async (request) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === "MKCOL") {
        mkcolPaths.push(pathname);
        // Yield a microtask so concurrent calls overlap in flight.
        await Promise.resolve();
        const normalized = pathname.endsWith("/") ? pathname : `${pathname}/`;
        if (collections.has(normalized)) return response(405);
        const parent = normalized.slice(0, normalized.slice(0, -1).lastIndexOf("/") + 1);
        if (!collections.has(parent)) return response(409);
        collections.add(normalized);
        return response(201);
      }
      if (request.method === "PUT") {
        const parent = pathname.slice(0, pathname.lastIndexOf("/") + 1);
        if (!collections.has(parent)) return response(409);
        files.set(pathname, new Uint8Array(request.body ?? []));
        return response(201, "", '"etag-1"');
      }
      return response(404);
    };

    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      transport,
      queue: new MemorySyncQueue(),
    });

    // Two concurrent uploads sharing the exact same parent directories.
    await Promise.all([
      client.putFileIfAbsent("objects/item/item-1/rev-a.enc", new Uint8Array([1])),
      client.putFileIfAbsent("objects/item/item-1/rev-b.enc", new Uint8Array([2])),
    ]);
    // Subsequent upload in a sibling item directory should reuse cached objects/ and objects/item/.
    await client.putFileIfAbsent("objects/item/item-2/rev-a.enc", new Uint8Array([3]));

    expect(mkcolPaths).toEqual([
      "/PasteboardPro/v1/objects/",
      "/PasteboardPro/v1/objects/item/",
      "/PasteboardPro/v1/objects/item/item-1/",
      "/PasteboardPro/v1/objects/item/item-2/",
    ]);
    expect(files.size).toBe(3);
  });

  it("creates missing vault root on 409 and accepts 200/201/405 MKCOL statuses", async () => {
    const collections = new Set<string>(["/"]);
    const mkcolStatuses = [200, 405];
    const mkcolCalls: string[] = [];
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: new MemorySyncQueue(),
      transport: async (request) => {
        const pathname = new URL(request.url).pathname;
        if (request.method === "MKCOL") {
          mkcolCalls.push(pathname);
          collections.add(pathname);
          return response(mkcolStatuses.shift() ?? 201);
        }
        if (request.method === "PUT") {
          const parent = pathname.slice(0, pathname.lastIndexOf("/") + 1);
          if (!collections.has(parent)) return response(409);
          return response(201);
        }
        return response(404);
      },
    });

    await expect(
      client.putFileIfAbsent("vault.json", new TextEncoder().encode("{}"), "application/json"),
    ).resolves.toBe("created");
    await expect(
      client.putFileIfAbsent("objects/item/id/r.enc", new Uint8Array([9])),
    ).resolves.toBe("created");
    expect(mkcolCalls[0]).toBe("/PasteboardPro/");
  });

  it("batches queue removal acks instead of rewriting persistent queue after every object", async () => {
    const baseQueue = new MemorySyncQueue();
    let removeCalls = 0;
    const queue = {
      enqueueObjects: (objects: Parameters<MemorySyncQueue["enqueueObjects"]>[0]) =>
        baseQueue.enqueueObjects(objects),
      listObjects: () => baseQueue.listObjects(),
      removeObjects: async (paths: readonly string[]) => {
        removeCalls += 1;
        await baseQueue.removeObjects(paths);
      },
      setRetryRequired: (required: boolean) => baseQueue.setRetryRequired(required),
      isRetryRequired: () => baseQueue.isRetryRequired(),
    };
    await queue.enqueueObjects([
      { id: "1", path: "objects/item/1/r1.enc", body: new Uint8Array([1]) },
      { id: "2", path: "objects/item/2/r1.enc", body: new Uint8Array([2]) },
      { id: "3", path: "objects/item/3/r1.enc", body: new Uint8Array([3]) },
      { id: "4", path: "objects/item/4/r1.enc", body: new Uint8Array([4]) },
    ]);

    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue,
      transport: async (request) => {
        if (request.method === "GET") return response(404);
        if (request.method === "MKCOL") return response(201);
        return response(201, "", '"etag-1"');
      },
    });

    const result = await client.syncEncryptedVault({
      objects: [],
      buildIndex: async () => new Uint8Array([1, 2]),
    });
    expect(result).toMatchObject({ state: "success", uploadedObjects: 4, pendingObjects: 0 });
    expect(removeCalls).toBe(1);
    expect(await queue.listObjects()).toEqual([]);
  });

  it("uses lightweight isConfigVersionCurrent without reading or cloning the queue per object", async () => {
    let queuePropertyReads = 0;
    const rawDoc: Record<string, unknown> = {
      _id: "pasteboard-pro:settings:sync",
      _rev: "3-rev",
      type: "pasteboard-pro-sync-state",
      configVersion: 3,
      settings: {
        ...defaultSyncSettings,
        enabled: true,
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        username: "alice",
        status: { state: "idle", pendingObjects: 2 },
      },
      retryRequired: false,
    };
    Object.defineProperty(rawDoc, "queue", {
      enumerable: true,
      get() {
        queuePropertyReads += 1;
        return [
          { id: "q1", path: "objects/item/1/r1.enc", bodyBase64: "AQ==", queuedAt: "2026-07-16T00:00:00Z" },
        ];
      },
    });
    const store = new ZToolsSyncStore({
      async get() { return rawDoc; },
      async put() { return { ok: true }; },
    });

    await expect(store.isConfigVersionCurrent(3)).resolves.toBe(true);
    await expect(store.isConfigVersionCurrent(2)).resolves.toBe(false);
    expect(queuePropertyReads).toBe(0);

    const baseQueue = new MemorySyncQueue();
    let getPendingCalls = 0;
    let isCurrentCalls = 0;
    const client = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: {
        enqueueObjects: (objs) => baseQueue.enqueueObjects(objs),
        listObjects: () => baseQueue.listObjects(),
        getPendingObjects: async () => {
          getPendingCalls += 1;
          return { current: true, objects: await baseQueue.listObjects() };
        },
        isCurrent: async () => {
          isCurrentCalls += 1;
          return true;
        },
        removeObjects: (paths) => baseQueue.removeObjects(paths),
        setRetryRequired: (req) => baseQueue.setRetryRequired(req),
        isRetryRequired: () => baseQueue.isRetryRequired(),
      },
      transport: async (request) => {
        if (request.method === "GET") return response(404);
        if (request.method === "MKCOL") return response(201);
        return response(201, "", '"etag-1"');
      },
    });

    const result = await client.syncEncryptedVault({
      objects: [
        { id: "1", path: "objects/item/1/r1.enc", body: new Uint8Array([1]) },
        { id: "2", path: "objects/item/2/r1.enc", body: new Uint8Array([2]) },
        { id: "3", path: "objects/item/3/r1.enc", body: new Uint8Array([3]) },
        { id: "4", path: "objects/item/4/r1.enc", body: new Uint8Array([4]) },
      ],
      buildIndex: async () => new Uint8Array([9]),
    });
    expect(result).toMatchObject({ state: "success", uploadedObjects: 4 });
    expect(getPendingCalls).toBe(1);
    expect(isCurrentCalls).toBeGreaterThanOrEqual(4);
  });

  it("enforces shouldContinue at HTTP retry and MKCOL parent-recovery boundaries", async () => {
    // 1) 5xx retry in uploadImmutable must stop before issuing attempt #2.
    let active5xx = true;
    const requests5xx: string[] = [];
    const queue5xx = new MemorySyncQueue();
    const client5xx = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: queue5xx,
      shouldContinue: async () => active5xx,
      transport: async (request) => {
        requests5xx.push(`${request.method} ${new URL(request.url).pathname}`);
        if (request.method === "GET") return response(404);
        if (request.method === "MKCOL") return response(201);
        active5xx = false;
        return response(503);
      },
    });
    const res5xx = await client5xx.syncEncryptedVault({
      objects: [{ id: "obj-1", path: "objects/item/1/r1.enc", body: new Uint8Array([1]) }],
      buildIndex: async () => new Uint8Array([2]),
    });
    expect(res5xx.state).toBe("partial");
    expect(requests5xx.filter((entry) => entry.startsWith("PUT "))).toHaveLength(1);
    expect(await queue5xx.listObjects()).toEqual([]);

    // 2) 409/404 MKCOL parent-recovery must abort before issuing recovery MKCOLs or retry PUT.
    let active409 = true;
    const requests409: string[] = [];
    const client409 = createWebDavVaultClient({
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "secret" }),
      queue: new MemorySyncQueue(),
      shouldContinue: async () => active409,
      transport: async (request) => {
        const label = `${request.method} ${new URL(request.url).pathname}`;
        requests409.push(label);
        if (request.method === "GET") return response(404);
        if (request.method === "MKCOL") {
          if (requests409.filter((entry) => entry.startsWith("PUT ")).length > 0) {
            active409 = false;
          }
          return response(201);
        }
        return response(409);
      },
    });
    const res409 = await client409.syncEncryptedVault({
      objects: [{ id: "obj-2", path: "objects/item/2/r1.enc", body: new Uint8Array([3]) }],
      buildIndex: async () => new Uint8Array([4]),
    });
    expect(res409.state).toBe("partial");
    // Only the initial PUT happened; after the first recovery MKCOL flipped active409=false,
    // remaining recovery MKCOLs and the retry PUT were all aborted.
    expect(requests409.filter((entry) => entry.startsWith("PUT "))).toHaveLength(1);
    expect(requests409.filter((entry) => entry.startsWith("MKCOL "))).toHaveLength(4);
  });
});
