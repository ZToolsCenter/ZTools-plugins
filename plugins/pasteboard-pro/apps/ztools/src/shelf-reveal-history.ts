// One reveal's wait for a buffered history broadcast and its resulting search.
export type RevealHistoryBarrier = {
  ready: Promise<boolean>;
  follow(refresh: Promise<boolean>): void;
  settle(fresh: boolean): void;
};

// An expired keystroke must not be replayed when a delayed refresh finally succeeds.
type RevealHistoryState = {
  pendingHistory: RevealHistoryBarrier | undefined;
  historyFresh: boolean;
};

/** Release quick Enter only after the new selection is published. On timeout,
 * cancel queued actions but keep the list locked until a refresh succeeds.
 * @example createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, focusFirst)
 */
export function createRevealHistoryBarrier(
  interaction: RevealHistoryState,
  whenSearchIdle: () => Promise<void>,
  focusFirst: () => void,
  fallback?: {
    immediate?: boolean;
    loadHistory(isCurrent: () => boolean): Promise<boolean | void>;
    reportFailure(): void;
  },
): RevealHistoryBarrier {
  let resolve!: (fresh: boolean) => void;
  const ready = new Promise<boolean>((done) => { resolve = done; });
  let latest: Promise<boolean> | undefined;
  const isCurrent = () => interaction.pendingHistory === barrier;

  function finish(fresh: boolean): void {
    if (!isCurrent()) return;
    clearTimeout(timer);
    interaction.pendingHistory = undefined;
    interaction.historyFresh = fresh;
    if (fresh) focusFirst();
    resolve(fresh);
  }

  const barrier: RevealHistoryBarrier = {
    ready,
    follow(refresh) {
      latest = refresh;
      void refresh.then(async (fresh) => {
        if (fresh && isCurrent() && latest === refresh) await whenSearchIdle();
        return fresh;
      }).catch(() => false).then((fresh) => {
        if (!isCurrent() || latest !== refresh) return;
        if (!fresh) fallback?.reportFailure();
        finish(fresh);
      });
    },
    settle(fresh) {
      if (fresh) barrier.follow(Promise.resolve(true));
      else finish(false);
    },
  };
  /** Start recovery once, without extending the lifetime of queued keystrokes.
   * @example if (fallback?.immediate) startFallback()
   */
  function startFallback(): void {
    if (!isCurrent() || latest) return;
    if (!fallback) return finish(false);
    barrier.follow(Promise.resolve().then(() => fallback.loadHistory(isCurrent)).then((fresh) => fresh !== false));
  }

  const timer = setTimeout(() => {
    resolve(false);
    startFallback();
  }, 250);
  interaction.historyFresh = false;
  interaction.pendingHistory = barrier;
  if (fallback?.immediate) startFallback();
  return barrier;
}
