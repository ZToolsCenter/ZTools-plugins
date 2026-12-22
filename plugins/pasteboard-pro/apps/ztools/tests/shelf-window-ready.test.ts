import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShelfWindowManager } from "../preload/window";
import { markWindowReady, waitForWindowReadyScript } from "../window-ready";

const display = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
const options = { edge: "bottom", contentProtection: false } as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("shelf renderer readiness handshake", () => {
  it.each(["ok", "error"] as const)("reports %s before and after DOM-ready script installation", async (status) => {
    const document = { documentElement: { dataset: {} as Record<string, string> } };
    const window = new EventTarget();
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
    const wait = () => runInNewContext(waitForWindowReadyScript, { document, window });
    const early = wait();
    if (status === "ok") markWindowReady();
    else markWindowReady(status);
    expect(document.documentElement.dataset.pasteboardReady).toBe(status);
    expect(await early).toBe(status);
    expect(await wait()).toBe(status);
    document.documentElement.dataset.pasteboardReady = "true";
    expect(await wait()).toBe("ok");
  });

  it.each(["hidden prewarm", "promoted prewarm", "cold open"])("never caches a failed %s", async (mode) => {
    vi.useFakeTimers();
    let resolve!: (status: string) => void;
    const ready = new Promise<string>((done) => { resolve = done; });
    const manager = new ShelfWindowManager({
      hideMainWindow: vi.fn(),
      createBrowserWindow(_url, _options, domReady) {
        domReady?.();
        return {
          isDestroyed: () => false,
          webContents: { executeJavaScript: () => ready, send: vi.fn() },
          show: vi.fn(), focus: vi.fn(), close: vi.fn(), hide: vi.fn(),
          setBounds: vi.fn(), setContentProtection: vi.fn(), setOpacity: vi.fn(),
        };
      },
    });
    const handle = mode === "cold open" ? manager.open(display, options) : manager.prewarm(display, options);
    await Promise.resolve();
    if (mode === "promoted prewarm") expect(manager.open(display, options)).toBe(handle);
    resolve("error");
    await Promise.resolve();
    if (mode === "hidden prewarm") {
      expect(handle.close).toHaveBeenCalledOnce();
      expect(handle.show).not.toHaveBeenCalled();
      expect(manager.isLocallyVisible()).toBe(false);
    } else {
      expect(handle.close).not.toHaveBeenCalled();
      expect(handle.show).toHaveBeenCalledOnce();
      expect(handle.setOpacity).toHaveBeenLastCalledWith(1);
      expect(manager.isLocallyVisible()).toBe(true);
    }
    // Even a host that still reports isDestroyed() === false must create a new shelf.
    expect(manager.open(display, options)).not.toBe(handle);
    manager.close();
  });
});
