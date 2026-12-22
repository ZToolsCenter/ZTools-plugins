import { afterEach, describe, expect, it, vi } from "vitest";
import { PasteItemSchema, type PasteItem } from "@pasteboard-pro/core";
import type { Tombstone } from "@pasteboard-pro/sync-protocol";
import { mirrorHostHistory } from "../preload/clipboard-history-mirror";
import { normalizeHostClipboardItem } from "../preload/clipboard-host-normalization";
import {
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type HostClipboardApi,
  type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { runDatabaseCommit } from "../preload/clipboard-write-coordinator";
import { MirroredImagePersistenceError } from "../preload/mirrored-image";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import { commitSyncedTombstone } from "../preload/sync-entity-commit";
import { UrlMetadataScheduler } from "../preload/url-metadata-scheduler";
import * as urlService from "../preload/url-metadata-service";
import { defaultWindowPreferences } from "../preload/window-preferences";

type StrictDbHooks = Readonly<{
  beforeGet?: (id: string, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
  beforePut?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
  beforeRemove?: (doc: Record<string, unknown>, docs: Map<string, Record<string, unknown>>) => Promise<void> | void;
}>;

function createStrictDb(hooks: StrictDbHooks = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  let revSeq = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      await hooks.beforeGet?.(id, docs);
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      await hooks.beforePut?.(document, docs);
      const id = String(document._id);
      const current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) {
        throw { status: 409 };
      }
      const rev = `${++revSeq}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(options) {
      const start = String(options.startkey ?? "");
      const end = String(options.endkey ?? "\uffff");
      return {
        rows: [...docs.entries()]
          .filter(([id]) => id >= start && id <= end)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, doc]) => ({ id, doc: structuredClone(doc) })),
      };
    },
    async remove(document) {
      const env = document as Record<string, unknown>;
      await hooks.beforeRemove?.(env, docs);
      const id = String(env._id);
      const current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (env._rev !== undefined && env._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: `${++revSeq}-del` };
    },
  };
  return { database, docs };
}

function makeHost(items: readonly unknown[]): HostClipboardApi {
  return {
    async getHistory(page, pageSize) {
      return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length };
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Wave 2A Review Fixes (Part 1: P0 #1, P0 #2, P1 #3, P1 #4)", () => {
  it("P0 #1: mirror replay of an already-imported capture never overwrites saved edit B", async () => {
    const { database } = createStrictDb();
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => (now += 10) });
    await store.setCursor({ id: "init", timestamp: 1 });

    const rowA1 = { id: "copy-a1", type: "text", timestamp: 2_000, content: "Original A" };
    const brokenImg = { id: "broken-1", type: "image", timestamp: 1_000, imagePath: "/missing.png" };
    await expect(
      mirrorHostHistory(makeHost([rowA1, brokenImg]), store, {
        deviceId: "dev-a",
        prepareRecord: async (_raw, rec) => {
          if (rec.item.kind === "image") throw new MirroredImagePersistenceError("image-read-failed");
          return rec;
        },
      }),
    ).rejects.toBeInstanceOf(MirroredImagePersistenceError);
    expect(await store.getCursor()).toEqual({ id: "init", timestamp: 1 });

    await store.updateTextItem("ztools:copy-a1", "Edited B", "Title B");
    const promoted = vi.fn();
    await expect(
      mirrorHostHistory(makeHost([rowA1]), store, { deviceId: "dev-a", onDuplicatePromoted: promoted }),
    ).resolves.toMatchObject({ imported: 0, skipped: 1 });
    expect(promoted).not.toHaveBeenCalled();
    expect((await store.findRecordByItemId("ztools:copy-a1"))?.item.payload.text).toBe("Edited B");

    // Cold-cache store wrapper sharing the same underlying DB still resolves identity and preserves B.
    const coldDb: ZToolsDocumentDatabase = {
      get: (id) => database.get(id),
      put: (doc) => database.put(doc),
      allDocs: (opts) => database.allDocs!(opts),
      remove: (doc) => database.remove!(doc),
    };
    const coldStore = new ZToolsCanonicalClipboardStore(coldDb, { deviceId: "dev-a", now: () => (now += 10) });
    await expect(mirrorHostHistory(makeHost([rowA1]), coldStore, { deviceId: "dev-a" }))
      .resolves.toMatchObject({ imported: 0, skipped: 1 });
    expect((await coldStore.findRecordByItemId("ztools:copy-a1"))?.item.payload.text).toBe("Edited B");

    // Defense-in-depth: putIfAbsent never overwrites an existing entity.
    const rawA1 = normalizeHostClipboardItem(rowA1, "dev-a")!;
    expect(await store.putIfAbsent(rawA1)).toBe(false);
    expect((await store.findRecordByItemId("ztools:copy-a1"))?.item.payload.text).toBe("Edited B");

    // A genuinely new capture of "Original A" still imports alongside edited B.
    const rowA2 = { id: "copy-a2", type: "text", timestamp: 3_000, content: "Original A" };
    await expect(mirrorHostHistory(makeHost([rowA2, rowA1]), store, { deviceId: "dev-a" }))
      .resolves.toMatchObject({ imported: 1 });
    expect((await store.findRecordByItemId("ztools:copy-a1"))?.item.payload.text).toBe("Edited B");
    expect((await store.findRecordByItemId("ztools:copy-a2"))?.item.payload.text).toBe("Original A");
  });

  it("P0 #2: deleteRecords never falls back to unverified fingerprint doc and verifies entity id + _rev", async () => {
    const removedEnvelopes: Array<Record<string, unknown>> = [];
    let deleteEntityBOnLookup = false;
    const { database, docs } = createStrictDb({
      beforeGet(id, map) {
        if (deleteEntityBOnLookup && id.includes("entity-b")) {
          deleteEntityBOnLookup = false;
          map.delete(id);
        }
      },
      beforeRemove(env) {
        removedEnvelopes.push(structuredClone(env));
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-a", now: () => 50_000 });
    const recA = normalizeHostClipboardItem({ id: "entity-a", type: "text", timestamp: 1_000, content: "Same" }, "dev-a")!;
    const recB: CanonicalClipboardRecord = {
      ...recA,
      item: PasteItemSchema.parse({ ...recA.item, id: "ztools:entity-b" }),
    };
    await store.put(recA);
    await store.putSyncedRecord(recB);

    // Concurrent disappearance of entity-b must NOT fall back to entity-a's legacy fingerprint doc.
    deleteEntityBOnLookup = true;
    const res1 = await store.deleteRecords(["ztools:entity-b"]);
    expect(res1).toEqual({ deletedIds: ["ztools:entity-b"], failures: [] });
    expect((await store.findRecordByItemId("ztools:entity-a"))?.item.payload.text).toBe("Same");

    // Replacing a doc's owner right before remove must never delete the other entity.
    const recC = normalizeHostClipboardItem({ id: "entity-c", type: "text", timestamp: 2_000, content: "Unique C" }, "dev-a")!;
    const recOther = normalizeHostClipboardItem({ id: "other-owner", type: "text", timestamp: 2_001, content: "Other" }, "dev-a")!;
    await store.put(recC);
    const docIdC = (await store.findRecordDocumentByItemId("ztools:entity-c"))!.documentId;
    let swappedOnce = false;
    const guardedDb: ZToolsDocumentDatabase = {
      ...database,
      async remove(doc) {
        const targetId = String((doc as { _id?: unknown })._id);
        if (!swappedOnce && targetId === docIdC) {
          swappedOnce = true;
          docs.set(docIdC, { _id: docIdC, _rev: "77-other", type: "pasteboard-pro-record", record: structuredClone(recOther) });
        }
        return database.remove!(doc);
      },
    };
    const guardedStore = new ZToolsCanonicalClipboardStore(guardedDb, { deviceId: "dev-a", now: () => 60_000 });
    const swapResult = await guardedStore.deleteRecords(["ztools:entity-c"]);
    expect(swapResult.failures).toHaveLength(1);
    expect((docs.get(docIdC)?.record as CanonicalClipboardRecord).item.id).toBe("ztools:other-owner");

    // Normal delete passes exact verified _rev envelope.
    const locatedA = (await store.findRecordDocumentByItemId("ztools:entity-a"))!;
    await store.deleteRecords(["ztools:entity-a"]);
    expect(removedEnvelopes.at(-1)).toEqual({ _id: locatedA.documentId, _rev: locatedA.rev });
  });

  it("P1 #3: lock token expires in finally, URL scheduler detaches lock, and conditional writes re-verify on 409", async () => {
    const lockTarget = {};
    const events: string[] = [];
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let leakedPromise!: Promise<void>;

    await runDatabaseCommit(lockTarget, async () => {
      leakedPromise = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }).then(async () => {
        await runDatabaseCommit(lockTarget, async () => {
          events.push("leaked-entered");
        });
      });
    });

    const secondCommit = runDatabaseCommit(lockTarget, async () => {
      events.push("second-start");
      releaseFirst();
      await new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      events.push("second-end");
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(["second-start"]);
    releaseSecond();
    await Promise.all([secondCommit, leakedPromise]);
    expect(events).toEqual(["second-start", "second-end", "leaked-entered"]);

    let raceKind: "none" | "url-text-edit" | "url-title-rename" | "text-pinboard-assign" = "none";
    const { database } = createStrictDb({
      beforePut(doc, map) {
        const id = String(doc._id);
        if (raceKind === "none" || !id.startsWith("pasteboard-pro:record:")) return;
        const current = map.get(id) as { record: CanonicalClipboardRecord; _rev: string } | undefined;
        if (current === undefined) return;
        const kind = raceKind;
        raceKind = "none";
        if (kind === "url-text-edit") {
          const edited: PasteItem = {
            ...current.record.item,
            kind: "text",
            title: "Edited Title",
            payload: { revision: "rev-cross-window", text: "Cross-window edited text" },
          };
          map.set(id, { ...current, _rev: "50-edit", record: { ...current.record, item: edited } });
        } else if (kind === "url-title-rename") {
          const renamed: PasteItem = {
            ...current.record.item,
            title: "Cross-window Custom Title",
            fieldClocks: {
              ...current.record.item.fieldClocks,
              title: { wallMs: 9_000_000_000_000, counter: 1, deviceId: "win-2" },
            },
          };
          map.set(id, { ...current, _rev: "51-rename", record: { ...current.record, item: renamed } });
        } else if (kind === "text-pinboard-assign") {
          const pinned: PasteItem = {
            ...current.record.item,
            pinboardId: "board-concurrent",
            pinboardOrderKey: "a0",
            fieldClocks: {
              ...current.record.item.fieldClocks,
              payload: { wallMs: 8_000_000_000_000, counter: 3, deviceId: "win-2" },
            },
          };
          map.set(id, { ...current, _rev: "52-pin", record: { ...current.record, item: pinned } });
        }
      },
    });
    let now = 1_790_000_000_000;
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "win-1", now: () => (now += 100) });
    const urlRec1 = normalizeHostClipboardItem({ id: "u1", type: "text", timestamp: 1_000, content: "https://example.org/a" }, "win-1")!;
    const urlRec2 = normalizeHostClipboardItem({ id: "u2", type: "text", timestamp: 2_000, content: "https://example.org/b" }, "win-1")!;
    await store.put(urlRec1);
    await store.put(urlRec2);

    const schedulerOrder: string[] = [];
    vi.spyOn(urlService, "fetchUrlMetadata").mockResolvedValue({ title: "Fetched", hostname: "example.org" });
    const scheduler = new UrlMetadataScheduler({
      store,
      windowPreferencesStore: { get: async () => ({ ...defaultWindowPreferences, fetchUrlMetadata: true }) } as never,
      onItemUpdated: () => { schedulerOrder.push("scheduler-committed"); },
      fetchDelayMs: 1,
    });
    await runDatabaseCommit(database, async () => {
      scheduler.enqueueRecord(urlRec1);
      await new Promise((resolve) => setTimeout(resolve, 25));
      schedulerOrder.push("outer-commit-done");
    });
    await vi.waitFor(() => expect(schedulerOrder).toContain("scheduler-committed"));
    expect(schedulerOrder).toEqual(["outer-commit-done", "scheduler-committed"]);
    scheduler.destroy();

    raceKind = "url-text-edit";
    const afterTextRace = await store.updateItemUrlMetadata(
      "ztools:u2",
      { title: "Stale Page", hostname: "example.org" },
      { expectedUrl: "https://example.org/b", expectedPayloadRevision: urlRec2.item.payload.revision, preserveCustomTitle: true },
    );
    expect(afterTextRace.item.payload.text).toBe("Cross-window edited text");
    expect(afterTextRace.item.payload.urlMeta).toBeUndefined();

    const urlRec3 = normalizeHostClipboardItem({ id: "u3", type: "text", timestamp: 3_000, content: "https://example.org/c" }, "win-1")!;
    await store.put(urlRec3);
    raceKind = "url-title-rename";
    const afterRenameRace = await store.updateItemUrlMetadata(
      "ztools:u3",
      { title: "Fetched C", hostname: "example.org" },
      { expectedUrl: "https://example.org/c", expectedTitle: urlRec3.item.title, expectedTitleClock: urlRec3.item.fieldClocks.title, preserveCustomTitle: true },
    );
    expect(afterRenameRace.item.title).toBe("Cross-window Custom Title");
    expect(afterRenameRace.item.payload.urlMeta).toEqual({ title: "Fetched C", hostname: "example.org" });

    raceKind = "text-pinboard-assign";
    const afterTextEditRace = await store.updateTextItem("ztools:u3", "Updated local body", "My Title");
    expect(afterTextEditRace.item.pinboardId).toBe("board-concurrent");
    expect(afterTextEditRace.item.payload.text).toBe("Updated local body");
    expect(afterTextEditRace.item.fieldClocks.payload!.wallMs).toBeGreaterThanOrEqual(8_000_000_000_000);
    expect(afterTextEditRace.item.fieldClocks.payload!.counter).toBeGreaterThan(3);
  });

  it("P1 #4: commitSyncedTombstone passes verified _rev and re-merges on 409 without deleting winning local edit", async () => {
    let raceMode: "none" | "winning-edit" | "losing-edit" = "none";
    const { database } = createStrictDb({
      beforeRemove(env, map) {
        const id = String(env._id);
        if (raceMode === "none" || !id.startsWith("pasteboard-pro:record:")) return;
        const current = map.get(id) as { record: CanonicalClipboardRecord; _rev: string } | undefined;
        if (current === undefined) return;
        const mode = raceMode;
        raceMode = "none";
        const wallMs = mode === "winning-edit" ? 5_000 : 1_500;
        const nextItem: PasteItem = {
          ...current.record.item,
          title: mode === "winning-edit" ? "Winning Local Edit" : "Older Local Edit",
          fieldClocks: {
            ...current.record.item.fieldClocks,
            title: { wallMs, counter: 0, deviceId: "dev-local" },
          },
        };
        map.set(id, { ...current, _rev: `99-${mode}`, record: { ...current.record, item: nextItem } });
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "dev-local" });
    const pinboards = new ZToolsPinboardStore(database, { deviceId: "dev-local" });

    const rec1 = normalizeHostClipboardItem({ id: "t1", type: "text", timestamp: 1_000, content: "One" }, "dev-local")!;
    const rec2 = normalizeHostClipboardItem({ id: "t2", type: "text", timestamp: 1_000, content: "Two" }, "dev-local")!;
    await store.put(rec1);
    await store.put(rec2);

    const makeTombstone = (id: string): Tombstone => ({
      id, entityType: "paste_item", deleted: true,
      deletedAt: new Date(2_000).toISOString(), sourceDeviceId: "dev-remote",
      clock: { wallMs: 2_000, counter: 0, deviceId: "dev-remote" },
    });

    raceMode = "winning-edit";
    const outcomeWin = await commitSyncedTombstone({ database, clipboard: store, pinboards, tombstone: makeTombstone("ztools:t1") });
    expect(outcomeWin).toMatchObject({ deleted: false });
    expect((await store.findRecordByItemId("ztools:t1"))?.item.title).toBe("Winning Local Edit");

    raceMode = "losing-edit";
    const outcomeLose = await commitSyncedTombstone({ database, clipboard: store, pinboards, tombstone: makeTombstone("ztools:t2") });
    expect(outcomeLose).toMatchObject({ deleted: true });
    expect(await store.findRecordByItemId("ztools:t2")).toBeUndefined();
  });
});
