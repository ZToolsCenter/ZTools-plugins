import { describe, expect, it, vi } from "vitest";

import {
  buildPanelWindowOptions,
  buildShelfWindowOptions,
  ShelfWindowManager,
  type BrowserWindowHandle,
  type ShelfWindowHost,
} from "../preload/window";
import { createWindowsTransparentWindowHost } from "../preload/windows-opacity-compat";

const primaryDisplay = {
  id: "primary",
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

function createFakeHandle() {
  let destroyed = false;
  let visible = false;
  const setOpacity = vi.fn();
  const handle: BrowserWindowHandle = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    webContents: {
      executeJavaScript: vi.fn(async () => "ok"),
      send: vi.fn(),
    },
    show: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    focus: vi.fn(),
    close: vi.fn(() => {
      destroyed = true;
      visible = false;
    }),
    setBounds: vi.fn(),
    getBounds: vi.fn(() => ({ x: 0, y: 720, width: 1920, height: 360 })),
    setOpacity,
    setContentProtection: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    moveTop: vi.fn(),
  };
  return { handle, setOpacity };
}

describe("createWindowsTransparentWindowHost", () => {
  it("masks setOpacity on win32 transparent shelf windows during prewarm, reveal, and hide", async () => {
    const { handle, setOpacity } = createFakeHandle();
    let onReady: (() => void) | undefined;
    const rawHost: ShelfWindowHost = {
      hideMainWindow: vi.fn(),
      createBrowserWindow: vi.fn((_url, _options, callback) => {
        onReady = callback;
        return handle;
      }),
    };

    const wrappedHost = createWindowsTransparentWindowHost(rawHost, "win32");
    const manager = new ShelfWindowManager(wrappedHost);

    manager.prewarm(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    onReady?.();
    await vi.waitFor(() => expect(handle.webContents.executeJavaScript).toHaveBeenCalledTimes(1));

    manager.open(primaryDisplay, { edge: "bottom", uiVersion: "modern", contentProtection: false });
    expect(handle.show).toHaveBeenCalledTimes(1);

    manager.hide();
    expect(handle.hide).toHaveBeenCalledTimes(1);
    expect(setOpacity).not.toHaveBeenCalled();
  });

  it("preserves setOpacity on win32 opaque windows", () => {
    const { handle, setOpacity } = createFakeHandle();
    const rawHost: ShelfWindowHost = {
      hideMainWindow: vi.fn(),
      createBrowserWindow: vi.fn(() => handle),
    };

    const wrappedHost = createWindowsTransparentWindowHost(rawHost, "win32");
    const opaqueOptions = buildPanelWindowOptions(primaryDisplay, "whatsnew", "preload.js");
    const created = wrappedHost.createBrowserWindow("index.html?panel=whatsnew", opaqueOptions);

    expect(typeof created.setOpacity).toBe("function");
    created.setOpacity?.(1);
    expect(setOpacity).toHaveBeenCalledWith(1);
  });

  it("keeps original host untouched on macOS and Linux", () => {
    const { handle } = createFakeHandle();
    const rawHost: ShelfWindowHost = {
      hideMainWindow: vi.fn(),
      createBrowserWindow: vi.fn(() => handle),
    };

    expect(createWindowsTransparentWindowHost(rawHost, "darwin")).toBe(rawHost);
    expect(createWindowsTransparentWindowHost(rawHost, "linux")).toBe(rawHost);

    const shelfOptions = buildShelfWindowOptions(primaryDisplay, "bottom", "preload.js", "modern");
    const created = createWindowsTransparentWindowHost(rawHost, "darwin").createBrowserWindow(
      "index.html?shelf=1",
      shelfOptions,
    );
    expect(typeof created.setOpacity).toBe("function");
  });
});
