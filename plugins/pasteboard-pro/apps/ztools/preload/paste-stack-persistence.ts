import type { PasteStackState } from "@pasteboard-pro/core";

import type { ZToolsPasteStackStore } from "./paste-stack-store";

/** Serialized persistence queue with exponential backoff retries for PasteStackRuntime. */
export class PasteStackPersistence {
  private readonly stackStore: Pick<ZToolsPasteStackStore, "put">;
  private readonly readCurrentState: () => PasteStackState;
  private queue = Promise.resolve();
  private failed = false;
  private retryTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  private retryAttempt = 0;
  private disposed = false;

  constructor(
    stackStore: Pick<ZToolsPasteStackStore, "put">,
    readCurrentState: () => PasteStackState,
  ) {
    this.stackStore = stackStore;
    this.readCurrentState = readCurrentState;
  }

  /** Enqueue a snapshot write and schedule bounded exponential backoff on failure.
   * @example persistence.enqueue(snapshot)
   */
  enqueue(snapshot: PasteStackState): void {
    this.queue = this.queue.then(async () => {
      try {
        await this.stackStore.put(snapshot);
        this.failed = false;
        this.retryAttempt = 0;
        this.clearRetryTimer();
      } catch {
        this.failed = true;
        this.scheduleRetry();
      }
    });
  }

  /** Wait for pending writes and retry a failed write once; returns false if still failed.
   * @example if (!(await persistence.flush())) return structuredClone(this.state)
   */
  async flush(): Promise<boolean> {
    while (true) {
      const pending = this.queue;
      await pending;
      if (pending === this.queue) break;
    }
    if (this.failed) {
      this.enqueue(this.readCurrentState());
      await this.queue;
      if (this.failed) return false;
    }
    return true;
  }

  /** Cancel any scheduled retry timer when the runtime is disposed.
   * @example persistence.dispose()
   */
  dispose(): void {
    this.disposed = true;
    this.clearRetryTimer();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      globalThis.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer !== undefined) return;
    const delay = Math.min(250 * 2 ** this.retryAttempt, 30_000);
    this.retryAttempt += 1;
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.disposed) this.enqueue(this.readCurrentState());
    }, delay);
  }
}
