import { ClipboardRecordStore } from "./clipboard-record-store";
import type { LocatedCanonicalRecordDocument } from "./clipboard-record-persistence";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import {
  assignToPinboard as assignToPinboardCommand,
  deleteRecords as deleteRecordsCommand,
  restoreRecords as restoreRecordsCommand,
} from "./clipboard-record-groups";
import {
  createTextItem as createTextItemCommand,
  promoteRecord as promoteRecordCommand,
  updateImagePayload as updateImagePayloadCommand,
  updateItemTitle as updateItemTitleCommand,
  updateItemUrlMetadata as updateItemUrlMetadataCommand,
  updateOcrText as updateOcrTextCommand,
  updateTextItem as updateTextItemCommand,
} from "./clipboard-record-commands";
import type { UrlMeta } from "@pasteboard-pro/core";
import type {
  CanonicalClipboardRecord,
  CanonicalClipboardStore,
  ClipboardCommandPort,
  ClipboardGroupPort,
  DeleteRecordsResult,
  UrlMetadataUpdateGuard,
} from "./clipboard-store-types";

export type {
  CanonicalClipboardOrigin,
  CanonicalClipboardRecord,
  CanonicalClipboardStore,
  CanonicalStoreOptions,
  DeleteRecordsResult,
  HostClipboardApi,
  HostCursor,
  MirrorHostHistoryOptions,
  MirrorHostHistoryResult,
  UrlMetadataUpdateGuard,
  ZToolsDocumentDatabase,
} from "./clipboard-store-types";
export { documentsFromAllDocs } from "./clipboard-document-database";
export { MAX_CLIPBOARD_TEXT_BYTES, recordActivityTime, storedRecord } from "./clipboard-record-codec";
export { normalizeHostClipboardItem } from "./clipboard-host-normalization";
export { mirrorHostHistory } from "./clipboard-history-mirror";

export class ZToolsCanonicalClipboardStore
  extends ClipboardRecordStore
  implements CanonicalClipboardStore
{
  private commandPort(): ClipboardCommandPort & Readonly<{
    updateRecord: (
      itemId: string,
      transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
    ) => Promise<CanonicalClipboardRecord | undefined>;
  }> {
    return {
      deviceId: this.deviceId,
      validTimestamp: () => this.validTimestamp(),
      findRecordByItemId: (itemId) => this.findRecordByItemId(itemId),
      listRecords: () => this.listRecords(),
      put: (record) => this.put(record),
      recordPendingBlobReclaim: (blobs) => this.recordPendingBlobReclaim(blobs),
      updateRecord: (itemId, transform) => this.updateRecordByItemId(itemId, transform),
    };
  }

  private groupPort(): ClipboardGroupPort & Readonly<{
    findRecordDocument: (
      record: CanonicalClipboardRecord,
    ) => Promise<LocatedCanonicalRecordDocument | undefined>;
    updateRecord: (
      itemId: string,
      transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
    ) => Promise<CanonicalClipboardRecord | undefined>;
  }> {
    return {
      ...this.commandPort(),
      database: this.database,
      recordDocumentId: (fingerprint) => this.recordDocumentId(fingerprint),
      findRecordDocument: (record) =>
        this.findRecordDocumentByItemId(record.item.id, {
          knownFingerprint: record.item.contentFingerprint,
        }),
    };
  }

  async createTextItem(
    text: string,
    title?: string,
    pinboardId?: string,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      createTextItemCommand(this.commandPort(), text, title, pinboardId),
    );
  }

  async updateTextItem(
    itemId: string,
    text: string,
    title?: string,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      updateTextItemCommand(this.commandPort(), itemId, text, title),
    );
  }

  async updateItemTitle(
    itemId: string,
    title: string,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      updateItemTitleCommand(this.commandPort(), itemId, title),
    );
  }

  async updateItemUrlMetadata(
    itemId: string,
    metadata: UrlMeta,
    guard?: UrlMetadataUpdateGuard,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      updateItemUrlMetadataCommand(this.commandPort(), itemId, metadata, guard),
    );
  }

  async deleteRecords(itemIds: readonly string[]): Promise<DeleteRecordsResult> {
    return deleteRecordsCommand(this.groupPort(), itemIds);
  }

  async assignToPinboard(
    itemIds: readonly string[],
    pinboardId: string | undefined,
  ): Promise<CanonicalClipboardRecord[]> {
    return runDatabaseCommit(this.database, () =>
      assignToPinboardCommand(this.groupPort(), itemIds, pinboardId),
    );
  }

  async restoreRecords(records: readonly CanonicalClipboardRecord[]): Promise<void> {
    await runDatabaseCommit(this.database, () =>
      restoreRecordsCommand(this.groupPort(), records),
    );
  }

  async updateOcrText(
    itemId: string,
    ocrText: string | undefined,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      updateOcrTextCommand(this.commandPort(), itemId, ocrText),
    );
  }

  async promoteRecord(
    itemId: string,
    timestampMs?: number,
  ): Promise<CanonicalClipboardRecord | undefined> {
    return runDatabaseCommit(this.database, () =>
      promoteRecordCommand(this.commandPort(), itemId, timestampMs),
    );
  }

  async updateImagePayload(
    itemId: string,
    input: Readonly<{
      blobId: string;
      revision: string;
      imagePath: string;
      blobBytes: number;
      mediaType: "image/png";
    }>,
  ): Promise<CanonicalClipboardRecord> {
    return runDatabaseCommit(this.database, () =>
      updateImagePayloadCommand(this.commandPort(), itemId, input),
    );
  }
}
