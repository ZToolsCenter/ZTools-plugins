import { MirrorImageRetryPendingError } from "./clipboard-history-mirror";
import { detachDatabaseCommitLock } from "./clipboard-write-coordinator";
import {
  mirrorHostHistory,
  type HostCursor,
  type MirrorHostHistoryResult,
} from "./clipboard-store";
import type { HistoryRequest } from "./history-page";
import { CLEAR_HISTORY_REQUEST_CHANNEL } from "./history-clear-rpc";
import { HISTORY_QUERY_CHANNEL, type HistoryReply } from "./history-rpc";
import type { HistorySearchService } from "./history-search";
import { ImageRetryCancelledError } from "./image-retry-scheduler";
import { reconcilePersistedMirrorImage } from "./mirror-image-reconciliation";
import {
  localizeMirroredImage,
  MirroredImagePersistenceError,
} from "./mirrored-image";
import { normalizePasteStackState, type PasteStackChangeOrigin } from "./paste-stack-store";
import type { PrimaryConfigCache } from "./primary-config-cache";
import {
  isCapturePaused,
  shouldPersistClipboard,
  type ClipboardPrivacyInput,
  type PrivacySettings,
} from "./privacy";
import { takeRecordChanges } from "./record-index";
import { runConfiguredVaultSync } from "./sync-controller";
import type { SyncEntityRepository } from "./sync-runtime";
import { readBoundedImageBytes } from "./sync-blob-files";
import { DEFAULT_SYNC_INTERVAL_MINUTES, type SyncSettings } from "./sync-store";
import { executeRetentionPrune } from "./retention";
import {
  EXPAND_SHELF_CHANNEL,
  HIDE_SHELF_CHANNEL,
  HISTORY_CHANGED_CHANNEL,
  HISTORY_MIRRORED_CHANNEL,
  OPEN_PANEL_CHANNEL,
  PASTE_STACK_CHANGED_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  REQUEST_HISTORY_MIRROR_CHANNEL,
  SCREEN_PROTECTION_CHANNEL,
  SHELF_EDGE_CHANNEL,
  SYNC_SETTINGS_CHANGED_CHANNEL,
  WINDOW_PREFERENCES_CHANGED_CHANNEL,
} from "./window-channels";
import type {
  AuxiliaryPanel,
  HideShelfWindowOptions,
  PanelRequest,
  ShelfDisplay,
} from "./window";
import type { IpcRendererLike, ZToolsHost } from "./ztools-preload-contracts";
import type { SupportedPreloadServices } from "./ztools-preload-services";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function privacyInput(
  rawItem: unknown,
  text: string | undefined,
): ClipboardPrivacyInput {
  if (!isRecord(rawItem)) return text === undefined ? {} : { text };
  const sourceBundleId =
    typeof rawItem.appBundleId === "string"
      ? rawItem.appBundleId
      : typeof rawItem.bundleId === "string"
        ? rawItem.bundleId
        : undefined;
  return {
    ...(sourceBundleId === undefined ? {} : { sourceBundleId }),
    ...(text === undefined ? {} : { text }),
    ...(rawItem.transient === true || rawItem.isTransient === true
      ? { transient: true }
      : {}),
    ...(rawItem.confidential === true || rawItem.isConfidential === true
      ? { confidential: true }
      : {}),
  };
}

export function isShelfDockEdge(
  value: unknown,
): value is "top" | "bottom" | "left" | "right" {
  return (
    value === "top" ||
    value === "bottom" ||
    value === "left" ||
    value === "right"
  );
}

export function parsedPanelRequest(value: unknown): PanelRequest | undefined {
  if (!isRecord(value)) return undefined;
  const panel = value.panel;
  if (
    panel !== "privacy" &&
    panel !== "sync" &&
    panel !== "preview" &&
    panel !== "editor" &&
    panel !== "whatsnew"
  ) {
    return undefined;
  }
  if (value.params === undefined) return { panel: panel as AuxiliaryPanel };
  if (
    !isRecord(value.params) ||
    !Object.values(value.params).every((entry) => typeof entry === "string")
  ) {
    return undefined;
  }
  return {
    panel: panel as AuxiliaryPanel,
    params: value.params as Record<string, string>,
  };
}

export function parsedHideShelfOptions(value: unknown): HideShelfWindowOptions | undefined {
  if (!isRecord(value)) return undefined;
  const showSeq =
    typeof value.showSeq === "number" && Number.isSafeInteger(value.showSeq) && value.showSeq >= 0
      ? value.showSeq
      : undefined;
  const restorePreviousWindow =
    typeof value.restorePreviousWindow === "boolean" ? value.restorePreviousWindow : undefined;
  return {
    ...(typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 128
      ? { requestId: value.requestId } : {}),
    ...(showSeq === undefined ? {} : { showSeq }),
    ...(restorePreviousWindow === undefined ? {} : { restorePreviousWindow }),
  };
}

export function parsedChangeIds(detail: unknown): readonly string[] | undefined {
  return Array.isArray(detail) && detail.every((id) => typeof id === "string")
    ? detail
    : undefined;
}

export function dispatchHistoryQueryRpc(input: Readonly<{
  id: unknown;
  request: unknown;
  historySearch: Pick<HistorySearchService, "page">;
  notifyResult: (reply: HistoryReply) => void;
}>): void {
  const { id, request, historySearch, notifyResult } = input;
  if (typeof id !== "string" || id.length > 128 || !isRecord(request)) return;
  void historySearch.page(request as HistoryRequest).then(
    (page) => notifyResult({ id, page }),
    (error) => {
      notifyResult({
        id,
        error: error instanceof Error ? error.message : "历史查询失败",
      });
    },
  );
}

export function registerPrimaryIpcListeners(input: Readonly<{
  ipcRenderer: IpcRendererLike;
  services: SupportedPreloadServices;
  primaryConfigCache?: PrimaryConfigCache;
  hideMainWindow: (restorePreviousWindow?: boolean) => void;
  activeDisplay: () => ShelfDisplay;
  handleClearRequest: (id: unknown) => void;
  onShelfHidden?: () => void;
  repositionShelf: (edge: "top" | "bottom" | "left" | "right") => Promise<void>;
  triggerFastHistoryMirror: () => void;
  requestHistoryMirror: () => void;
  configureVaultSyncInterval: (settings: SyncSettings) => void;
  reportSynchronizationError: (error: unknown) => void;
}>): void {
  const {
    ipcRenderer,
    services,
    primaryConfigCache,
    hideMainWindow,
    activeDisplay,
    handleClearRequest,
    onShelfHidden,
    repositionShelf,
    triggerFastHistoryMirror,
    requestHistoryMirror,
    configureVaultSyncInterval,
    reportSynchronizationError,
  } = input;
  const {
    historySearch,
    panelWindows,
    pasteStackRuntime,
    shelfWindows,
    thumbnailService,
  } = services;

  ipcRenderer.on(CLEAR_HISTORY_REQUEST_CHANNEL, (_event, id) => handleClearRequest(id));
  ipcRenderer.on(OPEN_PANEL_CHANNEL, (_event, value) => {
    const request = parsedPanelRequest(value);
    if (request !== undefined) panelWindows.open(activeDisplay(), request);
  });
  ipcRenderer.on(SCREEN_PROTECTION_CHANNEL, (_event, enabled) => {
    if (typeof enabled === "boolean") shelfWindows.setContentProtection(enabled);
  });
  ipcRenderer.on(HIDE_SHELF_CHANNEL, (_event, value) => {
    const options = parsedHideShelfOptions(value);
    const didHide = shelfWindows.hide?.(options?.showSeq, options?.requestId) ?? false;
    if (didHide) {
      onShelfHidden?.();
      if (options?.restorePreviousWindow === true) hideMainWindow(true);
    }
    if (options?.requestId !== undefined) {
      shelfWindows.notifyHideAck?.({ requestId: options.requestId, hidden: didHide });
    }
  });
  ipcRenderer.on(PRIVACY_SETTINGS_CHANGED_CHANNEL, () => {
    primaryConfigCache?.invalidatePrivacy();
    shelfWindows.notifyPrivacySettingsChanged?.();
  });
  ipcRenderer.on(PINBOARDS_CHANGED_CHANNEL, () => {
    shelfWindows.notifyPinboardsChanged?.();
  });
  ipcRenderer.on(SHELF_EDGE_CHANNEL, (_event, edge) => {
    if (isShelfDockEdge(edge)) {
      primaryConfigCache?.invalidateWindowPreferences();
      void repositionShelf(edge).catch(reportSynchronizationError);
    }
  });
  ipcRenderer.on(EXPAND_SHELF_CHANNEL, (_event, extra) => {
    if (typeof extra === "number" && Number.isFinite(extra) && extra >= 0) {
      shelfWindows.setExpandedHeight(extra);
    }
  });
  ipcRenderer.on(HISTORY_QUERY_CHANNEL, (_event, id, request) => {
    dispatchHistoryQueryRpc({
      id,
      request,
      historySearch,
      notifyResult: (reply) => shelfWindows.notifyHistoryResult(reply),
    });
  });
  ipcRenderer.on(HISTORY_CHANGED_CHANNEL, (_event, detail) => {
    const changes = parsedChangeIds(detail);
    historySearch.invalidate(changes);
    thumbnailService.invalidateRecordIndex();
    shelfWindows.notifyHistoryChanged(changes);
    panelWindows.notifyHistoryChanged();
  });
  ipcRenderer.on(WINDOW_PREFERENCES_CHANGED_CHANNEL, () => {
    primaryConfigCache?.invalidateWindowPreferences();
    shelfWindows.notifyWindowPreferencesChanged();
  });
  ipcRenderer.on(REQUEST_HISTORY_MIRROR_CHANNEL, (_event, ...args) => {
    if (args.length > 1) return;
    if (args[0] === undefined) triggerFastHistoryMirror();
    else if (args[0] === "image-retry") requestHistoryMirror();
  });
  ipcRenderer.on(SYNC_SETTINGS_CHANGED_CHANNEL, (_event, settings) => {
    if (isRecord(settings)) configureVaultSyncInterval(settings as unknown as SyncSettings);
  });
  const lastStackWriteBySender = new Map<string, number>();
  ipcRenderer.on(PASTE_STACK_CHANGED_CHANNEL, (event, value) => {
    let state = value;
    let origin: PasteStackChangeOrigin | undefined;
    if (isRecord(value) && "state" in value && typeof value.writeSeq === "number" &&
      Number.isSafeInteger(value.writeSeq) && value.writeSeq > 0) {
      const fallbackId = isRecord(event) && typeof event.senderId === "number" ? String(event.senderId) : "default";
      const sender = typeof value.senderId === "string" && value.senderId.length > 0 ? value.senderId : fallbackId;

      if (value.writeSeq <= (lastStackWriteBySender.get(sender) ?? 0)) return;
      lastStackWriteBySender.set(sender, value.writeSeq);
      origin = { senderId: sender, writeSeq: value.writeSeq };
      state = value.state;
    }
    void pasteStackRuntime?.replace(normalizePasteStackState(state), false, origin)
      .catch(reportSynchronizationError);
  });
}

export async function runCoordinatorRetention(input: Readonly<{
  now: number;
  privacyStore: SupportedPreloadServices["privacyStore"];
  store: SupportedPreloadServices["store"];
  syncRepository: SupportedPreloadServices["syncRepository"];
  window: Window;
  privacy?: PrivacySettings;
}>): Promise<boolean> {
  const { now, privacyStore, store, syncRepository, window, privacy } = input;
  try {
    const settings = privacy ?? (await privacyStore.get());
    const result = await executeRetentionPrune(store, {
      days: settings.retention.days,
      maxBlobBytes: settings.retention.maxBlobBytes,
      now,
    }, {
      delete: (blob) => syncRepository.deleteLocalBlob(blob),
    });
    window.dispatchEvent(new CustomEvent("pasteboard-pro:retention-completed", { detail: result }));
    return true;
  } catch (error) {
    window.dispatchEvent(new CustomEvent("pasteboard-pro:retention-error", {
      detail: error instanceof Error ? error.message : String(error),
    }));
    return false;
  }
}

export function initializeStartupVaultSync(input: Readonly<{
  syncStore: SupportedPreloadServices["syncStore"];
  configureVaultSyncInterval: (settings: SyncSettings) => void;
  scheduleVaultSync: () => Promise<SyncSettings>;
  reportSynchronizationError: (error: unknown) => void;
}>): void {
  const { syncStore, configureVaultSyncInterval, scheduleVaultSync, reportSynchronizationError } = input;
  void syncStore.getSettings().then((settings) => {
    configureVaultSyncInterval(settings);
    if (!settings.enabled) return;
    const lastSyncedTime = settings.status.lastSyncedAt
      ? new Date(settings.status.lastSyncedAt).getTime()
      : 0;
    const intervalMs = (settings.intervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES) * 60 * 1_000;
    if (Date.now() - lastSyncedTime >= intervalMs) {
      void scheduleVaultSync().catch(reportSynchronizationError);
    }
  }).catch(reportSynchronizationError);
}

export async function executeCoordinatorHistoryMirror(input: Readonly<{
  isCurrent: () => boolean;
  ztools: ZToolsHost;
  window: Window;
  services: SupportedPreloadServices;
  runRetentionIfDue: (privacy?: PrivacySettings) => Promise<void>;
  broadcastHistoryChanged: (changes?: readonly string[]) => void;
  scheduleVaultSync: () => Promise<SyncSettings>;
  reportSynchronizationError: (error: unknown) => void;
  onCursorObserved?: (cursor: HostCursor) => void;
  now?: () => number;
}>): Promise<MirrorHostHistoryResult> {
  const {
    isCurrent, ztools, window, services, runRetentionIfDue,
    broadcastHistoryChanged, scheduleVaultSync, reportSynchronizationError,
    onCursorObserved, now = Date.now,
  } = input;
  const { database, listOrderStore, privacyStore, store, syncRepository } = services;
  if (!isCurrent()) throw new ImageRetryCancelledError();
  const privacy = await privacyStore.get();
  if (!isCurrent()) throw new ImageRetryCancelledError();
  let dirtySinceLastFlush = 0;
  let flushedAny = false;
  let anyMutated = false;
  let lastFlushAt = now();
  const maybeFlushProgressively = () => {
    anyMutated = true;
    dirtySinceLastFlush += 1;
    if (!(services.shelfWindows?.isLocallyVisible?.() ?? services.shelfWindows?.isOpen?.() ?? false)) return;
    const elapsed = now() - lastFlushAt;
    if (!flushedAny ? dirtySinceLastFlush < 8 && elapsed < 80 : elapsed < 250) return;
    const changes = takeRecordChanges(database);
    if (changes.length === 0) return;
    flushedAny = true;
    dirtySinceLastFlush = 0;
    lastFlushAt = now();
    broadcastHistoryChanged(changes);
  };
  let result: MirrorHostHistoryResult;
  try {
    result = await mirrorHostHistory(ztools.clipboard, store, {
      deviceId: ztools.getNativeId(),
      pageSize: 100,
      reconcilePersistedImage: (cursor) => reconcilePersistedMirrorImage(
        store, cursor, ztools.getNativeId(), services.dataPaths.blobRoot,
      ),
      shouldPersist: (rawItem, record) =>
        !isCapturePaused(privacy.pause) &&
        shouldPersistClipboard(privacyInput(rawItem, record?.item.payload.text), privacy.rules),
      prepareRecord: async (_rawItem, record) =>
        localizeMirroredImage(record, {
          readFile: readBoundedImageBytes,
          storeLocalBlob: (bytes, mediaType) => syncRepository.storeLocalBlob(bytes, mediaType),
        }),
      onDuplicatePromoted: async (promotedRecord) => {
        await listOrderStore.promoteAllScope(promotedRecord.item.id);
        maybeFlushProgressively();
      },
      onRecordImported: (importedRecord) => {
        detachDatabaseCommitLock(() => {
          services.urlMetadataScheduler?.enqueueRecord(importedRecord);
        });
        maybeFlushProgressively();
      },
      ...(onCursorObserved === undefined ? {} : { onCursorObserved }),
    });
  } catch (error) {
    try {
      const pendingChanges = takeRecordChanges(database);
      if (pendingChanges.length > 0 || !flushedAny) {
        broadcastHistoryChanged(pendingChanges.length > 0 ? pendingChanges : undefined);
      }
      if (
        error instanceof MirroredImagePersistenceError ||
        error instanceof MirrorImageRetryPendingError
      ) {
        await runRetentionIfDue(privacy);
        const retentionChanges = takeRecordChanges(database);
        if (retentionChanges.length > 0) broadcastHistoryChanged(retentionChanges);
        if (pendingChanges.length > 0 || flushedAny || anyMutated || retentionChanges.length > 0) {
          void scheduleVaultSync().catch(reportSynchronizationError);
        }
      }
    } catch {
      // A refresh failure must not replace the original persistence error.
    }
    throw error;
  }
  window.dispatchEvent(new CustomEvent(HISTORY_MIRRORED_CHANNEL, { detail: result }));
  const pendingChanges = takeRecordChanges(database);
  if (pendingChanges.length > 0 || (result.imported > 0 && !flushedAny)) {
    broadcastHistoryChanged(pendingChanges.length > 0 ? pendingChanges : undefined);
  }
  await runRetentionIfDue(privacy);
  const retentionChanges = takeRecordChanges(database);
  if (retentionChanges.length > 0) broadcastHistoryChanged(retentionChanges);
  if (result.imported > 0 || flushedAny || anyMutated || pendingChanges.length > 0 || retentionChanges.length > 0) {
    void scheduleVaultSync().catch(reportSynchronizationError);
  }
  return result;
}

export async function runCoordinatorVaultSyncPass(input: Readonly<{
  services: SupportedPreloadServices;
  window: Window;
  runCommit?: <T>(action: () => Promise<T>) => Promise<T>;
  broadcastWindowPreferencesChanged: () => void;
  broadcastPinboardsChanged: () => void;
  broadcastHistoryChanged: (changes?: readonly string[]) => void;
}>): Promise<SyncSettings> {
  const {
    services,
    window,
    runCommit,
    broadcastWindowPreferencesChanged,
    broadcastPinboardsChanged,
    broadcastHistoryChanged,
  } = input;
  const baseRepository = services.syncRepository;
  const repository: SyncEntityRepository =
    runCommit === undefined
      ? baseRepository
      : {
          listEntities: () => baseRepository.listEntities(),
          applyEntities: (entities) => baseRepository.applyEntities(entities),
          readBlob: (blobId) => baseRepository.readBlob(blobId),
          writeBlob: (blob) => baseRepository.writeBlob(blob),
          ...(baseRepository.hasUnboundBlobReferences === undefined
            ? {}
            : {
                hasUnboundBlobReferences: (blobId) =>
                  baseRepository.hasUnboundBlobReferences(blobId),
              }),
          ...(baseRepository.getLocalWriteVersion === undefined
            ? {}
            : {
                getLocalWriteVersion: () => baseRepository.getLocalWriteVersion(),
              }),
          runCommit: <T>(action: () => Promise<T>) =>
            runCommit(() =>
              baseRepository.runCommit !== undefined
                ? baseRepository.runCommit(action)
                : action(),
            ),
        };
  const settings = await runConfiguredVaultSync({
    store: services.syncStore,
    keychain: services.keychain,
    repository,
  });
  services.primaryConfigCache?.invalidateAll();
  broadcastWindowPreferencesChanged();
  broadcastPinboardsChanged();
  window.dispatchEvent(new CustomEvent("pasteboard-pro:vault-synced", { detail: settings }));
  const syncChanges = takeRecordChanges(services.database);
  if (syncChanges.length > 0) {
    broadcastHistoryChanged(syncChanges);
  }
  return settings;
}
