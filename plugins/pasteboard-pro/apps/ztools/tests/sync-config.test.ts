import { describe, expect, it } from "vitest";

import type { ZToolsDocumentDatabase } from "../preload/clipboard-store";
import type { KeychainSecretStore } from "../preload/keychain";
import { saveSyncConfiguration } from "../preload/sync-config";
import type { WebDavVaultClient } from "../preload/sync";
import {
  canonicalJson,
  canonicalVaultIndex,
  createVaultMetadata,
} from "@pasteboard-pro/sync-protocol";
import {
  deriveVaultKey,
  encryptObject,
} from "@pasteboard-pro/sync-protocol/node-crypto";
import { ZToolsSyncStore } from "../preload/sync-store";

describe("sync configuration", () => {
  it("derives the vault key and persists both secrets only in Keychain", async () => {
    let document: Record<string, unknown> | undefined;
    const secrets = new Map<string, string>();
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
    const keychain: KeychainSecretStore = {
      async save(account, secret) { secrets.set(account, secret); },
      async load(account) { return secrets.get(account); },
      async delete(account) { secrets.delete(account); },
    };
    const settings = await saveSyncConfiguration(
      new ZToolsSyncStore(database),
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        username: "alice",
        webdavPassword: "dav-secret",
        syncPassword: "sync-secret",
      },
      {
        randomBytes: () => new Uint8Array(16).fill(7),
        clientFactory: () =>
          ({
            async readFile() { return undefined; },
            async putFileIfAbsent() { return "created"; },
            async syncEncryptedVault() { throw new Error("not used"); },
          }) satisfies WebDavVaultClient,
      },
    );

    expect(settings.webdavCredentialAccount).toMatch(/^webdav:v\d+-[0-9a-f]{8}$/u);
    expect(settings.vaultKeyAccount).toMatch(/^vault-key:v\d+-[0-9a-f]{8}$/u);
    expect(secrets.get(settings.webdavCredentialAccount)).toBe("dav-secret");
    expect(Buffer.from(secrets.get(settings.vaultKeyAccount)!, "base64")).toHaveLength(32);
    expect(settings.vaultSaltHex).toBe("07070707070707070707070707070707");
    expect(JSON.stringify(document)).not.toMatch(/dav-secret|sync-secret/);
  });

  it("uses the existing remote vault salt instead of creating a device-local salt", async () => {
    let document: Record<string, unknown> | undefined;
    const secrets = new Map<string, string>();
    const database: ZToolsDocumentDatabase = {
      async get() { if (document === undefined) throw { status: 404 }; return document; },
      async put(next) { document = next; return { ok: true }; },
    };
    const keychain: KeychainSecretStore = {
      async save(account, secret) { secrets.set(account, secret); },
      async load(account) { return secrets.get(account); },
      async delete(account) { secrets.delete(account); },
    };
    const remoteMetadata = new TextEncoder().encode(
      JSON.stringify({
        version: 1,
        kdf: { name: "scrypt", salt: "CQkJCQkJCQkJCQkJCQkJCQ==", N: 32768, r: 8, p: 1, keyLength: 32 },
        cipher: { name: "AES-256-GCM", nonceLength: 12, tagLength: 16 },
      }),
    );
    const client: WebDavVaultClient = {
      async readFile(path) {
        return path === "vault.json" ? { body: remoteMetadata } : undefined;
      },
      async putFileIfAbsent() { throw new Error("must not create"); },
      async syncEncryptedVault() { throw new Error("not used"); },
    };

    const settings = await saveSyncConfiguration(
      new ZToolsSyncStore(database),
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav.example.com/PasteboardPro/v1/",
        username: "alice",
        webdavPassword: "dav-secret",
        syncPassword: "sync-secret",
      },
      { clientFactory: () => client },
    );
    expect(settings.vaultSaltHex).toBe("09090909090909090909090909090909");
  });

  it("keeps the previous Keychain key when a candidate password cannot decrypt the remote index", async () => {
    const db = stateDatabaseForConfig();
    const salt = new Uint8Array(16).fill(3);
    const metadata = createVaultMetadata(salt);
    const oldKey = await deriveVaultKey("correct password", salt);
    const index = JSON.parse(canonicalVaultIndex({ version: 1, objects: [] })) as unknown;
    const envelope = encryptObject(
      oldKey,
      { version: 1, objectType: "index", objectId: "main", revision: "r-existing" },
      index,
    );
    const files = new Map([
      ["vault.json", new TextEncoder().encode(JSON.stringify(metadata))],
      ["index.enc", new TextEncoder().encode(canonicalJson(envelope))],
    ]);
    const secrets = new Map([
      ["webdav", "old-dav-secret"],
      ["vault-key", Buffer.from(oldKey).toString("base64")],
    ]);
    const keychain: KeychainSecretStore = {
      async save(account, secret) { secrets.set(account, secret); },
      async load(account) { return secrets.get(account); },
      async delete(account) { secrets.delete(account); },
    };
    const client: WebDavVaultClient = {
      async readFile(path) {
        const body = files.get(path);
        return body === undefined ? undefined : { body };
      },
      async putFileIfAbsent() { return "exists"; },
      async syncEncryptedVault() { throw new Error("not used"); },
    };
    const previousKey = secrets.get("vault-key");

    await expect(
      saveSyncConfiguration(
        new ZToolsSyncStore(db),
        keychain,
        {
          enabled: true,
          baseUrl: "https://dav.example.com/PasteboardPro/v1/",
          username: "alice",
          webdavPassword: "new-dav-secret",
          syncPassword: "wrong password",
        },
        { clientFactory: () => client },
      ),
    ).rejects.toThrow(/未被替换/);
    expect(secrets.get("vault-key")).toBe(previousKey);
    expect(secrets.get("webdav")).toBe("old-dav-secret");
  });

  it("defaults to 60 minutes sync interval when unspecified", async () => {
    const db = stateDatabaseForConfig();
    const keychain: KeychainSecretStore = {
      async save() {},
      async load() { return undefined; },
      async delete() {},
    };
    const store = new ZToolsSyncStore(db);
    const settings = await saveSyncConfiguration(store, keychain, {
      enabled: false,
      baseUrl: "",
      username: "",
    });
    expect(settings.intervalMinutes).toBe(60);
    expect((await store.getSettings()).intervalMinutes).toBe(60);
  });

  it("persists custom backup interval minutes", async () => {
    const db = stateDatabaseForConfig();
    const keychain: KeychainSecretStore = {
      async save() {},
      async load() { return undefined; },
      async delete() {},
    };
    const store = new ZToolsSyncStore(db);
    const settings = await saveSyncConfiguration(store, keychain, {
      enabled: false,
      baseUrl: "",
      username: "",
      intervalMinutes: 120,
    });
    expect(settings.intervalMinutes).toBe(120);
    expect((await store.getSettings()).intervalMinutes).toBe(120);
  });

  it("stages new credentials under versioned accounts and deletes old ones only after commit", async () => {
    const db = stateDatabaseForConfig();
    const store = new ZToolsSyncStore(db);
    const secrets = new Map<string, string>();
    const keychain: KeychainSecretStore = {
      async save(account, secret) { secrets.set(account, secret); },
      async load(account) { return secrets.get(account); },
      async delete(account) { secrets.delete(account); },
    };
    const emptyClient: WebDavVaultClient = {
      async readFile() { return undefined; },
      async putFileIfAbsent() { return "created"; },
      async syncEncryptedVault() { throw new Error("not used"); },
    };

    const first = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-a.example.com/PasteboardPro/v1/",
        username: "alice",
        webdavPassword: "dav-a-password",
        syncPassword: "sync-a-password",
      },
      { randomBytes: () => new Uint8Array(16).fill(1), clientFactory: () => emptyClient },
    );
    const second = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-b.example.com/PasteboardPro/v1/",
        username: "bob",
        webdavPassword: "dav-b-password",
        syncPassword: "sync-b-password",
      },
      { randomBytes: () => new Uint8Array(16).fill(2), clientFactory: () => emptyClient },
    );

    expect(second.webdavCredentialAccount).not.toBe(first.webdavCredentialAccount);
    expect(second.vaultKeyAccount).not.toBe(first.vaultKeyAccount);
    expect(secrets.get(second.webdavCredentialAccount)).toBe("dav-b-password");
    expect(Buffer.from(secrets.get(second.vaultKeyAccount)!, "base64")).toHaveLength(32);
    expect(secrets.has(first.webdavCredentialAccount)).toBe(false);
    expect(secrets.has(first.vaultKeyAccount)).toBe(false);
  });

  it("rolls back staged candidate credentials and keeps old Vault intact when Keychain or DB commit fails", async () => {
    const db = stateDatabaseForConfig();
    const store = new ZToolsSyncStore(db);
    const secrets = new Map<string, string>();
    let failNextVaultKeySave = false;
    const keychain: KeychainSecretStore = {
      async save(account, secret) {
        if (failNextVaultKeySave && account.startsWith("vault-key:")) {
          failNextVaultKeySave = false;
          throw new Error("keychain write rejected");
        }
        secrets.set(account, secret);
      },
      async load(account) { return secrets.get(account); },
      async delete(account) { secrets.delete(account); },
    };
    const emptyClient: WebDavVaultClient = {
      async readFile() { return undefined; },
      async putFileIfAbsent() { return "created"; },
      async syncEncryptedVault() { throw new Error("not used"); },
    };

    const initial = await saveSyncConfiguration(
      store,
      keychain,
      {
        enabled: true,
        baseUrl: "https://dav-old.example.com/PasteboardPro/v1/",
        username: "alice",
        webdavPassword: "old-dav-password",
        syncPassword: "old-sync-password",
      },
      { randomBytes: () => new Uint8Array(16).fill(4), clientFactory: () => emptyClient },
    );
    const oldKey = secrets.get(initial.vaultKeyAccount);

    // Failure during second Keychain write must clean up staged WebDAV secret.
    failNextVaultKeySave = true;
    await expect(
      saveSyncConfiguration(
        store,
        keychain,
        {
          enabled: true,
          baseUrl: "https://dav-new.example.com/PasteboardPro/v1/",
          username: "bob",
          webdavPassword: "new-dav-password",
          syncPassword: "new-sync-password",
        },
        { randomBytes: () => new Uint8Array(16).fill(5), clientFactory: () => emptyClient },
      ),
    ).rejects.toThrow("keychain write rejected");

    expect([...secrets.keys()].sort()).toEqual(
      [initial.vaultKeyAccount, initial.webdavCredentialAccount].sort(),
    );
    expect(secrets.get(initial.webdavCredentialAccount)).toBe("old-dav-password");
    expect(secrets.get(initial.vaultKeyAccount)).toBe(oldKey);
    expect((await store.getSettings()).baseUrl).toBe(initial.baseUrl);

    // Failure during DB commit must clean up BOTH staged secrets and preserve old Vault.
    const failingDb: ZToolsDocumentDatabase = {
      get: (id) => db.get(id),
      async put() { throw new Error("database commit failed"); },
    };
    await expect(
      saveSyncConfiguration(
        new ZToolsSyncStore(failingDb),
        keychain,
        {
          enabled: true,
          baseUrl: "https://dav-new.example.com/PasteboardPro/v1/",
          username: "bob",
          webdavPassword: "new-dav-password",
          syncPassword: "new-sync-password",
        },
        { randomBytes: () => new Uint8Array(16).fill(6), clientFactory: () => emptyClient },
      ),
    ).rejects.toThrow("database commit failed");

    expect([...secrets.keys()].sort()).toEqual(
      [initial.vaultKeyAccount, initial.webdavCredentialAccount].sort(),
    );
    expect(secrets.get(initial.webdavCredentialAccount)).toBe("old-dav-password");
    expect(secrets.get(initial.vaultKeyAccount)).toBe(oldKey);
    expect((await store.getSettings()).baseUrl).toBe(initial.baseUrl);
  });
});

function stateDatabaseForConfig(): ZToolsDocumentDatabase {
  let document: Record<string, unknown> | undefined;
  return {
    async get() { if (document === undefined) throw { status: 404 }; return document; },
    async put(next) { document = next; return { ok: true }; },
  };
}
