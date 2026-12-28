import { nextTick, onBeforeUnmount, onMounted, watch, type Ref, type WatchStopHandle } from "vue";
import type { DockEdge } from "@pasteboard-pro/design-tokens";
import { defaultWindowPreferences, type ShelfUiVersion } from "../preload/window-preferences";
import { markWindowReady } from "../window-ready";
import { shouldShowWhatsNew } from "./whats-new";
import type { ApplicationWindowContext } from "./application-window-context";
import type { ApplicationHistory } from "./use-application-history";
import type { ApplicationSettings } from "./use-application-settings";
import type { ApplicationActions } from "./use-application-actions";

import type { ShelfShownDetail } from "../preload/window";
import { createRevealHistoryBarrier } from "./shelf-reveal-history";
import { bindEmbeddedHostSearch } from "./ztools-floating";

function isDockEdge(value: unknown): value is DockEdge {
  return (
    value === "top" ||
    value === "bottom" ||
    value === "left" ||
    value === "right" ||
    value === "floating"
  );
}

function isShelfUiVersion(value: unknown): value is ShelfUiVersion {
  return value === "classic" || value === "modern";
}

export function useApplicationLifecycle(
  context: ApplicationWindowContext,
  history: ApplicationHistory,
  settings: ApplicationSettings,
  actions: ApplicationActions,
  options: {
    status: Ref<string>;
    paused: Ref<boolean>;
    startupError: Ref<string | undefined>;
    onKeydown: (event: KeyboardEvent) => Promise<void>;
    openWhatsNew: () => void;
    focusListCard?: (itemId: string | undefined) => void;
    scrollTimelineToStart?: () => void;
  },
) {
  const { isEmbeddedFloating, isShelfMode, panelMode, params, requiresHostUpgrade, pointerReorderActive, shelfDrag, dismissShelf } = context;
  const { state, visibleItems, previewItemId, listOrders, loadDevelopmentFixtures, loadHistory, loadPinboards, onHistoryChanged } = history;
  const { windowPreferences, colorScheme, prefersDark, settingsSaving, loadSettings } = settings;
  const { selectionPasteNotice, queueSaving, editor, onPasteStackChanged, closeInlinePreview } = actions;
  const { status, paused, startupError, onKeydown, openWhatsNew, focusListCard, scrollTimelineToStart } = options;

  let revealTransitionRafId: number | undefined;
  let historyRefresh: Promise<boolean> | undefined;
  let historyRefreshSeq = 0;
  let preferencesEpoch = 0;
  let shownUiVersionOverride: ShelfUiVersion | undefined;
  let privacyEpoch = 0;
  let listOrdersEpoch = 0;
  let pasteStackEpoch = 0;
  let keydownRegistered = false;
  let shelfFocusListenersRegistered = false;
  let unbindEmbeddedHostSearch: (() => void) | undefined;
  let unmounted = false;
  const initWatchers = new Set<WatchStopHandle>();

  function watchUntilSettled<T>(source: () => T, onChange: () => void): () => void {
    const stop = watch(source, onChange, { flush: "sync" });
    initWatchers.add(stop);
    return () => {
      if (initWatchers.delete(stop)) stop();
    };
  }

  async function runGuardedInitTask<T>(
    source: () => unknown,
    getEpoch: () => number,
    bumpEpoch: () => void,
    load: () => Promise<T>,
    apply: (value: T) => void | Promise<void>,
  ): Promise<void> {
    const initialEpoch = getEpoch();
    const stop = watchUntilSettled(source, bumpEpoch);
    try {
      const value = await load();
      stop();
      if (unmounted || getEpoch() !== initialEpoch) return;
      await apply(value);
    } finally {
      stop();
    }
  }

  function cancelRevealTransitionUnlock(): void {
    if (revealTransitionRafId !== undefined && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(revealTransitionRafId);
      revealTransitionRafId = undefined;
    }
  }

  function scheduleRevealTransitionUnlock(): void {
    if (document.documentElement.dataset.pbShelfHidden !== "true") return;
    cancelRevealTransitionUnlock();
    if (typeof window.requestAnimationFrame !== "function") {
      if (!context.interaction.shelfHidden) {
        delete document.documentElement.dataset.pbShelfHidden;
      }
      return;
    }
    revealTransitionRafId = window.requestAnimationFrame(() => {
      revealTransitionRafId = undefined;
      if (!unmounted && !context.interaction.shelfHidden) {
        delete document.documentElement.dataset.pbShelfHidden;
      }
    });
  }

  function onMirrored(event: Event): void {
    const detail = (event as CustomEvent<{ imported: number }>).detail;
    status.value = detail.imported > 0 ? `已导入 ${detail.imported} 条记录` : "历史已同步";
  }

  /** Remember failed refreshes even when no reveal barrier is waiting.
   * @example window.addEventListener("pasteboard-pro:history-changed", handleHistoryChanged)
   */
  function handleHistoryChanged(event: Event): void {
    const detail = (event as CustomEvent<unknown>).detail;
    if (Array.isArray(detail) && detail.length === 0) return;
    listOrdersEpoch += 1;
    const refresh = onHistoryChanged(event);
    historyRefreshSeq = history.historySyncSeq;
    historyRefresh = refresh;
    context.interaction.pendingHistory?.follow(refresh);
    void refresh.then((fresh) => {
      if (historyRefresh !== refresh) return;
      historyRefresh = undefined;
      if (!fresh) history.invalidateHistoryFreshness(historyRefreshSeq);
    });
  }

  function handlePasteStackChanged(event: Event): void {
    pasteStackEpoch += 1;
    onPasteStackChanged(event);
  }

  function onFloatingEnter(): void {
    if (isEmbeddedFloating && previewItemId.value !== undefined) {
      closeInlinePreview();
    }
  }

  function focusRevealedShelfItem(): void {
    const targetId =
      history.query.value.trim().length === 0 &&
      history.activePinboardId.value === undefined
        ? state.selectFirst(visibleItems.value.map((item) => item.id))
        : state.selection.focus ?? state.selection.selected[0];
    if (targetId !== undefined) {
      focusListCard?.(targetId);
    }
  }

  function onWindowFocus(): void {
    if (isShelfMode) {
      context.interaction.shelfHidden = false;
      context.interaction.shelfHasFocused = true;
      context.interaction.nativeDialogOpen = false;
      scheduleRevealTransitionUnlock();
      if (!requiresHostUpgrade && startupError.value === undefined && shouldShowWhatsNew()) {
        openWhatsNew();
      }
    }
  }

  function onWindowBlur(): void {
    if (isEmbeddedFloating) return;
    if (pointerReorderActive.value) return;
    if (isShelfMode && context.interaction.shelfHasFocused && !context.interaction.nativeDialogOpen && !queueSaving.value && !settingsSaving.value && !shelfDrag.deferBlur()) {
      void dismissShelf();
    }
  }

  function onShelfHidden(event: Event): void {
    if (!isShelfMode) return;
    const detail = (event as WindowEventMap["pasteboard-pro:shelf-hidden"]).detail;
    context.advanceSession(detail?.showSeq, detail?.requestId);
    actions.resetPasteStackSession();
    context.interaction.shelfHidden = true;
    context.interaction.shelfHasFocused = false;
    context.interaction.nativeDialogOpen = false;
    context.interaction.activeShowSeq = undefined;
    cancelRevealTransitionUnlock();
    document.documentElement.dataset.pbShelfHidden = "true";
    shelfDrag.reset();
    selectionPasteNotice.value = undefined;
    if (isEmbeddedFloating && previewItemId.value !== undefined) {
      closeInlinePreview();
    }
    scrollTimelineToStart?.();
    history.resetShelfViewForReuse();
    const activeElement = document.activeElement;
    if (
      typeof HTMLInputElement !== "undefined" &&
      activeElement instanceof HTMLInputElement &&
      activeElement.matches("[data-pb-search]")
    ) {
      activeElement.blur();
    }
  }

  function onShelfShown(event: Event): void {
    if (!isShelfMode) return;
    const detail = (event as CustomEvent<ShelfShownDetail | undefined>).detail;
    context.advanceSession();
    actions.resetPasteStackSession();
    if (typeof detail?.supportsWarmHide === "boolean") context.interaction.supportsWarmHide = detail.supportsWarmHide;
    const generation = context.interaction.sessionGeneration;
    context.interaction.shelfHidden = false;
    context.interaction.activeShowSeq = typeof detail?.showSeq === "number" ? detail.showSeq : undefined;
    selectionPasteNotice.value = undefined;
    if (isDockEdge(detail?.dockEdge) && detail.dockEdge !== state.dockEdge) {
      state.setDockEdge(detail.dockEdge);
    }
    if (isShelfUiVersion(detail?.uiVersion)) {
      shownUiVersionOverride = detail.uiVersion;
      if (detail.uiVersion !== windowPreferences.value.uiVersion) {
        windowPreferences.value = {
          ...windowPreferences.value,
          uiVersion: detail.uiVersion,
        };
      }
    }
    context.interaction.shelfHasFocused ||= document.hasFocus();
    context.interaction.nativeDialogOpen = false;
    scheduleRevealTransitionUnlock();
    // The reveal barrier now owns the pre-reveal refresh, not its old completion handler.
    const pendingRefresh = historyRefresh;
    historyRefresh = undefined;
    if (detail?.hasPendingHistory || pendingRefresh || !context.interaction.historyFresh) {
      // A slow refresh must not leave the old selection available after the safety timeout.
      if (!history.query.value.trim() && history.activePinboardId.value === undefined) {
        state.clearSelection();
      }
      const barrier = createRevealHistoryBarrier(context.interaction, history.whenSearchIdle, focusRevealedShelfItem, {
        immediate: !detail?.hasPendingHistory && !pendingRefresh,
        loadHistory(isCurrent) {
          listOrdersEpoch += 1;
          const refresh = history.refreshHistoryWithOrders(isCurrent);
          historyRefreshSeq = history.historySyncSeq;
          return refresh;
        },
        reportFailure: () => {
          history.invalidateHistoryFreshness(historyRefreshSeq);
          status.value = "历史刷新失败，已暂停粘贴，请重新打开剪贴板重试";
        },
      });
      if (!detail?.hasPendingHistory && pendingRefresh) barrier.follow(pendingRefresh);
      return;
    }
    if (history.queryPending.value) {
      void history.whenSearchIdle().catch(() => undefined).then(() => {
        if (unmounted || generation !== context.interaction.sessionGeneration || context.interaction.shelfHidden) return;
        focusRevealedShelfItem();
      });
      return;
    }
    focusRevealedShelfItem();
  }

  function onColorSchemeChange(event: MediaQueryListEvent): void {
    prefersDark.value = event.matches;
  }

  async function onWindowPreferencesChanged(): Promise<void> {
    const epoch = ++preferencesEpoch;
    shownUiVersionOverride = undefined;
    try {
      const preferences = await window.pasteboardPro?.getWindowPreferences();
      if (!unmounted && preferences !== undefined && epoch === preferencesEpoch) {
        windowPreferences.value = preferences;
      }
    } catch {
      // Keep current preferences on transient preload read failure.
    }
  }

  async function onPrivacySettingsChanged(): Promise<void> {
    const epoch = ++privacyEpoch;
    try {
      const privacy = await window.pasteboardPro?.getPrivacySettings();
      if (!unmounted && privacy !== undefined && epoch === privacyEpoch) {
        paused.value = privacy.pause.paused;
      }
    } catch {
      // Keep current capture pause state on transient preload read failure.
    }
  }

  async function onPinboardsChanged(): Promise<void> {
    try {
      await loadPinboards();
    } catch {
      // Keep current pinboards on transient preload read failure.
    }
  }

  async function initializeShelf(): Promise<void> {
    context.interaction.shelfHasFocused = document.hasFocus();
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("blur", onWindowBlur);
    shelfFocusListenersRegistered = true;
    window.addEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
    window.addEventListener("pasteboard-pro:shelf-shown", onShelfShown);
    window.addEventListener("pasteboard-pro:history-mirrored", onMirrored);
    window.addEventListener("pasteboard-pro:history-changed", handleHistoryChanged);
    window.addEventListener("pasteboard-pro:privacy-settings-changed", onPrivacySettingsChanged);
    window.addEventListener("pasteboard-pro:pinboards-changed", onPinboardsChanged);
    if (isEmbeddedFloating) {
      unbindEmbeddedHostSearch = bindEmbeddedHostSearch(
        () => history.query.value,
        history.updateQuery,
      );
    }

    const initialPrefsEpoch = preferencesEpoch;
    const loadPrefsTask = (async () => {
      const preferences = await window.pasteboardPro?.getWindowPreferences();
      if (unmounted || preferencesEpoch !== initialPrefsEpoch) return;
      const resolved = preferences ?? structuredClone(defaultWindowPreferences);
      windowPreferences.value = shownUiVersionOverride === undefined
        ? resolved
        : { ...resolved, uiVersion: shownUiVersionOverride };
    })();

    const privacyTask = runGuardedInitTask(
      () => paused.value,
      () => privacyEpoch,
      () => { privacyEpoch += 1; },
      async () => window.pasteboardPro?.getPrivacySettings(),
      (privacy) => { paused.value = privacy?.pause.paused ?? false; },
    );

    const listOrdersTask = runGuardedInitTask(
      () => listOrders.value,
      () => listOrdersEpoch,
      () => { listOrdersEpoch += 1; },
      async () => window.pasteboardPro?.getListOrders(),
      (savedListOrders) => { listOrders.value = savedListOrders ?? {}; },
    );

    const historyTask = listOrdersTask.then(() => loadHistory());

    const pasteStackTask = runGuardedInitTask(
      () => state.pasteStack,
      () => pasteStackEpoch,
      () => { pasteStackEpoch += 1; },
      async () => window.pasteboardPro?.getPasteStack(),
      async (pasteStack) => {
        const platformCapabilities = window.pasteboardPro?.getPlatformCapabilities();
        if (pasteStack !== undefined && (platformCapabilities?.supportsGlobalPasteQueue ?? true)) {
          state.setPasteStack(pasteStack);
        } else if (pasteStack !== undefined && pasteStack.itemIds.length > 0) {
          const cleared = { direction: pasteStack.direction, itemIds: [] as string[] };
          state.setPasteStack(cleared, true);
          await window.pasteboardPro?.savePasteStack(cleared);
          status.value = "已清理仅支持 macOS 的旧粘贴队列";
        }
      },
    );

    const pinboardsTask = loadPinboards();

    await Promise.all([
      loadPrefsTask, privacyTask, listOrdersTask, pasteStackTask, historyTask, pinboardsTask,
    ]);

    if (!unmounted && document.hasFocus() && shouldShowWhatsNew()) {
      openWhatsNew();
    }
  }

  async function initializeWindow(): Promise<void> {
    if (requiresHostUpgrade) return;
    if (!import.meta.env.DEV && window.pasteboardPro === undefined) {
      throw new Error("Paste preload bridge is unavailable");
    }
    window.addEventListener("keydown", onKeydown);
    keydownRegistered = true;
    window.addEventListener("dragstart", shelfDrag.start);
    window.addEventListener("dragend", shelfDrag.end);
    window.addEventListener("pasteboard-pro:paste-stack-changed", handlePasteStackChanged);
    window.addEventListener("pasteboard-pro:floating-enter", onFloatingEnter);
    window.addEventListener(
      "pasteboard-pro:window-preferences-changed",
      onWindowPreferencesChanged,
    );
    colorScheme.addEventListener("change", onColorSchemeChange);
    await loadDevelopmentFixtures();
    if (isShelfMode && panelMode === undefined) {
      await initializeShelf();
      return;
    }
    const preferences = await window.pasteboardPro?.getWindowPreferences();
    windowPreferences.value =
      preferences ?? structuredClone(defaultWindowPreferences);
    if (panelMode === "sync" || panelMode === "privacy") {
      const requestedTab = params.get("tab");
      await loadSettings(
        panelMode === "sync"
          ? "sync"
          : requestedTab === "appearance" || requestedTab === "privacy"
            ? requestedTab
            : "general",
      );
      return;
    }
    if (panelMode === "preview") {
      previewItemId.value = params.get("itemId") ?? undefined;
      await loadHistory();
      return;
    }
    if (panelMode === "editor") {
      const mode = params.get("mode");
      const itemId = params.get("itemId") ?? undefined;
      if (mode === "create") {
        editor.value = {
          mode,
          title: "",
          text: "",
          ...(params.get("pinboardId") === null
            ? {}
            : { pinboardId: params.get("pinboardId")! }),
        };
        return;
      }
      if ((mode === "edit" || mode === "rename") && itemId !== undefined) {
        await loadHistory();
        const item = visibleItems.value.find((candidate) => candidate.id === itemId);
        if (item !== undefined) {
          editor.value = {
            mode,
            itemId,
            title: item.title ?? "",
            text: item.payload.text ?? item.ocrText ?? "",
          };
        }
      }
      return;
    }
  }

  onMounted(async () => {
    if (context.interaction.shelfHidden) {
      document.documentElement.dataset.pbShelfHidden = "true";
    }
    try {
      await initializeWindow();
    } catch (error) {
      console.error("Paste initial content failed to load", error);
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      startupError.value = `加载失败，请关闭后重新打开 Paste (${detail})`;
    }
    if (unmounted) return;
    const failed = startupError.value !== undefined || requiresHostUpgrade;
    if (failed) {
      context.interaction.forceCloseOnDismiss = true;
      if (!keydownRegistered) {
        window.addEventListener("keydown", onKeydown);
        keydownRegistered = true;
      }
      if (isShelfMode && !shelfFocusListenersRegistered) {
        context.interaction.shelfHasFocused = document.hasFocus();
        window.addEventListener("focus", onWindowFocus);
        window.addEventListener("blur", onWindowBlur);
        shelfFocusListenersRegistered = true;
      }
    }
    // nextTick includes child updates from the initial history and theme. Unlike
    // requestAnimationFrame, it also runs while an Electron window is hidden.
    await nextTick();
    if (unmounted) return;
    markWindowReady(failed ? "error" : "ok");
  });

  onBeforeUnmount(() => {
    unmounted = true;
    context.advanceSession();
    for (const stop of initWatchers) stop();
    initWatchers.clear();
    cancelRevealTransitionUnlock();
    unbindEmbeddedHostSearch?.();
    unbindEmbeddedHostSearch = undefined;
    delete document.documentElement.dataset.pbShelfHidden;
    history.dispose();
    window.removeEventListener("keydown", onKeydown);
    window.removeEventListener("dragstart", shelfDrag.start);
    window.removeEventListener("dragend", shelfDrag.end);
    window.removeEventListener("pasteboard-pro:paste-stack-changed", handlePasteStackChanged);
    window.removeEventListener("pasteboard-pro:floating-enter", onFloatingEnter);
    window.removeEventListener("focus", onWindowFocus);
    window.removeEventListener("blur", onWindowBlur);
    window.removeEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
    window.removeEventListener("pasteboard-pro:shelf-shown", onShelfShown);
    window.removeEventListener("pasteboard-pro:history-mirrored", onMirrored);
    window.removeEventListener("pasteboard-pro:history-changed", handleHistoryChanged);
    window.removeEventListener("pasteboard-pro:privacy-settings-changed", onPrivacySettingsChanged);
    window.removeEventListener("pasteboard-pro:pinboards-changed", onPinboardsChanged);
    window.removeEventListener(
      "pasteboard-pro:window-preferences-changed",
      onWindowPreferencesChanged,
    );
    colorScheme.removeEventListener("change", onColorSchemeChange);
  });
}
