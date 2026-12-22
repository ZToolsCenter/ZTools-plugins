import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  compareClock,
  mergeEntity,
  type Tombstone,
} from "@pasteboard-pro/sync-protocol";

import { registerDatabaseBlobReclaimer } from "./blob-reclaim-ledger";
import { isDatabaseStatus } from "./clipboard-document-database";
import {
  documentsFromAllDocs,
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type ZToolsDocumentDatabase,
} from "./clipboard-store";
import {
  getDatabaseWriteGeneration,
  runDatabaseCommit,
} from "./clipboard-write-coordinator";
import { ZToolsPinboardStore } from "./pinboard-store";
import {
  deleteManagedSyncBlobFile,
  MAX_SYNC_BLOB_BYTES,
  readBoundedImageBytes,
  writeVerifiedSyncBlobFile,
} from "./sync-blob-files";
import {
  commitSyncedPasteItem,
  commitSyncedPinboard,
  commitSyncedTombstone,
  parseStoredTombstone,
  TOMBSTONE_PREFIX,
} from "./sync-entity-commit";
import type { SyncBlob, SyncEntity, SyncEntityRepository } from "./sync-runtime";
import {
  ZToolsWindowPreferencesStore,
  type SyncedWindowPreferences,
} from "./window-preferences";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function missingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function identity(entity: SyncEntity): string {
  if ("deleted" in entity) return `${entity.entityType}\0${entity.id}`;
  if ("entityType" in entity) return `${entity.entityType}\0${entity.id}`;
  return `${"kind" in entity ? "paste_item" : "pinboard"}\0${entity.id}`;
}

function isWindowPreferences(
  entity: SyncEntity,
): entity is SyncedWindowPreferences {
  return !("deleted" in entity) && "entityType" in entity;
}

type BlobRecordLocation = {
  itemId: string;
  host: CanonicalClipboardRecord["origin"]["host"];
  mediaType?: string;
  imagePath?: string;
};

export class ZToolsSyncEntityRepository implements SyncEntityRepository {
  private readonly clipboard: ZToolsCanonicalClipboardStore;
  private readonly pinboards: ZToolsPinboardStore;
  private readonly preferences: ZToolsWindowPreferencesStore;
  private blobLookupByBlobId: Map<string, BlobRecordLocation[]> | undefined;
  private blobLookupVersion = -1;
  private readonly blobIdByItemId = new Map<string, string>();

  constructor(
    private readonly database: ZToolsDocumentDatabase,
    deviceId: string,
    private readonly blobRoot = path.join(
      os.homedir(),
      ".pasteboard-pro",
      "ztools",
      "blobs",
    ),
    private readonly legacyBlobRoots: readonly string[] = [],
    private readonly ready: Promise<void> = Promise.resolve(),
  ) {
    this.clipboard = new ZToolsCanonicalClipboardStore(database, { deviceId });
    this.pinboards = new ZToolsPinboardStore(database, { deviceId });
    this.preferences = new ZToolsWindowPreferencesStore(database, { deviceId });
    registerDatabaseBlobReclaimer(database, () =>
      this.clipboard.reclaimPendingBlobs({
        delete: (blob) => this.deleteLocalBlob(blob),
      }),
    );
  }

  private async tombstones(): Promise<Tombstone[]> {
    if (this.database.allDocs === undefined) return [];
    const result = await this.database.allDocs({
      include_docs: true,
      startkey: TOMBSTONE_PREFIX,
      endkey: `${TOMBSTONE_PREFIX}\uffff`,
    });
    return documentsFromAllDocs(
      result,
      "ZTools database returned invalid tombstone rows",
    ).flatMap((document) => {
      const tombstone = parseStoredTombstone(document);
      return tombstone !== undefined ? [tombstone] : [];
    });
  }

  private indexBlobRecords(records: readonly CanonicalClipboardRecord[]): void {
    const nextLookup = new Map<string, BlobRecordLocation[]>();
    this.blobIdByItemId.clear();

    for (const record of records) {
      const blobId = record.item.payload.blobId;
      if (blobId === undefined) continue;
      this.blobIdByItemId.set(record.item.id, blobId);
      const bucket = nextLookup.get(blobId) ?? [];
      bucket.push({
        itemId: record.item.id,
        host: record.origin.host,
        ...(record.item.payload.mediaType === undefined
          ? {}
          : { mediaType: record.item.payload.mediaType }),
        ...(record.origin.imagePath === undefined
          ? {}
          : { imagePath: record.origin.imagePath }),
      });
      nextLookup.set(blobId, bucket);
    }

    this.blobLookupByBlobId = nextLookup;
    this.blobLookupVersion = getDatabaseWriteGeneration(this.database);
  }

  private removeItemFromBlobLookup(itemId: string): void {
    if (this.blobLookupByBlobId === undefined) return;
    const previousBlobId = this.blobIdByItemId.get(itemId);
    if (previousBlobId === undefined) return;
    this.blobIdByItemId.delete(itemId);
    const bucket = this.blobLookupByBlobId.get(previousBlobId);
    if (bucket === undefined) return;
    const remaining = bucket.filter((entry) => entry.itemId !== itemId);
    if (remaining.length === 0) {
      this.blobLookupByBlobId.delete(previousBlobId);
    } else {
      this.blobLookupByBlobId.set(previousBlobId, remaining);
    }
  }

  private upsertItemInBlobLookup(record: CanonicalClipboardRecord): void {
    if (this.blobLookupByBlobId === undefined) return;
    this.removeItemFromBlobLookup(record.item.id);
    const blobId = record.item.payload.blobId;
    if (blobId === undefined) return;
    this.blobIdByItemId.set(record.item.id, blobId);
    const bucket = this.blobLookupByBlobId.get(blobId) ?? [];
    bucket.push({
      itemId: record.item.id,
      host: record.origin.host,
      ...(record.item.payload.mediaType === undefined
        ? {}
        : { mediaType: record.item.payload.mediaType }),
      ...(record.origin.imagePath === undefined
        ? {}
        : { imagePath: record.origin.imagePath }),
    });
    this.blobLookupByBlobId.set(blobId, bucket);
  }

  private invalidateBlobLookup(): void {
    this.blobLookupByBlobId = undefined;
    this.blobLookupVersion = -1;
    this.blobIdByItemId.clear();
  }

  private async rebuildBlobLookup(): Promise<Map<string, BlobRecordLocation[]>> {
    const records = await this.clipboard.listRecords();
    this.indexBlobRecords(records);
    return this.blobLookupByBlobId!;
  }

  private async ensureFreshBlobLookup(): Promise<Map<string, BlobRecordLocation[]>> {
    const currentVersion = getDatabaseWriteGeneration(this.database);
    if (this.blobLookupByBlobId === undefined || this.blobLookupVersion !== currentVersion) {
      return await this.rebuildBlobLookup();
    }
    return this.blobLookupByBlobId;
  }

  async listEntities(): Promise<SyncEntity[]> {
    await this.ready;
    const [preferences, records, pinboards, tombstones] = await Promise.all([
      this.preferences.getSyncEntity(),
      this.clipboard.listRecords(),
      this.pinboards.list(),
      this.tombstones(),
    ]);
    this.indexBlobRecords(records);
    const entities: SyncEntity[] = [
      ...records.map((record) => record.item),
      ...pinboards,
      ...(preferences === undefined ? [] : [preferences]),
      ...tombstones,
    ];
    const merged = new Map<string, SyncEntity>();
    for (const entity of entities) {
      const key = identity(entity);
      const current = merged.get(key);
      if (current === undefined) {
        merged.set(key, entity);
      } else if (isWindowPreferences(current) || isWindowPreferences(entity)) {
        if (!isWindowPreferences(current) || !isWindowPreferences(entity)) {
          throw new RangeError("Sync entity identity contains incompatible entity types");
        }
        merged.set(
          key,
          compareClock(current.clock, entity.clock) >= 0 ? current : entity,
        );
      } else {
        merged.set(key, mergeEntity(current, entity) as SyncEntity);
      }
    }
    return [...merged.values()].map((entity) => structuredClone(entity));
  }

  /**
   * Return the monotonic local write generation for this repository's database.
   *
   * @example
   * const version = repository.getLocalWriteVersion();
   */
  getLocalWriteVersion(): number {
    return getDatabaseWriteGeneration(this.database);
  }

  /**
   * Execute a sync commit phase inside the database's unified write serializer.
   *
   * @example
   * await repository.runCommit(async () => { ... });
   */
  async runCommit<T>(action: () => Promise<T>): Promise<T> {
    await this.ready;
    return await runDatabaseCommit(this.database, action);
  }

  async applyEntities(entities: readonly SyncEntity[]): Promise<SyncEntity[]> {
    await this.ready;
    let shouldReclaimBlobs = false;
    const committed: SyncEntity[] = [];
    await runDatabaseCommit(this.database, async () => {
      if (
        this.blobLookupByBlobId !== undefined &&
        this.blobLookupVersion !== getDatabaseWriteGeneration(this.database)
      ) {
        this.invalidateBlobLookup();
      }
      for (const entity of entities) {
        if ("deleted" in entity) {
          const outcome = await commitSyncedTombstone({
            database: this.database,
            clipboard: this.clipboard,
            pinboards: this.pinboards,
            tombstone: entity,
          });
          committed.push(outcome.entity);
          if (entity.entityType === "paste_item") {
            if (outcome.deleted) {
              this.removeItemFromBlobLookup(entity.id);
              shouldReclaimBlobs = true;
            } else {
              this.invalidateBlobLookup();
            }
          }
        } else if ("entityType" in entity) {
          await this.preferences.putSynced(entity);
          const actual = await this.preferences.getSyncEntity();
          committed.push(actual ?? structuredClone(entity));
        } else if ("kind" in entity) {
          const outcome = await commitSyncedPasteItem({
            database: this.database,
            clipboard: this.clipboard,
            item: entity,
          });
          if (outcome.kind === "paste_item") {
            this.upsertItemInBlobLookup(outcome.record);
            shouldReclaimBlobs = true;
            committed.push(outcome.record.item);
          } else {
            this.removeItemFromBlobLookup(entity.id);
            committed.push(outcome.tombstone);
          }
        } else {
          const outcome = await commitSyncedPinboard({
            database: this.database,
            pinboards: this.pinboards,
            pinboard: entity,
          });
          committed.push(outcome.kind === "pinboard" ? outcome.pinboard : outcome.tombstone);
        }
      }
    });
    if (this.blobLookupByBlobId !== undefined) {
      this.blobLookupVersion = getDatabaseWriteGeneration(this.database);
    }
    if (shouldReclaimBlobs) {
      try {
        await this.clipboard.reclaimPendingBlobs({
          delete: (blob) => this.deleteLocalBlob(blob),
        });
      } catch {
        // Failed blob unlinks remain persisted in the ledger for later retry.
      }
    }
    return committed.map((entity) => structuredClone(entity));
  }

  async hasUnboundBlobReferences(blobId: string): Promise<boolean> {
    await this.ready;
    const lookup = await this.ensureFreshBlobLookup();
    const locations = lookup.get(blobId);
    return (
      locations?.some(
        (location) =>
          location.host !== "ztools" && location.imagePath === undefined,
      ) ?? false
    );
  }

  async readBlob(blobId: string): Promise<SyncBlob | undefined> {
    await this.ready;
    const lookup = await this.ensureFreshBlobLookup();
    const locations = lookup.get(blobId);
    for (const candidate of locations ?? []) {
      if (candidate.imagePath === undefined) continue;
      let bytes: Buffer;
      try {
        bytes = await readBoundedImageBytes(candidate.imagePath);
      } catch (error) {
        if (isDatabaseStatus(error, 404) || missingFile(error)) {
          delete candidate.imagePath;
          continue;
        }
        throw error;
      }
      if (bytes.byteLength > MAX_SYNC_BLOB_BYTES) {
        throw new RangeError(`Blob ${blobId} exceeds 100 MiB`);
      }
      return {
        id: blobId,
        mediaType: candidate.mediaType ?? "application/octet-stream",
        bytes: new Uint8Array(bytes),
      };
    }
    return undefined;
  }

  async storeLocalBlob(
    bytes: Uint8Array,
    mediaType: string,
  ): Promise<Readonly<{ id: string; imagePath: string; blobBytes: number }>> {
    await this.ready;
    if (bytes.byteLength > MAX_SYNC_BLOB_BYTES) {
      throw new RangeError("Blob exceeds 100 MiB");
    }
    const stored = await writeVerifiedSyncBlobFile(this.blobRoot, bytes, mediaType);
    return {
      id: `blob-${stored.digest}`,
      imagePath: stored.filePath,
      blobBytes: stored.byteLength,
    };
  }

  async deleteLocalBlob(input: Readonly<{ blobId: string; filePath: string }>): Promise<void> {
    await this.ready;
    await deleteManagedSyncBlobFile(
      input,
      [this.blobRoot, ...this.legacyBlobRoots],
      async (canonicalFile, blobId) => {
        const remainingRecords = await this.clipboard.listRecords();
        for (const record of remainingRecords) {
          const recordPath = record.origin.imagePath;
          if (recordPath === undefined) continue;
          let canonicalRecordPath: string;
          try {
            canonicalRecordPath = await realpath(recordPath);
          } catch (error) {
            if (missingFile(error)) continue;
            throw error;
          }
          if (
            canonicalRecordPath === canonicalFile ||
            record.origin.pluginBlobId === blobId
          ) {
            return true;
          }
        }
        return false;
      },
    );
  }

  async writeBlob(blob: SyncBlob): Promise<void> {
    await this.ready;
    if (blob.bytes.byteLength > MAX_SYNC_BLOB_BYTES) {
      throw new RangeError(`Blob ${blob.id} exceeds 100 MiB`);
    }
    const lookup = await this.ensureFreshBlobLookup();
    const targetLocations = (lookup.get(blob.id) ?? []).filter(
      (location) => location.host !== "ztools",
    );
    if (targetLocations.length === 0) {
      return;
    }
    const stored = await writeVerifiedSyncBlobFile(
      this.blobRoot,
      blob.bytes,
      blob.mediaType,
    );
    let hasBoundLocation = false;
    await Promise.all(
      targetLocations.map(async (location) => {
        if (location.imagePath === stored.filePath) {
          hasBoundLocation = true;
          return;
        }
        const attached = await this.clipboard.attachSyncedBlob(
          location.itemId,
          blob.id,
          stored.filePath,
          stored.byteLength,
        );
        if (attached) {
          location.imagePath = stored.filePath;
          hasBoundLocation = true;
        }
      }),
    );
    if (!hasBoundLocation) {
      await this.deleteLocalBlob({ blobId: blob.id, filePath: stored.filePath }).catch(
        () => undefined,
      );
    }
    if (this.blobLookupByBlobId !== undefined) {
      this.blobLookupVersion = getDatabaseWriteGeneration(this.database);
    }
  }
}
