import {
  entityRecordDocumentId,
  forgetRecordContentFingerprint,
  indexRecordContentFingerprint,
  legacyFingerprintDocumentId,
} from "./clipboard-record-identity";
import {
  findCanonicalRecordByFingerprint,
  findCanonicalRecordDocumentByItemId,
  hasCanonicalStoredDocumentForItemId,
  listCanonicalRecordsWithDocumentIds,
  removeCanonicalSyncedRecord,
  updateCanonicalRecordDocument,
  writeCanonicalRecordDocument,
  type LocatedCanonicalRecordDocument,
} from "./clipboard-record-persistence";
import {
  reclaimPendingBlobs,
  recordPendingReclaimBlobs,
  type BlobReclaimResult,
  type PendingReclaimBlobInput,
  type RecordPendingReclaimOptions,
} from "./blob-reclaim-ledger";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import { readHostImageIdentity } from "./mirror-image-host-capture";
import { MirrorImageRetryJournal } from "./mirror-image-retry-journal";
import {
  PasteItemSchema,
  searchPasteItems,
  type PasteItem,
} from "@pasteboard-pro/core";
import {
  documentsFromAllDocs,
  getOptionalDocument,
  putWithConflictRetry,
} from "./clipboard-document-database";
import { rememberRecord, recordDocumentFor } from "./record-index";
import {
  isRecord,
  recordActivityTime,
  storedRecord,
} from "./clipboard-record-codec";
import { storedCursor } from "./clipboard-host-normalization";
import {
  readMirrorImageRetryBoundary,
  writeMirrorImageRetryBoundary,
} from "./mirror-image-retry-progress";
import {
  advanceHistoryClearBoundary,
  copyHistoryClearBoundary,
  readHistoryClearBoundary,
} from "./history-clear-boundary";
import type {
  CanonicalClipboardRecord,
  CanonicalClipboardStore,
  CanonicalStoreOptions,
  HistoryClearBoundary,
  HostCursor,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";

const CURSOR_DOCUMENT_ID = "pasteboard-pro:cursor:ztools-history";

type StoredCursorDocument = Readonly<{
  _id: string;
  _rev?: string;
  type: "pasteboard-pro-cursor";
  cursor: HostCursor;
}>;

export class ClipboardRecordStore implements CanonicalClipboardStore {
  readonly imageRetries: MirrorImageRetryJournal;
  protected readonly database: ZToolsDocumentDatabase;
  protected readonly deviceId: string;
  protected readonly now: () => number;
  protected readonly ready: Promise<void>;

  constructor(
    database: ZToolsDocumentDatabase,
    options: CanonicalStoreOptions = {},
  ) {
    this.database = database;
    this.deviceId = options.deviceId?.trim() || "ztools-local";
    this.now = options.now ?? Date.now;
    this.ready = options.ready ?? Promise.resolve();
    this.imageRetries = new MirrorImageRetryJournal(database, this.deviceId, this.ready, this.now);
  }

  async findRecordByFingerprint(
    fingerprint: string,
  ): Promise<CanonicalClipboardRecord | undefined> {
    await this.ready;
    return await findCanonicalRecordByFingerprint({
      database: this.database,
      fingerprint,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
      listWithIds: () => this.listRecordsWithDocumentIds(),
    });
  }

  async findByFingerprint(fingerprint: string): Promise<PasteItem | undefined> {
    return (await this.findRecordByFingerprint(fingerprint))?.item;
  }

  async put(record: CanonicalClipboardRecord): Promise<void> {
    await this.ready;
    await writeCanonicalRecordDocument({
      database: this.database,
      record,
      preferEntityKey: false,
      now: this.now,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
    });
  }

  /**
   * Insert a canonical clipboard record only if no record with the same
   * `item.id` already exists, returning `false` without overwriting on replay.
   *
   * @example
   * const created = await store.putIfAbsent(record);
   */
  async putIfAbsent(record: CanonicalClipboardRecord): Promise<boolean> {
    await this.ready;
    const result = await writeCanonicalRecordDocument({
      database: this.database,
      record,
      preferEntityKey: false,
      now: this.now,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
      mergeExisting: (current, incoming) => (current === undefined ? incoming : undefined),
    });
    return result.written;
  }

  /**
   * Atomically update an existing record using revision-guarded CAS retries so
   * cross-window 409 conflicts re-read and re-evaluate `transform` cleanly.
   *
   * @example
   * await store.updateRecordByItemId(id, (current) => ({ ...current, ... }));
   */
  async updateRecordByItemId(
    itemId: string,
    transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
  ): Promise<CanonicalClipboardRecord | undefined> {
    await this.ready;
    const result = await updateCanonicalRecordDocument({
      database: this.database,
      itemId,
      locateDocumentId: async () => (await this.findRecordDocumentByItemId(itemId))?.documentId,
      now: this.now,
      transform,
    });
    return result?.record;
  }

  /**
   * Persist a synced clipboard record using stable entity-ID document keying
   * for new entities while updating existing legacy documents in place.
   *
   * @example
   * await store.putSyncedRecord(record);
   */
  async putSyncedRecord(record: CanonicalClipboardRecord): Promise<void> {
    await this.ready;
    await writeCanonicalRecordDocument({
      database: this.database,
      record,
      preferEntityKey: true,
      now: this.now,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
    });
  }

  async putSyncedItem(item: PasteItem): Promise<void> {
    await runDatabaseCommit(this.database, async () => {
      const current = await this.findRecordByItemId(item.id);
      await this.putSyncedRecord({
        item: PasteItemSchema.parse(item),
        origin:
          current !== undefined &&
          current.item.payload.revision === item.payload.revision
            ? current.origin
            : ({
                host: "sync",
                remoteAvailable:
                  item.kind !== "image" &&
                  item.kind !== "pdf" &&
                  item.kind !== "files",
              } as const),
        ...(current?.activityAt === undefined ? {} : { activityAt: current.activityAt }),
      });
    });
  }

  async attachSyncedBlob(
    itemId: string,
    blobId: string,
    imagePath: string,
    blobBytes: number,
  ): Promise<boolean> {
    await this.ready;
    const result = await updateCanonicalRecordDocument({
      database: this.database,
      itemId,
      locateDocumentId: async () => (await this.findRecordDocumentByItemId(itemId))?.documentId,
      now: this.now,
      transform: (current) => {
        if (current.item.payload.blobId !== blobId) return undefined;
        return {
          item: current.item,
          origin:
            current.origin.host === "ztools"
              ? current.origin
              : {
                  host: "sync",
                  remoteAvailable: true,
                  ...(current.origin.hostCapture?.editedBlobId === blobId &&
                  readHostImageIdentity(current) !== undefined
                    ? { hostCapture: current.origin.hostCapture }
                    : {}),
                  imagePath,
                  blobBytes,
                  pluginBlobId: blobId,
                },
          ...(current.activityAt === undefined ? {} : { activityAt: current.activityAt }),
        };
      },
    });
    return result?.written === true;
  }

  async removeSyncedItem(
    itemId: string,
    expected?: Readonly<{ documentId: string; rev?: string }>,
  ): Promise<void> {
    if (this.database.remove === undefined) {
      throw new TypeError("ZTools database does not expose remove");
    }
    await runDatabaseCommit(this.database, async () => {
      const located =
        expected !== undefined
          ? { documentId: expected.documentId, rev: expected.rev }
          : await this.findRecordDocumentByItemId(itemId);
      if (located === undefined) return;
      await removeCanonicalSyncedRecord({
        database: this.database,
        itemId,
        documentId: located.documentId,
        ...(expected?.rev === undefined ? {} : { expectedRev: expected.rev }),
        strictMatch: expected !== undefined,
        now: this.now,
      });
    });
  }

  /**
   * Persist orphaned managed blob candidates into the pending-reclaim ledger.
   *
   * @example
   * await store.recordPendingBlobReclaim([{ blobId, filePath }]);
   */
  async recordPendingBlobReclaim(
    blobs: readonly PendingReclaimBlobInput[],
    options?: RecordPendingReclaimOptions,
  ): Promise<void> {
    await this.ready;
    await recordPendingReclaimBlobs(this.database, blobs, this.now, options);
  }

  /**
   * Reclaim any unreferenced managed blobs recorded in the persistent ledger.
   *
   * @example
   * await store.reclaimPendingBlobs({ delete: (blob) => repo.deleteLocalBlob(blob) });
   */
  async reclaimPendingBlobs(
    blobStore: Readonly<{ delete(input: PendingReclaimBlobInput): Promise<void> }>,
  ): Promise<BlobReclaimResult> {
    await this.ready;
    return await reclaimPendingBlobs({
      database: this.database,
      listRecords: () => this.listRecords(),
      deleteBlob: (blob) => blobStore.delete(blob),
    });
  }

  async getCursor(): Promise<HostCursor | undefined> {
    await this.ready;
    return storedCursor(
      await getOptionalDocument(this.database, CURSOR_DOCUMENT_ID),
    );
  }

  async setCursor(cursor: HostCursor): Promise<void> {
    await this.ready;
    await putWithConflictRetry(
      this.database,
      CURSOR_DOCUMENT_ID,
      (revision) => ({
        _id: CURSOR_DOCUMENT_ID,
        ...(revision === undefined ? {} : { _rev: revision }),
        type: "pasteboard-pro-cursor",
        cursor: { ...cursor },
      } satisfies StoredCursorDocument),
    );
  }

  async getImageRetryBoundary(): Promise<HostCursor | undefined> {
    await this.ready;
    return readMirrorImageRetryBoundary(this.database);
  }

  async setImageRetryBoundary(boundary: HostCursor | undefined): Promise<void> {
    await this.ready;
    await writeMirrorImageRetryBoundary(this.database, boundary);
  }

  async getHistoryClearBoundary(): Promise<HistoryClearBoundary | undefined> {
    await this.ready;
    return readHistoryClearBoundary(this.database, this.deviceId);
  }

  async advanceHistoryClearBoundary(boundary: HistoryClearBoundary): Promise<void> {
    const ownedBoundary = copyHistoryClearBoundary(boundary);
    await this.ready;
    await advanceHistoryClearBoundary(this.database, this.deviceId, ownedBoundary);
  }

  async readHistoryDocuments(): Promise<unknown[]> {
    await this.ready;
    if (this.database.allDocs === undefined) {
      throw new TypeError("ZTools database does not expose allDocs");
    }
    const result = await this.database.allDocs({
      include_docs: true,
      startkey: "pasteboard-pro:record:",
      endkey: "pasteboard-pro:record:\uffff",
    });
    const documents = documentsFromAllDocs(
      result,
      "ZTools database returned invalid record rows",
    );
    // Only inspect IDs here. Full schema validation and search run in the worker.
    for (let offset = 0; offset < documents.length; offset += 500) {
      for (const document of documents.slice(offset, offset + 500)) {
        if (
          !isRecord(document) ||
          typeof document._id !== "string" ||
          !isRecord(document.record) ||
          !isRecord(document.record.item) ||
          typeof document.record.item.id !== "string"
        ) {
          continue;
        }
        rememberRecord(this.database, document.record.item.id, document._id);
      }
      if (offset + 500 < documents.length) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return documents;
  }

  async readHistoryChanges(ids: readonly string[]): Promise<unknown[]> {
    await this.ready;
    const documents: unknown[] = [];
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = await Promise.all(
        ids
          .slice(offset, offset + 50)
          .map((id) => getOptionalDocument(this.database, id)),
      );
      for (let index = 0; index < batch.length; index += 1) {
        const document = batch[index];
        const requestedId = ids[offset + index]!;
        const record = storedRecord(document);
        if (record !== undefined && isRecord(document) && typeof document._id === "string") {
          rememberRecord(this.database, record.item.id, document._id);
          indexRecordContentFingerprint(this.database, document._id, record);
          documents.push(document);
        } else {
          forgetRecordContentFingerprint(this.database, requestedId);
        }
      }
    }
    return documents;
  }

  private async listRecordsWithDocumentIds(): Promise<LocatedCanonicalRecordDocument[]> {
    await this.ready;
    return await listCanonicalRecordsWithDocumentIds({
      database: this.database,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
    });
  }

  async listRecords(): Promise<CanonicalClipboardRecord[]> {
    return (await this.listRecordsWithDocumentIds()).map((entry) => entry.record);
  }

  async search(
    query: string,
    limit: number,
  ): Promise<Readonly<{ items: PasteItem[]; total: number }>> {
    return (await this.searchWithRecords(query, limit)).result;
  }

  async searchWithRecords(query: string, limit: number): Promise<Readonly<{
    result: Readonly<{ items: PasteItem[]; total: number }>;
    records: CanonicalClipboardRecord[];
  }>> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
      throw new RangeError("Search limit must be an integer between 1 and 10000");
    }
    const records = await this.listRecords();
    const activityTimes = new WeakMap(
      records.map((record) => [record.item, recordActivityTime(record)] as const),
    );
    const matched = searchPasteItems(
      records.map((record) => record.item),
      query,
      {
        recencyTimestamp: (item) => activityTimes.get(item) ?? Date.parse(item.copiedAt),
      },
    );
    return { result: { items: matched.slice(0, limit), total: matched.length }, records };
  }

  /**
   * Return the cached database document ID for an item if already indexed.
   *
   * @example
   * const docId = store.getRecordDocumentId(item.id);
   */
  getRecordDocumentId(itemId: string): string | undefined {
    return recordDocumentFor(this.database, itemId);
  }

  /**
   * Resolve both the stored record and its actual database document `_id` and `_rev`
   * across legacy fingerprint-keyed and entity-ID-keyed documents.
   *
   * @example
   * const located = await store.findRecordDocumentByItemId("ztools:1");
   */
  async findRecordDocumentByItemId(
    itemId: string,
    options: Readonly<{ knownFingerprint?: string; allowFullScan?: boolean }> = {},
  ): Promise<LocatedCanonicalRecordDocument | undefined> {
    await this.ready;
    return await findCanonicalRecordDocumentByItemId({
      database: this.database,
      itemId,
      legacyIdOf: (fp) => this.recordDocumentId(fp),
      entityIdOf: (id) => this.entityDocumentId(id),
      listWithIds: () => this.listRecordsWithDocumentIds(),
      ...(options.knownFingerprint === undefined
        ? {}
        : { knownFingerprint: options.knownFingerprint }),
      ...(options.allowFullScan === undefined ? {} : { allowFullScan: options.allowFullScan }),
    });
  }

  async findRecordByItemId(
    itemId: string,
    options?: Readonly<{ knownFingerprint?: string; allowFullScan?: boolean }>,
  ): Promise<CanonicalClipboardRecord | undefined> {
    return (await this.findRecordDocumentByItemId(itemId, options))?.record;
  }

  async hasStoredDocumentForItemId(itemId: string): Promise<boolean> {
    await this.ready;
    return await hasCanonicalStoredDocumentForItemId({
      database: this.database,
      itemId,
      findRecord: () => this.findRecordByItemId(itemId),
      readRawDocuments: () => this.readHistoryDocuments(),
    });
  }

  protected entityDocumentId(itemId: string): string {
    return entityRecordDocumentId(itemId);
  }

  protected recordDocumentId(fingerprint: string): string {
    return legacyFingerprintDocumentId(fingerprint);
  }

  protected validTimestamp(): number {
    const value = this.now();
    if (!Number.isSafeInteger(value) || !Number.isFinite(new Date(value).getTime())) {
      throw new RangeError("Canonical store clock returned an invalid timestamp");
    }
    return value;
  }
}
