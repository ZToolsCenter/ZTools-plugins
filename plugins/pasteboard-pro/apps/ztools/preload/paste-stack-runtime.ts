import {
  reducePasteStack,
  type PasteStackState,
} from "@pasteboard-pro/core";

import type { ZToolsCanonicalClipboardStore } from "./clipboard-store";
import type { NativeImageApi } from "./thumbnail";
import {
  normalizePasteStackState,
  type PasteStackChangeOrigin,
  type ZToolsPasteStackStore,
} from "./paste-stack-store";
import {
  PasteStackHeadCache,
  prepareStackEntry,
  writePreparedStackItem,
  type ClipboardWriter,
  type PreparedStackEntry,
} from "./paste-stack-clipboard";
import { PasteStackHookLifecycle } from "./paste-stack-hook-lifecycle";
import { PasteStackPersistence } from "./paste-stack-persistence";
import {
  PasteStackMonitorError,
  isPasteRequestExpired,
  toPasteStackError,
  type PasteStackMonitorStatus,
} from "./paste-stack-monitor-protocol";
import type { GlobalPasteHook, GlobalPasteRequestContext } from "./paste-stack-key-hook";

export {
  prepareStackItem,
  writePreparedStackItem,
  type ClipboardWriter,
  type PreparedStackItem,
} from "./paste-stack-clipboard";
export {
  PasteStackMonitorError,
  type GlobalPasteHookStopReason,
  type PasteStackMonitorStatus,
} from "./paste-stack-monitor-protocol";
export {
  createZToolsGlobalPasteHook,
  type CreateZToolsGlobalPasteHookOptions,
  type GlobalPasteHook,
  type GlobalPasteHookStartOptions,
  type GlobalPasteRequestContext,
} from "./paste-stack-key-hook";

/** Optional runtime collaborators for diagnostics, testing, and async image prewarming. */
export type PasteStackRuntimeOptions = Readonly<{
  platform?: NodeJS.Platform;
  now?: () => number;
  readFile?: (filePath: string) => Promise<Buffer>;
  onMonitorError?: (error: PasteStackMonitorError, origin?: PasteStackChangeOrigin) => void;
  onPasteError?: (error: Error, itemId: string) => void;
}>;

type ConsumedSnapshot = Readonly<{
  requestId?: string;
  itemId: string;
  entry: PreparedStackEntry;
  previousState: PasteStackState;
  consumedStateVersion: number;
}>;

type FailedWriteContext = Readonly<{
  requestId: string;
  itemId: string;
}>;

export class PasteStackRuntime {
  private readonly stackStore: ZToolsPasteStackStore;
  private readonly clipboardStore: Pick<ZToolsCanonicalClipboardStore, "findRecordByItemId">;
  private readonly clipboard: ClipboardWriter;
  private readonly nativeImage: NativeImageApi;
  private readonly onChange: (state: PasteStackState, origin?: PasteStackChangeOrigin) => void;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly headCache: PasteStackHeadCache;
  private readonly persistence: PasteStackPersistence;
  private readonly hookLifecycle: PasteStackHookLifecycle;
  private readonly onMonitorError?: PasteStackRuntimeOptions["onMonitorError"];
  private readonly onPasteError?: PasteStackRuntimeOptions["onPasteError"];

  private state: PasteStackState = { direction: "forward", itemIds: [] };
  private prepared = new Map<string, PreparedStackEntry>();
  private lastConsumed: ConsumedSnapshot | undefined;
  private lastFailedWrite: FailedWriteContext | undefined;
  private generation = 0;
  private stateVersion = 0;

  constructor(
    stackStore: ZToolsPasteStackStore,
    clipboardStore: Pick<ZToolsCanonicalClipboardStore, "findRecordByItemId">,
    clipboard: ClipboardWriter,
    nativeImage: NativeImageApi,
    hook: GlobalPasteHook | undefined,
    onChange: (state: PasteStackState, origin?: PasteStackChangeOrigin) => void = () => undefined,
    options: PasteStackRuntimeOptions = {},
  ) {
    this.stackStore = stackStore;
    this.clipboardStore = clipboardStore;
    this.clipboard = clipboard;
    this.nativeImage = nativeImage;
    this.onChange = onChange;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? Date.now;
    this.headCache = new PasteStackHeadCache({
      nativeImage,
      platform: this.platform,
      ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
    });
    this.persistence = new PasteStackPersistence(
      stackStore,
      () => structuredClone(this.state),
    );
    this.hookLifecycle = new PasteStackHookLifecycle({
      hook,
      hasItems: () => this.state.itemIds.length > 0,
      onPasteRequest: (context) => this.handlePasteRequest(context),
      canConsume: () => this.hasConsumableHead(),
      onPasteError: (error, requestId) => this.handlePasteFailure(error, requestId),
    });
    this.onMonitorError = options.onMonitorError;
    this.onPasteError = options.onPasteError;
  }

  getMonitorStatus(): PasteStackMonitorStatus {
    return this.hookLifecycle.getStatus();
  }

  async initialize(): Promise<void> {
    await this.replace(await this.stackStore.get(), false);
  }

  /** Replace the active queue, verify monitor readiness for non-empty queues, and forward origin.
   * @example await runtime.replace(snapshot, false, origin)
   */
  async replace(
    input: PasteStackState,
    persist = true,
    origin?: PasteStackChangeOrigin,
  ): Promise<PasteStackState> {
    const generation = ++this.generation;
    const normalized = normalizePasteStackState(input);
    this.hookLifecycle.resetForReplace();
    const entries = await Promise.all(
      normalized.itemIds.map(async (itemId) => {
        const record = await this.clipboardStore.findRecordByItemId(itemId);
        const entry = record === undefined ? null : prepareStackEntry(record);
        return entry === null ? null : ([itemId, entry] as const);
      }),
    );
    if (generation !== this.generation) return structuredClone(this.state);

    const previousState = this.state;
    const previousPrepared = this.prepared;
    const nextPrepared = new Map(entries.flatMap((entry) => (entry === null ? [] : [entry])));
    const nextState: PasteStackState = {
      direction: normalized.direction,
      itemIds: normalized.itemIds.filter((itemId) => nextPrepared.has(itemId)),
    };

    this.hookLifecycle.cancelPendingStop();
    this.lastConsumed = undefined;
    this.lastFailedWrite = undefined;
    this.prepared = nextPrepared;
    this.state = nextState;
    this.stateVersion += 1;
    this.prewarmHead();

    if (this.state.itemIds.length > 0 && this.hookLifecycle.hasHook) {
      try {
        await this.hookLifecycle.ensureReady();
      } catch (error) {
        if (generation !== this.generation) return structuredClone(this.state);
        const monitorError = this.hookLifecycle.recordStartupFailure(error);
        this.prepared = previousPrepared;
        this.state = previousState;
        this.stateVersion += 1;
        this.prewarmHead();
        if (this.state.itemIds.length === 0) this.hookLifecycle.stop();
        this.onMonitorError?.(monitorError, origin);
        throw monitorError;
      }
      if (generation !== this.generation) return structuredClone(this.state);
    } else {
      this.hookLifecycle.sync();
    }

    if (persist || this.state.itemIds.length !== normalized.itemIds.length) {
      const saved = await this.stackStore.put(this.state, {
        shouldContinue: () => generation === this.generation,
      });
      if (saved === undefined || generation !== this.generation) return structuredClone(this.state);
      this.state = saved;
    }

    this.onChange(structuredClone(this.state), origin);
    return structuredClone(this.state);
  }

  async refreshFromStore(): Promise<PasteStackState> {
    const baselineVersion = this.stateVersion;
    if (!(await this.persistence.flush())) {
      return structuredClone(this.state);
    }
    if (baselineVersion !== this.stateVersion) return structuredClone(this.state);
    const stored = await this.stackStore.get();
    if (baselineVersion !== this.stateVersion) return structuredClone(this.state);
    if (
      stored.direction === this.state.direction &&
      stored.itemIds.length === this.state.itemIds.length &&
      stored.itemIds.every((itemId, index) => itemId === this.state.itemIds[index])
    ) {
      return structuredClone(this.state);
    }
    return this.replace(stored, false);
  }

  dispose(): void {
    this.headCache.dispose();
    this.persistence.dispose();
    this.lastConsumed = undefined;
    this.lastFailedWrite = undefined;
    this.hookLifecycle.dispose();
  }

  retryGlobalHook(): void {
    this.hookLifecycle.retry();
  }

  private headItemId(): string | undefined {
    return this.state.direction === "forward"
      ? this.state.itemIds[0]
      : this.state.itemIds.at(-1);
  }

  private headEntry(): Readonly<{ itemId: string; entry: PreparedStackEntry }> | undefined {
    const itemId = this.headItemId();
    if (itemId === undefined) return undefined;
    const entry = this.prepared.get(itemId);
    return entry === undefined ? undefined : { itemId, entry };
  }

  private headContentKey(): string | undefined {
    return this.headEntry()?.entry.contentKey;
  }

  private removeHeadEntry(itemId: string): void {
    if (this.headItemId() !== itemId) return;
    const entry = this.prepared.get(itemId);
    this.lastConsumed = undefined;
    this.generation += 1;
    this.state = reducePasteStack(this.state, { type: "consume" });
    this.stateVersion += 1;
    this.prepared.delete(itemId);
    if (entry !== undefined) {
      this.headCache.evict(entry.contentKey);
    }
    this.prewarmHead();
    this.hookLifecycle.scheduleSync();
    const snapshot = structuredClone(this.state);
    this.onChange(snapshot);
    this.persistence.enqueue(snapshot);
  }

  private hasConsumableHead(): boolean {
    const head = this.headEntry();
    if (head === undefined) return false;
    const writability = this.headCache.checkWritability(head.entry.contentKey, head.entry.item);
    if (writability.writable) return true;
    this.removeHeadEntry(head.itemId);
    this.onPasteError?.(writability.error, head.itemId);
    return false;
  }

  private prewarmHead(): void {
    const head = this.headEntry();
    this.headCache.prewarm(
      head?.entry.contentKey,
      head?.entry.item,
      () => this.headContentKey(),
    );
  }

  private isRequestExpired(context?: GlobalPasteRequestContext): boolean {
    if (context?.isExpired !== undefined) return context.isExpired();
    if (context?.deadlineMs !== undefined) {
      return isPasteRequestExpired(context.deadlineMs, this.now());
    }
    return false;
  }

  private handlePasteRequest(context?: GlobalPasteRequestContext): boolean {
    this.hookLifecycle.recordPasteAttempt();
    return this.consumeCurrent(context);
  }

  private handlePasteFailure(error: Error, requestId?: string): void {
    if (
      this.lastFailedWrite !== undefined &&
      (requestId === undefined || this.lastFailedWrite.requestId === requestId)
    ) {
      const failedItemId = this.lastFailedWrite.itemId;
      this.lastFailedWrite = undefined;
      this.onPasteError?.(error, failedItemId);
      return;
    }
    const last = this.lastConsumed;
    const matchesLastConsumed =
      last !== undefined &&
      (requestId === undefined || last.requestId === requestId);
    let failedItemId = matchesLastConsumed ? last.itemId : (this.headItemId() ?? "");
    if (matchesLastConsumed && this.stateVersion === last.consumedStateVersion) {
      this.lastConsumed = undefined;
      this.hookLifecycle.cancelPendingStop();
      failedItemId = last.itemId;
      this.prepared.set(last.itemId, last.entry);
      this.state = structuredClone(last.previousState);
      this.stateVersion += 1;
      this.generation += 1;
      this.prewarmHead();
      this.hookLifecycle.sync();
      const restored = structuredClone(this.state);
      this.onChange(restored);
      this.persistence.enqueue(restored);
    }
    this.onPasteError?.(error, failedItemId);
  }

  private consumeCurrent(context?: GlobalPasteRequestContext): boolean {
    if (this.isRequestExpired(context)) return false;
    const head = this.headEntry();
    if (head === undefined) return false;
    const { itemId, entry } = head;
    const preparedItem = this.headCache.attach(entry.contentKey, entry.item);
    let wrote = false;
    let writeError: Error | undefined;
    try {
      wrote = writePreparedStackItem(
        preparedItem,
        this.clipboard,
        this.nativeImage,
        this.platform,
        () => !this.isRequestExpired(context),
      );
    } catch (error) {
      writeError = toPasteStackError(error, "写入粘贴队列内容到剪贴板失败");
    }
    if (!wrote) {
      if (writeError === undefined && this.isRequestExpired(context)) return false;
      const failure =
        writeError ?? new Error("队列中的图片文件不存在或无法写入剪贴板，已跳过该项");
      if (writeError === undefined) {
        this.removeHeadEntry(itemId);
      }
      if (context?.requestId !== undefined) {
        this.lastFailedWrite = { requestId: context.requestId, itemId };
        throw failure;
      }
      this.onPasteError?.(failure, itemId);
      return false;
    }

    const previousState = structuredClone(this.state);
    this.generation += 1;
    this.state = reducePasteStack(this.state, { type: "consume" });
    this.stateVersion += 1;
    this.prepared.delete(itemId);
    this.headCache.evict(entry.contentKey);
    this.lastConsumed = {
      ...(context?.requestId === undefined ? {} : { requestId: context.requestId }),
      itemId,
      entry,
      previousState,
      consumedStateVersion: this.stateVersion,
    };
    this.prewarmHead();
    this.hookLifecycle.scheduleSync();
    const snapshot = structuredClone(this.state);
    this.onChange(snapshot);
    this.persistence.enqueue(snapshot);
    return true;
  }
}
