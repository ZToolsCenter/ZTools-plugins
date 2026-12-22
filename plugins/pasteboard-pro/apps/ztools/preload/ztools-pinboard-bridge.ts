import { PasteItemSchema } from "@pasteboard-pro/core";
import { compareClock } from "@pasteboard-pro/sync-protocol";

import { listOrderScope } from "../src/list-order";
import type { CanonicalClipboardRecord } from "./clipboard-store";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import { nextFieldClock, nextUpdatedAt } from "./field-clock-advance";
import { matchesExcludedContent } from "./privacy";
import type { ZToolsHistoryCoordinator } from "./ztools-history-coordinator";
import type { PasteboardProBridge } from "./ztools-preload-contracts";
import type { SupportedPreloadServices } from "./ztools-preload-services";

/** Dependencies required for pinboard mutations and privacy-gated OCR bridge methods. */
export type PinboardAndOcrBridgeInput = Readonly<{
  services: Pick<
    SupportedPreloadServices,
    "store" | "pinboardStore" | "listOrderStore" | "privacyStore" | "ocrClient"
  > &
    Partial<Pick<SupportedPreloadServices, "database">>;
  coordinator: Pick<
    ZToolsHistoryCoordinator,
    "scheduleVaultSync" | "reportSynchronizationError"
  >;
  broadcastRecordedChanges: () => void;
  broadcastPendingRecordChanges: () => void;
}>;

/** Pinboard CRUD, item assignment, and privacy-checked OCR handlers for the preload bridge. */
export type PinboardAndOcrBridgeMethods = Pick<
  PasteboardProBridge,
  | "listPinboards"
  | "createPinboard"
  | "renamePinboard"
  | "updatePinboardColor"
  | "movePinboard"
  | "deletePinboard"
  | "assignItemsToPinboard"
  | "recognizeItem"
>;

function mergeRestoredPinboardAssignment(
  latest: CanonicalClipboardRecord,
  original: CanonicalClipboardRecord,
): CanonicalClipboardRecord {
  const {
    pinboardId: _ignoredPinboardId,
    pinboardOrderKey: _ignoredOrderKey,
    ...baseItem
  } = latest.item;
  const nowMs = Date.now();
  const deviceId = latest.item.fieldClocks.pinboardId?.deviceId ?? latest.item.sourceDeviceId;
  const pinboardIdClock = nextFieldClock(
    latest.item.fieldClocks.pinboardId,
    nowMs,
    deviceId,
  );
  const pinboardOrderKeyClock = nextFieldClock(
    latest.item.fieldClocks.pinboardOrderKey,
    nowMs,
    deviceId,
  );
  const restoredItem = PasteItemSchema.parse({
    ...baseItem,
    ...(original.item.pinboardId === undefined ? {} : { pinboardId: original.item.pinboardId }),
    ...(original.item.pinboardOrderKey === undefined
      ? {}
      : { pinboardOrderKey: original.item.pinboardOrderKey }),
    updatedAt: nextUpdatedAt(
      latest.item.updatedAt,
      nowMs,
      pinboardIdClock.wallMs,
      pinboardOrderKeyClock.wallMs,
    ),
    fieldClocks: {
      ...latest.item.fieldClocks,
      pinboardId: pinboardIdClock,
      pinboardOrderKey: pinboardOrderKeyClock,
    },
  });
  return { ...latest, item: restoredItem };
}

/** Create pinboard mutation and privacy-checked OCR handlers shared by the preload bridge.
 * @example const methods = createPinboardAndOcrBridgeMethods({ services, coordinator, broadcastRecordedChanges, broadcastPendingRecordChanges })
 */
export function createPinboardAndOcrBridgeMethods(
  input: PinboardAndOcrBridgeInput,
): PinboardAndOcrBridgeMethods {
  const {
    services: { database, store, pinboardStore, listOrderStore, privacyStore, ocrClient },
    coordinator: { scheduleVaultSync, reportSynchronizationError },
    broadcastRecordedChanges,
    broadcastPendingRecordChanges,
  } = input;

  async function restorePinboardAssignments(
    originals: readonly CanonicalClipboardRecord[],
    unassignedRecords: readonly CanonicalClipboardRecord[],
  ): Promise<void> {
    const unassignedClockById = new Map(
      unassignedRecords.map((record) => [
        record.item.id,
        record.item.fieldClocks.pinboardId,
      ] as const),
    );
    await runDatabaseCommit(database, async () => {
      const rollbackErrors: unknown[] = [];
      for (const original of originals) {
        const unassignedClock = unassignedClockById.get(original.item.id);
        try {
          await store.updateRecordByItemId(original.item.id, (latest) => {
            if (latest.item.pinboardId !== undefined) {
              return undefined;
            }
            const latestClock = latest.item.fieldClocks.pinboardId;
            if (
              unassignedClock !== undefined &&
              latestClock !== undefined &&
              compareClock(latestClock, unassignedClock) > 0
            ) {
              return undefined;
            }
            return mergeRestoredPinboardAssignment(latest, original);
          });
        } catch (restoreError) {
          rollbackErrors.push(restoreError);
        }
      }
      if (rollbackErrors.length > 0) {
        throw rollbackErrors.length === 1
          ? rollbackErrors[0]
          : new AggregateError(rollbackErrors, "无法完整恢复原分组内容");
      }
    });
  }

  return {
    listPinboards: () => pinboardStore.list(),
    async createPinboard(name, color) {
      const result = await pinboardStore.create(name, color);
      void scheduleVaultSync().catch(reportSynchronizationError);
      return result;
    },
    async renamePinboard(id, name) {
      const result = await pinboardStore.rename(id, name);
      void scheduleVaultSync().catch(reportSynchronizationError);
      return result;
    },
    async updatePinboardColor(id, color) {
      const result = await pinboardStore.updateColor(id, color);
      void scheduleVaultSync().catch(reportSynchronizationError);
      return result;
    },
    async movePinboard(id, beforeId, afterId) {
      const result = await pinboardStore.moveBetween(id, beforeId, afterId);
      void scheduleVaultSync().catch(reportSynchronizationError);
      return result;
    },
    async deletePinboard(id) {
      const records = (await store.listRecords()).filter((record) => record.item.pinboardId === id);
      let unassignedRecords: CanonicalClipboardRecord[] = [];
      if (records.length > 0) {
        try {
          unassignedRecords =
            (await store.assignToPinboard(
              records.map((record) => record.item.id),
              undefined,
            )) ?? [];
        } catch (error) {
          broadcastPendingRecordChanges();
          throw error;
        }
      }
      try {
        await pinboardStore.delete(id);
      } catch (error) {
        if (records.length > 0) {
          try {
            await restorePinboardAssignments(records, unassignedRecords);
          } catch (rollbackError) {
            broadcastRecordedChanges();
            throw new AggregateError(
              [error, rollbackError],
              "删除分组失败，且无法完整恢复原分组内容",
            );
          }
          broadcastRecordedChanges();
        }
        throw error;
      }
      if (records.length > 0) {
        broadcastRecordedChanges();
      }
      if (typeof listOrderStore?.removeScope === "function") {
        try {
          await listOrderStore.removeScope(listOrderScope(id));
        } catch {
          // Best-effort list-order scope cleanup after pinboard deletion has committed.
        }
      }
      void scheduleVaultSync().catch(reportSynchronizationError);
      return { id, unassignedItems: records.length };
    },
    async assignItemsToPinboard(itemIds, pinboardId) {
      if (
        pinboardId !== undefined &&
        !(await pinboardStore.list()).some((pinboard) => pinboard.id === pinboardId)
      ) {
        throw new RangeError("Pinboard does not exist");
      }
      try {
        const result = await store.assignToPinboard(itemIds, pinboardId);
        if (result.length > 0) {
          broadcastRecordedChanges();
        }
        void scheduleVaultSync().catch(reportSynchronizationError);
        return result;
      } catch (error) {
        broadcastPendingRecordChanges();
        throw error;
      }
    },
    async recognizeItem(itemId) {
      const record = await store.findRecordByItemId(itemId);
      const imagePath = record?.origin.imagePath;
      if (record === undefined || imagePath === undefined) {
        throw new RangeError("该记录没有可识别的本地图片");
      }
      const recognized = await ocrClient.recognize(imagePath);
      const normalized = recognized.trim();
      if (normalized.length === 0) {
        if (record.item.ocrText !== undefined) {
          await store.updateOcrText(itemId, undefined);
          void scheduleVaultSync().catch(reportSynchronizationError);
          broadcastRecordedChanges();
        }
        return "";
      }
      const privacy = await privacyStore.get();
      if (matchesExcludedContent(normalized, privacy)) {
        throw new Error("OCR 识别结果命中隐私排除规则，已阻止保存与同步");
      }
      await store.updateOcrText(itemId, normalized);
      void scheduleVaultSync().catch(reportSynchronizationError);
      broadcastRecordedChanges();
      return normalized;
    },
  };
}
