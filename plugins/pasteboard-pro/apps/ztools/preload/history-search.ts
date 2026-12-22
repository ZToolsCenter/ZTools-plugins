import { Worker } from "node:worker_threads";
import { HistorySearchIndex } from "./history-search-index";
import type { HistoryPage, HistoryRequest } from "./history-page";

export type HistoryDocumentReader = Readonly<{
  all(): Promise<unknown[]>;
  changed(ids: readonly string[]): Promise<unknown[]>;
}>;

/** One lazy worker per window (with in-process fallback); full records never enter Vue's reactive state. */
export class HistorySearchService {
  private worker: Worker | undefined;
  private workerSupported = true;
  private workerConfirmed = false;
  private localIndex: HistorySearchIndex | undefined;
  private serial = 0;
  private readonly pending = new Map<number, {
    message: Record<string, unknown>;
    resolve(value: unknown): void;
    reject(error: Error): void;
  }>();
  private loaded = false;
  private disposed = false;
  private dirty: Set<string> | undefined = new Set();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filename: string, private readonly reader: HistoryDocumentReader) {}

  isIndexCold(): boolean {
    return !this.loaded || this.dirty === undefined;
  }

  invalidate(ids?: readonly string[]): void {
    if (ids === undefined) this.dirty = undefined;
    else if (this.dirty !== undefined) ids.forEach(id => this.dirty!.add(id));
  }

  warm(): Promise<void> {
    const operation = this.queue.then(async () => {
      if (this.disposed) return;
      await this.ensureIndexFresh();
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  page(request: HistoryRequest): Promise<HistoryPage> {
    return this.query("page", request) as Promise<HistoryPage>;
  }

  order(request: HistoryRequest): Promise<string[]> {
    return this.query("order", request) as Promise<string[]>;
  }

  private async ensureIndexFresh(): Promise<void> {
    if (!this.loaded || this.dirty === undefined) {
      this.dirty = new Set();
      try {
        await this.call({ type: "replace", documents: await this.reader.all() });
        this.loaded = true;
      } catch (error) { this.loaded = false; throw error; }
    }
    while (this.dirty === undefined || this.dirty.size > 0) {
      const ids = this.dirty === undefined ? undefined : [...this.dirty];
      this.dirty = new Set();
      try {
        if (ids === undefined) await this.call({ type: "replace", documents: await this.reader.all() });
        else await this.call({ type: "update", documents: await this.reader.changed(ids), removed: ids });
      } catch (error) { this.dirty = undefined; throw error; }
    }
  }

  private query(type: "page" | "order", request: HistoryRequest): Promise<unknown> {
    const operation = this.queue.then(async () => {
      if (this.disposed) throw new Error("History search closed");
      await this.ensureIndexFresh();
      return this.call({ type, request });
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  dispose(): void {
    this.disposed = true;
    this.fail(new Error("History search closed"));
    void this.worker?.terminate();
    this.worker = undefined;
    this.localIndex = undefined;
  }

  private fail(error: Error): void {
    this.loaded = false;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private fallbackPendingToLocal(): void {
    this.workerSupported = false;
    const queued = [...this.pending.values()];
    this.pending.clear();
    for (const request of queued) {
      void this.callLocal(request.message).then(request.resolve, request.reject);
    }
  }

  private call(message: Record<string, unknown>): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error("History search closed"));

    if (!this.workerSupported) {
      return this.callLocal(message);
    }

    if (this.worker === undefined) {
      try {
        const worker = new Worker(this.filename);
        this.worker = worker;
        worker.on("message", (response: { id: number; value?: unknown; error?: string }) => {
          this.workerConfirmed = true;
          const request = this.pending.get(response.id);
          this.pending.delete(response.id);
          if (response.error === undefined) request?.resolve(response.value);
          else request?.reject(new Error(response.error));
        });
        worker.on("error", error => {
          if (this.worker !== worker) return;
          this.worker = undefined;
          void worker.terminate();
          if (!this.workerConfirmed) {
            this.fallbackPendingToLocal();
            return;
          }
          this.fail(error);
        });
        worker.on("exit", () => {
          if (this.worker !== worker) return;
          this.worker = undefined;
          if (!this.workerConfirmed) {
            this.fallbackPendingToLocal();
            return;
          }
          this.fail(new Error("History search worker exited"));
        });
      } catch {
        // Fallback to local index if worker construction fails on custom V8 platforms.
        this.workerSupported = false;
        return this.callLocal(message);
      }
    }
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { message, resolve, reject });
      try { this.worker!.postMessage({ ...message, id }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  private callLocal(message: Record<string, unknown>): Promise<unknown> {
    try {
      if (this.localIndex === undefined) {
        this.localIndex = new HistorySearchIndex();
      }
      const type = message.type as string;
      if (type === "replace") {
        this.localIndex.replace((message.documents as unknown[]) ?? []);
        return Promise.resolve(undefined);
      }
      if (type === "update") {
        this.localIndex.update(
          (message.documents as unknown[]) ?? [],
          (message.removed as string[]) ?? [],
        );
        return Promise.resolve(undefined);
      }
      if (type === "order") {
        return Promise.resolve(this.localIndex.order((message.request as HistoryRequest) ?? {}));
      }
      return Promise.resolve(this.localIndex.page((message.request as HistoryRequest) ?? {}));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
