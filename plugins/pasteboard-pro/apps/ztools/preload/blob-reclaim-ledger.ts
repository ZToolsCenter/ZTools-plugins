import { realpath } from "node:fs/promises";
import path from "node:path";

import {
  getOptionalDocument,
  putWithConflictRetry,
} from "./clipboard-document-database";
import type {
  CanonicalClipboardRecord,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";
import { runDatabaseCommit } from "./clipboard-write-coordinator";

export const BLOB_RECLAIM_LEDGER_DOCUMENT_ID = "pasteboard-pro:blob-reclaim-ledger";
const BLOB_RECLAIM_LEDGER_TYPE = "pasteboard-pro-blob-reclaim-ledger";
export const MAX_PENDING_RECLAIM_ENTRIES = 10_000;

/** Raised when the pending blob reclaim ledger remains full even after active reclamation. */
export class BlobReclaimLedgerCapacityError extends Error {
  readonly code = "blob-reclaim-ledger-capacity";
  readonly capacity: number;
  readonly attemptedEntries: number;

  constructor(capacity: number, attemptedEntries: number) {
    super(
      `Blob reclaim ledger capacity (${capacity}) exceeded with ${attemptedEntries} pending entries`,
    );
    this.name = "BlobReclaimLedgerCapacityError";
    this.capacity = capacity;
    this.attemptedEntries = attemptedEntries;
  }
}

/** Options controlling capacity enforcement when recording pending blob reclaims. */
export type RecordPendingReclaimOptions = Readonly<{
  maxEntries?: number;
  reclaimBeforeReject?: () => Promise<BlobReclaimResult | void>;
}>;

const registeredBlobReclaimers = new WeakMap<object, () => Promise<BlobReclaimResult | void>>();
const activeReclaimSweepDatabases = new WeakSet<object>();

/**
 * Register a default active blob reclaimer for `database` so capacity-bound
 * write-ahead ledger writes can reclaim unreferenced blobs before failing.
 *
 * @example
 * registerDatabaseBlobReclaimer(database, () => store.reclaimPendingBlobs(blobStore));
 */
export function registerDatabaseBlobReclaimer(
  database: object,
  reclaimer: () => Promise<BlobReclaimResult | void>,
): void {
  registeredBlobReclaimers.set(database, reclaimer);
}

/** A managed blob queued for orphan reclamation once zero records reference it. */
export type PendingReclaimBlob = Readonly<{
  blobId: string;
  filePath: string;
  enqueuedAt: string;
}>;

/** Input identifying a candidate managed blob to record for reclamation. */
export type PendingReclaimBlobInput = Readonly<{
  blobId: string;
  filePath: string;
}>;

/** Summary of a pending-reclaim blob sweep. */
export type BlobReclaimResult = Readonly<{
  reclaimed: number;
  deferred: number;
  failures: Array<Readonly<{ blobId: string; filePath: string; error: string }>>;
}>;

type BlobReclaimLedgerDocument = Readonly<{
  _id: typeof BLOB_RECLAIM_LEDGER_DOCUMENT_ID;
  _rev?: string;
  type: typeof BLOB_RECLAIM_LEDGER_TYPE;
  schemaVersion: 1;
  entries: readonly PendingReclaimBlob[];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function pendingReclaimKey(entry: PendingReclaimBlobInput): string {
  return `${entry.blobId}\0${entry.filePath}`;
}

function normalizeCandidate(
  candidate: PendingReclaimBlobInput,
  enqueuedAt: string,
): PendingReclaimBlob | undefined {
  const blobId = typeof candidate.blobId === "string" ? candidate.blobId.trim() : "";
  const filePath = typeof candidate.filePath === "string" ? candidate.filePath.trim() : "";
  if (blobId.length === 0 || filePath.length === 0) {
    return undefined;
  }
  return { blobId, filePath, enqueuedAt };
}

function parseLedgerEntries(value: unknown): PendingReclaimBlob[] {
  if (
    !isRecord(value) ||
    value._id !== BLOB_RECLAIM_LEDGER_DOCUMENT_ID ||
    value.type !== BLOB_RECLAIM_LEDGER_TYPE ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.entries)
  ) {
    return [];
  }
  const byKey = new Map<string, PendingReclaimBlob>();
  for (const item of value.entries) {
    if (
      !isRecord(item) ||
      typeof item.blobId !== "string" ||
      typeof item.filePath !== "string" ||
      typeof item.enqueuedAt !== "string"
    ) {
      continue;
    }
    const normalized = normalizeCandidate(
      { blobId: item.blobId, filePath: item.filePath },
      item.enqueuedAt,
    );
    if (normalized === undefined) {
      continue;
    }
    const key = pendingReclaimKey(normalized);
    if (!byKey.has(key)) {
      byKey.set(key, normalized);
    }
  }
  return [...byKey.values()];
}

/**
 * Extract a managed blob candidate from a canonical record if one is bound.
 *
 * @example
 * const candidate = managedBlobCandidateFromRecord(record);
 */
export function managedBlobCandidateFromRecord(
  record: CanonicalClipboardRecord,
): PendingReclaimBlobInput | undefined {
  const blobId = record.origin.pluginBlobId;
  const filePath = record.origin.imagePath;
  if (
    typeof blobId !== "string" ||
    blobId.trim().length === 0 ||
    typeof filePath !== "string" ||
    filePath.trim().length === 0
  ) {
    return undefined;
  }
  return { blobId, filePath };
}

/**
 * Read all pending-reclaim managed blob entries persisted in the database.
 *
 * @example
 * const entries = await listPendingReclaimBlobs(database);
 */
export async function listPendingReclaimBlobs(
  database: ZToolsDocumentDatabase,
): Promise<PendingReclaimBlob[]> {
  if (typeof database.get !== "function") {
    return [];
  }
  const document = await getOptionalDocument(database, BLOB_RECLAIM_LEDGER_DOCUMENT_ID);
  return parseLedgerEntries(document);
}

/**
 * Persist one or more managed blob candidates into the pending-reclaim ledger.
 *
 * @example
 * await recordPendingReclaimBlobs(database, [{ blobId: "blob-1", filePath: "/blobs/a.png" }]);
 */
export async function recordPendingReclaimBlobs(
  database: ZToolsDocumentDatabase,
  candidates: readonly PendingReclaimBlobInput[],
  now: () => number = Date.now,
  options: RecordPendingReclaimOptions = {},
): Promise<void> {
  if (candidates.length === 0 || typeof database.get !== "function" || typeof database.put !== "function") {
    return;
  }
  const maxEntries = options.maxEntries ?? MAX_PENDING_RECLAIM_ENTRIES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("Blob reclaim ledger capacity must be a positive integer");
  }
  const enqueuedAt = new Date(now()).toISOString();
  const normalized = candidates
    .map((candidate) => normalizeCandidate(candidate, enqueuedAt))
    .filter((entry): entry is PendingReclaimBlob => entry !== undefined);
  if (normalized.length === 0) {
    return;
  }

  const writeLedger = async (): Promise<void> => {
    await runDatabaseCommit(database, async () => {
      await putWithConflictRetry(database, BLOB_RECLAIM_LEDGER_DOCUMENT_ID, (revision, current) => {
        const merged = new Map<string, PendingReclaimBlob>();
        for (const existing of parseLedgerEntries(current)) {
          merged.set(pendingReclaimKey(existing), existing);
        }
        for (const entry of normalized) {
          const key = pendingReclaimKey(entry);
          if (!merged.has(key)) {
            merged.set(key, entry);
          }
        }
        if (merged.size > maxEntries) {
          throw new BlobReclaimLedgerCapacityError(maxEntries, merged.size);
        }
        const entries = [...merged.values()];
        return {
          _id: BLOB_RECLAIM_LEDGER_DOCUMENT_ID,
          ...(revision === undefined ? {} : { _rev: revision }),
          type: BLOB_RECLAIM_LEDGER_TYPE,
          schemaVersion: 1,
          entries,
        } satisfies BlobReclaimLedgerDocument;
      });
    });
  };

  try {
    await writeLedger();
  } catch (error) {
    if (!(error instanceof BlobReclaimLedgerCapacityError)) {
      throw error;
    }
    const reclaimer = options.reclaimBeforeReject ?? registeredBlobReclaimers.get(database);
    if (reclaimer === undefined || activeReclaimSweepDatabases.has(database)) {
      throw error;
    }
    activeReclaimSweepDatabases.add(database);
    try {
      await reclaimer();
    } finally {
      activeReclaimSweepDatabases.delete(database);
    }
    await writeLedger();
  }
}

async function resolveCanonicalPath(filePath: string): Promise<string | undefined> {
  try {
    return await realpath(filePath);
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    return path.resolve(filePath);
  }
}

/**
 * Attempt to unlink pending-reclaim blobs that are no longer referenced by any
 * surviving clipboard record, removing only successfully reclaimed entries from
 * the persistent ledger while keeping referenced or failed entries for retry.
 *
 * @example
 * await reclaimPendingBlobs({ database, listRecords, deleteBlob });
 */
export async function reclaimPendingBlobs(input: Readonly<{
  database: ZToolsDocumentDatabase;
  listRecords: () => Promise<readonly CanonicalClipboardRecord[]>;
  deleteBlob: (blob: PendingReclaimBlobInput) => Promise<void>;
}>): Promise<BlobReclaimResult> {
  const { database, listRecords, deleteBlob } = input;
  const pending = await listPendingReclaimBlobs(database);
  if (pending.length === 0) {
    return { reclaimed: 0, deferred: 0, failures: [] };
  }

  const liveRecords = await listRecords();
  const referencedBlobIds = new Set<string>();
  const referencedPaths = new Set<string>();
  const canonicalPaths = new Set<string>();

  for (const record of liveRecords) {
    if (record.origin.pluginBlobId !== undefined) {
      referencedBlobIds.add(record.origin.pluginBlobId);
    }
    if (record.item.payload.blobId !== undefined) {
      referencedBlobIds.add(record.item.payload.blobId);
    }
    if (record.origin.imagePath !== undefined) {
      referencedPaths.add(record.origin.imagePath);
      referencedPaths.add(path.resolve(record.origin.imagePath));
      const canonical = await resolveCanonicalPath(record.origin.imagePath);
      if (canonical !== undefined) {
        canonicalPaths.add(canonical);
      }
    }
  }

  const reclaimedKeys = new Set<string>();
  const failures: Array<Readonly<{ blobId: string; filePath: string; error: string }>> = [];
  let deferred = 0;

  for (const entry of pending) {
    const resolvedEntryPath = path.resolve(entry.filePath);
    const canonicalEntryPath = await resolveCanonicalPath(entry.filePath);
    const isReferenced =
      referencedBlobIds.has(entry.blobId) ||
      referencedPaths.has(entry.filePath) ||
      referencedPaths.has(resolvedEntryPath) ||
      (canonicalEntryPath !== undefined && canonicalPaths.has(canonicalEntryPath));
    if (isReferenced) {
      deferred += 1;
      continue;
    }

    try {
      await deleteBlob({ blobId: entry.blobId, filePath: entry.filePath });
      reclaimedKeys.add(pendingReclaimKey(entry));
    } catch (error) {
      failures.push({
        blobId: entry.blobId,
        filePath: entry.filePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (reclaimedKeys.size > 0 && typeof database.put === "function") {
    await runDatabaseCommit(database, async () => {
      await putWithConflictRetry(database, BLOB_RECLAIM_LEDGER_DOCUMENT_ID, (revision, current) => {
        const remaining = parseLedgerEntries(current).filter(
          (entry) => !reclaimedKeys.has(pendingReclaimKey(entry)),
        );
        return {
          _id: BLOB_RECLAIM_LEDGER_DOCUMENT_ID,
          ...(revision === undefined ? {} : { _rev: revision }),
          type: BLOB_RECLAIM_LEDGER_TYPE,
          schemaVersion: 1,
          entries: remaining,
        } satisfies BlobReclaimLedgerDocument;
      });
    });
  }

  return { reclaimed: reclaimedKeys.size, deferred, failures };
}
