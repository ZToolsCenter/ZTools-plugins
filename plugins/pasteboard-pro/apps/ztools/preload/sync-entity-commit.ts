import { PasteItemSchema, PinboardSchema, type PasteItem, type Pinboard } from "@pasteboard-pro/core";
import {
  compareClock,
  mergeEntity,
  mergePasteItem,
  mergePinboard,
  type Tombstone,
} from "@pasteboard-pro/sync-protocol";

import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
  removeOptionalDocument,
} from "./clipboard-document-database";
import { isRecordContentIndexLoaded } from "./clipboard-record-identity";
import { writeCanonicalRecordDocument } from "./clipboard-record-persistence";
import type {
  CanonicalClipboardRecord,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";
import type { ClipboardRecordStore } from "./clipboard-record-store";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import type { ZToolsPinboardStore } from "./pinboard-store";

export const TOMBSTONE_PREFIX = "pasteboard-pro:tombstone:";
const PINBOARD_PREFIX = "pasteboard-pro:pinboard:";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Build the database document ID for a sync tombstone.
 *
 * @example
 * tombstoneDocumentId("paste_item", "ztools:1");
 */
export function tombstoneDocumentId(
  entityType: Tombstone["entityType"],
  id: string,
): string {
  return `${TOMBSTONE_PREFIX}${entityType}:${id}`;
}

/**
 * Parse a persisted tombstone document if valid.
 *
 * @example
 * const tombstone = parseStoredTombstone(document);
 */
export function parseStoredTombstone(value: unknown): Tombstone | undefined {
  if (!isRecord(value) || value.type !== "pasteboard-pro-tombstone" || !isRecord(value.tombstone)) {
    return undefined;
  }
  const tombstone = value.tombstone;
  if (
    typeof tombstone.id !== "string" ||
    (tombstone.entityType !== "paste_item" && tombstone.entityType !== "pinboard") ||
    tombstone.deleted !== true ||
    typeof tombstone.deletedAt !== "string" ||
    typeof tombstone.sourceDeviceId !== "string" ||
    !isRecord(tombstone.clock) ||
    !Number.isSafeInteger(tombstone.clock.wallMs) ||
    !Number.isSafeInteger(tombstone.clock.counter) ||
    typeof tombstone.clock.deviceId !== "string"
  ) {
    return undefined;
  }
  return structuredClone(tombstone) as Tombstone;
}

function parseStoredPinboard(value: unknown): Pinboard | undefined {
  if (!isRecord(value) || value.type !== "pasteboard-pro-pinboard") {
    return undefined;
  }
  const parsed = PinboardSchema.safeParse(value.pinboard);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Write a sync tombstone while merging against any fresher concurrent tombstone
 * on 409 conflicts so a newer deletion clock is never downgraded.
 *
 * @example
 * await putMergedTombstone(database, tombstone);
 */
export async function putMergedTombstone(
  database: ZToolsDocumentDatabase,
  tombstone: Tombstone,
): Promise<Tombstone> {
  const id = tombstoneDocumentId(tombstone.entityType, tombstone.id);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await getOptionalDocument(database, id);
    const existing = parseStoredTombstone(current);
    const merged =
      existing === undefined
        ? structuredClone(tombstone)
        : (mergeEntity(existing, tombstone) as Tombstone);
    if (
      existing !== undefined &&
      compareClock(existing.clock, merged.clock) === 0 &&
      existing.deletedAt === merged.deletedAt &&
      existing.sourceDeviceId === merged.sourceDeviceId
    ) {
      return existing;
    }
    const rev = documentRevision(current);
    try {
      await database.put({
        _id: id,
        ...(rev === undefined ? {} : { _rev: rev }),
        type: "pasteboard-pro-tombstone",
        tombstone: structuredClone(merged),
      });
      return merged;
    } catch (error) {
      if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
    }
  }
  return tombstone;
}

function buildSyncedClipboardRecord(
  item: PasteItem,
  current: CanonicalClipboardRecord | undefined,
): CanonicalClipboardRecord {
  return {
    item,
    origin:
      current !== undefined && current.item.payload.revision === item.payload.revision
        ? current.origin
        : {
            host: "sync",
            remoteAvailable:
              item.kind !== "image" && item.kind !== "pdf" && item.kind !== "files",
          },
    ...(current?.activityAt === undefined ? {} : { activityAt: current.activityAt }),
  };
}

/**
 * Re-read the latest local paste item and tombstone, merge against `incoming`,
 * and commit atomically without resurrecting tombstones or overwriting newer
 * local edits (including on 409 conflict retries).
 *
 * @example
 * await commitSyncedPasteItem({ database, clipboard, item, now: Date.now });
 */
const MAX_SYNC_COMMIT_RETRIES = 4;

export async function commitSyncedPasteItem(input: Readonly<{
  database: ZToolsDocumentDatabase;
  clipboard: ClipboardRecordStore;
  item: PasteItem;
  now?: () => number;
}>): Promise<
  Readonly<
    | { kind: "paste_item"; record: CanonicalClipboardRecord }
    | { kind: "tombstone"; tombstone: Tombstone }
  >
> {
  const { database, clipboard, now = Date.now } = input;
  const parsedIncoming = PasteItemSchema.parse(input.item);
  const tombstoneId = tombstoneDocumentId("paste_item", parsedIncoming.id);

  return await runDatabaseCommit(database, async () => {
    for (let attempt = 0; attempt < MAX_SYNC_COMMIT_RETRIES; attempt += 1) {
      const [locatedRecord, tombstoneDoc] = await Promise.all([
        clipboard.findRecordDocumentByItemId(parsedIncoming.id, {
          knownFingerprint: parsedIncoming.contentFingerprint,
          allowFullScan: attempt > 0 || !isRecordContentIndexLoaded(database),
        }),
        getOptionalDocument(database, tombstoneId),
      ]);
      const currentRecord = locatedRecord?.record;
      const localTombstone = parseStoredTombstone(tombstoneDoc);

      let winner: PasteItem | Tombstone =
        currentRecord === undefined
          ? parsedIncoming
          : mergePasteItem(currentRecord.item, parsedIncoming);
      if (localTombstone !== undefined) {
        winner = mergeEntity(localTombstone, winner) as PasteItem | Tombstone;
      }

      if ("deleted" in winner) {
        if (locatedRecord !== undefined) {
          try {
            await clipboard.removeSyncedItem(parsedIncoming.id, {
              documentId: locatedRecord.documentId,
              ...(locatedRecord.rev === undefined ? {} : { rev: locatedRecord.rev }),
            });
          } catch (error) {
            if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
              continue;
            }
            throw error;
          }
        }
        return { kind: "tombstone", tombstone: winner };
      }

      const candidateRecord = buildSyncedClipboardRecord(winner, currentRecord);
      const writeResult = await writeCanonicalRecordDocument({
        database,
        record: candidateRecord,
        preferEntityKey: true,
        now,
        mergeExisting: (latestCurrent, incomingRecord) => {
          const mergedItem =
            latestCurrent === undefined
              ? incomingRecord.item
              : mergePasteItem(latestCurrent.item, incomingRecord.item);
          return buildSyncedClipboardRecord(mergedItem, latestCurrent);
        },
      });

      const latestTombstone = parseStoredTombstone(await getOptionalDocument(database, tombstoneId));
      if (latestTombstone !== undefined) {
        const postMerge = mergeEntity(latestTombstone, writeResult.record.item);
        if (!("deleted" in postMerge)) {
          await removeOptionalDocument(database, tombstoneId);
        } else {
          try {
            await clipboard.removeSyncedItem(parsedIncoming.id, {
              documentId: writeResult.documentId,
              ...(writeResult.rev === undefined ? {} : { rev: writeResult.rev }),
            });
            return { kind: "tombstone", tombstone: postMerge };
          } catch (error) {
            if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
              continue;
            }
            throw error;
          }
        }
      }

      return { kind: "paste_item", record: writeResult.record };
    }
    throw Object.assign(new Error("Sync paste item commit conflict"), {
      name: "ZToolsDatabaseError",
      status: 409,
      statusCode: 409,
    });
  });
}

/**
 * Re-read the latest local pinboard and tombstone, merge against `incoming`,
 * and commit without resurrecting tombstones or clobbering newer local edits.
 *
 * @example
 * await commitSyncedPinboard({ database, pinboards, pinboard });
 */
export async function commitSyncedPinboard(input: Readonly<{
  database: ZToolsDocumentDatabase;
  pinboards: ZToolsPinboardStore;
  pinboard: Pinboard;
}>): Promise<
  Readonly<
    | { kind: "pinboard"; pinboard: Pinboard }
    | { kind: "tombstone"; tombstone: Tombstone }
  >
> {
  const { database, pinboards } = input;
  const parsedIncoming = PinboardSchema.parse(input.pinboard);
  const tombstoneId = tombstoneDocumentId("pinboard", parsedIncoming.id);
  const pinboardDocId = `${PINBOARD_PREFIX}${parsedIncoming.id}`;

  return await runDatabaseCommit(database, async () => {
    for (let attempt = 0; attempt < MAX_SYNC_COMMIT_RETRIES; attempt += 1) {
      const [pinboardDoc, tombstoneDoc] = await Promise.all([
        getOptionalDocument(database, pinboardDocId),
        getOptionalDocument(database, tombstoneId),
      ]);
      const localPinboard = parseStoredPinboard(pinboardDoc);
      const localRev = documentRevision(pinboardDoc);
      const localTombstone = parseStoredTombstone(tombstoneDoc);

      let winner: Pinboard | Tombstone =
        localPinboard === undefined
          ? parsedIncoming
          : mergePinboard(localPinboard, parsedIncoming);
      if (localTombstone !== undefined) {
        winner = mergeEntity(localTombstone, winner) as Pinboard | Tombstone;
      }

      if ("deleted" in winner) {
        if (localPinboard !== undefined) {
          try {
            await pinboards.removeSynced(parsedIncoming.id, {
              documentId: pinboardDocId,
              ...(localRev === undefined ? {} : { rev: localRev }),
            });
          } catch (error) {
            if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
              continue;
            }
            throw error;
          }
        }
        return { kind: "tombstone", tombstone: winner };
      }

      let writtenPinboard = winner;
      let writtenRev: string | undefined;
      try {
        const committed = await pinboards.putSynced(winner, {
          existed: pinboardDoc !== undefined,
          ...(localRev === undefined ? {} : { rev: localRev }),
        });
        writtenPinboard = committed.pinboard;
        writtenRev = committed.rev;
      } catch (error) {
        if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
          continue;
        }
        throw error;
      }

      const latestTombstone = parseStoredTombstone(
        await getOptionalDocument(database, tombstoneId),
      );
      if (latestTombstone !== undefined) {
        const postMerge = mergeEntity(latestTombstone, writtenPinboard);
        if (!("deleted" in postMerge)) {
          await removeOptionalDocument(database, tombstoneId);
        } else {
          try {
            await pinboards.removeSynced(parsedIncoming.id, {
              documentId: pinboardDocId,
              ...(writtenRev === undefined ? {} : { rev: writtenRev }),
            });
            return { kind: "tombstone", tombstone: postMerge };
          } catch (error) {
            if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
              continue;
            }
            throw error;
          }
        }
      }
      return { kind: "pinboard", pinboard: writtenPinboard };
    }
    throw Object.assign(new Error("Sync pinboard commit conflict"), {
      name: "ZToolsDatabaseError",
      status: 409,
      statusCode: 409,
    });
  });
}

/**
 * Re-read latest local live state and tombstone, merge against an incoming
 * tombstone, and apply whichever wins (never deleting a newer local edit).
 *
 * @example
 * await commitSyncedTombstone({ database, clipboard, pinboards, tombstone });
 */
export async function commitSyncedTombstone(input: Readonly<{
  database: ZToolsDocumentDatabase;
  clipboard: ClipboardRecordStore;
  pinboards: ZToolsPinboardStore;
  tombstone: Tombstone;
}>): Promise<Readonly<{ deleted: boolean; entity: PasteItem | Pinboard | Tombstone }>> {
  const { database, clipboard, pinboards, tombstone } = input;
  const tombstoneId = tombstoneDocumentId(tombstone.entityType, tombstone.id);
  const pinboardDocId = `${PINBOARD_PREFIX}${tombstone.id}`;

  return await runDatabaseCommit(database, async () => {
    for (let attempt = 0; attempt < MAX_SYNC_COMMIT_RETRIES; attempt += 1) {
      const localTombstone = parseStoredTombstone(
        await getOptionalDocument(database, tombstoneId),
      );
      let localLive: PasteItem | Pinboard | undefined;
      let targetDoc: Readonly<{ documentId: string; rev?: string }> | undefined;

      if (tombstone.entityType === "paste_item") {
        const located = await clipboard.findRecordDocumentByItemId(tombstone.id, {
          allowFullScan: attempt > 0 || !isRecordContentIndexLoaded(database),
        });
        if (located !== undefined) {
          localLive = located.record.item;
          targetDoc = {
            documentId: located.documentId,
            ...(located.rev === undefined ? {} : { rev: located.rev }),
          };
        }
      } else {
        const doc = await getOptionalDocument(database, pinboardDocId);
        const pinboard = parseStoredPinboard(doc);
        if (pinboard !== undefined) {
          localLive = pinboard;
          const rev = documentRevision(doc);
          targetDoc = {
            documentId: pinboardDocId,
            ...(rev === undefined ? {} : { rev }),
          };
        }
      }

      let merged: PasteItem | Pinboard | Tombstone = tombstone;
      if (localTombstone !== undefined) {
        merged = mergeEntity(localTombstone, merged);
      }
      if (localLive !== undefined) {
        merged = mergeEntity(localLive, merged);
      }

      if (!("deleted" in merged)) {
        if (localTombstone !== undefined) {
          await removeOptionalDocument(database, tombstoneId);
        }
        return { deleted: false, entity: merged };
      }

      if (targetDoc !== undefined) {
        try {
          if (tombstone.entityType === "paste_item") {
            await clipboard.removeSyncedItem(tombstone.id, targetDoc);
          } else {
            await pinboards.removeSynced(tombstone.id, targetDoc);
          }
        } catch (error) {
          if (isDatabaseStatus(error, 409) && attempt < MAX_SYNC_COMMIT_RETRIES - 1) {
            continue;
          }
          throw error;
        }
      }
      const savedTombstone = await putMergedTombstone(database, merged);
      return { deleted: true, entity: savedTombstone };
    }
    throw Object.assign(new Error("Sync tombstone commit conflict"), {
      name: "ZToolsDatabaseError",
      status: 409,
      statusCode: 409,
    });
  });
}
