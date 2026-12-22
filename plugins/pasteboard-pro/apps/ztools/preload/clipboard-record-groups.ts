import {
  compareStableOrder, generateBalancedOrderKeys, needsOrderKeyRebalance,
  ORDER_KEY_REBALANCE_THRESHOLD, orderKeyBetween, PasteItemSchema, rebalanceStableOrder,
} from "@pasteboard-pro/core";
import { managedBlobCandidateFromRecord, recordPendingReclaimBlobs } from "./blob-reclaim-ledger";
import { markRecordChanged } from "./record-index";
import { forgetRecordContentFingerprint } from "./clipboard-record-identity";
import {
  updateCanonicalRecordDocument, type LocatedCanonicalRecordDocument,
} from "./clipboard-record-persistence";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import {
  documentRevision, getOptionalDocument, isDatabaseStatus, removeDocument,
} from "./clipboard-document-database";
import { storedRecord } from "./clipboard-record-codec";
import {
  rollbackPasteItemTombstone, writePasteItemTombstone, type PasteItemTombstone,
} from "./clipboard-record-tombstone";
import type {
  CanonicalClipboardRecord, ClipboardCommandPort, ClipboardGroupPort,
  DeleteRecordsResult, ZToolsDocumentDatabase,
} from "./clipboard-store-types";
import { nextFieldClock, nextUpdatedAt } from "./field-clock-advance";

/** Result of planning record-level pinboard order keys and any required rebalance. */
export type PinboardAppendPlan = Readonly<{
  rebalancedUpdated: CanonicalClipboardRecord[];
  rebalancedOriginals: CanonicalClipboardRecord[];
  appendedKeys: string[];
}>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function isRecordStillPresent(
  database: ZToolsDocumentDatabase,
  documentId: string,
  expectedItemId: string,
): Promise<boolean> {
  try {
    const document = await getOptionalDocument(database, documentId);
    return storedRecord(document)?.item.id === expectedItemId;
  } catch {
    return true;
  }
}

function tryAppendOrderKeys(lastKey: string | undefined, count: number): string[] | undefined {
  const keys: string[] = [];
  let cursor = lastKey;
  for (let index = 0; index < count; index += 1) {
    try {
      const next = orderKeyBetween(cursor, undefined);
      if (next.length >= ORDER_KEY_REBALANCE_THRESHOLD) return undefined;
      keys.push(next);
      cursor = next;
    } catch {
      return undefined;
    }
  }
  return keys;
}

/**
 * Plans append sort keys for records entering `pinboardId`, rebalancing
 * existing board records whenever headroom or key invariants require it.
 *
 * @example
 * const plan = planPinboardAppendOrder(records, "board-1", 2, excludedIds, () => Date.now(), "dev-a");
 */
export function planPinboardAppendOrder(
  records: readonly CanonicalClipboardRecord[],
  pinboardId: string,
  appendCount: number,
  excludedIds: ReadonlySet<string>,
  nextTimestamp: () => number,
  deviceId: string,
): PinboardAppendPlan {
  if (appendCount === 0) {
    return { rebalancedUpdated: [], rebalancedOriginals: [], appendedKeys: [] };
  }

  const existingBoardRecords = records.filter(
    (record) =>
      !excludedIds.has(record.item.id) &&
      record.item.pinboardId === pinboardId &&
      record.item.pinboardOrderKey !== undefined,
  );
  const existingById = new Map(
    existingBoardRecords.map((record) => [record.item.id, record] as const),
  );
  const existingEntries = existingBoardRecords
    .map((record) => ({
      id: record.item.id,
      orderKey: record.item.pinboardOrderKey!,
    }))
    .sort(compareStableOrder);

  if (!needsOrderKeyRebalance(existingEntries)) {
    const directKeys = tryAppendOrderKeys(existingEntries.at(-1)?.orderKey, appendCount);
    if (directKeys !== undefined) {
      return { rebalancedUpdated: [], rebalancedOriginals: [], appendedKeys: directKeys };
    }
  }

  let rebalancedEntries: Array<Readonly<{ id: string; orderKey: string }>> = [];
  let appendedKeys: string[] | undefined;

  if (existingEntries.length > 0) {
    rebalancedEntries = rebalanceStableOrder(existingEntries);
    appendedKeys = tryAppendOrderKeys(rebalancedEntries.at(-1)?.orderKey, appendCount);
  }

  if (appendedKeys === undefined) {
    const totalKeys = generateBalancedOrderKeys(existingEntries.length + appendCount);
    rebalancedEntries = existingEntries.map((entry, index) => ({
      id: entry.id,
      orderKey: totalKeys[index]!,
    }));
    appendedKeys = totalKeys.slice(existingEntries.length);
  }

  const rebalancedUpdated: CanonicalClipboardRecord[] = [];
  const rebalancedOriginals: CanonicalClipboardRecord[] = [];
  for (const entry of rebalancedEntries) {
    const existing = existingById.get(entry.id);
    if (existing === undefined || existing.item.pinboardOrderKey === entry.orderKey) {
      continue;
    }
    const timestamp = nextTimestamp();
    const orderKeyClock = nextFieldClock(existing.item.fieldClocks.pinboardOrderKey, timestamp, deviceId);
    const item = PasteItemSchema.parse({
      ...existing.item,
      pinboardOrderKey: entry.orderKey,
      updatedAt: nextUpdatedAt(existing.item.updatedAt, timestamp, orderKeyClock.wallMs),
      fieldClocks: { ...existing.item.fieldClocks, pinboardOrderKey: orderKeyClock },
    });
    rebalancedOriginals.push(existing);
    rebalancedUpdated.push({ ...existing, item });
  }

  return { rebalancedUpdated, rebalancedOriginals, appendedKeys };
}

type UpdateRecordFn = (
  itemId: string,
  transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
) => Promise<CanonicalClipboardRecord | undefined>;

type ResolvableClipboardGroupPort = ClipboardGroupPort & Readonly<{
  findRecordDocument?: (record: CanonicalClipboardRecord) => Promise<LocatedCanonicalRecordDocument | undefined>;
  findRecordDocumentId?: (record: CanonicalClipboardRecord) => Promise<string | undefined>;
  updateRecord?: UpdateRecordFn;
}>;

type ConditionalRollbackPort = Pick<ClipboardCommandPort, "put"> & Readonly<{ updateRecord?: UpdateRecordFn }>;

type LocatedRemovalTarget = Readonly<{
  documentId: string;
  record: CanonicalClipboardRecord;
  removalTarget: Readonly<{ _id: string; _rev: string }>;
}>;

async function resolveRecordDocument(
  port: ResolvableClipboardGroupPort,
  record: CanonicalClipboardRecord,
): Promise<string | undefined> {
  if (port.findRecordDocument !== undefined) return (await port.findRecordDocument(record))?.documentId;
  if (port.findRecordDocumentId !== undefined) return await port.findRecordDocumentId(record);
  if (port.resolveRecordDocumentId !== undefined) return await port.resolveRecordDocumentId(record);
  return port.recordDocumentId(record.item.contentFingerprint);
}

async function resolveLocatedRecordDocument(
  port: ResolvableClipboardGroupPort,
  record: CanonicalClipboardRecord,
): Promise<LocatedRemovalTarget | undefined> {
  if (port.findRecordDocument !== undefined) {
    const located = await port.findRecordDocument(record);
    if (located === undefined || located.record.item.id !== record.item.id) return undefined;
    const rev = documentRevision({ _rev: located.rev });
    if (rev === undefined) throw new Error("Clipboard record document is missing a verified revision");
    return { documentId: located.documentId, record: located.record, removalTarget: { _id: located.documentId, _rev: rev } };
  }
  const documentId = await resolveRecordDocument(port, record);
  if (documentId === undefined) return undefined;
  const initialDocument = await getOptionalDocument(port.database, documentId);
  const verifiedRecord = storedRecord(initialDocument);
  if (verifiedRecord?.item.id !== record.item.id) return undefined;
  const rev = documentRevision(initialDocument);
  if (rev === undefined) throw new Error("Clipboard record document is missing a verified revision");
  return { documentId, record: verifiedRecord, removalTarget: { _id: documentId, _rev: rev } };
}

function withPinboardAssignment(
  record: CanonicalClipboardRecord,
  pinboardId: string | undefined,
  orderKey: string | undefined,
  timestamp: number,
  deviceId: string,
): CanonicalClipboardRecord {
  const pinboardIdClock = nextFieldClock(record.item.fieldClocks.pinboardId, timestamp, deviceId);
  const pinboardOrderKeyClock = nextFieldClock(record.item.fieldClocks.pinboardOrderKey, timestamp, deviceId);
  const { pinboardId: _oldPinboardId, pinboardOrderKey: _oldOrderKey, ...base } = record.item;
  const item = PasteItemSchema.parse({
    ...base,
    ...(pinboardId === undefined ? {} : { pinboardId }),
    ...(orderKey === undefined ? {} : { pinboardOrderKey: orderKey }),
    updatedAt: nextUpdatedAt(record.item.updatedAt, timestamp, pinboardIdClock.wallMs, pinboardOrderKeyClock.wallMs),
    fieldClocks: { ...record.item.fieldClocks, pinboardId: pinboardIdClock, pinboardOrderKey: pinboardOrderKeyClock },
  });
  return { ...record, item };
}

export async function deleteRecords(
  port: ResolvableClipboardGroupPort,
  itemIds: readonly string[],
): Promise<DeleteRecordsResult> {
  if (port.database.remove === undefined) {
    throw new TypeError("ZTools database does not expose remove");
  }
  return await runDatabaseCommit(port.database, async () => {
    const requested = new Set(itemIds);
    const records = (await port.listRecords()).filter((record) =>
      requested.has(record.item.id),
    );
    const deletedIds: string[] = [];
    const failures: Array<{ id: string; error: string }> = [];
    const recordedBlobKeys = new Set<string>();

    for (const record of records) {
      try {
        const located = await resolveLocatedRecordDocument(port, record);
        if (located === undefined) {
          deletedIds.push(record.item.id);
          continue;
        }
        const { documentId, record: verifiedRecord, removalTarget } = located;
        const managedBlob = managedBlobCandidateFromRecord(verifiedRecord);
        if (managedBlob !== undefined) {
          const blobKey = `${managedBlob.blobId}\0${managedBlob.filePath}`;
          if (!recordedBlobKeys.has(blobKey)) {
            if (port.recordPendingBlobReclaim !== undefined) {
              await port.recordPendingBlobReclaim([managedBlob]);
            } else {
              await recordPendingReclaimBlobs(port.database, [managedBlob], () => port.validTimestamp());
            }
            recordedBlobKeys.add(blobKey);
          }
        }
        const maximumClock = Math.max(
          ...Object.values(verifiedRecord.item.fieldClocks).map((clock) => clock.wallMs),
          ...Object.values(record.item.fieldClocks).map((clock) => clock.wallMs),
          0,
        );
        const deletedAt = Math.max(port.validTimestamp(), maximumClock + 1);
        const tombstoneId = "pasteboard-pro:tombstone:paste_item:" + record.item.id;
        const tombstone: PasteItemTombstone = {
          id: record.item.id,
          entityType: "paste_item",
          deleted: true,
          deletedAt: new Date(deletedAt).toISOString(),
          sourceDeviceId: port.deviceId,
          clock: { wallMs: deletedAt, counter: 0, deviceId: port.deviceId },
        };
        const { previousTombstone, writtenRevision } = await writePasteItemTombstone(
          port.database, tombstoneId, tombstone,
        );
        try {
          await removeDocument(port.database, removalTarget, documentId);
        } catch (removeError) {
          if (
            isDatabaseStatus(removeError, 409) ||
            (await isRecordStillPresent(port.database, documentId, record.item.id))
          ) {
            try {
              await rollbackPasteItemTombstone(
                port.database, tombstoneId, previousTombstone, writtenRevision, tombstone,
              );
            } catch (rollbackError) {
              throw new Error(
                `${errorText(removeError)} (tombstone rollback failed: ${errorText(rollbackError)})`,
              );
            }
          }
          throw removeError;
        }
        forgetRecordContentFingerprint(port.database, documentId);
        markRecordChanged(port.database, documentId);
        deletedIds.push(record.item.id);
      } catch (error) {
        failures.push({ id: record.item.id, error: errorText(error) });
      }
    }

    const existingIds = new Set(records.map((record) => record.item.id));
    for (const missingId of requested) {
      if (!existingIds.has(missingId)) deletedIds.push(missingId);
    }
    return { deletedIds, failures };
  });
}

export async function assignToPinboard(
  port: ResolvableClipboardGroupPort,
  itemIds: readonly string[],
  pinboardId: string | undefined,
): Promise<CanonicalClipboardRecord[]> {
  const requestedIds = [...new Set(itemIds)];
  if (requestedIds.length === 0) return [];
  const records = await port.listRecords();
  const recordsById = new Map(records.map((record) => [record.item.id, record]));
  for (const id of requestedIds) {
    if (!recordsById.has(id)) {
      throw new RangeError("Clipboard item " + id + " does not exist");
    }
  }

  const requestedSet = new Set(requestedIds);
  const appendPlan =
    pinboardId === undefined
      ? undefined
      : planPinboardAppendOrder(
          records,
          pinboardId,
          requestedIds.length,
          requestedSet,
          () => port.validTimestamp(),
          port.deviceId,
        );
  const updatedRecords: CanonicalClipboardRecord[] = [];
  const originalRecords: CanonicalClipboardRecord[] = [];
  for (let index = 0; index < requestedIds.length; index += 1) {
    const record = recordsById.get(requestedIds[index]!)!;
    originalRecords.push(record);
    updatedRecords.push(
      withPinboardAssignment(
        record,
        pinboardId,
        appendPlan?.appendedKeys[index],
        port.validTimestamp(),
        port.deviceId,
      ),
    );
  }

  const hasRebalance = appendPlan !== undefined && appendPlan.rebalancedUpdated.length > 0;
  const writesToPersist = hasRebalance
    ? [...appendPlan.rebalancedUpdated, ...updatedRecords]
    : updatedRecords;
  const originalsForRollback = hasRebalance
    ? [...appendPlan.rebalancedOriginals, ...originalRecords]
    : originalRecords;
  await putRecordsWithRollback(port, writesToPersist, originalsForRollback);
  return updatedRecords;
}

function mergePinboardFieldsOntoLatest(
  latest: CanonicalClipboardRecord,
  target: CanonicalClipboardRecord,
  nextTimestamp: () => number,
  deviceId: string,
): CanonicalClipboardRecord | undefined {
  if (
    latest.item.pinboardId !== undefined &&
    latest.item.pinboardId !== target.item.pinboardId
  ) {
    return undefined;
  }
  if (
    latest.item.pinboardId === target.item.pinboardId &&
    latest.item.pinboardOrderKey === target.item.pinboardOrderKey
  ) {
    return undefined;
  }
  return withPinboardAssignment(
    latest,
    target.item.pinboardId,
    target.item.pinboardOrderKey,
    nextTimestamp(),
    deviceId,
  );
}

/**
 * Restore pinboard assignment fields onto records via per-record CAS so
 * concurrent text/title edits are preserved and deleted or reassigned records
 * are skipped without blind full-record overwrites.
 *
 * @example
 * await restoreRecords(port, previousSnapshots);
 */
export async function restoreRecords(
  port: ResolvableClipboardGroupPort,
  records: readonly CanonicalClipboardRecord[],
): Promise<void> {
  const requestedIds = new Set(records.map((record) => record.item.id));
  if (requestedIds.size !== records.length) {
    throw new RangeError("Clipboard records to restore must have unique ids");
  }
  for (const target of records) {
    const transform = (latest: CanonicalClipboardRecord): CanonicalClipboardRecord | undefined =>
      mergePinboardFieldsOntoLatest(latest, target, () => port.validTimestamp(), port.deviceId);
    if (port.updateRecord !== undefined) {
      await port.updateRecord(target.item.id, transform);
      continue;
    }
    await updateCanonicalRecordDocument({
      database: port.database,
      itemId: target.item.id,
      locateDocumentId: () => resolveRecordDocument(port, target),
      now: () => port.validTimestamp(),
      transform,
    });
  }
}

function rollbackPinboardSnapshot(
  latest: CanonicalClipboardRecord,
  updated: CanonicalClipboardRecord,
  original: CanonicalClipboardRecord,
): CanonicalClipboardRecord | undefined {
  if (
    latest.item.pinboardId !== updated.item.pinboardId ||
    latest.item.pinboardOrderKey !== updated.item.pinboardOrderKey
  ) {
    return undefined;
  }
  const { pinboardId: _p, pinboardOrderKey: _o, ...base } = latest.item;
  const fieldClocks = { ...latest.item.fieldClocks };
  if (original.item.fieldClocks.pinboardId === undefined) delete fieldClocks.pinboardId;
  else fieldClocks.pinboardId = original.item.fieldClocks.pinboardId;
  if (original.item.fieldClocks.pinboardOrderKey === undefined) delete fieldClocks.pinboardOrderKey;
  else fieldClocks.pinboardOrderKey = original.item.fieldClocks.pinboardOrderKey;
  return {
    ...latest,
    item: PasteItemSchema.parse({
      ...base,
      ...(original.item.pinboardId === undefined ? {} : { pinboardId: original.item.pinboardId }),
      ...(original.item.pinboardOrderKey === undefined
        ? {}
        : { pinboardOrderKey: original.item.pinboardOrderKey }),
      fieldClocks,
    }),
  };
}

/**
 * Persists a batch of updated clipboard records (and optional trailing new record)
 * and rolls back all prior updates in reverse order if any put fails.
 *
 * @example
 * await putRecordsWithRollback(port, updatedRecords, originalRecords);
 */
export async function putRecordsWithRollback(
  port: ConditionalRollbackPort,
  updatedRecords: readonly CanonicalClipboardRecord[],
  originalRecords: readonly CanonicalClipboardRecord[],
  createdRecord?: CanonicalClipboardRecord,
): Promise<void> {
  const applied: Array<Readonly<{ updated: CanonicalClipboardRecord; original: CanonicalClipboardRecord }>> = [];
  try {
    for (let index = 0; index < updatedRecords.length; index += 1) {
      const updated = updatedRecords[index]!;
      const original = originalRecords[index]!;
      await port.put(updated);
      applied.push({ updated, original });
    }
    if (createdRecord !== undefined) await port.put(createdRecord);
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const { updated, original } of applied.reverse()) {
      try {
        if (port.updateRecord !== undefined) {
          await port.updateRecord(original.item.id, (latest) =>
            rollbackPinboardSnapshot(latest, updated, original),
          );
        } else {
          await port.put(original);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Clipboard batch update and rollback both failed",
      );
    }
    throw error;
  }
}
