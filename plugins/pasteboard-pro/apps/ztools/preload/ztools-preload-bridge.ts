import { readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { reorderItemGroupIds, listOrderScope } from "../src/list-order";
import { rememberRecord, takeRecordChanges } from "./record-index";
import { importScreenCapture, type ScreenshotNativeImageApi } from "./screenshot-import";
import { openQuickLook } from "./quick-look";
import { rotateImageFile } from "./image-rotation";
import { fetchUrlMetadata } from "./url-metadata-service";
import { copyCanonicalRecord, pasteCanonicalRecord } from "./paste-item";
import { isCapturePaused, performDirectPaste } from "./privacy";
import { loadThemeBackgroundImage } from "./theme-background";
import { saveSyncConfiguration } from "./sync-config";
import type { NativeImageApi } from "./thumbnail";
import { requestShelfHide } from "./shelf-hide-rpc";
import {
  EXPAND_SHELF_CHANNEL, OPEN_PANEL_CHANNEL,
  PASTE_STACK_CHANGED_CHANNEL, PRIVACY_SETTINGS_CHANGED_CHANNEL, REQUEST_HISTORY_MIRROR_CHANNEL,
} from "./window-channels";
import type { AuxiliaryPanel, PanelRequest } from "./window";
import type {
  ElectronClipboard, PasteboardProBridge, PasteboardProCapabilities, ZToolsHost,
} from "./ztools-preload-contracts";
import type { ZToolsHostCompatibility } from "./host-compatibility";
import { createPinboardAndOcrBridgeMethods } from "./ztools-pinboard-bridge";
import { PasteStackMonitorError } from "./paste-stack-monitor-protocol";
import { createPasteStackSync, type SupportedPreloadServices } from "./ztools-preload-services";
import type { ZToolsHistoryCoordinator } from "./ztools-history-coordinator";

export function createZToolsPreloadBridge(input: Readonly<{
  ztools: ZToolsHost;
  clipboard: ElectronClipboard;
  nativeImage: NativeImageApi;
  platformCapabilities: PasteboardProCapabilities;
  hostCompatibility: ZToolsHostCompatibility;
  services: SupportedPreloadServices;
  coordinator: ZToolsHistoryCoordinator;
}>): PasteboardProBridge {
  const { ztools, clipboard, nativeImage, platformCapabilities, hostCompatibility, services, coordinator } = input;
  const {
    isPrimaryWindow,
    store,
    privacyStore,
    windowPreferencesStore,
    listOrderStore,
    pasteStackStore,
    pinboardStore,
    syncStore,
    keychain,
    syncRepository,
    shelfWindows,
    panelWindows,
    thumbnailService,
    nativeFileDragService,
    applicationCatalog,
    sourceAppIcons,
    historySearch,
    historyRpc,
    canonicalClipboardHost,
    pasteStackRuntime,
  } = services;
  const {
    activeDisplay,
    applyShelfContentProtection,
    requestShelfEdge,
    broadcastHistoryChanged,
    broadcastWindowPreferencesChanged,
    broadcastSyncSettingsChanged,
    reportSynchronizationError,
    triggerFastHistoryMirror,
    scheduleVaultSync,
    clearClipboardHistory: clearHistoryWithOwner,
  } = coordinator;

  /** Compare at the write boundary, not just when renderer work begins.
   * @example if (stalePaste(expectedShowSeq)) return { status: "cancelled" }
   */
  function stalePaste(expectedShowSeq?: number): boolean {
    if (expectedShowSeq === undefined) return false;
    const current = services.getCurrentShelfShowSeq?.();
    return current !== undefined && current !== expectedShowSeq;
  }

  const {
    senderId: pasteStackSenderId, nextWriteSeq, getLatestWriteSeq: currentPasteStackSaveSeq,
  } = services.pasteStackSync ?? createPasteStackSync();
  let pasteStackSaveQueue = Promise.resolve();

  /** Unsequenced callers remain compatible with older hosts.
   * @example if (!isShelfSessionCurrent(expectedShowSeq)) return undefined
   */
  function isShelfSessionCurrent(expectedShowSeq?: number): boolean {
    return !stalePaste(expectedShowSeq);
  }

  function broadcastRecordedChanges(): void {
    const changes = services.database === undefined ? [] : takeRecordChanges(services.database);
    broadcastHistoryChanged(changes.length > 0 ? changes : undefined);
  }

  function broadcastPendingRecordChanges(): void {
    const changes = services.database === undefined ? [] : takeRecordChanges(services.database);
    if (changes.length > 0) {
      broadcastHistoryChanged(changes);
    }
  }

  const pinboardAndOcrMethods = createPinboardAndOcrBridgeMethods({
    services,
    coordinator,
    broadcastRecordedChanges,
    broadcastPendingRecordChanges,
  });

  async function promoteToTop(itemId: string): Promise<void> {
    const [promoted, promotedOrder] = await Promise.all([
      store.promoteRecord(itemId),
      listOrderStore.promoteAllScope(itemId),
    ]);
    if (promoted !== undefined || promotedOrder !== undefined) {
      const changes = services.database === undefined ? [] : takeRecordChanges(services.database);
      if (changes.length > 0) {
        broadcastHistoryChanged(changes);
      } else if (promotedOrder !== undefined) {
        broadcastHistoryChanged(undefined);
      }
    }
  }

  const bridge: PasteboardProBridge = {
    getHostCompatibility: () => hostCompatibility,
    getPlatformCapabilities: () => platformCapabilities,
    getSourceAppIcon: (sourceApp) => sourceAppIcons.getSourceAppIcon(sourceApp),
    listApplications: (refresh) => applicationCatalog.listApplications(refresh),
    async getImageRetryStatus() {
      const { pending, failed, total, capacity } = await store.imageRetries.readSummary();
      return { pending, failed, total, capacity };
    },
    requestImageRetry() {
      if (isPrimaryWindow) {
        coordinator.requestHistoryMirror();
      } else if (ztools.sendToParent !== undefined) {
        ztools.sendToParent(REQUEST_HISTORY_MIRROR_CHANNEL, "image-retry");
      } else {
        throw new Error("当前窗口无法请求图片重试，请从主窗口重试");
      }
    },
    captureScreenshot: async () => {
      const result = await importScreenCapture(
        ztools,
        nativeImage as NativeImageApi & ScreenshotNativeImageApi,
        clipboard,
        {
          canImport: async () => {
            const privacy = await privacyStore.get();
            return !isCapturePaused(privacy.pause);
          },
        },
      );
      if (isPrimaryWindow) {
        triggerFastHistoryMirror();
      } else {
        ztools.sendToParent?.(REQUEST_HISTORY_MIRROR_CHANNEL);
      }
      return result;
    },
    async searchHistory(query = "", limit = 1_000) {
      const normalizedLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));
      const { result, records } = await store.searchWithRecords(query, normalizedLimit);
      nativeFileDragService.refresh(records);
      return result;
    },
    async searchHistoryPage(request) {
      const page = await (historyRpc === undefined ? historySearch.page(request) : historyRpc.page(request));
      for (const item of page.items) {
        rememberRecord(services.database, item.id, `pasteboard-pro:record:${item.contentFingerprint}`);
      }
      return page;
    },
    async getHistoryItem(itemId, fingerprint) {
      if (fingerprint !== undefined) {
        rememberRecord(services.database, itemId, `pasteboard-pro:record:${fingerprint}`);
      }
      return (await store.findRecordByItemId(itemId))?.item;
    },
    async reorderHistory(request, pinboardId) {
      const scope = listOrderScope(pinboardId);
      const orders = await listOrderStore.get();
      const ids = await historySearch.order({
        ...(pinboardId === undefined ? {} : { pinboardId }),
        orderedIds: orders[scope] ?? [],
      });
      return listOrderStore.put(
        scope,
        reorderItemGroupIds(ids, request.sourceIds, request.targetId, request.position),
      );
    },
    getPrivacySettings: () => privacyStore.get(),
    async savePrivacySettings(settings) {
      await privacyStore.put(settings);
      const saved = await privacyStore.get();
      services.primaryConfigCache?.setPrivacy(saved);
      applyShelfContentProtection(saved.screenShareProtection);
      if (isPrimaryWindow) {
        shelfWindows?.notifyPrivacySettingsChanged?.();
      } else {
        ztools.sendToParent?.(PRIVACY_SETTINGS_CHANGED_CHANNEL);
      }
      return saved;
    },
    async setCapturePause(pause) {
      const current = await privacyStore.get();
      const updated = { ...current, pause };
      await privacyStore.put(updated);
      services.primaryConfigCache?.setPrivacy(updated);
      applyShelfContentProtection(updated.screenShareProtection);
      if (isPrimaryWindow) {
        shelfWindows?.notifyPrivacySettingsChanged?.();
      } else {
        ztools.sendToParent?.(PRIVACY_SETTINGS_CHANGED_CHANNEL);
      }
      return updated;
    },
    pasteHostItem: (hostItemId) => performDirectPaste({ type: "host", hostItemId }, ztools.clipboard),
    async pasteContent(content, expectedShowSeq) {
      if (stalePaste(expectedShowSeq)) return { status: "cancelled" };
      return performDirectPaste({ type: "content", content }, canonicalClipboardHost, () => !stalePaste(expectedShowSeq));
    },
    async pasteItem(itemId, plainText = false, expectedShowSeq) {
      if (stalePaste(expectedShowSeq)) return { status: "cancelled" };
      const record = await store.findRecordByItemId(itemId);
      if (stalePaste(expectedShowSeq)) return { status: "cancelled" };
      if (record === undefined) throw new RangeError("Clipboard item no longer exists");
      const result = await pasteCanonicalRecord(record, canonicalClipboardHost, plainText, () => !stalePaste(expectedShowSeq));
      if (result.status === "cancelled" || stalePaste(expectedShowSeq)) return { status: "cancelled" };
      await promoteToTop(itemId);
      return result;
    },
    async copyItem(itemId, plainText = false) {
      const record = await store.findRecordByItemId(itemId);
      if (record === undefined) throw new RangeError("Clipboard item no longer exists");
      await copyCanonicalRecord(record, canonicalClipboardHost, plainText);
      await promoteToTop(itemId);
    },
    async createTextItem(text, title, pinboardId) {
      if (
        pinboardId !== undefined &&
        !(await pinboardStore.list()).some((pinboard) => pinboard.id === pinboardId)
      ) throw new RangeError("Pinboard does not exist");
      const record = await store.createTextItem(text, title, pinboardId);
      void scheduleVaultSync().catch(reportSynchronizationError);
      broadcastRecordedChanges();
      return record.item;
    },
    async updateTextItem(itemId, text, title) {
      const record = await store.updateTextItem(itemId, text, title);
      void scheduleVaultSync().catch(reportSynchronizationError);
      broadcastRecordedChanges();
      return record.item;
    },
    async updateItemTitle(itemId, title) {
      const record = await store.updateItemTitle(itemId, title);
      void scheduleVaultSync().catch(reportSynchronizationError);
      broadcastRecordedChanges();
      return record.item;
    },
    async updateItemUrlMetadata(itemId, metadata) {
      const record = await store.updateItemUrlMetadata(itemId, metadata);
      void scheduleVaultSync().catch(reportSynchronizationError);
      broadcastRecordedChanges();
      return record.item;
    },
    fetchUrlMetadata: (url) => fetchUrlMetadata(url),
    listPinboards: pinboardAndOcrMethods.listPinboards,
    createPinboard: pinboardAndOcrMethods.createPinboard,
    renamePinboard: pinboardAndOcrMethods.renamePinboard,
    updatePinboardColor: pinboardAndOcrMethods.updatePinboardColor,
    movePinboard: pinboardAndOcrMethods.movePinboard,
    deletePinboard: pinboardAndOcrMethods.deletePinboard,
    assignItemsToPinboard: pinboardAndOcrMethods.assignItemsToPinboard,
    async getItemPreview(itemId) {
      const record = await store.findRecordByItemId(itemId);
      const imagePath = record?.origin.imagePath;
      const mediaType = record?.item.payload.mediaType;
      if (
        record === undefined || imagePath === undefined || mediaType === undefined ||
        (!mediaType.startsWith("image/") && mediaType !== "application/pdf")
      ) return null;
      const maximumPreviewBytes = 25 * 1_024 * 1_024;
      const file = await stat(imagePath);
      if (file.size > maximumPreviewBytes) {
        throw new RangeError("PasteboardPro preview is limited to 25 MiB");
      }
      const bytes = await readFile(imagePath);
      if (bytes.byteLength > maximumPreviewBytes) {
        throw new RangeError("PasteboardPro preview is limited to 25 MiB");
      }
      return { mediaType, dataBase64: bytes.toString("base64") };
    },
    getItemThumbnails: (itemIds) => thumbnailService.get(itemIds),
    prepareNativeFileDrag: (itemId) => nativeFileDragService.prepare(itemId),
    startNativeFileDrag: (itemId) => nativeFileDragService.start(itemId),
    recognizeItem: pinboardAndOcrMethods.recognizeItem,
    async rotateImage(itemId, quarterTurns) {
      const record = await store.findRecordByItemId(itemId);
      const imagePath = record?.origin.imagePath;
      if (record === undefined || record.item.kind !== "image" || imagePath === undefined) {
        throw new RangeError("该记录没有可旋转的本地图片");
      }
      const destinationPath = path.join(
        os.tmpdir(),
        `pasteboard-pro-rotate-${process.pid}-${crypto.randomUUID()}.png`,
      );
      try {
        await rotateImageFile({ sourcePath: imagePath, destinationPath, quarterTurns });
        const bytes = await readFile(destinationPath);
        const blob = await syncRepository.storeLocalBlob(bytes, "image/png");
        const updated = await store.updateImagePayload(itemId, {
          blobId: blob.id,
          revision: `sha256:${blob.id.slice("blob-".length)}`,
          imagePath: blob.imagePath,
          blobBytes: blob.blobBytes,
          mediaType: "image/png",
        });
        void scheduleVaultSync().catch(reportSynchronizationError);
        broadcastRecordedChanges();
        return updated.item;
      } finally {
        await rm(destinationPath, { force: true });
      }
    },
    async quickLookItem(itemId) {
      const record = await store.findRecordByItemId(itemId);
      if (record === undefined) throw new RangeError("Clipboard item no longer exists");
      const filePath = record.origin.imagePath ?? record.item.payload.filePaths?.find((value) => value.length > 0);
      if (filePath === undefined) throw new RangeError("该记录没有可供 Quick Look 打开的本地文件");
      await openQuickLook(filePath);
    },
    getSyncSettings: () => syncStore.getSettings(),
    async saveSyncSettings(input) {
      const settings = await saveSyncConfiguration(syncStore, keychain, input);
      broadcastSyncSettingsChanged(settings);
      return settings.enabled ? await scheduleVaultSync() : settings;
    },
    retrySync: () => scheduleVaultSync(),
    getWindowPreferences: () => windowPreferencesStore.get(),
    async saveWindowPreferences(settings) {
      await windowPreferencesStore.put(settings);
      const saved = await windowPreferencesStore.get();
      services.primaryConfigCache?.setWindowPreferences(saved);
      requestShelfEdge(saved.dockEdge);
      broadcastWindowPreferencesChanged();
      void scheduleVaultSync().catch(reportSynchronizationError);
      return saved;
    },
    async selectThemeBackgroundImage() {
      if (ztools.showOpenDialog === undefined) {
        throw new Error("当前 ZTools 版本不支持选择主题背景图片");
      }
      const selected = await Promise.resolve(ztools.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
      }));
      const filePath = selected?.[0];
      if (filePath === undefined) return undefined;
      return loadThemeBackgroundImage(filePath, { fileSystem: { readFile, stat }, nativeImage });
    },
    clearClipboardHistory: () => clearHistoryWithOwner(),
    getListOrders: () => listOrderStore.get(),
    saveListOrder: (scope, itemIds) => listOrderStore.put(scope, itemIds),
    getPasteStack: () => pasteStackStore.get(),
    getPasteStackMonitorStatus: () => pasteStackRuntime?.getMonitorStatus() ?? { state: "idle" },
    /** Serialize storage writes, verify monitor readiness for non-empty queues, and publish only live snapshots.
     * @example await bridge.savePasteStack(snapshot, session.showSeq)
     */
    savePasteStack(state, expectedShowSeq) {
      const mySeq = nextWriteSeq();
      const shouldContinue = () => mySeq === currentPasteStackSaveSeq() && isShelfSessionCurrent(expectedShowSeq);
      const pending = pasteStackSaveQueue.then(async () => {
        if (!shouldContinue()) return undefined;
        const saved = await pasteStackStore.put(state, { shouldContinue });
        if (saved === undefined || !shouldContinue()) return undefined;

        if (isPrimaryWindow) {
          const runtimeState = await pasteStackRuntime?.replace(saved, false);
          return runtimeState ?? saved;
        }
        const shouldWaitForAck =
          saved.itemIds.length > 0 &&
          ztools.sendToParent !== undefined &&
          platformCapabilities?.supportsGlobalPasteQueue !== false &&
          typeof services.pasteStackSync?.waitForPrimaryAck === "function";
        const ackPromise = shouldWaitForAck
          ? services.pasteStackSync.waitForPrimaryAck(mySeq, { shouldContinue })
          : undefined;
        ztools.sendToParent?.(PASTE_STACK_CHANGED_CHANNEL, {
          state: saved, writeSeq: mySeq, senderId: pasteStackSenderId,
        });
        if (ackPromise === undefined) return saved;
        const ack = await ackPromise;
        if (!shouldContinue() || ack.status === "cancelled") return undefined;
        if (ack.status === "error") {
          throw new PasteStackMonitorError(ack.reason, ack.message);
        }
        return ack.state;
      });
      pasteStackSaveQueue = pending.then(() => undefined, () => undefined);
      return pending;
    },
    setShelfExpanded(expanded: boolean, extraHeight = 320) {
      const safeExtra =
        typeof extraHeight === "number" && Number.isFinite(extraHeight) && extraHeight >= 0
          ? extraHeight
          : 0;
      const extra = expanded ? safeExtra : 0;
      const fallback = () => {
        if (isPrimaryWindow) {
          shelfWindows.setExpandedHeight(extra);
        } else if (ztools.sendToParent !== undefined) {
          ztools.sendToParent(EXPAND_SHELF_CHANNEL, extra);
        }
      };
      if (coordinator.floating !== undefined) {
        coordinator.floating.handleSetShelfExpanded(isPrimaryWindow, fallback);
      } else {
        fallback();
      }
    },
    syncHostSearch(text: string) {
      coordinator.floating?.syncHostSearchValue(text);
    },
    focusHostSearch() {
      coordinator.floating?.focusHostSearch();
    },
    ...(isPrimaryWindow || typeof ztools.sendToParent === "function" ? {
      async hideShelfWindow(options) {
        const fallback = async () => {
          if (!isPrimaryWindow) return requestShelfHide(ztools, options);
          const didHide = shelfWindows.hide(options?.showSeq, options?.requestId);
          if (didHide && options?.restorePreviousWindow) {
            ztools.hideMainWindow?.(true);
          }
          return didHide;
        };
        if (coordinator.floating !== undefined) {
          return coordinator.floating.handleHideShelfWindow(isPrimaryWindow, options, fallback);
        }
        return fallback();
      },
    } : {}),
    openPanel(panel, params) {
      const request: PanelRequest = { panel, ...(params === undefined ? {} : { params }) };
      if (isPrimaryWindow) {
        panelWindows.open(activeDisplay(), request);
        return;
      }
      if (ztools.sendToParent !== undefined) {
        ztools.sendToParent(OPEN_PANEL_CHANNEL, request);
        return;
      }
      panelWindows.open(activeDisplay(), request);
    },
  };

  return bridge;
}
