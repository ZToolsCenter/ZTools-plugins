import { describe, expect, it } from "vitest";

import {
  compareStableOrder,
  hasOrderKeyCollision,
  ORDER_KEY_REBALANCE_THRESHOLD,
  type PasteItem,
} from "@pasteboard-pro/core";
import { mergePasteItem } from "@pasteboard-pro/sync-protocol";

import {
  createTextItem,
  updateImagePayload,
  updateItemTitle,
  updateItemUrlMetadata,
  updateOcrText,
  updateTextItem,
} from "../preload/clipboard-record-commands";
import { assignToPinboard, deleteRecords } from "../preload/clipboard-record-groups";
import type {
  CanonicalClipboardRecord,
  ClipboardGroupPort,
  ZToolsDocumentDatabase,
} from "../preload/clipboard-store-types";

function makeRecord(
  id: string,
  overrides: Partial<PasteItem> = {},
  options: Readonly<{ activityAt?: string }> = {},
): CanonicalClipboardRecord {
  const item: PasteItem = {
    id,
    kind: "text",
    sourceDeviceId: "peer-z",
    copiedAt: "2026-07-10T00:00:00.000Z",
    updatedAt: "2026-07-10T00:00:00.000Z",
    contentFingerprint: `fp:${id}`,
    payload: { revision: `rev:${id}`, text: `hello-${id}` },
    pinned: false,
    fieldClocks: {},
    ...overrides,
  };
  return {
    item,
    origin: { host: "ztools", hostItemId: `host:${id}`, hostType: item.kind === "image" ? "image" : "text" },
    ...(options.activityAt === undefined ? {} : { activityAt: options.activityAt }),
  };
}

function boardOrder(
  records: ReadonlyMap<string, CanonicalClipboardRecord>,
  pinboardId: string,
): Array<{ id: string; orderKey: string }> {
  return [...records.values()]
    .filter((record) => record.item.pinboardId === pinboardId)
    .map((record) => ({ id: record.item.id, orderKey: record.item.pinboardOrderKey! }))
    .sort(compareStableOrder);
}

function makeMemoryDb(
  hooks: Readonly<{
    beforeRemove?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => void;
    beforePut?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => void;
  }> = {},
): Readonly<{
  database: ZToolsDocumentDatabase;
  docs: Map<string, Record<string, unknown>>;
  setDoc: (doc: Record<string, unknown>) => string;
}> {
  const docs = new Map<string, Record<string, unknown>>();
  let revCounter = 0;
  const setDoc = (doc: Record<string, unknown>): string => {
    const rev = `${++revCounter}-test`;
    docs.set(String(doc._id), { ...structuredClone(doc), _rev: rev });
    return rev;
  };
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      hooks.beforePut?.(document, docs);
      const id = String(document._id);
      const current = docs.get(id);
      if (current !== undefined && document._rev !== current._rev) throw { status: 409 };
      return { ok: true, id, rev: setDoc(document) };
    },
    async remove(document) {
      const envelope = document as Record<string, unknown>;
      hooks.beforeRemove?.(envelope, docs);
      const id = String(envelope._id);
      const current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (envelope._rev !== undefined && envelope._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revCounter}-deleted` };
    },
  };
  return { database, docs, setDoc };
}

function makeGroupPort(
  initial: readonly CanonicalClipboardRecord[],
  options: Readonly<{
    deviceId?: string;
    startNowMs?: number;
    database?: ZToolsDocumentDatabase;
    failOnPutIndex?: number;
  }> = {},
): Readonly<{ port: ClipboardGroupPort; records: Map<string, CanonicalClipboardRecord> }> {
  const memory = options.database === undefined ? makeMemoryDb() : undefined;
  const database = options.database ?? memory!.database;
  const records = new Map<string, CanonicalClipboardRecord>();
  let now = options.startNowMs ?? Date.parse("2026-07-16T12:00:00.000Z");
  let putCount = 0;

  for (const record of initial) {
    records.set(record.item.id, structuredClone(record));
    memory?.setDoc({
      _id: `pasteboard-pro:record:${record.item.contentFingerprint}`,
      type: "pasteboard-pro-record",
      record: structuredClone(record),
    });
  }

  const port: ClipboardGroupPort = {
    deviceId: options.deviceId ?? "device-a",
    validTimestamp: () => (now += 10),
    findRecordByItemId: async (itemId) => {
      const found = records.get(itemId);
      return found === undefined ? undefined : structuredClone(found);
    },
    listRecords: async () => [...records.values()].map((record) => structuredClone(record)),
    put: async (record) => {
      putCount += 1;
      if (options.failOnPutIndex !== undefined && putCount === options.failOnPutIndex) {
        throw new Error("Simulated put failure");
      }
      records.set(record.item.id, structuredClone(record));
    },
    database,
    recordDocumentId: (fingerprint) => `pasteboard-pro:record:${fingerprint}`,
  };
  return { port, records };
}

describe("P1 #1 — Tombstone rollback when record delete fails", () => {
  it("deletes newly written tombstone on failed removal while keeping successful siblings intact", async () => {
    const recFail = makeRecord("fail-item");
    const recOk = makeRecord("ok-item");
    const failDocId = `pasteboard-pro:record:${recFail.item.contentFingerprint}`;
    const memory = makeMemoryDb({
      beforeRemove(doc) {
        if (doc._id === failDocId) throw new Error("disk busy");
      },
    });
    memory.setDoc({ _id: failDocId, type: "pasteboard-pro-record", record: recFail });
    memory.setDoc({
      _id: `pasteboard-pro:record:${recOk.item.contentFingerprint}`,
      type: "pasteboard-pro-record",
      record: recOk,
    });
    const { port } = makeGroupPort([recFail, recOk], { database: memory.database });

    const result = await deleteRecords(port, ["fail-item", "ok-item"]);

    expect(result.deletedIds).toEqual(["ok-item"]);
    expect(result.failures).toEqual([{ id: "fail-item", error: "Storage operation failed" }]);
    expect(memory.docs.has(failDocId)).toBe(true);
    expect(memory.docs.has("pasteboard-pro:tombstone:paste_item:fail-item")).toBe(false);
    expect(memory.docs.has("pasteboard-pro:tombstone:paste_item:ok-item")).toBe(true);
  });

  it("restores a pre-existing tombstone when record removal fails", async () => {
    const rec = makeRecord("revived-item");
    const recDocId = `pasteboard-pro:record:${rec.item.contentFingerprint}`;
    const tombstoneId = "pasteboard-pro:tombstone:paste_item:revived-item";
    const priorTombstone = {
      _id: tombstoneId,
      type: "pasteboard-pro-tombstone",
      tombstone: {
        id: "revived-item",
        entityType: "paste_item",
        deleted: true,
        deletedAt: "2026-07-01T00:00:00.000Z",
        sourceDeviceId: "peer-old",
        clock: { wallMs: 1_000, counter: 0, deviceId: "peer-old" },
      },
    };
    const memory = makeMemoryDb({
      beforeRemove(doc) {
        if (doc._id === recDocId) throw new Error("remove denied");
      },
    });
    memory.setDoc({ _id: recDocId, type: "pasteboard-pro-record", record: rec });
    memory.setDoc(priorTombstone);
    const { port } = makeGroupPort([rec], { database: memory.database });

    const result = await deleteRecords(port, ["revived-item"]);

    expect(result.deletedIds).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(memory.docs.get(tombstoneId)?.tombstone).toEqual(priorTombstone.tombstone);
  });

  it("does not clobber a newer concurrent tombstone write (either before get or via 409 conflict)", async () => {
    const rec = makeRecord("raced-item");
    const recDocId = `pasteboard-pro:record:${rec.item.contentFingerprint}`;
    const tombstoneId = "pasteboard-pro:tombstone:paste_item:raced-item";
    const newerTombstone = {
      id: "raced-item",
      entityType: "paste_item",
      deleted: true,
      deletedAt: "2026-08-01T00:00:00.000Z",
      sourceDeviceId: "peer-sync",
      clock: { wallMs: 9_999_999_999_999, counter: 3, deviceId: "peer-sync" },
    };
    const memory = makeMemoryDb({
      beforeRemove(doc, docs) {
        if (doc._id === recDocId) {
          docs.set(tombstoneId, {
            _id: tombstoneId,
            _rev: "99-newer",
            type: "pasteboard-pro-tombstone",
            tombstone: newerTombstone,
          });
          throw new Error("remove failed after concurrent tombstone");
        }
      },
    });
    memory.setDoc({ _id: recDocId, type: "pasteboard-pro-record", record: rec });
    const { port } = makeGroupPort([rec], { database: memory.database });

    const result = await deleteRecords(port, ["raced-item"]);
    expect(result.failures).toEqual([{ id: "raced-item", error: "Storage operation failed" }]);
    expect(memory.docs.get(tombstoneId)).toMatchObject({ _rev: "99-newer", tombstone: newerTombstone });

    const recLate = makeRecord("late-race");
    const lateDocId = `pasteboard-pro:record:${recLate.item.contentFingerprint}`;
    const lateTombstoneId = "pasteboard-pro:tombstone:paste_item:late-race";
    const lateMemory = makeMemoryDb({
      beforeRemove(doc, docs) {
        if (doc._id === lateDocId) throw new Error("remove failed");
        if (doc._id === lateTombstoneId) {
          docs.set(lateTombstoneId, {
            _id: lateTombstoneId,
            _rev: "100-late-sync",
            type: "pasteboard-pro-tombstone",
            tombstone: { ...newerTombstone, id: "late-race" },
          });
        }
      },
    });
    lateMemory.setDoc({ _id: lateDocId, type: "pasteboard-pro-record", record: recLate });
    const latePort = makeGroupPort([recLate], { database: lateMemory.database }).port;

    const lateResult = await deleteRecords(latePort, ["late-race"]);
    expect(lateResult.failures).toEqual([{ id: "late-race", error: "Storage operation failed" }]);
    expect(lateMemory.docs.get(lateTombstoneId)).toMatchObject({ _rev: "100-late-sync" });
  });
});

describe("P1 #6 — Monotonic field clock advancement beats fast-clock peers", () => {
  const localNowMs = Date.parse("2026-07-16T12:00:00.000Z");
  const fastPeerWallMs = localNowMs + 60_000;

  it("advances payload, kind, title, and ocrText clocks monotonically on updateTextItem with kind reclassification", async () => {
    const remoteText = makeRecord("text-reclass", {
      kind: "url",
      title: "Remote URL",
      ocrText: "old-ocr",
      updatedAt: new Date(fastPeerWallMs).toISOString(),
      payload: { revision: "rev-remote", text: "https://example.com" },
      fieldClocks: {
        payload: { wallMs: fastPeerWallMs, counter: 4, deviceId: "peer-z" },
        kind: { wallMs: fastPeerWallMs + 5_000, counter: 2, deviceId: "peer-z" },
        title: { wallMs: fastPeerWallMs, counter: 7, deviceId: "peer-z" },
        ocrText: { wallMs: fastPeerWallMs, counter: 1, deviceId: "peer-z" },
      },
    });
    const { port } = makeGroupPort([remoteText], { deviceId: "device-a", startNowMs: localNowMs });

    const edited = await updateTextItem(port, "text-reclass", "Plain local note", "Local Title");

    expect(edited.item.kind).toBe("text");
    expect(edited.item.fieldClocks.payload).toEqual({ wallMs: fastPeerWallMs, counter: 5, deviceId: "device-a" });
    expect(edited.item.fieldClocks.kind).toEqual({ wallMs: fastPeerWallMs + 5_000, counter: 3, deviceId: "device-a" });
    expect(edited.item.fieldClocks.title).toEqual({ wallMs: fastPeerWallMs, counter: 8, deviceId: "device-a" });
    expect(edited.item.fieldClocks.ocrText).toEqual({ wallMs: fastPeerWallMs, counter: 2, deviceId: "device-a" });

    const mergedAB = mergePasteItem(remoteText.item, edited.item);
    expect(mergedAB).toEqual(mergePasteItem(edited.item, remoteText.item));
    expect(mergedAB.kind).toBe("text");
    expect(mergedAB.payload.text).toBe("Plain local note");
    expect(mergedAB.title).toBe("Local Title");
    expect(mergedAB.ocrText).toBeUndefined();
  });

  it("advances clocks monotonically across title, urlMeta, ocrText, imagePayload, and pinboard moves", async () => {
    const remoteUrl = makeRecord("url-item", {
      kind: "url",
      title: "Remote Title",
      updatedAt: new Date(fastPeerWallMs).toISOString(),
      payload: { revision: "rev-url", text: "https://example.com" },
      pinboardId: "board-old",
      pinboardOrderKey: "a0",
      fieldClocks: {
        title: { wallMs: fastPeerWallMs, counter: 3, deviceId: "peer-z" },
        payload: { wallMs: fastPeerWallMs, counter: 2, deviceId: "peer-z" },
        ocrText: { wallMs: fastPeerWallMs, counter: 5, deviceId: "peer-z" },
        pinboardId: { wallMs: fastPeerWallMs, counter: 4, deviceId: "peer-z" },
        pinboardOrderKey: { wallMs: fastPeerWallMs, counter: 6, deviceId: "peer-z" },
      },
    });
    const remoteImage = makeRecord("img-item", {
      kind: "image",
      ocrText: "remote ocr",
      updatedAt: new Date(fastPeerWallMs).toISOString(),
      payload: { revision: "rev-img", blobId: "blob-old", mediaType: "image/png" },
      fieldClocks: {
        payload: { wallMs: fastPeerWallMs, counter: 9, deviceId: "peer-z" },
        ocrText: { wallMs: fastPeerWallMs, counter: 8, deviceId: "peer-z" },
      },
    });
    const { port } = makeGroupPort([remoteUrl, remoteImage], { deviceId: "device-a", startNowMs: localNowMs });

    const renamed = await updateItemTitle(port, "url-item", "Local Renamed");
    expect(mergePasteItem(remoteUrl.item, renamed.item).title).toBe("Local Renamed");

    const enriched = await updateItemUrlMetadata(port, "url-item", {
      title: "Fetched Title",
      hostname: "example.com",
    });
    const mergedUrl = mergePasteItem(remoteUrl.item, enriched.item);
    expect(mergedUrl.title).toBe("Fetched Title");
    expect(mergedUrl.payload.urlMeta).toEqual({ title: "Fetched Title", hostname: "example.com" });

    const ocrUpdated = await updateOcrText(port, "url-item", "local ocr");
    expect(mergePasteItem(remoteUrl.item, ocrUpdated.item).ocrText).toBe("local ocr");

    const [moved] = await assignToPinboard(port, ["url-item"], "board-new");
    const mergedMoved = mergePasteItem(remoteUrl.item, moved!.item);
    expect(mergedMoved.pinboardId).toBe("board-new");
    expect(mergedMoved.pinboardOrderKey).toBe(moved!.item.pinboardOrderKey);

    const imgEdited = await updateImagePayload(port, "img-item", {
      blobId: "blob-new",
      revision: "rev-img-2",
      imagePath: "/tmp/new.png",
      blobBytes: 128,
      mediaType: "image/png",
    });
    const mergedImg = mergePasteItem(remoteImage.item, imgEdited.item);
    expect(mergedImg.payload.blobId).toBe("blob-new");
    expect(mergedImg.ocrText).toBeUndefined();
  });
});

describe("P2 #1 — Record-level pinboard sort-key rebalance and headroom pre-check", () => {
  it("rebalances 128-char and colliding keys in assignToPinboard and createTextItem without RangeError", async () => {
    const promotedAt = "2026-07-15T18:00:00.000Z";
    const localNowMs = Date.parse("2026-07-16T12:00:00.000Z");
    const fastPeerWallMs = localNowMs + 30_000;
    const existing1 = makeRecord(
      "board-item-1",
      {
        pinboardId: "board-1",
        pinboardOrderKey: "z".repeat(128),
        fieldClocks: { pinboardOrderKey: { wallMs: fastPeerWallMs, counter: 2, deviceId: "peer-z" } },
      },
      { activityAt: promotedAt },
    );
    const existing2 = makeRecord("board-item-2", {
      pinboardId: "board-1",
      pinboardOrderKey: "z".repeat(128),
    });
    const { port, records } = makeGroupPort([existing1, existing2, makeRecord("incoming-1")], {
      deviceId: "device-a",
      startNowMs: localNowMs,
    });

    const assigned = await assignToPinboard(port, ["incoming-1"], "board-1");
    expect(assigned.map((record) => record.item.id)).toEqual(["incoming-1"]);

    const afterAssign = boardOrder(records, "board-1");
    expect(afterAssign.map((entry) => entry.id)).toEqual(["board-item-1", "board-item-2", "incoming-1"]);
    expect(hasOrderKeyCollision(afterAssign)).toBe(false);
    expect(afterAssign.every((entry) => entry.orderKey.length < ORDER_KEY_REBALANCE_THRESHOLD)).toBe(true);
    expect(records.get("board-item-1")?.activityAt).toBe(promotedAt);
    expect(records.get("board-item-1")?.item.fieldClocks.pinboardOrderKey).toEqual({
      wallMs: fastPeerWallMs,
      counter: 3,
      deviceId: "device-a",
    });

    records.set(
      "incoming-1",
      makeRecord("incoming-1", { pinboardId: "board-1", pinboardOrderKey: "z".repeat(128) }),
    );
    const created = await createTextItem(port, "New board note", "Note", "board-1");
    const afterCreate = boardOrder(records, "board-1");
    expect(afterCreate.at(-1)?.id).toBe(created.item.id);
    expect(hasOrderKeyCollision(afterCreate)).toBe(false);
    expect(afterCreate.every((entry) => entry.orderKey.length < ORDER_KEY_REBALANCE_THRESHOLD)).toBe(true);
  });

  it("pre-checks batch headroom and supports batch-assigning 1,000 items without RangeError", async () => {
    const nearThreshold = makeRecord("existing-near-limit", {
      pinboardId: "board-batch",
      pinboardOrderKey: "z".repeat(90),
    });
    const batchRecords = Array.from({ length: 1_000 }, (_, index) =>
      makeRecord(`batch-${String(index).padStart(4, "0")}`),
    );
    const { port, records } = makeGroupPort([nearThreshold, ...batchRecords]);

    const assigned = await assignToPinboard(
      port,
      batchRecords.map((record) => record.item.id),
      "board-batch",
    );

    expect(assigned).toHaveLength(1_000);
    const ordered = boardOrder(records, "board-batch");
    expect(ordered).toHaveLength(1_001);
    expect(ordered[0]?.id).toBe("existing-near-limit");
    expect(ordered[1]?.id).toBe("batch-0000");
    expect(ordered.at(-1)?.id).toBe("batch-0999");
    expect(hasOrderKeyCollision(ordered)).toBe(false);
    expect(ordered.every((entry) => entry.orderKey.length < ORDER_KEY_REBALANCE_THRESHOLD)).toBe(true);
  });

  it("rolls back rebalanced existing records if createTextItem fails while writing the new item", async () => {
    const existing = makeRecord("existing-long", {
      pinboardId: "board-rollback",
      pinboardOrderKey: "z".repeat(128),
    });
    const { port, records } = makeGroupPort([existing], { failOnPutIndex: 2 });

    await expect(createTextItem(port, "Failing note", "Fail", "board-rollback")).rejects.toThrow(
      "Simulated put failure",
    );
    expect(records.get("existing-long")?.item.pinboardOrderKey).toBe("z".repeat(128));
  });
});

describe("P2 #5 — Linear O(n) missing-record filtering during large deleteRecords", () => {
  it("handles thousands of existing and missing ids cleanly in linear time", async () => {
    const count = 4_000;
    const initial = Array.from({ length: count }, (_, index) => makeRecord(`existing-${index}`));
    const { port } = makeGroupPort(initial);
    const missingIds = Array.from({ length: count }, (_, index) => `missing-${index}`);

    const startedAt = performance.now();
    const result = await deleteRecords(port, [...initial.map((record) => record.item.id), ...missingIds]);
    const elapsedMs = performance.now() - startedAt;

    expect(result.failures).toEqual([]);
    expect(result.deletedIds).toHaveLength(count * 2);
    expect(new Set(result.deletedIds).size).toBe(count * 2);
    expect(elapsedMs).toBeLessThan(5_000);
  });
});
