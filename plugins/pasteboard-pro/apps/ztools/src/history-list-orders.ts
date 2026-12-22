import { ref, type Ref } from "vue";
import type { PasteItem } from "@pasteboard-pro/core";
import type { ListOrders } from "../preload/list-order-store";
import type { ApplicationWindowContext, ShelfSession } from "./application-window-context";
import { listOrderScope, reorderItemGroupIds, type ListReorderRequest } from "./list-order";

// Dependencies needed to coordinate list order reads and reorder persistence with history loads.
export interface HistoryListOrdersOptions {
  context: ApplicationWindowContext;
  pagedHistory: boolean;
  activePinboardId: Ref<string | undefined>;
  getVisibleItems: () => readonly PasteItem[];
  canReorder: () => boolean;
  restoreSelection: (itemIds: readonly string[]) => void;
  status: Ref<string>;
  reportHistoryError: (error: unknown) => void;
  reloadAfterSave: (sourcePinboardId: string | undefined, savedRevision: number) => Promise<boolean>;
}

// Reactive list order state, revision tracking, and optimistic reorder persistence.
export interface HistoryListOrders {
  listOrders: Ref<ListOrders>;
  saving: Ref<boolean>;
  getRevision: () => number;
  refresh: (isCurrent?: () => boolean) => Promise<boolean>;
  reorderVisibleItems: (value: ListReorderRequest) => Promise<void>;
  consumeSuppressedLatestFocus: (itemId: string) => boolean;
}

/** Manage per-scope item ordering, stale read suppression, and optimistic reorders.
 * @example const orders = createHistoryListOrders(options)
 */
export function createHistoryListOrders(options: HistoryListOrdersOptions): HistoryListOrders {
  const {
    context, pagedHistory, activePinboardId, getVisibleItems,
    canReorder, restoreSelection, status, reportHistoryError, reloadAfterSave,
  } = options;
  const listOrders = ref<ListOrders>({});
  const saving = ref(false);
  let revision = 0;
  let reorderedLatestItemId: string | undefined;

  function suppressReorderLatestFocus(itemId: string): void {
    reorderedLatestItemId = itemId;
    window.setTimeout(() => {
      if (reorderedLatestItemId === itemId) reorderedLatestItemId = undefined;
    }, 0);
  }

  function consumeSuppressedLatestFocus(itemId: string): boolean {
    if (reorderedLatestItemId !== itemId) return false;
    reorderedLatestItemId = undefined;
    return true;
  }

  function hasPendingRevealInNewSession(startSession: ShelfSession): boolean {
    return !startSession.isCurrent() && context.interaction.pendingHistory !== undefined;
  }

  /** Discard replies superseded by a newer read, a reorder, or a different shelf session.
   * @example await orders.refresh(isCurrent)
   */
  async function refresh(isCurrent?: () => boolean): Promise<boolean> {
    const readRevision = ++revision;
    const ownsRead = (): boolean => readRevision === revision && isCurrent?.() !== false;

    try {
      const savedOrders = await window.pasteboardPro?.getListOrders();
      if (savedOrders === undefined || !ownsRead()) return false;
      listOrders.value = savedOrders;
      return true;
    } catch (error) {
      if (ownsRead()) reportHistoryError(error);
      return false;
    }
  }

  /** Persist a manual item reorder and refresh paged history through the freshness-aware path.
   * @example await orders.reorderVisibleItems({ sourceIds: [b.id], targetId: a.id, position: "before" })
   */
  async function reorderVisibleItems(value: ListReorderRequest): Promise<void> {
    if (!canReorder()) return;
    const sourcePinboardId = activePinboardId.value;
    const scope = listOrderScope(sourcePinboardId);
    const currentIds = getVisibleItems().map((item) => item.id);
    const nextIds = reorderItemGroupIds(currentIds, value.sourceIds, value.targetId, value.position);
    if (nextIds.every((id, index) => id === currentIds[index])) return;

    const startSession = context.captureSession();
    const previousOrders = listOrders.value;
    if (sourcePinboardId === undefined && nextIds[0] !== undefined && nextIds[0] !== currentIds[0]) {
      suppressReorderLatestFocus(nextIds[0]);
    }
    const optimisticRevision = ++revision;
    listOrders.value = { ...previousOrders, [scope]: nextIds };
    restoreSelection(nextIds);
    saving.value = true;

    try {
      let saved: ListOrders | undefined;
      try {
        saved = pagedHistory
          ? await window.pasteboardPro?.reorderHistory?.(value, sourcePinboardId)
          : await window.pasteboardPro?.saveListOrder(scope, nextIds);
      } catch (error) {
        if (sourcePinboardId === undefined && currentIds[0] !== undefined && currentIds[0] !== nextIds[0]) {
          suppressReorderLatestFocus(currentIds[0]);
        }
        if (revision === optimisticRevision) {
          revision += 1;
          listOrders.value = previousOrders;
          if (activePinboardId.value === sourcePinboardId) {
            restoreSelection(getVisibleItems().map((item) => item.id));
          }
        }
        status.value = error instanceof Error ? error.message : "列表排序保存失败";
        return;
      }

      if (hasPendingRevealInNewSession(startSession)) return;
      if (saved !== undefined) {
        revision += 1;
        listOrders.value = saved;
      }
      if (pagedHistory) {
        try {
          if (!await reloadAfterSave(sourcePinboardId, revision)) return;
        } catch (error) {
          reportHistoryError(error);
          return;
        }
      }
      if (activePinboardId.value === sourcePinboardId) {
        status.value = "列表顺序已保存";
      }
    } finally {
      saving.value = false;
    }
  }

  return {
    listOrders,
    saving,
    getRevision: () => revision,
    refresh,
    reorderVisibleItems,
    consumeSuppressedLatestFocus,
  };
}
