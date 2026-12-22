import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  canonicalVaultIndex,
  createVaultMetadata,
} from "@pasteboard-pro/sync-protocol";
import {
  deriveVaultKey,
  encryptObject,
} from "@pasteboard-pro/sync-protocol/node-crypto";

import type { ZToolsDocumentDatabase } from "../preload/clipboard-store";
import {
  isValidSyncBaseUrl,
  normalizeSyncBaseUrl,
} from "../preload/credential-account";
import type { KeychainSecretStore } from "../preload/keychain";
import {
  createWebDavVaultClient,
  type WebDavVaultClient,
} from "../preload/sync";
import { saveSyncConfiguration } from "../preload/sync-config";
import { runConfiguredVaultSync } from "../preload/sync-controller";
import {
  defaultSyncSettings,
  SyncConfigConflictError,
  ZToolsSyncStore,
} from "../preload/sync-store";

function createStrictRevDatabase(initialDocs: Record<string, Record<string, unknown>> = {}) {
  const docs = new Map<string, Record<string, unknown>>(
    Object.entries(initialDocs).map(([id, doc]) => [id, structuredClone(doc)]),
  );
  let revCounter = 0;
  let putHook:
    | ((doc: Record<string, unknown>, proceed: () => Promise<unknown>) => Promise<unknown>)
    | undefined;

  const basePut = async (doc: Record<string, unknown>): Promise<unknown> => {
    const id = String(doc._id);
    const existing = docs.get(id);
    if (existing !== undefined && doc._rev !== existing._rev) throw { status: 409 };
    revCounter += 1;
    const rev = `${revCounter}-rev`;
    docs.set(id, { ...structuredClone(doc), _rev: rev });
    return { ok: true, id, rev };
  };

  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(doc) {
      return putHook !== undefined ? await putHook(doc, () => basePut(doc)) : await basePut(doc);
    },
  };

  return {
    database,
    setPutHook: (hook: typeof putHook) => {
      putHook = hook;
    },
  };
}

function createMemoryKeychain() {
  const secrets = new Map<string, string>();
  const keychain: KeychainSecretStore = {
    async save(account, secret) { secrets.set(account, secret); },
    async load(account) { return secrets.get(account); },
    async delete(account) { secrets.delete(account); },
  };
  return { secrets, keychain };
}

const emptyVaultClient: WebDavVaultClient = {
  async readFile() { return undefined; },
  async putFileIfAbsent() { return "created"; },
  async syncEncryptedVault() { throw new Error("not used"); },
};

describe("Wave 1 Sync/WebDAV/Keychain security & integrity fixes", () => {
  it("P0 #1: blocks WebDAV password reuse on URL/username changes and disabled-state URL edits before any HTTP request", async () => {
    expect(normalizeSyncBaseUrl("https://DAV.EXAMPLE.COM:443/v1")).toBe("https://dav.example.com/v1/");
    expect(isValidSyncBaseUrl("http://insecure.example.com/v1/", false)).toBe(false);

    const { database } = createStrictRevDatabase();
    const store = new ZToolsSyncStore(database);
    const { secrets, keychain } = createMemoryKeychain();
    const salt = new Uint8Array(16).fill(5);
    const metadata = createVaultMetadata(salt);
    const keyA = await deriveVaultKey("sync-a", salt);
    const emptyIndex = encryptObject(
      keyA,
      { version: 1, objectType: "index", objectId: "main", revision: "r0" },
      JSON.parse(canonicalVaultIndex({ version: 1, objects: [] })) as unknown,
    );
    const remoteFiles = new Map<string, Uint8Array>([
      ["vault.json", new TextEncoder().encode(JSON.stringify(metadata))],
      ["index.enc", new TextEncoder().encode(canonicalJson(emptyIndex))],
    ]);
    const requested: Array<{ baseUrl: string; username: string; password: string }> = [];
    const clientFactory = (
      baseUrl: string,
      credentials: { username: string; password: string },
    ): WebDavVaultClient => {
      requested.push({ baseUrl, ...credentials });
      return {
        async readFile(filePath) {
          const body = remoteFiles.get(filePath);
          return body === undefined ? undefined : { body };
        },
        async putFileIfAbsent() { return "created"; },
        async syncEncryptedVault() { throw new Error("not used"); },
      };
    };

    const configured = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://server-a.example.com/PasteboardPro/v1/",
        username: "alice",
        webdavPassword: "secret-password-A",
        syncPassword: "sync-a",
      },
      { clientFactory },
    );
    requested.length = 0;

    // Direct URL or username change without password rejects before clientFactory.
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        { enabled: true, baseUrl: "https://evil-b.example.com/PasteboardPro/v1/", username: "alice" },
        { clientFactory },
      ),
    ).rejects.toThrow(/WebDAV/);
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        { enabled: true, baseUrl: "https://server-a.example.com/PasteboardPro/v1/", username: "bob" },
        { clientFactory },
      ),
    ).rejects.toThrow(/WebDAV/);
    expect(requested).toEqual([]);

    // Same normalized server + username reuses saved password cleanly.
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        {
          enabled: true,
          baseUrl: "https://SERVER-A.EXAMPLE.COM:443/PasteboardPro/v1",
          username: "alice",
          intervalMinutes: 30,
        },
        { clientFactory },
      ),
    ).resolves.toMatchObject({ enabled: true, intervalMinutes: 30 });
    expect(requested).toHaveLength(1);
    expect(requested[0]?.password).toBe("secret-password-A");
    requested.length = 0;

    // Direct putSettings disabled-URL tampering must NOT rebind Server A's credential to Server B.
    await store.putSettings({
      ...configured,
      enabled: false,
      baseUrl: "https://evil-b.example.com/PasteboardPro/v1/",
    });
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        { enabled: true, baseUrl: "https://evil-b.example.com/PasteboardPro/v1/", username: "alice" },
        { clientFactory },
      ),
    ).rejects.toThrow(/WebDAV/);
    expect(requested).toEqual([]);

    // Disabled-state saveSyncConfiguration URL change also unbinds and removes Server A's secret.
    await saveSyncConfiguration(store, keychain, {
      enabled: false,
      baseUrl: "https://evil-c.example.com/PasteboardPro/v1/",
      username: "alice",
    });
    expect([...secrets.values()]).not.toContain("secret-password-A");
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        { enabled: true, baseUrl: "https://evil-c.example.com/PasteboardPro/v1/", username: "alice" },
        { clientFactory },
      ),
    ).rejects.toThrow(/WebDAV/);
    expect(requested).toEqual([]);
  });

  it("P1 #2: rejects concurrent saveSyncConfiguration via CAS (including 409 retry) and cleans candidate creds only", async () => {
    const db = createStrictRevDatabase();
    const store = new ZToolsSyncStore(db.database);
    const { secrets, keychain } = createMemoryKeychain();
    const initial = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-initial.example.com/v1/",
        username: "init",
        webdavPassword: "init-password",
        syncPassword: "init-sync",
      },
      { randomBytes: () => new Uint8Array(16).fill(1), clientFactory: () => emptyVaultClient },
    );

    let releaseLoser!: () => void;
    const loserGate = new Promise<void>((resolve) => { releaseLoser = resolve; });
    let notifyLoserReady!: () => void;
    const loserReady = new Promise<void>((resolve) => { notifyLoserReady = resolve; });

    const loserSave = saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-loser.example.com/v1/",
        username: "loser",
        webdavPassword: "loser-password",
        syncPassword: "loser-sync",
      },
      {
        randomBytes: () => new Uint8Array(16).fill(2),
        clientFactory: () => ({
          async readFile() {
            notifyLoserReady();
            await loserGate;
            return undefined;
          },
          async putFileIfAbsent() { return "created"; },
          async syncEncryptedVault() { throw new Error("not used"); },
        }),
      },
    );
    await loserReady;

    const winner = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-winner.example.com/v1/",
        username: "winner",
        webdavPassword: "winner-password",
        syncPassword: "winner-sync",
      },
      { randomBytes: () => new Uint8Array(16).fill(3), clientFactory: () => emptyVaultClient },
    );

    releaseLoser();
    await expect(loserSave).rejects.toBeInstanceOf(SyncConfigConflictError);
    expect([...secrets.keys()].sort()).toEqual(
      [winner.vaultKeyAccount, winner.webdavCredentialAccount].sort(),
    );
    expect(secrets.get(winner.webdavCredentialAccount)).toBe("winner-password");
    expect(secrets.has(initial.webdavCredentialAccount)).toBe(false);

    // 409 conflict during DB put must re-read configVersion and throw SyncConfigConflictError.
    const snap = await store.getSettingsSnapshot();
    let injectedConflict = false;
    db.setPutHook(async (_doc, proceed) => {
      if (!injectedConflict) {
        injectedConflict = true;
        await proceed();
        throw { status: 409 };
      }
      return await proceed();
    });
    await expect(
      store.putSettings({ ...snap.settings, intervalMinutes: 15 }, snap.configVersion),
    ).rejects.toBeInstanceOf(SyncConfigConflictError);
    db.setPutHook(undefined);
  });

  it("P1 #3: scopes queue reads to configVersion and aborts obsolete sync mid-run without uploading to Server A", async () => {
    const { database } = createStrictRevDatabase();
    const store = new ZToolsSyncStore(database);
    const { keychain } = createMemoryKeychain();
    await keychain.save("webdav", "pw-a");
    await keychain.save("vault-key", Buffer.alloc(32, 7).toString("base64"));
    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const snapA = await store.getSettingsSnapshot();
    await store.enqueueObjects(
      [{ id: "obj-a", path: "objects/item/a/r1.enc", body: new Uint8Array([1, 2]) }],
      snapA.configVersion,
    );

    const serverAPuts: string[] = [];
    let notifyGetStarted!: () => void;
    const getStarted = new Promise<void>((resolve) => { notifyGetStarted = resolve; });
    let releaseGet!: () => void;
    const getGate = new Promise<void>((resolve) => { releaseGet = resolve; });

    const clientA = createWebDavVaultClient({
      baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
      credentials: async () => ({ username: "alice", password: "pw-a" }),
      queue: {
        enqueueObjects: (objs) => store.enqueueObjects(objs, snapA.configVersion),
        listObjects: () => store.listObjects(snapA.configVersion),
        getPendingObjects: () => store.getPendingObjects(snapA.configVersion),
        removeObjects: (paths) => store.removeObjects(paths, snapA.configVersion),
        setRetryRequired: (req) => store.setRetryRequired(req, snapA.configVersion),
        isRetryRequired: () => store.isRetryRequired(snapA.configVersion),
      },
      transport: async (request) => {
        if (request.method === "GET") {
          notifyGetStarted();
          await getGate;
          return { status: 404, headers: new Headers(), body: new Uint8Array() };
        }
        serverAPuts.push(new URL(request.url).pathname);
        return { status: 201, headers: new Headers({ etag: '"1"' }), body: new Uint8Array() };
      },
    });

    const inFlightA = runConfiguredVaultSync({
      store,
      keychain,
      repository: {
        async listEntities() { return []; },
        async applyEntities() {},
        async readBlob() { return undefined; },
        async writeBlob() {},
      },
      clientFactory: () => clientA,
    });
    await getStarted;

    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://dav-b.example.com/PasteboardPro/v1/",
      username: "bob",
      status: { state: "idle", pendingObjects: 0 },
    });
    const snapB = await store.getSettingsSnapshot();
    await store.enqueueObjects(
      [{ id: "obj-b", path: "objects/item/b/r1.enc", body: new Uint8Array([9, 9]) }],
      snapB.configVersion,
    );

    expect(await store.listObjects(snapA.configVersion)).toEqual([]);
    expect(await store.getPendingObjects(snapA.configVersion)).toEqual({
      current: false,
      objects: [],
    });

    releaseGet();
    const finalSettings = await inFlightA;
    expect(serverAPuts).toEqual([]);
    expect(finalSettings.baseUrl).toBe("https://dav-b.example.com/PasteboardPro/v1/");
    expect(await store.listObjects(snapB.configVersion)).toEqual([
      expect.objectContaining({ id: "obj-b" }),
    ]);
  });

  it("P1 #4: rejects invalid URLs when disabled and preserves _rev when recovering corrupted persisted docs", async () => {
    const { database } = createStrictRevDatabase({
      "pasteboard-pro:settings:sync": {
        _id: "pasteboard-pro:settings:sync",
        _rev: "9-corrupted",
        type: "pasteboard-pro-sync-state",
        configVersion: 4,
        settings: {
          ...defaultSyncSettings,
          enabled: false,
          baseUrl: "http://legacy-insecure.example.com/dav/",
        },
        queue: [],
        retryRequired: false,
      },
    });
    const store = new ZToolsSyncStore(database);
    const { keychain } = createMemoryKeychain();

    await expect(
      store.putSettings({
        ...defaultSyncSettings,
        enabled: false,
        baseUrl: "http://insecure.example.com/dav/",
      }),
    ).rejects.toThrow(/HTTPS/i);
    await expect(
      saveSyncConfiguration(store, keychain, {
        enabled: false,
        baseUrl: "not-a-valid-url",
        username: "",
      }),
    ).rejects.toThrow(/HTTPS/i);

    expect(await store.getSettings()).toEqual(defaultSyncSettings);
    await expect(
      store.putSettings({
        ...defaultSyncSettings,
        enabled: false,
        baseUrl: "https://valid.example.com/PasteboardPro/v1/",
        username: "alice",
      }),
    ).resolves.toBeUndefined();
    expect((await store.getSettings()).baseUrl).toBe("https://valid.example.com/PasteboardPro/v1/");
  });

  it("P0 runtime guard: runConfiguredVaultSync rejects mismatched or unbound webdavCredentialTarget without reading keychain or sending HTTP", async () => {
    const { database } = createStrictRevDatabase();
    const store = new ZToolsSyncStore(database);
    const secrets = new Map<string, string>([
      ["webdav", "secret-password-A"],
      ["vault-key", Buffer.alloc(32, 9).toString("base64")],
    ]);
    const keychainLoads: string[] = [];
    const keychain: KeychainSecretStore = {
      async save(account, secret) { secrets.set(account, secret); },
      async load(account) {
        keychainLoads.push(account);
        return secrets.get(account);
      },
      async delete(account) { secrets.delete(account); },
    };
    const repo = {
      async listEntities() { return []; },
      async applyEntities() {},
      async readBlob() { return undefined; },
      async writeBlob() {},
    };
    let clientFactoryCalls = 0;
    const clientFactory = (): WebDavVaultClient => {
      clientFactoryCalls += 1;
      throw new Error("HTTP client must not be constructed for mismatched target");
    };

    await store.putSettings({
      ...defaultSyncSettings,
      enabled: true,
      baseUrl: "https://server-a.example.com/PasteboardPro/v1/",
      username: "alice",
      status: { state: "idle", pendingObjects: 0 },
    });
    const configuredA = await store.getSettings();

    // Changing server URL A -> B via putSettings keeps target bound to A.
    await store.putSettings({
      ...configuredA,
      enabled: true,
      baseUrl: "https://evil-b.example.com/PasteboardPro/v1/",
      username: "alice",
    });
    const afterUrlChange = await runConfiguredVaultSync({
      store,
      keychain,
      repository: repo,
      clientFactory,
    });
    expect(afterUrlChange.status.state).toBe("auth_required");
    expect((await store.getSettings()).status.state).toBe("auth_required");
    expect(keychainLoads).toEqual([]);
    expect(clientFactoryCalls).toBe(0);

    // Changing username on server A or explicitly unbinding target also blocks before keychain/HTTP.
    await store.putSettings({ ...configuredA, username: "bob" });
    await expect(
      runConfiguredVaultSync({ store, keychain, repository: repo, clientFactory }),
    ).resolves.toMatchObject({ status: { state: "auth_required" } });
    await store.putSettings(configuredA, undefined, { webdavCredentialBound: false });
    await expect(
      runConfiguredVaultSync({ store, keychain, repository: repo, clientFactory }),
    ).resolves.toMatchObject({ status: { state: "auth_required" } });
    expect(keychainLoads).toEqual([]);
    expect(clientFactoryCalls).toBe(0);
  });
});
