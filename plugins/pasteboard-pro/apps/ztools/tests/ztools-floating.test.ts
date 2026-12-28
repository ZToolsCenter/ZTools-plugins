import { describe, expect, it, vi } from "vitest";
import { createZToolsFloatingController, EMBEDDED_FLOATING_HEIGHT, isFloatingDockEdge, isSupportedDockEdge } from "../preload/ztools-floating";
import {
  bindEmbeddedHostSearch,
  detectEmbeddedFloatingWindow,
  floatingGridCardHeight,
  floatingGridContentStyle,
  floatingGridLoadMoreThreshold,
  floatingGridRange,
  floatingGridRowIndex,
  floatingGridSlotStyle,
  setEmbeddedFloatingDataset,
  syncQueryToHostSearch,
} from "../src/ztools-floating";
import type { ZToolsHost } from "../preload/ztools-preload-contracts";

describe("preload ztools-floating controller", () => {
  it("accepts floating along with the four docked edges", () => {
    expect(isFloatingDockEdge("floating")).toBe(true);
    expect(isFloatingDockEdge("bottom")).toBe(false);
    expect(isSupportedDockEdge("floating")).toBe(true);
    expect(isSupportedDockEdge("bottom")).toBe(true);
    expect(isSupportedDockEdge("invalid")).toBe(false);
  });

  it("handles plugin enter in floating mode without opening external shelf", () => {
    let subInputCb: ((details: unknown) => void) | undefined;
    const dispatched: CustomEvent[] = [];
    const fakeWindow = {
      dispatchEvent: vi.fn((ev: Event) => {
        dispatched.push(ev as CustomEvent);
        return true;
      }),
    } as unknown as Window;
    const ztools = {
      setExpendHeight: vi.fn(),
      setSubInput: vi.fn((cb: (details: unknown) => void) => {
        subInputCb = cb;
      }),
      setSubInputValue: vi.fn(),
      subInputFocus: vi.fn(),
      hideMainWindow: vi.fn(),
    } as unknown as ZToolsHost;
    const shelfWindows = { close: vi.fn() };
    const cancelStartupMirror = vi.fn();
    const onShelfHidden = vi.fn();
    const requestHistoryMirror = vi.fn();

    const controller = createZToolsFloatingController({ ztools, window: fakeWindow, shelfWindows });
    expect(controller.shouldSkipExternalPrewarm("floating")).toBe(true);
    expect(controller.shouldSkipExternalPrewarm("bottom")).toBe(false);

    const handled = controller.handlePluginEnter({
      edge: "floating",
      cancelStartupMirror,
      onShelfHidden,
      requestHistoryMirror,
    });
    expect(handled).toBe(true);
    expect(shelfWindows.close).toHaveBeenCalledTimes(1);
    expect(onShelfHidden).toHaveBeenCalledTimes(1);
    expect(ztools.setExpendHeight).toHaveBeenCalledWith(EMBEDDED_FLOATING_HEIGHT);
    expect(ztools.setSubInput).toHaveBeenCalledWith(expect.any(Function), "搜索剪贴板历史", true);
    expect(requestHistoryMirror).toHaveBeenCalledTimes(1);

    // Sub-input change dispatches host-search and avoids echo loop when synced back with same value.
    subInputCb?.({ text: "ztools" });
    expect(dispatched.some((ev) => ev.type === "pasteboard-pro:host-search" && ev.detail?.text === "ztools")).toBe(true);
    controller.syncHostSearchValue("ztools");
    expect(ztools.setSubInputValue).not.toHaveBeenCalled();

    controller.syncHostSearchValue("type:image");
    expect(ztools.setSubInputValue).toHaveBeenCalledWith("type:image");

    controller.focusHostSearch();
    expect(ztools.subInputFocus).toHaveBeenCalledTimes(1);
  });

  it("defers non-floating edges back to classic external shelf flow", () => {
    const fakeWindow = { dispatchEvent: vi.fn() } as unknown as Window;
    const ztools = { setExpendHeight: vi.fn(), hideMainWindow: vi.fn() } as unknown as ZToolsHost;
    const shelfWindows = { close: vi.fn() };
    const controller = createZToolsFloatingController({ ztools, window: fakeWindow, shelfWindows });

    expect(controller.handlePluginEnter({
      edge: "bottom",
      cancelStartupMirror: vi.fn(),
      onShelfHidden: vi.fn(),
      requestHistoryMirror: vi.fn(),
    })).toBe(false);
    expect(controller.handleEdgeSwitch("bottom")).toBe(false);
    expect(controller.handleEdgeSwitch("floating")).toBe(true);
  });
});

describe("renderer ztools-floating helpers", () => {
  it("detects embedded main window only when neither shelf nor panel query param is present", () => {
    expect(detectEmbeddedFloatingWindow(new URLSearchParams(""))).toBe(true);
    expect(detectEmbeddedFloatingWindow(new URLSearchParams("shelf=1&dock=bottom"))).toBe(false);
    expect(detectEmbeddedFloatingWindow(new URLSearchParams("panel=privacy"))).toBe(false);
  });

  it("computes 3-column vertical grid geometry accurately", () => {
    expect(floatingGridCardHeight(false)).toBe(186);
    expect(floatingGridCardHeight(true)).toBe(136);
    expect(floatingGridContentStyle(7, 198, 12)).toEqual({ height: "582px", width: "100%" });
    expect(floatingGridSlotStyle(0, 198).top).toBe("0px");
    expect(floatingGridSlotStyle(3, 198).top).toBe("198px");
    expect(floatingGridRowIndex(5)).toBe(1);
    expect(floatingGridLoadMoreThreshold(30, 198)).toBe(5 * 198);
    const range = floatingGridRange(12, 198, 0, 500);
    expect(range.start).toBe(0);
    expect(range.end).toBe(12);
  });

  it("syncs host search without echoing back to ZTools sub-input", () => {
    const syncHostSearch = vi.fn();
    const fakeDoc = { documentElement: { dataset: {} as Record<string, string> } };
    const listeners = new Map<string, EventListener>();
    const fakeWin = {
      addEventListener: (type: string, fn: EventListener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
      pasteboardPro: { syncHostSearch },
    } as unknown as Window;
    vi.stubGlobal("document", fakeDoc);
    vi.stubGlobal("window", fakeWin);

    try {
      setEmbeddedFloatingDataset(true);
      let currentQuery = "";
      const unbind = bindEmbeddedHostSearch(
        () => currentQuery,
        (next) => {
          currentQuery = next;
          syncQueryToHostSearch(next);
        },
        fakeWin,
      );

      listeners.get("pasteboard-pro:host-search")?.({
        detail: { text: "hello" },
      } as unknown as Event);
      expect(currentQuery).toBe("hello");
      expect(syncHostSearch).not.toHaveBeenCalled();

      syncQueryToHostSearch("type:text");
      expect(syncHostSearch).toHaveBeenCalledWith("type:text");
      unbind();
    } finally {
      setEmbeddedFloatingDataset(false);
      vi.unstubAllGlobals();
    }
  });
});
