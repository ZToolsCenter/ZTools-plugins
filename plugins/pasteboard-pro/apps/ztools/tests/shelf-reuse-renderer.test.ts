import { createRenderer, defineComponent, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyFixture, pinboardFixture } from "@pasteboard-pro/contract-fixtures";
import { defaultPrivacySettings } from "../preload/privacy";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { createApplicationWindowContext } from "../src/application-window-context";
import { useApplicationActions } from "../src/use-application-actions";
import { useApplicationHistory } from "../src/use-application-history";
import { createApplicationKeyboardHandler } from "../src/use-application-keyboard";
import { useApplicationLifecycle } from "../src/use-application-lifecycle";
import { useApplicationSettings } from "../src/use-application-settings";
import { CURRENT_APP_VERSION } from "../src/whats-new";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flushMacrotask = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const noopRenderer = createRenderer<Record<string, unknown>, Record<string, unknown>>({
  patchProp: () => {}, insert: () => {}, remove: () => {},
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText: () => {}, setElementText: () => {}, parentNode: () => null, nextSibling: () => null,
});

function installMockBrowser(
  search: string,
  bridge: Record<string, unknown> | undefined,
  focusedInit = true,
) {
  const target = new EventTarget();
  const closeSpy = vi.fn();
  const rafCallbacks = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const cancelRafSpy = vi.fn((id: number) => { rafCallbacks.delete(id); });
  let focused = focusedInit;
  const styles = new Map<string, string>();
  const documentElement = {
    dataset: {} as Record<string, string>,
    style: {
      getPropertyValue: (n: string) => styles.get(n) ?? "",
      setProperty: (n: string, v: string) => { styles.set(n, v); },
      removeProperty: (n: string) => { styles.delete(n); },
    },
  };

  vi.stubGlobal("window", {
    location: { search }, innerWidth: 1440, innerHeight: 360,
    pasteboardPro: bridge, close: closeSpy,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    requestAnimationFrame: (cb: FrameRequestCallback) => { const id = nextRafId++; rafCallbacks.set(id, cb); return id; },
    cancelAnimationFrame: cancelRafSpy,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  });
  vi.stubGlobal("document", {
    documentElement, activeElement: null as unknown,
    hasFocus: () => focused, querySelector: () => null,
  });
  vi.stubGlobal("localStorage", { getItem: () => CURRENT_APP_VERSION, setItem: () => {}, removeItem: () => {} });

  return {
    target, closeSpy, cancelRafSpy, documentElement,
    setFocused: (v: boolean) => { focused = v; },
    flushRaf: () => {
      const entries = [...rafCallbacks.entries()];
      rafCallbacks.clear();
      for (const [, cb] of entries) cb(globalThis.performance.now());
    },
  };
}

function createBridgeMock(overrides: Record<string, unknown> = {}) {
  const items = historyFixture.slice(0, 4);
  const bridge = {
    getHostCompatibility: () => ({
      currentVersion: "2.4.0", minimumVersion: "2.4.0", supported: true,
      supportsPluginData: true, supportsNativeFileDrag: true, supportsScreenCapture: true,
    }),
    getPlatformCapabilities: () => ({
      platform: "darwin" as NodeJS.Platform, supportsGlobalPasteQueue: true,
      supportsQuickLook: true, supportsSystemOcr: true, supportsImageRotation: true,
      supportsNativeFileDrag: true, supportsScreenCapture: true,
    }),
    getWindowPreferences: vi.fn(async () => structuredClone(defaultWindowPreferences)),
    getPrivacySettings: vi.fn(async () => structuredClone(defaultPrivacySettings)),
    getListOrders: vi.fn(async () => ({})),
    getPasteStack: vi.fn(async () => ({ direction: "forward" as const, itemIds: [] })),
    savePasteStack: vi.fn(async (state: unknown) => state),
    listPinboards: vi.fn(async () => []),
    searchHistory: vi.fn(async () => ({ items, total: items.length })),
    searchHistoryPage: vi.fn(async () => ({ items, total: items.length })),
    getHistoryItem: vi.fn(async (id: string) => items.find((i) => i.id === id)),
    pasteItem: vi.fn(async () => ({ status: "pasted" as const })),
    pasteContent: vi.fn(async () => ({ status: "pasted" as const })),
    createTextItem: vi.fn(async () => items[0]),
    updateTextItem: vi.fn(async () => items[0]),
    updateItemTitle: vi.fn(async () => items[0]),
    hideShelfWindow: vi.fn(async () => true),
    openPanel: vi.fn(),
    ...overrides,
  };
  return { bridge, items };
}

function mountHarness(opts: {
  focusListCard?: (itemId: string | undefined) => void;
  scrollTimelineToStart?: () => void;
} = {}) {
  let exposed!: {
    context: ReturnType<typeof createApplicationWindowContext>;
    history: ReturnType<typeof useApplicationHistory>;
    settings: ReturnType<typeof useApplicationSettings>;
    actions: ReturnType<typeof useApplicationActions>;
    paused: ReturnType<typeof ref<boolean>>;
    startupError: ReturnType<typeof ref<string | undefined>>;
    onKeydown: ReturnType<typeof createApplicationKeyboardHandler>;
  };
  const Root = defineComponent({
    setup() {
      const context = createApplicationWindowContext();
      const status = ref("ready");
      const paused = ref(false);
      const startupError = ref<string | undefined>();
      const history = useApplicationHistory(context, status, async () => {
        await actions.updatePasteStack({ type: "clear" });
      });
      const settings = useApplicationSettings(
        context, history.state, status, paused,
        (action) => actions.updatePasteStack(action),
      );
      const actions = useApplicationActions(context, history, settings, status);
      const focusListCard = opts.focusListCard ?? vi.fn();
      const onKeydown = createApplicationKeyboardHandler(
        context, history, settings, actions, async () => {}, focusListCard,
      );
      useApplicationLifecycle(context, history, settings, actions, {
        status, paused, startupError, onKeydown, openWhatsNew: () => {},
        focusListCard,
        ...(opts.scrollTimelineToStart ? { scrollTimelineToStart: opts.scrollTimelineToStart } : {}),
      });
      exposed = { context, history, settings, actions, paused, startupError, onKeydown };
      return () => null;
    },
  });
  const app = noopRenderer.createApp(Root);
  app.mount({});
  mountedApps.push(app);
  return { app, ...exposed };
}

const mountedApps: Array<{ unmount(): void }> = [];

afterEach(() => {
  while (mountedApps.length > 0) mountedApps.pop()?.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("warm shelf renderer reuse and lifecycle hardening", () => {
  it("signals unfocused startup failure without self-closing, then force-closes on Escape or blur", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const visibleMock = createBridgeMock({
      getWindowPreferences: vi.fn(async () => { throw new Error("DB corrupted"); }),
    });
    const visibleEnv = installMockBrowser("?shelf=1&dock=bottom", visibleMock.bridge, false);
    const visibleHarness = mountHarness();
    await flushMacrotask();
    expect(visibleHarness.startupError.value).toContain("DB corrupted");
    expect(visibleHarness.context.canHideShelfWithoutClosing()).toBe(false);
    expect(visibleEnv.documentElement.dataset.pasteboardReady).toBe("error");
    expect(visibleEnv.closeSpy).not.toHaveBeenCalled();

    await visibleHarness.onKeydown({ key: "Escape", isComposing: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    visibleEnv.target.dispatchEvent(new Event("focus"));
    visibleEnv.target.dispatchEvent(new Event("blur"));
    expect(visibleMock.bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(visibleEnv.closeSpy).toHaveBeenCalledTimes(2);
  });

  it("restores focus on Escape but not blur and closes upgrade errors instead of hiding", async () => {
    const { bridge } = createBridgeMock();
    const env = installMockBrowser("?shelf=1", bridge);
    const harness = mountHarness();
    await flushMacrotask();
    const escape = { key: "Escape", preventDefault: vi.fn() } as unknown as KeyboardEvent;
    await harness.onKeydown(escape);
    expect(bridge.hideShelfWindow).toHaveBeenCalledExactlyOnceWith({ restorePreviousWindow: true });
    env.target.dispatchEvent(new Event("focus"));
    env.target.dispatchEvent(new Event("blur"));
    expect(bridge.hideShelfWindow).toHaveBeenLastCalledWith({});
    harness.app.unmount();

    const upgrade = createBridgeMock({ getHostCompatibility: () => ({ supported: false }) });
    const errorEnv = installMockBrowser("?shelf=1", upgrade.bridge, false);
    const errorHarness = mountHarness();
    await flushMacrotask();
    expect(errorEnv.documentElement.dataset.pasteboardReady).toBe("error");
    expect(errorEnv.closeSpy).not.toHaveBeenCalled();
    await errorHarness.onKeydown(escape);
    expect(errorEnv.closeSpy).toHaveBeenCalledOnce();
  });

  it("accepts its own hidden notification before ACK, but not a subsequent reopen", async () => {
    const { bridge, items } = createBridgeMock();
    const env = installMockBrowser("?shelf=1", bridge);
    const harness = mountHarness();
    await flushMacrotask();
    for (const showSeq of [5, 6]) {
      const ack = createDeferred<boolean>();
      bridge.hideShelfWindow.mockReturnValueOnce(ack.promise);
      env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq } }));
      const paste = harness.actions.pasteItem(items[0]!.id);
      env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden", { detail: { showSeq } }));
      if (showSeq === 6) env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 7 } }));
      ack.resolve(true);
      await paste;
      expect(bridge.pasteItem).toHaveBeenCalledOnce();
    }
    expect(harness.context.interaction.activeShowSeq).toBe(7);
    expect(harness.context.interaction.shelfHidden).toBe(false);
  });

  it.each([false, true])("pastes before close without native hide (IPC available: %s)", async (ipc) => {
    const order: string[] = [];
    const { bridge, items } = createBridgeMock({
      ...(!ipc && { hideShelfWindow: undefined }),
      pasteItem: vi.fn(async () => { order.push("paste"); return { status: "pasted" }; }),
    });
    const env = installMockBrowser("?shelf=1", bridge);
    env.closeSpy.mockImplementation(() => { order.push("close"); });
    const harness = mountHarness();
    await flushMacrotask();
    if (ipc) env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 8, supportsWarmHide: false },
    }));
    expect(harness.context.canHideShelfWithoutClosing()).toBe(false);
    await harness.actions.pasteItem(items[0]!.id);
    if (ipc) expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(order).toEqual(["paste", "close"]);
  });

  it("reloads when the buffered broadcast is missing", async () => {
    const { bridge } = createBridgeMock();
    const env = installMockBrowser("?shelf=1", bridge);
    mountHarness();
    await flushMacrotask();
    bridge.searchHistoryPage.mockClear();
    vi.useFakeTimers();
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { hasPendingHistory: true } }));
    await vi.advanceTimersByTimeAsync(250);
    expect(bridge.searchHistoryPage).toHaveBeenCalledOnce();
  });

  it("waits for buffered history before focusing and resolving a quick Enter", async () => {
    for (const name of ["Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement"]) {
      vi.stubGlobal(name, class {});
    }
    const { bridge, items } = createBridgeMock();
    const env = installMockBrowser("?shelf=1", bridge);
    const focusListCard = vi.fn();
    const harness = mountHarness({ focusListCard });
    await flushMacrotask();
    const [a, b] = items;
    harness.history.state.replaceSelection(a!.id);
    const page = createDeferred<{ items: typeof items; total: number }>();
    bridge.searchHistoryPage.mockReturnValueOnce(page.promise);
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 9, hasPendingHistory: true },
    }));
    const enter = harness.onKeydown({ key: "Enter", preventDefault: vi.fn() } as unknown as KeyboardEvent);
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed", { detail: [b!.id] }));
    await flushMacrotask();
    expect(focusListCard).not.toHaveBeenCalled();
    expect(bridge.getHistoryItem).not.toHaveBeenCalled();
    expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
    page.resolve({ items: [b!, a!], total: 2 });
    await enter;
    await flushMacrotask();
    expect(focusListCard).toHaveBeenCalledExactlyOnceWith(b!.id);
    expect(bridge.pasteItem).toHaveBeenCalledExactlyOnceWith(b!.id, false, 9);
    expect(harness.context.interaction.pendingHistory).toBeUndefined();
  });

  it("hides warm shelf BEFORE pasteItem / combined pasteContent with showSeq+restorePreviousWindow, and keeps legacy/panel close-after", async () => {
    const order: string[] = [];
    const textA = historyFixture.find((item) => item.kind === "text")!;
    const textB = { ...textA, id: "text-second", payload: { ...textA.payload, text: "Second line" } };
    const { bridge } = createBridgeMock({
      searchHistoryPage: vi.fn(async () => ({ items: [textA, textB], total: 2 })),
      getHistoryItem: vi.fn(async (id: string) => (id === textA.id ? textA : textB)),
      hideShelfWindow: vi.fn(async () => { order.push("hide"); return true; }),
      pasteItem: vi.fn(async () => { order.push("pasteItem"); return { status: "pasted" as const }; }),
      pasteContent: vi.fn(async () => { order.push("pasteContent"); return { status: "pasted" as const }; }),
    });
    const env = installMockBrowser("?shelf=1&dock=bottom", bridge, true);
    const harness = mountHarness();
    await flushMacrotask();

    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 42, dockEdge: "bottom", reused: true },
    }));
    await harness.actions.pasteItem(textA.id, false, true);
    expect(order).toEqual(["hide", "pasteItem"]);
    expect(bridge.hideShelfWindow).toHaveBeenLastCalledWith({ showSeq: 42, restorePreviousWindow: true, requestId: expect.any(String) });

    order.length = 0;
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 43, dockEdge: "bottom", reused: true },
    }));
    await harness.actions.handleEffect({ type: "paste", itemIds: [textA.id, textB.id], plainText: false });
    expect(order).toEqual(["hide", "pasteContent"]);
    expect(bridge.hideShelfWindow).toHaveBeenLastCalledWith({ showSeq: 43, restorePreviousWindow: true, requestId: expect.any(String) });
    expect(bridge.pasteContent).toHaveBeenCalledWith(expect.any(Object), 43);

    // Post-hide pasteContent failure must not set selectionPasteNotice.
    bridge.pasteContent.mockResolvedValueOnce(undefined as never);
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 44 } }));
    await harness.actions.handleEffect({ type: "paste", itemIds: [textA.id, textB.id], plainText: false });
    expect(harness.actions.selectionPasteNotice.value).toBeUndefined();

    // Preview panel also closes AFTER pasteItem.
    harness.app.unmount();
    const panelOrder: string[] = [];
    const panelMock = createBridgeMock({
      pasteItem: vi.fn(async () => { panelOrder.push("pasteItem"); return { status: "pasted" as const }; }),
    });
    const panelEnv = installMockBrowser(`?panel=preview&itemId=${encodeURIComponent(panelMock.items[0]!.id)}`, panelMock.bridge);
    panelEnv.closeSpy.mockImplementation(() => { panelOrder.push("close"); });
    const panelHarness = mountHarness();
    await flushMacrotask();
    await panelHarness.actions.pasteItem(panelMock.items[0]!.id, false, true);
    expect(panelMock.bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(panelOrder).toEqual(["pasteItem", "close"]);
  });

  it("preserves shelfHasFocused across show races, locks hidden transitions, resets shelfDrag, and awaits async filter-reset before focusing", async () => {
    const resetPageD = createDeferred<{ items: typeof historyFixture; total: number }>();
    let pageCalls = 0;
    const { bridge, items } = createBridgeMock({
      searchHistoryPage: vi.fn(() => {
        pageCalls += 1;
        return pageCalls === 1
          ? Promise.resolve({ items, total: items.length })
          : resetPageD.promise;
      }),
    });
    const env = installMockBrowser("?shelf=1&dock=bottom", bridge, false);
    const focusListCard = vi.fn();
    const scrollTimelineToStart = vi.fn();
    const harness = mountHarness({ focusListCard, scrollTimelineToStart });
    await flushMacrotask();

    // Hidden prewarm starts with transition lock enabled.
    expect(env.documentElement.dataset.pbShelfHidden).toBe("true");

    // Focus arrives before shelf-shown; even if document.hasFocus() transiently returns false during shelf-shown, shelfHasFocused stays true.
    env.setFocused(true);
    env.target.dispatchEvent(new Event("focus"));
    env.setFocused(false);
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 7, dockEdge: "right", reused: true },
    }));
    expect(harness.context.interaction.shelfHasFocused).toBe(true);
    expect(harness.context.interaction.activeShowSeq).toBe(7);
    expect(harness.history.state.dockEdge).toBe("right");
    // Transition lock stays until the next rAF after reveal.
    expect(env.documentElement.dataset.pbShelfHidden).toBe("true");
    env.flushRaf();
    expect(env.documentElement.dataset.pbShelfHidden).toBeUndefined();

    // Simulate active HTML drag + filtered query + notice before shelf-hidden.
    const fakeElement = { closest: () => ({}) };
    vi.stubGlobal("Element", class FakeElement {});
    Object.setPrototypeOf(fakeElement, (globalThis as unknown as { Element: { prototype: object } }).Element.prototype);
    const dragEvent = new Event("dragstart");
    Object.defineProperty(dragEvent, "target", { value: fakeElement, configurable: true });
    env.target.dispatchEvent(dragEvent);
    expect(harness.context.shelfDrag.active).toBe(true);
    harness.history.activePinboardId.value = "pinboard-work";
    harness.history.updateQuery("invoice");
    harness.actions.selectionPasteNotice.value = { kind: "mixed", itemIds: [items[0]!.id] };

    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    expect(env.documentElement.dataset.pbShelfHidden).toBe("true");
    expect(harness.context.shelfDrag.active).toBe(false);
    expect(harness.context.interaction.shelfHasFocused).toBe(false);
    expect(harness.actions.selectionPasteNotice.value).toBeUndefined();
    expect(scrollTimelineToStart).toHaveBeenCalledTimes(1);
    expect(harness.history.query.value).toBe("");
    expect(harness.history.activePinboardId.value).toBeUndefined();
    expect(harness.history.queryPending.value).toBe(true);
    expect(harness.history.visibleItems.value).toEqual([]);

    // Reopen while filter-reset search is still pending -> focuses only after whenSearchIdle() settles.
    focusListCard.mockClear();
    env.setFocused(true);
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 8, reused: true } }));
    expect(focusListCard).not.toHaveBeenCalled();

    resetPageD.resolve({ items, total: items.length });
    await flushMacrotask();
    expect(harness.history.queryPending.value).toBe(false);
    expect(focusListCard).toHaveBeenCalledWith(items[0]!.id);
  });

  it("seeds uiVersion synchronously from ?ui=, guards initializeShelf against stale overwrites, and handles live privacy/pinboard events", async () => {
    const prefsD = createDeferred<typeof defaultWindowPreferences>();
    const privacyD = createDeferred<typeof defaultPrivacySettings>();
    const ordersD = createDeferred<Record<string, string[]>>();
    const stackD = createDeferred<{ direction: "forward"; itemIds: string[] }>();
    const pinboardsD = createDeferred<unknown[]>();

    let prefsCall = 0;
    let privacyCall = 0;
    let ordersCall = 0;
    let pinboardsCall = 0;

    const livePrefs = { ...structuredClone(defaultWindowPreferences), uiVersion: "modern" as const, multiPasteMode: "queue" as const };
    const livePrivacy = { ...structuredClone(defaultPrivacySettings), pause: { paused: true } };
    const liveOrders = { all: ["live-order-1"] };
    const livePinboards = [structuredClone(pinboardFixture[0]!)];

    const { bridge, items } = createBridgeMock({
      getWindowPreferences: vi.fn(() => (++prefsCall === 1 ? prefsD.promise : Promise.resolve(livePrefs))),
      getPrivacySettings: vi.fn(() => (++privacyCall === 1 ? privacyD.promise : Promise.resolve(livePrivacy))),
      getListOrders: vi.fn(() => (++ordersCall === 1 ? ordersD.promise : Promise.resolve(liveOrders))),
      getPasteStack: vi.fn(() => stackD.promise),
      listPinboards: vi.fn(() => (++pinboardsCall === 1 ? pinboardsD.promise : Promise.resolve(livePinboards))),
    });
    const env = installMockBrowser("?shelf=1&dock=bottom&ui=classic", bridge, true);
    const harness = mountHarness();

    // Synchronous ?ui=classic initialization before async RPCs resolve.
    expect(harness.settings.windowPreferences.value.uiVersion).toBe("classic");
    expect(env.documentElement.dataset.pbUiVersion).toBe("classic");

    await vi.waitFor(() => { expect(bridge.getWindowPreferences).toHaveBeenCalledTimes(1); });

    // Live IPC events arrive while initial Promise.all() RPCs are still pending.
    env.target.dispatchEvent(new Event("pasteboard-pro:window-preferences-changed"));
    env.target.dispatchEvent(new Event("pasteboard-pro:privacy-settings-changed"));
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed", { detail: ["rec-1"] }));
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:paste-stack-changed", {
      detail: { direction: "reverse", itemIds: [items[1]!.id] },
    }));
    env.target.dispatchEvent(new Event("pasteboard-pro:pinboards-changed"));
    await flushMacrotask();

    // Now resolve the slower initial RPCs with stale values.
    prefsD.resolve({ ...structuredClone(defaultWindowPreferences), uiVersion: "classic", multiPasteMode: "batch" });
    privacyD.resolve({ ...structuredClone(defaultPrivacySettings), pause: { paused: false } });
    ordersD.resolve({ all: ["stale-order"] });
    stackD.resolve({ direction: "forward", itemIds: [items[0]!.id] });
    pinboardsD.resolve([]);
    await flushMacrotask();

    // Live state must NEVER be clobbered by slower initial responses.
    expect(harness.settings.windowPreferences.value.multiPasteMode).toBe("queue");
    expect(harness.settings.windowPreferences.value.uiVersion).toBe("modern");
    expect(harness.paused.value).toBe(true);
    expect(harness.history.listOrders.value).toEqual(liveOrders);
    expect(harness.history.state.pasteStack).toEqual({ direction: "reverse", itemIds: [items[1]!.id] });
    expect(harness.history.pinboards.value.map((p) => p.id)).toEqual([livePinboards[0]!.id]);

    // Empty history-changed broadcast is ignored, and unmount removes privacy/pinboard listeners.
    const orderCallsBeforeEmpty = bridge.getListOrders.mock.calls.length;
    env.target.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed", { detail: [] }));
    await flushMacrotask();
    expect(bridge.getListOrders).toHaveBeenCalledTimes(orderCallsBeforeEmpty);

    harness.app.unmount();
    const privacyCallsBeforeUnmount = bridge.getPrivacySettings.mock.calls.length;
    const pinboardCallsBeforeUnmount = bridge.listPinboards.mock.calls.length;
    env.target.dispatchEvent(new Event("pasteboard-pro:privacy-settings-changed"));
    env.target.dispatchEvent(new Event("pasteboard-pro:pinboards-changed"));
    await flushMacrotask();
    expect(bridge.getPrivacySettings).toHaveBeenCalledTimes(privacyCallsBeforeUnmount);
    expect(bridge.listPinboards).toHaveBeenCalledTimes(pinboardCallsBeforeUnmount);
  });
});
