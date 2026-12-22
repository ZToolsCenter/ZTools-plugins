import { createHash } from "node:crypto";
import type {
  HistoryClearBoundary,
  HostCursor,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";
import {
  compareCursor,
} from "./clipboard-host-normalization";
import {
  hasHistoryClearIdentity,
  historyClearIdentity,
  MAX_HISTORY_CLEAR_IDENTITIES,
  mergeHistoryClearIdentities,
  mergeHistoryClearIdentityLists,
} from "./history-clear-identity";
import {
  getOptionalDocument,
  putWithConflictRetry,
} from "./clipboard-document-database";
import {
  copySortedIdentities,
  partitionIdentitiesForShards,
  readShardedIdentities,
  shardDocumentId,
  subtractShardedIdentities,
  validateShardIds,
  writeShardDocument,
} from "./history-clear-boundary-shards";

const DOCUMENT_ID_PREFIX = "pasteboard-pro:history-clear-boundary:";
const DOCUMENT_TYPE = "pasteboard-pro-history-clear-boundary";
const MAX_ID_LENGTH = 4096;
const MAX_ROLLOVER_RETRIES = 3;

type HistoryClearBoundaryDocument = Readonly<{
  _id: string;
  _rev?: string;
  type: typeof DOCUMENT_TYPE;
  schemaVersion: 1;
  deviceIdHash: string;
  through: HostCursor;
  clearedIdentities: readonly string[];
  shardIds?: readonly string[];
}>;

type ParsedPrimaryBoundary = Readonly<{
  through: HostCursor;
  clearedIdentities: readonly string[];
  shardIds?: readonly string[];
}>;

/** Optional tuning for sharded clear-boundary persistence. */
export type AdvanceHistoryClearBoundaryOptions = Readonly<{
  shardCapacity?: number;
}>;

class ShardRolloverSignal {
  readonly current: ParsedPrimaryBoundary | undefined;
  readonly revision: string | undefined;

  constructor(
    current: ParsedPrimaryBoundary | undefined,
    revision: string | undefined,
  ) {
    this.current = current;
    this.revision = revision;
  }
}

function invalidBoundary(): TypeError {
  return new TypeError("History clear boundary is invalid");
}

function resolveShardCapacity(value: number | undefined): number {
  const capacity = value ?? MAX_HISTORY_CLEAR_IDENTITIES;
  if (
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > MAX_HISTORY_CLEAR_IDENTITIES
  ) {
    throw invalidBoundary();
  }
  return capacity;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function wellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function normalizedDeviceId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_ID_LENGTH ||
    value.trim() !== value ||
    !wellFormedUnicode(value)
  ) {
    throw invalidBoundary();
  }
  return value;
}

function normalizeCursor(value: unknown): HostCursor | undefined {
  try {
    if (
      !isRecord(value) ||
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "id") ||
      !Object.hasOwn(value, "timestamp")
    ) {
      return undefined;
    }

    const id = value.id;
    const timestamp = value.timestamp;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > MAX_ID_LENGTH ||
      id.trim() !== id ||
      typeof timestamp !== "number" ||
      !Number.isFinite(timestamp) ||
      !Number.isFinite(new Date(timestamp).getTime())
    ) {
      return undefined;
    }
    return { id, timestamp };
  } catch {
    return undefined;
  }
}

/** Validate and own the exact snapshot before any asynchronous operation. */
export function copyHistoryClearBoundary(value: unknown): HistoryClearBoundary {
  try {
    if (
      !isRecord(value) ||
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, "through") ||
      !Object.hasOwn(value, "clearedIdentities")
    ) {
      throw invalidBoundary();
    }

    const through = normalizeCursor(value.through);
    if (through === undefined) throw invalidBoundary();
    const copy = copySortedIdentities(value.clearedIdentities);
    if (!hasHistoryClearIdentity(copy, through)) throw invalidBoundary();
    return {
      through: { id: through.id, timestamp: through.timestamp },
      clearedIdentities: copy,
    };
  } catch (error) {
    if (
      error instanceof TypeError &&
      error.message === "History clear boundary is invalid"
    ) {
      throw error;
    }
    throw invalidBoundary();
  }
}

function deviceIdentity(deviceId: unknown): Readonly<{ id: string; hash: string }> {
  const normalized = normalizedDeviceId(deviceId);
  const hash = createHash("sha256").update(normalized, "utf8").digest("hex");
  return { id: `${DOCUMENT_ID_PREFIX}${hash}`, hash };
}

function parsePrimaryDocument(
  value: unknown,
  expectedId: string,
  expectedDeviceHash: string,
): ParsedPrimaryBoundary | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidBoundary();

  const allowed = new Set([
    "_id",
    "_rev",
    "type",
    "schemaVersion",
    "deviceIdHash",
    "through",
    "clearedIdentities",
    "shardIds",
  ]);
  const revisionIsValid = !Object.hasOwn(value, "_rev") ||
    (typeof value._rev === "string" && value._rev.trim().length > 0);
  if (
    Object.keys(value).some((key) => !allowed.has(key)) ||
    value._id !== expectedId ||
    !revisionIsValid ||
    value.type !== DOCUMENT_TYPE ||
    value.schemaVersion !== 1 ||
    value.deviceIdHash !== expectedDeviceHash
  ) {
    throw invalidBoundary();
  }
  const through = normalizeCursor(value.through);
  if (through === undefined) throw invalidBoundary();
  const clearedIdentities = copySortedIdentities(
    value.clearedIdentities,
    MAX_HISTORY_CLEAR_IDENTITIES,
  );
  const shardIds = Object.hasOwn(value, "shardIds")
    ? validateShardIds(value.shardIds, expectedId)
    : undefined;
  if (!hasHistoryClearIdentity(clearedIdentities, through)) {
    throw invalidBoundary();
  }
  return {
    through: { id: through.id, timestamp: through.timestamp },
    clearedIdentities,
    ...(shardIds === undefined ? {} : { shardIds }),
  };
}

function buildPrimaryDocument(
  identity: Readonly<{ id: string; hash: string }>,
  revision: string | undefined,
  through: HostCursor,
  clearedIdentities: readonly string[],
  shardIds: readonly string[] | undefined,
): HistoryClearBoundaryDocument {
  return {
    _id: identity.id,
    ...(revision === undefined ? {} : { _rev: revision }),
    type: DOCUMENT_TYPE,
    schemaVersion: 1,
    deviceIdHash: identity.hash,
    through: { id: through.id, timestamp: through.timestamp },
    clearedIdentities: [...clearedIdentities],
    ...(shardIds === undefined || shardIds.length === 0 ? {} : { shardIds: [...shardIds] }),
  };
}

/**
 * Read the device's full clear boundary, seamlessly assembling any overflow shards.
 *
 * @example
 * const boundary = await readHistoryClearBoundary(database, "device-one");
 */
export async function readHistoryClearBoundary(
  database: ZToolsDocumentDatabase,
  deviceId: string,
): Promise<HistoryClearBoundary | undefined> {
  const identity = deviceIdentity(deviceId);
  const document = await getOptionalDocument(database, identity.id);
  const primary = parsePrimaryDocument(document, identity.id, identity.hash);
  if (primary === undefined) return undefined;
  if (primary.shardIds === undefined) {
    return {
      through: primary.through,
      clearedIdentities: primary.clearedIdentities,
    };
  }
  const shardLists = await readShardedIdentities(
    database,
    primary.shardIds,
    identity.hash,
  );
  const merged = mergeHistoryClearIdentityLists([
    primary.clearedIdentities,
    ...shardLists,
  ]);
  if (!hasHistoryClearIdentity(merged, primary.through)) {
    throw invalidBoundary();
  }
  return {
    through: primary.through,
    clearedIdentities: merged,
  };
}

/**
 * Union new cleared host identities into the device's boundary, automatically
 * rolling overflow identities into content-addressed shards so cumulative clears
 * beyond 100,000 identities never fail with capacity errors.
 *
 * @example
 * await advanceHistoryClearBoundary(database, "device-one", boundary);
 */
export async function advanceHistoryClearBoundary(
  database: ZToolsDocumentDatabase,
  deviceId: string,
  boundary: HistoryClearBoundary,
  options?: AdvanceHistoryClearBoundaryOptions,
): Promise<void> {
  const identity = deviceIdentity(deviceId);
  const candidate = copyHistoryClearBoundary(boundary);
  const shardCapacity = resolveShardCapacity(options?.shardCapacity);

  let preparedShards: Readonly<{
    sourceRevision: string | undefined;
    activeIdentities: readonly string[];
    shardIds: readonly string[];
  }> | undefined;
  let rolloverAttempts = 0;

  while (true) {
    try {
      await putWithConflictRetry(
        database,
        identity.id,
        (revision, currentDocument) => {
          const current = parsePrimaryDocument(
            currentDocument,
            identity.id,
            identity.hash,
          );
          const through = current !== undefined &&
            compareCursor(current.through, candidate.through) > 0
            ? current.through
            : candidate.through;
          if (
            preparedShards !== undefined &&
            preparedShards.sourceRevision === revision
          ) {
            return buildPrimaryDocument(
              identity,
              revision,
              through,
              preparedShards.activeIdentities,
              preparedShards.shardIds,
            );
          }
          const mergedActive = mergeHistoryClearIdentities(
            current?.clearedIdentities ?? [],
            candidate.clearedIdentities,
          );
          if (
            mergedActive.length <= shardCapacity &&
            hasHistoryClearIdentity(mergedActive, through)
          ) {
            return buildPrimaryDocument(
              identity,
              revision,
              through,
              mergedActive,
              current?.shardIds,
            );
          }
          throw new ShardRolloverSignal(current, revision);
        },
      );
      return;
    } catch (error) {
      if (!(error instanceof ShardRolloverSignal)) {
        throw error;
      }
      rolloverAttempts += 1;
      if (rolloverAttempts > MAX_ROLLOVER_RETRIES) {
        const conflictError = new Error("Database conflict") as Error & {
          status: number;
          statusCode: number;
        };
        conflictError.name = "ZToolsDatabaseError";
        conflictError.status = 409;
        conflictError.statusCode = 409;
        throw conflictError;
      }
      const existingShardIds = error.current?.shardIds ?? [];
      const existingShardedLists = existingShardIds.length === 0
        ? []
        : await readShardedIdentities(database, existingShardIds, identity.hash);
      const mergedActive = mergeHistoryClearIdentities(
        error.current?.clearedIdentities ?? [],
        candidate.clearedIdentities,
      );
      const through = error.current !== undefined &&
        compareCursor(error.current.through, candidate.through) > 0
        ? error.current.through
        : candidate.through;
      const throughIdentity = historyClearIdentity(through);
      const dedupedActive = subtractShardedIdentities(
        mergedActive,
        existingShardedLists,
        throughIdentity,
      );
      if (dedupedActive.length <= shardCapacity) {
        preparedShards = {
          sourceRevision: error.revision,
          activeIdentities: dedupedActive,
          shardIds: existingShardIds,
        };
        continue;
      }
      const { sealedChunks, activeIdentities } = partitionIdentitiesForShards(
        dedupedActive,
        throughIdentity,
        shardCapacity,
      );
      const nextShardIds = [...existingShardIds];
      const knownShardIds = new Set(nextShardIds);
      for (const chunk of sealedChunks) {
        const shardId = shardDocumentId(identity.id, chunk);
        await writeShardDocument(database, shardId, identity.hash, chunk);
        if (!knownShardIds.has(shardId)) {
          knownShardIds.add(shardId);
          nextShardIds.push(shardId);
        }
      }
      preparedShards = {
        sourceRevision: error.revision,
        activeIdentities,
        shardIds: nextShardIds,
      };
    }
  }
}
