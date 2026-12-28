import type { DockEdge } from "@pasteboard-pro/design-tokens";
import { randomUUID } from "node:crypto";
import { clearClipboardHistory as clearStoredClipboardHistory } from "./clear-history";
import {
  detachDatabaseCommitLock,
  runDatabaseCommit,
} from "./clipboard-write-coordinator";
import {
  CLEAR_HISTORY_REQUEST_CHANNEL, CLEAR_HISTORY_RESULT_CHANNEL,
  HistoryClearRpcClient, createHistoryClearRequestHandler,
} from "./history-clear-rpc";
import { type MirrorHostHistoryResult } from "./clipboard-store";
import { createClipboardHistoryPoller } from "./clipboard-history-poller";
import {
  ownsClipboardHistoryMirror,
  type ClipboardWindowRole,
} from "./clipboard-window-role";
import { ensureZToolsAutoStart } from "./auto-start";
import { takeRecordChanges } from "./record-index";
import { MirroredImagePersistenceError } from "./mirrored-image";
import { MirrorImageRetryPendingError } from "./clipboard-history-mirror";
import { createImageRetryScheduler, ImageRetryCancelledError } from "./image-retry-scheduler";
import { type PrivacySettings } from "./privacy";
import { DEFAULT_SYNC_INTERVAL_MINUTES, type SyncSettings } from "./sync-store";
import { createSearchHistoryHandler } from "./tools";
import type { WindowPreferences } from "./window-preferences";
import {
  HISTORY_CHANGED_CHANNEL, PINBOARDS_CHANGED_CHANNEL, SCREEN_PROTECTION_CHANNEL,
  SHELF_EDGE_CHANNEL, SYNC_SETTINGS_CHANGED_CHANNEL, WINDOW_PREFERENCES_CHANGED_CHANNEL,
} from "./window-channels";
import {
  executeCoordinatorHistoryMirror, initializeStartupVaultSync, registerPrimaryIpcListeners,
  runCoordinatorRetention, runCoordinatorVaultSyncPass,
} from "./ztools-coordinator-helpers";
import { createZToolsFloatingController } from "./ztools-floating";
import type { ElectronClipboard, IpcRendererLike, ZToolsHost } from "./ztools-preload-contracts";
import type { SupportedPreloadServices } from "./ztools-preload-services";

const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1_000;

export type HistoryCoordinatorEnvironment = Readonly<{
  ztools: ZToolsHost;
  clipboard: ElectronClipboard;
  ipcRenderer: IpcRendererLike;
  window: Window;
  role: ClipboardWindowRole;
  services: SupportedPreloadServices;
}>;

export type ZToolsHistoryCoordinator = ReturnType<typeof createZToolsHistoryCoordinator>;

export function createZToolsHistoryCoordinator(environment: HistoryCoordinatorEnvironment) {
  const { ztools, clipboard, ipcRenderer, window, role, services } = environment;
  const {
    database, historySearch, isPrimaryWindow, pasteStackRuntime, panelWindows,
    privacyStore, shelfWindows, store, syncRepository, syncStore,
    thumbnailService, windowPreferencesStore,
  } = services;

  let synchronization: Promise<unknown> = Promise.resolve();
  let vaultSynchronization: Promise<SyncSettings> | undefined;
  let vaultSyncRequested = false;
  let shelfActivation = Promise.resolve();
  let pendingShelfActivations = 0;
  let startupMirrorTimer: ReturnType<typeof setTimeout> | undefined;
  let startupPrewarmCancelled = false;
  let lastRetentionRun = 0;
  let vaultSyncIntervalTimer: NodeJS.Timeout | undefined;
  const primaryConfigCache = services.primaryConfigCache;
  const floating = createZToolsFloatingController({ ztools, window, shelfWindows });

  /**
   * Use a paired snapshot so a slow preferences read cannot mask a privacy change.
   * @example const { privacy, windowPreferences } = await readPrimaryConfig();
   */
  function readPrimaryConfig() {
    if (primaryConfigCache !== undefined) {
      return primaryConfigCache.warm();
    }

    return Promise.all([privacyStore.get(), windowPreferencesStore.get()])
      .then(([privacy, windowPreferences]) => ({ privacy, windowPreferences }));
  }

  function cancelStartupMirror(): void {
    if (startupMirrorTimer !== undefined) { globalThis.clearTimeout(startupMirrorTimer); startupMirrorTimer = undefined; }
  }

  function clearVaultSyncInterval(): void {
    if (vaultSyncIntervalTimer !== undefined) { clearInterval(vaultSyncIntervalTimer); vaultSyncIntervalTimer = undefined; }
  }

  function completeShelfToggle(
    settings: PrivacySettings,
    windowPreferences: WindowPreferences,
  ): void {
    if (floating.handlePluginEnter({
      edge: windowPreferences.dockEdge,
      cancelStartupMirror,
      onShelfHidden: () => historyPoller.notifyShelfClosed(),
      requestHistoryMirror,
    })) {
      return;
    }
    ztools.setExpendHeight?.(0);
    const opened = shelfWindows.toggle(activeDisplay(), {
      edge: windowPreferences.dockEdge,
      uiVersion: windowPreferences.uiVersion,
      contentProtection: settings.screenShareProtection,
      skipHideMainWindow: true,
    });
    ztools.hideMainWindow(opened === undefined);
    ztools.outPlugin();
    if (opened !== undefined) {
      cancelStartupMirror();
      historyPoller.notifyShelfOpened();
    } else {
      historyPoller.notifyShelfClosed();
    }
  }

  function activeDisplay() {
    const display = ztools.getDisplayNearestPoint(ztools.getCursorScreenPoint());
    return { id: display.id, bounds: { ...display.bounds }, workArea: { ...display.workArea } };
  }

  function applyShelfContentProtection(enabled: boolean): void {
    if (isPrimaryWindow) {
      shelfWindows.setContentProtection(enabled);
      return;
    }
    if (ztools.sendToParent !== undefined) {
      ztools.sendToParent(SCREEN_PROTECTION_CHANNEL, enabled);
      return;
    }
    shelfWindows.setContentProtection(enabled);
  }

  function repositionShelf(edge: DockEdge): Promise<void> {
    pendingShelfActivations += 1;
    const next = shelfActivation.then(async () => {
      const { privacy, windowPreferences: preferences } = await readPrimaryConfig();
      if (floating.handleEdgeSwitch(edge)) return;
      shelfWindows.open(activeDisplay(), {
        edge,
        uiVersion: preferences.uiVersion,
        contentProtection: privacy.screenShareProtection,
      });
    });
    shelfActivation = next.catch(() => undefined).finally(() => {
      pendingShelfActivations = Math.max(0, pendingShelfActivations - 1);
    });
    return next;
  }

  function requestShelfEdge(edge: DockEdge): void {
    if (isPrimaryWindow) {
      void repositionShelf(edge).catch(reportSynchronizationError);
      return;
    }
    if (ztools.sendToParent !== undefined) ztools.sendToParent(SHELF_EDGE_CHANNEL, edge);
  }

  function broadcastHistoryChanged(changes?: readonly string[]): void {
    thumbnailService.invalidateRecordIndex();
    window.dispatchEvent(
      changes === undefined
        ? new CustomEvent(HISTORY_CHANGED_CHANNEL)
        : new CustomEvent(HISTORY_CHANGED_CHANNEL, { detail: changes }),
    );
    if (isPrimaryWindow) {
      shelfWindows.notifyHistoryChanged(changes);
      panelWindows.notifyHistoryChanged();
      return;
    }
    if (changes === undefined) {
      ztools.sendToParent?.(HISTORY_CHANGED_CHANNEL);
    } else {
      ztools.sendToParent?.(HISTORY_CHANGED_CHANNEL, changes);
    }
  }

  function broadcastWindowPreferencesChanged(): void {
    window.dispatchEvent(new CustomEvent(WINDOW_PREFERENCES_CHANGED_CHANNEL));
    if (isPrimaryWindow) {
      shelfWindows.notifyWindowPreferencesChanged?.();
      return;
    }
    ztools.sendToParent?.(WINDOW_PREFERENCES_CHANGED_CHANNEL);
  }

  function broadcastPinboardsChanged(): void {
    window.dispatchEvent(new CustomEvent(PINBOARDS_CHANGED_CHANNEL));
    if (isPrimaryWindow) {
      shelfWindows.notifyPinboardsChanged?.();
      return;
    }
    ztools.sendToParent?.(PINBOARDS_CHANGED_CHANNEL);
  }

  function configureVaultSyncInterval(settings: SyncSettings): void {
    clearVaultSyncInterval();
    if (!settings.enabled) return;
    const intervalMinutes = Math.max(1, settings.intervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES);
    vaultSyncIntervalTimer = setInterval(() => {
      void scheduleVaultSync().catch(reportSynchronizationError);
    }, intervalMinutes * 60 * 1_000);
    (vaultSyncIntervalTimer as unknown as { unref?: () => void }).unref?.();
  }

  function broadcastSyncSettingsChanged(settings: SyncSettings): void {
    window.dispatchEvent(new CustomEvent(SYNC_SETTINGS_CHANGED_CHANNEL, { detail: settings }));
    if (isPrimaryWindow) {
      configureVaultSyncInterval(settings);
      return;
    }
    ztools.sendToParent?.(SYNC_SETTINGS_CHANGED_CHANNEL, settings);
  }

  function reportSynchronizationError(error: unknown): void {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:sync-error", {
      detail: error instanceof Error ? error.message : String(error),
    }));
  }

  function triggerFastHistoryMirror(): void {
    if (isPrimaryWindow) void imageRetryScheduler.requestFast().catch(reportSynchronizationError);
  }

  function scheduleVaultSync(): Promise<SyncSettings> {
    return detachDatabaseCommitLock(() => {
      vaultSyncRequested = true;
      if (vaultSynchronization !== undefined) return vaultSynchronization;
      vaultSynchronization = (async () => {
        let settings = await syncStore.getSettings();
        if (!settings.enabled) {
          vaultSyncRequested = false;
          return settings;
        }
        do {
          vaultSyncRequested = false;
          settings = await syncStore.getSettings();
          if (!settings.enabled) break;
          settings = await runCoordinatorVaultSyncPass({
            services,
            window,
            runCommit: (action) => runHistoryMutation(action, false),
            broadcastWindowPreferencesChanged,
            broadcastPinboardsChanged,
            broadcastHistoryChanged,
          });
        } while (vaultSyncRequested);
        return settings;
      })().finally(() => {
        vaultSynchronization = undefined;
      });
      return vaultSynchronization;
    });
  }

  async function runRetentionIfDue(privacy?: PrivacySettings): Promise<void> {
    const now = Date.now();
    if (now - lastRetentionRun < RETENTION_INTERVAL_MS) return;
    const ok = await runCoordinatorRetention({
      now,
      privacyStore,
      store,
      syncRepository,
      window,
      ...(privacy === undefined ? {} : { privacy }),
    });
    lastRetentionRun = ok ? now : now - RETENTION_INTERVAL_MS + 5 * 60 * 1_000;
  }

  function runHistoryMutation<T>(action: () => Promise<T>, reportFailure = true): Promise<T> {
    const next = synchronization.then(() => runDatabaseCommit(database, action));
    synchronization = next.catch(reportFailure ? reportSynchronizationError : () => undefined);
    return next;
  }

  const clearRpc = !isPrimaryWindow && ztools.sendToParent !== undefined
    ? new HistoryClearRpcClient(randomUUID(), (id) => ztools.sendToParent!(CLEAR_HISTORY_REQUEST_CHANNEL, id))
    : undefined;
  window.addEventListener(CLEAR_HISTORY_RESULT_CHANNEL, (event) =>
    clearRpc?.receive((event as CustomEvent<unknown>).detail),
  );
  window.addEventListener("beforeunload", () => {
    clearVaultSyncInterval();
    cancelStartupMirror();
    startupPrewarmCancelled = true;
    historyPoller.dispose();
    shelfWindows.dispose?.();
    clearRpc?.dispose();
    imageRetryScheduler.dispose();
  });

  async function clearClipboardHistory() {
    if (!isPrimaryWindow) {
      if (clearRpc !== undefined) return clearRpc.request();
      throw new Error("当前窗口无法确认历史清理，请从主窗口重试");
    }
    cancelStartupMirror();
    const resume = imageRetryScheduler.suspend();
    const resumePoller = historyPoller.suspend();
    return runHistoryMutation(async () => {
      const result = await clearStoredClipboardHistory(
        store, { delete: (blob) => syncRepository.deleteLocalBlob(blob) }, clipboard, ztools.clipboard,
      );
      historyPoller.resetObservedCursor();
      await pasteStackRuntime?.replace({ itemIds: [], direction: "forward" }, true);
      takeRecordChanges(database);
      broadcastHistoryChanged(undefined);
      void scheduleVaultSync().catch(reportSynchronizationError);
      return result;
    }).catch((error: unknown) => {
      try {
        takeRecordChanges(database);
        broadcastHistoryChanged(undefined);
      } catch {
        // Preserve the original clear failure.
      }
      throw error;
    }).finally(() => {
      resume();
      resumePoller();
    });
  }

  const handleClearRequest = createHistoryClearRequestHandler(clearClipboardHistory, (reply) => {
    shelfWindows.notifyClearHistoryResult(reply);
    panelWindows.notifyClearHistoryResult(reply);
  });

  const historyPoller = createClipboardHistoryPoller({
    readLatestHostItem: async () => (await ztools.clipboard.getHistory(1, 1)).items[0],
    requestMirror: () => scheduleHistoryMirror(),
    isShelfVisible: () => shelfWindows.isLocallyVisible?.() ?? shelfWindows.isOpen?.() ?? false,
  });

  function performHistoryMirror(isCurrent: () => boolean): Promise<MirrorHostHistoryResult> {
    historyPoller.notifyMirrorActivity();
    return runHistoryMutation(
      () => executeCoordinatorHistoryMirror({
        isCurrent,
        ztools,
        window,
        services,
        runRetentionIfDue,
        broadcastHistoryChanged,
        scheduleVaultSync,
        reportSynchronizationError,
        onCursorObserved: (cursor) => historyPoller.notifyCursorObserved(cursor),
      }),
      false,
    ).then((result) => {
      historyPoller.notifyMirrorCompleted();
      return result;
    });
  }

  const imageRetryScheduler = createImageRetryScheduler({
    run: performHistoryMirror,
    retryEmptyResult: (result) => result.imported === 0,
    readSummary: () =>
      store.imageRetries.readActionableSummary !== undefined
        ? store.imageRetries.readActionableSummary()
        : store.imageRetries.readSummary(),
    isRetryable: (error) => error instanceof MirroredImagePersistenceError || error instanceof MirrorImageRetryPendingError,
    reportError: reportSynchronizationError,
    schedule: (callback, delay) => {
      const timer = window.setTimeout(callback, delay);
      return () => window.clearTimeout(timer);
    },
  });

  function scheduleHistoryMirror(): Promise<MirrorHostHistoryResult> {
    if (!isPrimaryWindow) return Promise.reject(new Error("Clipboard history mirror requires the primary owner"));
    const request = imageRetryScheduler.request();
    void request.catch((error: unknown) => {
      if (!(error instanceof ImageRetryCancelledError)) reportSynchronizationError(error);
    });
    return request;
  }

  function requestHistoryMirror(): void {
    void scheduleHistoryMirror();
  }

  function install(): void {
    if (ownsClipboardHistoryMirror(role)) {
      registerPrimaryIpcListeners({
        ipcRenderer,
        services,
        ...(primaryConfigCache === undefined ? {} : { primaryConfigCache }),
        hideMainWindow: (restorePreviousWindow) => ztools.hideMainWindow(restorePreviousWindow),
        activeDisplay,
        handleClearRequest,
        onShelfHidden: () => historyPoller.notifyShelfClosed(),
        repositionShelf,
        triggerFastHistoryMirror,
        requestHistoryMirror,
        configureVaultSyncInterval,
        reportSynchronizationError,
      });
      void ensureZToolsAutoStart(ipcRenderer).catch((error: unknown) => {
        console.warn("Paste剪切板自动启动登记失败", error);
      });
      initializeStartupVaultSync({
        syncStore,
        configureVaultSyncInterval,
        scheduleVaultSync,
        reportSynchronizationError,
      });
      void pasteStackRuntime?.initialize().catch(reportSynchronizationError);

      ztools.onPluginEnter((parameter) => {
        startupPrewarmCancelled = true;
        pasteStackRuntime?.retryGlobalHook();
        window.dispatchEvent(new CustomEvent("pasteboard-pro:host-enter", { detail: parameter }));
        const cached = pendingShelfActivations === 0 ? primaryConfigCache?.peek() : undefined;
        if (cached !== undefined) {
          try {
            completeShelfToggle(cached.privacy, cached.windowPreferences);
          } catch (error) {
            reportSynchronizationError(error);
          }
          return;
        }
        pendingShelfActivations += 1;
        shelfActivation = shelfActivation.then(async () => {
          const { privacy, windowPreferences } = await readPrimaryConfig();
          completeShelfToggle(privacy, windowPreferences);
        }).catch(reportSynchronizationError).finally(() => {
          pendingShelfActivations = Math.max(0, pendingShelfActivations - 1);
        });
      });

      ztools.clipboard.onChange(() => {
        cancelStartupMirror();
        historyPoller.notifyMirrorActivity();
        void scheduleHistoryMirror();
      });
      if (primaryConfigCache !== undefined) {
        void primaryConfigCache.warm().then(({ privacy, windowPreferences }) => {
          if (startupPrewarmCancelled) return;
          void historySearch.warm?.().catch(() => undefined);
          if (
            !floating.shouldSkipExternalPrewarm(windowPreferences.dockEdge) &&
            !(shelfWindows.isLocallyVisible?.() ?? shelfWindows.isOpen?.())
          ) {
            shelfWindows.prewarm?.(activeDisplay(), {
              edge: windowPreferences.dockEdge,
              uiVersion: windowPreferences.uiVersion,
              contentProtection: privacy.screenShareProtection,
            });
          }
        }).catch(() => undefined);
        startupMirrorTimer = globalThis.setTimeout(() => {
          startupMirrorTimer = undefined;
          requestHistoryMirror();
        }, 300);
        (startupMirrorTimer as unknown as { unref?: () => void }).unref?.();
      } else {
        requestHistoryMirror();
      }
      historyPoller.start();

      ztools.setSubInput?.((details) => {
        window.dispatchEvent(new CustomEvent("pasteboard-pro:host-search", { detail: details }));
      }, "搜索剪贴板历史");
    }

    if (services.isPrimaryWindow) {
      ztools.registerTool("search_history", createSearchHistoryHandler(store));
    }
  }

  return {
    install,
    floating,
    isPrimaryWindow,
    activeDisplay,
    applyShelfContentProtection,
    requestShelfEdge,
    broadcastHistoryChanged,
    broadcastWindowPreferencesChanged,
    broadcastPinboardsChanged,
    broadcastSyncSettingsChanged,
    reportSynchronizationError,
    triggerFastHistoryMirror,
    scheduleVaultSync,
    scheduleHistoryMirror,
    requestHistoryMirror,
    clearClipboardHistory,
  };
}
