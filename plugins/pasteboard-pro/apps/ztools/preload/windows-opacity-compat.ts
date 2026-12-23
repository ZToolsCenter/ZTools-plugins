import type { BrowserWindowHandle, ShelfWindowHost } from "./window-dispatch";

/**
 * On Windows, ZTools appends `--disable-gpu-compositing` (software compositing),
 * where Chromium paints `transparent: true` windows via Win32 `UpdateLayeredWindow`.
 * Calling `BrowserWindow.setOpacity()` invokes `SetLayeredWindowAttributes(LWA_ALPHA)`,
 * which permanently disables subsequent `UpdateLayeredWindow` frames and makes the
 * window completely invisible.
 *
 * Masking `setOpacity` on Windows transparent window handles lets `ShelfWindowManager`
 * fall back cleanly to its existing non-opacity reveal path without affecting macOS/Linux
 * or opaque auxiliary panels.
 *
 * @example const shelfHost = createWindowsTransparentWindowHost(ztools, platform)
 */
export function createWindowsTransparentWindowHost(
  host: ShelfWindowHost,
  platform: NodeJS.Platform,
): ShelfWindowHost {
  if (platform !== "win32") return host;
  return {
    hideMainWindow: (restorePreviousWindow) => host.hideMainWindow(restorePreviousWindow),
    createBrowserWindow: (url, options, onReady) => {
      const handle = host.createBrowserWindow(url, options, onReady);
      if (!options.transparent || typeof handle.setOpacity !== "function") {
        return handle;
      }
      return new Proxy<BrowserWindowHandle>(handle, {
        get(target, prop, receiver) {
          if (prop === "setOpacity") return undefined;
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
        has(target, prop) {
          if (prop === "setOpacity") return false;
          return Reflect.has(target, prop);
        },
      });
    },
  };
}
