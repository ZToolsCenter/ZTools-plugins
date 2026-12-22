import { CLEAR_HISTORY_RESULT_CHANNEL, type HistoryClearReply } from "./history-clear-rpc";
import { HISTORY_RESULT_CHANNEL, type HistoryReply } from "./history-rpc";
import { type DockEdge } from "@pasteboard-pro/design-tokens";
import type { PasteStackChangedPayload } from "./paste-stack-store";
import { buildShelfWindowOptions } from "./window-presentation";
import type { ShelfUiVersion } from "./window-preferences";
import { HiddenHistoryCoalescer } from "./shelf-history-coalescer";
import {
  HIDE_SHELF_ACK_CHANNEL,
  type HideShelfAckDetail,
  HISTORY_CHANGED_CHANNEL,
  PASTE_STACK_CHANGED_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  WINDOW_PREFERENCES_CHANGED_CHANNEL,
} from "./window-channels";
import {
  boundsMatch,
  type ShelfShownDetail,
  buildShelfUrl,
  createReadyWindow,
  dimensionsMatch,
  getRequestedWindowBounds,
  revealWindow,
  revealWindowAfterPaint,
  revealWindowInPlace,
  revealWindowRaised,
  sameDisplayId,
  scheduleBoundsCorrection,
  sendWindowEvent,
  setWindowBounds,
  type BrowserWindowHandle,
  type ReadyWindowPendingState,
  type ShelfDisplay,
  type ShelfWindowHost,
} from "./window-dispatch";

export { buildPanelWindowOptions, buildShelfWindowOptions } from "./window-presentation";
export type { ShelfUiVersion } from "./window-preferences";
export {
  PanelWindowManager,
  type AuxiliaryPanel,
  type PanelRequest,
} from "./panel-window";
export {
  HIDE_SHELF_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  resolveShelfPlacement,
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  type BrowserWindowHandle,
  type BrowserWindowOptions,
  type HideShelfWindowOptions,
  type SavedShelfPlacement,
  type ShelfDisplay,
  type ShelfHiddenDetail,
  type ShelfShownDetail,
  type ShelfWindowHost,
} from "./window-dispatch";

export type OpenShelfOptions = Readonly<{
  edge: DockEdge;
  contentProtection: boolean;
  uiVersion?: ShelfUiVersion;
  skipHideMainWindow?: boolean;
}>;

export type NotifyHistoryChangedOptions = Readonly<{
  lowPriority?: boolean;
}>;

export class ShelfWindowManager {
  private readonly readyHandles = new WeakSet<BrowserWindowHandle>();
  private readonly revealedHandles = new WeakSet<BrowserWindowHandle>();
  private readonly pendingLoads = new WeakMap<BrowserWindowHandle, ReadyWindowPendingState>();
  private readonly hiddenHistory = new HiddenHistoryCoalescer();
  private current: BrowserWindowHandle | undefined;
  private currentEdge: DockEdge | undefined;
  private currentUiVersion: ShelfUiVersion | undefined;
  private currentDisplay: ShelfDisplay | undefined;
  private currentOptions: OpenShelfOptions | undefined;
  private currentContentProtection: boolean | undefined;
  private visible = false;
  private pendingReveal: AbortController | undefined;
  private showSeq = 0;
  private expandedHeight = 0;

  constructor(
    private readonly host: ShelfWindowHost,
    private readonly preloadPath = "preload.js",
  ) {}

  /** Retain the last open's identity through its hide and subsequent paste.
   * @example manager.getCurrentShowSeq()
   */
  getCurrentShowSeq(): number | undefined {
    return this.showSeq || undefined;
  }

  isLocallyVisible(): boolean {
    return this.current !== undefined && this.visible;
  }

  isVisible(): boolean {
    if (this.current === undefined || this.current.isDestroyed()) return false;
    if (!this.readyHandles.has(this.current)) return this.visible;
    if (typeof this.current.isVisible === "function") {
      try {
        return this.current.isVisible();
      } catch {
        return this.visible;
      }
    }
    return this.visible;
  }

  isOpen(): boolean {
    return this.isVisible();
  }

  toggle(display: ShelfDisplay, options: OpenShelfOptions): BrowserWindowHandle | undefined {
    if (this.current === undefined) {
      return this.openInternal(display, options, false);
    }
    if (this.current.isDestroyed()) {
      this.clearState();
      return this.openInternal(display, options, false);
    }
    if (this.visible) {
      let currentlyVisible = true;
      if (this.readyHandles.has(this.current) && typeof this.current.isVisible === "function") {
        try {
          currentlyVisible = this.current.isVisible();
        } catch {
          currentlyVisible = true;
        }
      }
      if (currentlyVisible) {
        this.hideKnownAlive();
        return undefined;
      }
      this.visible = false;
    }
    return this.openInternal(display, options, true);
  }

  prewarm(display: ShelfDisplay, options: OpenShelfOptions): BrowserWindowHandle {
    if (this.current !== undefined && !this.current.isDestroyed()) return this.current;
    this.clearState();
    return this.createShelf(display, options, false);
  }

  open(display: ShelfDisplay, options: OpenShelfOptions): BrowserWindowHandle {
    const alive = this.current !== undefined && !this.current.isDestroyed();
    if (!alive && this.current !== undefined) this.clearState();
    return this.openInternal(display, options, alive);
  }

  /** Share the ready/error handshake between cold opens and hidden prewarms.
   * @example this.createShelf(display, options, false)
   */
  private createShelf(display: ShelfDisplay, options: OpenShelfOptions, visible: boolean): BrowserWindowHandle {
    const uiVersion = options.uiVersion ?? "classic";
    const windowOptions = buildShelfWindowOptions(display, options.edge, this.preloadPath, uiVersion);
    const pending = { revealWhenReady: visible, wasPrewarm: !visible };
    const handle = createReadyWindow(
      this.host,
      buildShelfUrl(display, options.edge, uiVersion),
      windowOptions,
      (candidate) => this.current === candidate,
      (candidate, revealed, failed, warmHide) => this.handleWindowReady(candidate, revealed, failed, warmHide),
      pending,
      () => this.clearState(),
    );
    if (!visible) handle.setOpacity?.(0);
    this.pendingLoads.set(handle, pending);
    this.current = handle;
    this.currentEdge = options.edge;
    this.currentUiVersion = uiVersion;
    this.currentDisplay = display;
    this.currentOptions = options;
    this.currentContentProtection = options.contentProtection;
    this.visible = visible;
    setWindowBounds(handle, windowOptions);
    if (visible) scheduleBoundsCorrection(handle, windowOptions);
    handle.setContentProtection(options.contentProtection);
    return handle;
  }

  private hasAliveCurrent(): boolean {
    return this.current !== undefined && !this.current.isDestroyed();
  }

  private dispatchHistoryChanged(changes: readonly string[] | undefined): void {
    sendWindowEvent(this.current, HISTORY_CHANGED_CHANNEL, changes, true);
  }

  /** Arm the renderer's history barrier before flushing the buffered changes.
   * @example this.notifyShown(handle, true)
   */
  private notifyShown(handle: BrowserWindowHandle, reused: boolean, supportsWarmHide = typeof handle.hide === "function"): void {
    const detail: ShelfShownDetail = {
      supportsWarmHide,
      showSeq: this.showSeq,
      dockEdge: this.currentEdge!,
      uiVersion: this.currentUiVersion!,
      reused,
      ...(this.hiddenHistory.hasPending() ? { hasPendingHistory: true } : {}),
    };
    sendWindowEvent(handle, SHELF_SHOWN_CHANNEL, detail, true);
    this.hiddenHistory.flush((changes) => this.dispatchHistoryChanged(changes));
  }

  /** A visible error card is dismissible but never reusable.
   * @example this.handleWindowReady(handle, true, true)
   */
  private handleWindowReady(candidate: BrowserWindowHandle, revealed: boolean, failed: boolean, warmHide: boolean): void {
    if (!failed) this.readyHandles.add(candidate);
    this.pendingLoads.delete(candidate);
    this.visible = revealed;
    if (revealed) {
      this.revealedHandles.add(candidate);
      this.notifyShown(candidate, false, warmHide);
    } else {
      this.hiddenHistory.scheduleIfNeeded(
        () => this.hasAliveCurrent(),
        (changes) => this.dispatchHistoryChanged(changes),
      );
    }
  }

  private openInternal(
    display: ShelfDisplay,
    options: OpenShelfOptions,
    currentKnownAlive: boolean,
  ): BrowserWindowHandle {
    if (options.skipHideMainWindow !== true) this.host.hideMainWindow(false);
    const showSeq = ++this.showSeq;
    const uiVersion = options.uiVersion ?? "classic";
    const windowOptions = buildShelfWindowOptions(display, options.edge, this.preloadPath, uiVersion);
    if (
      currentKnownAlive &&
      this.current !== undefined &&
      this.currentEdge === options.edge &&
      this.currentUiVersion === uiVersion &&
      (this.readyHandles.has(this.current) || this.pendingLoads.has(this.current))
    ) {
      const handle = this.current;
      const wasVisible = this.visible;
      const previousBounds = getRequestedWindowBounds(handle);
      const sameDisplay =
        this.currentDisplay !== undefined && sameDisplayId(this.currentDisplay.id, display.id);
      const requestedMatches = sameDisplay && boundsMatch(previousBounds, windowOptions);
      const sameDimensions = dimensionsMatch(previousBounds, windowOptions);
      const canRevealInPlace = requestedMatches && this.revealedHandles.has(handle);
      const isReady = this.readyHandles.has(handle);
      const needsResizePaintWait =
        isReady && (!sameDimensions || this.pendingReveal !== undefined) && typeof handle.setOpacity === "function";

      this.cancelReveal();
      if (needsResizePaintWait) handle.setOpacity?.(0);
      if (!requestedMatches) {
        this.expandedHeight = 0;
        setWindowBounds(handle, windowOptions);
      }
      if (!canRevealInPlace) scheduleBoundsCorrection(handle, windowOptions);
      this.currentDisplay = display;
      this.currentOptions = options;
      if (this.currentContentProtection !== options.contentProtection) {
        handle.setContentProtection(options.contentProtection);
        this.currentContentProtection = options.contentProtection;
      }

      this.visible = true;
      if (isReady) {
        this.notifyShown(handle, true);
        this.revealedHandles.add(handle);
        const waitForPaint = () => {
          const controller = new AbortController();
          this.pendingReveal = controller;
          revealWindowAfterPaint(handle, controller.signal, () => {
            this.pendingReveal = undefined;
            return this.current === handle && this.visible && this.showSeq === showSeq;
          });
        };
        if (needsResizePaintWait) {
          revealWindow(handle, waitForPaint);
        } else if (!canRevealInPlace) {
          revealWindow(handle);
        } else if (wasVisible) {
          revealWindowRaised(handle);
        } else {
          revealWindowInPlace(handle, waitForPaint);
        }
      } else {
        this.pendingLoads.get(handle)!.revealWhenReady = true;
      }
      return handle;
    }

    if (currentKnownAlive && this.current !== undefined) this.current.close();
    this.clearState();
    return this.createShelf(display, options, true);
  }

  /** Supersede both paint completion and its fallback timer.
   * @example this.cancelReveal()
   */
  private cancelReveal(): void {
    this.pendingReveal?.abort();
    this.pendingReveal = undefined;
  }

  /** Reject stale opens and echo the child's dismissal ID before the ACK.
   * @example manager.hide(undefined, "req-1")
   */
  hide(expectedShowSeq?: number, requestId?: string): boolean {
    if (expectedShowSeq !== undefined && expectedShowSeq !== this.showSeq) return false;
    if (!this.hasAliveCurrent()) {
      this.close();
      return false;
    }
    const pending = this.pendingLoads.get(this.current!);
    if (!this.visible && pending?.revealWhenReady !== true && !this.isVisible()) return false;
    this.hideKnownAlive(expectedShowSeq, requestId);
    return true;
  }

  private hideKnownAlive(expectedShowSeq?: number, requestId?: string): void {
    this.cancelReveal();
    const handle = this.current;
    if (handle === undefined) return;
    if (typeof handle.hide !== "function" || (!this.readyHandles.has(handle) && !this.pendingLoads.has(handle))) {
      this.close();
      return;
    }
    this.visible = false;
    const pending = this.pendingLoads.get(handle);
    if (pending !== undefined) pending.revealWhenReady = false;
    handle.setOpacity?.(0);
    this.setExpandedHeight(0);
    try {
      handle.hide();
    } catch {
      this.close();
      return;
    }
    const detail = expectedShowSeq === undefined && requestId === undefined ? undefined : {
      ...(expectedShowSeq === undefined ? {} : { showSeq: expectedShowSeq }),
      ...(requestId === undefined ? {} : { requestId }),
    };
    sendWindowEvent(handle, SHELF_HIDDEN_CHANNEL, detail, true);
  }

  /** Acknowledge accepted and rejected requests even after the shelf is hidden.
   * @example manager.notifyHideAck({ requestId: "r1", hidden: true })
   */
  notifyHideAck(detail: HideShelfAckDetail): void {
    sendWindowEvent(this.current, HIDE_SHELF_ACK_CHANNEL, detail);
  }

  close(): void {
    if (this.hasAliveCurrent()) this.current!.close();
    this.clearState();
  }

  /** Leave a retained, visible shelf unmasked when aborting its paint wait.
   * @example manager.dispose()
   */
  dispose(): void {
    const restoreOpacity = this.visible && this.pendingReveal !== undefined;
    this.cancelReveal();
    if (restoreOpacity && this.current && !this.current.isDestroyed()) this.current.setOpacity?.(1);
    this.hiddenHistory.clear();
    if (this.current !== undefined && !this.visible && !this.current.isDestroyed()) {
      this.current.close();
      this.clearState();
    }
  }

  private clearState(): void {
    this.cancelReveal();
    this.hiddenHistory.clear();
    this.current = undefined;
    this.currentEdge = undefined;
    this.currentUiVersion = undefined;
    this.currentDisplay = undefined;
    this.currentOptions = undefined;
    this.currentContentProtection = undefined;
    this.visible = false;
    this.expandedHeight = 0;
  }

  setExpandedHeight(extraHeight: number): void {
    if (typeof extraHeight !== "number" || !Number.isFinite(extraHeight) || extraHeight < 0) return;
    if (this.expandedHeight === extraHeight) return;
    if (!this.hasAliveCurrent() || this.currentDisplay === undefined || this.currentOptions === undefined) {
      return;
    }
    if (extraHeight > 0 && !this.visible) return;
    this.expandedHeight = extraHeight;
    setWindowBounds(
      this.current!,
      buildShelfWindowOptions(
        this.currentDisplay,
        this.currentOptions.edge,
        this.preloadPath,
        this.currentOptions.uiVersion ?? "classic",
        extraHeight,
      ),
    );
  }

  setContentProtection(enabled: boolean): void {
    this.currentContentProtection = enabled;
    if (this.hasAliveCurrent()) this.current!.setContentProtection(enabled);
  }

  notifyClearHistoryResult(result: HistoryClearReply): void {
    sendWindowEvent(this.current, CLEAR_HISTORY_RESULT_CHANNEL, result);
  }

  notifyHistoryResult(result: HistoryReply): void {
    sendWindowEvent(this.current, HISTORY_RESULT_CHANNEL, result);
  }

  notifyHistoryChanged(
    changes?: readonly string[],
    options?: NotifyHistoryChangedOptions,
  ): void {
    if (!this.hasAliveCurrent()) return;
    const isReady = this.readyHandles.has(this.current!);
    const isPrewarmPending = !isReady && this.pendingLoads.get(this.current!)?.wasPrewarm === true;
    if (this.visible && !isPrewarmPending) {
      if (this.hiddenHistory.hasPending()) {
        this.hiddenHistory.accumulate(changes);
        this.hiddenHistory.flush((batched) => this.dispatchHistoryChanged(batched));
        return;
      }
      this.hiddenHistory.cancelTimer();
      this.dispatchHistoryChanged(changes);
      return;
    }
    if (changes !== undefined && changes.length === 0) return;
    this.hiddenHistory.accumulate(changes);
    if (options?.lowPriority === true) return;
    if (!isReady) {
      this.hiddenHistory.markNeedsTimer();
      return;
    }
    this.hiddenHistory.schedule(
      () => this.hasAliveCurrent(),
      (batched) => this.dispatchHistoryChanged(batched),
    );
  }

  notifyWindowPreferencesChanged(): void {
    sendWindowEvent(this.current, WINDOW_PREFERENCES_CHANGED_CHANNEL);
  }

  notifyPrivacySettingsChanged(): void {
    sendWindowEvent(this.current, PRIVACY_SETTINGS_CHANGED_CHANNEL);
  }

  notifyPinboardsChanged(): void {
    sendWindowEvent(this.current, PINBOARDS_CHANGED_CHANNEL);
  }

  /** Keep the write identity intact for both IPC and direct DOM delivery.
   * @example shelfWindows.notifyPasteStackChanged({ state, senderId, writeSeq })
   */
  notifyPasteStackChanged(payload: PasteStackChangedPayload): void {
    sendWindowEvent(this.current, PASTE_STACK_CHANGED_CHANNEL, payload);
  }
}
