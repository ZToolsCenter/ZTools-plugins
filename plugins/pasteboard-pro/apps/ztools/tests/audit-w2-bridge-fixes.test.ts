import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { PasteItem } from "@pasteboard-pro/core";

import {
  ZToolsCanonicalClipboardStore,
  type CanonicalClipboardRecord,
  type ZToolsDocumentDatabase,
} from "../preload/clipboard-store";
import { ZToolsListOrderStore } from "../preload/list-order-store";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import {
  defaultPrivacySettings,
  matchesExcludedContent,
  shouldPersistClipboard,
  type ClipboardPrivacyRules,
  type PrivacySettings,
} from "../preload/privacy";
import {
  PasteStackMonitorError,
  PasteStackRuntime,
  createZToolsGlobalPasteHook,
  type ClipboardWriter,
} from "../preload/paste-stack-runtime";
import { ZToolsPasteStackStore } from "../preload/paste-stack-store";
import { createZToolsPreloadBridge } from "../preload/ztools-preload-bridge";

function createMemoryDatabase(): ZToolsDocumentDatabase {
  const docs = new Map<string, Record<string, unknown>>();
  let revSeq = 0;
  return {
    async get(id: string) {
      const doc = docs.get(id);
      if (doc === undefined) throw { status: 404 };
      return structuredClone(doc);
    },
    async put(doc: Record<string, unknown>) {
      const id = String(doc._id);
      const rev = `${++revSeq}-mem`;
      docs.set(id, { ...structuredClone(doc), _rev: rev });
      return { ok: true, id, rev };
    },
    async allDocs(options?: { startkey?: string; endkey?: string }) {
      const rows = [...docs.values()]
        .filter((doc) => {
          const id = String(doc._id);
          return (
            (options?.startkey === undefined || id >= options.startkey) &&
            (options?.endkey === undefined || id <= options.endkey)
          );
        })
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
        .map((doc) => ({ id: String(doc._id), doc: structuredClone(doc) }));
      return { rows };
    },
    async remove(docOrId: string | Record<string, unknown>) {
      const id = typeof docOrId === "string" ? docOrId : String(docOrId._id);
      docs.delete(id);
      return { ok: true, id };
    },
  };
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
    item: { ...base, id, contentFingerprint: `fp-${id}`, payload: { ...base.payload, text, revision: `rev-${id}` } },
    origin: { host: "sync", remoteAvailable: true },
  };
}

function makeImageRecord(id: string, imagePath: string, revision = `rev-${id}`): CanonicalClipboardRecord {
  const { ocrText: _ocrText, ...base } = structuredClone(
    historyFixture.find((item) => item.kind === "image")!,
  ) as PasteItem;
  return {
    item: { ...base, id, contentFingerprint: `fp-${id}`, payload: { ...base.payload, revision } },
    origin: { host: "sync", remoteAvailable: true, imagePath },
  };
}

function makeNativeImage(empty: boolean) {
  return { isEmpty: () => empty, resize: vi.fn(), toJPEG: vi.fn() };
}

function makeClipboard(overrides: Partial<ClipboardWriter> = {}): ClipboardWriter {
  return { write: vi.fn(), writeText: vi.fn(), writeImage: vi.fn(), writeBuffer: vi.fn(), ...overrides };
}

async function flushMicrotasks(count = 2): Promise<void> {
  for (let i = 0; i < count; i += 1) await Promise.resolve();
}

async function createArmedHookRuntime(input: Readonly<{
  nowMs: number;
  records: ReadonlyMap<string, CanonicalClipboardRecord>;
  itemIds: string[];
  clipboard?: ClipboardWriter;
  nativeImage?: Record<string, unknown>;
  readFile?: (filePath: string) => Promise<Buffer>;
}>) {
  const { proc, written } = createFakeMonitorProcess();
  const simulatePaste = vi.fn();
  const pasteErrors: Array<{ itemId: string; message: string }> = [];
  const hook = createZToolsGlobalPasteHook({
    platform: "darwin",
    simulatePaste,
    now: () => input.nowMs,
    simulatePasteDelayMs: 20,
    spawnProcess: () => proc as never,
  })!;
  const runtime = new PasteStackRuntime(
    new ZToolsPasteStackStore(createMemoryDatabase()),
    { findRecordByItemId: async (id) => input.records.get(id) },
    input.clipboard ?? makeClipboard(),
    (input.nativeImage ?? { createFromPath: vi.fn() }) as never,
    hook,
    undefined,
    {
      now: () => input.nowMs,
      ...(input.readFile === undefined ? {} : { readFile: input.readFile }),
      onPasteError: (error, itemId) => pasteErrors.push({ itemId, message: error.message }),
    },
  );
  const replacePromise = runtime.replace({ direction: "forward", itemIds: input.itemIds });
  await flushMicrotasks();
  proc.stdout.write("ready\n");
  await replacePromise;
  return { proc, written, simulatePaste, pasteErrors, runtime };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("P1 #5 (bridge) — deletePinboard rollback preserves concurrent edits, moves, and deletes", () => {
  it("restores only pinboard assignment fields onto latest records without clobbering concurrent edits", async () => {
    const db = createMemoryDatabase();
    const store = new ZToolsCanonicalClipboardStore(db, { deviceId: "dev-1" });
    const pinboardStore = new ZToolsPinboardStore(db, { deviceId: "dev-1" });
    const listOrderStore = new ZToolsListOrderStore(db);

    await store.put(makeTextRecord("item-edit", "before edit"));
    await store.put(makeTextRecord("item-moved", "move me"));
    await store.put(makeTextRecord("item-deleted", "delete me"));
    await store.put(makeTextRecord("item-reunassigned", "re-unassign me"));

    const boardA = await pinboardStore.create("Board A", "#1188ff");
    const boardB = await pinboardStore.create("Board B", "#ff8811");
    const assigned = await store.assignToPinboard(
      ["item-edit", "item-moved", "item-deleted", "item-reunassigned"],
      boardA.id,
    );
    const originalOrderKey = assigned.find((r) => r.item.id === "item-edit")!.item.pinboardOrderKey;

    const bridge = createZToolsPreloadBridge({
      ztools: {}, clipboard: {}, nativeImage: {}, platformCapabilities: {}, hostCompatibility: {},
      services: { database: db, isPrimaryWindow: true, store, pinboardStore, listOrderStore },
      coordinator: {
        broadcastHistoryChanged: vi.fn(),
        scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} })),
        reportSynchronizationError: vi.fn(),
      },
    } as never);

    vi.spyOn(pinboardStore, "delete").mockImplementationOnce(async () => {
      await store.updateTextItem("item-edit", "after concurrent edit", "New Custom Title");
      await store.assignToPinboard(["item-moved"], boardB.id);
      await store.deleteRecords(["item-deleted"]);
      await store.assignToPinboard(["item-reunassigned"], boardB.id);
      await store.assignToPinboard(["item-reunassigned"], undefined);
      throw new Error("pinboard delete failed");
    });

    await expect(bridge.deletePinboard(boardA.id)).rejects.toThrow("pinboard delete failed");

    const edited = await store.findRecordByItemId("item-edit");
    expect(edited?.item.payload.text).toBe("after concurrent edit");
    expect(edited?.item.title).toBe("New Custom Title");
    expect(edited?.item.pinboardId).toBe(boardA.id);
    expect(edited?.item.pinboardOrderKey).toBe(originalOrderKey);
    expect((await store.findRecordByItemId("item-moved"))?.item.pinboardId).toBe(boardB.id);
    expect(await store.findRecordByItemId("item-deleted")).toBeUndefined();
    expect((await store.findRecordByItemId("item-reunassigned"))?.item.pinboardId).toBeUndefined();
  });
});

describe("P1 #7 — OCR normalization consistency and wildcard '*' matching", () => {
  it("trims OCR text before privacy evaluation and persists/returns the exact normalized text", async () => {
    const privacy: PrivacySettings = {
      ...structuredClone(defaultPrivacySettings),
      rules: {
        ignoredBundleIds: [],
        blockLikelySecrets: false,
        contentRules: [{ type: "regex", value: "^SECRET" }],
      },
    };
    const updateOcrText = vi.fn();
    const broadcastHistoryChanged = vi.fn();
    const scheduleVaultSync = vi.fn(async () => ({ enabled: true, status: {} }));
    let ocrOutput = "  SECRET123\n";

    const bridge = createZToolsPreloadBridge({
      ztools: {}, clipboard: {}, nativeImage: {}, platformCapabilities: {}, hostCompatibility: {},
      services: {
        database: {},
        isPrimaryWindow: true,
        store: { findRecordByItemId: async () => makeImageRecord("img-1", "/tmp/ocr.png"), updateOcrText },
        privacyStore: { get: vi.fn(async () => privacy) },
        ocrClient: { recognize: vi.fn(async () => ocrOutput) },
      },
      coordinator: { broadcastHistoryChanged, scheduleVaultSync, reportSynchronizationError: vi.fn() },
    } as never);

    await expect(bridge.recognizeItem("img-1")).rejects.toThrow(/隐私排除规则/);
    expect(updateOcrText).not.toHaveBeenCalled();
    expect(broadcastHistoryChanged).not.toHaveBeenCalled();
    expect(scheduleVaultSync).not.toHaveBeenCalled();

    ocrOutput = "   \n\t  ";
    await expect(bridge.recognizeItem("img-1")).resolves.toBe("");
    expect(updateOcrText).not.toHaveBeenCalled();

    ocrOutput = "  Safe whiteboard notes \n";
    await expect(bridge.recognizeItem("img-1")).resolves.toBe("Safe whiteboard notes");
    expect(updateOcrText).toHaveBeenCalledExactlyOnceWith("img-1", "Safe whiteboard notes");
    expect(broadcastHistoryChanged).toHaveBeenCalledTimes(1);
    expect(scheduleVaultSync).toHaveBeenCalledTimes(1);
  });

  it("matches wildcard '*' before literal character equality when input contains '*'", () => {
    const wildcardRules: ClipboardPrivacyRules = {
      ignoredBundleIds: [],
      blockLikelySecrets: false,
      contentRules: [{ type: "wildcard", value: "*secret*" }],
    };
    expect(matchesExcludedContent("*abcsecret", wildcardRules)).toBe(true);
    expect(matchesExcludedContent("*secret", wildcardRules)).toBe(true);
    expect(matchesExcludedContent("**abc*secret**", wildcardRules)).toBe(true);
    expect(shouldPersistClipboard({ text: "*abcsecret" }, wildcardRules)).toBe(false);
    expect(matchesExcludedContent("*public*", wildcardRules)).toBe(false);

    const middleStarRules: ClipboardPrivacyRules = {
      ignoredBundleIds: [],
      blockLikelySecrets: false,
      contentRules: [{ type: "wildcard", value: "a*b" }],
    };
    expect(matchesExcludedContent("a*xb", middleStarRules)).toBe(true);
    expect(matchesExcludedContent("a*xc", middleStarRules)).toBe(false);
  });
});

describe("P1 #8 — Unwritable head replies pass and post-ACK failures never fail silently", () => {
  it("replies pass, reports onPasteError, and evicts an unwritable prewarmed head without swallowing Cmd+V", async () => {
    vi.useFakeTimers();
    const nowMs = 2_000;
    const writtenTexts: string[] = [];
    const { proc, written, simulatePaste, pasteErrors, runtime } = await createArmedHookRuntime({
      nowMs,
      records: new Map([
        ["broken-img", makeImageRecord("broken-img", "/tmp/missing.png")],
        ["ok-text", makeTextRecord("ok-text", "healthy follow-up")],
      ]),
      itemIds: ["broken-img", "ok-text"],
      clipboard: makeClipboard({ writeText: (text) => { writtenTexts.push(text); } }),
      nativeImage: {
        createFromPath: vi.fn(() => makeNativeImage(true)),
        createFromBuffer: vi.fn(() => makeNativeImage(true)),
      },
      readFile: vi.fn(async () => { throw new Error("ENOENT: missing.png"); }),
    });
    await flushMicrotasks();

    proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(1);
    expect(written.join("")).toContain("pass:1\n");
    expect(written.join("")).not.toContain("consume:1\n");
    expect(simulatePaste).not.toHaveBeenCalled();
    expect(pasteErrors).toEqual([
      expect.objectContaining({ itemId: "broken-img", message: expect.stringContaining("ENOENT") }),
    ]);

    proc.stdout.write(`paste:2:${nowMs + 200}\n`);
    await flushMicrotasks(1);
    expect(written.join("")).toContain("consume:2\n");
    proc.stdout.write("ack:2:consumed\n");
    await flushMicrotasks(1);
    expect(writtenTexts).toEqual(["healthy follow-up"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(simulatePaste).toHaveBeenCalledOnce();
    runtime.dispose();
  });

  it("stops intercepting after passing when the only queued item is unwritable", async () => {
    vi.useFakeTimers();
    const nowMs = 3_000;
    const { proc, written, pasteErrors, runtime } = await createArmedHookRuntime({
      nowMs,
      records: new Map([["only-broken", makeImageRecord("only-broken", "/tmp/gone.png")]]),
      itemIds: ["only-broken"],
      nativeImage: { createFromPath: vi.fn(() => makeNativeImage(true)) },
    });

    proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(1);
    expect(written.join("")).toContain("pass:1\n");
    expect(pasteErrors).toHaveLength(1);
    expect(pasteErrors[0]?.itemId).toBe("only-broken");

    await vi.advanceTimersByTimeAsync(100);
    expect(proc.kill).toHaveBeenCalledOnce();
    runtime.dispose();
  });

  it("reports post-ACK clipboard write failures via onPasteError instead of returning silently", async () => {
    vi.useFakeTimers();
    const nowMs = 4_000;
    const { proc, written, simulatePaste, pasteErrors, runtime } = await createArmedHookRuntime({
      nowMs,
      records: new Map([["txt-1", makeTextRecord("txt-1", "fail write")]]),
      itemIds: ["txt-1"],
      clipboard: makeClipboard({ writeText: vi.fn(() => { throw new Error("clipboard busy"); }) }),
    });

    proc.stdout.write(`paste:1:${nowMs + 200}\n`);
    await flushMicrotasks(1);
    expect(written.join("")).toContain("consume:1\n");
    proc.stdout.write("ack:1:consumed\n");
    await flushMicrotasks(1);

    expect(pasteErrors).toEqual([{ itemId: "txt-1", message: "clipboard busy" }]);
    expect(written.join("")).not.toContain("allow-next\n");
    expect(simulatePaste).not.toHaveBeenCalled();
    runtime.dispose();

    const standalone = createFakeMonitorProcess();
    const standaloneErrors: Array<{ requestId: string | undefined; message: string }> = [];
    const standaloneHook = createZToolsGlobalPasteHook({
      platform: "darwin",
      simulatePaste: vi.fn(),
      now: () => nowMs,
      spawnProcess: () => standalone.proc as never,
    })!;
    const startPromise = standaloneHook.start(() => false, vi.fn(), {
      canConsume: () => true,
      onPasteError: (error, requestId) => standaloneErrors.push({ requestId, message: error.message }),
    });
    standalone.proc.stdout.write("ready\n");
    await startPromise;
    standalone.proc.stdout.write(`paste:7:${nowMs + 200}\n`);
    await flushMicrotasks(1);
    standalone.proc.stdout.write("ack:7:consumed\n");
    await flushMicrotasks(1);
    expect(standaloneErrors).toHaveLength(1);
    expect(standaloneErrors[0]?.requestId).toBe("7");
    standaloneHook.stop();
  });
});

describe("P2 #11 — Head cache keyed by full content identity busts stale rotated images", () => {
  it("invalidates cached and in-flight prewarms when same itemId changes revision or imagePath", async () => {
    let currentRecord = makeImageRecord("img-1", "/tmp/img-v1.png", "rev-1");
    const [imgV1, imgV2, imgV3] = [makeNativeImage(false), makeNativeImage(false), makeNativeImage(false)];
    const writtenImages: unknown[] = [];

    let resolveSlowV1!: (buf: Buffer) => void;
    const readFileMock = vi.fn((filePath: string) =>
      filePath === "/tmp/img-v1.png"
        ? new Promise<Buffer>((resolve) => { resolveSlowV1 = resolve; })
        : Promise.resolve(Buffer.from(currentRecord.item.payload.revision)),
    );
    const createFromBuffer = vi.fn((bytes: Buffer) => {
      const tag = bytes.toString("utf8");
      if (tag === "rev-1") return imgV1;
      if (tag === "rev-2") return imgV2;
      return imgV3;
    });

    let pasteHandler: (() => boolean) | undefined;
    const runtime = new PasteStackRuntime(
      new ZToolsPasteStackStore(createMemoryDatabase()),
      { findRecordByItemId: async () => structuredClone(currentRecord) },
      makeClipboard({ writeImage: (img) => { writtenImages.push(img); } }),
      { createFromPath: vi.fn(() => makeNativeImage(true)), createFromBuffer } as never,
      {
        start(callback) { pasteHandler = callback; },
        stop() { pasteHandler = undefined; },
      },
      undefined,
      { readFile: readFileMock },
    );

    await runtime.replace({ direction: "forward", itemIds: ["img-1"] });
    await flushMicrotasks(1);
    expect(readFileMock).toHaveBeenCalledWith("/tmp/img-v1.png");

    currentRecord = makeImageRecord("img-1", "/tmp/img-v2.png", "rev-2");
    await runtime.replace({ direction: "forward", itemIds: ["img-1"] });
    await flushMicrotasks();

    resolveSlowV1(Buffer.from("rev-1"));
    await flushMicrotasks();

    currentRecord = makeImageRecord("img-1", "/tmp/img-v2.png", "rev-3");
    await runtime.replace({ direction: "forward", itemIds: ["img-1"] });
    await flushMicrotasks();

    expect(pasteHandler?.()).toBe(true);
    expect(writtenImages).toEqual([imgV3]);
    runtime.dispose();
  });
});

describe("P2 #12 — Delayed close/error from killed monitor never clears new monitor startup timer", () => {
  it.each(["stop", "timeout"] as const)(
    "preserves new monitor startup timeout when old monitor exits late after %s",
    async (teardownMode) => {
      vi.useFakeTimers();
      const first = createFakeMonitorProcess();
      const second = createFakeMonitorProcess();
      let spawnCount = 0;
      const onStopped = vi.fn();

      const hook = createZToolsGlobalPasteHook({
        platform: "darwin",
        simulatePaste: vi.fn(),
        startupTimeoutMs: 500,
        spawnProcess: () => (++spawnCount === 1 ? first.proc : second.proc) as never,
      })!;

      const firstStart = Promise.resolve(hook.start(() => false, onStopped)).catch((err) => err);
      if (teardownMode === "stop") {
        hook.stop();
      } else {
        await vi.advanceTimersByTimeAsync(500);
      }
      expect(await firstStart).toBeInstanceOf(PasteStackMonitorError);
      expect(first.proc.kill).toHaveBeenCalledOnce();

      const secondStart = Promise.resolve(hook.start(() => false, onStopped)).catch((err) => err);
      first.proc.emit("error", Object.assign(new Error("killed"), { code: "EPIPE" }));
      first.proc.emit("close", 143);
      expect(onStopped).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(500);
      const secondError = await secondStart;
      expect(secondError).toBeInstanceOf(PasteStackMonitorError);
      expect((secondError as PasteStackMonitorError).reason).toBe("startup-timeout");
      expect(second.proc.kill).toHaveBeenCalledOnce();
      expect(onStopped).not.toHaveBeenCalled();
    },
  );
});
