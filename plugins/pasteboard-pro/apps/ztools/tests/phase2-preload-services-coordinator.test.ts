import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryConfigCache } from "../preload/primary-config-cache";
import { defaultPrivacySettings } from "../preload/privacy";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { isThemeImageDataUrl, parseThemeBackground } from "../preload/window-theme-preferences";
import { HistorySearchService } from "../preload/history-search";
import { createSupportedPreloadServices } from "../preload/ztools-preload-services";
import { createZToolsPreloadBridge } from "../preload/ztools-preload-bridge";
import { createZToolsHistoryCoordinator } from "../preload/ztools-history-coordinator";
import {
  EXPAND_SHELF_CHANNEL,
  HIDE_SHELF_CHANNEL,
  HIDE_SHELF_ACK_CHANNEL,
  HISTORY_CHANGED_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  SHELF_EDGE_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  WINDOW_PREFERENCES_CHANGED_CHANNEL,
} from "../preload/window-channels";
import type { ShelfDisplay } from "../preload/window";
import * as syncController from "../preload/sync-controller";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import * as pasteItem from "../preload/paste-item";

const primaryDisplay: ShelfDisplay = {
  id: "primary",
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 24, width: 1440, height: 876 },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Preload child IPC bridge, hide options, and config/theme caching", () => {
  function createChildServices() {
    const events = new EventTarget();
    const ipcListeners = new Map<string, (event: unknown, ...args: unknown[]) => void>();
    const fakeWindow = {
      location: { search: "?shelf=1&dock=bottom&display=1" },
      addEventListener: events.addEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
      close: vi.fn(),
    } as unknown as Window;

    const services = createSupportedPreloadServices({
      ztools: {
        getNativeId: () => "shelf-ipc-test",
        clipboard: { onChange: vi.fn(), getHistory: async () => ({ items: [], total: 0 }) },
        db: { promises: { get: async () => null, put: async () => ({ ok: true }) } },
        onPluginEnter: vi.fn(),
        registerTool: vi.fn(),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => primaryDisplay as never,
        createBrowserWindow: vi.fn() as never,
        hideMainWindow: vi.fn(),
        outPlugin: vi.fn(),
        sendToParent: vi.fn(),
      } as never,
      environment: {
        clipboard: { clear: vi.fn(), write: vi.fn() },
        ipcRenderer: {
          on: (ch: string, listener: (event: unknown, ...args: unknown[]) => void) => {
            ipcListeners.set(ch, listener);
          },
          invoke: vi.fn(async () => undefined),
        },
        nativeImage: { createFromPath: vi.fn() as never },
      } as never,
      window: fakeWindow,
      role: "shelf",
      platform: "darwin",
    });

    return { services, ipcListeners, events, fakeWindow };
  }

  it("cancels stale paste across the store await before any write or promotion, even without renderer delivery", async () => {
    const { services, ipcListeners, fakeWindow } = createChildServices();
    const shown = ipcListeners.get(SHELF_SHOWN_CHANNEL)!;
    const bridge = createZToolsPreloadBridge({ ztools: {}, services, coordinator: {} } as never);
    const item = historyFixture.find(value => value.kind === "text")!;
    const record = { item, origin: { host: "ztools", hostItemId: item.id, hostType: "text" } } as const;
    let resolve!: (value: typeof record) => void;
    const lookup = vi.spyOn(services.store, "findRecordByItemId").mockReturnValue(new Promise(done => { resolve = done; }));
    const paste = vi.spyOn(pasteItem, "pasteCanonicalRecord");
    const write = vi.spyOn(services.canonicalClipboardHost, "writeContent").mockResolvedValue(true);
    const promote = vi.spyOn(services.store, "promoteRecord").mockResolvedValue(undefined);
    const order = vi.spyOn(services.listOrderStore, "promoteAllScope").mockResolvedValue(undefined);
    vi.spyOn(fakeWindow, "dispatchEvent").mockReturnValue(true);
    shown(undefined, { showSeq: 1 });
    const first = bridge.pasteItem(item.id, false, 1);
    expect(lookup).toHaveBeenCalledOnce();
    shown(undefined, { showSeq: 2 });
    resolve(record);
    await expect(first).resolves.toEqual({ status: "cancelled" });
    await expect(bridge.pasteItem(item.id, false, 1)).resolves.toEqual({ status: "cancelled" });
    const content = { type: "text", content: "example" } as const;
    await expect(bridge.pasteContent(content, 1)).resolves.toEqual({ status: "cancelled" });
    expect(lookup).toHaveBeenCalledOnce();
    for (const call of [paste, write, promote, order]) expect(call).not.toHaveBeenCalled();
    await expect(bridge.pasteContent(content)).resolves.toEqual({ status: "pasted" });
    expect(write).toHaveBeenCalledOnce();
  });

  it("bridges child IPC events and confirms each hide by request ID", async () => {
    const { services, ipcListeners, events } = createChildServices();
    const invalidateSpy = vi.spyOn(services.thumbnailService, "invalidateRecordIndex");
    const received: string[] = [];
    for (const channel of [
      SHELF_SHOWN_CHANNEL,
      PRIVACY_SETTINGS_CHANGED_CHANNEL,
      PINBOARDS_CHANGED_CHANNEL,
      HISTORY_CHANGED_CHANNEL,
    ]) {
      events.addEventListener(channel, () => received.push(channel));
    }

    events.addEventListener(SHELF_SHOWN_CHANNEL, () => received.push(`seen:${services.getCurrentShelfShowSeq?.()}`));
    ipcListeners.get(SHELF_SHOWN_CHANNEL)!(undefined, { showSeq: 3, dockEdge: "bottom", uiVersion: "modern", reused: true });
    ipcListeners.get(PRIVACY_SETTINGS_CHANGED_CHANNEL)!(undefined);
    ipcListeners.get(PINBOARDS_CHANGED_CHANNEL)!(undefined);
    ipcListeners.get(HISTORY_CHANGED_CHANNEL)!(undefined, ["doc-1"]);

    expect(received).toEqual([
      SHELF_SHOWN_CHANNEL,
      "seen:3",
      PRIVACY_SETTINGS_CHANGED_CHANNEL,
      PINBOARDS_CHANGED_CHANNEL,
      HISTORY_CHANGED_CHANNEL,
    ]);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // Bridge hideShelfWindow supports 0 args and options object.
    const sendToParent = vi.fn();
    const bridge = createZToolsPreloadBridge({
      ztools: { sendToParent },
      clipboard: {},
      nativeImage: {},
      platformCapabilities: {},
      hostCompatibility: {},
      services: { isPrimaryWindow: false },
      coordinator: {},
    } as never);
    vi.useFakeTimers();
    vi.stubGlobal("window", events);
    const removed = vi.spyOn(events, "removeEventListener");
    const first = bridge.hideShelfWindow?.();
    const second = bridge.hideShelfWindow?.({ showSeq: 3, restorePreviousWindow: true });
    const id1 = sendToParent.mock.calls[0]![1].requestId;
    const id2 = sendToParent.mock.calls[1]![1].requestId;
    expect(id1).not.toBe(id2);
    expect(sendToParent.mock.calls).toEqual([
      [HIDE_SHELF_CHANNEL, { requestId: id1 }],
      [HIDE_SHELF_CHANNEL, { showSeq: 3, restorePreviousWindow: true, requestId: id2 }],
    ]);
    const ack = ipcListeners.get(HIDE_SHELF_ACK_CHANNEL)!;
    ack(undefined, { requestId: id2, hidden: false });
    expect(await second).toBe(false);
    ack(undefined, { requestId: id1, hidden: true });
    expect(await first).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const timeout = bridge.hideShelfWindow?.();
    ack(undefined, { requestId: id1, hidden: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(await timeout).toBe(false);
    expect(removed).toHaveBeenCalledTimes(3);
  });

  it("omits legacy child hide and returns the primary hide result", async () => {
    const hideMainWindow = vi.fn();
    const input = { ztools: { hideMainWindow }, coordinator: {}, services: { isPrimaryWindow: false } };
    expect(createZToolsPreloadBridge(input as never).hideShelfWindow).toBeUndefined();
    const hide = vi.fn((seq: number) => seq === 2);
    const primary = createZToolsPreloadBridge({
      ...input, services: { isPrimaryWindow: true, shelfWindows: { hide } },
    } as never);
    expect(await primary.hideShelfWindow?.({ showSeq: 1, restorePreviousWindow: true })).toBe(false);
    expect(hideMainWindow).not.toHaveBeenCalled();
    expect(await primary.hideShelfWindow?.({ showSeq: 2, restorePreviousWindow: true })).toBe(true);
    expect(hideMainWindow).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("updates PrimaryConfigCache before requestShelfEdge & applyShelfContentProtection and broadcasts privacy/promote changes", async () => {
    const order: string[] = [];
    let currentPrefs = structuredClone(defaultWindowPreferences);
    let currentPrivacy = structuredClone(defaultPrivacySettings);
    const primaryConfigCache = new PrimaryConfigCache({
      privacyStore: { get: async () => structuredClone(currentPrivacy) },
      windowPreferencesStore: { get: async () => structuredClone(currentPrefs) },
    });
    await primaryConfigCache.warm();

    const notifyPrivacySettingsChanged = vi.fn(() => order.push("notifyPrivacy"));
    const broadcastHistoryChanged = vi.fn();
    const bridge = createZToolsPreloadBridge({
      ztools: { sendToParent: vi.fn(), hideMainWindow: vi.fn() },
      clipboard: {},
      nativeImage: {},
      platformCapabilities: {},
      hostCompatibility: {},
      services: {
        database: {},
        isPrimaryWindow: true,
        primaryConfigCache,
        windowPreferencesStore: {
          put: async (next: typeof currentPrefs) => { currentPrefs = structuredClone(next); },
          get: async () => structuredClone(currentPrefs),
        },
        privacyStore: {
          put: async (next: typeof currentPrivacy) => { currentPrivacy = structuredClone(next); },
          get: async () => structuredClone(currentPrivacy),
        },
        store: {
          findRecordByItemId: async () => ({
            item: { id: "item-1", kind: "text", payload: { text: "hi" } },
            origin: { host: "sync", remoteAvailable: true },
          }),
          promoteRecord: async () => ({ item: { id: "item-1" } }),
        },
        listOrderStore: {
          promoteAllScope: async () => ({ all: ["item-1"] }),
        },
        canonicalClipboardHost: { write: vi.fn(async () => true), writeContent: vi.fn(async () => true) },
        shelfWindows: { notifyPrivacySettingsChanged },
      },
      coordinator: {
        requestShelfEdge: vi.fn(() => {
          order.push(`edge:${primaryConfigCache.peek()?.windowPreferences.uiVersion}`);
        }),
        broadcastWindowPreferencesChanged: vi.fn(() => order.push("broadcastPrefs")),
        applyShelfContentProtection: vi.fn((enabled: boolean) => {
          order.push(`protect:${enabled}:${primaryConfigCache.peek()?.privacy.screenShareProtection}`);
        }),
        broadcastHistoryChanged,
        scheduleVaultSync: vi.fn(async () => ({ enabled: false, status: {} })),
        reportSynchronizationError: vi.fn(),
      },
    } as never);

    await bridge.saveWindowPreferences({ ...currentPrefs, dockEdge: "top", uiVersion: "classic" });
    await bridge.savePrivacySettings({ ...currentPrivacy, screenShareProtection: true });
    await bridge.setCapturePause({ paused: true });
    expect(order).toEqual([
      "edge:classic",
      "broadcastPrefs",
      "protect:true:true",
      "notifyPrivacy",
      "protect:true:true",
      "notifyPrivacy",
    ]);

    // promoteToTop passes undefined (full invalidation) when promotedOrder changes but record-index changes is empty.
    await bridge.copyItem("item-1");
    expect(broadcastHistoryChanged).toHaveBeenCalledWith(undefined);
  });

  it("clears memoized theme image data URL on default/color and keeps HistorySearchService worker fallback per-instance", async () => {
    const validDataUrl = `data:image/png;base64,${"A".repeat(128)}`;
    expect(isThemeImageDataUrl(validDataUrl)).toBe(true);
    expect(parseThemeBackground({ type: "default" })).toEqual({ type: "default" });
    expect(parseThemeBackground({ type: "color", color: "#112233" })).toEqual({ type: "color", color: "#112233" });
    expect(isThemeImageDataUrl("data:image/png;base64,!!!invalid!!!")).toBe(false);

    const first = new HistorySearchService("/nonexistent/worker-1.cjs", {
      all: async () => [],
      changed: async () => [],
    });
    await expect(first.warm()).resolves.toBeUndefined();
    expect(first.isIndexCold()).toBe(false);
    first.dispose();

    // A second instance starts with workerSupported=true (not poisoned by first instance).
    const second = new HistorySearchService("/nonexistent/worker-2.cjs", {
      all: async () => [],
      changed: async () => [],
    });
    expect((second as unknown as { workerSupported: boolean }).workerSupported).toBe(true);
    await expect(second.warm()).resolves.toBeUndefined();
    second.dispose();
  });
});

describe("Coordinator focus restoration, vault sync propagation, IPC guards, and timer cleanup", () => {
  it("restores previous window on toggle-OFF and HIDE_SHELF_CHANNEL with showSeq, forwards privacy/pinboards, and clears vault sync timer", async () => {
    vi.useFakeTimers();
    const events = new EventTarget();
    const ipc = new Map<string, (...args: unknown[]) => void>();
    let onEnter: ((param: unknown) => void) | undefined;
    const hideMainWindow = vi.fn();
    let toggleResult: unknown = {};
    const toggle = vi.fn(() => toggleResult);
    const notifyHideAck = vi.fn();
    const hideShelf = vi.fn((seq?: number) => seq === undefined || seq === 5);
    const setExpandedHeight = vi.fn();
    const notifyWindowPreferencesChanged = vi.fn();
    const notifyPrivacySettingsChanged = vi.fn();
    const notifyPinboardsChanged = vi.fn();
    const openShelf = vi.fn();

    let privacyCalls = 0;
    const privacyGet = vi.fn(async () => {
      privacyCalls += 1;
      return structuredClone(defaultPrivacySettings);
    });
    const prefsGet = vi.fn(async () => structuredClone(defaultWindowPreferences));
    const primaryConfigCache = new PrimaryConfigCache({
      privacyStore: { get: privacyGet },
      windowPreferencesStore: { get: prefsGet },
    });

    const syncSettings = { enabled: true, intervalMinutes: 1, status: { lastSyncedAt: new Date().toISOString() } };
    const syncSpy = vi.spyOn(syncController, "runConfiguredVaultSync").mockResolvedValue(syncSettings as never);

    const coordinator = createZToolsHistoryCoordinator({
      ztools: {
        getNativeId: () => "coord-fixes",
        clipboard: { onChange: vi.fn(), getHistory: vi.fn(async () => ({ items: [], total: 0 })) },
        onPluginEnter: (cb: (param: unknown) => void) => { onEnter = cb; },
        registerTool: vi.fn(),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => primaryDisplay,
        hideMainWindow,
        outPlugin: vi.fn(),
      },
      clipboard: { clear: vi.fn() },
      ipcRenderer: { on: (ch: string, cb: (...args: unknown[]) => void) => { ipc.set(ch, cb); }, invoke: vi.fn(async () => undefined) },
      window: {
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
      role: "primary",
      services: {
        database: {},
        primaryConfigCache,
        isPrimaryWindow: true,
        isShelfWindow: false,
        store: {
          getCursor: async () => undefined,
          getHistoryClearBoundary: async () => undefined,
          getImageRetryBoundary: async () => undefined,
          imageRetries: { readSummary: async () => ({ pending: 0, failed: 0, total: 0, capacity: 4096 }), listReconciliationCandidates: async () => [] },
        },
        privacyStore: { get: privacyGet },
        windowPreferencesStore: { get: prefsGet },
        listOrderStore: { promoteAllScope: vi.fn() },
        syncStore: { getSettings: vi.fn(async () => syncSettings) },
        syncRepository: { deleteLocalBlob: vi.fn(), storeLocalBlob: vi.fn() },
        thumbnailService: { invalidateRecordIndex: vi.fn() },
        historySearch: { invalidate: vi.fn(), warm: vi.fn(async () => undefined) },
        shelfWindows: {
          isOpen: () => false,
          open: openShelf,
          toggle,
          hide: hideShelf,
          notifyHideAck,
          prewarm: vi.fn(),
          setExpandedHeight,
          notifyHistoryChanged: vi.fn(),
          notifyWindowPreferencesChanged,
          notifyPrivacySettingsChanged,
          notifyPinboardsChanged,
        },
        panelWindows: { notifyHistoryChanged: vi.fn() },
        dataPaths: { blobRoot: "/tmp/synthetic" },
      },
    } as never);

    coordinator.install();
    await vi.advanceTimersByTimeAsync(10);

    // Toggle-ON passes hideMainWindow(false); Toggle-OFF passes hideMainWindow(true).
    toggleResult = { handle: true };
    onEnter?.({ code: "paste" });
    toggleResult = undefined;
    onEnter?.({ code: "paste" });
    expect(hideMainWindow.mock.calls).toEqual([[false], [true]]);

    // HIDE_SHELF_CHANNEL: stale showSeq returns false and does NOT restore previous window.
    hideMainWindow.mockClear();
    ipc.get(HIDE_SHELF_CHANNEL)?.(undefined, { showSeq: 4, restorePreviousWindow: true, requestId: "old" });
    expect(hideShelf).toHaveBeenCalledWith(4, "old");
    expect(hideMainWindow).not.toHaveBeenCalled();
    expect(notifyHideAck).toHaveBeenCalledExactlyOnceWith({ requestId: "old", hidden: false });

    // Matching showSeq hides and restores previous window.
    ipc.get(HIDE_SHELF_CHANNEL)?.(undefined, { showSeq: 5, restorePreviousWindow: true, requestId: "current" });
    expect(notifyHideAck).toHaveBeenLastCalledWith({ requestId: "current", hidden: true });
    expect(hideMainWindow).toHaveBeenCalledExactlyOnceWith(true);

    // EXPAND_SHELF_CHANNEL rejects NaN / negative / Infinity and accepts finite >= 0.
    ipc.get(EXPAND_SHELF_CHANNEL)?.(undefined, Number.NaN);
    ipc.get(EXPAND_SHELF_CHANNEL)?.(undefined, -50);
    ipc.get(EXPAND_SHELF_CHANNEL)?.(undefined, Number.POSITIVE_INFINITY);
    ipc.get(EXPAND_SHELF_CHANNEL)?.(undefined, 280);
    expect(setExpandedHeight.mock.calls).toEqual([[280]]);

    // PRIVACY_SETTINGS_CHANGED_CHANNEL & PINBOARDS_CHANGED_CHANNEL forward to warm shelf.
    ipc.get(PRIVACY_SETTINGS_CHANGED_CHANNEL)?.(undefined);
    ipc.get(PINBOARDS_CHANGED_CHANNEL)?.(undefined);
    expect(notifyPrivacySettingsChanged).toHaveBeenCalledTimes(1);
    expect(notifyPinboardsChanged).toHaveBeenCalledTimes(1);

    // SHELF_EDGE_CHANNEL invalidates windowPreferences and serializes repositionShelf.
    ipc.get(SHELF_EDGE_CHANNEL)?.(undefined, "top");
    await vi.advanceTimersByTimeAsync(0);
    expect(openShelf).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ edge: "top" }));

    // scheduleVaultSync invalidates cache and notifies warm shelf of window preferences & pinboards.
    notifyWindowPreferencesChanged.mockClear();
    notifyPinboardsChanged.mockClear();
    await coordinator.scheduleVaultSync();
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(primaryConfigCache.peek()).toBeUndefined();
    expect(notifyWindowPreferencesChanged).toHaveBeenCalledTimes(1);
    expect(notifyPinboardsChanged).toHaveBeenCalledTimes(1);

    // beforeunload clears the vaultSyncIntervalTimer so no future interval sync fires.
    syncSpy.mockClear();
    events.dispatchEvent(new Event("beforeunload"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(privacyCalls).toBeGreaterThan(0);
  });

  it("does not register clipboard.onChange on shelf role and relays panel vault sync events to parent", async () => {
    const events = new EventTarget();
    const onChange = vi.fn();
    const sendToParent = vi.fn();
    const syncSettings = { enabled: true, intervalMinutes: 5, status: {} };
    vi.spyOn(syncController, "runConfiguredVaultSync").mockResolvedValue(syncSettings as never);

    const shelfCoordinator = createZToolsHistoryCoordinator({
      ztools: {
        getNativeId: () => "shelf-role",
        clipboard: { onChange, getHistory: vi.fn() },
        onPluginEnter: vi.fn(),
        registerTool: vi.fn(),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => primaryDisplay,
        hideMainWindow: vi.fn(),
        outPlugin: vi.fn(),
        sendToParent,
      },
      clipboard: { clear: vi.fn() },
      ipcRenderer: { on: vi.fn(), invoke: vi.fn() },
      window: {
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
      role: "shelf",
      services: {
        database: {},
        isPrimaryWindow: false,
        isShelfWindow: true,
        store: { imageRetries: { readSummary: vi.fn() } },
        privacyStore: { get: vi.fn() },
        windowPreferencesStore: { get: vi.fn() },
        syncStore: { getSettings: vi.fn(async () => syncSettings) },
        syncRepository: {},
        thumbnailService: { invalidateRecordIndex: vi.fn() },
        historySearch: { invalidate: vi.fn() },
        shelfWindows: {},
        panelWindows: {},
      },
    } as never);

    shelfCoordinator.install();
    expect(onChange).not.toHaveBeenCalled();

    await shelfCoordinator.scheduleVaultSync();
    expect(sendToParent).toHaveBeenCalledWith(WINDOW_PREFERENCES_CHANGED_CHANNEL);
    expect(sendToParent).toHaveBeenCalledWith(PINBOARDS_CHANGED_CHANNEL);
  });
});
