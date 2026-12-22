import { documentRevision } from "./clipboard-document-database";
import {
  isCredentialAccountForBase,
  isValidSyncBaseUrl,
  normalizeSyncBaseUrl,
  syncCredentialTargetFor,
  type SyncCredentialTarget,
} from "./credential-account";
import type { WebDavSyncResult } from "./sync";

export type EncryptedSyncObject = Readonly<{
  id: string;
  path: string;
  body: Uint8Array;
}>;

export type PendingEncryptedSyncObject = Readonly<{
  id: string;
  path: string;
  bodyBase64: string;
  queuedAt: string;
}>;

/** Result of reading pending sync objects guarded by a configuration version. */
export type ScopedPendingObjectsResult = Readonly<{
  current: boolean;
  objects: PendingEncryptedSyncObject[];
}>;

export interface SyncQueue {
  enqueueObjects(objects: readonly EncryptedSyncObject[]): Promise<void>;
  listObjects(): Promise<PendingEncryptedSyncObject[]>;
  getPendingObjects?(): Promise<ScopedPendingObjectsResult>;
  isCurrent?(): Promise<boolean>;
  removeObjects(paths: readonly string[]): Promise<void>;
  setRetryRequired(required: boolean): Promise<void>;
  isRetryRequired(): Promise<boolean>;
}

/** In-memory `SyncQueue` implementation for isolated tests and ephemeral syncs. */
export class MemorySyncQueue implements SyncQueue {
  private readonly objects = new Map<string, PendingEncryptedSyncObject>();
  private retryRequired = false;

  async enqueueObjects(objects: readonly EncryptedSyncObject[]): Promise<void> {
    for (const object of objects) {
      this.objects.set(object.path, {
        id: object.id,
        path: object.path,
        bodyBase64: Buffer.from(object.body).toString("base64"),
        queuedAt: new Date().toISOString(),
      });
    }
  }

  async listObjects(): Promise<PendingEncryptedSyncObject[]> {
    return [...this.objects.values()].map((object) => ({ ...object }));
  }

  async removeObjects(paths: readonly string[]): Promise<void> {
    for (const path of paths) this.objects.delete(path);
  }

  async setRetryRequired(required: boolean): Promise<void> {
    this.retryRequired = required;
  }

  async isRetryRequired(): Promise<boolean> {
    return this.retryRequired;
  }
}

/**
 * Merges persisted queued objects and freshly built objects, deduplicating by
 * vault path with newer in-memory objects taking precedence.
 * @example uniqueSyncObjects(queued, current)
 */
export function uniqueSyncObjects(
  queued: readonly PendingEncryptedSyncObject[],
  current: readonly EncryptedSyncObject[],
): EncryptedSyncObject[] {
  const values = new Map<string, EncryptedSyncObject>();
  for (const object of queued) {
    values.set(object.path, {
      id: object.id,
      path: object.path,
      body: new Uint8Array(Buffer.from(object.bodyBase64, "base64")),
    });
  }
  for (const object of current) values.set(object.path, object);
  return [...values.values()];
}

export type SyncStatus = Readonly<{
  state:
    | "disabled"
    | "idle"
    | "syncing"
    | WebDavSyncResult["state"]
    | "wrong_password"
    | "corrupted"
    | "schema_too_new";
  pendingObjects: number;
  lastSyncedAt?: string;
}>;

export type SyncSettings = Readonly<{
  enabled: boolean;
  baseUrl: string;
  username: string;
  intervalMinutes: number;
  webdavCredentialAccount: string;
  vaultKeyAccount: string;
  vaultSaltHex?: string;
  status: SyncStatus;
}>;

export const DEFAULT_SYNC_INTERVAL_MINUTES = 60;
export const WEBDAV_CREDENTIAL_ACCOUNT = "webdav";
export const VAULT_KEY_ACCOUNT = "vault-key";

export const defaultSyncSettings: SyncSettings = {
  enabled: false,
  baseUrl: "",
  username: "",
  intervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
  webdavCredentialAccount: WEBDAV_CREDENTIAL_ACCOUNT,
  vaultKeyAccount: VAULT_KEY_ACCOUNT,
  status: { state: "disabled", pendingObjects: 0 },
};

/** Persisted sync settings paired with their monotonic configuration version. */
export type SyncSettingsSnapshot = Readonly<{
  configVersion: number;
  settings: SyncSettings;
  webdavCredentialTarget?: SyncCredentialTarget;
}>;

/** Optional CAS and credential-binding controls for `putSettings`. */
export type PutSyncSettingsOptions = Readonly<{
  webdavCredentialBound?: boolean;
}>;

/** Result of a config-version-guarded runtime status update. */
export type SyncStatusUpdateResult = Readonly<{
  applied: boolean;
  settings: SyncSettings;
}>;

/** Internal document shape stored in ZTools DB for sync configuration and queue. */
export type StoredSyncDocument = Readonly<{
  _id: string;
  _rev?: string;
  type: "pasteboard-pro-sync-state";
  configVersion: number;
  settings: SyncSettings;
  webdavCredentialTarget?: SyncCredentialTarget | null;
  queue: PendingEncryptedSyncObject[];
  retryRequired: boolean;
}>;

export const SYNC_STATE_DOCUMENT_ID = "pasteboard-pro:settings:sync";

const SYNC_STATES = new Set([
  "disabled",
  "idle",
  "syncing",
  "success",
  "offline",
  "auth_required",
  "partial",
  "conflict",
  "wrong_password",
  "corrupted",
  "schema_too_new",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Checks whether a stored sync document still matches an optional expected
 * configuration version.
 * @example matchesConfigVersion(doc, 2)
 */
export function matchesConfigVersion(
  current: StoredSyncDocument,
  expectedConfigVersion?: number,
): boolean {
  return (
    expectedConfigVersion === undefined ||
    current.configVersion === expectedConfigVersion
  );
}

/**
 * Validates that WebDAV and vault-key Keychain account identifiers match their
 * allowed logical base accounts or versioned descendants.
 * @example validCredentialAccounts("webdav", "vault-key")
 */
export function validCredentialAccounts(
  webdavCredentialAccount: unknown,
  vaultKeyAccount: unknown,
): boolean {
  return (
    typeof webdavCredentialAccount === "string" &&
    typeof vaultKeyAccount === "string" &&
    isCredentialAccountForBase(webdavCredentialAccount, WEBDAV_CREDENTIAL_ACCOUNT) &&
    isCredentialAccountForBase(vaultKeyAccount, VAULT_KEY_ACCOUNT)
  );
}

/**
 * Compares all configuration identity fields (excluding transient runtime
 * status) between two sync settings snapshots.
 * @example syncConfigIdentityMatches(left, right)
 */
export function syncConfigIdentityMatches(
  left: SyncSettings,
  right: SyncSettings,
): boolean {
  return (
    left.enabled === right.enabled &&
    left.baseUrl === right.baseUrl &&
    left.username === right.username &&
    left.intervalMinutes === right.intervalMinutes &&
    left.webdavCredentialAccount === right.webdavCredentialAccount &&
    left.vaultKeyAccount === right.vaultKeyAccount &&
    left.vaultSaltHex === right.vaultSaltHex
  );
}

/**
 * Returns true when saving `next` switches to a different remote WebDAV vault
 * target (normalized URL, username, or vault salt), requiring a queue reset.
 * @example switchedVaultTarget(previous, next)
 */
export function switchedVaultTarget(
  previous: SyncSettings,
  next: SyncSettings,
): boolean {
  const previousUrl = normalizeSyncBaseUrl(previous.baseUrl);
  const nextUrl = normalizeSyncBaseUrl(next.baseUrl);
  if (previousUrl === undefined || previousUrl.length === 0) return false;
  return (
    previousUrl !== nextUrl ||
    previous.username !== next.username ||
    (previous.vaultSaltHex !== undefined &&
      next.vaultSaltHex !== undefined &&
      previous.vaultSaltHex !== next.vaultSaltHex)
  );
}

/**
 * Extracts the non-negative integer `configVersion` directly from a raw DB
 * document without parsing settings or cloning the pending queue.
 * @example extractConfigVersion(rawDocument)
 */
export function extractConfigVersion(value: unknown): number {
  if (!isRecord(value)) return 0;
  const raw = value.configVersion;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
    ? raw
    : 0;
}

function parsedSettings(value: unknown): SyncSettings | undefined {
  if (!isRecord(value) || !isRecord(value.status)) return undefined;
  const status = value.status;
  if (
    typeof value.enabled !== "boolean" ||
    typeof value.baseUrl !== "string" ||
    !isValidSyncBaseUrl(value.baseUrl, value.enabled) ||
    typeof value.username !== "string" ||
    !validCredentialAccounts(value.webdavCredentialAccount, value.vaultKeyAccount) ||
    typeof status.state !== "string" ||
    !SYNC_STATES.has(status.state) ||
    !Number.isSafeInteger(status.pendingObjects) ||
    Number(status.pendingObjects) < 0
  ) {
    return undefined;
  }
  const webdavCredentialAccount = value.webdavCredentialAccount as string;
  const vaultKeyAccount = value.vaultKeyAccount as string;
  const rawInterval = value.intervalMinutes;
  const intervalMinutes =
    typeof rawInterval === "number" &&
    Number.isSafeInteger(rawInterval) &&
    rawInterval >= 1
      ? rawInterval
      : DEFAULT_SYNC_INTERVAL_MINUTES;

  return {
    enabled: value.enabled,
    baseUrl: value.baseUrl,
    username: value.username,
    intervalMinutes,
    webdavCredentialAccount,
    vaultKeyAccount,
    ...(typeof value.vaultSaltHex === "string"
      ? { vaultSaltHex: value.vaultSaltHex }
      : {}),
    status: {
      state: status.state as SyncStatus["state"],
      pendingObjects: Number(status.pendingObjects),
      ...(typeof status.lastSyncedAt === "string"
        ? { lastSyncedAt: status.lastSyncedAt }
        : {}),
    },
  };
}

function parsedQueue(value: unknown): PendingEncryptedSyncObject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    isRecord(entry) &&
    typeof entry.id === "string" &&
    typeof entry.path === "string" &&
    typeof entry.bodyBase64 === "string" &&
    typeof entry.queuedAt === "string"
      ? [
          {
            id: entry.id,
            path: entry.path,
            bodyBase64: entry.bodyBase64,
            queuedAt: entry.queuedAt,
          },
        ]
      : [],
  );
}

function parsedCredentialTarget(
  value: unknown,
  settings: SyncSettings,
): SyncCredentialTarget | null {
  if (value === undefined) {
    return syncCredentialTargetFor(settings.baseUrl, settings.username) ?? null;
  }
  if (
    isRecord(value) &&
    typeof value.baseUrl === "string" &&
    typeof value.username === "string"
  ) {
    return syncCredentialTargetFor(value.baseUrl, value.username) ?? null;
  }
  return null;
}

/**
 * Parses and validates a raw persisted sync document from ZTools DB.
 * @example parsedSyncDocument(rawDocument)
 */
export function parsedSyncDocument(value: unknown): StoredSyncDocument | undefined {
  if (!isRecord(value) || value.type !== "pasteboard-pro-sync-state") {
    return undefined;
  }
  const settings = parsedSettings(value.settings);
  if (settings === undefined) return undefined;
  const rev = documentRevision(value);
  return {
    _id: SYNC_STATE_DOCUMENT_ID,
    ...(rev === undefined ? {} : { _rev: rev }),
    type: "pasteboard-pro-sync-state",
    configVersion: extractConfigVersion(value),
    settings,
    webdavCredentialTarget: parsedCredentialTarget(
      value.webdavCredentialTarget,
      settings,
    ),
    queue: parsedQueue(value.queue),
    retryRequired: value.retryRequired === true,
  };
}

/**
 * Constructs a clean default sync document preserving any existing DB revision
 * and configuration version when recovering an absent or corrupted document.
 * @example emptySyncDocument("1-rev", 0)
 */
export function emptySyncDocument(
  rev?: string,
  configVersion = 0,
): StoredSyncDocument {
  return {
    _id: SYNC_STATE_DOCUMENT_ID,
    ...(rev === undefined ? {} : { _rev: rev }),
    type: "pasteboard-pro-sync-state",
    configVersion,
    settings: structuredClone(defaultSyncSettings),
    webdavCredentialTarget: null,
    queue: [],
    retryRequired: false,
  };
}

/**
 * Resolves the persisted WebDAV credential target binding on `putSettings`,
 * preventing direct URL/username changes from silently rebinding an existing
 * Keychain password to a different server or user.
 * @example resolveCredentialTarget(currentDoc, nextSettings, options)
 */
export function resolveCredentialTarget(
  current: StoredSyncDocument,
  next: SyncSettings,
  options?: PutSyncSettingsOptions,
): SyncCredentialTarget | null {
  const nextCandidate = syncCredentialTargetFor(next.baseUrl, next.username) ?? null;
  if (options?.webdavCredentialBound === false) return null;
  if (options?.webdavCredentialBound === true) return nextCandidate;
  if (next.webdavCredentialAccount !== current.settings.webdavCredentialAccount) {
    return nextCandidate;
  }
  if (
    current.configVersion === 0 &&
    current.webdavCredentialTarget === null &&
    current.settings.baseUrl.length === 0 &&
    next.enabled
  ) {
    return nextCandidate;
  }
  return current.webdavCredentialTarget ?? null;
}
