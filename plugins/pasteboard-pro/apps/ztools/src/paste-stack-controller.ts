import type {
  PasteStackAction,
  PasteStackState,
} from "@pasteboard-pro/core";

import { pasteStackSnapshot } from "./state";

export type PasteStackControllerState = {
  readonly pasteStack: Readonly<PasteStackState>;
  selectionPasteQueue(): string[];
  dispatchPasteStack(action: PasteStackAction): void;
  setPasteStack(pasteStack: PasteStackState): void;
  clearSelection(): void;
};

/** Shelf ownership shared by a stack write and any recovery writes. */
type StackOperation = { readonly showSeq?: number | undefined; isCurrent(): boolean };

/** Readiness outcome returned by an optional monitor health verification hook. */
export type PasteStackReadinessResult =
  | Readonly<{ ready: true }>
  | Readonly<{ ready: false; reason?: string; message?: string }>;

/** Persistence and shelf effects used by the stack controller. */
export type PasteStackControllerDependencies = {
  state: PasteStackControllerState;
  saveStack(snapshot: PasteStackState, expectedShowSeq?: number): Promise<PasteStackState | undefined>;
  verifyMonitorReady?(): Promise<PasteStackReadinessResult>;
  reportStatus(message: string): void;
  captureSession?(): StackOperation;
  closeShelf(): void;
  supportsGlobalQueue: boolean;
};

function sameStack(
  actual: Readonly<PasteStackState> | undefined,
  expected: Readonly<PasteStackState>,
): boolean {
  return actual !== undefined &&
    actual.direction === expected.direction &&
    actual.itemIds.length === expected.itemIds.length &&
    actual.itemIds.every((itemId, index) => itemId === expected.itemIds[index]);
}

export function createPasteStackController(
  dependencies: PasteStackControllerDependencies,
) {
  let operationSeq = 0;

  /** Invalidate saves on external changes and on both shelf transitions.
   * @example controller.invalidatePending()
   */
  function invalidatePending(): void {
    operationSeq += 1;
  }

  /** Reuse one ownership check through the original write and any rollback.
   * @example const operation = beginOperation()
   */
  function beginOperation(): StackOperation {
    const opSeq = ++operationSeq;
    const session = dependencies.captureSession?.();
    return {
      showSeq: session?.showSeq,
      isCurrent: () => opSeq === operationSeq && session?.isCurrent() !== false,
    };
  }

  /** Enter preload immediately so a newer write supersedes the current DB read.
   * @example await persist(snapshot, operation)
   */
  async function persist(snapshot: PasteStackState, { isCurrent, showSeq }: StackOperation): Promise<PasteStackState | undefined> {
    if (!isCurrent()) return;
    const saved = showSeq === undefined
      ? await dependencies.saveStack(snapshot)
      : await dependencies.saveStack(snapshot, showSeq);
    if (isCurrent() && saved !== undefined) dependencies.state.setPasteStack(saved);
    return saved;
  }

  async function update(action: PasteStackAction): Promise<void> {
    const operation = beginOperation();
    dependencies.state.dispatchPasteStack(action);
    try {
      await persist(pasteStackSnapshot(dependencies.state.pasteStack), operation);
    } catch (error) {
      if (operation.isCurrent()) throw error;
    }
  }

  /** Persist and, if needed, restore a selection under the same shelf session.
   * @example await syncSelection(itemIds, operation)
   */
  async function syncSelection(itemIds: readonly string[], operation: StackOperation): Promise<boolean> {
    if (itemIds.length < 2) return false;

    const { isCurrent } = operation;
    const previous = pasteStackSnapshot(dependencies.state.pasteStack);
    dependencies.state.dispatchPasteStack({ type: "replace", itemIds });
    const expected = pasteStackSnapshot(dependencies.state.pasteStack);
    try {
      const saved = await persist(expected, operation);
      if (!isCurrent()) return false;
      if (!sameStack(saved, expected)) {
        const savedCount = saved?.itemIds.length ?? 0;
        throw new Error(
          saved === undefined
            ? `队列保存未返回结果，${itemIds.length} 项未确认持久化`
            : `队列保存不完整：请求 ${expected.itemIds.length} 项，实际返回 ${savedCount} 项`,
        );
      }
      if (dependencies.verifyMonitorReady !== undefined) {
        const readiness = await dependencies.verifyMonitorReady();
        if (!isCurrent()) return false;
        if (!readiness.ready) {
          throw new Error(
            readiness.message?.trim() || "全局粘贴队列监听未就绪，请检查系统辅助功能权限后重试",
          );
        }
      }
      dependencies.reportStatus(`已按选择顺序生成 ${itemIds.length} 项粘贴队列`);
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      const empty: PasteStackState = { direction: previous.direction, itemIds: [] };
      const rollbackSnapshots =
        previous.itemIds.length === 0 ? [empty] : [previous, empty];
      let recovery = "无法确认恢复状态，请检查粘贴队列后再继续";
      for (const snapshot of rollbackSnapshots) {
        dependencies.state.setPasteStack(snapshot);
        const restored = await persist(snapshot, operation).catch(() => undefined);
        if (!isCurrent()) return false;
        if (sameStack(restored, snapshot)) {
          recovery =
            snapshot === previous && previous.itemIds.length > 0
              ? "已恢复此前队列"
              : "已清空未完整保存的队列";
          break;
        }
        // If neither write is confirmed, retain the original local snapshot.
        if (snapshot === empty) dependencies.state.setPasteStack(previous);
      }
      const failure = error instanceof Error ? error.message : "粘贴队列保存失败";
      dependencies.reportStatus(`${failure}；${recovery}`);
      return false;
    }
  }

  async function startSelection(
    selectedItemIds: readonly string[] = dependencies.state.selectionPasteQueue(),
  ): Promise<boolean> {
    const operation = beginOperation();
    const itemIds = [...selectedItemIds];
    if (itemIds.length < 2) return false;

    if (!dependencies.supportsGlobalQueue) {
      dependencies.reportStatus("当前平台暂不支持逐项粘贴队列，请分次选择粘贴");
      return false;
    }

    if (!await syncSelection(itemIds, operation) || !operation.isCurrent()) return false;
    dependencies.closeShelf();
    return true;
  }

  async function clearSelection(): Promise<void> {
    dependencies.state.clearSelection();
    await update({ type: "clear" });
  }

  return { update, startSelection, clearSelection, invalidatePending };
}
