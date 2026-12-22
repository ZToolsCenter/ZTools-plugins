import { type DockEdge, type Rect } from "@pasteboard-pro/design-tokens";
import { waitForWindowReadyScript } from "../window-ready";
import { applyWindowTopLevel, moveWindowToTop } from "./window-layer";
import type { ShelfUiVersion } from "./window-preferences";
import {
  HIDE_SHELF_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  type ShelfHiddenDetail,
} from "./window-channels";

export {
  HIDE_SHELF_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
};

export type ShelfDisplay = Readonly<{
  id: string | number;
  workArea: Rect;
  bounds?: Rect;
}>;

export type SavedShelfPlacement = Readonly<{
  displayId: string | number;
  edge: DockEdge;
}>;

// Per-open metadata sent immediately before any buffered history changes.
export type ShelfShownDetail = Readonly<{
  showSeq?: number;
  dockEdge?: DockEdge;
  uiVersion?: ShelfUiVersion;
  reused: boolean;
  hasPendingHistory?: boolean;
  supportsWarmHide?: boolean;
}>;

export type { ShelfHiddenDetail } from "./window-channels";

// The bridge adds a request ID if the renderer did not supply one.
export type HideShelfWindowOptions = ShelfHiddenDetail & Readonly<{
  restorePreviousWindow?: boolean;
}>;

export type BrowserWindowOptions = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
  useContentSize: true;
  transparent: boolean;
  backgroundColor: string;
  frame: false;
  hasShadow: boolean;
  alwaysOnTop: true;
  skipTaskbar: true;
  minimizable: false;
  maximizable: false;
  fullscreenable: false;
  resizable: boolean;
  show: false;
  webPreferences: Readonly<{
    preload: string;
    nodeIntegration: false;
    contextIsolation: false;
    backgroundThrottling: false;
  }>;
}>;

export interface BrowserWindowHandle {
  isDestroyed(): boolean;
  isFocused?(): boolean;
  isVisible?(): boolean;
  webContents: Readonly<{
    executeJavaScript(script: string): Promise<unknown>;
    send?(channel: string, ...args: unknown[]): void;
  }>;
  show(): void;
  hide?(): void;
  focus(): void;
  close(): void;
  setBounds(bounds: Rect, animate?: boolean): void;
  getBounds?(): Rect;
  setOpacity?(opacity: number): void;
  setContentProtection(enabled: boolean): void;
  setAlwaysOnTop?(flag: boolean, level?: "screen-saver"): void;
  moveTop?(): void;
}

export interface ShelfWindowHost {
  createBrowserWindow(
    url: string,
    options: BrowserWindowOptions,
    onReady?: () => void,
  ): BrowserWindowHandle;
  hideMainWindow(restorePreviousWindow?: boolean): void;
}

// Mutable intent while the renderer initializes.
export type ReadyWindowPendingState = {
  revealWhenReady: boolean;
  wasPrewarm: boolean;
};

const RESIZE_PAINT_FALLBACK_MS = 60;
const WAIT_FOR_PAINT_SCRIPT =
  "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))";

const requestedWindowBounds = new WeakMap<BrowserWindowHandle, BrowserWindowOptions>();

export function sameDisplayId(left: string | number, right: string | number): boolean {
  return String(left) === String(right);
}

export function buildShelfUrl(
  display: ShelfDisplay,
  edge: DockEdge,
  uiVersion: ShelfUiVersion,
): string {
  return `index.html?shelf=1&dock=${encodeURIComponent(edge)}&display=${encodeURIComponent(String(display.id))}&ui=${encodeURIComponent(uiVersion)}`;
}

export function resolveShelfPlacement(
  displays: readonly ShelfDisplay[],
  saved: Readonly<{ displayId: string | number; edge: DockEdge }> | undefined,
  fallbackDisplayId?: string | number,
): Readonly<{ display: ShelfDisplay; edge: DockEdge }> {
  if (displays.length === 0) throw new RangeError("At least one display is required");
  if (saved !== undefined) {
    const savedDisplay = displays.find((d) => sameDisplayId(d.id, saved.displayId));
    if (savedDisplay !== undefined) return { display: savedDisplay, edge: saved.edge };
  }
  const fallbackDisplay =
    fallbackDisplayId === undefined
      ? undefined
      : displays.find((d) => sameDisplayId(d.id, fallbackDisplayId));
  return { display: fallbackDisplay ?? displays[0]!, edge: "floating" };
}

export function getRequestedWindowBounds(
  handle: BrowserWindowHandle,
): BrowserWindowOptions | undefined {
  return requestedWindowBounds.get(handle);
}

export function boundsMatch(
  left: Readonly<Rect> | undefined,
  right: Readonly<Rect> | undefined,
): boolean {
  if (left === undefined || right === undefined) return false;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function dimensionsMatch(
  left: Readonly<Rect> | undefined,
  right: Readonly<Rect> | undefined,
): boolean {
  if (left === undefined || right === undefined) return false;
  return Math.abs(left.width - right.width) <= 1 && Math.abs(left.height - right.height) <= 1;
}

export function setWindowBounds(
  handle: BrowserWindowHandle,
  options: BrowserWindowOptions,
): void {
  if (handle.isDestroyed()) return;
  requestedWindowBounds.set(handle, options);
  handle.setBounds({
    x: options.x,
    y: options.y,
    width: options.width,
    height: options.height,
  }, false);
}

export function scheduleBoundsCorrection(
  handle: BrowserWindowHandle,
  options: BrowserWindowOptions,
): void {
  for (const delay of [50, 250, 750]) {
    const timer = globalThis.setTimeout(() => {
      if (handle.isDestroyed()) return;
      const target = requestedWindowBounds.get(handle) ?? options;
      const actual = handle.getBounds?.();
      if (actual !== undefined && boundsMatch(actual, target)) return;
      setWindowBounds(handle, target);
    }, delay);
    (timer as unknown as { unref?: () => void }).unref?.();
  }
}

export function sendWindowEvent(
  handle: BrowserWindowHandle | undefined,
  channel: string,
  detail?: unknown,
  knownAlive = false,
): void {
  if (handle === undefined || (!knownAlive && handle.isDestroyed())) return;
  if (typeof handle.webContents.send === "function") {
    try {
      if (detail === undefined) handle.webContents.send(channel);
      else handle.webContents.send(channel, detail);
      return;
    } catch {
      if (handle.isDestroyed()) return;
    }
  }
  const script =
    detail === undefined
      ? `window.dispatchEvent(new CustomEvent('${channel}'))`
      : `window.dispatchEvent(new CustomEvent('${channel}', { detail: ${JSON.stringify(detail).replaceAll("<", "\\u003c")} }))`;
  try {
    void Promise.resolve(handle.webContents.executeJavaScript(script)).catch(() => undefined);
  } catch {
    // Ignore synchronous executeJavaScript errors from closing handles.
  }
}

// On macOS, show() can move an off-primary-screen window even when its
// hidden bounds are correct. Materialize it at zero opacity, then correct the
// native frame after show/focus before exposing any pixels. Older hosts without
// opacity support still receive the immediate post-show correction.
/** Correct native placement while masked, optionally waiting for a resized frame.
 * @example revealWindow(handle, waitForPaint)
 */
export function revealWindow(handle: BrowserWindowHandle, waitForPaint?: () => void): void {
  applyWindowTopLevel(handle);
  handle.setOpacity?.(0);
  handle.show();
  handle.focus();
  moveWindowToTop(handle);
  const bounds = requestedWindowBounds.get(handle);
  if (bounds !== undefined) setWindowBounds(handle, bounds);
  if (waitForPaint) {
    waitForPaint();
  } else {
    handle.setOpacity?.(1);
  }
}

/** Position-only drift needs no repaint; size drift does.
 * @example revealWindowInPlace(handle, waitForPaint)
 */
export function revealWindowInPlace(handle: BrowserWindowHandle, waitForPaint: () => void): void {
  handle.setOpacity?.(0);
  handle.show();
  handle.focus();
  const target = requestedWindowBounds.get(handle);
  const actual = handle.getBounds?.();
  if (target !== undefined && actual !== undefined && !boundsMatch(actual, target)) {
    const resized = !dimensionsMatch(actual, target);
    setWindowBounds(handle, target);
    if (resized && typeof handle.setOpacity === "function") {
      waitForPaint();
      return;
    }
  }
  handle.setOpacity?.(1);
}

/** Race a resized frame against a fallback; cancellation never exposes pixels.
 * @example revealWindowAfterPaint(handle, controller.signal, isCurrent)
 */
export function revealWindowAfterPaint(
  handle: BrowserWindowHandle,
  signal: AbortSignal,
  shouldExpose: () => boolean,
): void {
  let settled = false;
  function finish(): void {
    if (settled) return;
    settled = true;
    globalThis.clearTimeout(fallbackTimer);
    signal.removeEventListener("abort", finish);
    if (!signal.aborted && shouldExpose() && !handle.isDestroyed()) {
      handle.setOpacity?.(1);
    }
  }

  const fallbackTimer = globalThis.setTimeout(finish, RESIZE_PAINT_FALLBACK_MS);
  signal.addEventListener("abort", finish);
  (fallbackTimer as unknown as { unref?: () => void }).unref?.();

  try {
    void Promise.resolve(handle.webContents.executeJavaScript(WAIT_FOR_PAINT_SCRIPT)).then(
      finish,
      finish,
    );
  } catch {
    finish();
  }
}

// Re-raise path when an already-visible shelf is explicitly opened again
// (e.g. to lift above an auxiliary panel at the same top layer).
export function revealWindowRaised(handle: BrowserWindowHandle): void {
  applyWindowTopLevel(handle);
  handle.show();
  handle.focus();
  moveWindowToTop(handle);
  handle.setOpacity?.(1);
}

/** Only the primary knows whether a failed renderer is still a hidden prewarm.
 * @example createReadyWindow(host, url, options, isCurrent, onReady, pending, onFailed)
 */
export function createReadyWindow(
  host: ShelfWindowHost,
  url: string,
  options: BrowserWindowOptions,
  isCurrent: (handle: BrowserWindowHandle) => boolean,
  onReady: (handle: BrowserWindowHandle, revealed: boolean, failed: boolean, supportsWarmHide: boolean) => void,
  pending: ReadyWindowPendingState = { revealWhenReady: true, wasPrewarm: false },
  onFailed?: (handle: BrowserWindowHandle) => void,
): BrowserWindowHandle {
  let waiting = false;
  const handle = host.createBrowserWindow(url, options, () => {
    if (waiting) return;
    waiting = true;
    // Also supports hosts that invoke the callback before returning the handle.
    queueMicrotask(async () => {
      if (handle.isDestroyed() || !isCurrent(handle)) return;
      try {
        const status = await handle.webContents.executeJavaScript(waitForWindowReadyScript);
        if (handle.isDestroyed() || !isCurrent(handle)) return;
        if (status === "error" && !pending.revealWhenReady) {
          onFailed?.(handle);
          handle.close();
          return;
        }
        onReady(handle, pending.revealWhenReady, status === "error", typeof handle.hide === "function");
        if (pending.revealWhenReady) revealWindow(handle);
      } catch (error) {
        // A closed/replaced window must never steal focus when its work settles.
        if (handle.isDestroyed() || !isCurrent(handle)) return;
        console.error("Paste window initialization failed", error);
        onFailed?.(handle);
        handle.close();
      }
    });
  });
  applyWindowTopLevel(handle);
  return handle;
}
