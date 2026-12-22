import {
  managedBlobCandidateFromRecord,
  type PendingReclaimBlobInput,
} from "./blob-reclaim-ledger";
import type { HostClipboardApi } from "./clipboard-store-types";
import type { ZToolsCanonicalClipboardStore } from "./clipboard-store";
import type { RetentionBlobStore } from "./retention";
import { readHostHistoryClearBoundary } from "./host-history-boundary";
import { copyHistoryClearBoundary } from "./history-clear-boundary";
import { mergeHistoryClearIdentities } from "./history-clear-identity";
import { compareCursor } from "./clipboard-host-normalization";

export type ClearClipboardHistoryResult = Readonly<{
  deleted: number;
  failed: number;
  blobFailures: number;
}>;

function blobCandidateKey(candidate: PendingReclaimBlobInput): string {
  return `${candidate.blobId}\0${candidate.filePath}`;
}

export async function clearClipboardHistory(
  store: ZToolsCanonicalClipboardStore,
  blobStore: RetentionBlobStore,
  systemClipboard: Readonly<{ clear(): void }>,
  host: HostClipboardApi,
): Promise<ClearClipboardHistoryResult> {
  const hostBoundary = await readHostHistoryClearBoundary(host);
  const retryBoundary = await store.imageRetries?.readClearBoundary();
  let boundary = hostBoundary ?? retryBoundary;
  if (hostBoundary && retryBoundary) {
    boundary = copyHistoryClearBoundary({
      through:
        compareCursor(hostBoundary.through, retryBoundary.through) >= 0
          ? hostBoundary.through
          : retryBoundary.through,
      clearedIdentities: mergeHistoryClearIdentities(
        hostBoundary.clearedIdentities,
        retryBoundary.clearedIdentities,
      ),
    });
  }
  if (boundary !== undefined) await store.advanceHistoryClearBoundary(boundary);

  await store.imageRetries?.clear();
  await store.setImageRetryBoundary(undefined);
  const records = await store.listRecords();

  // Write-ahead: persist all candidate managed blobs into the reclaim ledger
  // BEFORE deleting records so a crash mid-clear never orphans blobs on disk.
  const candidateBlobs: PendingReclaimBlobInput[] = [];
  const candidateKeys = new Set<string>();
  for (const record of records) {
    const candidate = managedBlobCandidateFromRecord(record);
    if (candidate === undefined) continue;
    const key = blobCandidateKey(candidate);
    if (!candidateKeys.has(key)) {
      candidateKeys.add(key);
      candidateBlobs.push(candidate);
    }
  }
  const hasLedgerPipeline =
    store.recordPendingBlobReclaim !== undefined &&
    store.reclaimPendingBlobs !== undefined;
  if (candidateBlobs.length > 0 && store.recordPendingBlobReclaim !== undefined) {
    await store.recordPendingBlobReclaim(candidateBlobs, {
      ...(store.reclaimPendingBlobs === undefined
        ? {}
        : { reclaimBeforeReject: () => store.reclaimPendingBlobs!(blobStore) }),
    });
  }

  const result = await store.deleteRecords(records.map((record) => record.item.id));
  const deleted = new Set(result.deletedIds);
  const retainedBlobIds = new Set(
    records.flatMap((record) =>
      deleted.has(record.item.id) || record.origin.pluginBlobId === undefined
        ? []
        : [record.origin.pluginBlobId],
    ),
  );
  const deletedBlobKeys = new Set<string>();
  for (const record of records) {
    if (!deleted.has(record.item.id)) continue;
    const candidate = managedBlobCandidateFromRecord(record);
    if (candidate === undefined || retainedBlobIds.has(candidate.blobId)) continue;
    deletedBlobKeys.add(blobCandidateKey(candidate));
  }

  let blobFailures = 0;
  if (hasLedgerPipeline) {
    try {
      const reclaimResult = await store.reclaimPendingBlobs!(blobStore);
      for (const failure of reclaimResult.failures) {
        if (deletedBlobKeys.has(blobCandidateKey(failure))) {
          blobFailures += 1;
        }
      }
    } catch {
      // Remaining ledger entries stay durably queued for the next reclaim pass.
    }
  } else {
    const deletedBlobIds = new Set<string>();
    for (const record of records) {
      const blobId = record.origin.pluginBlobId;
      const filePath = record.origin.imagePath;
      if (
        !deleted.has(record.item.id) ||
        blobId === undefined ||
        filePath === undefined ||
        retainedBlobIds.has(blobId) ||
        deletedBlobIds.has(blobId)
      ) {
        continue;
      }
      deletedBlobIds.add(blobId);
      try {
        await blobStore.delete({ blobId, filePath });
      } catch {
        blobFailures += 1;
      }
    }
    try {
      await store.reclaimPendingBlobs?.(blobStore);
    } catch {
      // Remaining ledger entries will retry on the next clear or retention pass.
    }
  }

  systemClipboard.clear();
  return {
    deleted: result.deletedIds.length,
    failed: result.failures.length,
    blobFailures,
  };
}
