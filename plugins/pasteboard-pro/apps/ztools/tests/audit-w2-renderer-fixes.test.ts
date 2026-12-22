import { nextTick, ref } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { historyFixture, pinboardFixture } from "@pasteboard-pro/contract-fixtures";
import { PasteItemSchema, PinboardSchema, type PasteItem, type Pinboard } from "@pasteboard-pro/core";
import type { HistoryPage, HistoryRequest } from "../preload/history-page";
import type { ListOrders } from "../preload/list-order-store";
import { defaultWindowPreferences } from "../preload/window-preferences";
import { createApplicationWindowContext } from "../src/application-window-context";
import { useApplicationActions } from "../src/use-application-actions";
import { useApplicationHistory } from "../src/use-application-history";
import { createApplicationKeyboardHandler } from "../src/use-application-keyboard";
import type { ApplicationSettings } from "../src/use-application-settings";
import { createDomEnvironment, createSfcLoader, type FakeElement, type FakeNode } from "./shelf-reuse-sfc-harness";

function makeItem(overrides: Partial<PasteItem> = {}): PasteItem {
  return PasteItemSchema.parse({
    ...historyFixture.find((candidate) => candidate.kind === "text")!,
    ...overrides,
  });
}

function makePinboard(overrides: Partial<Pinboard> = {}): Pinboard {
  return PinboardSchema.parse({
    ...pinboardFixture[0]!,
    ...overrides,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function nodeText(node: FakeNode | null | undefined): string {
  if (node == null) return "";
  return node.childNodes.length === 0
    ? node.textContent
    : node.childNodes.map((child) => nodeText(child)).join("");
}

function findButtonByText(host: FakeElement, label: string): FakeElement {
  const match = host.querySelectorAll("button").find((button) => nodeText(button).trim() === label);
  if (match === undefined) throw new Error(`Button "${label}" not found`);
  return match;
}

let loader!: Awaited<ReturnType<typeof createSfcLoader>>;
const mountedApps: Array<{ unmount(): void }> = [];

beforeAll(async () => { loader = await createSfcLoader(); }, 30_000);

afterEach(() => {
  while (mountedApps.length > 0) mountedApps.pop()?.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => { await loader?.close(); });

describe("P2 #13 — standalone Preview accessibility_required notice and window lifecycle", () => {
  it("shows visible alert notice and keeps standalone Preview open on accessibility_required, then closes on pasted", async () => {
    const App = await loader.load("/src/App.vue");
    const previewItem = makeItem({
      id: "preview-item-1",
      title: "Release Notes",
      payload: { revision: "rev-1", text: "Hello preview" },
    });
    const closeSpy = vi.fn();
    const pasteItemBridge = vi.fn()
      .mockResolvedValueOnce({ status: "accessibility_required", directPasteError: "Accessibility denied" })
      .mockResolvedValueOnce({ status: "accessibility_required", directPasteError: "Accessibility denied" })
      .mockResolvedValueOnce({ status: "cancelled" })
      .mockResolvedValueOnce({ status: "pasted" });

    const env = createDomEnvironment({
      getHostCompatibility: () => ({ supported: true }),
      getWindowPreferences: vi.fn(async () => structuredClone(defaultWindowPreferences)),
      searchHistoryPage: vi.fn(async () => ({ items: [previewItem], total: 1 })),
      getHistoryItem: vi.fn(async () => previewItem),
      getItemPreview: vi.fn(async () => null),
      pasteItem: pasteItemBridge,
    });
    Object.assign(env.win, {
      location: { search: "?panel=preview&itemId=preview-item-1" },
      close: closeSpy,
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    vi.stubGlobal("HTMLTextAreaElement", class {});

    const { app, host } = env.mount(App);
    mountedApps.push(app);
    await vi.waitFor(() => expect(host.querySelector(".preview--standalone")).not.toBeNull());

    // Direct paste degrades to copy when Accessibility is missing: show visible notice and keep Preview open.
    findButtonByText(host, "粘贴").dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(pasteItemBridge).toHaveBeenNthCalledWith(1, "preview-item-1", false, undefined);
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("已复制；授权辅助功能后可直接粘贴");
    expect(closeSpy).not.toHaveBeenCalled();

    // User can dismiss the alert inside Preview.
    host.querySelector('[aria-label="关闭错误提示"]')!.dispatchEvent(new Event("click"));
    await nextTick();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Plain-text paste with accessibility_required also surfaces the notice and keeps Preview open.
    findButtonByText(host, "纯文本").dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(pasteItemBridge).toHaveBeenNthCalledWith(2, "preview-item-1", true, undefined);
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("已复制；授权辅助功能后可直接粘贴");
    expect(closeSpy).not.toHaveBeenCalled();

    // Cancelled paste clears stale alert and leaves window open.
    findButtonByText(host, "粘贴").dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(pasteItemBridge).toHaveBeenCalledTimes(3));
    await nextTick();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(closeSpy).not.toHaveBeenCalled();

    // Once Accessibility is granted and direct paste succeeds, Preview auto-closes.
    findButtonByText(host, "粘贴").dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledOnce());
    expect(pasteItemBridge).toHaveBeenNthCalledWith(4, "preview-item-1", false, undefined);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps shelf-mode accessibility_required status-only and preserves shelf dismiss", async () => {
    const item = makeItem({ id: "shelf-item-1", title: "Shelf Item" });
    const closeSpy = vi.fn();
    const env = createDomEnvironment({
      getHostCompatibility: () => ({ supported: true }),
      pasteItem: vi.fn(async () => ({ status: "accessibility_required", directPasteError: "denied" })),
    });
    Object.assign(env.win, { location: { search: "?shelf=1" }, close: closeSpy });

    const context = createApplicationWindowContext();
    context.interaction.supportsWarmHide = false;
    context.interaction.shelfHidden = false;
    context.interaction.activeShowSeq = 1;
    const status = ref("");
    const history = useApplicationHistory(context, status, async () => {});
    history.state.replaceResolvedItems([item]);
    const settings = {
      windowPreferences: ref(defaultWindowPreferences),
      settingsSaving: ref(false),
      settingsOpen: ref(false),
    } as ApplicationSettings;
    const actions = useApplicationActions(context, history, settings, status);

    await actions.pasteItem(item.id, false, true);
    expect(status.value).toBe("已复制；授权辅助功能后可直接粘贴");
    expect(actions.panelError.value).toBeUndefined();
    expect(closeSpy).toHaveBeenCalledOnce();
  });
});

describe("P2 #14 — deleting active pinboard routes through unified view-switch invalidation", () => {
  it("clears selection, locks freshness, blocks stale actions while loading unfiltered history, then unlocks on commit", async () => {
    const boardA = makePinboard({ id: "board-a", name: "Board A" });
    const itemA = makeItem({ id: "pin-a-item", pinboardId: "board-a" });
    const itemAll = makeItem({ id: "all-item-1" });
    const unassignedA = makeItem({ id: "pin-a-item", pinboardId: undefined });

    const deleteDeferred = deferred<{ id: string; unassignedItems: number }>();
    const pinboardsDeferred = deferred<Pinboard[]>();
    const ordersDeferred = deferred<ListOrders>();
    const pageDeferred = deferred<HistoryPage>();

    const deletePinboardBridge = vi.fn(() => deleteDeferred.promise);
    const listPinboardsBridge = vi.fn(() => pinboardsDeferred.promise);
    const getListOrdersBridge = vi.fn(() => ordersDeferred.promise);
    const searchHistoryPageBridge = vi.fn((_request: HistoryRequest) => pageDeferred.promise);
    const pasteItemBridge = vi.fn(async () => ({ status: "pasted" as const }));
    const copyItemBridge = vi.fn(async () => undefined);
    const openPanelBridge = vi.fn();

    const env = createDomEnvironment({
      deletePinboard: deletePinboardBridge,
      listPinboards: listPinboardsBridge,
      getListOrders: getListOrdersBridge,
      searchHistoryPage: searchHistoryPageBridge,
      pasteItem: pasteItemBridge,
      copyItem: copyItemBridge,
      openPanel: openPanelBridge,
      getHostCompatibility: () => ({ supported: true }),
    });
    Object.assign(env.win, { confirm: vi.fn(() => true) });
    vi.stubGlobal("HTMLTextAreaElement", class {});

    const context = createApplicationWindowContext();
    context.interaction.activeShowSeq = 1;
    context.interaction.shelfHidden = false;
    const status = ref("");
    const history = useApplicationHistory(context, status, async () => {});
    const settings = {
      windowPreferences: ref(defaultWindowPreferences),
      settingsSaving: ref(false),
      settingsOpen: ref(false),
    } as ApplicationSettings;
    const actions = useApplicationActions(context, history, settings, status);
    const onKeydown = createApplicationKeyboardHandler(context, history, settings, actions, async () => {}, vi.fn());

    history.pinboards.value = [boardA];
    history.activePinboardId.value = boardA.id;
    history.state.replaceResolvedItems([itemA]);
    history.state.replaceSelection(itemA.id);

    const deletion = history.deletePinboard(boardA.id);
    deleteDeferred.resolve({ id: boardA.id, unassignedItems: 1 });
    await vi.waitFor(() => expect(history.activePinboardId.value).toBeUndefined());

    // Synchronously invalidated just like selectPinboard(undefined).
    expect(history.queryPending.value).toBe(true);
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(history.focusedItem.value).toBeUndefined();

    // All stale interactions against deleted pinboard items are blocked while loading.
    history.selectItem(itemA.id, false, false);
    expect(history.state.selection.selected).toEqual([]);
    await actions.copySelection();
    await actions.pasteItem(itemA.id, false, false);
    await onKeydown({ key: "Enter", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    await onKeydown({ key: "1", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    await onKeydown({ key: "e", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    await onKeydown({ key: "r", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(history.state.handleKeyboard(
      { key: " ", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
      history.visibleItems.value.map((item) => item.id),
    )).toBeNull();
    expect(pasteItemBridge).not.toHaveBeenCalled();
    expect(copyItemBridge).not.toHaveBeenCalled();
    expect(openPanelBridge).not.toHaveBeenCalled();

    // Commit refreshed orders + unfiltered all-history snapshot.
    pinboardsDeferred.resolve([]);
    ordersDeferred.resolve({ all: [itemAll.id, unassignedA.id] });
    await vi.waitFor(() => expect(searchHistoryPageBridge).toHaveBeenCalledOnce());
    expect(searchHistoryPageBridge).toHaveBeenCalledWith(expect.objectContaining({
      query: "",
      orderedIds: [itemAll.id, unassignedA.id],
    }));
    expect(searchHistoryPageBridge.mock.calls[0]![0]).not.toHaveProperty("pinboardId");

    pageDeferred.resolve({ items: [itemAll, unassignedA], total: 2 });
    await deletion;

    expect(context.interaction.historyFresh).toBe(true);
    expect(history.queryPending.value).toBe(false);
    expect(history.pinboards.value).toEqual([]);
    expect(history.visibleItems.value).toEqual([itemAll, unassignedA]);
    expect(history.state.selection.selected).toEqual([itemAll.id]);
    expect(status.value).toBe("已删除分组，保留 1 项历史");

    await actions.pasteItem(itemAll.id, false, false);
    expect(pasteItemBridge).toHaveBeenCalledExactlyOnceWith(itemAll.id, false, 1);
  });

  it.each(["page", "orders"] as const)("keeps freshness locked and blocks paste when active pinboard deletion refresh fails on %s", async (stage) => {
    const boardA = makePinboard({ id: "board-a", name: "Board A" });
    const itemA = makeItem({ id: "pin-a-item", pinboardId: "board-a" });
    const pasteItemBridge = vi.fn(async () => ({ status: "pasted" as const }));
    const getListOrdersBridge = stage === "orders"
      ? vi.fn(async () => { throw new Error("orders offline"); })
      : vi.fn(async (): Promise<ListOrders> => ({}));
    const searchHistoryPageBridge = stage === "page"
      ? vi.fn(async () => { throw new Error("page offline"); })
      : vi.fn(async (): Promise<HistoryPage> => ({ items: [], total: 0 }));

    const env = createDomEnvironment({
      deletePinboard: vi.fn(async () => ({ id: boardA.id, unassignedItems: 1 })),
      listPinboards: vi.fn(async () => []),
      getListOrders: getListOrdersBridge,
      searchHistoryPage: searchHistoryPageBridge,
      pasteItem: pasteItemBridge,
      getHostCompatibility: () => ({ supported: true }),
    });
    Object.assign(env.win, { confirm: vi.fn(() => true) });

    const context = createApplicationWindowContext();
    context.interaction.activeShowSeq = 1;
    context.interaction.shelfHidden = false;
    const status = ref("");
    const history = useApplicationHistory(context, status, async () => {});
    const settings = {
      windowPreferences: ref(defaultWindowPreferences),
      settingsSaving: ref(false),
      settingsOpen: ref(false),
    } as ApplicationSettings;
    const actions = useApplicationActions(context, history, settings, status);

    history.pinboards.value = [boardA];
    history.activePinboardId.value = boardA.id;
    history.state.replaceResolvedItems([itemA]);
    history.state.replaceSelection(itemA.id);

    await history.deletePinboard(boardA.id);

    expect(history.activePinboardId.value).toBeUndefined();
    expect(history.queryPending.value).toBe(false);
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(status.value).toBe(stage === "orders" ? "orders offline" : "page offline");

    await actions.pasteItem(itemA.id, false, false);
    expect(pasteItemBridge).not.toHaveBeenCalled();
  });

  it("keeps active pinboard unchanged when deleting a different inactive pinboard", async () => {
    const boardA = makePinboard({ id: "board-a", name: "Board A" });
    const boardB = makePinboard({ id: "board-b", name: "Board B" });
    const itemB = makeItem({ id: "pin-b-item", pinboardId: "board-b" });
    const searchHistoryPageBridge = vi.fn(async (): Promise<HistoryPage> => ({ items: [itemB], total: 1 }));

    const env = createDomEnvironment({
      deletePinboard: vi.fn(async () => ({ id: boardA.id, unassignedItems: 0 })),
      listPinboards: vi.fn(async () => [boardB]),
      getListOrders: vi.fn(async (): Promise<ListOrders> => ({})),
      searchHistoryPage: searchHistoryPageBridge,
      getHostCompatibility: () => ({ supported: true }),
    });
    Object.assign(env.win, { confirm: vi.fn(() => true) });

    const context = createApplicationWindowContext();
    const status = ref("");
    const history = useApplicationHistory(context, status, async () => {});
    history.pinboards.value = [boardA, boardB];
    history.activePinboardId.value = boardB.id;
    history.state.replaceResolvedItems([itemB]);
    history.state.replaceSelection(itemB.id);

    await history.deletePinboard(boardA.id);

    expect(history.activePinboardId.value).toBe(boardB.id);
    expect(history.pinboards.value.map((p) => p.id)).toEqual([boardB.id]);
    expect(searchHistoryPageBridge).toHaveBeenCalledWith(expect.objectContaining({ pinboardId: boardB.id }));
    expect(context.interaction.historyFresh).toBe(true);
    expect(status.value).toBe("已删除分组，保留 0 项历史");
  });
});
