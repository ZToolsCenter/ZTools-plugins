import type { DockEdge } from "@pasteboard-pro/design-tokens";
import type { HideShelfWindowOptions, ShelfWindowManager } from "./window";
import type { ZToolsHost } from "./ztools-preload-contracts";

export const FLOATING_DOCK_EDGE: DockEdge = "floating";
export const EMBEDDED_FLOATING_HEIGHT = 540;
export const HOST_SEARCH_EVENT = "pasteboard-pro:host-search";
export const FLOATING_ENTER_EVENT = "pasteboard-pro:floating-enter";

export function isFloatingDockEdge(edge: unknown): edge is "floating" {
  return edge === FLOATING_DOCK_EDGE;
}

export function isSupportedDockEdge(edge: unknown): edge is DockEdge {
  return (
    edge === "top" ||
    edge === "bottom" ||
    edge === "left" ||
    edge === "right" ||
    edge === FLOATING_DOCK_EDGE
  );
}

export interface ZToolsFloatingController {
  attachHostSubInput(): void;
  syncHostSearchValue(text: string): void;
  focusHostSearch(): void;
  handlePluginEnter(input: Readonly<{
    edge: DockEdge;
    parameter?: unknown;
    cancelStartupMirror: () => void;
    cancelDeferredMirror: () => void;
    requestHistoryMirror: () => void;
  }>): boolean;
  shouldSkipExternalPrewarm(edge: DockEdge): boolean;
  handleEdgeSwitch(edge: DockEdge): boolean;
  handleSetShelfExpanded(isPrimaryWindow: boolean, fallback: () => void): void;
  handleHideShelfWindow(
    isPrimaryWindow: boolean,
    options: HideShelfWindowOptions | undefined,
    fallback: () => Promise<boolean>,
  ): Promise<boolean>;
}

/**
 * Encapsulates ZTools main-window embedded floating mode lifecycle so the
 * classic four-edge external shelf code remains isolated and untouched.
 */
export function createZToolsFloatingController(input: Readonly<{
  ztools: ZToolsHost;
  window: Window;
  shelfWindows: Pick<ShelfWindowManager, "close">;
}>): ZToolsFloatingController {
  const { ztools, window, shelfWindows } = input;
  let lastHostSubInputText = "";

  function attachHostSubInput(): void {
    if (typeof ztools.setSubInput !== "function") return;
    ztools.setSubInput(
      (details) => {
        const text =
          details !== null &&
          typeof details === "object" &&
          "text" in details &&
          typeof (details as { text?: unknown }).text === "string"
            ? (details as { text: string }).text
            : "";
        lastHostSubInputText = text;
        window.dispatchEvent(new CustomEvent(HOST_SEARCH_EVENT, { detail: { text } }));
      },
      "搜索剪贴板历史",
      true,
    );
  }

  function syncHostSearchValue(text: string): void {
    const normalized = typeof text === "string" ? text : "";
    if (normalized === lastHostSubInputText) return;
    lastHostSubInputText = normalized;
    try {
      ztools.setSubInputValue?.(normalized);
    } catch {
      // Ignore hosts without sub-input value syncing.
    }
  }

  function focusHostSearch(): void {
    try {
      ztools.subInputFocus?.();
    } catch {
      // Ignore hosts without sub-input focus support.
    }
  }

  function handlePluginEnter(args: Readonly<{
    edge: DockEdge;
    parameter?: unknown;
    cancelStartupMirror: () => void;
    cancelDeferredMirror: () => void;
    requestHistoryMirror: () => void;
  }>): boolean {
    if (!isFloatingDockEdge(args.edge)) return false;
    try {
      shelfWindows.close();
    } catch {
      // Ignore close errors when switching from an external shelf window.
    }
    ztools.setExpendHeight?.(EMBEDDED_FLOATING_HEIGHT);
    attachHostSubInput();
    args.cancelStartupMirror();
    args.cancelDeferredMirror();
    args.requestHistoryMirror();
    window.dispatchEvent(new CustomEvent(FLOATING_ENTER_EVENT, { detail: args.parameter }));
    return true;
  }

  function shouldSkipExternalPrewarm(edge: DockEdge): boolean {
    return isFloatingDockEdge(edge);
  }

  function handleEdgeSwitch(edge: DockEdge): boolean {
    if (!isFloatingDockEdge(edge)) return false;
    try {
      shelfWindows.close();
    } catch {
      // Ignore close errors when tearing down an external shelf window.
    }
    ztools.setExpendHeight?.(EMBEDDED_FLOATING_HEIGHT);
    return true;
  }

  function handleSetShelfExpanded(isPrimaryWindow: boolean, fallback: () => void): void {
    if (isPrimaryWindow) {
      // Embedded floating mode already fills the 540px ZTools main window.
      return;
    }
    fallback();
  }

  async function handleHideShelfWindow(
    isPrimaryWindow: boolean,
    options: HideShelfWindowOptions | undefined,
    fallback: () => Promise<boolean>,
  ): Promise<boolean> {
    if (isPrimaryWindow) {
      ztools.hideMainWindow(options?.restorePreviousWindow !== false);
      return true;
    }
    return fallback();
  }

  return {
    attachHostSubInput,
    syncHostSearchValue,
    focusHostSearch,
    handlePluginEnter,
    shouldSkipExternalPrewarm,
    handleEdgeSwitch,
    handleSetShelfExpanded,
    handleHideShelfWindow,
  };
}
