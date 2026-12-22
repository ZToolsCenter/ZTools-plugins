import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  ShelfWindowManager,
  type BrowserWindowHandle,
  type ShelfDisplay,
  type ShelfWindowHost,
} from "../preload/window";
import { HISTORY_CHANGED_CHANNEL } from "../preload/window-channels";
import { PrimaryConfigCache } from "../preload/primary-config-cache";
import { defaultPrivacySettings } from "../preload/privacy";
import { defaultWindowPreferences } from "../preload/window-preferences";

describe("PrimaryConfigCache snapshot generations", () => {
  const stalePrivacy = { ...defaultPrivacySettings, screenShareProtection: false };
  const protectedPrivacy = { ...defaultPrivacySettings, screenShareProtection: true };
  const disabledFetch = { ...defaultWindowPreferences, fetchUrlMetadata: false };

  it("retries an invalidated privacy read once for all waiting callers", async () => {
    const get = vi.fn(async () => protectedPrivacy).mockResolvedValueOnce(stalePrivacy);
    const cache = new PrimaryConfigCache({ privacyStore: { get }, windowPreferencesStore: { get: vi.fn() } });

    const first = cache.getPrivacy();
    const second = cache.getPrivacySettings();

    cache.invalidatePrivacy();
    await expect(Promise.all([first, second])).resolves.toEqual([protectedPrivacy, protectedPrivacy]);
    expect(await cache.getPrivacy()).toBe(protectedPrivacy);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("returns a mid-flight privacy update without another store read", async () => {
    const get = vi.fn(async () => stalePrivacy);
    const cache = new PrimaryConfigCache({ privacyStore: { get }, windowPreferencesStore: { get: vi.fn() } });
    const pending = cache.getPrivacy();

    cache.setPrivacy(protectedPrivacy);
    await expect(pending).resolves.toBe(protectedPrivacy);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("re-reads invalidated window preferences and respects a subsequent explicit update", async () => {
    const get = vi.fn(async () => disabledFetch).mockResolvedValueOnce({ ...defaultWindowPreferences, fetchUrlMetadata: true });
    const cache = new PrimaryConfigCache({ privacyStore: { get: vi.fn() }, windowPreferencesStore: { get } });
    const pending = cache.getWindowPreferences();

    cache.invalidateWindowPreferences();
    await expect(pending).resolves.toBe(disabledFetch);
    expect(get).toHaveBeenCalledTimes(2);

    cache.invalidateAll();
    const next = cache.getWindowPreferences();

    cache.setWindowPreferences(defaultWindowPreferences);
    await expect(next).resolves.toBe(defaultWindowPreferences);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("uses the newer cached privacy value even when the older read finishes last", async () => {
    let finish!: (value: typeof stalePrivacy) => void;
    const get = vi.fn(async () => protectedPrivacy).mockImplementationOnce(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    const cache = new PrimaryConfigCache({ privacyStore: { get }, windowPreferencesStore: { get: vi.fn() } });
    const pending = cache.getPrivacy();

    cache.invalidateAll();
    expect(await cache.getPrivacy()).toBe(protectedPrivacy);
    finish(stalePrivacy);
    await expect(pending).resolves.toBe(protectedPrivacy);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("propagates a current read failure but ignores one superseded by a privacy update", async () => {
    const get = vi.fn(async () => { throw new Error("store unavailable"); });
    const cache = new PrimaryConfigCache({ privacyStore: { get }, windowPreferencesStore: { get: vi.fn() } });

    await expect(cache.getPrivacySettings()).rejects.toThrow("store unavailable");
    const pending = cache.getPrivacySettings();

    cache.setPrivacy(protectedPrivacy);
    await expect(pending).resolves.toBe(protectedPrivacy);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("refreshes the paired snapshot if privacy changes while waiting for preferences", async () => {
    const cache = new PrimaryConfigCache({
      privacyStore: { get: async () => protectedPrivacy },
      windowPreferencesStore: { get: async () => disabledFetch },
    });

    cache.setPrivacy(stalePrivacy);
    const snapshot = cache.warm();

    cache.invalidatePrivacy();
    await expect(snapshot).resolves.toEqual({ privacy: protectedPrivacy, windowPreferences: disabledFetch });
  });

  it("rejects after three superseded attempts rather than returning stale privacy", async () => {
    const get = vi.fn(async () => stalePrivacy);
    const cache = new PrimaryConfigCache({ privacyStore: { get }, windowPreferencesStore: { get: vi.fn() } });

    get.mockImplementation(async () => {
      await Promise.resolve();
      cache.invalidatePrivacy();
      return stalePrivacy;
    });
    await expect(cache.getPrivacy()).rejects.toThrow(/changed/i);
    expect(get).toHaveBeenCalledTimes(3);
    cache.setPrivacy(protectedPrivacy);
    expect(await cache.getPrivacy()).toBe(protectedPrivacy);
  });
});

const primaryDisplay: ShelfDisplay = {
  id: "primary",
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 24, width: 1440, height: 876 },
};

const secondaryDisplay: ShelfDisplay = {
  id: "secondary",
  bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
  workArea: { x: -1920, y: 0, width: 1920, height: 1080 },
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createWarmHost(options?: { omitOpacity?: boolean }) {
  const created: Array<{
    url: string;
    handle: BrowserWindowHandle;
    calls: string[];
    sent: Array<{ channel: string; args: unknown[] }>;
    domReady: () => void;
    contentReady: () => void;
    resolvePaint: () => void;
    pendingPaintCount: () => number;
    setVisibleState: (v: boolean) => void;
  }> = [];
  const hideMainWindow = vi.fn();

  const host: ShelfWindowHost = {
    hideMainWindow,
    createBrowserWindow(url, _options, onReady) {
      let destroyed = false;
      let visible = false;
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
      const paintResolvers: Array<() => void> = [];
      const calls: string[] = [];
      const sent: Array<{ channel: string; args: unknown[] }> = [];
      const handle: BrowserWindowHandle = {
        isDestroyed: () => destroyed,
        isVisible: () => visible,
        webContents: {
          executeJavaScript: vi.fn((script: string) => {
            calls.push(`exec:${script.slice(0, 24)}`);
            if (script.includes("requestAnimationFrame")) {
              return new Promise<void>((resolve) => { paintResolvers.push(resolve); });
            }
            return ready;
          }),
          send: vi.fn((channel: string, ...args: unknown[]) => {
            sent.push({ channel, args });
            calls.push(`send:${channel}`);
          }),
        },
        show: vi.fn(() => { visible = true; calls.push("show"); }),
        hide: vi.fn(() => { visible = false; calls.push("hide"); }),
        focus: vi.fn(() => { calls.push("focus"); }),
        close: vi.fn(() => { destroyed = true; visible = false; calls.push("close"); }),
        setBounds: vi.fn((b) => { calls.push(`bounds:${b.x},${b.y},${b.width},${b.height}`); }),
        ...(options?.omitOpacity
          ? {}
          : { setOpacity: vi.fn((v: number) => { calls.push(`opacity:${v}`); }) }),
        setContentProtection: vi.fn((v) => { calls.push(`protect:${v}`); }),
        setAlwaysOnTop: vi.fn(() => { calls.push("top"); }),
        moveTop: vi.fn(() => { calls.push("moveTop"); }),
      };
      created.push({
        url,
        handle,
        calls,
        sent,
        domReady: () => onReady?.(),
        contentReady: () => resolveReady(),
        resolvePaint: () => {
          while (paintResolvers.length > 0) paintResolvers.shift()!();
        },
        pendingPaintCount: () => paintResolvers.length,
        setVisibleState: (v) => { visible = v; },
      });
      return handle;
    },
  };
  return { host, created, hideMainWindow };
}

describe("Warm shelf window lifecycle, opacity masking, and showSeq", () => {
  it.each([true, false])("advertises native hide support (%s) on cold and repeated opens", async (supported) => {
    const { host, created } = createWarmHost();
    const manager = new ShelfWindowManager(host);
    const options = { edge: "bottom", contentProtection: false } as const;
    const handle = manager.open(primaryDisplay, options);
    if (!supported) delete handle.hide;
    const child = created[0]!;
    child.domReady();
    await Promise.resolve();
    child.contentReady();
    await Promise.resolve();
    manager.open(primaryDisplay, options);
    expect(manager.getCurrentShowSeq()).toBe(2);
    expect(child.sent.map(({ args }) => args[0])).toMatchObject([
      { showSeq: 1, supportsWarmHide: supported },
      { showSeq: 2, supportsWarmHide: supported },
    ]);
    if (supported) {
      expect(manager.hide(undefined, "req-1")).toBe(true);
      expect(child.sent.at(-1)).toEqual({ channel: SHELF_HIDDEN_CHANNEL, args: [{ requestId: "req-1" }] });
    }
  });
  it("prewarms at opacity 0 with &ui= param, masks revealWindowInPlace synchronously, and sends SHELF_SHOWN before show", async () => {
    const { host, created, hideMainWindow } = createWarmHost();
    const manager = new ShelfWindowManager(host, "preload.js");

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(hideMainWindow).not.toHaveBeenCalled();
    expect(manager.isVisible()).toBe(false);
    expect(created).toHaveLength(1);
    expect(created[0]!.url).toContain("&ui=modern");
    expect(created[0]!.calls).toContain("opacity:0");

    created[0]!.domReady();
    await Promise.resolve();
    created[0]!.contentReady();
    await Promise.resolve();
    await Promise.resolve();
    expect(created[0]!.handle.show).not.toHaveBeenCalled();

    // First reveal after prewarm sends SHELF_SHOWN_CHANNEL with showSeq=1 before revealWindow.
    created[0]!.calls.length = 0;
    manager.toggle(primaryDisplay, {
      edge: "bottom",
      uiVersion: "modern",
      contentProtection: false,
      skipHideMainWindow: true,
    });
    expect(created).toHaveLength(1);
    expect(manager.isVisible()).toBe(true);
    expect(created[0]!.calls).toEqual([
      `send:${SHELF_SHOWN_CHANNEL}`,
      "top",
      "opacity:0",
      "show",
      "focus",
      "moveTop",
      "bounds:0,540,1440,360",
      "opacity:1",
    ]);
    expect(created[0]!.sent[0]).toEqual({
      channel: SHELF_SHOWN_CHANNEL,
      args: [{ showSeq: 1, dockEdge: "bottom", uiVersion: "modern", supportsWarmHide: true, reused: true }],
    });

    // hide() masks with opacity:0 BEFORE handle.hide(), sends SHELF_HIDDEN_CHANNEL, and stays idempotent.
    created[0]!.calls.length = 0;
    expect(manager.hide(1)).toBe(true);
    expect(created[0]!.calls).toEqual(["opacity:0", "hide", `send:${SHELF_HIDDEN_CHANNEL}`]);
    expect(manager.hide(1)).toBe(false);

    // Second reveal on same display uses synchronous opacity-masked revealWindowInPlace with drift self-heal.
    created[0]!.calls.length = 0;
    let driftedBounds = { x: 0, y: 540, width: 1440, height: 360 };
    created[0]!.handle.getBounds = () => driftedBounds;
    const origShow = created[0]!.handle.show;
    created[0]!.handle.show = () => {
      origShow();
      driftedBounds = { ...driftedBounds, x: 99 };
    };
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false, skipHideMainWindow: true });
    expect(created[0]!.calls).toEqual([
      `send:${SHELF_SHOWN_CHANNEL}`,
      "opacity:0",
      "show",
      "focus",
      "bounds:0,540,1440,360",
      "opacity:1",
    ]);
    created[0]!.handle.show = origShow;
    delete created[0]!.handle.getBounds;

    // Switching uiVersion closes the old handle and creates a fresh window with &ui=classic.
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "classic", contentProtection: false });
    expect(created).toHaveLength(2);
    expect(created[0]!.handle.close).toHaveBeenCalledTimes(1);
    expect(created[1]!.url).toContain("&ui=classic");
  });

  it("masks cross-display resize until paint resolves, falls back after 60ms, guards stale showSeq, and falls back synchronously without setOpacity", async () => {
    vi.useFakeTimers();
    const { host, created } = createWarmHost();
    const manager = new ShelfWindowManager(host, "preload.js");

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    created[0]!.domReady();
    await Promise.resolve();
    created[0]!.contentReady();
    await Promise.resolve();
    await Promise.resolve();

    // Cross-display resize (1440 -> 1920): keeps opacity 0 until 2x rAF paint promise resolves.
    created[0]!.calls.length = 0;
    manager.open(secondaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(created[0]!.calls).toContain("opacity:0");
    expect(created[0]!.calls).not.toContain("opacity:1");
    expect(created[0]!.pendingPaintCount()).toBe(1);

    created[0]!.resolvePaint();
    await Promise.resolve();
    expect(created[0]!.calls.at(-1)).toBe("opacity:1");

    // If paint hangs, 60ms fallback exposes opacity 1 so the shelf never stays invisible.
    manager.hide();
    created[0]!.calls.length = 0;
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(created[0]!.calls).not.toContain("opacity:1");
    await vi.advanceTimersByTimeAsync(60);
    expect(created[0]!.calls.at(-1)).toBe("opacity:1");

    // If hidden before paint settles, stale paint completion must NOT restore opacity 1.
    manager.hide();
    created[0]!.calls.length = 0;
    manager.open(secondaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(created[0]!.calls).not.toContain("opacity:1");
    manager.hide();
    created[0]!.calls.length = 0;
    created[0]!.resolvePaint();
    await vi.advanceTimersByTimeAsync(70);
    expect(created[0]!.calls).not.toContain("opacity:1");

    // Older hosts without setOpacity reveal synchronously without waiting for paint script.
    const legacy = createWarmHost({ omitOpacity: true });
    const legacyManager = new ShelfWindowManager(legacy.host, "preload.js");
    legacyManager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    legacy.created[0]!.domReady();
    await Promise.resolve();
    legacy.created[0]!.contentReady();
    await Promise.resolve();
    await Promise.resolve();
    legacy.created[0]!.calls.length = 0;
    legacyManager.open(secondaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(legacy.created[0]!.pendingPaintCount()).toBe(0);
    expect(legacy.created[0]!.calls).toContain("show");
  });

  it("rejects stale showSeq hide requests, guards setExpandedHeight, restores base bounds on hide, and closes hidden warm shelf on dispose", async () => {
    const { host, created } = createWarmHost();
    const manager = new ShelfWindowManager(host, "preload.js");

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    created[0]!.domReady();
    await Promise.resolve();
    created[0]!.contentReady();
    await Promise.resolve();
    await Promise.resolve();

    // Expanding while hidden is ignored.
    created[0]!.calls.length = 0;
    manager.setExpandedHeight(320);
    expect(created[0]!.calls).toEqual([]);

    // Open (showSeq=1), hide, reopen (showSeq=2): stale hide(1) must be ignored.
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(manager.hide(1)).toBe(true);
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(manager.hide(1)).toBe(false);
    expect(manager.isVisible()).toBe(true);

    // Invalid NaN / negative / Infinity extraHeight values are ignored.
    created[0]!.calls.length = 0;
    manager.setExpandedHeight(Number.NaN);
    manager.setExpandedHeight(-100);
    manager.setExpandedHeight(Number.POSITIVE_INFINITY);
    expect(created[0]!.calls).toEqual([]);

    // Valid expand while visible grows height, and hide() restores base bounds before hiding.
    manager.setExpandedHeight(320);
    expect(created[0]!.calls).toEqual(["bounds:0,220,1440,680"]);
    created[0]!.calls.length = 0;
    expect(manager.hide(2)).toBe(true);
    expect(created[0]!.calls).toEqual([
      "opacity:0",
      "bounds:0,540,1440,360",
      "hide",
      `send:${SHELF_HIDDEN_CHANNEL}`,
    ]);

    // dispose() closes a hidden warm shelf, whereas it does not close a visible shelf.
    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    manager.dispose();
    expect(created[0]!.handle.close).not.toHaveBeenCalled();

    manager.hide();
    manager.dispose();
    expect(created[0]!.handle.close).toHaveBeenCalledTimes(1);
  });

  it("sends SHELF_SHOWN_CHANNEL before flushing pending history-changed on prewarmInFlight ready", async () => {
    const { host, created } = createWarmHost();
    const manager = new ShelfWindowManager(host, "preload.js");

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    manager.notifyHistoryChanged(["doc-1"]);
    const handle = manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(handle).toBe(created[0]!.handle);
    expect(created).toHaveLength(1);
    expect(handle.show).not.toHaveBeenCalled();

    created[0]!.domReady();
    await Promise.resolve();
    created[0]!.contentReady();
    await vi.waitFor(() => expect(handle.show).toHaveBeenCalledTimes(1));
    expect(created[0]!.sent).toEqual([
      {
        channel: SHELF_SHOWN_CHANNEL,
        args: [{ showSeq: 1, dockEdge: "bottom", uiVersion: "modern", supportsWarmHide: true, reused: false, hasPendingHistory: true }],
      },
      {
        channel: HISTORY_CHANGED_CHANNEL,
        args: [["doc-1"]],
      },
    ]);
  });
});
