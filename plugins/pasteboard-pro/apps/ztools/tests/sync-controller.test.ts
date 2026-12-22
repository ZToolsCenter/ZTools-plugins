import { describe, expect, it } from "vitest";

import type { ZToolsDocumentDatabase } from "../preload/clipboard-store";
import type { KeychainSecretStore } from "../preload/keychain";
import type { WebDavVaultClient } from "../preload/sync";
import { runConfiguredVaultSync } from "../preload/sync-controller";
import type { SyncEntityRepository } from "../preload/sync-runtime";
import { defaultSyncSettings, ZToolsSyncStore } from "../preload/sync-store";

function stateDatabase(): ZToolsDocumentDatabase {
  let document: Record<string, unknown> | undefined;
  return {
    async get() { if (document === undefined) throw { status: 404 }; return structuredClone(document); },
    async put(next) { document = { ...structuredClone(next), _rev: "1-test" }; return { ok: true }; },
  };
}

const repository: SyncEntityRepository = {
  async listEntities() { return []; },
  async applyEntities() {},
  async readBlob() { return undefined; },
  async writeBlob() {},
};

describe("configured vault sync controller", () => {
  it("reports missing Keychain material without attempting network access", async () => {
    const store = new ZToolsSyncStore(stateDatabase());
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const keychain: KeychainSecretStore = {
      async save() {}, async load() { return undefined; }, async delete() {},
    };

    await expect(
      runConfiguredVaultSync({ store, keychain, repository }),
    ).resolves.toMatchObject({ status: { state: "auth_required" } });
  });

  it("persists successful completion time from the real runtime result", async () => {
    const store = new ZToolsSyncStore(stateDatabase());
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const keychain: KeychainSecretStore = {
      async save() {},
      async load(account) {
        return account === "webdav"
          ? "dav-secret"
          : Buffer.alloc(32, 1).toString("base64");
      },
      async delete() {},
    };
    const client: WebDavVaultClient = {
      async readFile() { return undefined; },
      async putFileIfAbsent() { return "created"; },
      async syncEncryptedVault() {
        return { state: "success", uploadedObjects: 0, pendingObjects: 0, retries: 0, failedObjectIds: [] };
      },
    };

    await expect(
      runConfiguredVaultSync({
        store,
        keychain,
        repository,
        clientFactory: () => client,
        now: () => Date.parse("2026-07-16T14:00:00Z"),
      }),
    ).resolves.toMatchObject({
      status: { state: "success", lastSyncedAt: "2026-07-16T14:00:00.000Z" },
    });
  });

  it("discards stale completion writeback if sync is disabled mid-flight", async () => {
    const store = new ZToolsSyncStore(stateDatabase());
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const keychain: KeychainSecretStore = {
      async save() {},
      async load(account) {
        return account === "webdav"
          ? "dav-secret"
          : Buffer.alloc(32, 1).toString("base64");
      },
      async delete() {},
    };
    let resolveSync!: () => void;
    const syncStarted = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });
    let releaseSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });

    const client: WebDavVaultClient = {
      async readFile() { return undefined; },
      async putFileIfAbsent() { return "created"; },
      async syncEncryptedVault() {
        resolveSync();
        await syncGate;
        return { state: "success", uploadedObjects: 1, pendingObjects: 0, retries: 0, failedObjectIds: [] };
      },
    };

    const inFlight = runConfiguredVaultSync({
      store,
      keychain,
      repository,
      clientFactory: () => client,
      now: () => Date.parse("2026-07-16T14:00:00Z"),
    });
    await syncStarted;

    // User disables sync while the network sync is still in flight.
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: false,
      baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "disabled", pendingObjects: 0 },
    });

    releaseSync();
    const returned = await inFlight;
    const persisted = await store.getSettings();

    expect(returned.enabled).toBe(false);
    expect(returned.status.state).toBe("disabled");
    expect(persisted.enabled).toBe(false);
    expect(persisted.status.state).toBe("disabled");
    expect(persisted.status.lastSyncedAt).toBeUndefined();
  });

  it("discards stale failure writeback and server mismatch when config changes mid-flight", async () => {
    const store = new ZToolsSyncStore(stateDatabase());
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const keychain: KeychainSecretStore = {
      async save() {},
      async load(account) {
        return account === "webdav"
          ? "dav-secret"
          : Buffer.alloc(32, 1).toString("base64");
      },
      async delete() {},
    };
    let notifyStarted!: () => void;
    const syncStarted = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    let failSync!: (reason: Error) => void;
    const syncGate = new Promise<never>((_resolve, reject) => {
      failSync = reject;
    });

    const client: WebDavVaultClient = {
      async readFile() { return undefined; },
      async putFileIfAbsent() { return "created"; },
      async syncEncryptedVault() {
        notifyStarted();
        return await syncGate;
      },
    };

    const inFlight = runConfiguredVaultSync({
      store,
      keychain,
      repository,
      clientFactory: () => client,
    });
    await syncStarted;

    // User switches to a different WebDAV server while the old run is in flight.
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav-b.example.com/PasteboardPro/v1/",
      username: "bob",
      status: { state: "idle", pendingObjects: 0 },
    });

    failSync(new Error("old server timed out"));
    const returned = await inFlight;
    const persisted = await store.getSettings();

    expect(returned.baseUrl).toBe("https://dav-b.example.com/PasteboardPro/v1/");
    expect(returned.username).toBe("bob");
    expect(returned.status.state).toBe("idle");
    expect(persisted.baseUrl).toBe("https://dav-b.example.com/PasteboardPro/v1/");
    expect(persisted.username).toBe("bob");
    expect(persisted.status.state).toBe("idle");
  });
});
