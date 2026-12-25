import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClipboardHistoryPoller } from "../preload/clipboard-history-poller";
import { ZToolsCanonicalClipboardStore, type HostClipboardApi, type ZToolsDocumentDatabase } from "../preload/clipboard-store";
import { defaultPrivacySettings } from "../preload/privacy";
import { PrimaryConfigCache } from "../preload/primary-config-cache";
import { markRecordChanged } from "../preload/record-index";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { executeCoordinatorHistoryMirror } from "../preload/ztools-coordinator-helpers";
import { createZToolsHistoryCoordinator, type HistoryCoordinatorEnvironment } from "../preload/ztools-history-coordinator";
import { HIDE_SHELF_CHANNEL } from "../preload/window-channels";

function createMemoryDatabase(
  hooks: Readonly<{ onPut?: (docId: string) => void }> = {},
) {
  const docs = new Map<string, Record<string, unknown>>();
  let revCounter = 0;
  const database: ZToolsDocumentDatabase = {
    async get(id) {
      const found = docs.get(id);
      if (found === undefined) throw { status: 404 };
      return structuredClone(found);
    },
    async put(document) {
      const id = String(document._id);
      const current = docs.get(id);
      if ((current !== undefined && document._rev !== current._rev) ||
          (current === undefined && document._rev !== undefined)) {
        throw { status: 409 };
      }
      const rev = `${++revCounter}-rev`;
      docs.set(id, { ...structuredClone(document), _rev: rev });
      hooks.onPut?.(id);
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
      const id = String((document as { _id: string })._id);
      docs.delete(id);
      return { ok: true, id };
    },
  };
  return { database, docs };
}

function makeHost(items: readonly Record<string, unknown>[]): HostClipboardApi {
  return {
    async getHistory(page, pageSize) {
      const start = (page - 1) * pageSize;
      return { items: items.slice(start, start + pageSize), total: items.length };
    },
  };
}

function createCoordinatorFixture() {
  const events = new EventTarget();
  const ipc = new Map<string, (...args: unknown[]) => void>();
  let onEnter: ((param: unknown) => void) | undefined;
  let visible = false;
  let hostItems: Array<Record<string, unknown>> = [];
  const { database } = createMemoryDatabase();
  const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "latency-dev" });
  const privacyGet = vi.fn(async () => structuredClone(defaultPrivacySettings));
  const prefsGet = vi.fn(async () => structuredClone(defaultWindowPreferences));
  const cache = new PrimaryConfigCache({
    privacyStore: { get: privacyGet },
    windowPreferencesStore: { get: prefsGet },
  });
  const getHistory = vi.fn(async (page: number, pageSize: number) => {
    const start = (page - 1) * pageSize;
    return { items: hostItems.slice(start, start + pageSize), total: hostItems.length };
  });
  const notifyHistoryChanged = vi.fn();
  const shelfWindows = {
    isLocallyVisible: () => visible,
    isOpen: () => visible,
    toggle: vi.fn(() => {
      visible = !visible;
      return visible ? {} : undefined;
    }),
    hide: vi.fn(() => {
      visible = false;
      return true;
    }),
    notifyHideAck: vi.fn(),
    prewarm: vi.fn(),
    notifyHistoryChanged,
    notifyWindowPreferencesChanged: vi.fn(),
    notifyPrivacySettingsChanged: vi.fn(),
    notifyPinboardsChanged: vi.fn(),
    setContentProtection: vi.fn(),
    setExpandedHeight: vi.fn(),
    dispose: vi.fn(),
  };

  const coordinator = createZToolsHistoryCoordinator({
    ztools: {
      getNativeId: () => "latency-dev",
      clipboard: { onChange: vi.fn(), getHistory },
      onPluginEnter: (cb: (param: unknown) => void) => { onEnter = cb; },
      registerTool: vi.fn(),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({
        id: 1,
        bounds: { x: 0, y: 0, width: 1440, height: 900 },
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      }),
      hideMainWindow: vi.fn(),
      outPlugin: vi.fn(),
    },
    clipboard: { clear: vi.fn() },
    ipcRenderer: {
      on: (channel: string, cb: (...args: unknown[]) => void) => { ipc.set(channel, cb); },
      invoke: vi.fn(async () => undefined),
    },
    window: {
      addEventListener: events.addEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
    role: "primary",
    services: {
      database,
      primaryConfigCache: cache,
      isPrimaryWindow: true,
      isShelfWindow: false,
      store,
      privacyStore: { get: privacyGet },
      windowPreferencesStore: { get: prefsGet },
      listOrderStore: { promoteAllScope: vi.fn(async () => undefined) },
      syncStore: { getSettings: async () => ({ enabled: false, status: {} }) },
      syncRepository: { deleteLocalBlob: vi.fn(), storeLocalBlob: vi.fn() },
      thumbnailService: { invalidateRecordIndex: vi.fn() },
      historySearch: { invalidate: vi.fn(), warm: vi.fn(async () => undefined) },
      shelfWindows,
      panelWindows: { notifyHistoryChanged: vi.fn() },
      dataPaths: { blobRoot: "/tmp/synthetic-latency" },
    },
  } as unknown as HistoryCoordinatorEnvironment);

  return {
    coordinator,
    events,
    ipc,
    store,
    cache,
    privacyGet,
    prefsGet,
    getHistory,
    notifyHistoryChanged,
    shelfWindows,
    enter: () => onEnter?.({ code: "paste" }),
    setHostItems: (items: Array<Record<string, unknown>>) => { hostItems = items; },
    isVisible: () => visible,
    dispose: () => events.dispatchEvent(new Event("beforeunload")),
  };
}

describe("clipboard history sync latency fixes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("polls background cursor changes without mirroring when unchanged or empty", async () => {
    let latest: Record<string, unknown> | undefined;
    const requestMirror = vi.fn(async () => ({ imported: 1, skipped: 0, pages: 1 }));
    const poller = createClipboardHistoryPoller({
      readLatestHostItem: async () => latest,
      requestMirror,
      isShelfVisible: () => false,
    });
    poller.start();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(requestMirror).not.toHaveBeenCalled();

    latest = { id: "clip-1", type: "text", timestamp: 1_000, content: "first" };
    await vi.advanceTimersByTimeAsync(2_500);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    latest = { id: "clip-2", type: "text", timestamp: 2_000, content: "second" };
    await vi.advanceTimersByTimeAsync(2_500);
    expect(requestMirror).toHaveBeenCalledTimes(2);
    poller.dispose();
  });

  it("preserves image retry backoff by recording the observed cursor before mirror failure", async () => {
    let latest: Record<string, unknown> = { id: "img-fail", type: "image", timestamp: 1_000 };
    const requestMirror = vi.fn(async () => {
      throw new Error("image-read-failed");
    });
    const poller = createClipboardHistoryPoller({
      readLatestHostItem: async () => latest,
      requestMirror,
      isShelfVisible: () => false,
    });
    poller.start();

    await vi.advanceTimersByTimeAsync(2_500);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    // Same failing image must NOT bypass imageRetryScheduler backoff on subsequent polls.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    // A newer copy immediately triggers a fresh mirror.
    latest = { id: "txt-new", type: "text", timestamp: 2_000, content: "newer" };
    await vi.advanceTimersByTimeAsync(2_500);
    expect(requestMirror).toHaveBeenCalledTimes(2);
    poller.dispose();
  });

  it("triggers a 0ms open catch-up mirror with zero synchronous DB reads on warm enter", async () => {
    const f = createCoordinatorFixture();
    f.coordinator.install();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.cache.peek()).toBeDefined();

    await vi.advanceTimersByTimeAsync(350);
    const privacyBefore = f.privacyGet.mock.calls.length;
    const prefsBefore = f.prefsGet.mock.calls.length;

    // Simulate a copy that never fired ztools.clipboard.onChange.
    f.setHostItems([{ id: "missed-1", type: "text", timestamp: 5_000, content: "copied in background" }]);
    f.enter();
    expect(f.isVisible()).toBe(true);
    expect(f.privacyGet).toHaveBeenCalledTimes(privacyBefore);
    expect(f.prefsGet).toHaveBeenCalledTimes(prefsBefore);

    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(await f.store.findRecordByItemId("ztools:missed-1")).toBeDefined();
    expect(f.notifyHistoryChanged).toHaveBeenCalled();
    f.dispose();
  });

  it("catches delayed image writes via the +200ms open follow-up and cancels on shelf hide", async () => {
    let latest: Record<string, unknown> = { id: "old", type: "text", timestamp: 1_000, content: "old" };
    let visible = true;
    const requestMirror = vi.fn(async () => ({ imported: 1, skipped: 0, pages: 1 }));
    const poller = createClipboardHistoryPoller({
      readLatestHostItem: async () => latest,
      requestMirror,
      isShelfVisible: () => visible,
    });
    poller.notifyCursorObserved({ id: "old", timestamp: 1_000 });
    poller.notifyMirrorCompleted();

    poller.notifyShelfOpened();
    await vi.advanceTimersByTimeAsync(0);
    expect(requestMirror).not.toHaveBeenCalled();

    // Host finishes saving a 300KB image at ~150ms.
    latest = { id: "img-150", type: "image", timestamp: 1_150 };
    await vi.advanceTimersByTimeAsync(200);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    // Remaining +500ms follow-up does not fire after catching the image.
    latest = { id: "later", type: "text", timestamp: 1_400, content: "later" };
    await vi.advanceTimersByTimeAsync(400);
    expect(requestMirror).toHaveBeenCalledTimes(1);

    // Hiding the shelf cancels pending follow-up probes cleanly.
    poller.notifyCursorObserved({ id: "later", timestamp: 1_400 });
    poller.notifyShelfOpened();
    await vi.advanceTimersByTimeAsync(0);
    expect(requestMirror).toHaveBeenCalledTimes(1);
    visible = false;
    poller.notifyShelfClosed();
    latest = { id: "after-hide", type: "text", timestamp: 2_000, content: "after-hide" };
    await vi.advanceTimersByTimeAsync(600);
    expect(requestMirror).toHaveBeenCalledTimes(1);
    poller.dispose();
  });

  it("cancels pending 0ms open catch-up when shelf toggles off or hides via IPC", async () => {
    const f = createCoordinatorFixture();
    f.coordinator.install();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(350);
    const historyCallsBefore = f.getHistory.mock.calls.length;

    f.enter();
    f.enter();
    await vi.advanceTimersByTimeAsync(600);
    expect(f.getHistory).toHaveBeenCalledTimes(historyCallsBefore);

    f.enter();
    f.ipc.get(HIDE_SHELF_CHANNEL)?.(undefined, { requestId: "hide-1" });
    await vi.advanceTimersByTimeAsync(600);
    expect(f.getHistory).toHaveBeenCalledTimes(historyCallsBefore);
    f.dispose();
  });

  it("flushes progressive history broadcasts after the first 8 items during backfill", async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      id: `bulk-${i + 1}`,
      type: "text",
      timestamp: 20_000 - i * 10,
      content: `record-${i + 1}`,
    }));
    const events: Array<{ stage: string; detail: unknown }> = [];
    const { database } = createMemoryDatabase({
      onPut(docId) {
        if (docId.includes("bulk-20") || events.some((e) => e.stage === "put-20")) return;
        if (docId.includes("record:")) {
          // Track when item #20 starts persisting relative to broadcasts.
          const count = events.filter((e) => e.stage === "put").length + 1;
          events.push({ stage: count === 20 ? "put-20" : "put", detail: count });
        }
      },
    });
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "bulk-dev" });
    const broadcastHistoryChanged = vi.fn((changes?: readonly string[]) => {
      events.push({ stage: "broadcast", detail: changes });
    });

    const result = await executeCoordinatorHistoryMirror({
      isCurrent: () => true,
      ztools: { getNativeId: () => "bulk-dev", clipboard: makeHost(items) } as never,
      window: new EventTarget() as unknown as Window,
      services: {
        database,
        store,
        privacyStore: { get: async () => structuredClone(defaultPrivacySettings) },
        listOrderStore: { promoteAllScope: async () => undefined },
        syncRepository: { storeLocalBlob: vi.fn() },
        shelfWindows: { isLocallyVisible: () => true, isOpen: () => true },
        dataPaths: { blobRoot: "/tmp/bulk" },
      } as never,
      runRetentionIfDue: vi.fn(async () => undefined),
      broadcastHistoryChanged,
      scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} }) as never),
      reportSynchronizationError: vi.fn(),
      now: () => 1_000,
    });

    expect(result.imported).toBe(20);
    expect(broadcastHistoryChanged).toHaveBeenCalledTimes(2);
    expect((broadcastHistoryChanged.mock.calls[0]?.[0] as string[]).length).toBe(8);
    expect((broadcastHistoryChanged.mock.calls[1]?.[0] as string[]).length).toBe(12);
    const firstBroadcastIndex = events.findIndex((e) => e.stage === "broadcast");
    const put20Index = events.findIndex((e) => e.stage === "put-20");
    expect(firstBroadcastIndex).toBeGreaterThan(-1);
    expect(firstBroadcastIndex).toBeLessThan(put20Index);
  });

  it("broadcasts imported items before retention settles and emits follow-up retention changes", async () => {
    const { database } = createMemoryDatabase();
    const store = new ZToolsCanonicalClipboardStore(database, { deviceId: "ret-dev" });
    const broadcastHistoryChanged = vi.fn();
    let resolveRetention!: () => void;
    const runRetentionIfDue = vi.fn(() => new Promise<void>((resolve) => {
      resolveRetention = () => {
        markRecordChanged(database, "pasteboard-pro:record:pruned-1");
        resolve();
      };
    }));

    const mirrorPromise = executeCoordinatorHistoryMirror({
      isCurrent: () => true,
      ztools: {
        getNativeId: () => "ret-dev",
        clipboard: makeHost([{ id: "fresh-1", type: "text", timestamp: 5_000, content: "fresh" }]),
      } as never,
      window: new EventTarget() as unknown as Window,
      services: {
        database,
        store,
        privacyStore: { get: async () => structuredClone(defaultPrivacySettings) },
        listOrderStore: { promoteAllScope: async () => undefined },
        syncRepository: { storeLocalBlob: vi.fn() },
        shelfWindows: { isLocallyVisible: () => true, isOpen: () => true },
        dataPaths: { blobRoot: "/tmp/ret" },
      } as never,
      runRetentionIfDue,
      broadcastHistoryChanged,
      scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} }) as never),
      reportSynchronizationError: vi.fn(),
    });

    await vi.waitFor(() => expect(runRetentionIfDue).toHaveBeenCalledTimes(1));
    // Imported record MUST already be visible before retention resolves.
    expect(broadcastHistoryChanged).toHaveBeenCalledTimes(1);
    expect(broadcastHistoryChanged.mock.calls[0]?.[0]).toHaveLength(1);

    resolveRetention();
    await mirrorPromise;
    expect(broadcastHistoryChanged).toHaveBeenCalledTimes(2);
    expect(broadcastHistoryChanged.mock.calls[1]?.[0]).toEqual(["pasteboard-pro:record:pruned-1"]);
  });
});
