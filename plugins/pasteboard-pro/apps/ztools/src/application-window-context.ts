import { ref } from "vue";
import type { DockEdge } from "@pasteboard-pro/design-tokens";
import type { ShelfUiVersion } from "../preload/window-preferences";
import type { RevealHistoryBarrier } from "./shelf-reveal-history";
import { resolveShortcutPlatform } from "./platform-shortcuts";
import { createShelfDragLifecycle } from "./shelf-drag-lifecycle";
import {
  detectEmbeddedFloatingWindow,
  setEmbeddedFloatingDataset,
} from "./ztools-floating";

// A paste owns only the generation in which it started and its own dismissal.
export type ShelfSession = {
  generation: number;
  readonly showSeq: number | undefined;
  isCurrent(): boolean;
};

// Use an explicit sequence when dismissing after an asynchronous action.
export type DismissShelfOptions = Readonly<{
  showSeq?: number | undefined;
  restorePreviousWindow?: boolean;
  forceClose?: boolean;
}>;

export function createApplicationWindowContext() {
  const params = new URLSearchParams(window.location.search);
  const panel = params.get("panel");
  const panelMode =
    panel === "privacy" ||
      panel === "sync" ||
      panel === "preview" ||
      panel === "editor" ||
      panel === "whatsnew"
      ? panel
      : undefined;
  const isEmbeddedFloating = detectEmbeddedFloatingWindow(params);
  setEmbeddedFloatingDataset(isEmbeddedFloating);
  const isShelfMode = isEmbeddedFloating
    ? panelMode === undefined
    : params.get("shelf") === "1";
  const hostCompatibility = window.pasteboardPro?.getHostCompatibility();
  const requiresHostUpgrade = hostCompatibility?.supported === false;
  const platformCapabilities = window.pasteboardPro?.getPlatformCapabilities();
  const shortcutPlatform = resolveShortcutPlatform(
    platformCapabilities?.platform,
  );
  const supportsScreenCapture =
    platformCapabilities?.supportsScreenCapture === true;
  const dockValue = params.get("dock");
  const edge: DockEdge =
    dockValue === "top" ||
      dockValue === "bottom" ||
      dockValue === "left" ||
      dockValue === "right"
      ? dockValue
      : isEmbeddedFloating
        ? "bottom"
        : "floating";
  const uiParam = params.get("ui");
  const initialUiVersion: ShelfUiVersion | undefined =
    uiParam === "classic" || uiParam === "modern" ? uiParam : undefined;

  const pointerReorderActive = ref(false);
  const interaction: {
    shelfHasFocused: boolean;
    nativeDialogOpen: boolean;
    activeShowSeq: number | undefined;
    forceCloseOnDismiss: boolean;
    sessionGeneration: number;
    pendingHistory: RevealHistoryBarrier | undefined;
    historyFresh: boolean;
    supportsWarmHide: boolean;
    shelfHidden: boolean;
  } = {
    shelfHasFocused: false,
    nativeDialogOpen: false,
    activeShowSeq: undefined,
    forceCloseOnDismiss: requiresHostUpgrade,
    sessionGeneration: 0,
    pendingHistory: undefined,
    historyFresh: true,
    supportsWarmHide: window.pasteboardPro?.hideShelfWindow !== undefined,
    shelfHidden: isEmbeddedFloating ? false : isShelfMode && !document.hasFocus(),
  };

  function canHideShelfWithoutClosing(): boolean {
    return (
      isShelfMode &&
      interaction.supportsWarmHide &&
      window.pasteboardPro?.hideShelfWindow !== undefined &&
      !interaction.forceCloseOnDismiss &&
      !requiresHostUpgrade
    );
  }

  let dismissOwner: { session: ShelfSession; requestId: string } | undefined;

  /** Bind asynchronous work to the current open, even if a sequence is unavailable.
   * @example const session = captureSession()
   */
  function captureSession(): ShelfSession {
    return {
      generation: interaction.sessionGeneration,
      showSeq: interaction.activeShowSeq,
      isCurrent() { return this.generation === interaction.sessionGeneration; },
    };
  }

  /** Only the primary's matching hidden notification can advance the dismiss owner.
   * @example advanceSession(hiddenDetail?.showSeq, hiddenDetail?.requestId)
   */
  function advanceSession(hiddenSeq?: number, requestId?: string): void {
    const owner = dismissOwner;
    dismissOwner = undefined;
    interaction.sessionGeneration += 1;
    // Older primaries only echoed showSeq. Never infer ownership from two absent IDs.
    const matches = requestId !== undefined
      ? requestId === owner?.requestId
      : hiddenSeq !== undefined && hiddenSeq === owner?.session.showSeq;
    if (owner && matches) owner.session.generation = interaction.sessionGeneration;
    interaction.pendingHistory?.settle(false);
  }

  /** Await confirmation before permitting clipboard writes; legacy callers close after paste.
   * @example await dismissShelf({ showSeq: 2, restorePreviousWindow: true }, session)
   */
  async function dismissShelf(options?: DismissShelfOptions, owner?: ShelfSession): Promise<boolean> {
    if (!isShelfMode || (owner && !owner.isCurrent())) return false;
    const showSeq = options?.showSeq ?? interaction.activeShowSeq;
    advanceSession();
    const generation = interaction.sessionGeneration;
    const wasFocused = interaction.shelfHasFocused;
    interaction.shelfHasFocused = false;
    if (options?.forceClose || !canHideShelfWithoutClosing() || !window.pasteboardPro?.hideShelfWindow) {
      window.close();
      return true;
    }
    const request = owner ? { session: owner, requestId: crypto.randomUUID() } : undefined;
    if (owner) owner.generation = generation;
    dismissOwner = request;
    interaction.shelfHidden = true;
    let hidden = false;
    try {
      hidden = await window.pasteboardPro.hideShelfWindow({
        ...(request && { requestId: request.requestId }),
        ...(showSeq === undefined ? {} : { showSeq }),
        ...(options?.restorePreviousWindow ? { restorePreviousWindow: true } : {}),
      });
      return hidden === true;
    } catch {
      return false;
    } finally {
      if (dismissOwner === request) dismissOwner = undefined;
      if (generation === interaction.sessionGeneration) {
        interaction.shelfHidden = hidden;
        interaction.shelfHasFocused = !hidden && wasFocused;
      }
    }
  }

  const shelfDrag = createShelfDragLifecycle(
    () => { void dismissShelf(); },
    () => document.hasFocus(),
  );
  return {
    params, panelMode, isEmbeddedFloating, isShelfMode, hostCompatibility, requiresHostUpgrade,
    platformCapabilities, shortcutPlatform, supportsScreenCapture, edge,
    initialUiVersion, pointerReorderActive, shelfDrag, interaction,
    canHideShelfWithoutClosing, dismissShelf, captureSession, advanceSession,
  };
}
export type ApplicationWindowContext = ReturnType<typeof createApplicationWindowContext>;
