import type { HistoryPage, HistoryRequest } from "../preload/history-page";

const MAX_RESET_RETRIES = 3;

/** Serializes reads; a new query supersedes in-flight pages before they reach Vue. */
export class HistoryPager {
  private request: HistoryRequest = {};
  private revision = 0;
  private dirty = false;
  private desiredCount = 50;
  private pending: Promise<void> | undefined;
  private page: HistoryPage = { items: [], total: 0 };
  private disposed = false;

  constructor(
    private readonly read: (request: HistoryRequest) => Promise<HistoryPage>,
    private readonly apply: (page: HistoryPage) => void,
  ) {}

  refresh(request: HistoryRequest, preserveCount = false): Promise<void> {
    this.request = request;
    this.revision++;
    this.desiredCount = preserveCount ? Math.max(50, this.page.items.length) : 50;
    this.dirty = true;
    return this.run();
  }

  loadMore(): Promise<void> {
    if (this.pending !== undefined || this.page.nextCursor === undefined) return this.pending ?? Promise.resolve();
    return this.run(true);
  }

  /** Let explicit keyboard actions await an already running read without reissuing it. */
  whenIdle(): Promise<void> { return this.pending ?? Promise.resolve(); }

  invalidate(): void { this.revision++; this.dirty = false; }
  dispose(): void { this.disposed = true; this.invalidate(); }

  private async readCurrent(request: HistoryRequest, revision: number): Promise<HistoryPage | undefined> {
    try { return await this.read(request); }
    catch (error) {
      if (revision !== this.revision || this.disposed) return undefined;
      throw error;
    }
  }

  private run(append = false): Promise<void> {
    this.pending ??= Promise.resolve().then(async () => {
      try {
        let resetRetries = 0;
        let retryRevision = this.revision;
        do {
          if (this.disposed) return;
          const revision = this.revision;
          if (revision !== retryRevision) {
            retryRevision = revision;
            resetRetries = 0;
          }
          const request = this.request;
          const continuing = append && !this.dirty;
          this.dirty = false;
          let page = await this.readCurrent({
            ...request, limit: 50,
            ...(continuing && this.page.nextCursor !== undefined ? { cursor: this.page.nextCursor } : {}),
          }, revision);
          if (page === undefined) { append = false; continue; }
          if (revision !== this.revision || this.disposed) { append = false; continue; }
          const recoveredFromReset = continuing && page.reset === true;
          if (recoveredFromReset) {
            // An expired append cursor resets to page 1 of a fresh snapshot.
            // Switch into full-refresh recovery restoring at least the previous
            // loaded item count plus the newly requested page instead of
            // collapsing the scrolled timeline back to 50 items.
            const previousCount = this.page.items.length;
            this.desiredCount = Math.max(50, previousCount > 0 ? previousCount + 50 : 50);
          } else if (continuing) {
            page = { ...page, items: [...this.page.items, ...page.items] };
          }
          // Refresh the previously loaded range so clipboard changes do not
          // discard a scrolled-to page or its keyboard selection.
          while ((!continuing || recoveredFromReset) && page.items.length < this.desiredCount && page.nextCursor !== undefined) {
            const next = await this.readCurrent({ ...request, limit: 50, cursor: page.nextCursor }, revision);
            if (next === undefined) break;
            if (revision !== this.revision || this.disposed) break;
            if (next.reset) {
              if (resetRetries < MAX_RESET_RETRIES) {
                resetRetries += 1;
                this.dirty = true;
              } else if (next.items.length > 0 || next.total === 0) {
                const { reset: _reset, ...latestSnapshot } = next;
                page = latestSnapshot;
              }
              break;
            }
            if (next.items.length === 0) break;
            page = { ...next, items: [...page.items, ...next.items] };
          }
          if (revision === this.revision && !this.disposed && !this.dirty) {
            const seen = new Set<string>();
            const { reset: _reset, ...appliedPage } = page;
            this.page = { ...appliedPage, items: appliedPage.items.filter(item => !seen.has(item.id) && !!seen.add(item.id)) };
            this.apply(this.page);
          }
          append = false;
        } while (this.dirty && !this.disposed);
      } finally { this.pending = undefined; }
    });
    return this.pending;
  }
}
