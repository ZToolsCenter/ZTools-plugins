import { defineComponent, h, nextTick, provide, ref, shallowRef } from "vue";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { historyFixture, pinboardFixture } from "@pasteboard-pro/contract-fixtures";
import type { ShelfUiVersion } from "../preload/window-preferences";
import { shelfUiVersionKey } from "../src/shelf-presentation";
import { usePinboardStripControls } from "../src/use-pinboard-strip-controls";
import { createDomEnvironment, createSfcLoader, type FakeElement } from "./shelf-reuse-sfc-harness";

const VALID_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jg9sAAAAASUVORK5CYII=";
const flushMacrotask = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

let loader!: Awaited<ReturnType<typeof createSfcLoader>>;
const mountedApps: Array<{ unmount(): void }> = [];

beforeAll(async () => {
  loader = await createSfcLoader();
});

afterEach(() => {
  while (mountedApps.length > 0) mountedApps.pop()?.unmount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await loader?.close();
});

describe("shelf reuse component behaviors", () => {
  it("Timeline.vue scrollToStart cancels a queued restoreViewportForItems nextTick", async () => {
    const Timeline = await loader.load("/src/components/Timeline.vue");
    const env = createDomEnvironment();
    const items = ref(historyFixture.slice(0, 6));
    const timelineRef = ref<{ scrollToStart(): void }>();

    const Host = defineComponent({
      setup() {
        provide(shelfUiVersionKey, ref<ShelfUiVersion>("modern"));
        return () => h(Timeline, {
          ref: timelineRef,
          items: items.value,
          pinboards: [],
          selectedIds: [],
          focusedId: undefined,
        });
      },
    });
    const { app, host } = env.mount(Host);
    mountedApps.push(app);
    await nextTick();

    const track = host.querySelector(".timeline__track")!;
    expect(track).not.toBeNull();

    // Simulate user scrolling right so followLatest becomes false.
    track.scrollLeft = 480;
    track.dispatchEvent(new Event("scroll"));

    // Prepend a new item -> restoreViewportForItems schedules a nextTick to restore offset.
    const extra = { ...historyFixture[0]!, id: "prepended-item" };
    items.value = [extra, ...items.value];

    // Before the restore nextTick runs, shelf-hidden calls scrollToStart().
    timelineRef.value!.scrollToStart();
    expect(track.scrollLeft).toBe(0);

    await nextTick();
    await flushMacrotask();
    expect(track.scrollLeft).toBe(0);
  });

  it("SourceAppIcon shares one IntersectionObserver per scrollRoot and skips empty sourceApp", async () => {
    const SourceAppIcon = await loader.load("/src/components/SourceAppIcon.vue");
    const getSourceAppIcon = vi.fn(async () => VALID_PNG);
    const env = createDomEnvironment({ getSourceAppIcon });

    const createdObservers: Array<{
      root: unknown;
      rootMargin: string | undefined;
      observed: Set<Element>;
      unobserveSpy: ReturnType<typeof vi.fn>;
      trigger: (target: Element) => void;
    }> = [];

    class MockIntersectionObserver {
      private readonly cb: IntersectionObserverCallback;
      readonly observed = new Set<Element>();
      readonly unobserveSpy = vi.fn((el: Element) => { this.observed.delete(el); });
      constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
        this.cb = cb;
        createdObservers.push({
          root: opts?.root ?? null,
          rootMargin: opts?.rootMargin,
          observed: this.observed,
          unobserveSpy: this.unobserveSpy,
          trigger: (target: Element) => {
            this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
          },
        });
      }
      observe(el: Element) { this.observed.add(el); }
      unobserve(el: Element) { this.unobserveSpy(el); }
      disconnect() { this.observed.clear(); }
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

    // 1. Empty sourceApp creates zero observers and triggers zero icon lookups.
    const emptyMount = env.mount(defineComponent({
      setup: () => () => h("div", { class: "timeline__track" }, [
        h(SourceAppIcon, { sourceApp: undefined, fallback: "?", lazy: true }),
        h(SourceAppIcon, { sourceApp: {}, fallback: "?", lazy: true }),
      ]),
    }));
    mountedApps.push(emptyMount.app);
    await nextTick();
    await flushMacrotask();
    expect(createdObservers).toHaveLength(0);
    expect(getSourceAppIcon).not.toHaveBeenCalled();

    // 2. Multiple lazy SourceAppIcons inside one .timeline__track share ONE IntersectionObserver.
    const apps = [
      { bundleId: "com.apple.Safari", name: "Safari" },
      { bundleId: "com.apple.Notes", name: "Notes" },
      { bundleId: "com.apple.Terminal", name: "Terminal" },
    ];
    const sharedMount = env.mount(defineComponent({
      setup: () => () => h("div", { class: "timeline__track" }, apps.map((sourceApp) =>
        h(SourceAppIcon, { sourceApp, fallback: sourceApp.name[0]!, lazy: true }),
      )),
    }));
    mountedApps.push(sharedMount.app);
    await nextTick();
    await flushMacrotask();

    expect(createdObservers).toHaveLength(1);
    expect(createdObservers[0]!.rootMargin).toBe("120px");
    expect(createdObservers[0]!.observed.size).toBe(3);

    const targets = [...createdObservers[0]!.observed];
    createdObservers[0]!.trigger(targets[1]!);
    await flushMacrotask();
    expect(getSourceAppIcon).toHaveBeenCalledTimes(1);
    expect(getSourceAppIcon).toHaveBeenCalledWith({ bundleId: "com.apple.Notes", name: "Notes" });

    // Unmounting unregisters remaining icons cleanly.
    sharedMount.app.unmount();
    expect(createdObservers[0]!.unobserveSpy).toHaveBeenCalledTimes(3);
  });

  it("SearchBar resets IME composing, outsidePointer, draft, and expanded state on shelf-hidden and collapses when modelValue clears", async () => {
    const SearchBar = await loader.load("/src/components/SearchBar.vue");
    const env = createDomEnvironment();
    const modelValue = ref("hello");
    const emitted: string[] = [];

    const { app, host } = env.mount(defineComponent({
      setup: () => () => h(SearchBar, {
        modelValue: modelValue.value,
        collapsible: true,
        "onUpdate:modelValue": (v: string) => {
          emitted.push(v);
          modelValue.value = v;
        },
      }),
    }));
    mountedApps.push(app);
    await nextTick();

    const searchRoot = host.querySelector(".search-bar")!;
    const input = host.querySelector("[data-pb-search]")!;
    expect(searchRoot.classList.contains("search-bar--expanded")).toBe(true);

    // Clearing modelValue while unfocused collapses collapsible SearchBar.
    modelValue.value = "";
    await nextTick();
    expect(searchRoot.classList.contains("search-bar--expanded")).toBe(false);

    // Focus, start IME composition, and simulate pointerdown outside (outsidePointer = true).
    input.focus();
    input.dispatchEvent(new Event("focus"));
    await nextTick();
    expect(searchRoot.classList.contains("search-bar--expanded")).toBe(true);

    input.value = "nihao";
    input.dispatchEvent(new Event("compositionstart"));
    const outsideEl = env.doc.createElement("button");
    const outsideDown = new Event("pointerdown");
    Object.defineProperty(outsideDown, "target", { value: outsideEl, configurable: true });
    env.doc.dispatchEvent(outsideDown);

    // shelf-hidden resets composing, outsidePointer, draft, and collapses search bar.
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();
    expect(searchRoot.classList.contains("search-bar--expanded")).toBe(false);
    expect(input.value).toBe("");

    // Subsequent normal input is not stuck in composing mode and emits immediately.
    input.value = "next";
    input.dispatchEvent(new Event("input"));
    expect(emitted).toContain("next");
  });

  it("ShelfFilters, PasteCard, ModernToolbar, and PinboardStrip controls clean up transient popovers and body classes on shelf-hidden", async () => {
    const ShelfFilters = await loader.load("/src/components/ShelfFilters.vue");
    const PasteCard = await loader.load("/src/components/PasteCard.vue");
    const ModernToolbar = await loader.load("/src/components/ModernToolbar.vue");

    const setShelfExpanded = vi.fn();
    const env = createDomEnvironment({ setShelfExpanded });
    const item = historyFixture[0]!;
    const pinboard = structuredClone(pinboardFixture[0]!);

    // 1. ShelfFilters closes popover, calls setShelfExpanded(false), and removes ALL shelf-window--expanded-* classes.
    const filtersMount = env.mount(defineComponent({
      setup: () => () => h(ShelfFilters, { query: "", items: [item], edge: "bottom" }),
    }));
    mountedApps.push(filtersMount.app);
    await nextTick();
    filtersMount.host.querySelector(".modern-filter-button")!.dispatchEvent(new Event("click"));
    await nextTick();
    env.doc.body.classList.add("shelf-window--expanded-top");
    expect(env.doc.querySelector(".shelf-filter-popover")).not.toBeNull();
    expect(env.doc.body.classList.contains("shelf-window--expanded-bottom")).toBe(true);

    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();
    expect(env.doc.querySelector(".shelf-filter-popover")).toBeNull();
    expect(setShelfExpanded).toHaveBeenCalledWith(false);
    expect([...env.doc.body.classList].filter((c) => c.startsWith("shelf-window--expanded-"))).toEqual([]);

    setShelfExpanded.mockClear();
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    expect(setShelfExpanded).not.toHaveBeenCalled();
    env.doc.body.classList.add("shelf-window--expanded-left");
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    expect(setShelfExpanded).toHaveBeenCalledExactlyOnceWith(false);
    expect(env.doc.body.classList.contains("shelf-window--expanded-left")).toBe(false);

    // 2. PasteCard closes context menu on shelf-hidden without restoring focus.
    const cardMount = env.mount(defineComponent({
      setup() {
        provide(shelfUiVersionKey, ref<ShelfUiVersion>("modern"));
        return () => h(PasteCard, {
          item,
          pinboards: [pinboard],
          selected: true,
          index: 0,
          reorderActive: false,
          reorderHidden: false,
          reorderShift: 0,
        });
      },
    }));
    mountedApps.push(cardMount.app);
    await nextTick();
    const article = cardMount.host.querySelector(".paste-card")!;
    article.dispatchEvent(Object.assign(new Event("contextmenu"), { clientX: 20, clientY: 20 }));
    await nextTick();
    expect(env.doc.querySelector(".pinboard-context-menu")).not.toBeNull();
    const focusBeforeHide = article.focusedCount;
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();
    expect(env.doc.querySelector(".pinboard-context-menu")).toBeNull();
    expect(article.focusedCount).toBe(focusBeforeHide);

    // 3. ModernToolbar closes more menu on shelf-hidden.
    const toolbarMount = env.mount(defineComponent({
      setup: () => () => h(ModernToolbar, {
        query: "", paused: false, compact: false, canCaptureScreen: false,
        edge: "bottom", items: [item], pasteStackCount: 0,
        pasteStackPending: false, pasteStackDirection: "forward",
      }),
    }));
    mountedApps.push(toolbarMount.app);
    await nextTick();
    toolbarMount.host.querySelector(".modern-more-button")!.dispatchEvent(new Event("click"));
    await nextTick();
    expect(env.doc.querySelector(".modern-more-menu")).not.toBeNull();
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();
    expect(env.doc.querySelector(".modern-more-menu")).toBeNull();

    // 4. PinboardStrip controls close manage menu, name dialog, collapse drawer, clear hoverTimer, and cancel reorder on shelf-hidden.
    const cancelReorder = vi.fn();
    const resetClickSuppression = vi.fn();
    let controls!: ReturnType<typeof usePinboardStripControls>;
    const addBtn = env.doc.createElement("button") as unknown as HTMLButtonElement;
    env.doc.body.childNodes.push(addBtn as unknown as FakeElement);
    (addBtn as unknown as FakeElement).parentNode = env.doc.body;

    const stripMount = env.mount(defineComponent({
      setup() {
        controls = usePinboardStripControls({
          uiVersion: ref("modern"),
          pinboards: ref([pinboard]),
          activeId: ref(undefined),
          addButton: ref(addBtn),
          reorderState: shallowRef(undefined),
          cancelReorder,
          resetClickSuppression,
          callbacks: { create: vi.fn(), rename: vi.fn(), updateColor: vi.fn(), delete: vi.fn() },
        });
        return () => null;
      },
    }));
    mountedApps.push(stripMount.app);

    controls.onPinboardMouseEnter();
    controls.onPinboardMouseLeave();
    controls.openManagementMenu({ type: "contextmenu", clientX: 10, clientY: 10 } as MouseEvent, pinboard);
    expect(controls.managedPinboard.value?.id).toBe(pinboard.id);
    controls.beginCreate();
    expect(controls.nameDialogOpen.value).toBe(true);
    expect(controls.customExpanded.value).toBe(true);

    const addBtnFocusBefore = (addBtn as unknown as FakeElement).focusedCount;
    env.win.dispatchEvent(new CustomEvent("pasteboard-pro:shelf-hidden"));
    await nextTick();

    expect(controls.managedPinboard.value).toBeUndefined();
    expect(controls.nameDialogOpen.value).toBe(false);
    expect(controls.customExpanded.value).toBe(false);
    expect(cancelReorder).toHaveBeenCalledTimes(1);
    expect(resetClickSuppression).toHaveBeenCalledTimes(1);
    expect((addBtn as unknown as FakeElement).focusedCount).toBe(addBtnFocusBefore);
  });
});
