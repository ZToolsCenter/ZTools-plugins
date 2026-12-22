import { defineComponent, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyFixture, pinboardFixture } from "@pasteboard-pro/contract-fixtures";
import type { HistoryPage, HistoryRequest } from "../preload/history-page";
import type { ListOrders } from "../preload/list-order-store";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { createApplicationWindowContext, type ApplicationWindowContext } from "../src/application-window-context";
import { SEARCH_INPUT_DELAY_MS } from "../src/search-input-scheduler";
import { useApplicationActions, type ApplicationActions } from "../src/use-application-actions";
import { useApplicationHistory, type ApplicationHistory } from "../src/use-application-history";
import { useApplicationLifecycle } from "../src/use-application-lifecycle";
import type { ApplicationSettings } from "../src/use-application-settings";
import { createDomEnvironment } from "./shelf-reuse-sfc-harness";

/** Control the order in which the bridge replies to overlapping refreshes.
 * @example const page = deferred<HistoryPage>(); page.resolve({ items: [], total: 0 })
 */
function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(reason?: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });

  return { promise, resolve, reject };
}

describe("shelf history freshness", () => {
  const a = historyFixture.find((item) => item.kind === "text")!;
  const b = { ...a, id: "other-item", pinboardId: "b" };
  const c = { ...a, id: "third-item" };
  const getListOrders = vi.fn(async (): Promise<ListOrders> => ({}));
  const reorderHistory = vi.fn(async (): Promise<ListOrders> => ({}));
  const searchHistoryPage = vi.fn(async (_request?: HistoryRequest): Promise<HistoryPage> => ({ items: [a], total: 1 }));
  const pasteItem = vi.fn(async () => ({ status: "pasted" }));
  const listPinboards = vi.fn(async () => undefined as unknown[] | undefined);
  const deletePinboard = vi.fn(async (id: string) => ({ id, unassignedItems: 0 }));
  const focus = vi.fn();
  let context: ApplicationWindowContext;
  let history: ApplicationHistory;
  let actions: ApplicationActions;
  let app: { unmount(): void };

  beforeEach(async () => {
    const { doc, mount } = createDomEnvironment({
      getListOrders, reorderHistory, searchHistoryPage, pasteItem, listPinboards, deletePinboard,
      getHostCompatibility: () => ({ supported: true }),
      getWindowPreferences: vi.fn(), getPrivacySettings: vi.fn(), getPasteStack: vi.fn(),
    });
    const status = ref("");
    const settings = {
      windowPreferences: ref(defaultWindowPreferences), settingsSaving: ref(false), colorScheme: new EventTarget(),
    } as ApplicationSettings;

    doc.hasFocus = () => false;
    context = createApplicationWindowContext();
    history = useApplicationHistory(context, status, async () => {});
    actions = useApplicationActions(context, history, settings, status);
    vi.spyOn(history, "loadDevelopmentFixtures").mockResolvedValue(undefined);

    const ready = new Promise<void>((resolve) => {
      window.addEventListener("pasteboard-pro:window-ready", () => resolve(), { once: true });
    });

    app = mount(defineComponent({
      setup() {
        useApplicationLifecycle(context, history, settings, actions, {
          status, paused: ref(false), startupError: ref<string>(), onKeydown: vi.fn(),
          openWhatsNew: vi.fn(), focusListCard: focus,
        });
        return () => null;
      },
    })).app;
    await ready;
    expect(doc.documentElement.dataset.pasteboardReady).toBe("ok");
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    app.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a failed hidden refresh locked when an older page arrives, then recovers on show", async () => {
    const old = deferred<HistoryPage>();
    const recovery = deferred<HistoryPage>();

    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden", { detail: { showSeq: 1 } }));
    searchHistoryPage.mockReturnValueOnce(old.promise);
    window.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledOnce();

    getListOrders.mockRejectedValueOnce(new Error("offline"));
    window.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);
    old.resolve({ items: [a], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);

    searchHistoryPage.mockReturnValueOnce(recovery.promise);
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 2 } }));
    const queued = actions.pasteItem(a.id, false, false);

    await vi.advanceTimersByTimeAsync(0);
    expect(getListOrders).toHaveBeenCalledTimes(3);
    expect(searchHistoryPage).toHaveBeenCalledTimes(2);
    expect(context.interaction.historyFresh).toBe(false);
    expect(pasteItem).not.toHaveBeenCalled();

    recovery.resolve({ items: [b], total: 1 });
    await queued;
    expect(context.interaction.historyFresh).toBe(true);
    expect(pasteItem).not.toHaveBeenCalled();
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 2);
  });

  it.each(["event", "reveal"])("ignores an obsolete %s failure during a newer direct load", async (source) => {
    let rejectOrders!: (error: Error) => void;
    const oldOrders = new Promise<ListOrders>((_, reject) => { rejectOrders = reject; });
    const page = deferred<HistoryPage>();

    getListOrders.mockReturnValueOnce(oldOrders);
    context.interaction.historyFresh = false;
    const event = source === "event" ? "pasteboard-pro:history-changed" : "pasteboard-pro:shelf-shown";

    window.dispatchEvent(new CustomEvent(event));
    await vi.advanceTimersByTimeAsync(0);
    expect(getListOrders).toHaveBeenCalledOnce();
    searchHistoryPage.mockReturnValueOnce(page.promise);
    const newer = history.loadHistory();

    rejectOrders(new Error("obsolete"));
    await vi.advanceTimersByTimeAsync(0);
    page.resolve({ items: [b], total: 1 });
    await newer;
    expect(context.interaction.historyFresh).toBe(true);
    expect(history.visibleItems.value).toEqual([b]);
  });

  it("rejects a reveal page when a pinboard switch is still reading its orders", async () => {
    const page = deferred<HistoryPage>();
    const orders = deferred<ListOrders>();
    const pinboardPage = deferred<HistoryPage>();
    const refresh = vi.spyOn(history, "refreshHistoryWithOrders");

    getListOrders.mockResolvedValueOnce({ all: [a.id] }).mockReturnValueOnce(orders.promise);
    searchHistoryPage.mockReturnValueOnce(page.promise).mockReturnValueOnce(pinboardPage.promise);
    context.interaction.historyFresh = false;
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    const barrier = context.interaction.pendingHistory!;

    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderedIds: [a.id] }));
    history.selectPinboard("b");
    expect(context.interaction.pendingHistory).toBeUndefined();
    expect(history.visibleItems.value).toEqual([]);
    expect(history.queryPending.value).toBe(true);
    expect(history.state.selection.selected).toEqual([]);
    expect(getListOrders).toHaveBeenCalledTimes(2);
    page.resolve({ items: [{ ...a, id: "obsolete" }], total: 1 });
    await expect(refresh.mock.results[0]!.value).resolves.toBe(false);
    await expect(barrier.ready).resolves.toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(context.interaction.historyFresh).toBe(false);
    expect(focus).not.toHaveBeenCalled();

    orders.resolve({ "pinboard:b": [b.id] });
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ pinboardId: "b", orderedIds: [b.id] }));
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    pinboardPage.resolve({ items: [b], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.visibleItems.value).toEqual([b]);
    expect(history.queryPending.value).toBe(false);
    expect(history.state.selection.selected).toEqual([b.id]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("keeps stale paste blocked and clears previous selection when the new pinboard page fails", async () => {
    searchHistoryPage.mockRejectedValueOnce(new Error("offline"));
    history.selectPinboard("b");
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.queryPending.value).toBe(true);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledOnce();
    expect(history.queryPending.value).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();
  });

  it("ignores a queued reveal fallback that starts after the pinboard switch", async () => {
    context.interaction.historyFresh = false;
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    searchHistoryPage.mockResolvedValueOnce({ items: [b], total: 1 });
    history.selectPinboard("b");
    await vi.advanceTimersByTimeAsync(250);
    expect(getListOrders).toHaveBeenCalledOnce();
    expect(history.visibleItems.value).toEqual([b]);
    expect(context.interaction.historyFresh).toBe(true);
  });

  it("keeps paste locked when typing invalidates a pinboard switch until a search commits", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    const pinboardPage = deferred<HistoryPage>();
    const failedSearch = deferred<HistoryPage>();
    const succeededSearch = deferred<HistoryPage>();

    searchHistoryPage
      .mockReturnValueOnce(pinboardPage.promise)
      .mockReturnValueOnce(failedSearch.promise)
      .mockReturnValueOnce(succeededSearch.promise);

    history.selectPinboard("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pinboardId: "b", query: "" }));
    expect(context.interaction.historyFresh).toBe(false);

    history.updateQuery("foo");
    pinboardPage.resolve({ items: [b], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.visibleItems.value).toEqual([]);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SEARCH_INPUT_DELAY_MS);
    expect(searchHistoryPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ pinboardId: "b", query: "foo" }));
    failedSearch.reject(new Error("search offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(history.queryPending.value).toBe(false);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    history.updateQuery("fo");
    await vi.advanceTimersByTimeAsync(SEARCH_INPUT_DELAY_MS);
    expect(searchHistoryPage).toHaveBeenNthCalledWith(3, expect.objectContaining({ pinboardId: "b", query: "fo" }));
    succeededSearch.resolve({ items: [b], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.visibleItems.value).toEqual([b]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("relocks freshness when a standalone search fails and unlocks once a cleared search commits", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    searchHistoryPage
      .mockRejectedValueOnce(new Error("search failed"))
      .mockResolvedValueOnce({ items: [a], total: 1 });

    history.updateQuery("broken");
    await vi.advanceTimersByTimeAsync(SEARCH_INPUT_DELAY_MS);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    history.updateQuery("");
    await vi.advanceTimersByTimeAsync(0);
    expect(history.visibleItems.value).toEqual([a]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(a.id, false, 1);
  });

  it("restores freshness when an old pinboard reorder resolves mid-pinboard-switch", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    searchHistoryPage.mockResolvedValueOnce({ items: [a, c], total: 2 });
    await history.loadHistory();
    searchHistoryPage.mockClear();

    const reorderSave = deferred<ListOrders>();
    const stalePinboardPage = deferred<HistoryPage>();
    const freshPinboardPage = deferred<HistoryPage>();
    reorderHistory.mockReturnValueOnce(reorderSave.promise);
    getListOrders.mockResolvedValueOnce({ all: [a.id, c.id], "pinboard:b": [b.id] });
    searchHistoryPage
      .mockReturnValueOnce(stalePinboardPage.promise)
      .mockReturnValueOnce(freshPinboardPage.promise);

    const reorder = history.reorderVisibleItems({ sourceIds: [c.id], targetId: a.id, position: "before" });
    history.selectPinboard("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);
    expect(searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pinboardId: "b", orderedIds: [b.id] }));

    reorderSave.resolve({ all: [c.id, a.id], "pinboard:b": [b.id] });
    await vi.advanceTimersByTimeAsync(0);
    stalePinboardPage.resolve({ items: [{ ...b, id: "stale-b" }], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();
    expect(searchHistoryPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ pinboardId: "b", orderedIds: [b.id] }));

    freshPinboardPage.resolve({ items: [b], total: 1 });
    await reorder;
    expect(history.listOrders.value).toEqual({ all: [c.id, a.id], "pinboard:b": [b.id] });
    expect(history.visibleItems.value).toEqual([b]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("restores freshness when an old reorder resolves before the new pinboard order read finishes", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    searchHistoryPage.mockResolvedValueOnce({ items: [a, c], total: 2 });
    await history.loadHistory();
    searchHistoryPage.mockClear();

    const reorderSave = deferred<ListOrders>();
    const slowPinboardOrders = deferred<ListOrders>();
    const pinboardPage = deferred<HistoryPage>();
    reorderHistory.mockReturnValueOnce(reorderSave.promise);
    getListOrders.mockReturnValueOnce(slowPinboardOrders.promise);
    searchHistoryPage.mockReturnValueOnce(pinboardPage.promise);

    const reorder = history.reorderVisibleItems({ sourceIds: [c.id], targetId: a.id, position: "before" });
    history.selectPinboard("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);
    expect(searchHistoryPage).not.toHaveBeenCalled();

    reorderSave.resolve({ all: [c.id, a.id], "pinboard:b": [b.id] });
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pinboardId: "b", orderedIds: [b.id] }));

    pinboardPage.resolve({ items: [b], total: 1 });
    await reorder;
    slowPinboardOrders.resolve({ all: [a.id, c.id], "pinboard:b": [b.id] });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.listOrders.value).toEqual({ all: [c.id, a.id], "pinboard:b": [b.id] });
    expect(history.visibleItems.value).toEqual([b]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("does not abort or clobber a new pinboard refresh when an old reorder save fails", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    searchHistoryPage.mockResolvedValueOnce({ items: [a, c], total: 2 });
    await history.loadHistory();
    searchHistoryPage.mockClear();

    const reorderSave = deferred<ListOrders>();
    const pinboardPage = deferred<HistoryPage>();
    reorderHistory.mockReturnValueOnce(reorderSave.promise);
    getListOrders.mockResolvedValueOnce({ all: [a.id, c.id], "pinboard:b": [b.id] });
    searchHistoryPage.mockReturnValueOnce(pinboardPage.promise);

    const reorder = history.reorderVisibleItems({ sourceIds: [c.id], targetId: a.id, position: "before" });
    history.selectPinboard("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(context.interaction.historyFresh).toBe(false);

    reorderSave.reject(new Error("save failed"));
    await reorder;
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    pinboardPage.resolve({ items: [b], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.listOrders.value).toEqual({ all: [a.id, c.id], "pinboard:b": [b.id] });
    expect(history.visibleItems.value).toEqual([b]);
    expect(context.interaction.historyFresh).toBe(true);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(b.id, false, 1);
  });

  it("invalidates active-pinboard delete refresh against concurrent history-changed, keeps locked on failure, and recovers on commit", async () => {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-shown", { detail: { showSeq: 1 } }));
    const boardB = { ...pinboardFixture[0]!, id: "b", name: "Board B" };
    history.pinboards.value = [boardB];
    history.activePinboardId.value = boardB.id;
    history.state.replaceResolvedItems([b]);
    history.state.replaceSelection(b.id);

    const staleBoardPage = deferred<HistoryPage>();
    const failedAllPage = deferred<HistoryPage>();
    const recoveredAllPage = deferred<HistoryPage>();
    const deleteDeferred = deferred<{ id: string; unassignedItems: number }>();

    deletePinboard.mockImplementationOnce(() => {
      // Simulate preload broadcastRecordedChanges() arriving while deletePinboard IPC is still resolving.
      window.dispatchEvent(new CustomEvent("pasteboard-pro:history-changed"));
      return deleteDeferred.promise;
    });
    listPinboards.mockResolvedValueOnce([]);
    searchHistoryPage
      .mockReturnValueOnce(staleBoardPage.promise)
      .mockReturnValueOnce(failedAllPage.promise)
      .mockReturnValueOnce(recoveredAllPage.promise);
    Object.assign(window, { confirm: vi.fn(() => true) });

    const deletion = history.deletePinboard(boardB.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pinboardId: "b" }));

    deleteDeferred.resolve({ id: boardB.id, unassignedItems: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(history.activePinboardId.value).toBeUndefined();
    expect(history.queryPending.value).toBe(true);
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    // Stale board-b reply from history-changed is discarded and pager immediately fetches unfiltered all-history.
    staleBoardPage.resolve({ items: [b], total: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(searchHistoryPage).toHaveBeenCalledTimes(2);
    expect(searchHistoryPage.mock.calls[1]![0]).not.toHaveProperty("pinboardId");
    expect(history.visibleItems.value).toEqual([]);
    expect(context.interaction.historyFresh).toBe(false);
    await actions.pasteItem(b.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    // If the unfiltered all-history refresh fails, freshness stays locked and paste stays blocked.
    failedAllPage.reject(new Error("offline"));
    await deletion;
    expect(history.queryPending.value).toBe(false);
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).not.toHaveBeenCalled();

    // Once a subsequent unfiltered refresh commits, interaction unlocks.
    const recovery = history.onHistoryChanged();
    await vi.advanceTimersByTimeAsync(0);
    recoveredAllPage.resolve({ items: [a], total: 1 });
    await recovery;
    expect(context.interaction.historyFresh).toBe(true);
    expect(history.visibleItems.value).toEqual([a]);
    await actions.pasteItem(a.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(a.id, false, 1);
  });
});
