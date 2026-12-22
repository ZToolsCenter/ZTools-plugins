import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import type { PasteItem, PasteStackState } from "@pasteboard-pro/core";

import { ZToolsCanonicalClipboardStore, type CanonicalClipboardRecord, type ZToolsDocumentDatabase } from "../preload/clipboard-store";
import { ZToolsListOrderStore } from "../preload/list-order-store";
import { ZToolsPinboardStore } from "../preload/pinboard-store";
import { defaultPrivacySettings, type PrivacySettings } from "../preload/privacy";
import {
  PasteStackMonitorError,
  PasteStackRuntime,
  createZToolsGlobalPasteHook,
} from "../preload/paste-stack-runtime";
import { ZToolsPasteStackStore } from "../preload/paste-stack-store";
import { takeRecordChanges } from "../preload/record-index";
import { PASTE_STACK_CHANGED_CHANNEL } from "../preload/window-channels";
import { createZToolsPreloadBridge } from "../preload/ztools-preload-bridge";
import { createSupportedPreloadServices } from "../preload/ztools-preload-services";
import { createPasteboardState } from "../src/state";
import { createPasteStackController } from "../src/paste-stack-controller";

const MONITOR_SCRIPT_PATH = path.resolve(__dirname, "../public/paste-stack-key-monitor.py");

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
          return (options?.startkey === undefined || id >= options.startkey) &&
            (options?.endkey === undefined || id <= options.endkey);
        })
        .sort((left, right) => String(left._id).localeCompare(String(right._id)))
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
  const proc = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn(() => true);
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

function makeImageRecord(id: string, imagePath: string): CanonicalClipboardRecord {
  const base = structuredClone(historyFixture.find((item) => item.kind === "image")!) as PasteItem;
  return {
    item: { ...base, id, contentFingerprint: `fp-${id}` },
    origin: { host: "sync", remoteAvailable: true, imagePath },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("P1 #9 — OCR result privacy content exclusion", () => {
  it("blocks OCR persistence, search invalidation, and Vault sync when OCR matches privacy rules", async () => {
    let privacy: PrivacySettings = {
      ...structuredClone(defaultPrivacySettings),
      rules: {
        ignoredBundleIds: [],
        blockLikelySecrets: true,
        contentRules: [
          { type: "literal", value: "CONFIDENTIAL-SPEC" },
          { type: "wildcard", value: "salary-*-2026" },
          { type: "regex", value: "^EMP-[0-9]{5}$", flags: "i" },
        ],
      },
    };
    const updateOcrText = vi.fn();
    const broadcastHistoryChanged = vi.fn();
    const scheduleVaultSync = vi.fn(async () => ({ enabled: true, status: {} }));
    let ocrOutput = "";

    const bridge = createZToolsPreloadBridge({
      ztools: {},
      clipboard: {},
      nativeImage: {},
      platformCapabilities: {},
      hostCompatibility: {},
      services: {
        database: {},
        isPrimaryWindow: true,
        store: {
          findRecordByItemId: async () => makeImageRecord("img-1", "/tmp/secret.png"),
          updateOcrText,
        },
        privacyStore: { get: vi.fn(async () => privacy) },
        ocrClient: { recognize: vi.fn(async () => ocrOutput) },
      },
      coordinator: {
        broadcastHistoryChanged,
        scheduleVaultSync,
        reportSynchronizationError: vi.fn(),
      },
    } as never);

    for (const blockedText of [
      "Bearer abcdefghijklmnopqrstuvwxyz012345",
      "AKIAIOSFODNN7EXAMPLE",
      "Draft CONFIDENTIAL-SPEC v2",
      "salary-engineering-2026",
      "emp-12345",
    ]) {
      ocrOutput = blockedText;
      await expect(bridge.recognizeItem("img-1")).rejects.toThrow(/隐私排除规则/);
    }
    expect(updateOcrText).not.toHaveBeenCalled();
    expect(broadcastHistoryChanged).not.toHaveBeenCalled();
    expect(scheduleVaultSync).not.toHaveBeenCalled();

    privacy = {
      ...privacy,
      rules: { ignoredBundleIds: [], blockLikelySecrets: false, contentRules: [] },
    };
    ocrOutput = "Safe meeting notes from whiteboard";
    await expect(bridge.recognizeItem("img-1")).resolves.toBe(ocrOutput);
    expect(updateOcrText).toHaveBeenCalledExactlyOnceWith("img-1", ocrOutput);
    expect(broadcastHistoryChanged).toHaveBeenCalledTimes(1);
    expect(scheduleVaultSync).toHaveBeenCalledTimes(1);
  });
});

describe("P1 #11 — macOS key monitor deadline/ACK protocol, responses purge, and failure recovery", () => {
  it("purges timed-out & late responses in paste-stack-key-monitor.py without leaking", () => {
    const script = [
      "import importlib.util, json, threading, time",
      `spec = importlib.util.spec_from_file_location("monitor", ${JSON.stringify(MONITOR_SCRIPT_PATH)})`,
      "mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)",
      "with mod.condition: mod.pending_ids.add(1)",
      "timeout_result = list(mod.wait_for_paste_decision(1, timeout_seconds=0.02))",
      "late_replies = [mod.process_stdin_line(f'consume:{i}') for i in range(1, 25)]",
      "responses_after_timeout = dict(mod.responses)",
      "pending_after_timeout = list(mod.pending_ids)",
      "with mod.condition: mod.pending_ids.add(99)",
      "t = threading.Thread(target=lambda: (time.sleep(0.01), mod.process_stdin_line('consume:99')))",
      "t.start(); timely_result = list(mod.wait_for_paste_decision(99, timeout_seconds=0.5)); t.join()",
      "mod.process_stdin_line('allow-next'); allow_set = mod.allow_next",
      "mod.process_stdin_line('cancel-allow-next'); allow_cleared = mod.allow_next",
      "print(json.dumps({'timeout_result': timeout_result, 'late_reply_0': late_replies[0], 'responses_after_timeout': responses_after_timeout, 'pending_after_timeout': pending_after_timeout, 'timely_result': timely_result, 'responses_after_timely': dict(mod.responses), 'allow_set': allow_set, 'allow_cleared': allow_cleared}))",
    ].join("\n");
    const parsed = JSON.parse(execFileSync("python3", ["-B", "-c", script], { encoding: "utf8" }).trim());
    expect(parsed).toEqual({
      timeout_result: ["pass", true],
      late_reply_0: "ack:1:expired",
      responses_after_timeout: {},
      pending_after_timeout: [],
      timely_result: ["consume", false],
      responses_after_timely: {},
      allow_set: true,
      allow_cleared: false,
    });
  });

  it("blocks double-paste on expired/timed-out requests and restores item when simulatePaste fails", async () => {
    vi.useFakeTimers();
    const { proc, written } = createFakeMonitorProcess();
    const nowMs = 1_000;
    const simulatePaste = vi.fn<() => void>();
    const hook = createZToolsGlobalPasteHook({
      platform: "darwin",
      simulatePaste,
      now: () => nowMs,
      simulatePasteDelayMs: 20,
      spawnProcess: () => proc as never,
    })!;

    const stackStore = new ZToolsPasteStackStore(createMemoryDatabase());
    const records = new Map<string, CanonicalClipboardRecord>([
      ["item-1", makeTextRecord("item-1", "first")],
      ["item-2", makeTextRecord("item-2", "second")],
    ]);
    const clipboardWrites: string[] = [];
    const pasteErrors: Array<{ itemId: string; message: string }> = [];
    const runtime = new PasteStackRuntime(
      stackStore,
      { findRecordByItemId: async (id) => records.get(id) },
      { write: vi.fn(), writeText: (t) => { clipboardWrites.push(t); }, writeImage: vi.fn(), writeBuffer: vi.fn() },
      { createFromPath: vi.fn() },
      hook,
      undefined,
      { now: () => nowMs, onPasteError: (err, itemId) => pasteErrors.push({ itemId, message: err.message }) },
    );

    const replacePromise = runtime.replace({ direction: "forward", itemIds: ["item-1", "item-2"] });
    await Promise.resolve();
    await Promise.resolve();
    proc.stdout.write("ready\n");
    await replacePromise;

    // 1) Already expired -> pass without touching clipboard or simulatePaste.
    proc.stdout.write("paste:1:995\n");
    await Promise.resolve();
    expect(written.join("")).toContain("pass:1\n");
    expect(clipboardWrites).toEqual([]);
    expect(simulatePaste).not.toHaveBeenCalled();

    // 2) Python times out before ACK -> no clipboard overwrite, no queue advance, no simulatePaste.
    proc.stdout.write(`paste:2:${nowMs + 200}\n`);
    await Promise.resolve();
    expect(written.join("")).toContain("consume:2\n");
    proc.stdout.write("timeout:2\nack:2:expired\n");
    await Promise.resolve();
    expect(clipboardWrites).toEqual([]);
    expect(simulatePaste).not.toHaveBeenCalled();

    // 3) Consumed ACK followed by simulatePaste failure -> cancel-allow-next, restore item, surface error.
    simulatePaste.mockImplementationOnce(() => { throw new Error("accessibility dropped"); });
    proc.stdout.write(`paste:3:${nowMs + 200}\n`);
    await Promise.resolve();
    proc.stdout.write("ack:3:consumed\n");
    await Promise.resolve();
    expect(clipboardWrites).toEqual(["first"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(written.join("")).toContain("cancel-allow-next\n");
    expect(pasteErrors).toEqual([{ itemId: "item-1", message: "accessibility dropped" }]);
    await expect(stackStore.get()).resolves.toEqual({ direction: "forward", itemIds: ["item-1", "item-2"] });
    runtime.dispose();
  });
});

describe("P1 #12 — Verify Python/Quartz/Accessibility ready ACK before closing shelf", () => {
  it.each([
    ["accessibility-required", (p: ReturnType<typeof createFakeMonitorProcess>["proc"]) => { p.stdout.write("accessibility-required\n"); p.emit("close", 2); }, /辅助功能/],
    ["quartz-missing", (p: ReturnType<typeof createFakeMonitorProcess>["proc"]) => { p.stdout.write("quartz-missing\n"); p.emit("close", 3); }, /Quartz/i],
    ["python-missing", (p: ReturnType<typeof createFakeMonitorProcess>["proc"]) => { p.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" })); }, /Python 3/],
  ] as const)("classifies %s startup failure cleanly during ready handshake", async (expectedReason, triggerFailure, pattern) => {
    const { proc } = createFakeMonitorProcess();
    const hook = createZToolsGlobalPasteHook({
      platform: "darwin",
      simulatePaste: vi.fn(),
      spawnProcess: () => proc as never,
    })!;
    const startup = hook.start(() => false, vi.fn());
    triggerFailure(proc);
    await expect(startup).rejects.toMatchObject({
      name: "PasteStackMonitorError",
      reason: expectedReason,
      message: expect.stringMatching(pattern),
    });
  });

  it("rejects with startup-timeout and kills hung monitor when ready never arrives", async () => {
    vi.useFakeTimers();
    const { proc } = createFakeMonitorProcess();
    const hook = createZToolsGlobalPasteHook({
      platform: "darwin",
      simulatePaste: vi.fn(),
      startupTimeoutMs: 500,
      spawnProcess: () => proc as never,
    })!;
    const caught = Promise.resolve(hook.start(() => false, vi.fn())).catch((error) => error);
    await vi.advanceTimersByTimeAsync(500);
    const error = await caught;
    expect(error).toBeInstanceOf(PasteStackMonitorError);
    expect((error as PasteStackMonitorError).reason).toBe("startup-timeout");
    expect(proc.kill).toHaveBeenCalledOnce();
  });

  it("awaits primary ready/error ACK on child shelf before PasteStackController closes the shelf", async () => {
    const db = createMemoryDatabase();
    const records = new Map<string, CanonicalClipboardRecord>([
      ["a", makeTextRecord("a", "alpha")],
      ["b", makeTextRecord("b", "beta")],
    ]);
    const events = new EventTarget();
    const childIpc = new Map<string, (event: unknown, ...args: unknown[]) => void>();
    let monitorOutcome: "ready" | "accessibility-required" = "accessibility-required";
    let primaryRuntime!: PasteStackRuntime;

    const childZtools = {
      getNativeId: () => "child-dev",
      clipboard: { onChange: vi.fn(), getHistory: async () => ({ items: [], total: 0 }) },
      db: { promises: db },
      onPluginEnter: vi.fn(),
      registerTool: vi.fn(),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }),
      createBrowserWindow: vi.fn(),
      hideMainWindow: vi.fn(),
      outPlugin: vi.fn(),
      sendToParent: vi.fn((channel: string, payload: unknown) => {
        if (channel !== PASTE_STACK_CHANGED_CHANNEL) return;
        const envelope = payload as { state: PasteStackState; senderId: string; writeSeq: number };
        void primaryRuntime.replace(envelope.state, false, { senderId: envelope.senderId, writeSeq: envelope.writeSeq }).catch(() => undefined);
      }),
    };

    const childServices = createSupportedPreloadServices({
      ztools: childZtools as never,
      environment: {
        clipboard: { clear: vi.fn(), write: vi.fn(), writeText: vi.fn(), writeImage: vi.fn(), writeBuffer: vi.fn() },
        ipcRenderer: {
          on: (ch: string, listener: (event: unknown, ...args: unknown[]) => void) => { childIpc.set(ch, listener); },
          invoke: vi.fn(async () => undefined),
        },
        nativeImage: { createFromPath: vi.fn() as never },
      },
      window: {
        location: { search: "?shelf=1" },
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
      } as unknown as Window,
      role: "shelf",
      platform: "darwin",
    });

    primaryRuntime = new PasteStackRuntime(
      new ZToolsPasteStackStore(db),
      { findRecordByItemId: async (id) => records.get(id) },
      { write: vi.fn(), writeText: vi.fn(), writeImage: vi.fn(), writeBuffer: vi.fn() },
      { createFromPath: vi.fn() },
      {
        start() {
          return monitorOutcome === "ready"
            ? Promise.resolve()
            : Promise.reject(new PasteStackMonitorError("accessibility-required", "需要授予辅助功能权限才能启用全局粘贴队列"));
        },
        stop: vi.fn(),
      },
      (state, origin) => childIpc.get(PASTE_STACK_CHANGED_CHANNEL)?.({}, origin === undefined ? state : { state, ...origin }),
      {
        onMonitorError: (error, origin) => {
          if (origin !== undefined) {
            childIpc.get(PASTE_STACK_CHANGED_CHANNEL)?.({}, {
              state: { direction: "forward", itemIds: [] },
              ...origin,
              monitorError: error.message,
              monitorReason: error.reason,
            });
          }
        },
      },
    );

    const childBridge = createZToolsPreloadBridge({
      ztools: childZtools as never,
      clipboard: {} as never,
      nativeImage: {} as never,
      platformCapabilities: { platform: "darwin", supportsGlobalPasteQueue: true, supportsQuickLook: true, supportsSystemOcr: true, supportsImageRotation: true, supportsNativeFileDrag: true, supportsScreenCapture: true },
      hostCompatibility: { supported: true, minimumVersion: "2.4.0", supportsPluginData: true, supportsNativeFileDrag: true, supportsScreenCapture: true },
      services: childServices,
      coordinator: {} as never,
    });

    const state = createPasteboardState({ items: [], selection: { selected: ["a", "b"] } });
    const statuses: string[] = [];
    const closeShelf = vi.fn();
    const controller = createPasteStackController({
      state: {
        get pasteStack() { return state.pasteStack; },
        selectionPasteQueue: () => state.selectionPasteQueue(),
        dispatchPasteStack: (action) => state.dispatchPasteStack(action),
        setPasteStack: (stack) => state.setPasteStack(stack),
        clearSelection: () => state.clearSelection(),
      },
      saveStack: (snapshot, seq) => childBridge.savePasteStack(snapshot, seq),
      reportStatus: (message) => statuses.push(message),
      closeShelf,
      supportsGlobalQueue: true,
    });

    await expect(controller.startSelection()).resolves.toBe(false);
    expect(closeShelf).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toContain("辅助功能");
    expect(state.pasteStack.itemIds).toEqual([]);

    monitorOutcome = "ready";
    await expect(controller.startSelection()).resolves.toBe(true);
    expect(closeShelf).toHaveBeenCalledOnce();
    expect(state.pasteStack.itemIds).toEqual(["a", "b"]);
    events.dispatchEvent(new Event("beforeunload"));
  });
});

describe("P2 #14 & P3 #32-bridge — Pinboard record broadcasts and listOrderStore scope reclamation", () => {
  it("broadcasts exact changed record doc IDs on assign/delete/rollback and reclaims deleted pinboard scope", async () => {
    const db = createMemoryDatabase();
    const store = new ZToolsCanonicalClipboardStore(db, { deviceId: "dev-1" });
    const pinboardStore = new ZToolsPinboardStore(db, { deviceId: "dev-1" });
    const listOrderStore = new ZToolsListOrderStore(db);

    await store.put(makeTextRecord("item-a", "Alpha"));
    await store.put(makeTextRecord("item-b", "Beta"));
    takeRecordChanges(db);

    const board = await pinboardStore.create("Work / 2026", "#22aa88");
    const boardScope = `pinboard:${encodeURIComponent(board.id)}`;
    await listOrderStore.put("all", ["item-a", "item-b"]);
    await listOrderStore.put(boardScope, ["item-b", "item-a"]);

    const broadcastHistoryChanged = vi.fn();
    const bridge = createZToolsPreloadBridge({
      ztools: {},
      clipboard: {},
      nativeImage: {},
      platformCapabilities: {},
      hostCompatibility: {},
      services: { database: db, isPrimaryWindow: true, store, pinboardStore, listOrderStore },
      coordinator: {
        broadcastHistoryChanged,
        scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} })),
        reportSynchronizationError: vi.fn(),
      },
    } as never);

    await bridge.assignItemsToPinboard(["item-a", "item-b"], board.id);
    expect(broadcastHistoryChanged).toHaveBeenLastCalledWith(
      expect.arrayContaining(["pasteboard-pro:record:fp-item-a", "pasteboard-pro:record:fp-item-b"]),
    );
    expect(takeRecordChanges(db)).toEqual([]);

    broadcastHistoryChanged.mockClear();
    const deleteSpy = vi.spyOn(pinboardStore, "delete").mockRejectedValueOnce(new Error("db busy"));
    await expect(bridge.deletePinboard(board.id)).rejects.toThrow("db busy");
    expect(broadcastHistoryChanged).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining(["pasteboard-pro:record:fp-item-a", "pasteboard-pro:record:fp-item-b"]),
    );
    expect(takeRecordChanges(db)).toEqual([]);
    expect((await listOrderStore.get())[boardScope]).toEqual(["item-b", "item-a"]);
    deleteSpy.mockRestore();

    broadcastHistoryChanged.mockClear();
    await expect(bridge.deletePinboard(board.id)).resolves.toEqual({ id: board.id, unassignedItems: 2 });
    expect(broadcastHistoryChanged).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining(["pasteboard-pro:record:fp-item-a", "pasteboard-pro:record:fp-item-b"]),
    );
    expect(takeRecordChanges(db)).toEqual([]);
    expect(await listOrderStore.get()).toEqual({ all: ["item-a", "item-b"] });
  });
});
