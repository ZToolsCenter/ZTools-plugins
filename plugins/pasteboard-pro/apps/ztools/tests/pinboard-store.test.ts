import { describe, expect, it, vi } from "vitest";

import { hasOrderKeyCollision, ORDER_KEY_REBALANCE_THRESHOLD } from "@pasteboard-pro/core";

import { createCheckedZToolsDocumentDatabase } from "../preload/clipboard-document-database";
import type { ZToolsDocumentDatabase } from "../preload/clipboard-store";
import { ZToolsPinboardStore } from "../preload/pinboard-store";

function database(): ZToolsDocumentDatabase {
  const documents = new Map<string, Record<string, unknown>>();
  let revision = 0;
  return {
    async get(id) {
      const document = documents.get(id);
      if (document === undefined) throw { status: 404 };
      return structuredClone(document);
    },
    async put(document) {
      const id = String(document._id);
      const current = documents.get(id);
      if (
        (current !== undefined && document._rev !== current._rev) ||
        (current === undefined && document._rev !== undefined)
      ) {
        throw { status: 409 };
      }
      revision += 1;
      const rev = `${revision}-test`;
      documents.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(options) {
      const start = String(options.startkey ?? "");
      const end = String(options.endkey ?? "\uffff");
      return {
        rows: [...documents.entries()]
          .filter(([id]) => id >= start && id <= end)
          .map(([id, document]) => ({ id, doc: structuredClone(document) })),
      };
    },
    async remove(document) {
      if (typeof document !== "object" || document === null) throw new TypeError();
      documents.delete(String((document as { _id: unknown })._id));
      return { ok: true };
    },
  };
}

describe("ZTools Pinboard store", () => {
  it("creates Pinboards with stable fractional ordering", async () => {
    let id = 0;
    let now = Date.parse("2026-07-16T10:00:00Z");
    const store = new ZToolsPinboardStore(database(), {
      deviceId: "device-a",
      idFactory: () => `board-${++id}`,
      now: () => now++,
    });

    const work = await store.create("Work", "#6F61EA");
    const links = await store.create("Links", "#33A37A");

    expect((await store.list()).map((board) => board.id)).toEqual([
      work.id,
      links.id,
    ]);
    expect(work.orderKey < links.orderKey).toBe(true);
  });

  it("renames and reorders Pinboards without replacing unrelated fields", async () => {
    let id = 0;
    let now = Date.parse("2026-07-16T10:00:00Z");
    const store = new ZToolsPinboardStore(database(), {
      deviceId: "device-a",
      idFactory: () => `board-${++id}`,
      now: () => now++,
    });
    const first = await store.create("First", "#111111");
    const second = await store.create("Second", "#222222");
    const third = await store.create("Third", "#333333");

    const renamed = await store.rename(second.id, "Reference");
    await store.moveBetween(third.id, undefined, first.id);

    expect(renamed).toMatchObject({
      id: second.id,
      name: "Reference",
      color: "#222222",
    });
    expect((await store.list()).map((board) => board.id)).toEqual([
      third.id,
      first.id,
      second.id,
    ]);
  });

  it("rejects blank names and missing reorder anchors", async () => {
    const store = new ZToolsPinboardStore(database(), {
      deviceId: "device-a",
      idFactory: () => "board-1",
      now: () => 1,
    });
    const board = await store.create("Board", "#ffffff");

    await expect(store.rename(board.id, "   ")).rejects.toThrow(/name/i);
    await expect(store.moveBetween(board.id, "missing", undefined)).rejects.toThrow(
      /anchor/i,
    );
  });

  it("updates color and replaces a deleted Pinboard with a sync tombstone", async () => {
    let now = Date.parse("2026-07-17T00:00:00Z");
    const db = database();
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-a",
      idFactory: () => "board-1",
      now: () => now++,
    });
    const board = await store.create("Board", "#111111");

    await expect(store.updateColor(board.id, "#aabbcc")).resolves.toMatchObject({
      color: "#AABBCC",
    });
    const tombstone = await store.delete(board.id);

    expect(await store.list()).toEqual([]);
    expect(tombstone).toMatchObject({
      id: board.id,
      entityType: "pinboard",
      deleted: true,
      sourceDeviceId: "device-a",
    });
    await expect(
      db.get(`pasteboard-pro:tombstone:pinboard:${board.id}`),
    ).resolves.toMatchObject({ tombstone });
  });

  it("creates a deletion clock newer than every synchronized Pinboard field", async () => {
    const db = database();
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-local",
      now: () => 1_000,
    });
    await store.putSynced({
      id: "board-future",
      name: "Future",
      color: "#123456",
      orderKey: "a0",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:02.000Z",
      fieldClocks: {
        name: { wallMs: 2_000, counter: 0, deviceId: "device-remote" },
        color: { wallMs: 2_100, counter: 0, deviceId: "device-remote" },
        orderKey: { wallMs: 2_200, counter: 0, deviceId: "device-remote" },
      },
    });

    const tombstone = await store.delete("board-future");

    expect(tombstone.clock).toEqual({
      wallMs: 2_201,
      counter: 0,
      deviceId: "device-local",
    });
    expect(await store.list()).toEqual([]);
  });

  it("removes a new tombstone when deleting the Pinboard document fails", async () => {
    const base = database();
    let rejectPinboardRemoval = true;
    const db: ZToolsDocumentDatabase = {
      ...base,
      async remove(document) {
        const id = String((document as { _id?: unknown })._id);
        if (rejectPinboardRemoval && id.startsWith("pasteboard-pro:pinboard:")) {
          rejectPinboardRemoval = false;
          throw new Error("simulated delete failure");
        }
        return base.remove!(document);
      },
    };
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-a",
      idFactory: () => "board-1",
      now: () => Date.parse("2026-07-17T00:00:00Z"),
    });
    const board = await store.create("Board", "#111111");

    await expect(store.delete(board.id)).rejects.toThrow("simulated delete failure");
    await expect(store.list()).resolves.toEqual([board]);
    await expect(
      db.get(`pasteboard-pro:tombstone:pinboard:${board.id}`),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("rebalances exhausted prefix gaps, overlong keys, and cross-device collisions deterministically", async () => {
    let now = Date.parse("2026-07-18T00:00:00Z");
    const db = database();
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-local",
      idFactory: () => "board-new",
      now: () => now++,
    });

    // 1) Exhausted prefix gap ("a" vs "a0") with a future remote clock.
    await store.putSynced({
      id: "board-1",
      name: "One",
      color: "#111111",
      orderKey: "a",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
      fieldClocks: { orderKey: { wallMs: now + 50_000, counter: 2, deviceId: "device-remote" } },
    });
    await store.putSynced({
      id: "board-2",
      name: "Two",
      color: "#222222",
      orderKey: "a0",
      createdAt: "2026-07-17T00:00:01.000Z",
      updatedAt: "2026-07-17T00:00:01.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "device-remote" } },
    });
    await store.putSynced({
      id: "board-3",
      name: "Three",
      color: "#333333",
      orderKey: "z".repeat(128),
      createdAt: "2026-07-17T00:00:02.000Z",
      updatedAt: "2026-07-17T00:00:02.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "device-remote" } },
    });

    await store.moveBetween("board-3", "board-1", "board-2");
    const afterGapMove = await store.list();
    expect(afterGapMove.map((board) => board.id)).toEqual([
      "board-1",
      "board-3",
      "board-2",
    ]);
    expect(hasOrderKeyCollision(afterGapMove)).toBe(false);
    expect(
      afterGapMove.every((board) => board.orderKey.length < ORDER_KEY_REBALANCE_THRESHOLD),
    ).toBe(true);
    // Remote clock ahead of local now must still be strictly beaten via HLC counter.
    expect(afterGapMove[0]!.fieldClocks.orderKey!.counter).toBeGreaterThan(2);

    // 2) Cross-device equal sort key collision.
    await store.putSynced({
      ...afterGapMove[1]!,
      orderKey: afterGapMove[0]!.orderKey,
    });
    const created = await store.create("Four", "#444444");
    const afterCollision = await store.list();
    expect(hasOrderKeyCollision(afterCollision)).toBe(false);
    expect(afterCollision.at(-1)?.id).toBe(created.id);

    // 3) Stress test: 120 consecutive moves into the exact same first gap.
    for (let step = 0; step < 120; step += 1) {
      const current = await store.list();
      const tail = current.at(-1)!;
      await store.moveBetween(tail.id, current[0]!.id, current[1]!.id);
    }
    const afterStress = await store.list();
    expect(hasOrderKeyCollision(afterStress)).toBe(false);
    expect(
      afterStress.every((board) => board.orderKey.length < ORDER_KEY_REBALANCE_THRESHOLD),
    ).toBe(true);
  });

  it("handles missing pinboards cleanly on the checked adapter where raw.get returns null", async () => {
    const rawRemove = vi.fn(async () => ({ ok: true, id: "unexpected" }));
    const checked = createCheckedZToolsDocumentDatabase({
      get: async () => null,
      put: async (document) => ({ ok: true, id: document._id, rev: "1-a" }),
      allDocs: async () => [],
      remove: rawRemove,
    });
    const store = new ZToolsPinboardStore(checked, {
      deviceId: "device-a",
      now: () => 1_000,
    });

    await expect(store.removeSynced("already-deleted")).resolves.toBeUndefined();
    expect(rawRemove).not.toHaveBeenCalled();
    await expect(store.rename("missing-board", "New Name")).rejects.toThrow(
      /does not exist/i,
    );
  });

  it("validates create() inputs before rebalancing and rolls back on mid-rebalance or target failure", async () => {
    const base = database();
    let putCalls = 0;
    let putInterceptor:
      | ((doc: Record<string, unknown>, proceed: () => Promise<unknown>) => Promise<unknown>)
      | undefined;
    const db: ZToolsDocumentDatabase = {
      ...base,
      async put(doc) {
        putCalls += 1;
        return putInterceptor !== undefined
          ? await putInterceptor(doc, () => base.put(doc))
          : await base.put(doc);
      },
    };
    let now = Date.parse("2026-07-18T00:00:00Z");
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-a",
      idFactory: () => "board-new",
      now: () => now++,
    });

    for (const [id, name, color, sec] of [
      ["board-1", "One", "#111111", "00"],
      ["board-2", "Two", "#222222", "01"],
      ["board-3", "Three", "#333333", "02"],
    ] as const) {
      await store.putSynced({
        id,
        name,
        color,
        orderKey: "a",
        createdAt: `2026-07-17T00:00:${sec}.000Z`,
        updatedAt: `2026-07-17T00:00:${sec}.000Z`,
        fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
      });
    }
    const before = await store.list();

    // Invalid name / color must fail BEFORE any DB write or rebalance.
    putCalls = 0;
    await expect(store.create("   ", "#445566")).rejects.toThrow(/name/i);
    await expect(store.create("Valid", "bad-color")).rejects.toThrow(/color/i);
    expect(putCalls).toBe(0);
    expect(await store.list()).toEqual(before);

    // Mid-rebalance failure must roll back already-written boards.
    let failedMidway = false;
    putInterceptor = async (doc, proceed) => {
      if (!failedMidway && doc._id === "pasteboard-pro:pinboard:board-2") {
        failedMidway = true;
        throw new Error("mid-rebalance write error");
      }
      return await proceed();
    };
    await expect(store.create("Four", "#445566")).rejects.toThrow("mid-rebalance write error");
    putInterceptor = undefined;
    expect(await store.list()).toEqual(before);

    // Target create failure after rebalance must roll back all rebalanced boards.
    putInterceptor = async (doc, proceed) => {
      if (doc._id === "pasteboard-pro:pinboard:board-new") {
        throw new Error("create target write error");
      }
      return await proceed();
    };
    await expect(store.create("Four", "#445566")).rejects.toThrow("create target write error");
    putInterceptor = undefined;
    expect(await store.list()).toEqual(before);

    // Target move failure after rebalance must roll back all rebalanced boards.
    putInterceptor = async (doc, proceed) => {
      if (doc._id === "pasteboard-pro:pinboard:board-3") {
        throw new Error("move target write error");
      }
      return await proceed();
    };
    await expect(store.moveBetween("board-3", "board-1", "board-2")).rejects.toThrow(
      "move target write error",
    );
    putInterceptor = undefined;
    expect(await store.list()).toEqual(before);
  });

  it("uses conditional CAS on rebalance rollback so concurrent edits and deletions are skipped safely", async () => {
    const base = database();
    let putInterceptor:
      | ((doc: Record<string, unknown>, proceed: () => Promise<unknown>) => Promise<unknown>)
      | undefined;
    const db: ZToolsDocumentDatabase = {
      ...base,
      async put(doc) {
        return putInterceptor !== undefined
          ? await putInterceptor(doc, () => base.put(doc))
          : await base.put(doc);
      },
    };
    let now = Date.parse("2026-07-19T00:00:00Z");
    const store = new ZToolsPinboardStore(db, {
      deviceId: "device-a",
      idFactory: () => "board-new",
      now: () => now++,
    });

    for (const [id, name, color, sec] of [
      ["board-1", "One", "#111111", "00"],
      ["board-2", "Two", "#222222", "01"],
      ["board-3", "Three", "#333333", "02"],
    ] as const) {
      await store.putSynced({
        id,
        name,
        color,
        orderKey: "a",
        createdAt: `2026-07-17T00:00:${sec}.000Z`,
        updatedAt: `2026-07-17T00:00:${sec}.000Z`,
        fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
      });
    }

    // 1) Concurrent rename of board-1 and deletion of board-2 before target write fails:
    // rollback must preserve board-1's rename, never resurrect board-2, and still roll back board-3.
    let concurrentMutationsApplied = false;
    putInterceptor = async (doc, proceed) => {
      if (doc._id === "pasteboard-pro:pinboard:board-new" && !concurrentMutationsApplied) {
        concurrentMutationsApplied = true;
        putInterceptor = undefined;
        await store.rename("board-1", "Concurrent Rename");
        await store.delete("board-2");
        throw new Error("target create failed");
      }
      return await proceed();
    };
    await expect(store.create("Four", "#445566")).rejects.toThrow("target create failed");
    const afterConcurrent = await store.list();
    expect(afterConcurrent.map((board) => board.id).sort()).toEqual(["board-1", "board-3"]);
    expect(afterConcurrent.find((board) => board.id === "board-1")?.name).toBe("Concurrent Rename");
    expect(afterConcurrent.find((board) => board.id === "board-1")?.orderKey).not.toBe("a");
    expect(afterConcurrent.find((board) => board.id === "board-2")).toBeUndefined();
    expect(afterConcurrent.find((board) => board.id === "board-3")?.orderKey).toBe("a");

    // 2) Direct 409 / 404 CAS race thrown by database.put during rollback must skip cleanly
    // (no AggregateError) while strictly passing writtenRev.
    await store.putSynced({
      id: "board-1",
      name: "One",
      color: "#111111",
      orderKey: "a",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
    });
    await store.putSynced({
      id: "board-2",
      name: "Two",
      color: "#222222",
      orderKey: "a",
      createdAt: "2026-07-17T00:00:01.000Z",
      updatedAt: "2026-07-17T00:00:01.000Z",
      fieldClocks: { orderKey: { wallMs: 1_000, counter: 0, deviceId: "d" } },
    });
    const writtenRevs = new Map<string, string>();
    const rollbackRevs = new Map<string, string | undefined>();
    let inRollback = false;
    putInterceptor = async (doc, proceed) => {
      const id = String(doc._id);
      if (id === "pasteboard-pro:pinboard:board-new") {
        inRollback = true;
        throw new Error("target race failed");
      }
      if (inRollback) {
        rollbackRevs.set(id, typeof doc._rev === "string" ? doc._rev : undefined);
        if (id === "pasteboard-pro:pinboard:board-1") throw { status: 409 };
        if (id === "pasteboard-pro:pinboard:board-2") throw { status: 404 };
        return await proceed();
      }
      const ack = (await proceed()) as { rev?: string };
      if (ack.rev !== undefined) writtenRevs.set(id, ack.rev);
      return ack;
    };
    await expect(store.create("Four", "#445566")).rejects.toThrow("target race failed");
    putInterceptor = undefined;
    for (const [id, rev] of rollbackRevs) {
      expect(rev).toBe(writtenRevs.get(id));
    }
    const afterRace = await store.list();
    expect(afterRace.find((board) => board.id === "board-3")?.orderKey).toBe("a");
  });
});
