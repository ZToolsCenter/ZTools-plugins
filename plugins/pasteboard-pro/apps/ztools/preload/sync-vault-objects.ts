import {
  PasteItemSchema,
  PinboardSchema,
  type PasteItem,
  type Pinboard,
} from "@pasteboard-pro/core";
import {
  canonicalJson,
  canonicalVaultIndex,
  objectPath,
  parseVaultEnvelope,
  parseVaultIndex,
  type Tombstone,
  type VaultIndexEntry,
  type VaultObjectDescriptor,
} from "@pasteboard-pro/sync-protocol";
import {
  decryptEnvelope,
  decryptEnvelopeBytes,
  encryptBytes,
  encryptObject,
  vaultBytesRevision,
  vaultRevision,
} from "@pasteboard-pro/sync-protocol/node-crypto";

import {
  MAX_VAULT_INDEX_BYTES,
  VaultSyncError,
  type EncryptedSyncObject,
  type WebDavVaultClient,
} from "./sync";
import {
  parseSyncedWindowPreferences,
  type SyncedWindowPreferences,
} from "./window-preferences";

export type SyncEntity = PasteItem | Pinboard | SyncedWindowPreferences | Tombstone;

export type SyncBlob = Readonly<{
  id: string;
  mediaType: string;
  bytes: Uint8Array;
}>;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_BLOB_BYTES = 100 * 1_024 * 1_024;
const MAX_OBJECT_BYTES = 140 * 1_024 * 1_024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isTombstoneEntity(entity: SyncEntity): entity is Tombstone {
  return "deleted" in entity && entity.deleted === true;
}

export function isWindowPreferencesEntity(
  entity: SyncEntity,
): entity is SyncedWindowPreferences {
  return !isTombstoneEntity(entity) && "entityType" in entity;
}

function parseTombstone(value: unknown): Tombstone {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    (value.entityType !== "paste_item" && value.entityType !== "pinboard") ||
    value.deleted !== true ||
    typeof value.deletedAt !== "string" ||
    !Number.isFinite(Date.parse(value.deletedAt)) ||
    typeof value.sourceDeviceId !== "string" ||
    !isRecord(value.clock) ||
    !Number.isSafeInteger(value.clock.wallMs) ||
    !Number.isSafeInteger(value.clock.counter) ||
    Number(value.clock.counter) < 0 ||
    typeof value.clock.deviceId !== "string"
  ) {
    throw new TypeError("Invalid sync tombstone");
  }
  return structuredClone(value) as Tombstone;
}

function entityObjectType(
  entity: SyncEntity,
): "item" | "pinboard" | "preferences" | "tombstone" {
  if (isTombstoneEntity(entity)) return "tombstone";
  if (isWindowPreferencesEntity(entity)) return "preferences";
  return "kind" in entity ? "item" : "pinboard";
}

function entityObjectId(entity: SyncEntity): string {
  return isTombstoneEntity(entity) ? `${entity.entityType}:${entity.id}` : entity.id;
}

export function syncEntityIdentity(entity: SyncEntity): string {
  if (isTombstoneEntity(entity)) return `${entity.entityType}\0${entity.id}`;
  if (isWindowPreferencesEntity(entity)) return `${entity.entityType}\0${entity.id}`;
  return `${"kind" in entity ? "paste_item" : "pinboard"}\0${entity.id}`;
}

export function vaultIndexEntryKey(
  objectType: VaultIndexEntry["objectType"],
  objectId: string,
): string {
  return `${objectType}\0${objectId}`;
}

function parseEntity(value: unknown, entry: VaultIndexEntry): SyncEntity {
  if (entry.objectType === "item") return PasteItemSchema.parse(value);
  if (entry.objectType === "pinboard") return PinboardSchema.parse(value);
  if (entry.objectType === "preferences") return parseSyncedWindowPreferences(value);
  if (entry.objectType === "tombstone") return parseTombstone(value);
  throw new TypeError("Blob entries are not sync entities");
}

export function entityDescriptor(
  entity: SyncEntity,
  key: Uint8Array,
): VaultObjectDescriptor {
  return {
    version: 1,
    objectType: entityObjectType(entity),
    objectId: entityObjectId(entity),
    revision: vaultRevision(key, entity),
  };
}

export function indexEntryFromDescriptor(
  objectDescriptor: VaultObjectDescriptor,
): VaultIndexEntry {
  return {
    objectType: objectDescriptor.objectType as Exclude<
      VaultObjectDescriptor["objectType"],
      "index"
    >,
    objectId: objectDescriptor.objectId,
    revision: objectDescriptor.revision,
    path: objectPath(objectDescriptor),
  };
}

export function encryptSyncEntity(
  entity: SyncEntity,
  key: Uint8Array,
  objectDescriptor = entityDescriptor(entity, key),
): EncryptedSyncObject {
  const envelope = encryptObject(key, objectDescriptor, entity);
  return {
    id: entity.id,
    path: objectPath(objectDescriptor),
    body: encoder.encode(canonicalJson(envelope)),
  };
}

export function syncBlobDescriptor(
  blob: SyncBlob,
  key: Uint8Array,
): VaultObjectDescriptor {
  if (blob.bytes.byteLength > MAX_BLOB_BYTES) {
    throw new RangeError(`Blob ${blob.id} exceeds 100 MiB`);
  }
  return {
    version: 1,
    objectType: "blob",
    objectId: blob.id,
    revision: vaultBytesRevision(key, blob.bytes),
  };
}

export function encryptSyncBlob(
  blob: SyncBlob,
  key: Uint8Array,
  objectDescriptor = syncBlobDescriptor(blob, key),
): EncryptedSyncObject {
  return {
    id: blob.id,
    path: objectPath(objectDescriptor),
    body: encoder.encode(
      canonicalJson(encryptBytes(key, objectDescriptor, blob.bytes)),
    ),
  };
}

export function encryptVaultIndex(
  canonicalIndexJson: string,
  key: Uint8Array,
): Uint8Array {
  if (Buffer.byteLength(canonicalIndexJson, "utf8") > MAX_VAULT_INDEX_BYTES) {
    throw new VaultSyncError("corrupted", "Encrypted vault index exceeds 16 MiB");
  }
  const canonicalIndex = JSON.parse(canonicalIndexJson) as unknown;
  const indexDescriptor: VaultObjectDescriptor = {
    version: 1,
    objectType: "index",
    objectId: "main",
    revision: vaultRevision(key, canonicalIndex),
  };
  const encoded = encoder.encode(
    canonicalJson(encryptObject(key, indexDescriptor, canonicalIndex)),
  );
  if (encoded.byteLength > MAX_VAULT_INDEX_BYTES) {
    throw new VaultSyncError("corrupted", "Encrypted vault index exceeds 16 MiB");
  }
  return encoded;
}

export function referencedBlobMedia(
  entities: readonly SyncEntity[],
): Map<string, string> {
  return new Map(
    entities.flatMap((entity) =>
      !isTombstoneEntity(entity) && "kind" in entity && entity.payload.blobId !== undefined
        ? [[entity.payload.blobId, entity.payload.mediaType ?? "application/octet-stream"] as const]
        : [],
    ),
  );
}

export async function parseRemoteIndexEntries(
  remoteBytes: Uint8Array | undefined,
  key: Uint8Array,
): Promise<{
  entries: readonly VaultIndexEntry[];
  canonical: string | undefined;
}> {
  if (remoteBytes === undefined) {
    return { entries: [], canonical: undefined };
  }
  if (remoteBytes.byteLength > MAX_VAULT_INDEX_BYTES) {
    throw new VaultSyncError("corrupted", "Remote index exceeds 16 MiB");
  }
  let envelope;
  try {
    envelope = parseVaultEnvelope(JSON.parse(decoder.decode(remoteBytes)) as unknown);
    if (envelope.objectType !== "index" || envelope.objectId !== "main") {
      throw new TypeError("Remote index envelope descriptor is invalid");
    }
  } catch (error) {
    if (error instanceof RangeError && /version/i.test(error.message)) {
      throw new VaultSyncError("schema_too_new", "Remote index envelope uses a newer schema", { cause: error });
    }
    throw new VaultSyncError("corrupted", "Remote index envelope is invalid", { cause: error });
  }
  try {
    const parsed = parseVaultIndex(await decryptEnvelope(key, envelope));
    return { entries: parsed.objects, canonical: canonicalVaultIndex(parsed) };
  } catch (error) {
    if (error instanceof RangeError && /version/i.test(error.message)) {
      throw new VaultSyncError("schema_too_new", "Remote index uses a newer schema", { cause: error });
    }
    throw new VaultSyncError("wrong_password", "Remote index cannot be decrypted", { cause: error });
  }
}

export async function downloadRemoteBlob(
  client: WebDavVaultClient,
  key: Uint8Array,
  entry: VaultIndexEntry,
  mediaType: string,
): Promise<SyncBlob> {
  const remote = await client.readFile(entry.path);
  if (remote === undefined) {
    throw new VaultSyncError("corrupted", `Remote blob is missing: ${entry.path}`);
  }
  if (remote.body.byteLength > MAX_OBJECT_BYTES) {
    throw new VaultSyncError("corrupted", `Remote blob is too large: ${entry.path}`);
  }
  let envelope;
  try {
    envelope = parseVaultEnvelope(JSON.parse(decoder.decode(remote.body)) as unknown);
  } catch (error) {
    throw new VaultSyncError("corrupted", `Remote blob envelope is invalid: ${entry.path}`, { cause: error });
  }
  if (
    envelope.objectType !== "blob" ||
    envelope.objectId !== entry.objectId ||
    envelope.revision !== entry.revision
  ) {
    throw new VaultSyncError("corrupted", `Remote blob descriptor mismatch: ${entry.path}`);
  }
  let bytes: Uint8Array;
  try {
    bytes = await decryptEnvelopeBytes(key, envelope);
  } catch (error) {
    throw new VaultSyncError("corrupted", `Remote blob authentication failed: ${entry.path}`, { cause: error });
  }
  if (bytes.byteLength > MAX_BLOB_BYTES || vaultBytesRevision(key, bytes) !== entry.revision) {
    throw new VaultSyncError("corrupted", `Remote blob revision is invalid: ${entry.path}`);
  }
  return { id: entry.objectId, mediaType, bytes };
}

export async function downloadRemoteEntities(
  client: WebDavVaultClient,
  key: Uint8Array,
  indexEntries: readonly VaultIndexEntry[],
): Promise<SyncEntity[]> {
  const entities: SyncEntity[] = [];
  for (const entry of indexEntries) {
    const remote = await client.readFile(entry.path);
    if (remote === undefined) {
      throw new VaultSyncError("corrupted", `Remote object is missing: ${entry.path}`);
    }
    if (remote.body.byteLength > MAX_OBJECT_BYTES) {
      throw new VaultSyncError("corrupted", `Remote object is too large: ${entry.path}`);
    }
    let envelope;
    try {
      envelope = parseVaultEnvelope(JSON.parse(decoder.decode(remote.body)) as unknown);
    } catch (error) {
      if (error instanceof RangeError && /version/i.test(error.message)) {
        throw new VaultSyncError("schema_too_new", `Remote object uses a newer schema: ${entry.path}`, { cause: error });
      }
      throw new VaultSyncError("corrupted", `Remote object envelope is invalid: ${entry.path}`, { cause: error });
    }
    if (
      envelope.objectType !== entry.objectType ||
      envelope.objectId !== entry.objectId ||
      envelope.revision !== entry.revision
    ) {
      throw new VaultSyncError("corrupted", `Remote object descriptor mismatch: ${entry.path}`);
    }
    try {
      entities.push(parseEntity(await decryptEnvelope(key, envelope), entry));
    } catch (error) {
      throw new VaultSyncError("corrupted", `Remote object authentication failed: ${entry.path}`, { cause: error });
    }
  }
  return entities;
}
