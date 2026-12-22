import type { GlobalPasteHook, GlobalPasteRequestContext } from "./paste-stack-key-hook";
import {
  PasteStackMonitorError,
  createPasteStackMonitorError,
  isPermanentMonitorFailure,
  normalizeMonitorError,
  type GlobalPasteHookStopReason,
  type PasteStackMonitorStatus,
} from "./paste-stack-monitor-protocol";

/** Collaborators for managing global paste hook startup, backoff, and teardown. */
export type PasteStackHookLifecycleInput = Readonly<{
  hook: GlobalPasteHook | undefined;
  hasItems: () => boolean;
  onPasteRequest: (context?: GlobalPasteRequestContext) => boolean;
  canConsume: () => boolean;
  onPasteError: (error: Error, requestId?: string) => void;
}>;

/** Manages global paste hook startup readiness, permission blocking, and backoff restarts. */
export class PasteStackHookLifecycle {
  private readonly hook: GlobalPasteHook | undefined;
  private readonly hasItems: () => boolean;
  private readonly onPasteRequest: (context?: GlobalPasteRequestContext) => boolean;
  private readonly canConsume: () => boolean;
  private readonly onPasteError: (error: Error, requestId?: string) => void;

  private started = false;
  private ready = false;
  private startupPromise: Promise<void> | undefined;
  private lastError: PasteStackMonitorError | undefined;
  private restartTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  private stopTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  private restartAttempt = 0;
  private blockedForPermission = false;
  private disposed = false;

  constructor(input: PasteStackHookLifecycleInput) {
    this.hook = input.hook;
    this.hasItems = input.hasItems;
    this.onPasteRequest = input.onPasteRequest;
    this.canConsume = input.canConsume;
    this.onPasteError = input.onPasteError;
  }

  get hasHook(): boolean {
    return this.hook !== undefined;
  }

  /** Report current monitor lifecycle state for diagnostics and renderer status.
   * @example const status = hookLifecycle.getStatus()
   */
  getStatus(): PasteStackMonitorStatus {
    if (this.started && this.ready) return { state: "ready" };
    if (this.startupPromise !== undefined) return { state: "starting" };
    if (this.lastError !== undefined) {
      return {
        state: "unavailable",
        reason: this.lastError.reason,
        message: this.lastError.message,
      };
    }
    return { state: "idle" };
  }

  resetForReplace(): void {
    this.blockedForPermission = false;
    this.restartAttempt = 0;
  }

  cancelPendingStop(): void {
    this.stopTimer = this.cancelTimer(this.stopTimer);
  }

  recordPasteAttempt(): void {
    this.restartAttempt = 0;
  }

  /** Record a startup error and mark permanent failures as permission-blocked.
   * @example const monitorError = hookLifecycle.recordStartupFailure(error)
   */
  recordStartupFailure(error: unknown): PasteStackMonitorError {
    const monitorError = normalizeMonitorError(error);
    this.lastError = monitorError;
    if (isPermanentMonitorFailure(monitorError.reason)) {
      this.blockedForPermission = true;
    }
    return monitorError;
  }

  /** Start the hook if needed and await its readiness handshake.
   * @example await hookLifecycle.ensureReady()
   */
  async ensureReady(): Promise<void> {
    const startup = this.start();
    if (startup !== undefined) await startup;
  }

  /** Reconcile hook running state with whether queued items exist.
   * @example hookLifecycle.sync()
   */
  sync(): void {
    if (this.disposed) return;
    const shouldStart = this.hasItems() && this.hook !== undefined && !this.blockedForPermission;
    if (shouldStart && !this.started) {
      const startup = this.start();
      startup?.catch((error: unknown) => {
        const monitorError = normalizeMonitorError(error);
        this.lastError = monitorError;
        this.handleStopped(monitorError.reason, monitorError.message);
      });
    } else if (!shouldStart && this.started) {
      this.stop();
    }
  }

  /** Defer hook sync briefly so pending stdin replies and simulated pastes flush before stop/kill.
   * @example hookLifecycle.scheduleSync()
   */
  scheduleSync(): void {
    if (this.disposed) return;
    this.stopTimer = this.cancelTimer(this.stopTimer);
    this.stopTimer = globalThis.setTimeout(() => {
      this.stopTimer = undefined;
      if (this.disposed) return;
      if (!this.hasItems() && this.hook?.hasPendingSimulatedPastes?.()) {
        this.scheduleSync();
        return;
      }
      this.sync();
    }, 100);
  }

  retry(): void {
    this.blockedForPermission = false;
    this.restartAttempt = 0;
    this.sync();
  }

  stop(): void {
    this.startupPromise = undefined;
    this.ready = false;
    if (this.started) {
      this.started = false;
      this.hook?.stop();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.restartTimer = this.cancelTimer(this.restartTimer);
    this.stopTimer = this.cancelTimer(this.stopTimer);
    this.stop();
  }

  private cancelTimer(timer: ReturnType<typeof globalThis.setTimeout> | undefined): undefined {
    if (timer !== undefined) globalThis.clearTimeout(timer);
    return undefined;
  }

  private start(): Promise<void> | undefined {
    if (this.hook === undefined) return undefined;
    if (this.started && this.ready) return undefined;
    if (this.startupPromise !== undefined) return this.startupPromise;

    this.restartTimer = this.cancelTimer(this.restartTimer);
    this.started = true;
    this.ready = false;
    let startResult: void | Promise<void>;
    try {
      startResult = this.hook.start(
        (context) => this.onPasteRequest(context),
        (reason, detail) => this.handleStopped(reason, detail),
        {
          canConsume: () => this.canConsume(),
          onPasteError: (error, requestId) => this.onPasteError(error, requestId),
        },
      );
    } catch (error) {
      this.started = false;
      this.ready = false;
      return Promise.reject(normalizeMonitorError(error));
    }

    if (startResult === undefined) {
      this.ready = true;
      this.lastError = undefined;
      return undefined;
    }

    const tracked = Promise.resolve(startResult).then(
      () => {
        if (this.startupPromise === tracked) {
          this.startupPromise = undefined;
          this.ready = true;
          this.lastError = undefined;
        }
      },
      (error: unknown) => {
        if (this.startupPromise === tracked) {
          this.startupPromise = undefined;
          this.started = false;
          this.ready = false;
        }
        throw error;
      },
    );
    this.startupPromise = tracked;
    return tracked;
  }

  private handleStopped(reason: GlobalPasteHookStopReason, detail?: string): void {
    this.started = false;
    this.ready = false;
    this.startupPromise = undefined;
    this.stopTimer = this.cancelTimer(this.stopTimer);
    this.lastError = createPasteStackMonitorError(reason, detail);
    if (this.disposed || !this.hasItems()) return;
    this.restartTimer = this.cancelTimer(this.restartTimer);
    if (isPermanentMonitorFailure(reason)) {
      this.blockedForPermission = true;
      return;
    }
    const delay = Math.min(1_000 * 2 ** this.restartAttempt, 30_000);
    this.restartAttempt += 1;
    this.restartTimer = globalThis.setTimeout(() => {
      this.restartTimer = undefined;
      this.sync();
    }, delay);
  }
}
