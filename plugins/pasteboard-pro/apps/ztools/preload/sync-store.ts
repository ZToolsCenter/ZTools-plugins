import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
} from "./clipboard-document-database";
import type { ZToolsDocumentDatabase } from "./clipboard-store";
import {
  isValidSyncBaseUrl,
  normalizeSyncBaseUrl,
  type SyncCredentialTarget,
} from "./credential-account";
import {
  DEFAULT_SYNC_INTERVAL_MINUTES,
  defaultSyncSettings,
  emptySyncDocument,
  extractConfigVersion,
  matchesConfigVersion,
  parsedSyncDocument,
  resolveCredentialTarget,
  SYNC_STATE_DOCUMENT_ID,
  syncConfigIdentityMatches,
  switchedVaultTarget,
  validCredentialAccounts,
  VAULT_KEY_ACCOUNT,
  WEBDAV_CREDENTIAL_ACCOUNT,
  type EncryptedSyncObject,
  type PendingEncryptedSyncObject,
  type PutSyncSettingsOptions,
  type ScopedPendingObjectsResult,
  type StoredSyncDocument,
  type SyncQueue,
  type SyncSettings,
  type SyncSettingsSnapshot,
  type SyncStatus,
  type SyncStatusUpdateResult,
} from "./sync-queue-store";

export {
  DEFAULT_SYNC_INTERVAL_MINUTES,
  defaultSyncSettings,
  normalizeSyncBaseUrl,
  VAULT_KEY_ACCOUNT,
  WEBDAV_CREDENTIAL_ACCOUNT,
  type PutSyncSettingsOptions,
  type SyncCredentialTarget,
  type SyncSettings,
  type SyncSettingsSnapshot,
  type SyncStatus,
  type SyncStatusUpdateResult,
};

/** Raised when a sync configuration save loses a compare-and-swap version race. */
export class SyncConfigConflictError extends Error {
  readonly expectedConfigVersion: number;
  readonly actualConfigVersion: number;

  constructor(expectedConfigVersion: number, actualConfigVersion: number) {
    super(
      `Sync configuration changed concurrently (expected version ${expectedConfigVersion}, actual ${actualConfigVersion})`,
    );
    this.name = "SyncConfigConflictError";
    this.expectedConfigVersion = expectedConfigVersion;
    this.actualConfigVersion = actualConfigVersion;
  }
}

export class ZToolsSyncStore implements SyncQueue {
  constructor(private readonly database: ZToolsDocumentDatabase) {}

  private async read(): Promise<StoredSyncDocument> {
    const document = await getOptionalDocument(
      this.database,
      SYNC_STATE_DOCUMENT_ID,
    );
    return (
      parsedSyncDocument(document) ??
      emptySyncDocument(documentRevision(document), extractConfigVersion(document))
    );
  }

  private async update(
    transform: (current: StoredSyncDocument) => StoredSyncDocument | undefined,
  ): Promise<StoredSyncDocument> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.read();
      const next = transform(current);
      if (next === undefined) {
        return current;
      }
      try {
        await this.database.put(
          structuredClone(next) as unknown as Record<string, unknown>,
        );
        return next;
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    throw new Error("Unreachable sync store conflict retry state");
  }

  async getSettings(): Promise<SyncSettings> {
    return structuredClone((await this.read()).settings);
  }

  async getSettingsSnapshot(): Promise<SyncSettingsSnapshot> {
    const current = await this.read();
    const target = current.webdavCredentialTarget ?? undefined;
    return {
      configVersion: current.configVersion,
      settings: structuredClone(current.settings),
      ...(target === undefined
        ? {}
        : { webdavCredentialTarget: structuredClone(target) }),
    };
  }

  /**
   * Lightweight check verifying whether the persisted sync document is still
   * at `expectedConfigVersion` without parsing or cloning the pending queue.
   * @example await store.isConfigVersionCurrent(snapshot.configVersion)
   */
  async isConfigVersionCurrent(expectedConfigVersion: number): Promise<boolean> {
    const document = await getOptionalDocument(
      this.database,
      SYNC_STATE_DOCUMENT_ID,
    );
    return extractConfigVersion(document) === expectedConfigVersion;
  }

  async putSettings(
    settings: SyncSettings,
    expectedConfigVersion?: number,
    options?: PutSyncSettingsOptions,
  ): Promise<void> {
    if (!isValidSyncBaseUrl(settings.baseUrl, settings.enabled)) {
      throw new TypeError(
        settings.enabled
          ? "Enabled sync requires a non-empty credential-free HTTPS WebDAV URL"
          : "WebDAV URL must be empty or a credential-free HTTPS URL",
      );
    }
    if (!validCredentialAccounts(settings.webdavCredentialAccount, settings.vaultKeyAccount)) {
      throw new TypeError("Sync settings contain invalid credential account identifiers");
    }
    await this.update((current) => {
      if (!matchesConfigVersion(current, expectedConfigVersion)) {
        throw new SyncConfigConflictError(
          expectedConfigVersion!,
          current.configVersion,
        );
      }
      const resetQueue = switchedVaultTarget(current.settings, settings);
      return {
        ...current,
        configVersion: current.configVersion + 1,
        settings: structuredClone(settings),
        webdavCredentialTarget: resolveCredentialTarget(current, settings, options),
        ...(resetQueue ? { queue: [], retryRequired: false } : {}),
      };
    });
  }

  async updateRuntimeStatus(
    expectedConfigVersion: number,
    expectedConfig: SyncSettings,
    status: SyncStatus,
  ): Promise<SyncStatusUpdateResult> {
    let applied = false;
    const saved = await this.update((current) => {
      if (
        current.configVersion !== expectedConfigVersion ||
        !syncConfigIdentityMatches(current.settings, expectedConfig)
      ) {
        applied = false;
        return undefined;
      }
      applied = true;
      return {
        ...current,
        settings: {
          ...current.settings,
          status: structuredClone(status),
        },
      };
    });
    return {
      applied,
      settings: structuredClone(saved.settings),
    };
  }

  async enqueueObjects(
    objects: readonly EncryptedSyncObject[],
    expectedConfigVersion?: number,
  ): Promise<void> {
    if (objects.length === 0) return;
    await this.update((current) => {
      if (!matchesConfigVersion(current, expectedConfigVersion)) return undefined;
      const queue = new Map(current.queue.map((object) => [object.path, object]));
      for (const object of objects) {
        queue.set(object.path, {
          id: object.id,
          path: object.path,
          bodyBase64: Buffer.from(object.body).toString("base64"),
          queuedAt: new Date().toISOString(),
        });
      }
      return { ...current, queue: [...queue.values()] };
    });
  }

  async getPendingObjects(
    expectedConfigVersion?: number,
  ): Promise<ScopedPendingObjectsResult> {
    const current = await this.read();
    if (!matchesConfigVersion(current, expectedConfigVersion)) {
      return { current: false, objects: [] };
    }
    return { current: true, objects: structuredClone(current.queue) };
  }

  async listObjects(
    expectedConfigVersion?: number,
  ): Promise<PendingEncryptedSyncObject[]> {
    return (await this.getPendingObjects(expectedConfigVersion)).objects;
  }

  async removeObjects(
    paths: readonly string[],
    expectedConfigVersion?: number,
  ): Promise<void> {
    if (paths.length === 0) return;
    const removed = new Set(paths);
    await this.update((current) => {
      if (!matchesConfigVersion(current, expectedConfigVersion)) return undefined;
      const remaining = current.queue.filter((object) => !removed.has(object.path));
      return remaining.length === current.queue.length
        ? undefined
        : { ...current, queue: remaining };
    });
  }

  async setRetryRequired(
    required: boolean,
    expectedConfigVersion?: number,
  ): Promise<void> {
    await this.update((current) => {
      if (!matchesConfigVersion(current, expectedConfigVersion)) return undefined;
      return current.retryRequired === required
        ? undefined
        : { ...current, retryRequired: required };
    });
  }

  async isRetryRequired(expectedConfigVersion?: number): Promise<boolean> {
    const current = await this.read();
    return matchesConfigVersion(current, expectedConfigVersion)
      ? current.retryRequired
      : false;
  }
}
