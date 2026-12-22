import { createHash } from "node:crypto";
import type { ZToolsDocumentDatabase } from "./clipboard-store-types";
import {
  getOptionalDocument,
  putWithConflictRetry,
} from "./clipboard-document-database";
import { MAX_HISTORY_CLEAR_IDENTITIES } from "./history-clear-identity";

export const SHARD_DOCUMENT_TYPE = "pasteboard-pro-history-clear-boundary-shard";

const CURSOR_IDENTITY_PATTERN = /^[0-9a-f]{64}$/u;
const SHARD_DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const ALLOWED_SHARD_KEYS = new Set([
  "_id",
  "_rev",
  "type",
  "schemaVersion",
  "deviceIdHash",
  "clearedIdentities",
]);

/** Immutable, content-addressed shard holding a sorted slice of cleared identities. */
export type HistoryClearBoundaryShardDocument = Readonly<{
  _id: string;
  _rev?: string;
  type: typeof SHARD_DOCUMENT_TYPE;
  schemaVersion: 1;
  deviceIdHash: string;
  clearedIdentities: readonly string[];
}>;

/** Result of partitioning active identities into sealed shards and a primary slice. */
export type ShardedIdentityPartition = Readonly<{
  sealedChunks: readonly (readonly string[])[];
  activeIdentities: readonly string[];
}>;

function invalidBoundary(): TypeError {
  return new TypeError("History clear boundary is invalid");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate and copy a non-empty sorted unique list of 64-hex clear identities. */
export function copySortedIdentities(
  identities: unknown,
  maxLength?: number,
): string[] {
  if (!Array.isArray(identities) || identities.length === 0) {
    throw invalidBoundary();
  }
  if (maxLength !== undefined && identities.length > maxLength) {
    throw invalidBoundary();
  }
  const copy: string[] = [];
  for (let index = 0; index < identities.length; index += 1) {
    const identity = identities[index];
    const previous = copy[index - 1];
    if (
      typeof identity !== "string" ||
      !CURSOR_IDENTITY_PATTERN.test(identity) ||
      (index > 0 && previous !== undefined && previous >= identity)
    ) {
      throw invalidBoundary();
    }
    copy.push(identity);
  }
  return copy;
}

function shardContentDigest(identities: readonly string[]): string {
  const hash = createHash("sha256");
  for (let index = 0; index < identities.length; index += 1) {
    if (index > 0) hash.update("\n", "utf8");
    hash.update(identities[index]!, "utf8");
  }
  return hash.digest("hex");
}

/**
 * Build the deterministic, content-addressed document ID for a boundary shard.
 *
 * @example
 * shardDocumentId("pasteboard-pro:history-clear-boundary:<hash>", identities)
 */
export function shardDocumentId(
  primaryId: string,
  identities: readonly string[],
): string {
  return `${primaryId}:shard:${shardContentDigest(identities)}`;
}

/** Validate a non-empty unique shard ID list belonging to `primaryId`. */
export function validateShardIds(
  value: unknown,
  primaryId: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidBoundary();
  }
  const prefix = `${primaryId}:shard:`;
  const seen = new Set<string>();
  const copy: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.startsWith(prefix)) {
      throw invalidBoundary();
    }
    const digest = item.slice(prefix.length);
    if (!SHARD_DIGEST_PATTERN.test(digest) || seen.has(item)) {
      throw invalidBoundary();
    }
    seen.add(item);
    copy.push(item);
  }
  return copy;
}

/** Validate a persisted shard document and verify its content digest matches `_id`. */
export function parseShardDocument(
  value: unknown,
  expectedShardId: string,
  expectedDeviceHash: string,
): readonly string[] {
  if (!isRecord(value)) {
    throw invalidBoundary();
  }
  const revisionIsValid = !Object.hasOwn(value, "_rev") ||
    (typeof value._rev === "string" && value._rev.trim().length > 0);
  if (
    Object.keys(value).some((key) => !ALLOWED_SHARD_KEYS.has(key)) ||
    value._id !== expectedShardId ||
    !revisionIsValid ||
    value.type !== SHARD_DOCUMENT_TYPE ||
    value.schemaVersion !== 1 ||
    value.deviceIdHash !== expectedDeviceHash
  ) {
    throw invalidBoundary();
  }
  const identities = copySortedIdentities(
    value.clearedIdentities,
    MAX_HISTORY_CLEAR_IDENTITIES,
  );
  const expectedDigest = expectedShardId.slice(expectedShardId.lastIndexOf(":") + 1);
  if (shardContentDigest(identities) !== expectedDigest) {
    throw invalidBoundary();
  }
  return identities;
}

/** Load and validate every shard document referenced by a primary boundary. */
export async function readShardedIdentities(
  database: ZToolsDocumentDatabase,
  shardIds: readonly string[],
  expectedDeviceHash: string,
): Promise<readonly (readonly string[])[]> {
  const documents = await Promise.all(
    shardIds.map((shardId) => getOptionalDocument(database, shardId)),
  );
  return shardIds.map((shardId, index) =>
    parseShardDocument(documents[index], shardId, expectedDeviceHash),
  );
}

/** Persist a content-addressed shard document if not already durably present. */
export async function writeShardDocument(
  database: ZToolsDocumentDatabase,
  shardId: string,
  deviceIdHash: string,
  identities: readonly string[],
): Promise<void> {
  const existing = await getOptionalDocument(database, shardId);
  if (existing !== undefined) {
    parseShardDocument(existing, shardId, deviceIdHash);
    return;
  }
  await putWithConflictRetry(
    database,
    shardId,
    (revision, currentDocument) => {
      if (currentDocument !== undefined) {
        parseShardDocument(currentDocument, shardId, deviceIdHash);
      }
      return {
        _id: shardId,
        ...(revision === undefined ? {} : { _rev: revision }),
        type: SHARD_DOCUMENT_TYPE,
        schemaVersion: 1,
        deviceIdHash,
        clearedIdentities: [...identities],
      } satisfies HistoryClearBoundaryShardDocument;
    },
  );
}

/** Remove identities already stored in existing shards while retaining `keepIdentity`. */
export function subtractShardedIdentities(
  sortedIdentities: readonly string[],
  shardedLists: readonly (readonly string[])[],
  keepIdentity: string,
): string[] {
  if (shardedLists.length === 0) {
    return [...sortedIdentities];
  }
  const alreadySharded = new Set<string>();
  for (const list of shardedLists) {
    for (const identity of list) {
      alreadySharded.add(identity);
    }
  }
  const remaining: string[] = [];
  for (const identity of sortedIdentities) {
    if (identity === keepIdentity || !alreadySharded.has(identity)) {
      remaining.push(identity);
    }
  }
  return remaining;
}

/**
 * Partition sorted identities exceeding `shardCapacity` into bounded sealed shards
 * and an active primary slice that always contains `throughIdentity`.
 *
 * @example
 * partitionIdentitiesForShards(identities, throughId, 100_000)
 */
export function partitionIdentitiesForShards(
  sortedIdentities: readonly string[],
  throughIdentity: string,
  shardCapacity: number,
): ShardedIdentityPartition {
  const pool: string[] = [];
  for (const identity of sortedIdentities) {
    if (identity !== throughIdentity) {
      pool.push(identity);
    }
  }
  const sealedChunks: string[][] = [];
  let offset = 0;
  while (pool.length - offset >= shardCapacity) {
    sealedChunks.push(pool.slice(offset, offset + shardCapacity));
    offset += shardCapacity;
  }
  const remainder = pool.slice(offset);
  const activeIdentities: string[] = [];
  let insertedThrough = false;
  for (const identity of remainder) {
    if (!insertedThrough && throughIdentity < identity) {
      activeIdentities.push(throughIdentity);
      insertedThrough = true;
    }
    activeIdentities.push(identity);
  }
  if (!insertedThrough) {
    activeIdentities.push(throughIdentity);
  }
  return { sealedChunks, activeIdentities };
}
