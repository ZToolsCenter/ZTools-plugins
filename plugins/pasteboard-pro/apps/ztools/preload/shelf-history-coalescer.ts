const HIDDEN_HISTORY_COALESCE_MS = 150;
const MAX_PENDING_HIDDEN_HISTORY_IDS = 256;

export type HiddenHistoryFlushCallback = (changes: readonly string[] | undefined) => void;

export class HiddenHistoryCoalescer {
  private pending: Set<string> | "all" | undefined;
  private needsTimer = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  hasPending(): boolean {
    return this.pending !== undefined;
  }

  accumulate(changes?: readonly string[]): void {
    if (changes === undefined) {
      this.pending = "all";
      return;
    }
    if (changes.length === 0 || this.pending === "all") return;
    if (this.pending === undefined) {
      this.pending =
        changes.length > MAX_PENDING_HIDDEN_HISTORY_IDS ? "all" : new Set(changes);
      return;
    }
    for (const id of changes) {
      this.pending.add(id);
      if (this.pending.size > MAX_PENDING_HIDDEN_HISTORY_IDS) {
        this.pending = "all";
        return;
      }
    }
  }

  markNeedsTimer(): void {
    this.needsTimer = true;
  }

  scheduleIfNeeded(canFlush: () => boolean, onFlush: HiddenHistoryFlushCallback): void {
    if (this.pending === undefined || !this.needsTimer) return;
    this.schedule(canFlush, onFlush);
  }

  schedule(canFlush: () => boolean, onFlush: HiddenHistoryFlushCallback): void {
    this.needsTimer = false;
    this.cancelTimer();
    this.timer = globalThis.setTimeout(() => {
      this.timer = undefined;
      if (!canFlush()) {
        this.clear();
        return;
      }
      this.flush(onFlush);
    }, HIDDEN_HISTORY_COALESCE_MS);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  flush(onFlush: HiddenHistoryFlushCallback): void {
    this.cancelTimer();
    this.needsTimer = false;
    const current = this.pending;
    if (current === undefined) return;
    this.pending = undefined;
    onFlush(current === "all" ? undefined : [...current]);
  }

  cancelTimer(): void {
    if (this.timer !== undefined) {
      globalThis.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  clear(): void {
    this.cancelTimer();
    this.pending = undefined;
    this.needsTimer = false;
  }
}
