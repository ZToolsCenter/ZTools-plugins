import type { Pinboard } from "@pasteboard-pro/core";
import type { Tombstone } from "@pasteboard-pro/sync-protocol";

import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
} from "./clipboard-document-database";
import type { ZToolsDocumentDatabase } from "./clipboard-store";

const TOMBSTONE_PREFIX = "pasteboard-pro:tombstone:";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFailedWriteResult(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    (value.error === true ||
      typeof value.error === "string" ||
      value.ok === false ||
      value.name === "conflict" ||
      value.name === "not_found" ||
      isDatabaseStatus(value, 409) ||
      isDatabaseStatus(value, 404))
  );
}

/**
 * Normalize a non-empty revision string, returning `undefined` when absent or blank.
 *
 * @example
 * normalizedPinboardRev("1-abc");
 */
export function normalizedPinboardRev(value: string | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/**
 * Extract a confirmed revision string from a database write acknowledgement.
 *
 * @example
 * pinboardAckRevision({ ok: true, rev: "1-abc" });
 */
export function pinboardAckRevision(value: unknown): string | undefined {
  return isRecord(value) && typeof value.rev === "string"
    ? normalizedPinboardRev(value.rev)
    : undefined;
}

/**
 * Create a standardized 409 conflict error for pinboard CAS operations.
 *
 * @example
 * throw pinboardConflictError();
 */
export function pinboardConflictError(): Error & { status: number; statusCode: number } {
  return Object.assign(new Error("Database conflict"), {
    name: "ZToolsDatabaseError",
    status: 409,
    statusCode: 409,
  });
}

/**
 * Reject non-throwing conflict, not-found, or error acknowledgements returned by
 * `database.put` or `database.remove`.
 *
 * @example
 * assertPinboardWriteAck(await database.put(doc));
 */
export function assertPinboardWriteAck(value: unknown): void {
  if (!isFailedWriteResult(value)) return;
  if (isDatabaseStatus(value, 409) || value.error === "conflict") {
    throw pinboardConflictError();
  }
  if (isDatabaseStatus(value, 404) || value.error === "not_found") {
    throw Object.assign(new Error("Document not found"), {
      name: "ZToolsDatabaseError",
      status: 404,
      statusCode: 404,
    });
  }
  throw new Error("Pinboard database write was rejected");
}

function matchesWrittenPinboardTombstone(
  document: unknown,
  expected: Tombstone,
): boolean {
  if (!isRecord(document) || document.type !== "pasteboard-pro-tombstone") return false;
  const tombstone = document.tombstone;
  if (!isRecord(tombstone) || !isRecord(tombstone.clock)) return false;
  return (
    tombstone.id === expected.id &&
    tombstone.entityType === expected.entityType &&
    tombstone.deleted === expected.deleted &&
    tombstone.deletedAt === expected.deletedAt &&
    tombstone.sourceDeviceId === expected.sourceDeviceId &&
    tombstone.clock.wallMs === expected.clock.wallMs &&
    tombstone.clock.counter === expected.clock.counter &&
    tombstone.clock.deviceId === expected.clock.deviceId
  );
}

async function isPinboardStillPresent(
  database: ZToolsDocumentDatabase,
  documentId: string,
): Promise<boolean> {
  try {
    return (await getOptionalDocument(database, documentId)) !== undefined;
  } catch {
    return true;
  }
}

/**
 * Persist a pinboard deletion tombstone with 409 conflict retry, capturing the
 * prior document and exact written `_rev` for conditional rollback.
 *
 * @example
 * const written = await putPinboardTombstone(database, tombstoneId, tombstone);
 */
export async function putPinboardTombstone(
  database: ZToolsDocumentDatabase,
  tombstoneId: string,
  tombstone: Tombstone,
): Promise<Readonly<{ previousTombstone: unknown; writtenRevision: string | undefined }>> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await getOptionalDocument(database, tombstoneId);
    const previousTombstone = current === undefined ? undefined : structuredClone(current);
    const currentRev = documentRevision(current);
    try {
      const result = await database.put({
        _id: tombstoneId,
        ...(currentRev === undefined ? {} : { _rev: currentRev }),
        type: "pasteboard-pro-tombstone",
        tombstone: structuredClone(tombstone),
      });
      assertPinboardWriteAck(result);
      return { previousTombstone, writtenRevision: pinboardAckRevision(result) };
    } catch (error) {
      if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
    }
  }
  throw pinboardConflictError();
}

/**
 * Conditionally roll back a pinboard tombstone only if its exact written `_rev`
 * and payload are still current, never undoing a newer concurrent deletion.
 *
 * @example
 * await rollbackPinboardTombstone(database, tombstoneId, prev, writtenRev, tombstone);
 */
export async function rollbackPinboardTombstone(
  database: ZToolsDocumentDatabase,
  tombstoneId: string,
  previousTombstone: unknown,
  writtenRevision: string | undefined,
  writtenTombstone: Tombstone,
): Promise<void> {
  const expectedRevision = normalizedPinboardRev(writtenRevision);
  if (expectedRevision === undefined) return;
  const currentTombstone = await getOptionalDocument(database, tombstoneId);
  if (currentTombstone === undefined) return;
  const currentRevision = documentRevision(currentTombstone);
  if (currentRevision !== expectedRevision) return;
  if (!matchesWrittenPinboardTombstone(currentTombstone, writtenTombstone)) return;
  try {
    if (!isRecord(previousTombstone)) {
      const remove = database.remove;
      if (remove === undefined) {
        throw new TypeError("ZTools database does not expose remove");
      }
      assertPinboardWriteAck(await remove({ _id: tombstoneId, _rev: expectedRevision }));
      return;
    }
    const { _rev: _previousRevision, ...previousWithoutRev } = previousTombstone;
    assertPinboardWriteAck(
      await database.put({
        ...previousWithoutRev,
        _id: tombstoneId,
        _rev: expectedRevision,
      }),
    );
  } catch (error) {
    if (isDatabaseStatus(error, 409) || isDatabaseStatus(error, 404)) return;
    throw error;
  }
}

/**
 * Write a pinboard deletion tombstone and remove the pinboard document,
 * rolling back the tombstone conditionally if removing the pinboard fails.
 *
 * @example
 * const tombstone = await deletePinboardDocumentWithTombstone({ database, pinboard, documentId, deviceId, timestamp });
 */
export async function deletePinboardDocumentWithTombstone(input: Readonly<{
  database: ZToolsDocumentDatabase;
  pinboard: Pinboard;
  documentId: string;
  deviceId: string;
  timestamp: number;
}>): Promise<Tombstone> {
  const { database, pinboard, documentId, deviceId } = input;
  const maximumClock = Math.max(
    ...Object.values(pinboard.fieldClocks).map((clock) => clock.wallMs),
    0,
  );
  const timestamp = Math.max(input.timestamp, maximumClock + 1);
  const tombstone: Tombstone = {
    id: pinboard.id,
    entityType: "pinboard",
    deleted: true,
    deletedAt: new Date(timestamp).toISOString(),
    sourceDeviceId: deviceId,
    clock: { wallMs: timestamp, counter: 0, deviceId },
  };
  const tombstoneId = `${TOMBSTONE_PREFIX}pinboard:${pinboard.id}`;
  const { previousTombstone, writtenRevision } = await putPinboardTombstone(
    database,
    tombstoneId,
    tombstone,
  );
  const remove = database.remove;
  if (remove === undefined) {
    throw new TypeError("ZTools database does not expose remove");
  }
  try {
    const existingPinboard = await getOptionalDocument(database, documentId);
    if (existingPinboard !== undefined) {
      assertPinboardWriteAck(await remove(existingPinboard));
    }
  } catch (error) {
    if (isDatabaseStatus(error, 409) || (await isPinboardStillPresent(database, documentId))) {
      try {
        await rollbackPinboardTombstone(
          database,
          tombstoneId,
          previousTombstone,
          writtenRevision,
          tombstone,
        );
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Pinboard deletion and tombstone rollback both failed",
        );
      }
    }
    throw error;
  }
  return tombstone;
}
