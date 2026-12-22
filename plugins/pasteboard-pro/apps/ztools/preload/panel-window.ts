import { CLEAR_HISTORY_RESULT_CHANNEL, type HistoryClearReply } from "./history-clear-rpc";
import { HISTORY_CHANGED_CHANNEL } from "./window-channels";
import { buildPanelWindowOptions } from "./window-presentation";
import {
  createReadyWindow,
  revealWindow,
  scheduleBoundsCorrection,
  sendWindowEvent,
  setWindowBounds,
  type BrowserWindowHandle,
  type ShelfDisplay,
  type ShelfWindowHost,
} from "./window-dispatch";

export type AuxiliaryPanel = "privacy" | "sync" | "preview" | "editor" | "whatsnew";

export type PanelRequest = Readonly<{
  panel: AuxiliaryPanel;
  params?: Readonly<Record<string, string>>;
}>;

export class PanelWindowManager {
  private readonly readyHandles = new WeakSet<BrowserWindowHandle>();
  private current: Readonly<{ key: string; handle: BrowserWindowHandle }> | undefined;

  constructor(
    private readonly host: ShelfWindowHost,
    private readonly preloadPath = "preload.js",
  ) {}

  open(display: ShelfDisplay, request: PanelRequest): BrowserWindowHandle {
    const params = new URLSearchParams({
      panel: request.panel,
      display: String(display.id),
      ...request.params,
    });
    const key = params.toString();
    const windowOptions = buildPanelWindowOptions(display, request.panel, this.preloadPath);
    if (this.current !== undefined && this.current.key === key && !this.current.handle.isDestroyed()) {
      setWindowBounds(this.current.handle, windowOptions);
      scheduleBoundsCorrection(this.current.handle, windowOptions);
      if (this.readyHandles.has(this.current.handle)) revealWindow(this.current.handle);
      return this.current.handle;
    }
    if (this.current !== undefined && !this.current.handle.isDestroyed()) {
      this.current.handle.close();
    }
    const handle = createReadyWindow(
      this.host,
      `index.html?${params.toString()}`,
      windowOptions,
      (candidate) => this.current?.handle === candidate,
      (candidate) => this.readyHandles.add(candidate),
    );
    this.current = { key, handle };
    setWindowBounds(handle, windowOptions);
    scheduleBoundsCorrection(handle, windowOptions);
    return handle;
  }

  notifyHistoryChanged(): void {
    sendWindowEvent(this.current?.handle, HISTORY_CHANGED_CHANNEL);
  }

  notifyClearHistoryResult(result: HistoryClearReply): void {
    sendWindowEvent(this.current?.handle, CLEAR_HISTORY_RESULT_CHANNEL, result);
  }
}
