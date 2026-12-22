import type { PasteItem } from "@pasteboard-pro/core";

import {
  hostFilesContentFingerprint,
  hostTextContentFingerprint,
} from "./clipboard-host-normalization";
import type { CanonicalClipboardRecord } from "./clipboard-store-types";

export const RECORD_DOCUMENT_PREFIX = "pasteboard-pro:record:";
export const ENTITY_RECORD_DOCUMENT_PREFIX = "pasteboard-pro:record:item:";

const TEXT_FAMILY_KINDS: ReadonlySet<PasteItem["kind"]> = new Set([
  "text",
  "rich_text",
  "html",
  "url",
  "color",
]);

type DedupIndexState = {
  loaded: boolean;
  byFingerprint: Map<string, Set<string>>;
  fingerprintByDocId: Map<string, string>;
};

const dedupIndexes = new WeakMap<object, DedupIndexState>();

function getDedupIndex(database: object): DedupIndexState {
  let state = dedupIndexes.get(database);
  if (state === undefined) {
    state = {
      loaded: false,
      byFingerprint: new Map(),
      fingerprintByDocId: new Map(),
    };
    dedupIndexes.set(database, state);
  }
  return state;
}

/**
 * Legacy document ID keyed by capture content fingerprint.
 *
 * @example
 * legacyFingerprintDocumentId("fnv1a64:0123456789abcdef");
 */
export function legacyFingerprintDocumentId(contentFingerprint: string): string {
  return `${RECORD_DOCUMENT_PREFIX}${contentFingerprint}`;
}

/**
 * Stable entity-keyed document ID for clipboard records so distinct entities
 * with identical content fingerprints never overwrite the same DB document.
 *
 * @example
 * entityRecordDocumentId("ztools:item-1");
 */
export function entityRecordDocumentId(itemId: string): string {
  return `${ENTITY_RECORD_DOCUMENT_PREFIX}${encodeURIComponent(itemId)}`;
}

/**
 * Compute the current-content dedup fingerprint for an item's live payload,
 * distinct from the immutable capture `item.contentFingerprint` used by sync.
 *
 * @example
 * const fp = currentItemContentFingerprint(record.item);
 */
export function currentItemContentFingerprint(item: PasteItem): string {
  if (TEXT_FAMILY_KINDS.has(item.kind) && typeof item.payload.text === "string") {
    return hostTextContentFingerprint(item.payload.text);
  }
  if (item.kind === "files" && Array.isArray(item.payload.filePaths)) {
    return hostFilesContentFingerprint(item.payload.filePaths);
  }
  if (item.kind === "image" && item.payload.revision !== item.contentFingerprint) {
    return item.payload.revision;
  }
  return item.contentFingerprint;
}

/**
 * Compute the current-content dedup fingerprint for a canonical clipboard record.
 *
 * @example
 * const fp = currentRecordContentFingerprint(record);
 */
export function currentRecordContentFingerprint(
  record: CanonicalClipboardRecord,
): string {
  return currentItemContentFingerprint(record.item);
}

/**
 * Verify whether an existing PasteItem's current payload matches an incoming
 * host-captured PasteItem so edited records never hijack re-copies of their
 * original content.
 *
 * @example
 * if (itemMatchesIncomingContent(existing, incoming)) { ... }
 */
export function itemMatchesIncomingContent(
  existing: PasteItem,
  incoming: PasteItem,
): boolean {
  if (TEXT_FAMILY_KINDS.has(existing.kind) && TEXT_FAMILY_KINDS.has(incoming.kind)) {
    return (
      typeof existing.payload.text === "string" &&
      typeof incoming.payload.text === "string" &&
      existing.payload.text === incoming.payload.text &&
      existing.payload.html === incoming.payload.html
    );
  }
  if (existing.kind !== incoming.kind) {
    return false;
  }
  if (existing.kind === "files") {
    const left = existing.payload.filePaths;
    const right = incoming.payload.filePaths;
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => value === right[index])
    );
  }
  if (existing.kind === "image") {
    return (
      currentItemContentFingerprint(existing) === currentItemContentFingerprint(incoming) &&
      existing.contentFingerprint === incoming.contentFingerprint
    );
  }
  return (
    existing.contentFingerprint === incoming.contentFingerprint &&
    existing.payload.revision === incoming.payload.revision
  );
}

/**
 * Verify whether an existing canonical record's current payload matches an
 * incoming host-captured canonical record.
 *
 * @example
 * if (recordMatchesIncomingContent(existingRecord, incomingRecord)) { ... }
 */
export function recordMatchesIncomingContent(
  existing: CanonicalClipboardRecord,
  incoming: CanonicalClipboardRecord,
): boolean {
  return itemMatchesIncomingContent(existing.item, incoming.item);
}

/**
 * Register or update a document's current-content fingerprint in the per-DB
 * deduplication index.
 *
 * @example
 * indexRecordContentFingerprint(database, docId, record);
 */
export function indexRecordContentFingerprint(
  database: object,
  documentId: string,
  record: CanonicalClipboardRecord,
): void {
  const index = getDedupIndex(database);
  const nextFingerprint = currentRecordContentFingerprint(record);
  const previousFingerprint = index.fingerprintByDocId.get(documentId);
  if (previousFingerprint !== undefined && previousFingerprint !== nextFingerprint) {
    const previousBucket = index.byFingerprint.get(previousFingerprint);
    previousBucket?.delete(documentId);
    if (previousBucket !== undefined && previousBucket.size === 0) {
      index.byFingerprint.delete(previousFingerprint);
    }
  }
  index.fingerprintByDocId.set(documentId, nextFingerprint);
  let bucket = index.byFingerprint.get(nextFingerprint);
  if (bucket === undefined) {
    bucket = new Set();
    index.byFingerprint.set(nextFingerprint, bucket);
  }
  bucket.add(documentId);
}

/**
 * Remove a document from the per-DB current-content deduplication index.
 *
 * @example
 * forgetRecordContentFingerprint(database, docId);
 */
export function forgetRecordContentFingerprint(
  database: object,
  documentId: string,
): void {
  const index = dedupIndexes.get(database);
  if (index === undefined) return;
  const previousFingerprint = index.fingerprintByDocId.get(documentId);
  if (previousFingerprint === undefined) return;
  index.fingerprintByDocId.delete(documentId);
  const bucket = index.byFingerprint.get(previousFingerprint);
  bucket?.delete(documentId);
  if (bucket !== undefined && bucket.size === 0) {
    index.byFingerprint.delete(previousFingerprint);
  }
}

/**
 * Replace the per-DB deduplication index from a full record scan.
 *
 * @example
 * replaceRecordContentIndex(database, entries);
 */
export function replaceRecordContentIndex(
  database: object,
  entries: ReadonlyArray<Readonly<{ documentId: string; record: CanonicalClipboardRecord }>>,
): void {
  const index = getDedupIndex(database);
  index.byFingerprint.clear();
  index.fingerprintByDocId.clear();
  for (const { documentId, record } of entries) {
    indexRecordContentFingerprint(database, documentId, record);
  }
  index.loaded = true;
}

/**
 * Report whether the per-DB record content index has already been warmed by a
 * full `allDocs` scan.
 *
 * @example
 * if (isRecordContentIndexLoaded(database)) { ... }
 */
export function isRecordContentIndexLoaded(database: object): boolean {
  return dedupIndexes.get(database)?.loaded === true;
}

/**
 * Return indexed candidate document IDs for a current-content fingerprint.
 *
 * @example
 * const { loaded, documentIds } = lookupIndexedFingerprintDocuments(database, fp);
 */
export function lookupIndexedFingerprintDocuments(
  database: object,
  contentFingerprint: string,
): Readonly<{ loaded: boolean; documentIds: readonly string[] }> {
  const index = dedupIndexes.get(database);
  if (index === undefined) {
    return { loaded: false, documentIds: [] };
  }
  const bucket = index.byFingerprint.get(contentFingerprint);
  return {
    loaded: index.loaded,
    documentIds: bucket === undefined ? [] : [...bucket],
  };
}
