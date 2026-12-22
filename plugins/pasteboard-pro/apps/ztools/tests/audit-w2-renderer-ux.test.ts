import { defineComponent, h, nextTick, provide, ref, shallowRef } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { historyFixture } from "@pasteboard-pro/contract-fixtures";
import {
  formatTimestampRangeDateFilter,
  localDayTimestampRange,
  PasteItemSchema,
  searchPasteItems,
  type PasteItem,
} from "@pasteboard-pro/core";
import { HistorySearchIndex } from "../preload/history-search-index";
import type { HistoryPage } from "../preload/history-page";
import type { ListOrders } from "../preload/list-order-store";
import { defaultWindowPreferences, type ShelfUiVersion } from "../preload/window-preferences";
import { createApplicationWindowContext } from "../src/application-window-context";
import { clearFullDragItemCache, isPreviewExplicitlyTruncated } from "../src/drag-content";
import { shelfUiVersionKey } from "../src/shelf-presentation";
import { createPasteboardState } from "../src/state";
import { useApplicationActions } from "../src/use-application-actions";
import { useApplicationHistory } from "../src/use-application-history";
import { createApplicationKeyboardHandler } from "../src/use-application-keyboard";
import type { ApplicationSettings } from "../src/use-application-settings";
import { createDomEnvironment, createSfcLoader, type FakeNode } from "./shelf-reuse-sfc-harness";

function makeItem(overrides: Partial<PasteItem> = {}): PasteItem {
  return PasteItemSchema.parse({
    ...historyFixture.find((candidate) => candidate.kind === "text")!,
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

function createFakeDragEvent() {
  const values = new Map<string, string>();
  const dataTransfer = {
    setData: vi.fn((format: string, data: string) => { values.set(format, data); }),
    effectAllowed: "none",
  };
  const event = Object.assign(new Event("dragstart", { cancelable: true }), {
    dataTransfer,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });
  return { event, values };
}

let loader!: Awaited<ReturnType<typeof createSfcLoader>>;
const mountedApps: Array<{ unmount(): void }> = [];

beforeAll(async () => { loader = await createSfcLoader(); }, 30_000);

afterEach(() => {
  while (mountedApps.length > 0) mountedApps.pop()?.unmount();
  clearFullDragItemCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => { await loader?.close(); });

describe("P2 #21 — long text/HTML drag hydration without 4096-char silent truncation", () => {
  it("marks truncated previews, hydrates full content on hover/focus/pointerdown, and invalidates on revision change", async () => {
    const PasteCard = await loader.load("/src/components/PasteCard.vue");
    const fullText = "L".repeat(5_500) + "-TAIL";
    const fullHtml = "<section><p>" + "H".repeat(5_500) + "</p></section>";
    const longItem = makeItem({
      id: "long-rich-1",
      kind: "rich_text",
      contentFingerprint: "fp-long-rich-1",
      payload: { revision: "rev-1", text: fullText, html: fullHtml },
    });
    const shortItem = makeItem({
      id: "short-1",
      kind: "text",
      contentFingerprint: "fp-short-1",
      payload: { revision: "rev-s1", text: "short snippet" },
    });

    const index = new HistorySearchIndex();
    index.replace([longItem, shortItem].map((value) => ({
      _id: `pasteboard-pro:record:${value.contentFingerprint}`,
      type: "pasteboard-pro-record",
      record: { item: value, origin: { host: "sync", remoteAvailable: false } },
    })));
    const page = index.page({ limit: 10 });
    const rawLong = page.items.find((entry) => entry.id === longItem.id)! as PasteItem & { previewTruncated?: boolean };
    const rawShort = page.items.find((entry) => entry.id === shortItem.id)! as PasteItem & { previewTruncated?: boolean };
    expect(rawLong.previewTruncated).toBe(true);
    expect(rawLong.payload.text).toHaveLength(4_096);
    expect(rawShort.previewTruncated).toBeUndefined();

    const state = createPasteboardState({ items: [] });
    state.replaceResolvedItems(page.items);
    const parsedLong = state.visibleItems.find((entry) => entry.id === longItem.id)!;
    const parsedShort = state.visibleItems.find((entry) => entry.id === shortItem.id)!;
    expect("previewTruncated" in parsedLong).toBe(false);
    expect(isPreviewExplicitlyTruncated(parsedLong)).toBe(true);
    expect(isPreviewExplicitlyTruncated(parsedShort)).toBe(false);

    const fetched = deferred<PasteItem>();
    const getHistoryItem = vi.fn(() => fetched.promise);
    const env = createDomEnvironment({ getHistoryItem });
    const cardItem = shallowRef<PasteItem>(parsedLong);

    const { app, host } = env.mount(defineComponent({
      setup() {
        provide(shelfUiVersionKey, ref<ShelfUiVersion>("modern"));
        return () => h(PasteCard, {
          item: cardItem.value,
          pinboards: [],
          selected: false,
          index: 0,
          reorderActive: false,
          reorderHidden: false,
          reorderShift: 0,
        });
      },
    }));
    mountedApps.push(app);
    await nextTick();

    const article = host.querySelector(".paste-card")!;

    // Drag before cache hydration cancels external drag and starts prefetch.
    const earlyDrag = createFakeDragEvent();
    article.dispatchEvent(earlyDrag.event);
    expect(earlyDrag.event.preventDefault).toHaveBeenCalledOnce();
    expect(earlyDrag.event.stopPropagation).toHaveBeenCalledOnce();
    expect(earlyDrag.values.size).toBe(0);
    expect(getHistoryItem).toHaveBeenCalledExactlyOnceWith("long-rich-1", "fp-long-rich-1");

    // Hover/focus/pointerdown deduplicate against in-flight fetch.
    article.dispatchEvent(new Event("mouseenter"));
    article.dispatchEvent(new Event("focus"));
    article.dispatchEvent(new Event("pointerdown"));
    expect(getHistoryItem).toHaveBeenCalledTimes(1);

    // Once resolved, drag writes complete text and unbroken HTML.
    fetched.resolve(longItem);
    await vi.waitFor(() => {
      const readyDrag = createFakeDragEvent();
      article.dispatchEvent(readyDrag.event);
      expect(readyDrag.event.preventDefault).not.toHaveBeenCalled();
      expect(readyDrag.values.get("text/plain")).toBe(fullText);
      expect(readyDrag.values.get("text/html")).toBe(fullHtml);
    });

    // Revision update invalidates cached entry and refetches before permitting drag.
    const rev2Preview = makeItem({ ...parsedLong, payload: { ...parsedLong.payload, revision: "rev-2" } });
    const rev2Full = makeItem({ ...longItem, payload: { ...longItem.payload, revision: "rev-2", text: "V2-" + "N".repeat(5_500) } });
    const rev2Fetch = deferred<PasteItem>();
    getHistoryItem.mockReturnValueOnce(rev2Fetch.promise);
    cardItem.value = rev2Preview;
    await nextTick();
    const staleRevDrag = createFakeDragEvent();
    article.dispatchEvent(staleRevDrag.event);
    expect(staleRevDrag.event.preventDefault).toHaveBeenCalledOnce();
    expect(getHistoryItem).toHaveBeenCalledTimes(2);
    rev2Fetch.resolve(rev2Full);
    await vi.waitFor(() => {
      const rev2Drag = createFakeDragEvent();
      article.dispatchEvent(rev2Drag.event);
      expect(rev2Drag.event.preventDefault).not.toHaveBeenCalled();
      expect(rev2Drag.values.get("text/plain")).toBe(rev2Full.payload.text);
    });

    // Short card skips prefetch and drags immediately.
    getHistoryItem.mockClear();
    cardItem.value = parsedShort;
    await nextTick();
    article.dispatchEvent(new Event("mouseenter"));
    expect(getHistoryItem).not.toHaveBeenCalled();
    const shortDrag = createFakeDragEvent();
    article.dispatchEvent(shortDrag.event);
    expect(shortDrag.event.preventDefault).not.toHaveBeenCalled();
    expect(shortDrag.values.get("text/plain")).toBe("short snippet");
  });
});

describe("P2 #23 — switching pinboards clears stale selection and blocks previous-pinboard actions", () => {
  it("synchronously clears selection, empties visible items, and blocks keyboard/card actions until the new pinboard loads", async () => {
    const itemA = makeItem({ id: "pin-a-item", pinboardId: "board-a" });
    const itemB = makeItem({ id: "pin-b-item", pinboardId: "board-b" });
    const ordersB = deferred<ListOrders>();
    const pageB = deferred<HistoryPage>();

    const pasteItem = vi.fn(async () => ({ status: "pasted" as const }));
    const copyItem = vi.fn(async () => undefined);
    const openPanel = vi.fn();

    createDomEnvironment({
      getListOrders: vi.fn(() => ordersB.promise),
      searchHistoryPage: vi.fn(() => pageB.promise),
      pasteItem,
      copyItem,
      openPanel,
      getHostCompatibility: () => ({ supported: true }),
    });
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

    history.state.replaceResolvedItems([itemA]);
    history.state.replaceSelection(itemA.id);

    // Switch pinboards while async orders + page reads are in flight.
    history.selectPinboard("board-b");
    expect(history.queryPending.value).toBe(true);
    expect(context.interaction.historyFresh).toBe(false);
    expect(history.visibleItems.value).toEqual([]);
    expect(history.state.selection.selected).toEqual([]);
    expect(history.focusedItem.value).toBeUndefined();

    // Card select, copy, direct paste, Enter, Cmd+1, and Space preview are all blocked.
    history.selectItem(itemA.id, false, false);
    expect(history.state.selection.selected).toEqual([]);
    await actions.copySelection();
    await actions.pasteItem(itemA.id, false, false);
    await onKeydown({ key: "Enter", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    await onKeydown({ key: "1", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    await onKeydown({ key: " ", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(pasteItem).not.toHaveBeenCalled();
    expect(copyItem).not.toHaveBeenCalled();
    expect(openPanel).not.toHaveBeenCalled();

    // Resolve board-b orders + page: freshness, selection, and paste recover immediately.
    ordersB.resolve({ "pinboard:board-b": [itemB.id] });
    await Promise.resolve();
    await Promise.resolve();
    pageB.resolve({ items: [itemB], total: 1 });
    await vi.waitFor(() => expect(context.interaction.historyFresh).toBe(true));

    expect(history.queryPending.value).toBe(false);
    expect(history.visibleItems.value).toEqual([itemB]);
    expect(history.state.selection.selected).toEqual([itemB.id]);
    await actions.pasteItem(itemB.id, false, false);
    expect(pasteItem).toHaveBeenCalledExactlyOnceWith(itemB.id, false, 1);
  });
});

describe("P2 #25 — Preview rotation recovery and visible error banners in standalone Preview/Editor panels", () => {
  it("re-enables rotation buttons after failure and surfaces alert banners for rotate, OCR, Quick Look, and editor save", async () => {
    const Preview = await loader.load("/src/components/Preview.vue");
    const imageItem = makeItem({
      id: "img-1",
      kind: "image",
      title: "Screenshot",
      payload: { revision: "rev-1", blobId: "blob-1", mediaType: "image/png" },
    });

    const firstRotate = deferred<unknown>();
    const rotateImageBridge = vi.fn().mockReturnValueOnce(firstRotate.promise).mockResolvedValueOnce({ ok: true });
    const env = createDomEnvironment({
      rotateImage: rotateImageBridge,
      recognizeItem: vi.fn().mockRejectedValueOnce(new Error("OCR 引擎不可用")),
      quickLookItem: vi.fn().mockRejectedValueOnce(new Error("文件已被移除")),
      createTextItem: vi.fn().mockRejectedValueOnce(new Error("文本超出大小限制")),
      searchHistoryPage: vi.fn(async () => ({ items: [imageItem], total: 1 })),
      getHistoryItem: vi.fn(async () => imageItem),
      getItemPreview: vi.fn(async () => null),
      getHostCompatibility: () => ({ supported: true }),
    });
    env.win.location.search = "?panel=preview&itemId=img-1";

    const context = createApplicationWindowContext();
    const status = ref("");
    const history = useApplicationHistory(context, status, async () => {});
    history.state.replaceResolvedItems([imageItem]);
    history.previewItemId.value = imageItem.id;
    const settings = {
      windowPreferences: ref(defaultWindowPreferences),
      settingsSaving: ref(false),
      settingsOpen: ref(false),
    } as ApplicationSettings;
    const actions = useApplicationActions(context, history, settings, status);

    const { app, host } = env.mount(defineComponent({
      setup: () => () => h(Preview, {
        standalone: true,
        item: imageItem,
        rotating: actions.rotatingImage.value,
        error: actions.panelError.value,
        onRotate: (payload: { itemId: string; quarterTurns: -1 | 1 }) => void actions.rotateImage(payload.itemId, payload.quarterTurns),
        onOcr: (itemId: string) => void actions.recognizeItem(itemId),
        onQuickLook: (itemId: string) => void actions.quickLookItem(itemId),
        onClearError: () => actions.clearPanelError(),
      }),
    }));
    mountedApps.push(app);
    await nextTick();

    const leftBtn = host.querySelector('[aria-label="向左旋转"]')!;
    const rightBtn = host.querySelector('[aria-label="向右旋转"]')!;
    leftBtn.dispatchEvent(new Event("click"));
    await nextTick();
    expect(actions.rotatingImage.value).toBe(true);
    expect(leftBtn.hasAttribute("disabled")).toBe(true);
    expect(rightBtn.hasAttribute("disabled")).toBe(true);

    firstRotate.reject(new Error("图片写入失败"));
    await vi.waitFor(() => expect(actions.rotatingImage.value).toBe(false));
    await nextTick();
    expect(leftBtn.hasAttribute("disabled")).toBe(false);
    expect(rightBtn.hasAttribute("disabled")).toBe(false);
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("图片写入失败");

    // Retrying clears the error banner and succeeds without sticking disabled.
    rightBtn.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(rotateImageBridge).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(actions.rotatingImage.value).toBe(false));
    await nextTick();
    expect(actions.panelError.value).toBeUndefined();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // OCR and Quick Look errors surface inside Preview's role="alert" banner.
    await actions.recognizeItem(imageItem.id);
    await nextTick();
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("OCR 引擎不可用");

    await actions.quickLookItem(imageItem.id);
    await nextTick();
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("文件已被移除");

    actions.clearPanelError();
    await nextTick();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    actions.editor.value = { mode: "create", title: "Note", text: "Hello" };
    await actions.saveEditor({ title: "Note", text: "Hello" });
    expect(actions.editorSaving.value).toBe(false);
    expect(actions.panelError.value).toBe("文本超出大小限制");
  });

  it("renders visible role='alert' banner in standalone App.vue TextEditor panel on save failure and clears on close", async () => {
    const App = await loader.load("/src/App.vue");
    const closeSpy = vi.fn();
    const env = createDomEnvironment({
      getHostCompatibility: () => ({ supported: true }),
      getWindowPreferences: vi.fn(async () => structuredClone(defaultWindowPreferences)),
      createTextItem: vi.fn().mockRejectedValueOnce(new Error("编辑器保存失败：磁盘不可写")),
    });
    Object.assign(env.win, {
      location: { search: "?panel=editor&mode=create" },
      close: closeSpy,
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    vi.stubGlobal("HTMLTextAreaElement", class {});

    const { app, host } = env.mount(App);
    mountedApps.push(app);
    await vi.waitFor(() => expect(host.querySelector("form")).not.toBeNull());

    const textarea = host.querySelector("textarea")!;
    textarea.value = "important draft";
    textarea.dispatchEvent(new Event("input"));
    await nextTick();

    host.querySelector("form")!.dispatchEvent(new Event("submit"));
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(nodeText(host.querySelector('[role="alert"]'))).toContain("编辑器保存失败：磁盘不可写");

    host.querySelector('[aria-label="关闭错误提示"]')!.dispatchEvent(new Event("click"));
    await nextTick();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    host.querySelector('[aria-label="关闭编辑器"]')!.dispatchEvent(new Event("click"));
    expect(closeSpy).toHaveBeenCalledOnce();
  });
});

describe("P2 #28-UI — ShelfFilters local calendar date ranges", () => {
  it("emits local-day epoch ranges for 今天/昨天 matching 00:00-07:59 local captures and preserves date:YYYY-MM-DD", async () => {
    const ShelfFilters = await loader.load("/src/components/ShelfFilters.vue");
    vi.useFakeTimers();
    const now = new Date(2026, 3, 16, 1, 30, 0, 0);
    vi.setSystemTime(now);

    const env = createDomEnvironment();
    const query = ref("");
    const emitted: string[] = [];

    const { app, host } = env.mount(defineComponent({
      setup: () => () => h(ShelfFilters, {
        query: query.value,
        items: [],
        edge: "bottom",
        "onUpdate:query": (value: string) => { emitted.push(value); query.value = value; },
      }),
    }));
    mountedApps.push(app);
    await nextTick();

    host.querySelector(".modern-filter-button")!.dispatchEvent(new Event("click"));
    await nextTick();

    const dateChips = () => env.doc.querySelector('[aria-label="时间"]')!.querySelectorAll(".shelf-filter-chip");
    const findChip = (label: string) => dateChips().find((chip) => chip.textContent.trim() === label)!;

    // "今天" emits local timestamp range rather than UTC "date:today".
    findChip("今天").dispatchEvent(new Event("click"));
    await nextTick();
    const expectedToday = formatTimestampRangeDateFilter(localDayTimestampRange(now, 0));
    expect(emitted.at(-1)).toBe(`date:${expectedToday}`);
    expect(findChip("今天").classList.contains("shelf-filter-chip--selected")).toBe(true);

    const corpus = [
      makeItem({ id: "today-0030", copiedAt: new Date(2026, 3, 16, 0, 30, 0, 0).toISOString() }),
      makeItem({ id: "yesterday-2330", copiedAt: new Date(2026, 3, 15, 23, 30, 0, 0).toISOString() }),
      makeItem({ id: "yesterday-0030", copiedAt: new Date(2026, 3, 15, 0, 30, 0, 0).toISOString() }),
      makeItem({ id: "two-days-ago-2330", copiedAt: new Date(2026, 3, 14, 23, 30, 0, 0).toISOString() }),
    ];
    expect(searchPasteItems(corpus, query.value).map((entry) => entry.id)).toEqual(["today-0030"]);

    // Toggle "今天" off and click "昨天".
    findChip("今天").dispatchEvent(new Event("click"));
    await nextTick();
    expect(query.value).toBe("");

    findChip("昨天").dispatchEvent(new Event("click"));
    await nextTick();
    expect(emitted.at(-1)).toBe(`date:${formatTimestampRangeDateFilter(localDayTimestampRange(now, -1))}`);
    expect(searchPasteItems(corpus, query.value).map((entry) => entry.id)).toEqual(["yesterday-2330", "yesterday-0030"]);

    // Custom local-day epoch range displays YYYY-MM-DD and manually typed date:YYYY-MM-DD stays compatible.
    const customDayRange = formatTimestampRangeDateFilter(localDayTimestampRange(new Date(2026, 2, 10, 12, 0, 0, 0), 0));
    query.value = `date:${customDayRange} date:2026-01-05`;
    await nextTick();
    const labels = dateChips().map((chip) => chip.textContent.trim());
    expect(labels).toContain("2026-03-10");
    expect(labels).toContain("2026-01-05");
    expect(findChip("2026-03-10").classList.contains("shelf-filter-chip--selected")).toBe(true);
    expect(findChip("2026-01-05").classList.contains("shelf-filter-chip--selected")).toBe(true);

    // Midnight rollover refreshes "今天" when reopening the warm filter popover.
    query.value = "";
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();
    const nextDay = new Date(2026, 3, 17, 0, 15, 0, 0);
    vi.setSystemTime(nextDay);
    host.querySelector(".modern-filter-button")!.dispatchEvent(new Event("click"));
    await nextTick();
    findChip("今天").dispatchEvent(new Event("click"));
    await nextTick();
    expect(query.value).toBe(`date:${formatTimestampRangeDateFilter(localDayTimestampRange(nextDay, 0))}`);
  });
});
