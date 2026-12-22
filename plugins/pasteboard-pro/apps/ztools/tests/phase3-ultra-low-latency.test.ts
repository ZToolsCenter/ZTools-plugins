import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryConfigCache } from "../preload/primary-config-cache";
import { defaultPrivacySettings } from "../preload/privacy";
import { defaultWindowPreferences } from "../preload/window-preferences";
import {
  SHELF_SHOWN_CHANNEL,
  ShelfWindowManager,
  type BrowserWindowHandle,
  type ShelfDisplay,
  type ShelfWindowHost,
} from "../preload/window";
import { HIDE_SHELF_ACK_CHANNEL, HISTORY_CHANGED_CHANNEL } from "../preload/window-channels";
import { HiddenHistoryCoalescer } from "../preload/shelf-history-coalescer";
import { createZToolsHistoryCoordinator } from "../preload/ztools-history-coordinator";

const primaryDisplay: ShelfDisplay = {
  id: "primary",
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 24, width: 1440, height: 876 },
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Phase 3 warm IPC budget, hidden history coalescing, and prewarm buffering", () => {
  it("uses at most 1 isDestroyed(), 0 isVisible(), sends SHELF_SHOWN before opacity-masked revealWindowInPlace with sync getBounds check", async () => {
    vi.useFakeTimers();
    let visible = false;
    let domReady: (() => void) | undefined;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const calls: string[] = [];
    const isDestroyed = vi.fn(() => false);
    const isVisible = vi.fn(() => visible);
    const getBounds = vi.fn(() => ({ x: 0, y: 540, width: 1440, height: 360 }));
    const setAlwaysOnTop = vi.fn(() => calls.push("top"));
    const moveTop = vi.fn(() => calls.push("moveTop"));

    const handle: BrowserWindowHandle = {
      isDestroyed,
      isVisible,
      getBounds,
      setAlwaysOnTop,
      moveTop,
      webContents: {
        executeJavaScript: vi.fn(() => ready),
        send: vi.fn((channel: string) => { calls.push(`send:${channel}`); }),
      },
      show: vi.fn(() => { visible = true; calls.push("show"); }),
      hide: vi.fn(() => { visible = false; calls.push("hide"); }),
      focus: vi.fn(() => { calls.push("focus"); }),
      close: vi.fn(),
      setBounds: vi.fn((b) => calls.push(`bounds:${b.x},${b.y},${b.width},${b.height}`)),
      setOpacity: vi.fn((v) => calls.push(`opacity:${v}`)),
      setContentProtection: vi.fn(),
    };
    const host: ShelfWindowHost = {
      hideMainWindow: vi.fn(),
      createBrowserWindow(_url, _options, onReady) {
        domReady = onReady;
        return handle;
      },
    };
    const manager = new ShelfWindowManager(host);

    // Cold create -> first reveal -> drain initial scheduleBoundsCorrection timers -> hide.
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    domReady?.();
    await Promise.resolve();
    resolveReady();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    manager.hide();

    isDestroyed.mockClear();
    isVisible.mockClear();
    getBounds.mockClear();
    setAlwaysOnTop.mockClear();
    moveTop.mockClear();
    calls.length = 0;

    manager.toggle(primaryDisplay, {
      edge: "bottom",
      uiVersion: "modern",
      contentProtection: false,
      skipHideMainWindow: true,
    });

    expect(isDestroyed).toHaveBeenCalledTimes(1);
    expect(isVisible).not.toHaveBeenCalled();
    expect(getBounds).toHaveBeenCalledTimes(1);
    expect(setAlwaysOnTop).not.toHaveBeenCalled();
    expect(moveTop).not.toHaveBeenCalled();
    expect(calls).toEqual([
      `send:${SHELF_SHOWN_CHANNEL}`,
      "opacity:0",
      "show",
      "focus",
      "opacity:1",
    ]);

    // No deferred 30ms getBounds timer runs after synchronous revealWindowInPlace.
    await vi.advanceTimersByTimeAsync(50);
    expect(getBounds).toHaveBeenCalledTimes(1);

    // Toggle-off checks isVisible() when locally visible and hides cleanly.
    isVisible.mockClear();
    expect(manager.toggle(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false })).toBeUndefined();
    expect(isVisible).toHaveBeenCalledTimes(1);
    expect(manager.isLocallyVisible()).toBe(false);
    manager.dispose();
  });

  it("exposes pending coalesced IDs and full invalidations only until flushed or cleared", () => {
    const history = new HiddenHistoryCoalescer();
    history.accumulate([]);
    expect(history.hasPending()).toBe(false);
    history.accumulate(["B"]);
    expect(history.hasPending()).toBe(true);
    history.flush(vi.fn());
    expect(history.hasPending()).toBe(false);
    history.accumulate();
    expect(history.hasPending()).toBe(true);
    history.clear();
    expect(history.hasPending()).toBe(false);
  });

  it("supersedes pending resize paint on repeated open and distinguishes position from dimension drift", async () => {
    vi.useFakeTimers();
    const paints: Array<() => void> = [];
    const setOpacity = vi.fn();
    const getBounds = vi.fn(() => ({ x: 221, y: 540, width: 1920, height: 360 }));
    const setBounds = vi.fn();
    const send = vi.fn();
    const manager = new ShelfWindowManager({
      hideMainWindow: vi.fn(),
      createBrowserWindow(_url, _options, ready) {
        ready?.();
        return {
          isDestroyed: () => false, show: vi.fn(), hide: vi.fn(), close: vi.fn(), focus: vi.fn(),
          setOpacity, getBounds, setBounds, setContentProtection: vi.fn(),
          webContents: {
            send,
            executeJavaScript: (script) => script.includes("requestAnimationFrame")
              ? new Promise<void>((resolve) => paints.push(resolve)) : Promise.resolve("ok"),
          },
        };
      },
    });
    const options = { edge: "bottom", uiVersion: "modern", contentProtection: false } as const;
    const wide = {
      id: "wide", bounds: { ...primaryDisplay.bounds!, width: 1920 },
      workArea: { ...primaryDisplay.workArea, width: 1920 },
    };
    manager.open(primaryDisplay, options);
    await vi.advanceTimersByTimeAsync(800);
    manager.hide();
    setOpacity.mockClear();
    manager.open(wide, options);
    manager.open(wide, options);
    expect(paints).toHaveLength(2);
    paints[0]!();
    await Promise.resolve();
    expect(setOpacity).not.toHaveBeenCalledWith(1);
    paints[1]!();
    await Promise.resolve();
    expect(setOpacity).toHaveBeenLastCalledWith(1);
    setOpacity.mockClear();
    manager.open(wide, options);
    expect(setOpacity).toHaveBeenCalledExactlyOnceWith(1);

    manager.hide();
    setBounds.mockClear();
    manager.open(wide, options);
    expect(setBounds).toHaveBeenCalledOnce();
    expect(setOpacity).toHaveBeenLastCalledWith(1);
    expect(paints).toHaveLength(2);
    manager.hide();
    getBounds.mockReturnValue({ x: 0, y: 540, width: 1440, height: 360 });
    manager.open(wide, options);
    expect(setOpacity).toHaveBeenLastCalledWith(0);
    paints[2]!();
    await Promise.resolve();
    expect(setOpacity).toHaveBeenLastCalledWith(1);

    setBounds.mockClear();
    manager.setExpandedHeight(0);
    manager.setExpandedHeight(100);
    manager.setExpandedHeight(100);
    expect(setBounds).toHaveBeenCalledOnce();
    manager.hide();
    manager.setExpandedHeight(0);
    expect(setBounds).toHaveBeenCalledTimes(2);
    const ack = { requestId: "hidden", hidden: true };
    manager.notifyHideAck(ack);
    expect(send).toHaveBeenLastCalledWith(HIDE_SHELF_ACK_CHANNEL, ack);
    manager.notifyHistoryChanged(["B"]);
    send.mockClear();
    manager.open(wide, options);
    expect(send.mock.calls).toEqual([
      [SHELF_SHOWN_CHANNEL, expect.objectContaining({ hasPendingHistory: true })],
      [HISTORY_CHANGED_CHANNEL, ["B"]],
    ]);
    expect(setOpacity).toHaveBeenLastCalledWith(0);
    setOpacity.mockClear();
    manager.dispose();
    expect(setOpacity).toHaveBeenCalledExactlyOnceWith(1);
    paints[3]!();
    await vi.advanceTimersByTimeAsync(100);
    expect(setOpacity).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("buffers notifyHistoryChanged during prewarm without arming 150ms timer, caps Set at 256 -> all, and defers lowPriority updates", async () => {
    vi.useFakeTimers();
    let domReady: (() => void) | undefined;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const sent: Array<{ channel: string; args: unknown[] }> = [];
    const handle: BrowserWindowHandle = {
      isDestroyed: () => false,
      isVisible: () => false,
      webContents: {
        executeJavaScript: vi.fn(() => ready),
        send: vi.fn((channel: string, ...args: unknown[]) => { sent.push({ channel, args }); }),
      },
      show: vi.fn(),
      hide: vi.fn(),
      focus: vi.fn(),
      close: vi.fn(),
      setBounds: vi.fn(),
      setContentProtection: vi.fn(),
    };
    const manager = new ShelfWindowManager({
      hideMainWindow: vi.fn(),
      createBrowserWindow(_url, _options, onReady) { domReady = onReady; return handle; },
    });

    // While prewarm is loading (!ready), notifyHistoryChanged buffers WITHOUT arming the 150ms timer.
    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    manager.notifyHistoryChanged(["pre-1"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([]);

    // Once hidden prewarm finishes onReady, the 150ms coalesced flush timer fires.
    domReady?.();
    await Promise.resolve();
    resolveReady();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual([{ channel: HISTORY_CHANGED_CHANNEL, args: [["pre-1"]] }]);
    sent.length = 0;

    // Low-priority url_metadata updates while hidden do NOT wake hidden shelf even after 500ms.
    manager.notifyHistoryChanged(["doc-1"], { lowPriority: true });
    manager.notifyHistoryChanged(["doc-2"], { lowPriority: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([]);

    // Opening flushes ONE combined history-changed event after SHELF_SHOWN_CHANNEL.
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false, skipHideMainWindow: true });
    expect(sent.map((entry) => entry.channel)).toEqual([
      SHELF_SHOWN_CHANNEL,
      HISTORY_CHANGED_CHANNEL,
    ]);
    expect(sent[0]!.args[0]).toMatchObject({ hasPendingHistory: true });
    expect(sent[1]!.args).toEqual([["doc-1", "doc-2"]]);

    // Cap at 256 IDs: 257th unique ID folds to full invalidation (undefined detail).
    manager.hide();
    sent.length = 0;
    const ids = Array.from({ length: 257 }, (_, i) => `id-${i}`);
    manager.notifyHistoryChanged(ids.slice(0, 200));
    manager.notifyHistoryChanged(ids.slice(200));
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual([{ channel: HISTORY_CHANGED_CHANNEL, args: [] }]);

    // dispose() cancels pending hidden timer cleanly.
    sent.length = 0;
    manager.notifyHistoryChanged(["doc-5"]);
    manager.dispose();
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toEqual([]);
  });

  it("runs PrimaryConfigCache.peek() synchronously, hides main window cleanly on enter/toggle-off, and supersedes 1200ms startup mirror", async () => {
    vi.useFakeTimers();
    const events = new EventTarget();
    let onClipboardChange: (() => void) | undefined;
    let onEnter: ((parameter: unknown) => void) | undefined;
    const order: string[] = [];
    const hideMainWindow = vi.fn((restore?: boolean) => {
      order.push(`hideMainWindow:${String(restore)}`);
    });
    const getHistory = vi.fn(async () => ({ items: [], total: 0 }));
    const privacyGet = vi.fn(async () => structuredClone(defaultPrivacySettings));
    const prefsGet = vi.fn(async () => structuredClone(defaultWindowPreferences));
    const cache = new PrimaryConfigCache({
      privacyStore: { get: privacyGet },
      windowPreferencesStore: { get: prefsGet },
    });
    expect(cache.peek()).toBeUndefined();

    let visible = false;
    let domReady: (() => void) | undefined;
    const handle: BrowserWindowHandle = {
      isDestroyed: () => false,
      isVisible: () => visible,
      webContents: {
        executeJavaScript: vi.fn(async () => undefined),
        send: vi.fn(),
      },
      show: vi.fn(() => { visible = true; order.push("shelf:show"); }),
      hide: vi.fn(() => { visible = false; order.push("shelf:hide"); }),
      focus: vi.fn(),
      close: vi.fn(),
      setBounds: vi.fn(),
      setContentProtection: vi.fn(),
    };
    const shelfWindows = new ShelfWindowManager({
      createBrowserWindow(_url, _options, onReady) {
        domReady = onReady;
        return handle;
      },
      hideMainWindow,
    });

    const coordinator = createZToolsHistoryCoordinator({
      ztools: {
        getNativeId: () => "phase3-coord",
        clipboard: { onChange: (cb: () => void) => { onClipboardChange = cb; }, getHistory },
        onPluginEnter: (cb: (parameter: unknown) => void) => { onEnter = cb; },
        registerTool: vi.fn(),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => primaryDisplay,
        hideMainWindow,
        outPlugin: vi.fn(),
      },
      clipboard: { clear: vi.fn() },
      ipcRenderer: { on: vi.fn(), invoke: vi.fn(async () => undefined) },
      window: {
        addEventListener: events.addEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
      role: "primary",
      services: {
        database: {}, primaryConfigCache: cache, isPrimaryWindow: true, isShelfWindow: false,
        store: {
          getCursor: async () => undefined, getHistoryClearBoundary: async () => undefined, getImageRetryBoundary: async () => undefined,
          imageRetries: { readSummary: async () => ({ pending: 0, failed: 0, total: 0, capacity: 4096 }), listReconciliationCandidates: async () => [] },
        },
        privacyStore: { get: privacyGet }, windowPreferencesStore: { get: prefsGet },
        listOrderStore: { promoteAllScope: vi.fn() }, syncStore: { getSettings: async () => ({ enabled: false, status: {} }) },
        syncRepository: { deleteLocalBlob: vi.fn(), storeLocalBlob: vi.fn() }, thumbnailService: { invalidateRecordIndex: vi.fn() },
        historySearch: { invalidate: vi.fn(), warm: vi.fn(async () => undefined) },
        shelfWindows,
        panelWindows: { notifyHistoryChanged: vi.fn() }, dataPaths: { blobRoot: "/tmp/synthetic" },
      },
    } as never);

    coordinator.install();
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.peek()).toBeDefined();
    expect(getHistory).not.toHaveBeenCalled();

    onClipboardChange?.();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getHistory).toHaveBeenCalledTimes(1);

    domReady?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(hideMainWindow).not.toHaveBeenCalled();
    const privacyReadsBeforeEnter = privacyGet.mock.calls.length;
    const prefsReadsBeforeEnter = prefsGet.mock.calls.length;

    // Warm toggle-ON: hideMainWindow(false) after shelf:show, 0 DB reads.
    onEnter?.({ code: "paste" });
    expect(order).toEqual(["shelf:show", "hideMainWindow:false"]);
    expect(privacyGet).toHaveBeenCalledTimes(privacyReadsBeforeEnter);
    expect(prefsGet).toHaveBeenCalledTimes(prefsReadsBeforeEnter);

    // Warm toggle-OFF: hideMainWindow(true) restores focus to previous foreground app.
    onEnter?.({ code: "paste" });
    expect(order).toEqual(["shelf:show", "hideMainWindow:false", "shelf:hide", "hideMainWindow:true"]);
    events.dispatchEvent(new Event("beforeunload"));
  });

  it("hits revealWindowInPlace on the first warm same-display open after a prewarmInFlight reveal", async () => {
    vi.useFakeTimers();
    let visible = false;
    let domReady: (() => void) | undefined;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const calls: string[] = [];
    const isDestroyed = vi.fn(() => false);
    const isVisible = vi.fn(() => visible);
    const getBounds = vi.fn(() => ({ x: 0, y: 540, width: 1440, height: 360 }));
    const setOpacity = vi.fn((v: number) => calls.push(`opacity:${v}`));
    const setAlwaysOnTop = vi.fn(() => calls.push("top"));
    const moveTop = vi.fn(() => calls.push("moveTop"));
    const handle: BrowserWindowHandle = {
      isDestroyed,
      isVisible,
      getBounds,
      setOpacity,
      setAlwaysOnTop,
      moveTop,
      webContents: {
        executeJavaScript: vi.fn(() => ready),
        send: vi.fn((channel: string) => calls.push(`send:${channel}`)),
      },
      show: vi.fn(() => { visible = true; calls.push("show"); }),
      hide: vi.fn(() => { visible = false; calls.push("hide"); }),
      focus: vi.fn(() => calls.push("focus")),
      close: vi.fn(),
      setBounds: vi.fn(),
      setContentProtection: vi.fn(),
    };
    const manager = new ShelfWindowManager({
      hideMainWindow: vi.fn(),
      createBrowserWindow(_url, _options, onReady) { domReady = onReady; return handle; },
    });

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    manager.toggle(primaryDisplay, {
      edge: "bottom", uiVersion: "modern", contentProtection: false, skipHideMainWindow: true,
    });
    domReady?.();
    await Promise.resolve();
    resolveReady();
    await Promise.resolve();
    await Promise.resolve();

    manager.hide();
    isDestroyed.mockClear();
    isVisible.mockClear();
    getBounds.mockClear();
    setOpacity.mockClear();
    setAlwaysOnTop.mockClear();
    moveTop.mockClear();
    calls.length = 0;

    manager.toggle(primaryDisplay, {
      edge: "bottom", uiVersion: "modern", contentProtection: false, skipHideMainWindow: true,
    });
    expect(isDestroyed).toHaveBeenCalledTimes(1);
    expect(isVisible).not.toHaveBeenCalled();
    expect(getBounds).toHaveBeenCalledTimes(1);
    expect(setAlwaysOnTop).not.toHaveBeenCalled();
    expect(moveTop).not.toHaveBeenCalled();
    expect(calls).toEqual([
      `send:${SHELF_SHOWN_CHANNEL}`,
      "opacity:0",
      "show",
      "focus",
      "opacity:1",
    ]);
    manager.dispose();
  });
});
