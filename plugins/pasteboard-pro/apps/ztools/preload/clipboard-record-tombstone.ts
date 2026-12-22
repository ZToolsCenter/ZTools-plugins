import type { HybridClock } from "@pasteboard-pro/core";

import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
  putWithConflictRetry,
  removeDocument,
} from "./clipboard-document-database";
import { isRecord } from "./clipboard-record-codec";
import type { ZToolsDocumentDatabase } from "./clipboard-store-types";

/** Sync tombstone persisted when deleting a paste item locally. */
export type PasteItemTombstone = Readonly<{
  id: string;
  entityType: "paste_item";
  deleted: true;
  deletedAt: string;
  sourceDeviceId: string;
  clock: HybridClock;
}>;

function matchesWrittenTombstone(
  document: unknown,
  expected: PasteItemTombstone,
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

/**
 * Persist a paste-item deletion tombstone with 409 conflict retry, capturing
 * the previous tombstone document and written revision for conditional rollback.
 *
 * @example
 * const written = await writePasteItemTombstone(database, tombstoneId, tombstone);
 */
export async function writePasteItemTombstone(
  database: ZToolsDocumentDatabase,
  tombstoneId: string,
  tombstone: PasteItemTombstone,
): Promise<Readonly<{ previousTombstone: unknown; writtenRevision: string | undefined }>> {
  let previousTombstone: unknown;
  let writtenRevision: string | undefined;
  const trackedDatabase: ZToolsDocumentDatabase = {
    get: (id) => database.get(id),
    put: async (document) => {
      const result = await database.put(document);
      if (isRecord(result) && typeof result.rev === "string" && result.rev.trim().length > 0) {
        writtenRevision = result.rev;
      }
      return result;
    },
  };
  await putWithConflictRetry(trackedDatabase, tombstoneId, (revision, currentDocument) => {
    previousTombstone =
      currentDocument === undefined ? undefined : structuredClone(currentDocument);
    writtenRevision = undefined;
    return {
      _id: tombstoneId,
      ...(revision === undefined ? {} : { _rev: revision }),
      type: "pasteboard-pro-tombstone",
      tombstone: structuredClone(tombstone),
    };
  });
  return { previousTombstone, writtenRevision };
}

/**
 * Conditionally roll back a newly written paste-item tombstone only if it has
 * not been superseded by a concurrent tombstone write.
 *
 * @example
 * await rollbackPasteItemTombstone(database, tombstoneId, prev, rev, written);
 */
export async function rollbackPasteItemTombstone(
  database: ZToolsDocumentDatabase,
  tombstoneId: string,
  previousTombstone: unknown,
  writtenRevision: string | undefined,
  writtenTombstone: PasteItemTombstone,
): Promise<void> {
  const currentTombstone = await getOptionalDocument(database, tombstoneId);
  if (currentTombstone === undefined) return;
  const currentRevision = documentRevision(currentTombstone);
  if (writtenRevision !== undefined && currentRevision !== writtenRevision) return;
  if (!matchesWrittenTombstone(currentTombstone, writtenTombstone)) return;
  try {
    if (!isRecord(previousTombstone)) {
      await removeDocument(database, currentTombstone, tombstoneId);
      return;
    }
    const { _rev: _previousRevision, ...previousWithoutRev } = previousTombstone;
    const result = await database.put({
      ...previousWithoutRev,
      _id: tombstoneId,
      ...(currentRevision === undefined ? {} : { _rev: currentRevision }),
    });
    if (isRecord(result) && (result.error === true || result.ok === false)) {
      if (isDatabaseStatus(result, 409)) return;
      throw new Error("Tombstone rollback write was rejected");
    }
  } catch (error) {
    if (isDatabaseStatus(error, 409)) return;
    throw error;
  }
}
