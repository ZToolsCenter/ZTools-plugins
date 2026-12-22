import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { HybridClock, PasteItem } from "@pasteboard-pro/core";
import { compareClock } from "@pasteboard-pro/sync-protocol";

import {
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { ZToolsListOrderStore } from "../preload/list-order-store";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import {
  PasteStackRuntime,
  createZToolsGlobalPasteHook,
  type ClipboardWriter,
} from "../preload/paste-stack-runtime";
import { ZToolsPasteStackStore } from "../preload/paste-stack-store";
import { createZToolsPreloadBridge } from "../preload/ztools-preload-bridge";

type StrictDbHooks = Readonly<{
  beforePut?: (
    document: Record<string, unknown>,
    docs: Map<string, Record<string, unknown>>,
    nextRev: () => string,
  ) => Promise<void> | void;
}>;

function createStrictDatabase(hooks: StrictDbHooks = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  let revSeq = 0;
  const nextRev = () => `${++revSeq}-strict`;
  const database: ZToolsDocumentDatabase = {
    async get(id: string) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document: Record<string, unknown>) {
      await hooks.beforePut?.(document, docs, nextRev);
      const id = String(document._id);
      const current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) {
        throw { status: 409 };
      }
      const rev = nextRev();
      docs.set(id, { ...structuredClone(document), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(options?: Readonly<Record<string, unknown>>) {
      const start = String(options?.startkey ?? "");
      const end = String(options?.endkey ?? "\uffff");
      return {
        rows: [...docs.entries()]
          .filter(([id]) => id >= start && id <= end)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([id, doc]) => ({ id, doc: structuredClone(doc) })),
      };
    },
    async remove(docOrId: unknown) {
      const env = typeof docOrId === "string" ? { _id: docOrId } : (docOrId as Record<string, unknown>);
      const id = String(env._id);
      const current = docs.get(id);
      if (current === undefined) throw { status: 404 };
      if (env._rev !== undefined && env._rev !== current._rev) throw { status: 409 };
      docs.delete(id);
      return { ok: true, id, rev: nextRev() };
    },
  };
  return { database, docs };
}

function createFakeMonitorProcess() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
  const written: string[] = [];
  proc.stdin.on("data", (chunk: Buffer | string) => { written.push(String(chunk)); });
  return { proc, written };
}

function makeTextRecord(id: string, text: string): CanonicalClipboardRecord {
  const base = structuredClone(historyFixture.find((item) => item.kind === "text")!) as PasteItem;
  return {
    item: {
      ...base,
      id,
      contentFingerprint: `fp-${id}`,
      payload: { ...base.payload, text, revision: `rev-${id}` },
    },
    origin: { host: "sync", remoteAvailable: true },
  };
}

function makeClipboard(overrides: Partial<ClipboardWriter> = {}): ClipboardWriter {
  return { write: vi.fn(), writeText: vi.fn(), writeImage: vi.fn(), writeBuffer: vi.fn(), ...overrides };
}

async function flushMicrotasks(count = 10): Promise<void> {
  for (let i = 0; i < count; i += 1) await Promise.resolve();
}

function mutateStoredItem(
  docs: Map<string, Record<string, unknown>>,
  docId: string,
  nextRev: () => string,
  updater: (item: PasteItem) => PasteItem,
): void {
  const current = structuredClone(docs.get(docId)!);
  const record = current.record as { item: PasteItem };
  record.item = updater(record.item);
  current._rev = nextRev();
  docs.set(docId, current);
}

function createPinboardBridge(
  database: ZToolsDocumentDatabase,
  store: ZToolsCanonicalClipboardStore,
  pinboardStore: ZToolsPinboardStore,
  listOrderStore: ZToolsListOrderStore,
) {
  return createZToolsPreloadBridge({
    ztools: {}, clipboard: {}, nativeImage: {}, platformCapabilities: {}, hostCompatibility: {},
    services: { database, isPrimaryWindow: true, store, pinboardStore, listOrderStore },
    coordinator: {
      broadcastHistoryChanged: vi.fn(),
      scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} })),
      reportSynchronizationError: vi.fn(),
    },
  } as never);
}

async function createArmedMonitorRuntime(input: Readonly<{
  itemIds: string[];
  nowMs?: number;
  simulatePasteDelayMs?: number;
}>) {
  const nowMs = input.nowMs ?? 10_000;
  const processes: Array<ReturnType<typeof createFakeMonitorProcess>> = [];
  const simulatePaste = vi.fn();
  const writtenTexts: string[] = [];
  const changes: string[][] = [];
  const pasteErrors: Array<{ itemId: string; message: string }> = [];
  const records = new Map(
    input.itemIds.map((id, index) => [id, makeTextRecord(id, `queued-value-${index + 1}`)]),
  );
  const stackStore = new ZToolsPasteStackStore(createStrictDatabase().database);
  const hook = createZToolsGlobalPasteHook({
    platform: "darwin",
    simulatePaste,
    now: () => nowMs,
    simulatePasteDelayMs: input.simulatePasteDelayMs ?? 20,
    spawnProcess: () => {
      const next = createFakeMonitorProcess();
      processes.push(next);
      return next.proc as never;
    },
  })!;
  const runtime = new PasteStackRuntime(
    stackStore,
    { findRecordByItemId: async (id) => records.get(id) },
    makeClipboard({ writeText: (text) => { writtenTexts.push(text); } }),
    { createFromPath: vi.fn() } as never,
    hook,
    (state) => { changes.push([...state.itemIds]); },
    { now: () => nowMs, onPasteError: (error, itemId) => pasteErrors.push({ itemId, message: error.message }) },
  );
  const arming = runtime.replace({ direction: "forward", itemIds: input.itemIds });
  await flushMicrotasks(3);
  processes[0]!.proc.stdout.write("ready\n");
  await arming;
  return { nowMs, processes, first: processes[0]!, simulatePaste, writtenTexts, changes, pasteErrors, stackStore, runtime };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("P1 #3-bridge — deletePinboard rollback uses per-record CAS against 409 conflicts and deletions", () => {
  it("preserves cross-window concurrent text/title edits on 409 conflict and never resurrects deleted records", async () => {
    let rollbackActive = false;
    let editConflictInjected = false;
    let deleteConflictInjected = false;
    let editRollbackAttempts = 0;

    const { database, docs } = createStrictDatabase({
      beforePut(document, map, nextRev) {
        if (!rollbackActive) return;
        const id = String(document._id);
        if (id === "pasteboard-pro:record:fp-item-edit") {
          editRollbackAttempts += 1;
          if (!editConflictInjected) {
            editConflictInjected = true;
            mutateStoredItem(map, id, nextRev, (item) => ({
              ...item,
              title: "Window 2 Concurrent Title",
              updatedAt: "2026-12-21T12:00:00.000Z",
              payload: { ...item.payload, text: "Window 2 Concurrent Text", revision: "rev-window-2" },
              fieldClocks: {
                ...item.fieldClocks,
                title: { wallMs: 1_900_000_000_010, counter: 0, deviceId: "win-2" },
                payload: { wallMs: 1_900_000_000_010, counter: 1, deviceId: "win-2" },
              },
            }));
          }
        }
        if (id === "pasteboard-pro:record:fp-item-del-mid" && !deleteConflictInjected) {
          deleteConflictInjected = true;
          map.delete(id);
        }
      },
    });

    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "win-1" });
    const pinboardStore = new ZToolsPinboardStore(database, { deviceId: "win-1" });
    const listOrderStore = new ZToolsListOrderStore(database);
    await store.put(makeTextRecord("item-edit", "original text"));
    await store.put(makeTextRecord("item-del-before", "delete before rollback"));
    await store.put(makeTextRecord("item-del-mid", "delete mid rollback"));
    await store.put(makeTextRecord("item-healthy", "keep healthy"));

    const boardA = await pinboardStore.create("Board A", "#1188ff");
    const assigned = await store.assignToPinboard(
      ["item-edit", "item-del-before", "item-del-mid", "item-healthy"],
      boardA.id,
    );
    const editOrderKey = assigned.find((r) => r.item.id === "item-edit")!.item.pinboardOrderKey;
    const bridge = createPinboardBridge(database, store, pinboardStore, listOrderStore);

    let unassignClockForEdit: HybridClock | undefined;
    vi.spyOn(pinboardStore, "delete").mockImplementationOnce(async () => {
      unassignClockForEdit = (await store.findRecordByItemId("item-edit"))?.item.fieldClocks.pinboardId;
      await store.deleteRecords(["item-del-before"]);
      rollbackActive = true;
      throw new Error("pinboard delete failed");
    });

    await expect(bridge.deletePinboard(boardA.id)).rejects.toThrow("pinboard delete failed");
    expect(editConflictInjected).toBe(true);
    expect(deleteConflictInjected).toBe(true);
    expect(editRollbackAttempts).toBe(2);

    const restoredEdit = await store.findRecordByItemId("item-edit");
    expect(restoredEdit?.item.payload.text).toBe("Window 2 Concurrent Text");
    expect(restoredEdit?.item.title).toBe("Window 2 Concurrent Title");
    expect(restoredEdit?.item.pinboardId).toBe(boardA.id);
    expect(restoredEdit?.item.pinboardOrderKey).toBe(editOrderKey);
    expect(compareClock(restoredEdit!.item.fieldClocks.pinboardId!, unassignClockForEdit!)).toBeGreaterThan(0);

    expect(await store.findRecordByItemId("item-del-before")).toBeUndefined();
    expect(await store.findRecordByItemId("item-del-mid")).toBeUndefined();
    expect(docs.has("pasteboard-pro:record:fp-item-del-mid")).toBe(false);
    expect((await store.findRecordByItemId("item-healthy"))?.item.pinboardId).toBe(boardA.id);
  });

  it("skips restoring on 409 retry when another window reassigned or advanced pinboardId clock mid-rollback", async () => {
    let rollbackActive = false;
    let movedConflictInjected = false;
    let clockConflictInjected = false;
    let boardBId = "";

    const { database } = createStrictDatabase({
      beforePut(document, map, nextRev) {
        if (!rollbackActive) return;
        const id = String(document._id);
        if (id === "pasteboard-pro:record:fp-item-moved-409" && !movedConflictInjected) {
          movedConflictInjected = true;
          mutateStoredItem(map, id, nextRev, (item) => ({
            ...item,
            pinboardId: boardBId,
            fieldClocks: { ...item.fieldClocks, pinboardId: { wallMs: 2_000_000_000_001, counter: 0, deviceId: "win-2" } },
          }));
        }
        if (id === "pasteboard-pro:record:fp-item-clock-409" && !clockConflictInjected) {
          clockConflictInjected = true;
          mutateStoredItem(map, id, nextRev, (item) => ({
            ...item,
            fieldClocks: { ...item.fieldClocks, pinboardId: { wallMs: 2_000_000_000_002, counter: 0, deviceId: "win-2" } },
          }));
        }
      },
    });

    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "win-1" });
    const pinboardStore = new ZToolsPinboardStore(database, { deviceId: "win-1" });
    const listOrderStore = new ZToolsListOrderStore(database);
    await store.put(makeTextRecord("item-moved-409", "moved mid rollback"));
    await store.put(makeTextRecord("item-clock-409", "re-unassigned mid rollback"));

    const boardA = await pinboardStore.create("Board A", "#1188ff");
    const boardB = await pinboardStore.create("Board B", "#ff8811");
    boardBId = boardB.id;
    await store.assignToPinboard(["item-moved-409", "item-clock-409"], boardA.id);

    const bridge = createPinboardBridge(database, store, pinboardStore, listOrderStore);
    vi.spyOn(pinboardStore, "delete").mockImplementationOnce(async () => {
      rollbackActive = true;
      throw new Error("pinboard delete failed");
    });

    await expect(bridge.deletePinboard(boardA.id)).rejects.toThrow("pinboard delete failed");
    expect(movedConflictInjected).toBe(true);
    expect(clockConflictInjected).toBe(true);
    expect((await store.findRecordByItemId("item-moved-409"))?.item.pinboardId).toBe(boardB.id);
    expect((await store.findRecordByItemId("item-clock-409"))?.item.pinboardId).toBeUndefined();
  });
});

describe("P1 #6 — unexpected monitor exit after consumed ACK recovers head item instead of dropping it", () => {
  it("cancels pending simulatePaste timer, calls onPasteError, and restores head item on unexpected close", async () => {
    vi.useFakeTimers();
    const { nowMs, processes, first, simulatePaste, writtenTexts, changes, pasteErrors, stackStore, runtime } =
      await createArmedMonitorRuntime({ itemIds: ["item-1", "item-2"] });

    first.proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(2);
    expect(first.written.join("")).toContain("consume:1\n");

    first.proc.stdout.write("ack:1:consumed\n");
    await flushMicrotasks(2);
    expect(writtenTexts).toEqual(["queued-value-1"]);
    expect(first.written.join("")).toContain("allow-next\n");
    expect(simulatePaste).not.toHaveBeenCalled();

    // Monitor crashes BEFORE the 20ms simulatePaste timer fires.
    first.proc.stderr.write("Segmentation fault\n");
    first.proc.emit("close", 139);
    expect(changes.at(-1)).toEqual(["item-1", "item-2"]);
    await runtime.refreshFromStore();

    expect(pasteErrors).toEqual([
      { itemId: "item-1", message: expect.stringContaining("Segmentation fault") },
    ]);
    await expect(stackStore.get()).resolves.toEqual({ direction: "forward", itemIds: ["item-1", "item-2"] });

    await vi.advanceTimersByTimeAsync(50);
    expect(simulatePaste).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(processes).toHaveLength(2);
    runtime.dispose();
  });

  it("restores the last item before onStopped so a 1-item queue cancels teardown and restarts monitor", async () => {
    vi.useFakeTimers();
    const { nowMs, processes, first, simulatePaste, changes, pasteErrors, stackStore, runtime } =
      await createArmedMonitorRuntime({ itemIds: ["only-item"] });

    first.proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(2);
    first.proc.stdout.write("ack:1:consumed\n");
    await flushMicrotasks(2);

    first.proc.emit("close", 1);
    expect(changes.at(-1)).toEqual(["only-item"]);
    await runtime.refreshFromStore();

    expect(pasteErrors).toHaveLength(1);
    expect(pasteErrors[0]?.itemId).toBe("only-item");
    await expect(stackStore.get()).resolves.toEqual({ direction: "forward", itemIds: ["only-item"] });

    await vi.advanceTimersByTimeAsync(150);
    expect(simulatePaste).not.toHaveBeenCalled();
    expect(processes).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(900);
    expect(processes).toHaveLength(2);
    runtime.dispose();
  });

  it("recovers consumed head item once on unexpected monitor error followed by close", async () => {
    vi.useFakeTimers();
    const { nowMs, first, simulatePaste, changes, pasteErrors, stackStore, runtime } =
      await createArmedMonitorRuntime({ itemIds: ["item-a", "item-b"] });

    first.proc.stdout.write(`paste:4:${nowMs + 200}\n`);
    await flushMicrotasks(2);
    first.proc.stdout.write("ack:4:consumed\n");
    await flushMicrotasks(2);

    first.proc.emit("error", Object.assign(new Error("broken monitor pipe"), { code: "EPIPE" }));
    first.proc.emit("close", 1);
    expect(changes.at(-1)).toEqual(["item-a", "item-b"]);
    await runtime.refreshFromStore();

    expect(pasteErrors).toEqual([
      { itemId: "item-a", message: expect.stringContaining("broken monitor pipe") },
    ]);
    await expect(stackStore.get()).resolves.toEqual({ direction: "forward", itemIds: ["item-a", "item-b"] });

    await vi.advanceTimersByTimeAsync(50);
    expect(simulatePaste).not.toHaveBeenCalled();
    runtime.dispose();
  });

  it("does not invoke onPasteError or resurrect items when queue is intentionally cleared before simulatePaste fires", async () => {
    vi.useFakeTimers();
    const { nowMs, first, simulatePaste, pasteErrors, stackStore, runtime } =
      await createArmedMonitorRuntime({ itemIds: ["item-1"] });

    first.proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(2);
    first.proc.stdout.write("ack:1:consumed\n");
    await flushMicrotasks(2);

    await runtime.replace({ direction: "forward", itemIds: [] });
    first.proc.emit("close", 143);
    await runtime.refreshFromStore();

    await vi.advanceTimersByTimeAsync(50);
    expect(pasteErrors).toEqual([]);
    expect(simulatePaste).not.toHaveBeenCalled();
    await expect(stackStore.get()).resolves.toEqual({ direction: "forward", itemIds: [] });
    runtime.dispose();
  });

  it("defers scheduleSync stop while a post-ACK simulatePaste timer is still pending on the last item", async () => {
    vi.useFakeTimers();
    const { nowMs, first, simulatePaste, pasteErrors, runtime } =
      await createArmedMonitorRuntime({ itemIds: ["slow-last"], simulatePasteDelayMs: 150 });

    first.proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(2);
    first.proc.stdout.write("ack:1:consumed\n");
    await flushMicrotasks(2);

    await vi.advanceTimersByTimeAsync(100);
    expect(first.proc.kill).not.toHaveBeenCalled();
    expect(simulatePaste).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(50);
    expect(simulatePaste).toHaveBeenCalledOnce();
    expect(pasteErrors).toEqual([]);

    await vi.advanceTimersByTimeAsync(50);
    expect(first.proc.kill).toHaveBeenCalledOnce();
    runtime.dispose();
  });
});
