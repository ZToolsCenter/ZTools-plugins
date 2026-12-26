import {
  type CanonicalClipboardRecord,
  type CanonicalClipboardStore,
  type HostClipboardApi,
  type HostCursor,
  type MirrorHostHistoryOptions,
  type MirrorHostHistoryResult,
} from "./clipboard-store-types";
import {
  compareCursor,
  hostCursor,
  normalizeHostClipboardItem,
} from "./clipboard-host-normalization";
import {
  MirroredImagePersistenceError,
  type MirroredImagePersistenceErrorCode,
} from "./mirrored-image";

import {
  itemMatchesIncomingContent,
  recordMatchesIncomingContent,
} from "./clipboard-record-identity";
import { hasHistoryClearIdentity, historyClearIdentity } from "./history-clear-identity";
import { MirrorImageRetryCapacityError } from "./mirror-image-retry-journal";

export const MAX_MIRROR_IMAGE_FAILURES_PER_RUN = 16;

export class MirrorImageRetryPendingError extends Error {
  readonly code = "image-retry-pending";

  constructor() {
    super("Clipboard image retry is pending");
    this.name = "MirrorImageRetryPendingError";
  }
}

const IMAGE_PERSISTENCE_ERROR_CODES = new Set<MirroredImagePersistenceErrorCode>([
  "image-path-unavailable",
  "image-read-failed",
  "image-storage-failed",
  "image-verification-failed",
  "image-metadata-invalid",
]);

function positiveInteger(value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new RangeError("Pagination values must be positive integers");
  }
  return resolved;
}

function safeImageFailure(error: unknown): MirroredImagePersistenceError | undefined {
  if (
    !(error instanceof MirroredImagePersistenceError) ||
    !IMAGE_PERSISTENCE_ERROR_CODES.has(error.code)
  ) {
    return undefined;
  }
  return new MirroredImagePersistenceError(error.code);
}

type MirrorStoreWithIdentity = CanonicalClipboardStore & Readonly<{
  findRecordByItemId?: (
    itemId: string,
    options?: Readonly<{ knownFingerprint?: string; allowFullScan?: boolean }>,
  ) => Promise<CanonicalClipboardRecord | undefined>;
  hasStoredDocumentForItemId?: (itemId: string) => Promise<boolean>;
  putIfAbsent?: (record: CanonicalClipboardRecord) => Promise<boolean>;
  updateRecordByItemId?: (
    itemId: string,
    transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
  ) => Promise<CanonicalClipboardRecord | undefined>;
}>;

type RetryJournalWithUnavailableOptions = NonNullable<CanonicalClipboardStore["imageRetries"]> & Readonly<{
  markMissingFailedAsUnavailable?: (
    seenIdentities: ReadonlySet<string>,
    afterCursor?: HostCursor,
    options?: Readonly<{ verifiedUnpersistedPendingIdentities?: ReadonlySet<string> }>,
  ) => Promise<number>;
}>;

export async function mirrorHostHistory(
  host: HostClipboardApi,
  store: CanonicalClipboardStore,
  options: MirrorHostHistoryOptions,
): Promise<MirrorHostHistoryResult> {
  const storeWithIdentity = store as MirrorStoreWithIdentity;
  const pageSize = positiveInteger(options.pageSize, 100);
  const maxPages = positiveInteger(options.maxPages, 1_000);
  const savedCursor = await store.getCursor();
  const savedClearBoundary = await store.getHistoryClearBoundary();
  const clearedIdentities = savedClearBoundary?.clearedIdentities ?? [];
  const savedImageBoundary = await store.getImageRetryBoundary();
  let newestCursor: HostCursor | undefined = savedCursor;
  let newestHostCursor: HostCursor | undefined;
  let imported = 0;
  let skipped = 0;
  let pages = 0;
  let loaded = 0;
  let imageFailureCount = 0;
  let firstImageFailure: MirroredImagePersistenceError | undefined;
  let oldestAttemptedImage: HostCursor | undefined;
  let deferredImages = 0;
  let refusedImages = 0;
  const seenHostIdentities = new Set<string>();
  const verifiedUnpersistedPendingIdentities = new Set<string>();
  const verifiedReconciledIdentities = new Set<string>();
  const unhealthyReconciledIdentities = new Set<string>();
  let completedFullWindowScan = false;

  const verifyPersistedImage = async (cursor: HostCursor): Promise<boolean> => {
    const verified = await options.reconcilePersistedImage!(Object.freeze({ ...cursor }));
    if (typeof verified !== "boolean") {
      throw new TypeError("Image retry reconciliation returned an invalid result");
    }
    return verified;
  };

  // A confirmed canonical put may outlive an unconfirmed journal completion,
  // including when the corresponding host row disappeared before restart.
  if (store.imageRetries && options.reconcilePersistedImage) {
    for (const candidate of await store.imageRetries.listReconciliationCandidates()) {
      const owned = { ...candidate };
      const identity = historyClearIdentity(owned);
      const verified = await verifyPersistedImage(owned);
      if (verified) {
        await store.imageRetries.complete(owned);
        verifiedReconciledIdentities.add(identity);
      } else {
        unhealthyReconciledIdentities.add(identity);
        const hasLocalDocument =
          storeWithIdentity.hasStoredDocumentForItemId !== undefined
            ? await storeWithIdentity.hasStoredDocumentForItemId("ztools:" + owned.id)
            : storeWithIdentity.findRecordByItemId !== undefined
              ? (await storeWithIdentity.findRecordByItemId("ztools:" + owned.id)) !== undefined
              : true;
        if (!hasLocalDocument) {
          verifiedUnpersistedPendingIdentities.add(identity);
        }
      }
    }
  }

  for (let page = 1; page <= maxPages; page += 1) {
    const result = await host.getHistory(page, pageSize);
    if (
      !Array.isArray(result.items) ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0
    ) {
      throw new TypeError("ZTools clipboard history returned an invalid page");
    }

    pages += 1;
    loaded += result.items.length;
    let newerItemsInPage = 0;

    for (const rawItem of result.items) {
      const cursor = hostCursor(rawItem);
      if (cursor === undefined) {
        skipped += 1;
        continue;
      }
      if (newestHostCursor === undefined || compareCursor(cursor, newestHostCursor) > 0) {
        newestHostCursor = cursor;
      }
      seenHostIdentities.add(historyClearIdentity(cursor));

      const newerThanSaved = savedCursor === undefined || compareCursor(cursor, savedCursor) > 0;
      if (newerThanSaved) newerItemsInPage += 1;

      // Only an exact source identity observed by a confirmed clear is excluded.
      // Excluded rows cannot advance the main cursor and hide a later new copy.
      if (hasHistoryClearIdentity(clearedIdentities, cursor)) {
        await store.imageRetries?.complete(cursor);
        skipped += 1;
        continue;
      }

      if (newestCursor === undefined || compareCursor(cursor, newestCursor) > 0) {
        newestCursor = cursor;
      }
      if (!newerThanSaved) {
        skipped += 1;
        continue;
      }

      const record = normalizeHostClipboardItem(rawItem, options.deviceId);
      if (
        options.shouldPersist !== undefined &&
        !(await options.shouldPersist(rawItem, record))
      ) {
        await store.imageRetries?.complete(cursor);
        skipped += 1;
        continue;
      }

      let repairExistingImageId: string | undefined;
      if (record !== null) {
        // Host capture identity idempotency: if this exact capture entity was
        // already imported (even if later edited locally), never re-import or
        // overwrite it on mirror replay — except when an image's persisted blob
        // failed verification and must be repaired from the still-available source.
        const existingById =
          storeWithIdentity.findRecordByItemId !== undefined
            ? await storeWithIdentity.findRecordByItemId(record.item.id, {
                knownFingerprint: record.item.contentFingerprint,
                allowFullScan: false,
              })
            : undefined;
        if (existingById !== undefined) {
          if (record.item.kind === "image" && existingById.item.kind === "image") {
            const cursorIdentity = historyClearIdentity(cursor);
            let persistedHealthy = true;
            if (options.reconcilePersistedImage !== undefined) {
              if (verifiedReconciledIdentities.has(cursorIdentity)) {
                persistedHealthy = true;
              } else if (unhealthyReconciledIdentities.has(cursorIdentity)) {
                persistedHealthy = false;
              } else {
                persistedHealthy = await verifyPersistedImage(cursor);
                if (persistedHealthy) verifiedReconciledIdentities.add(cursorIdentity);
                else unhealthyReconciledIdentities.add(cursorIdentity);
              }
            }
            if (persistedHealthy) {
              await store.imageRetries?.complete(cursor);
              skipped += 1;
              continue;
            }
            repairExistingImageId = existingById.item.id;
          } else {
            skipped += 1;
            continue;
          }
        }

        if (repairExistingImageId === undefined) {
          const existingRecord = store.findRecordByFingerprint !== undefined
            ? await store.findRecordByFingerprint(record.item.contentFingerprint)
            : undefined;
          const existing = existingRecord?.item ?? await store.findByFingerprint(record.item.contentFingerprint);
          const matchesExisting =
            existingRecord !== undefined
              ? recordMatchesIncomingContent(existingRecord, record)
              : existing !== undefined && itemMatchesIncomingContent(existing, record.item);
          if (matchesExisting) {
            const duplicateTimestamp = Date.parse(record.item.copiedAt);
            let dedupConfirmed = true;
            if (
              existingRecord !== undefined &&
              Number.isFinite(duplicateTimestamp) &&
              options.onDuplicatePromoted !== undefined
            ) {
              if (storeWithIdentity.updateRecordByItemId !== undefined) {
                let matchedLatest = false;
                let didPromote = false;
                const updated = await storeWithIdentity.updateRecordByItemId(
                  existingRecord.item.id,
                  (latest) => {
                    matchedLatest = false;
                    didPromote = false;
                    if (!recordMatchesIncomingContent(latest, record)) {
                      return undefined;
                    }
                    matchedLatest = true;
                    const nextActivityAt = new Date(
                      Math.max(
                        duplicateTimestamp,
                        Date.parse(latest.item.copiedAt) || 0,
                        latest.activityAt === undefined ? 0 : Date.parse(latest.activityAt) || 0,
                      ),
                    ).toISOString();
                    if (nextActivityAt === latest.activityAt) {
                      return undefined;
                    }
                    didPromote = true;
                    return { ...latest, activityAt: nextActivityAt };
                  },
                );
                if (updated === undefined || !matchedLatest) {
                  dedupConfirmed = false;
                } else if (didPromote) {
                  await options.onDuplicatePromoted(updated);
                }
              } else {
                const promotedRecord: CanonicalClipboardRecord = {
                  ...existingRecord,
                  activityAt: new Date(
                    Math.max(
                      duplicateTimestamp,
                      Date.parse(existingRecord.item.copiedAt) || 0,
                      existingRecord.activityAt === undefined ? 0 : Date.parse(existingRecord.activityAt) || 0,
                    ),
                  ).toISOString(),
                };
                if (promotedRecord.activityAt !== existingRecord.activityAt) {
                  await store.put(promotedRecord);
                  await options.onDuplicatePromoted(promotedRecord);
                }
              }
            }
            if (dedupConfirmed) {
              if (record.item.kind === "image") await store.imageRetries?.complete(cursor);
              skipped += 1;
              continue;
            }
          }
        }
      }

      const isImage = record?.item.kind === "image" || (
        record === null && rawItem !== null && typeof rawItem === "object" &&
        !Array.isArray(rawItem) && (rawItem as Record<string, unknown>).type === "image"
      );
      if (isImage) {
        try {
          await store.imageRetries?.observe(cursor);
        } catch (error) {
          if (!(error instanceof MirrorImageRetryCapacityError)) throw error;
          refusedImages += 1;
          continue;
        }
        if (
          (savedImageBoundary !== undefined && compareCursor(cursor, savedImageBoundary) >= 0) ||
          imageFailureCount >= MAX_MIRROR_IMAGE_FAILURES_PER_RUN
        ) {
          deferredImages += 1;
          continue;
        }
        await store.imageRetries?.begin(cursor);
        if (oldestAttemptedImage === undefined || compareCursor(cursor, oldestAttemptedImage) < 0) {
          oldestAttemptedImage = cursor;
        }
      }

      if (record === null) {
        if (isImage) {
          await store.imageRetries?.fail(cursor, "image-path-unavailable");
          firstImageFailure ??= new MirroredImagePersistenceError("image-path-unavailable");
          imageFailureCount += 1;
        } else skipped += 1;
        continue;
      }

      let preparedRecord: CanonicalClipboardRecord;
      try {
        preparedRecord = options.prepareRecord === undefined
          ? record
          : await options.prepareRecord(rawItem, record);
      } catch (error) {
        const imageFailure = record.item.kind === "image" ? safeImageFailure(error) : undefined;
        if (imageFailure === undefined) throw error;
        await store.imageRetries?.fail(cursor, imageFailure.code);
        firstImageFailure ??= imageFailure;
        imageFailureCount = Math.min(
          MAX_MIRROR_IMAGE_FAILURES_PER_RUN,
          imageFailureCount + 1,
        );
        continue;
      }
      let committedRecord = preparedRecord;
      if (repairExistingImageId !== undefined) {
        if (storeWithIdentity.updateRecordByItemId !== undefined) {
          const repaired = await storeWithIdentity.updateRecordByItemId(
            repairExistingImageId,
            (latest) => ({
              item: {
                ...latest.item,
                payload: preparedRecord.item.payload,
              },
              origin: preparedRecord.origin,
              ...(latest.activityAt === undefined ? {} : { activityAt: latest.activityAt }),
            }),
          );
          if (repaired !== undefined) {
            committedRecord = repaired;
          } else if (storeWithIdentity.putIfAbsent !== undefined) {
            const inserted = await storeWithIdentity.putIfAbsent(preparedRecord);
            if (!inserted) {
              if (isImage) deferredImages += 1;
              skipped += 1;
              continue;
            }
          } else {
            await store.put(preparedRecord);
          }
        } else {
          await store.put(preparedRecord);
        }
      } else {
        const inserted =
          storeWithIdentity.putIfAbsent !== undefined
            ? await storeWithIdentity.putIfAbsent(preparedRecord)
            : (await store.put(preparedRecord), true);
        if (!inserted) {
          if (isImage) deferredImages += 1;
          skipped += 1;
          continue;
        }
      }
      if (isImage) await store.imageRetries?.complete(cursor);
      imported += 1;
      await options.onRecordImported?.(committedRecord);
    }

    if (
      result.items.length === 0 ||
      loaded >= Math.max(0, result.total) ||
      (savedCursor !== undefined && newerItemsInPage === 0)
    ) {
      completedFullWindowScan = true;
      break;
    }

    if (page === maxPages) {
      throw new RangeError("Clipboard history exceeded the configured page limit");
    }
  }

  if (newestHostCursor !== undefined) {
    options.onCursorObserved?.(newestHostCursor);
  }

  const retriesWithUnavailable = store.imageRetries as
    | RetryJournalWithUnavailableOptions
    | undefined;
  if (
    completedFullWindowScan &&
    retriesWithUnavailable?.markMissingFailedAsUnavailable !== undefined
  ) {
    await retriesWithUnavailable.markMissingFailedAsUnavailable(
      seenHostIdentities,
      savedCursor,
      { verifiedUnpersistedPendingIdentities },
    );
  }

  // This checkpoint rotates retries; it never acknowledges image durability or
  // advances the main history cursor. Once the older suffix is exhausted, the
  // next invocation wraps to the newly copied/previously failed prefix.
  const nextImageBoundary = imageFailureCount >= MAX_MIRROR_IMAGE_FAILURES_PER_RUN
    ? oldestAttemptedImage : undefined;
  if (
    (savedImageBoundary === undefined) !== (nextImageBoundary === undefined) ||
    (savedImageBoundary !== undefined && nextImageBoundary !== undefined &&
      compareCursor(savedImageBoundary, nextImageBoundary) !== 0)
  ) {
    await store.setImageRetryBoundary(nextImageBoundary);
  }

  if (refusedImages > 0) throw new MirrorImageRetryCapacityError();
  if (firstImageFailure !== undefined) throw firstImageFailure;
  const remainingActionable =
    store.imageRetries?.readActionableSummary !== undefined
      ? (await store.imageRetries.readActionableSummary()).total
      : (await store.imageRetries?.readSummary())?.total ?? 0;
  if (deferredImages > 0 || remainingActionable > 0) {
    throw new MirrorImageRetryPendingError();
  }

  if (
    newestCursor !== undefined &&
    (savedCursor === undefined || compareCursor(newestCursor, savedCursor) > 0)
  ) {
    await store.setCursor(newestCursor);
  }

  return { imported, skipped, pages };
}
