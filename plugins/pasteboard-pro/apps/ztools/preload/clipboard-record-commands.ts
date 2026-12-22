import { managedBlobCandidateFromRecord } from "./blob-reclaim-ledger";
import { bindLocalImageEdit } from "./mirror-image-host-capture";
import {
  PasteItemSchema,
  type HybridClock,
  type UrlMeta,
} from "@pasteboard-pro/core";
import type {
  CanonicalClipboardRecord,
  ClipboardCommandPort,
  UrlMetadataUpdateGuard,
} from "./clipboard-store-types";
import {
  isStaleUrlMetadataTarget,
  shouldPreserveExistingTitle,
} from "./url-metadata-guard";
import {
  fingerprint,
  MAX_CLIPBOARD_TEXT_BYTES,
  recordActivityTime,
  textTitle,
} from "./clipboard-record-codec";
import {
  planPinboardAppendOrder,
  putRecordsWithRollback,
} from "./clipboard-record-groups";
import {
  nextFieldClock,
  nextFieldClockAbove,
  nextUpdatedAt,
} from "./field-clock-advance";
import { classifyTextKind } from "./text-kind-classifier";

export async function createTextItem(
  port: ClipboardCommandPort,
  text: string,
  title?: string,
  pinboardId?: string,
): Promise<CanonicalClipboardRecord> {
  if (text.trim().length === 0) {
    throw new RangeError("Text item content cannot be empty");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_CLIPBOARD_TEXT_BYTES) {
    throw new RangeError("Text item content cannot exceed 10 MiB");
  }
  const timestamp = port.validTimestamp();
  const id = "ztools-created:" + port.deviceId + ":" + crypto.randomUUID();
  const normalizedTitle = title?.trim() || textTitle(text);
  const payloadRevision = fingerprint({ type: "created-text-payload", text });
  const contentFingerprint = fingerprint({ type: "created-text-item", id });
  const appendPlan =
    pinboardId === undefined
      ? undefined
      : planPinboardAppendOrder(
          await port.listRecords(),
          pinboardId,
          1,
          new Set(),
          () => port.validTimestamp(),
          port.deviceId,
        );
  const pinboardOrderKey = appendPlan?.appendedKeys[0];
  const clock = (counter: number): HybridClock => ({
    wallMs: timestamp,
    counter,
    deviceId: port.deviceId,
  });
  const item = PasteItemSchema.parse({
    id,
    kind: classifyTextKind(text),
    ...(normalizedTitle === undefined ? {} : { title: normalizedTitle }),
    sourceApp: { name: "Paste剪切板" },
    sourceDeviceId: port.deviceId,
    copiedAt: new Date(timestamp).toISOString(),
    updatedAt: new Date(timestamp).toISOString(),
    contentFingerprint,
    payload: { revision: payloadRevision, text },
    ...(pinboardId === undefined ? {} : { pinboardId }),
    ...(pinboardOrderKey === undefined ? {} : { pinboardOrderKey }),
    pinned: false,
    fieldClocks: {
      payload: clock(0),
      kind: clock(1),
      ...(normalizedTitle === undefined ? {} : { title: clock(2) }),
      pinned: clock(3),
      ...(pinboardId === undefined
        ? {}
        : {
            pinboardId: clock(4),
            pinboardOrderKey: clock(5),
          }),
    },
  });
  const record: CanonicalClipboardRecord = {
    item,
    origin: { host: "sync", remoteAvailable: true },
  };
  if (appendPlan !== undefined && appendPlan.rebalancedUpdated.length > 0) {
    await putRecordsWithRollback(
      port,
      appendPlan.rebalancedUpdated,
      appendPlan.rebalancedOriginals,
      record,
    );
  } else {
    await port.put(record);
  }
  return record;
}

type ConditionalClipboardCommandPort = ClipboardCommandPort & Readonly<{
  updateRecord?: (
    itemId: string,
    transform: (current: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
  ) => Promise<CanonicalClipboardRecord | undefined>;
}>;

async function applyRecordUpdate(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  transform: (record: CanonicalClipboardRecord) => CanonicalClipboardRecord | undefined,
): Promise<CanonicalClipboardRecord> {
  if (port.updateRecord !== undefined) {
    const updated = await port.updateRecord(itemId, transform);
    if (updated === undefined) {
      throw new RangeError("Clipboard item does not exist");
    }
    return updated;
  }
  const record = await port.findRecordByItemId(itemId);
  if (record === undefined) {
    throw new RangeError("Clipboard item does not exist");
  }
  const updated = transform(record);
  if (updated === undefined) {
    return record;
  }
  const oldBlob = managedBlobCandidateFromRecord(record);
  const nextBlob = managedBlobCandidateFromRecord(updated);
  if (
    oldBlob !== undefined &&
    (nextBlob === undefined ||
      oldBlob.blobId !== nextBlob.blobId ||
      oldBlob.filePath !== nextBlob.filePath)
  ) {
    await port.recordPendingBlobReclaim?.([oldBlob]);
  }
  await port.put(updated);
  return updated;
}

export async function updateTextItem(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  text: string,
  title?: string,
): Promise<CanonicalClipboardRecord> {
  return await applyRecordUpdate(port, itemId, (record) => {
    if (!new Set(["text", "rich_text", "html", "url", "color"]).has(record.item.kind)) {
      throw new TypeError("Clipboard item does not support text editing");
    }
    if (text.trim().length === 0) {
      throw new RangeError("Edited text must contain 1 byte to 10 MiB");
    }
    const byteLength = Buffer.byteLength(text, "utf8");
    if (byteLength === 0 || byteLength > MAX_CLIPBOARD_TEXT_BYTES) {
      throw new RangeError("Edited text must contain 1 byte to 10 MiB");
    }
    const timestamp = port.validTimestamp();
    const normalizedTitle = title?.trim() || textTitle(text);
    const nextKind = classifyTextKind(text);
    const payloadClock = nextFieldClock(
      record.item.fieldClocks.payload,
      timestamp,
      port.deviceId,
    );
    const kindClock = nextFieldClockAbove(
      [record.item.fieldClocks.kind, record.item.fieldClocks.payload],
      timestamp,
      port.deviceId,
    );
    const titleClock = nextFieldClock(
      record.item.fieldClocks.title,
      timestamp,
      port.deviceId,
    );
    const ocrTextClock = nextFieldClock(
      record.item.fieldClocks.ocrText,
      timestamp,
      port.deviceId,
    );
    const { title: _oldTitle, ocrText: _oldOcrText, ...base } = record.item;
    const item = PasteItemSchema.parse({
      ...base,
      kind: nextKind,
      ...(normalizedTitle === undefined ? {} : { title: normalizedTitle }),
      payload: {
        revision: fingerprint({
          type: "edited-text-payload",
          itemId,
          text,
          timestamp,
          clock: payloadClock,
        }),
        text,
      },
      updatedAt: nextUpdatedAt(
        record.item.updatedAt,
        timestamp,
        payloadClock.wallMs,
        kindClock.wallMs,
        titleClock.wallMs,
        ocrTextClock.wallMs,
      ),
      fieldClocks: {
        ...record.item.fieldClocks,
        payload: payloadClock,
        kind: kindClock,
        title: titleClock,
        ocrText: ocrTextClock,
      },
    });
    return {
      item,
      origin: { host: "sync", remoteAvailable: true },
      ...(record.activityAt === undefined ? {} : { activityAt: record.activityAt }),
    };
  });
}

export async function updateItemTitle(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  title: string,
): Promise<CanonicalClipboardRecord> {
  return await applyRecordUpdate(port, itemId, (record) => {
    const normalizedTitle = title.trim();
    if (normalizedTitle.length === 0 || [...normalizedTitle].length > 160) {
      throw new RangeError("Item title must contain 1 to 160 characters");
    }
    const timestamp = port.validTimestamp();
    const titleClock = nextFieldClock(
      record.item.fieldClocks.title,
      timestamp,
      port.deviceId,
    );
    const item = PasteItemSchema.parse({
      ...record.item,
      title: normalizedTitle,
      updatedAt: nextUpdatedAt(record.item.updatedAt, timestamp, titleClock.wallMs),
      fieldClocks: {
        ...record.item.fieldClocks,
        title: titleClock,
      },
    });
    return {
      item,
      origin: record.origin,
      ...(record.activityAt === undefined ? {} : { activityAt: record.activityAt }),
    };
  });
}

/**
 * Commit fetched URL metadata onto a clipboard record. When `guard` is
 * supplied by background enrichment, stale updates after text/URL edits are
 * discarded and customized item titles are preserved untouched.
 *
 * @example
 * await updateItemUrlMetadata(port, itemId, metadata, { expectedUrl, preserveCustomTitle: true });
 */
export async function updateItemUrlMetadata(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  metadata: UrlMeta,
  guard?: UrlMetadataUpdateGuard,
): Promise<CanonicalClipboardRecord> {
  return await applyRecordUpdate(port, itemId, (record) => {
    if (isStaleUrlMetadataTarget(record, guard)) {
      return undefined;
    }
    const timestamp = port.validTimestamp();
    const normalizedTitle = metadata.title?.trim();
    const shouldApplyTitle =
      Boolean(normalizedTitle) && !shouldPreserveExistingTitle(record, guard);
    const titleClock = shouldApplyTitle
      ? nextFieldClock(record.item.fieldClocks.title, timestamp, port.deviceId)
      : undefined;
    const payloadClock = nextFieldClock(
      record.item.fieldClocks.payload,
      timestamp,
      port.deviceId,
    );
    const item = PasteItemSchema.parse({
      ...record.item,
      ...(shouldApplyTitle && normalizedTitle ? { title: normalizedTitle.slice(0, 160) } : {}),
      payload: {
        ...record.item.payload,
        urlMeta: {
          ...(normalizedTitle ? { title: normalizedTitle.slice(0, 200) } : {}),
          ...(metadata.favicon ? { favicon: metadata.favicon } : {}),
          ...(metadata.hostname ? { hostname: metadata.hostname } : {}),
        },
      },
      updatedAt: nextUpdatedAt(
        record.item.updatedAt,
        timestamp,
        payloadClock.wallMs,
        ...(titleClock === undefined ? [] : [titleClock.wallMs]),
      ),
      fieldClocks: {
        ...record.item.fieldClocks,
        ...(titleClock === undefined ? {} : { title: titleClock }),
        payload: payloadClock,
      },
    });
    return {
      item,
      origin: record.origin,
      ...(record.activityAt === undefined ? {} : { activityAt: record.activityAt }),
    };
  });
}

export async function updateOcrText(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  ocrText: string | undefined,
): Promise<CanonicalClipboardRecord> {
  return await applyRecordUpdate(port, itemId, (record) => {
    const timestamp = port.validTimestamp();
    const ocrTextClock = nextFieldClock(
      record.item.fieldClocks.ocrText,
      timestamp,
      port.deviceId,
    );
    const { ocrText: _oldOcrText, ...base } = record.item;
    const normalized = ocrText?.trim();
    const item = PasteItemSchema.parse({
      ...base,
      ...(normalized === undefined || normalized.length === 0
        ? {}
        : { ocrText: normalized }),
      updatedAt: nextUpdatedAt(record.item.updatedAt, timestamp, ocrTextClock.wallMs),
      fieldClocks: {
        ...record.item.fieldClocks,
        ocrText: ocrTextClock,
      },
    });
    return {
      item,
      origin: record.origin,
      ...(record.activityAt === undefined ? {} : { activityAt: record.activityAt }),
    };
  });
}

export async function updateImagePayload(
  port: ConditionalClipboardCommandPort,
  itemId: string,
  input: Readonly<{
    blobId: string;
    revision: string;
    imagePath: string;
    blobBytes: number;
    mediaType: "image/png";
  }>,
): Promise<CanonicalClipboardRecord> {
  return await applyRecordUpdate(port, itemId, (record) => {
    if (record.item.kind !== "image") {
      throw new TypeError("Clipboard item is not an image");
    }
    const timestamp = port.validTimestamp();
    const payloadClock = nextFieldClock(
      record.item.fieldClocks.payload,
      timestamp,
      port.deviceId,
    );
    const ocrTextClock = nextFieldClock(
      record.item.fieldClocks.ocrText,
      timestamp,
      port.deviceId,
    );
    const { ocrText: _oldOcrText, ...base } = record.item;
    const item = PasteItemSchema.parse({
      ...base,
      payload: {
        ...record.item.payload,
        revision: input.revision,
        blobId: input.blobId,
        mediaType: input.mediaType,
      },
      updatedAt: nextUpdatedAt(
        record.item.updatedAt,
        timestamp,
        payloadClock.wallMs,
        ocrTextClock.wallMs,
      ),
      fieldClocks: {
        ...record.item.fieldClocks,
        payload: payloadClock,
        ocrText: ocrTextClock,
      },
    });
    const hostCapture = bindLocalImageEdit(record, port.deviceId, input.blobId, input.revision);
    return {
      item,
      origin: {
        host: "sync",
        remoteAvailable: true,
        ...(hostCapture === undefined ? {} : { hostCapture }),
        imagePath: input.imagePath,
        blobBytes: input.blobBytes,
        pluginBlobId: input.blobId,
      },
      ...(record.activityAt === undefined ? {} : { activityAt: record.activityAt }),
    };
  });
}

export async function promoteRecord(
  port: ClipboardCommandPort,
  itemId: string,
  timestampMs?: number,
): Promise<CanonicalClipboardRecord | undefined> {
  const records = await port.listRecords();
  const record = records.find((candidate) => candidate.item.id === itemId);
  if (record === undefined) return undefined;
  const topRecord = records[0];
  const latestMs = topRecord === undefined ? 0 : recordActivityTime(topRecord);
  const currentMs = recordActivityTime(record);
  const candidateMs = timestampMs ?? port.validTimestamp();
  if (topRecord?.item.id === itemId && candidateMs <= currentMs) {
    return record;
  }
  const effectiveMs = topRecord?.item.id === itemId
    ? Math.max(candidateMs, currentMs)
    : Math.max(candidateMs, latestMs + 1);
  if (effectiveMs <= currentMs) {
    return record;
  }
  const updated: CanonicalClipboardRecord = {
    ...record,
    activityAt: new Date(effectiveMs).toISOString(),
  };
  await port.put(updated);
  return updated;
}
