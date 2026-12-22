import { createRenderer, defineComponent, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { requestShelfHide } from "../preload/shelf-hide-rpc";
import { HIDE_SHELF_ACK_CHANNEL } from "../preload/window-channels";
import { createApplicationWindowContext } from "../src/application-window-context";
import { createRevealHistoryBarrier } from "../src/shelf-reveal-history";
import { useApplicationActions } from "../src/use-application-actions";
import { createApplicationKeyboardHandler } from "../src/use-application-keyboard";
import { useApplicationHistory } from "../src/use-application-history";
import { useApplicationLifecycle } from "../src/use-application-lifecycle";
import type { ApplicationSettings } from "../src/use-application-settings";

const a = historyFixture.find((item) => item.kind === "text")!;
const b = { ...a, id: "session-text-b" };
const ids = [a.id, b.id];
const batch = { type: "paste", itemIds: ids, plainText: false } as const;

function setup() {
  const sendToParent = vi.fn();
  const events = new EventTarget();
  const bridge = {
    getHostCompatibility: () => ({ supported: true }),
    getPlatformCapabilities: () => ({ platform: "darwin" }),
    searchHistoryPage: vi.fn(async () => ({ items: [a, b], total: 2 })),
    getListOrders: vi.fn(async () => ({})),
    getHistoryItem: vi.fn(async (id: string) => id === a.id ? a : b),
    hideShelfWindow: vi.fn((options) => requestShelfHide({ sendToParent } as never, options)),
    pasteItem: vi.fn(async () => ({ status: "pasted" })),
    pasteContent: vi.fn(async () => ({ status: "pasted" })),
    savePasteStack: vi.fn(async (state) => state),
  };
  vi.stubGlobal("window", Object.assign(events, { location: { search: "?shelf=1" }, pasteboardPro: bridge }));
  vi.stubGlobal("document", { hasFocus: () => true });
  const context = createApplicationWindowContext();
  const status = ref("");
  const history = useApplicationHistory(context, status, async () => {});
  history.state.replaceResolvedItems([a, b]);
  history.state.selectFirst(ids);
  const settings = {
    windowPreferences: ref(defaultWindowPreferences), settingsSaving: ref(false), settingsOpen: ref(false),
  } as ApplicationSettings;
  const actions = useApplicationActions(context, history, settings, status);
  context.interaction.activeShowSeq = 1;
  function reopen(): void {
    context.advanceSession();
    context.interaction.activeShowSeq = 2;
    context.interaction.shelfHidden = false;
  }
  function ack(hidden: boolean): void {
    const requestId = sendToParent.mock.calls[0]![1].requestId;
    events.dispatchEvent(new CustomEvent(HIDE_SHELF_ACK_CHANNEL, { detail: { requestId, hidden } }));
  }
  return { bridge, context, actions, history, reopen, ack, status, sendToParent, settings };
}

function setupKeyboard() {
  for (const name of ["Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement"]) {
    vi.stubGlobal(name, class {});
  }
  const harness = setup();
  const { context, history, settings, actions, status } = harness;
  const focus = vi.fn();
  const keydown = createApplicationKeyboardHandler(context, history, settings, actions, async () => {}, focus);
  const press = (key: string) => keydown({ key, metaKey: key === "1", preventDefault: vi.fn() } as unknown as KeyboardEvent);
  const waitForHistory = () => createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, focus, {
    loadHistory: history.refreshHistoryWithOrders,
    reportFailure: () => { status.value = "refresh failed"; },
  });
  return { ...harness, keydown, press, focus, waitForHistory };
}

/** Drive real shown/hidden listeners while reusing the keyboard and paste harness.
 * @example await mountLifecycle(setupKeyboard())
 */
async function mountLifecycle(harness: ReturnType<typeof setupKeyboard>): Promise<void> {
  const { bridge, context, history, settings, actions, status, keydown } = harness;
  Object.assign(document, { documentElement: { dataset: {} }, hasFocus: () => false });
  Object.assign(bridge, {
    getWindowPreferences: vi.fn(), getPrivacySettings: vi.fn(), getPasteStack: vi.fn(), listPinboards: vi.fn(),
  });
  Object.assign(settings, { colorScheme: new EventTarget() });
  vi.spyOn(history, "loadDevelopmentFixtures").mockResolvedValue(undefined);
  const ready = new Promise<void>((resolve) => {
    window.addEventListener("pasteboard-pro:window-ready", () => resolve(), { once: true });
  });
  const renderer = createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp: () => {}, insert: () => {}, remove: () => {},
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    setText: () => {}, setElementText: () => {}, parentNode: () => null, nextSibling: () => null,
  });
  const app = renderer.createApp(defineComponent({
    setup() {
      useApplicationLifecycle(context, history, settings, actions, {
        status, paused: ref(false), startupError: ref<string>(), onKeydown: keydown, openWhatsNew: vi.fn(),
      });
      return () => null;
    },
  }));
  app.mount({});
  mounted = app;
  await ready;
  expect(document.documentElement.dataset.pasteboardReady).toBe("ok");
  bridge.getListOrders.mockClear();
  bridge.searchHistoryPage.mockClear();
}

let mounted: { unmount(): void } | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("history readiness and navigation ownership", () => {
  it.each(["failed", "cancelled"])("actively recovers a %s reveal without another pending broadcast", async (scenario) => {
    const harness = setupKeyboard();
    const { context, history, actions, press, bridge } = harness;
    await mountLifecycle(harness);
    vi.useFakeTimers();
    let resolveOld!: (orders: { all: string[] }) => void;
    if (scenario === "failed") {
      bridge.searchHistoryPage.mockRejectedValueOnce(new Error("offline"));
    } else {
      bridge.getListOrders.mockReturnValueOnce(new Promise((done) => { resolveOld = done; }));
    }
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 1, hasPendingHistory: true },
    }));
    await vi.advanceTimersByTimeAsync(250);
    expect(context.interaction.historyFresh).toBe(false);
    expect(Boolean(context.interaction.pendingHistory)).toBe(scenario === "cancelled");
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden", { detail: { showSeq: 1 } }));

    const orders = { all: [b.id] };
    const page = { items: [b], total: 1 };
    let resolveOrders!: (value: typeof orders) => void;
    let resolvePage!: (value: typeof page) => void;
    bridge.searchHistoryPage.mockClear();
    bridge.getListOrders.mockReturnValueOnce(new Promise((done) => { resolveOrders = done; }));
    bridge.searchHistoryPage.mockReturnValueOnce(new Promise((done) => { resolvePage = done; }));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 2 } }));
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.state.selection.selected).toEqual([]);
    const queued = Promise.all([press("Enter"), press("1"), actions.pasteItem(a.id)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.getListOrders).toHaveBeenCalledTimes(2);
    expect(bridge.searchHistoryPage).not.toHaveBeenCalled();
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    resolveOrders(orders);
    await vi.advanceTimersByTimeAsync(250);
    await queued;
    expect(bridge.getListOrders).toHaveBeenCalledTimes(2);
    expect(bridge.searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderedIds: orders.all }));
    expect(context.interaction.historyFresh).toBe(false);
    await Promise.all([press("Enter"), press("1"), actions.pasteItem(a.id)]);
    expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(bridge.pasteItem).not.toHaveBeenCalled();

    resolvePage(page);
    await vi.advanceTimersByTimeAsync(0);
    if (scenario === "cancelled") {
      resolveOld({ all: [a.id] });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(context.interaction.historyFresh).toBe(true);
    expect(history.listOrders.value).toEqual(orders);
    expect(bridge.searchHistoryPage).toHaveBeenCalledOnce();
    expect(history.visibleItems.value).toEqual([b]);
    expect(history.state.selection.focus).toBe(b.id);
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    await actions.pasteItem(b.id, false, false);
    expect(bridge.pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 2);
  });

  it("recovers a failed hidden history change on reopen without a pending broadcast", async () => {
    const harness = setupKeyboard();
    const { context, bridge, actions } = harness;
    await mountLifecycle(harness);
    vi.useFakeTimers();
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden", { detail: { showSeq: 1 } }));
    bridge.searchHistoryPage.mockRejectedValueOnce(new Error("offline"));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.pendingHistory).toBeUndefined();
    expect(context.interaction.historyFresh).toBe(false);

    let finish!: () => void;
    bridge.searchHistoryPage.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ items: [b], total: 1 });
    }));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 2 } }));
    const paste = actions.pasteItem(a.id, false, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.searchHistoryPage).toHaveBeenCalledTimes(2);
    expect(context.interaction.historyFresh).toBe(false);
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    finish();
    await paste;
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(bridge.pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 2);
  });

  it("does not let an old hidden refresh relock a recovered reveal", async () => {
    const harness = setupKeyboard();
    const { context, bridge } = harness;
    await mountLifecycle(harness);
    vi.useFakeTimers();
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden", { detail: { showSeq: 1 } }));
    let finishOld!: (orders: object) => void;
    bridge.getListOrders.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed"));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", {
      detail: { showSeq: 2, hasPendingHistory: true },
    }));
    await vi.advanceTimersByTimeAsync(250);
    expect(context.interaction.historyFresh).toBe(true);
    finishOld({ all: ids });
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(true);
    expect(bridge.searchHistoryPage).toHaveBeenCalledOnce();
  });

  it("keeps paste locked when a pinboard switch supersedes fallback orders", async () => {
    vi.useFakeTimers();
    const { context, history, bridge, focus } = setupKeyboard();
    let finishA!: (orders: object) => void;
    let finishB!: (orders: object) => void;
    bridge.getListOrders.mockReturnValueOnce(new Promise((resolve) => { finishA = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishB = resolve; }));
    const refresh = vi.fn(history.refreshHistoryWithOrders);
    const barrier = createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, focus, {
      immediate: true, loadHistory: refresh, reportFailure: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(0);
    history.selectPinboard("b");
    finishA({ all: ids });
    await expect(refresh.mock.results[0]!.value).resolves.toBe(false);
    await expect(barrier.ready).resolves.toBe(false);
    expect(context.interaction.historyFresh).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(bridge.searchHistoryPage).not.toHaveBeenCalled();
    finishB({ "pinboard:b": [b.id] });
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.searchHistoryPage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ pinboardId: "b", orderedIds: [b.id] }),
    );
  });

  it("waits for the timeout order read before requesting the ordered page", async () => {
    vi.useFakeTimers();
    const { bridge, history, waitForHistory } = setupKeyboard();
    const orders = { all: [b.id, a.id] };
    let resolve!: (value: typeof orders) => void;
    bridge.getListOrders.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    bridge.searchHistoryPage.mockImplementationOnce(async () => {
      expect(history.listOrders.value).toEqual(orders);
      return { items: [b, a], total: 2 };
    });
    const barrier = waitForHistory();
    await vi.advanceTimersByTimeAsync(249);
    expect(bridge.getListOrders).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(barrier.ready).resolves.toBe(false);
    expect(bridge.getListOrders).toHaveBeenCalledOnce();
    expect(bridge.searchHistoryPage).not.toHaveBeenCalled();
    resolve(orders);
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderedIds: orders.all }));
    expect(history.visibleItems.value).toEqual([b, a]);
  });

  it("ignores an order read superseded by a local reorder", async () => {
    const { bridge, history } = setup();
    window.setTimeout = globalThis.setTimeout.bind(globalThis) as typeof window.setTimeout;
    let resolve!: (value: { all: string[] }) => void;
    bridge.getListOrders.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const refresh = history.refreshHistoryWithOrders();
    await history.reorderVisibleItems({ sourceIds: [b.id], targetId: a.id, position: "before" });
    resolve({ all: ids });
    await refresh;
    expect(history.listOrders.value).toEqual({ all: [b.id, a.id] });
  });

  it("reports synchronous recovery failures and keeps paste locked", async () => {
    const { context, history } = setup();
    const reportFailure = vi.fn();
    const barrier = createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, vi.fn(), {
      immediate: true, loadHistory: () => { throw new Error("offline"); }, reportFailure,
    });
    await expect(barrier.ready).resolves.toBe(false);
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(context.interaction.historyFresh).toBe(false);
  });
  it.each(["success", "failure", "reopen"])("blocks stale Enter, Cmd+1 and direct paste through timeout: %s", async (scenario) => {
    vi.useFakeTimers();
    const { bridge, context, history, actions, press, focus, waitForHistory, status, reopen } = setupKeyboard();
    const page = { items: [b], total: 1 };
    let resolve!: (result: typeof page) => void;
    let reject!: (error: Error) => void;
    bridge.searchHistoryPage.mockReturnValueOnce(new Promise((done, fail) => { resolve = done; reject = fail; }));
    const tryPaste = () => Promise.all([press("Enter"), press("1"), actions.pasteItem(a.id)]);
    const assertBlocked = () => {
      expect(context.interaction.historyFresh).toBe(false);
      expect(bridge.getHistoryItem).not.toHaveBeenCalled();
      expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
      expect(bridge.pasteItem).not.toHaveBeenCalled();
    };
    expect(context.interaction.historyFresh).toBe(true);
    waitForHistory();
    const early = tryPaste();
    await vi.advanceTimersByTimeAsync(249);
    expect(bridge.searchHistoryPage).not.toHaveBeenCalled();
    assertBlocked();
    await vi.advanceTimersByTimeAsync(1);
    await early;
    expect(bridge.searchHistoryPage).toHaveBeenCalledOnce();
    await tryPaste();
    assertBlocked();
    if (scenario === "reopen") {
      reopen();
      history.state.replaceResolvedItems([a]);
      status.value = "new session";
      resolve(page);
      await vi.advanceTimersByTimeAsync(0);
      expect(focus).not.toHaveBeenCalled();
      expect(status.value).toBe("new session");
      expect(history.visibleItems.value).toEqual([a]);
      return;
    }
    if (scenario === "failure") {
      reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
      expect(status.value).toBe("refresh failed");
      expect(context.interaction.pendingHistory).toBeUndefined();
      await tryPaste();
      assertBlocked();
      await history.onHistoryChanged();
    } else {
      resolve(page);
      await vi.advanceTimersByTimeAsync(0);
      expect(focus).toHaveBeenCalledOnce();
    }
    expect(context.interaction.historyFresh).toBe(true);
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    await actions.pasteItem(b.id, false, false);
    expect(bridge.pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("abandons paginated arrow navigation before it can move focus or clear a reopened queue", async () => {
    const { history, press, focus, bridge, reopen } = setupKeyboard();
    const { state } = history;
    state.replaceSelection(b.id);
    history.hasMoreHistory.value = true;
    let done!: () => void;
    const load = vi.spyOn(history, "loadMoreForNavigation").mockReturnValue(new Promise<void>(resolve => { done = resolve; }));
    const navigation = press("ArrowRight");
    expect(load).toHaveBeenCalledOnce();
    reopen();
    state.replaceSelection(a.id);
    state.dispatchPasteStack({ type: "replace", itemIds: ids });
    done();
    await navigation;
    expect(state.selection.focus).toBe(a.id);
    expect(state.pasteStack.itemIds).toEqual(ids);
    expect(bridge.savePasteStack).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
});

describe("paste session ownership", () => {
  it.each([[a.id], ids].map((itemIds) => ({ itemIds })))("abandons $itemIds if reopened during lookup", async ({ itemIds }) => {
    const { bridge, actions, reopen } = setup();
    const paste = actions.handleEffect({ ...batch, itemIds });
    expect(bridge.getHistoryItem).toHaveBeenCalled();
    reopen();
    await paste;
    expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    expect(bridge.pasteContent).not.toHaveBeenCalled();
  });

  it.each(["reopen", "external hide", "dismiss", "rejection", "timeout", "success"])("guards single and batch paste during ACK: %s", async (scenario) => {
    vi.useFakeTimers();
    for (const combined of [false, true]) {
      const { bridge, context, actions, reopen, ack } = setup();
      const paste = combined ? actions.handleEffect(batch) : actions.pasteItem(a.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.hideShelfWindow).toHaveBeenCalledExactlyOnceWith({ showSeq: 1, restorePreviousWindow: true, requestId: expect.any(String) });
      expect(bridge.pasteItem).not.toHaveBeenCalled();
      expect(bridge.pasteContent).not.toHaveBeenCalled();
      if (scenario === "reopen") reopen();
      if (scenario === "external hide") context.advanceSession();
      if (scenario === "dismiss") void context.dismissShelf();
      if (scenario !== "timeout") ack(scenario !== "rejection");
      await vi.advanceTimersByTimeAsync(250);
      await paste;
      const success = scenario === "success";
      expect(bridge.pasteItem).toHaveBeenCalledTimes(success && !combined ? 1 : 0);
      expect(bridge.pasteContent).toHaveBeenCalledTimes(success && combined ? 1 : 0);
      if (scenario === "reopen") expect(context.interaction.shelfHidden).toBe(false);
    }
  });

  it.each(["own", "external", "unmatched"])("correlates %s hide before shown and before ACK", async (kind) => {
    const { actions, context, bridge, sendToParent, ack } = setup();
    context.interaction.activeShowSeq = undefined;
    const paste = actions.pasteItem(a.id);
    const requestId = sendToParent.mock.calls[0]![1].requestId;
    expect(requestId).toEqual(expect.any(String));
    expect(bridge.hideShelfWindow.mock.calls[0]![0].requestId).toBe(requestId);
    if (kind === "external") context.advanceSession();
    else context.advanceSession(undefined, kind === "own" ? requestId : "other");
    ack(true);
    await paste;
    expect(bridge.pasteItem).toHaveBeenCalledTimes(kind === "own" ? 1 : 0);
  });

  it("silently skips both cancelled preload results on a paste-first host", async () => {
    const { actions, context, bridge, status } = setup();
    context.interaction.supportsWarmHide = false;
    const close = vi.fn();
    window.close = close;
    status.value = "unchanged";
    bridge.pasteItem.mockResolvedValueOnce({ status: "cancelled" });
    bridge.pasteContent.mockResolvedValueOnce({ status: "cancelled" });
    await actions.pasteItem(a.id);
    await actions.handleEffect(batch);
    expect(bridge.pasteItem).toHaveBeenCalledWith(a.id, false, 1);
    expect(bridge.pasteContent).toHaveBeenCalledWith(expect.any(Object), 1);
    expect(status.value).toBe("unchanged");
    expect(close).not.toHaveBeenCalled();
    expect(actions.selectionPasteNotice.value).toBeUndefined();
  });

  it("invalidates an outstanding lookup when a concurrent direct paste starts dismissing", async () => {
    const { bridge, actions, ack } = setup();
    const lookup = actions.handleEffect(batch);
    const direct = actions.pasteItem(a.id);
    ack(true);
    await Promise.all([lookup, direct]);
    expect(bridge.hideShelfWindow).toHaveBeenCalledOnce();
    expect(bridge.pasteContent).not.toHaveBeenCalled();
    expect(bridge.pasteItem).toHaveBeenCalledOnce();
  });

  it.each(["queue", "clear"])("does not dismiss a new open after stack %s persistence", async (operation) => {
    const { history, actions, bridge, reopen } = setup();
    history.state.dispatchPasteStack({ type: "replace", itemIds: ids });
    const action = operation === "queue" ? actions.startSelectionQueue(ids)
      : actions.handleEffect({ type: "quick-paste", itemId: a.id, plainText: false });
    await Promise.resolve();
    expect(bridge.savePasteStack).toHaveBeenCalled();
    reopen();
    await action;
    expect(bridge.hideShelfWindow).not.toHaveBeenCalled();
    expect(bridge.pasteItem).not.toHaveBeenCalled();
  });

  it("restores previous app focus when starting a confirmed queue", async () => {
    const { actions, bridge, ack } = setup();
    await actions.startSelectionQueue(ids);
    expect(bridge.hideShelfWindow).toHaveBeenCalledExactlyOnceWith({ showSeq: 1, restorePreviousWindow: true });
    ack(true);
  });

  it.each(["timeout", "hidden", "dismiss"])("cancels paste waiting for history on %s", async (reason) => {
    vi.useFakeTimers();
    const { actions, history, bridge, context, ack } = setup();
    const focus = vi.fn();
    createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, focus);
    const paste = actions.pasteItem(a.id);
    if (reason === "hidden") context.advanceSession();
    if (reason === "dismiss") {
      void context.dismissShelf();
      ack(true);
    }
    await vi.advanceTimersByTimeAsync(250);
    await paste;
    expect(context.interaction.pendingHistory).toBeUndefined();
    expect(focus).not.toHaveBeenCalled();
    expect(bridge.pasteItem).not.toHaveBeenCalled();
    expect(bridge.hideShelfWindow).toHaveBeenCalledTimes(reason === "dismiss" ? 1 : 0);
  });
});
