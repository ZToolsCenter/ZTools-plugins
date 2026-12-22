import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
  removeDocument,
} from "./clipboard-document-database";
import {
  isRecord,
  storedRecord,
  type StoredRecordDocument,
} from "./clipboard-record-codec";
import {
  entityRecordDocumentId,
  forgetRecordContentFingerprint,
  indexRecordContentFingerprint,
  legacyFingerprintDocumentId,
} from "./clipboard-record-identity";
import {
  managedBlobCandidateFromRecord,
  recordPendingReclaimBlobs,
} from "./blob-reclaim-ledger";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import { markRecordChanged, recordDocumentFor, rememberRecord } from "./record-index";
import type {
  CanonicalClipboardRecord,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";

export {
  findCanonicalRecordByFingerprint,
  findCanonicalRecordDocumentByItemId,
  hasCanonicalStoredDocumentForItemId,
  listCanonicalRecordsWithDocumentIds,
  type LocatedCanonicalRecordDocument,
} from "./clipboard-record-lookup";

const MAX_WRITE_CONFLICT_RETRIES = 3;

class RecordDocumentCollisionError extends Error {
  constructor() {
    super("Legacy fingerprint document is owned by another clipboard entity");
    this.name = "RecordDocumentCollisionError";
  }
}

class SyncedRecordSupersededError extends Error {
  constructor() {
    super("Synced record write was superseded by newer local state");
    this.name = "SyncedRecordSupersededError";
  }
}

/** Input for persisting a canonical clipboard record across legacy/entity-keyed docs. */
export type WriteCanonicalRecordInput = Readonly<{
  database: ZToolsDocumentDatabase;
  record: CanonicalClipboardRecord;
  preferEntityKey: boolean;
  now: () => number;
  legacyIdOf?: (fingerprint: string) => string;
  mergeExisting?: (
    current: CanonicalClipboardRecord | undefined,
    incoming: CanonicalClipboardRecord,
  ) => CanonicalClipboardRecord | undefined;
}>;

/** Result of persisting a canonical clipboard record document. */
export type WriteCanonicalRecordResult = Readonly<{
  documentId: string;
  record: CanonicalClipboardRecord;
  written: boolean;
  rev?: string;
}>;

function databaseWriteError(status: number): Error & { status: number; statusCode: number } {
  const message =
    status === 409
      ? "Database conflict"
      : status === 404
        ? "Document not found"
        : "Storage operation failed";
  return Object.assign(new Error(message), {
    name: "ZToolsDatabaseError",
    status,
    statusCode: status,
  });
}

function isFailedPutResult(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    !("_id" in value) &&
    (value.error === true ||
      value.ok === false ||
      value.name === "conflict" ||
      value.name === "not_found")
  );
}

function requireConfirmedPutRev(value: unknown, expectedId: string): string {
  if (isFailedPutResult(value)) {
    const status = isDatabaseStatus(value, 409)
      ? 409
      : isDatabaseStatus(value, 404)
        ? 404
        : 500;
    throw databaseWriteError(status);
  }
  if (!isRecord(value)) {
    throw databaseWriteError(500);
  }
  const allowedKeys = new Set(["ok", "id", "rev", "error"]);
  const hasUnknownKey = Object.keys(value).some((key) => !allowedKeys.has(key));
  const validRevision = typeof value.rev === "string" && value.rev.trim().length > 0;
  if (
    hasUnknownKey ||
    value.ok !== true ||
    value.id !== expectedId ||
    !validRevision ||
    ("error" in value && value.error !== false)
  ) {
    throw databaseWriteError(500);
  }
  return value.rev as string;
}

async function recordReplacedBlobWriteAhead(
  database: ZToolsDocumentDatabase,
  previousRecord: CanonicalClipboardRecord | undefined,
  nextRecord: CanonicalClipboardRecord,
  now: () => number,
  recordedKeys: Set<string>,
): Promise<void> {
  if (previousRecord === undefined) return;
  const oldBlob = managedBlobCandidateFromRecord(previousRecord);
  if (oldBlob === undefined) return;
  const nextBlob = managedBlobCandidateFromRecord(nextRecord);
  if (
    nextBlob !== undefined &&
    oldBlob.blobId === nextBlob.blobId &&
    oldBlob.filePath === nextBlob.filePath
  ) {
    return;
  }
  const key = `${oldBlob.blobId}\0${oldBlob.filePath}`;
  if (recordedKeys.has(key)) return;
  await recordPendingReclaimBlobs(database, [oldBlob], now);
  recordedKeys.add(key);
}

function hasForeignRecordOwner(document: unknown, expectedItemId: string): boolean {
  const parsed = storedRecord(document);
  if (parsed !== undefined) {
    return parsed.item.id !== expectedItemId;
  }
  return isRecord(document) && document.type === "pasteboard-pro-record";
}

async function resolvePutTarget(
  database: ZToolsDocumentDatabase,
  record: CanonicalClipboardRecord,
  preferEntityKey: boolean,
  legacyIdOf: (fingerprint: string) => string,
): Promise<string> {
  const itemId = record.item.id;
  const entityId = entityRecordDocumentId(itemId);
  const legacyId = legacyIdOf(record.item.contentFingerprint);

  let cachedDocument: unknown;
  const cachedId = recordDocumentFor(database, itemId);
  if (cachedId !== undefined) {
    cachedDocument = await getOptionalDocument(database, cachedId);
    const cachedRecord = storedRecord(cachedDocument);
    if (cachedRecord?.item.id === itemId) {
      return cachedId;
    }
  }

  if (entityId !== cachedId) {
    const entityRecord = storedRecord(await getOptionalDocument(database, entityId));
    if (entityRecord?.item.id === itemId) {
      return entityId;
    }
  }

  const legacyDocument =
    legacyId === cachedId ? cachedDocument : await getOptionalDocument(database, legacyId);
  const legacyRecord = storedRecord(legacyDocument);
  if (legacyRecord?.item.id === itemId) {
    return legacyId;
  }
  if (preferEntityKey || hasForeignRecordOwner(legacyDocument, itemId)) {
    return entityId;
  }
  return legacyId;
}

/**
 * Persist a canonical clipboard record without allowing distinct entities with
 * identical content fingerprints to overwrite each other's document, recording
 * replaced managed blobs write-ahead before mutating the record.
 *
 * @example
 * await writeCanonicalRecordDocument({ database, record, preferEntityKey: false, now: Date.now });
 */
export async function writeCanonicalRecordDocument(
  input: WriteCanonicalRecordInput,
): Promise<WriteCanonicalRecordResult> {
  const {
    database,
    record,
    preferEntityKey,
    now,
    legacyIdOf = legacyFingerprintDocumentId,
    mergeExisting,
  } = input;

  return await runDatabaseCommit(database, async () => {
    const entityId = entityRecordDocumentId(record.item.id);
    let writtenId = await resolvePutTarget(database, record, preferEntityKey, legacyIdOf);
    let previousRecord: CanonicalClipboardRecord | undefined;
    let previousRev: string | undefined;
    let committedRecord = record;
    let committedRev: string | undefined;
    const recordedBlobKeys = new Set<string>();

    const writeAt = async (documentId: string): Promise<void> => {
      for (let attempt = 0; attempt < MAX_WRITE_CONFLICT_RETRIES; attempt += 1) {
        const currentDocument = await getOptionalDocument(database, documentId);
        const revision = documentRevision(currentDocument);
        const currentRecord = storedRecord(currentDocument);
        if (hasForeignRecordOwner(currentDocument, record.item.id)) {
          throw new RecordDocumentCollisionError();
        }
        previousRecord = currentRecord;
        previousRev = revision;
        const resolvedRecord =
          mergeExisting === undefined ? record : mergeExisting(currentRecord, record);
        if (resolvedRecord === undefined) {
          throw new SyncedRecordSupersededError();
        }
        await recordReplacedBlobWriteAhead(
          database,
          currentRecord,
          resolvedRecord,
          now,
          recordedBlobKeys,
        );
        const nextDocument: StoredRecordDocument = {
          _id: documentId,
          ...(revision === undefined ? {} : { _rev: revision }),
          type: "pasteboard-pro-record",
          record: structuredClone(resolvedRecord),
        };
        try {
          committedRev = requireConfirmedPutRev(await database.put(nextDocument), documentId);
          committedRecord = resolvedRecord;
          return;
        } catch (error) {
          if (!isDatabaseStatus(error, 409) || attempt === MAX_WRITE_CONFLICT_RETRIES - 1) {
            const status = isDatabaseStatus(error, 409)
              ? 409
              : isDatabaseStatus(error, 404)
                ? 404
                : 500;
            throw databaseWriteError(status);
          }
        }
      }
      throw databaseWriteError(409);
    };

    try {
      await writeAt(writtenId);
    } catch (error) {
      if (error instanceof SyncedRecordSupersededError) {
        return {
          documentId: writtenId,
          record: previousRecord ?? record,
          written: false,
          ...(previousRev === undefined ? {} : { rev: previousRev }),
        };
      }
      if (!(error instanceof RecordDocumentCollisionError) || writtenId === entityId) {
        throw error;
      }
      writtenId = entityId;
      try {
        await writeAt(writtenId);
      } catch (retryError) {
        if (retryError instanceof SyncedRecordSupersededError) {
          return {
            documentId: writtenId,
            record: previousRecord ?? record,
            written: false,
            ...(previousRev === undefined ? {} : { rev: previousRev }),
          };
        }
        throw retryError;
      }
    }

    rememberRecord(database, committedRecord.item.id, writtenId);
    indexRecordContentFingerprint(database, writtenId, committedRecord);
    markRecordChanged(database, writtenId);
    return {
      documentId: writtenId,
      record: committedRecord,
      written: true,
      ...(committedRev === undefined ? {} : { rev: committedRev }),
    };
  });
}

/**
 * Perform a revision-guarded read-transform-write against an existing record,
 * re-reading the fresh document and re-evaluating `transform` on 409 conflicts
 * instead of overwriting concurrent cross-window edits with a stale snapshot.
 *
 * @example
 * await updateCanonicalRecordDocument({ database, itemId, locateDocumentId, now, transform });
 */
export async function updateCanonicalRecordDocument(input: Readonly<{
  database: ZToolsDocumentDatabase;
  itemId: string;
  locateDocumentId: (allowFullScan: boolean) => Promise<string | undefined>;
  now: () => number;
  transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined;
}>): Promise<WriteCanonicalRecordResult | undefined> {
  const { database, itemId, locateDocumentId, now, transform } = input;
  return await runDatabaseCommit(database, async () => {
    const recordedBlobKeys = new Set<string>();
    for (let attempt = 0; attempt < MAX_WRITE_CONFLICT_RETRIES; attempt += 1) {
      const documentId = await locateDocumentId(attempt > 0);
      if (documentId === undefined) return undefined;
      const currentDocument = await getOptionalDocument(database, documentId);
      const currentRecord = storedRecord(currentDocument);
      if (currentRecord === undefined || currentRecord.item.id !== itemId) {
        if (attempt === 0) continue;
        return undefined;
      }
      const expectedRev = documentRevision(currentDocument);
      const nextRecord = transform(currentRecord);
      if (nextRecord === undefined) {
        return {
          documentId,
          record: currentRecord,
          written: false,
          ...(expectedRev === undefined ? {} : { rev: expectedRev }),
        };
      }
      await recordReplacedBlobWriteAhead(
        database,
        currentRecord,
        nextRecord,
        now,
        recordedBlobKeys,
      );
      const nextDocument: StoredRecordDocument = {
        _id: documentId,
        ...(expectedRev === undefined ? {} : { _rev: expectedRev }),
        type: "pasteboard-pro-record",
        record: structuredClone(nextRecord),
      };
      try {
        const rev = requireConfirmedPutRev(await database.put(nextDocument), documentId);
        rememberRecord(database, nextRecord.item.id, documentId);
        indexRecordContentFingerprint(database, documentId, nextRecord);
        markRecordChanged(database, documentId);
        return { documentId, record: nextRecord, written: true, rev };
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === MAX_WRITE_CONFLICT_RETRIES - 1) {
          const status = isDatabaseStatus(error, 409)
            ? 409
            : isDatabaseStatus(error, 404)
              ? 404
              : 500;
          throw databaseWriteError(status);
        }
      }
    }
    throw databaseWriteError(409);
  });
}

/**
 * Remove a synced record document strictly by verified entity identity and
 * optional expected `_rev`, recording any managed blob write-ahead first.
 *
 * @example
 * await removeCanonicalSyncedRecord({ database, itemId, documentId, expectedRev, now: Date.now });
 */
export async function removeCanonicalSyncedRecord(input: Readonly<{
  database: ZToolsDocumentDatabase;
  itemId: string;
  documentId: string;
  expectedRev?: string;
  strictMatch: boolean;
  now: () => number;
}>): Promise<void> {
  const { database, itemId, documentId, expectedRev, strictMatch, now } = input;
  const document = await getOptionalDocument(database, documentId);
  if (document === undefined) {
    forgetRecordContentFingerprint(database, documentId);
    markRecordChanged(database, documentId);
    return;
  }
  const currentRecord = storedRecord(document);
  const currentRev = documentRevision(document);
  if (currentRecord?.item.id !== itemId) {
    if (strictMatch) throw databaseWriteError(409);
    return;
  }
  if (expectedRev !== undefined && currentRev !== expectedRev) {
    throw databaseWriteError(409);
  }
  const oldBlob = managedBlobCandidateFromRecord(currentRecord);
  if (oldBlob !== undefined) {
    await recordPendingReclaimBlobs(database, [oldBlob], now);
  }
  const removalTarget = expectedRev !== undefined ? { _id: documentId, _rev: expectedRev } : document;
  await removeDocument(database, removalTarget, documentId);
  forgetRecordContentFingerprint(database, documentId);
  markRecordChanged(database, documentId);
}
