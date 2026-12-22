import {
  documentRevision,
  documentsFromAllDocs,
  getOptionalDocument,
} from "./clipboard-document-database";
import {
  compareRecordsByActivity,
  isRecord,
  storedRecord,
} from "./clipboard-record-codec";
import {
  currentRecordContentFingerprint,
  entityRecordDocumentId,
  forgetRecordContentFingerprint,
  indexRecordContentFingerprint,
  lookupIndexedFingerprintDocuments,
  RECORD_DOCUMENT_PREFIX,
  replaceRecordContentIndex,
} from "./clipboard-record-identity";
import { recordDocumentFor, rememberRecord } from "./record-index";
import type {
  CanonicalClipboardRecord,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";

/** Located canonical record document with its database `_id` and `_rev`. */
export type LocatedCanonicalRecordDocument = Readonly<{
  documentId: string;
  record: CanonicalClipboardRecord;
  rev?: string;
}>;

/**
 * List all stored clipboard records with their actual document `_id` and `_rev`,
 * refreshing both item-ID and current-content fingerprint indexes.
 *
 * @example
 * const entries = await listCanonicalRecordsWithDocumentIds({ database, legacyIdOf });
 */
export async function listCanonicalRecordsWithDocumentIds(input: Readonly<{
  database: ZToolsDocumentDatabase;
  legacyIdOf: (fingerprint: string) => string;
}>): Promise<LocatedCanonicalRecordDocument[]> {
  const { database, legacyIdOf } = input;
  if (database.allDocs === undefined) {
    throw new TypeError("ZTools database does not expose allDocs");
  }
  const result = await database.allDocs({
    include_docs: true,
    startkey: RECORD_DOCUMENT_PREFIX,
    endkey: `${RECORD_DOCUMENT_PREFIX}\uffff`,
  });
  const entries = documentsFromAllDocs(
    result,
    "ZTools database returned invalid record rows",
  ).flatMap((document) => {
    const record = storedRecord(document);
    if (record === undefined) return [];
    const documentId =
      isRecord(document) && typeof document._id === "string"
        ? document._id
        : legacyIdOf(record.item.contentFingerprint);
    const rev = documentRevision(document);
    rememberRecord(database, record.item.id, documentId);
    return [{ documentId, record, ...(rev === undefined ? {} : { rev }) } as const];
  });
  replaceRecordContentIndex(database, entries);
  entries.sort((left, right) => compareRecordsByActivity(left.record, right.record));
  return entries;
}

/**
 * Resolve a stored clipboard record along with its actual database `_id` and
 * `_rev` across legacy fingerprint-keyed and entity-ID-keyed documents.
 *
 * @example
 * const located = await findCanonicalRecordDocumentByItemId({ database, itemId, legacyIdOf, listWithIds });
 */
export async function findCanonicalRecordDocumentByItemId(input: Readonly<{
  database: ZToolsDocumentDatabase;
  itemId: string;
  legacyIdOf: (fingerprint: string) => string;
  entityIdOf?: (itemId: string) => string;
  listWithIds: () => Promise<LocatedCanonicalRecordDocument[]>;
  knownFingerprint?: string;
  allowFullScan?: boolean;
}>): Promise<LocatedCanonicalRecordDocument | undefined> {
  const {
    database,
    itemId,
    legacyIdOf,
    entityIdOf = entityRecordDocumentId,
    listWithIds,
    knownFingerprint,
    allowFullScan,
  } = input;

  const inspect = async (
    documentId: string,
    shouldRemember: boolean,
  ): Promise<LocatedCanonicalRecordDocument | undefined> => {
    const document = await getOptionalDocument(database, documentId);
    const record = storedRecord(document);
    if (record?.item.id !== itemId) return undefined;
    if (shouldRemember) rememberRecord(database, itemId, documentId);
    indexRecordContentFingerprint(database, documentId, record);
    const rev = documentRevision(document);
    return { documentId, record, ...(rev === undefined ? {} : { rev }) };
  };

  const cachedId = recordDocumentFor(database, itemId);
  if (cachedId !== undefined) {
    const found = await inspect(cachedId, false);
    if (found !== undefined) return found;
  }
  const entityId = entityIdOf(itemId);
  if (entityId !== cachedId) {
    const found = await inspect(entityId, true);
    if (found !== undefined) return found;
  }
  if (knownFingerprint !== undefined) {
    const legacyId = legacyIdOf(knownFingerprint);
    if (legacyId !== cachedId && legacyId !== entityId) {
      const found = await inspect(legacyId, true);
      if (found !== undefined) return found;
    }
  }
  if (allowFullScan === false || database.allDocs === undefined) {
    return undefined;
  }
  return (await listWithIds()).find((entry) => entry.record.item.id === itemId);
}

/**
 * Look up a clipboard record whose current payload matches `fingerprint`,
 * checking the legacy fingerprint doc first and falling back to indexed or
 * scanned entity-keyed documents when edited records or collisions exist.
 *
 * @example
 * const record = await findCanonicalRecordByFingerprint({ database, fingerprint, listWithIds });
 */
export async function findCanonicalRecordByFingerprint(input: Readonly<{
  database: ZToolsDocumentDatabase;
  fingerprint: string;
  legacyIdOf: (fingerprint: string) => string;
  listWithIds: () => Promise<LocatedCanonicalRecordDocument[]>;
}>): Promise<CanonicalClipboardRecord | undefined> {
  const { database, fingerprint, legacyIdOf, listWithIds } = input;
  const legacyId = legacyIdOf(fingerprint);
  const legacyDocument = await getOptionalDocument(database, legacyId);
  const legacyRecord = storedRecord(legacyDocument);
  if (legacyRecord !== undefined) {
    rememberRecord(database, legacyRecord.item.id, legacyId);
    indexRecordContentFingerprint(database, legacyId, legacyRecord);
    if (currentRecordContentFingerprint(legacyRecord) === fingerprint) {
      return legacyRecord;
    }
  }

  const indexed = lookupIndexedFingerprintDocuments(database, fingerprint);
  if (indexed.documentIds.length > 0) {
    const matched: CanonicalClipboardRecord[] = [];
    for (const documentId of indexed.documentIds) {
      if (documentId === legacyId) continue;
      const candidate = storedRecord(await getOptionalDocument(database, documentId));
      if (candidate === undefined) {
        forgetRecordContentFingerprint(database, documentId);
        continue;
      }
      rememberRecord(database, candidate.item.id, documentId);
      indexRecordContentFingerprint(database, documentId, candidate);
      if (currentRecordContentFingerprint(candidate) === fingerprint) {
        matched.push(candidate);
      }
    }
    if (matched.length > 0) {
      matched.sort(compareRecordsByActivity);
      return matched[0];
    }
  }

  if (!indexed.loaded && database.allDocs !== undefined) {
    const entries = await listWithIds();
    const matched = entries.find(
      (entry) => currentRecordContentFingerprint(entry.record) === fingerprint,
    );
    if (matched !== undefined) {
      return matched.record;
    }
  }

  return undefined;
}

/**
 * Report whether any raw stored record document exists for `itemId`, even when
 * its origin metadata contains an unknown or malformed schema version.
 *
 * @example
 * const exists = await hasCanonicalStoredDocumentForItemId({ database, itemId, findRecord, readRawDocuments });
 */
export async function hasCanonicalStoredDocumentForItemId(input: Readonly<{
  database: ZToolsDocumentDatabase;
  itemId: string;
  findRecord: () => Promise<CanonicalClipboardRecord | undefined>;
  readRawDocuments: () => Promise<unknown[]>;
}>): Promise<boolean> {
  if ((await input.findRecord()) !== undefined) return true;
  if (input.database.allDocs === undefined) return false;
  const documents = await input.readRawDocuments();
  return documents.some(
    (doc) =>
      isRecord(doc) &&
      isRecord(doc.record) &&
      isRecord(doc.record.item) &&
      doc.record.item.id === input.itemId,
  );
}
