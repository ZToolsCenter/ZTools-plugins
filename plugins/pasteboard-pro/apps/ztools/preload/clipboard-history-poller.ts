import { hostCursor } from "./clipboard-host-normalization";
import type { HostCursor, MirrorHostHistoryResult } from "./clipboard-store-types";

export const DEFAULT_BACKGROUND_POLL_MS = 2_500;
export const DEFAULT_OPEN_FOLLOWUP_DELAYS_MS = [200, 500] as const;

export type ClipboardHistoryPollerOptions = Readonly<{
  readLatestHostItem(): Promise<unknown | undefined>;
  requestMirror(): Promise<MirrorHostHistoryResult>;
  isShelfVisible(): boolean;
  backgroundIntervalMs?: number;
  openFollowupDelaysMs?: readonly number[];
  schedule?: (callback: () => void, delayMs: number) => () => void;
}>;

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = globalThis.setTimeout(callback, delayMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => globalThis.clearTimeout(timer);
}

function cursorKey(cursor: HostCursor): string {
  return `${cursor.timestamp}:${cursor.id}`;
}

/**
 * Lightweight host-cursor poller running on Node's timer queue so missed
 * background `clipboard.onChange` events are caught without spamming mirrors.
 */
export function createClipboardHistoryPoller(options: ClipboardHistoryPollerOptions) {
  const backgroundIntervalMs = options.backgroundIntervalMs ?? DEFAULT_BACKGROUND_POLL_MS;
  const openFollowupDelaysMs = options.openFollowupDelaysMs ?? DEFAULT_OPEN_FOLLOWUP_DELAYS_MS;
  const schedule = options.schedule ?? defaultSchedule;

  let started = false;
  let disposed = false;
  let suspensionDepth = 0;
  let probeInFlight = false;
  let openCatchupGeneration = 0;
  let hasCompletedBaselineMirror = false;
  let lastObservedCursorKey: string | undefined;
  let cancelBackgroundTimer: (() => void) | undefined;
  let cancelOpenTimer: (() => void) | undefined;

  function canRun(): boolean {
    return !disposed && suspensionDepth === 0;
  }

  function clearBackgroundTimer(): void {
    cancelBackgroundTimer?.();
    cancelBackgroundTimer = undefined;
  }

  function clearOpenTimer(): void {
    cancelOpenTimer?.();
    cancelOpenTimer = undefined;
  }

  async function probeLatest(forceIfNoBaseline: boolean): Promise<boolean> {
    if (!canRun() || probeInFlight) return false;
    probeInFlight = true;
    try {
      const latest = await options.readLatestHostItem();
      if (!canRun()) return false;
      const cursor = latest === undefined ? undefined : hostCursor(latest);
      if (cursor === undefined) {
        if (forceIfNoBaseline && !hasCompletedBaselineMirror) {
          await options.requestMirror().catch(() => undefined);
          return true;
        }
        return false;
      }
      const nextKey = cursorKey(cursor);
      if (
        nextKey !== lastObservedCursorKey ||
        (forceIfNoBaseline && !hasCompletedBaselineMirror)
      ) {
        // Record before requesting mirror so retryable image failures keep their backoff.
        lastObservedCursorKey = nextKey;
        await options.requestMirror().catch(() => undefined);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      probeInFlight = false;
    }
  }

  function scheduleBackgroundPoll(): void {
    clearBackgroundTimer();
    if (!started || !canRun()) return;
    cancelBackgroundTimer = schedule(() => {
      cancelBackgroundTimer = undefined;
      void probeLatest(false).finally(() => {
        if (started && canRun()) scheduleBackgroundPoll();
      });
    }, backgroundIntervalMs);
  }

  function scheduleOpenFollowup(gen: number, index: number, elapsedMs: number): void {
    if (!canRun() || gen !== openCatchupGeneration || !options.isShelfVisible()) return;
    const targetDelay = openFollowupDelaysMs[index];
    if (targetDelay === undefined) return;
    const deltaMs = Math.max(0, targetDelay - elapsedMs);
    cancelOpenTimer = schedule(() => {
      cancelOpenTimer = undefined;
      if (!canRun() || gen !== openCatchupGeneration || !options.isShelfVisible()) return;
      void probeLatest(false).then((triggered) => {
        if (triggered || !canRun() || gen !== openCatchupGeneration || !options.isShelfVisible()) {
          return;
        }
        scheduleOpenFollowup(gen, index + 1, targetDelay);
      });
    }, deltaMs);
  }

  function start(): void {
    if (disposed || started) return;
    started = true;
    scheduleBackgroundPoll();
  }

  function notifyShelfOpened(): void {
    if (!canRun()) return;
    const gen = ++openCatchupGeneration;
    clearOpenTimer();
    cancelOpenTimer = schedule(() => {
      cancelOpenTimer = undefined;
      if (!canRun() || gen !== openCatchupGeneration) return;
      void probeLatest(true).then((triggered) => {
        if (triggered || !canRun() || gen !== openCatchupGeneration || !options.isShelfVisible()) {
          return;
        }
        scheduleOpenFollowup(gen, 0, 0);
      });
    }, 0);
  }

  function notifyShelfClosed(): void {
    openCatchupGeneration += 1;
    clearOpenTimer();
  }

  function notifyCursorObserved(cursor: HostCursor): void {
    lastObservedCursorKey = cursorKey(cursor);
  }

  function notifyMirrorActivity(): void {
    if (started && canRun()) {
      scheduleBackgroundPoll();
    }
  }

  function notifyMirrorCompleted(): void {
    hasCompletedBaselineMirror = true;
    notifyMirrorActivity();
  }

  function resetObservedCursor(): void {
    lastObservedCursorKey = undefined;
  }

  function suspend(): () => void {
    suspensionDepth += 1;
    openCatchupGeneration += 1;
    clearBackgroundTimer();
    clearOpenTimer();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      suspensionDepth = Math.max(0, suspensionDepth - 1);
      if (started && canRun()) {
        scheduleBackgroundPoll();
      }
    };
  }

  function dispose(): void {
    disposed = true;
    openCatchupGeneration += 1;
    clearBackgroundTimer();
    clearOpenTimer();
  }

  return {
    start,
    notifyShelfOpened,
    notifyShelfClosed,
    notifyCursorObserved,
    notifyMirrorActivity,
    notifyMirrorCompleted,
    resetObservedCursor,
    suspend,
    dispose,
  };
}
