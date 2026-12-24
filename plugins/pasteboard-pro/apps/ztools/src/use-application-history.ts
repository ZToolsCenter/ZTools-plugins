import { computed, ref, shallowReactive, type Ref } from "vue";
import { PinboardSchema, type PasteItem, type Pinboard } from "@pasteboard-pro/core";
import { createHistoryRefresh } from "./history-refresh";
import { HistoryPager } from "./history-pager";
import { createHistoryListOrders } from "./history-list-orders";
import { SearchInputScheduler } from "./search-input-scheduler";
import { createPasteboardState } from "./state";
import { assignmentItemIds } from "./pinboard-assignment";
import { applyListOrder, listOrderScope } from "./list-order";
import { filterSmartPinboardItems, isSmartPinboardId } from "./smart-pinboards";
import type { PinboardReorderRequest } from "./use-pinboard-reorder";
import type { ApplicationWindowContext } from "./application-window-context";
import { syncQueryToHostSearch } from "./ztools-floating";

export function useApplicationHistory(
  context: ApplicationWindowContext,
  status: Ref<string>,
  clearPasteStack: () => Promise<void>,
) {
  const { edge, shortcutPlatform, params, panelMode } = context;
  // State methods replace snapshots; avoid proxying every field of 10,000 records.
  const state = shallowReactive(
    createPasteboardState({ items: [], dockEdge: edge, shortcutPlatform }),
  );
  const pinboards = ref<Pinboard[]>([]);
  const query = ref("");
  const pagedHistory = window.pasteboardPro?.searchHistoryPage !== undefined;
  const historyTotal = ref(0);
  const hasMoreHistory = ref(false);
  const queryPending = ref(false);
  const activePinboardId = ref<string>();
  const previewItemId = ref<string>();

  const searchScheduler = new SearchInputScheduler(() => {
    if (pagedHistory) return loadActiveView(false).then(() => undefined, reportHistoryError);
    state.setQuery(query.value);
    queryPending.value = false;
    state.restoreSelection(visibleItemIds());
  });

  const listOrderState = createHistoryListOrders({
    context, pagedHistory, activePinboardId, status, reportHistoryError,
    getVisibleItems: () => visibleItems.value,
    canReorder: () => reorderEnabled.value,
    restoreSelection: (itemIds) => { state.restoreSelection(itemIds); },
    reloadAfterSave: (sourcePinboardId, savedRevision) =>
      searchScheduler.pending
        ? Promise.resolve(false)
        : loadActiveView(activePinboardId.value === sourcePinboardId, () => listOrderState.getRevision() === savedRevision),
  });
  const { listOrders, reorderVisibleItems } = listOrderState;

  async function loadDevelopmentFixtures(): Promise<void> {
    if (!import.meta.env.DEV) return;
    const { historyFixture, pinboardFixture } = await import("@pasteboard-pro/contract-fixtures");
    state.replaceItems(historyFixture);
    pinboards.value = pinboardFixture.map((pinboard) => structuredClone(pinboard));
  }

  const visibleItems = computed(() => {
    if (queryPending.value) return [];
    const items = state.visibleItems;
    if (pagedHistory) return items;
    const pinboardId = activePinboardId.value;
    const filtered = pinboardId === undefined
      ? items
      : isSmartPinboardId(pinboardId)
        ? filterSmartPinboardItems(items, pinboardId)
        : items.filter((item) => item.pinboardId === pinboardId);
    return applyListOrder(filtered, listOrders.value[listOrderScope(pinboardId)] ?? []);
  });
  const visibleItemIds = (): string[] => visibleItems.value.map((item) => item.id);
  const reorderEnabled = computed(
    () => query.value.trim().length === 0 && visibleItems.value.length > 1 && !listOrderState.saving.value,
  );
  const previewItem = computed(() => visibleItems.value.find((item) => item.id === previewItemId.value));
  const previewImageItems = computed(() => visibleItems.value.filter((item) => item.kind === "image"));
  const focusedItem = computed<PasteItem | undefined>(() =>
    visibleItems.value.find((item) => item.id === (state.selection.focus ?? state.selection.selected[0])),
  );

  function selectPreviewItem(itemId: string): void {
    if (visibleItems.value.some((item) => item.id === itemId)) {
      previewItemId.value = itemId;
    }
  }

  /** Update the active search query and invalidate any in-flight paged refresh.
   * @example updateQuery("invoice")
   */
  function updateQuery(value: string): void {
    if (value === query.value) return;
    query.value = value;
    queryPending.value = true;
    state.clearSelection();
    if (pagedHistory) resetPagedSnapshot();
    searchScheduler.schedule();
    if (value.length === 0) searchScheduler.flush();
  }

  function selectItem(itemId: string, extend: boolean, toggle: boolean): void {
    if (queryPending.value) return;
    const ids = visibleItemIds();
    if (!ids.includes(itemId)) return;
    if (extend) state.extendSelectionTo(itemId, ids);
    else if (toggle) state.toggleSelection(itemId);
    else state.replaceSelection(itemId);
    if (state.pasteStack.itemIds.length > 0) void clearPasteStack();
  }

  function focusLatestItem(itemId: string): void {
    if (listOrderState.consumeSuppressedLatestFocus(itemId)) return;
    if (query.value.trim().length > 0 || activePinboardId.value !== undefined) return;
    if (visibleItems.value.some((item) => item.id === itemId)) state.replaceSelection(itemId);
  }

  // Both loaders coalesce reads. Only the latest requested snapshot may reach the shelf.
  let historySyncSeq = 0;
  let refreshGuard: (() => boolean) | undefined;
  let pagerRefreshToken = 0;
  let lastCommittedPagerToken = 0;
  let pagerInvalidated = false;
  let activePagedRefresh: { token: number; isCurrent: (() => boolean) | undefined } | undefined;

  const loadLegacyHistory = createHistoryRefresh(
    async () => window.pasteboardPro?.searchHistory("", 10_000),
    (history) => {
      if (refreshGuard?.() === false || history === undefined) return;
      state.replaceItems(history.items);
      state.restoreSelection(visibleItemIds());
      status.value = `已载入 ${history.total} 条记录`;
    },
  );

  // Advance sync sequence and discard in-flight paged replies before scheduling the next query.
  function resetPagedSnapshot(): number {
    const seq = ++historySyncSeq;
    pagerInvalidated = true;
    pagerRefreshToken += 1;
    activePagedRefresh = undefined;
    historyPager?.invalidate();
    state.clearSelection();
    state.replaceResolvedItems([]);
    hasMoreHistory.value = false;
    return seq;
  }

  function createPager(): HistoryPager | undefined {
    if (!pagedHistory) return undefined;
    return new HistoryPager(
      (request) => pagerInvalidated
        ? Promise.resolve({ items: [], total: 0 })
        : window.pasteboardPro!.searchHistoryPage!(request),
      (page) => {
        if (pagerInvalidated || activePagedRefresh?.isCurrent?.() === false) return;
        if (activePagedRefresh !== undefined) {
          lastCommittedPagerToken = activePagedRefresh.token;
          activePagedRefresh = undefined;
        }
        state.replaceResolvedItems(page.items);
        queryPending.value = false;
        state.restoreSelection(page.items.map((item) => item.id));
        historyTotal.value = page.total;
        hasMoreHistory.value = page.nextCursor !== undefined;
        status.value = `已载入 ${page.items.length} / ${page.total} 条记录`;
      },
    );
  }
  const historyPager = createPager();

  function reportHistoryError(error: unknown): void {
    queryPending.value = false;
    status.value = error instanceof Error ? error.message : "历史加载失败";
  }

  /** Refresh the active page and report whether this call actually committed its result.
   * @example const committed = await loadPagedHistory(false, ownsLoad)
   */
  async function loadPagedHistory(preserveCount = true, isCurrent?: () => boolean): Promise<boolean> {
    searchScheduler.cancel();
    const token = ++pagerRefreshToken;
    const entry = { token, isCurrent };
    pagerInvalidated = false;
    activePagedRefresh = entry;
    try {
      await historyPager!.refresh({
        query: query.value,
        ...(activePinboardId.value === undefined ? {} : { pinboardId: activePinboardId.value }),
        orderedIds: [...(listOrders.value[listOrderScope(activePinboardId.value)] ?? [])],
      }, preserveCount);
      return lastCommittedPagerToken === token;
    } catch (error) {
      if (activePagedRefresh === entry && isCurrent?.() !== false) queryPending.value = false;
      throw error;
    } finally {
      if (activePagedRefresh === entry) activePagedRefresh = undefined;
    }
  }

  /** Only the latest sync may relock paste.
   * @example history.invalidateHistoryFreshness() */
  function invalidateHistoryFreshness(seq = historySyncSeq): void {
    if (seq === historySyncSeq) {
      historySyncSeq += 1;
      context.interaction.historyFresh = false;
    }
  }

  /** Refresh visible history and unlock paste only when a non-append load commits as latest.
   * @example await loadHistory(() => session.isCurrent())
   */
  async function loadHistory(isCurrent?: () => boolean, syncSeq?: number, preserveCount = true): Promise<boolean> {
    const seq = syncSeq ?? ++historySyncSeq;
    const session = context.captureSession();
    const ownsLoad = (): boolean => seq === historySyncSeq && isCurrent?.() !== false;

    try {
      if (pagedHistory && (panelMode === "preview" || panelMode === "editor")) {
        const id = previewItemId.value ?? params.get("itemId");
        const fingerprint = id === params.get("itemId") ? (params.get("fingerprint") ?? undefined) : undefined;
        const item = id === null || id === undefined
          ? undefined
          : await window.pasteboardPro?.getHistoryItem?.(id, fingerprint);
        if (!ownsLoad()) return false;
        state.replaceResolvedItems(item === undefined ? [] : [item]);
        return true;
      }

      let committed = true;
      if (pagedHistory) {
        committed = await loadPagedHistory(preserveCount, ownsLoad);
      } else {
        searchScheduler.flush();
        refreshGuard = ownsLoad;
        await loadLegacyHistory();
      }

      if (!committed || !ownsLoad()) {
        invalidateHistoryFreshness(seq);
        return false;
      }
      if (session.isCurrent() && !context.interaction.pendingHistory) {
        context.interaction.historyFresh = true;
      }
      return true;
    } catch (error) {
      invalidateHistoryFreshness(seq);
      throw error;
    } finally {
      if (refreshGuard === ownsLoad) refreshGuard = undefined;
    }
  }

  function loadMoreHistory(): void {
    if (queryPending.value || !hasMoreHistory.value) return;
    void historyPager?.loadMore().catch(reportHistoryError);
  }

  /** Load the current query/pinboard snapshot while guarding against view or session changes.
   * @example await loadActiveView(false)
   */
  function loadActiveView(preserveCount: boolean, extraGuard?: () => boolean): Promise<boolean> {
    const targetQuery = query.value;
    const targetPinboardId = activePinboardId.value;
    const session = context.captureSession();
    const ownsView = (): boolean =>
      session.isCurrent() &&
      query.value === targetQuery &&
      activePinboardId.value === targetPinboardId &&
      extraGuard?.() !== false;
    return loadHistory(ownsView, undefined, preserveCount);
  }

  /** Build the page request only after applying the current list order.
   * @example await history.refreshHistoryWithOrders(isCurrent)
   */
  async function refreshHistoryWithOrders(isCurrent?: () => boolean, preserveCount = true): Promise<boolean> {
    // A queued reveal fallback may have lost ownership before it even starts.
    if (isCurrent?.() === false) return false;

    const syncSeq = ++historySyncSeq;
    if (!await listOrderState.refresh(isCurrent) || isCurrent?.() === false || syncSeq !== historySyncSeq) {
      if (syncSeq === historySyncSeq && isCurrent?.() !== false) {
        queryPending.value = false;
      }
      invalidateHistoryFreshness(syncSeq);
      return false;
    }

    const appliedOrdersRev = listOrderState.getRevision();
    const appliedPinboardId = activePinboardId.value;
    const ownsRefresh = (): boolean =>
      isCurrent?.() !== false &&
      syncSeq === historySyncSeq &&
      appliedOrdersRev === listOrderState.getRevision() &&
      appliedPinboardId === activePinboardId.value;

    const committed = await loadHistory(ownsRefresh, syncSeq, preserveCount);
    return committed && ownsRefresh();
  }

  /** Resolve only once orders and the resulting history snapshot have settled.
   * @example await onHistoryChanged(event)
   */
  async function onHistoryChanged(event?: Event): Promise<boolean> {
    const detail = event === undefined ? undefined : (event as CustomEvent<unknown>).detail;
    if (Array.isArray(detail) && detail.length === 0) return false;
    try {
      if (!await refreshHistoryWithOrders()) return false;
      if (status.value.includes("正在同步历史") || status.value.includes("正在载入")) {
        status.value = "截图已存入历史并写入剪贴板";
      }
      return true;
    } catch (error) {
      status.value = error instanceof Error ? error.message : "历史加载失败";
      return false;
    }
  }

  /** Clear stale pinboard items/selection and block actions until the new pinboard loads.
   * @example await switchPinboardView(pinboard.id)
   */
  function switchPinboardView(pinboardId: string | undefined, reloadLegacy = false): Promise<boolean> {
    activePinboardId.value = pinboardId;
    state.clearSelection();
    if (pagedHistory) {
      const session = context.captureSession();
      context.interaction.pendingHistory?.settle(false);
      context.interaction.historyFresh = false;
      queryPending.value = true;
      searchScheduler.cancel();
      resetPagedSnapshot();
      return refreshHistoryWithOrders(
        () => session.isCurrent() && activePinboardId.value === pinboardId,
        false,
      );
    }

    searchScheduler.flush();
    queryPending.value = false;
    if (reloadLegacy) {
      context.interaction.historyFresh = false;
      return loadHistory();
    }
    state.restoreSelection(visibleItemIds());
    return Promise.resolve(true);
  }

  /** Clear stale pinboard items/selection and block actions until the new pinboard loads.
   * @example selectPinboard(pinboard.id)
   */
  function selectPinboard(pinboardId: string | undefined): void {
    void switchPinboardView(pinboardId).catch(reportHistoryError);
  }

  let pinboardsRequestSeq = 0;
  async function loadPinboards(): Promise<void> {
    const seq = ++pinboardsRequestSeq;
    const values = await window.pasteboardPro?.listPinboards();
    if (seq !== pinboardsRequestSeq || values === undefined) return;
    pinboards.value = values.map((value) => PinboardSchema.parse(value));
    if (
      activePinboardId.value !== undefined &&
      !isSmartPinboardId(activePinboardId.value) &&
      !pinboards.value.some((pinboard) => pinboard.id === activePinboardId.value)
    ) {
      selectPinboard(undefined);
    }
  }

  async function runPinboardMutation(
    action: () => Promise<unknown> | undefined,
    successStatus: string,
    failureStatus: string,
  ): Promise<void> {
    try {
      await action();
      await loadPinboards();
      status.value = successStatus;
    } catch (error) {
      status.value = error instanceof Error ? error.message : failureStatus;
    }
  }

  function createPinboard(name: string): Promise<void> {
    return runPinboardMutation(() => window.pasteboardPro?.createPinboard(name, "#6F61EA"), `已创建分组：${name}`, "创建分组失败");
  }

  function renamePinboard(id: string, name: string): Promise<void> {
    return runPinboardMutation(() => window.pasteboardPro?.renamePinboard(id, name), `已重命名分组：${name}`, "重命名分组失败");
  }

  function updatePinboardColor(id: string, color: string): Promise<void> {
    return runPinboardMutation(() => window.pasteboardPro?.updatePinboardColor(id, color), "已更新分组颜色", "更新分组颜色失败");
  }

  async function reorderPinboard({ id, beforeId, afterId }: PinboardReorderRequest): Promise<void> {
    const ids = new Set(pinboards.value.map((pinboard) => pinboard.id));
    if (!ids.has(id) || beforeId === id || afterId === id ||
      (beforeId !== undefined && !ids.has(beforeId)) ||
      (afterId !== undefined && !ids.has(afterId))) return;
    await runPinboardMutation(() => window.pasteboardPro?.movePinboard(id, beforeId, afterId), "已调整分组顺序", "调整分组顺序失败");
  }

  async function deletePinboard(id: string): Promise<void> {
    const pinboard = pinboards.value.find((candidate) => candidate.id === id);
    if (pinboard === undefined) return;
    context.interaction.nativeDialogOpen = true;
    let confirmed = false;
    try {
      confirmed = window.confirm(`删除分组“${pinboard.name}”？其中内容会保留在全部历史。`);
    } finally {
      window.setTimeout(() => { context.interaction.nativeDialogOpen = false; }, 250);
    }
    if (!confirmed) return;
    try {
      const result = await window.pasteboardPro?.deletePinboard(id);
      if (activePinboardId.value === id) {
        const refresh = switchPinboardView(undefined, true);
        const [, refreshed] = await Promise.all([loadPinboards(), refresh]);
        if (!refreshed) return;
      } else {
        await Promise.all([loadPinboards(), loadHistory()]);
      }
      status.value = `已删除分组，保留 ${result?.unassignedItems ?? 0} 项历史`;
    } catch (error) {
      status.value = error instanceof Error ? error.message : "删除分组失败";
    }
  }

  async function assignPinboard(pinboardId: string | undefined, draggedItemId: string): Promise<void> {
    const itemIds = assignmentItemIds(state.selection.selected, draggedItemId);
    try {
      await window.pasteboardPro?.assignItemsToPinboard(itemIds, pinboardId);
      await loadHistory();
      status.value = pinboardId === undefined ? `已将 ${itemIds.length} 项移出分组` : `已将 ${itemIds.length} 项加入分组`;
    } catch (error) {
      status.value = error instanceof Error ? error.message : "分组移动失败";
    }
  }

  function resetShelfViewForReuse(): void {
    const filterChanged = query.value !== "" || activePinboardId.value !== undefined || queryPending.value;
    searchScheduler.cancel();
    if (!filterChanged) {
      state.selectFirst(visibleItemIds());
      return;
    }
    query.value = "";
    activePinboardId.value = undefined;
    state.clearSelection();
    if (pagedHistory) {
      queryPending.value = true;
      const seq = resetPagedSnapshot();
      void loadPagedHistory(false, () => seq === historySyncSeq).catch((error) => {
        invalidateHistoryFreshness(seq);
        reportHistoryError(error);
      });
      return;
    }
    queryPending.value = false;
    state.setQuery("");
    state.selectFirst(visibleItemIds());
  }

  return {
    state, pinboards, query, pagedHistory, historyTotal, hasMoreHistory, queryPending,
    activePinboardId, listOrders, previewItemId, visibleItems, reorderEnabled, previewItem, previewImageItems, focusedItem,
    selectPreviewItem,
    updateQuery: (value: string) => {
      updateQuery(value);
      syncQueryToHostSearch(value);
    },
    selectItem, focusLatestItem, selectPinboard, reorderVisibleItems,
    loadDevelopmentFixtures, loadHistory, refreshHistoryWithOrders, loadMoreHistory, loadPinboards, reportHistoryError,
    createPinboard, renamePinboard, updatePinboardColor, reorderPinboard, deletePinboard, assignPinboard,
    onHistoryChanged, resetShelfViewForReuse, invalidateHistoryFreshness,
    get historySyncSeq() { return historySyncSeq; },
    flushSearch: () => searchScheduler.flush(),
    whenSearchIdle: (): Promise<void> => historyPager?.whenIdle() ?? Promise.resolve(),
    loadMoreForNavigation: () => historyPager?.loadMore(),
    dispose: () => { searchScheduler.dispose(); historyPager?.dispose(); },
  };
}
export type ApplicationHistory = ReturnType<typeof useApplicationHistory>;
