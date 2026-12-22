import type {
  CanonicalClipboardRecord,
  ZToolsCanonicalClipboardStore,
} from "./clipboard-store";
import {
  calculateRetentionBlobBytes,
  planRetentionPrune,
  type RetentionItem,
  type RetentionPolicy,
} from "./privacy-retention";

export interface RetentionBlobStore {
  delete(input: Readonly<{ blobId: string; filePath: string }>): Promise<void>;
}

export type RetentionExecutionResult = Readonly<{
  plannedIds: string[];
  deletedIds: string[];
  metadataFailures: Array<Readonly<{ id: string; error: string }>>;
  blobFailures: Array<Readonly<{ id: string; blobId: string; error: string }>>;
  remainingBlobBytes: number;
  overBudget: boolean;
}>;

function toRetentionItem(record: CanonicalClipboardRecord): RetentionItem {
  const blobId = record.origin.pluginBlobId;
  const blobPath = record.origin.imagePath;
  return {
    id: record.item.id,
    copiedAt: record.item.copiedAt,
    blobBytes: record.origin.blobBytes ?? 0,
    pinned: record.item.pinned,
    ...(record.item.pinboardId === undefined
      ? {}
      : { pinboardId: record.item.pinboardId }),
    ...(blobId === undefined ? {} : { blobId }),
    ...(blobPath === undefined ? {} : { blobPath }),
  };
}

/** Execute a retention prune against canonical clipboard records and orphaned physical blobs.
 * @example await executeRetentionPrune(store, { days: 90, maxBlobBytes: 1_073_741_824 }, blobStore)
 */
export async function executeRetentionPrune(
  store: ZToolsCanonicalClipboardStore,
  policy: RetentionPolicy,
  blobStore?: RetentionBlobStore,
): Promise<RetentionExecutionResult> {
  const records = await store.listRecords();
  const recordsById = new Map(records.map((record) => [record.item.id, record]));
  const retentionItems = records.map(toRetentionItem);
  const plan = planRetentionPrune(retentionItems, policy);
  const metadata =
    plan.deletedIds.length === 0
      ? { deletedIds: [], failures: [] }
      : await store.deleteRecords(plan.deletedIds);
  const deleted = new Set(metadata.deletedIds);
  const blobFailures: Array<{ id: string; blobId: string; error: string }> = [];

  const failedBlobs: Array<Readonly<{ blobId: string; filePath: string }>> = [];
  if (blobStore !== undefined && metadata.deletedIds.length > 0) {
    const survivingBlobIds = new Set<string>();
    const survivingImagePaths = new Set<string>();
    for (const candidate of records) {
      if (deleted.has(candidate.item.id)) continue;
      if (candidate.origin.pluginBlobId !== undefined) {
        survivingBlobIds.add(candidate.origin.pluginBlobId);
      }
      if (candidate.origin.imagePath !== undefined) {
        survivingImagePaths.add(candidate.origin.imagePath);
      }
    }

    const attemptedBlobIds = new Set<string>();
    const attemptedFilePaths = new Set<string>();
    for (const id of metadata.deletedIds) {
      const record = recordsById.get(id);
      const blobId = record?.origin.pluginBlobId;
      const filePath = record?.origin.imagePath;
      if (
        blobId === undefined ||
        filePath === undefined ||
        survivingBlobIds.has(blobId) ||
        survivingImagePaths.has(filePath) ||
        attemptedBlobIds.has(blobId) ||
        attemptedFilePaths.has(filePath)
      ) {
        continue;
      }
      attemptedBlobIds.add(blobId);
      attemptedFilePaths.add(filePath);
      try {
        await blobStore.delete({ blobId, filePath });
      } catch (error) {
        failedBlobs.push({ blobId, filePath });
        blobFailures.push({
          id,
          blobId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  if (blobStore !== undefined) {
    try {
      await store.reclaimPendingBlobs?.(blobStore);
    } catch {
      // Failed ledger reclaims stay queued for subsequent retention cycles.
    }
    if (failedBlobs.length > 0) {
      try {
        await store.recordPendingBlobReclaim?.(failedBlobs);
      } catch {
        // Keep reported blobFailures intact even if ledger write fails.
      }
    }
  }

  const remainingBlobBytes = calculateRetentionBlobBytes(
    retentionItems.filter((item) => !deleted.has(item.id)),
  );

  return {
    plannedIds: [...plan.deletedIds],
    deletedIds: [...metadata.deletedIds],
    metadataFailures: [...metadata.failures],
    blobFailures,
    remainingBlobBytes,
    overBudget: remainingBlobBytes > policy.maxBlobBytes,
  };
}
