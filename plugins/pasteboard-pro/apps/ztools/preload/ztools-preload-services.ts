import path from "node:path";
import { HistoryRpcClient, HISTORY_QUERY_CHANNEL, HISTORY_RESULT_CHANNEL, type HistoryReply } from "./history-rpc";
import { CLEAR_HISTORY_RESULT_CHANNEL } from "./history-clear-rpc";
import { HistorySearchService } from "./history-search";
import { ZToolsCanonicalClipboardStore } from "./clipboard-store";
import type { ClipboardWindowRole } from "./clipboard-window-role";
import { createOcrClient, createTesseractOcrClient } from "./ocr";
import { NativeFileDragService } from "./native-file-drag";
import { SourceAppIconService, resolveMacApplicationPath } from "./source-app-icons";
import { ApplicationCatalogService } from "./application-catalog";
import { migratePasteboardProPluginData } from "./plugin-data-migration";
import { resolvePasteboardProDataPaths } from "./plugin-data";
import {
  createKeychainSecretStore,
  createPortableSecretStore,
} from "./keychain";
import { withRichClipboard } from "./paste-item";
import { ZToolsPrivacySettingsStore } from "./privacy";
import { ZToolsPinboardStore } from "./pinboard-store";
import {
  createZToolsGlobalPasteHook,
  PasteStackRuntime,
} from "./paste-stack-runtime";
import {
  createPasteStackSync,
  type PasteStackWindowSync,
} from "./paste-stack-bridge-sync";
import {
  isPasteStackChangedEnvelope,
  type PasteStackChangeOrigin,
  type PasteStackChangedPayload,
  ZToolsPasteStackStore,
} from "./paste-stack-store";
import { ZToolsListOrderStore } from "./list-order-store";
import { ZToolsSyncStore } from "./sync-store";
import { ZToolsSyncEntityRepository } from "./sync-repository";
import { ThumbnailService } from "./thumbnail";
import { consumeRecordChange } from "./record-index";
import { UrlMetadataScheduler } from "./url-metadata-scheduler";
import { ZToolsWindowPreferencesStore } from "./window-preferences";
import {
  HISTORY_CHANGED_CHANNEL,
  PASTE_STACK_CHANGED_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  HIDE_SHELF_ACK_CHANNEL,
  SHELF_HIDDEN_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  WINDOW_PREFERENCES_CHANGED_CHANNEL,
} from "./window-channels";
import {
  PanelWindowManager,
  ShelfWindowManager,
} from "./window";
import { createWindowsTransparentWindowHost } from "./windows-opacity-compat";
import { createCheckedZToolsDocumentDatabase } from "./clipboard-document-database";
import { PrimaryConfigCache } from "./primary-config-cache";
import type { PreloadEnvironment, ZToolsHost } from "./ztools-preload-contracts";

const CHILD_IPC_EVENT_CHANNELS = [
  HISTORY_RESULT_CHANNEL,
  CLEAR_HISTORY_RESULT_CHANNEL,
  HISTORY_CHANGED_CHANNEL,
  WINDOW_PREFERENCES_CHANGED_CHANNEL,
  PRIVACY_SETTINGS_CHANGED_CHANNEL,
  PINBOARDS_CHANGED_CHANNEL,
  PASTE_STACK_CHANGED_CHANNEL,
  SHELF_SHOWN_CHANNEL,
  HIDE_SHELF_ACK_CHANNEL,
  SHELF_HIDDEN_CHANNEL,
] as const;

export { createPasteStackSync, type PasteStackWindowSync } from "./paste-stack-bridge-sync";

export type SupportedPreloadServices = ReturnType<typeof createSupportedPreloadServices>;

export function createSupportedPreloadServices(input: Readonly<{
  ztools: ZToolsHost;
  environment: PreloadEnvironment;
  window: Window;
  role: ClipboardWindowRole;
  platform: NodeJS.Platform;
}>): Readonly<{
  database: ReturnType<typeof createCheckedZToolsDocumentDatabase>;
  dataMigration: Promise<void>;
  dataPaths: ReturnType<typeof resolvePasteboardProDataPaths>;
  primaryConfigCache: PrimaryConfigCache | undefined;
  isPrimaryWindow: boolean;
  isShelfWindow: boolean;
  isPanelWindow: boolean;
  store: ZToolsCanonicalClipboardStore;
  privacyStore: ZToolsPrivacySettingsStore;
  windowPreferencesStore: ZToolsWindowPreferencesStore;
  listOrderStore: ZToolsListOrderStore;
  pasteStackStore: ZToolsPasteStackStore;
  pasteStackSync: PasteStackWindowSync;
  pinboardStore: ZToolsPinboardStore;
  syncStore: ZToolsSyncStore;
  keychain: ReturnType<typeof createKeychainSecretStore> | ReturnType<typeof createPortableSecretStore> | Readonly<{
    save(value: string): Promise<void>;
    load(): Promise<string | undefined>;
    delete(): Promise<void>;
  }>;
  syncRepository: ZToolsSyncEntityRepository;
  shelfWindows: ShelfWindowManager;
  getCurrentShelfShowSeq?: () => number | undefined;
  panelWindows: PanelWindowManager;
  thumbnailService: ThumbnailService;
  nativeFileDragService: NativeFileDragService;
  applicationCatalog: ApplicationCatalogService;
  sourceAppIcons: SourceAppIconService;
  historySearch: HistorySearchService;
  historyRpc: HistoryRpcClient | undefined;
  ocrClient: ReturnType<typeof createOcrClient> | ReturnType<typeof createTesseractOcrClient>;
  canonicalClipboardHost: ReturnType<typeof withRichClipboard>;
  pasteStackRuntime: PasteStackRuntime | undefined;
  urlMetadataScheduler: UrlMetadataScheduler | undefined;
}> {
  const { ztools, environment, window, role, platform } = input;
  const { clipboard, ipcRenderer, nativeImage, safeStorage } = environment;
  const isPrimaryWindow = role === "primary";
  const isShelfWindow = role === "shelf";
  const isPanelWindow = role === "panel";

  // Keep one checked adapter identity for migration, stores, repositories, and record-index.
  const database = createCheckedZToolsDocumentDatabase(ztools.db.promises);
  const dataPaths = resolvePasteboardProDataPaths(ztools);
  const dataMigration = isPrimaryWindow
    ? migratePasteboardProPluginData(database, dataPaths)
    : Promise.resolve();
  dataMigration.catch((error) => console.error("[pasteboard-pro] pluginData migration failed", error));

  const deviceId = ztools.getNativeId();
  const store = new ZToolsCanonicalClipboardStore(database, {
    deviceId,
    ready: dataMigration,
  });
  const privacyStore = new ZToolsPrivacySettingsStore(database);
  const windowPreferencesStore = new ZToolsWindowPreferencesStore(database, { deviceId });
  const primaryConfigCache = isPrimaryWindow
    ? new PrimaryConfigCache({ privacyStore, windowPreferencesStore })
    : undefined;
  const listOrderStore = new ZToolsListOrderStore(database);
  const pasteStackStore = new ZToolsPasteStackStore(database);
  const pinboardStore = new ZToolsPinboardStore(database, { deviceId });
  const syncStore = new ZToolsSyncStore(database);
  const keychain = platform === "darwin"
    ? createKeychainSecretStore()
    : safeStorage === undefined
      ? {
          save: async () => {
            throw new Error("当前平台没有可用的系统安全存储，无法保存同步密码");
          },
          load: async () => {
            throw new Error("当前平台没有可用的系统安全存储，无法读取同步密码");
          },
          delete: async () => undefined,
        }
      : createPortableSecretStore({ database, safeStorage });
  const syncRepository = new ZToolsSyncEntityRepository(
    database,
    deviceId,
    dataPaths.blobRoot,
    dataPaths.legacyBlobRoots,
    dataMigration,
  );

  const shelfWindows = new ShelfWindowManager(
    createWindowsTransparentWindowHost(ztools, platform),
    "preload.js",
  );
  const panelWindows = new PanelWindowManager(ztools);
  const thumbnailService = new ThumbnailService(store, nativeImage);
  const nativeFileDragService = new NativeFileDragService(store, ztools);
  const applicationCatalog = new ApplicationCatalogService();
  const sourceAppIcons = new SourceAppIconService({
    getFileIcon: (applicationPath) => ztools.getFileIcon?.(applicationPath),
    resolveApplicationPath: (sourceApp) =>
      applicationCatalog.getCachedApplicationPath(sourceApp.bundleId) ?? resolveMacApplicationPath(sourceApp),
  });
  const historySearch = new HistorySearchService(path.join(__dirname, "history-worker.cjs"), {
    all: () => store.readHistoryDocuments(),
    changed: (ids) => store.readHistoryChanges(ids),
  });
  const historyRpc = !isPrimaryWindow && ztools.sendToParent !== undefined
    ? new HistoryRpcClient(
        `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        (id, request) => ztools.sendToParent!(HISTORY_QUERY_CHANNEL, id, request),
      )
    : undefined;
  window.addEventListener(HISTORY_RESULT_CHANNEL, (event) =>
    historyRpc?.receive((event as CustomEvent<HistoryReply>).detail),
  );
  const pasteStackSync = createPasteStackSync();
  let latestShelfShowSeq: number | undefined;
  if (!isPrimaryWindow) {
    /** Only this window's writes share a sequence space.
     * @example if (isStaleEcho(detail)) return
     */
    function isStaleEcho({ senderId, writeSeq }: PasteStackChangeOrigin): boolean {
      return senderId === pasteStackSync.senderId && writeSeq < pasteStackSync.getLatestWriteSeq();
    }

    // Hosts without webContents.send dispatch the DOM event directly.
    window.addEventListener(PASTE_STACK_CHANGED_CHANNEL, (event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (pasteStackSync.consumePrimaryEnvelope(detail)) {
        event.stopImmediatePropagation();
        return;
      }
      if (isPasteStackChangedEnvelope(detail) && isStaleEcho(detail)) event.stopImmediatePropagation();
    }, true);
    window.addEventListener(SHELF_SHOWN_CHANNEL, ({ detail }) => {
      if (typeof detail?.showSeq === "number") {
        latestShelfShowSeq = detail.showSeq;
        pasteStackSync.cancelPendingAcks();
      }
    }, true);
    for (const channel of CHILD_IPC_EVENT_CHANNELS) {
      ipcRenderer.on(channel, (_event, detail) => {
        if (channel === PASTE_STACK_CHANGED_CHANNEL) {
          if (pasteStackSync.consumePrimaryEnvelope(detail)) return;
          if (isPasteStackChangedEnvelope(detail)) {
            if (isStaleEcho(detail)) return;
            window.dispatchEvent(new CustomEvent(channel, { detail: detail.state }));
            return;
          }
        }
        if (channel === SHELF_SHOWN_CHANNEL && detail && typeof detail === "object" &&
            "showSeq" in detail && typeof detail.showSeq === "number") {
          latestShelfShowSeq = detail.showSeq;
          pasteStackSync.cancelPendingAcks();
        }
        if (channel === HISTORY_CHANGED_CHANNEL) {
          thumbnailService.invalidateRecordIndex();
        }
        window.dispatchEvent(
          detail === undefined
            ? new CustomEvent(channel)
            : new CustomEvent(channel, { detail }),
        );
      });
    }
  }
  window.addEventListener("beforeunload", () => {
    pasteStackSync.cancelPendingAcks();
    shelfWindows.dispose();
    historySearch.dispose();
    historyRpc?.dispose();
  });
  window.addEventListener(HISTORY_CHANGED_CHANNEL, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    historySearch.invalidate(
      Array.isArray(detail) && detail.every((id) => typeof id === "string") ? detail : undefined,
    );
  });

  const notifyHistoryUpdated = (changes?: readonly string[]) => {
    historySearch.invalidate(changes);
    window.dispatchEvent(
      changes === undefined
        ? new CustomEvent(HISTORY_CHANGED_CHANNEL)
        : new CustomEvent(HISTORY_CHANGED_CHANNEL, { detail: changes }),
    );
    if (isPrimaryWindow) {
      shelfWindows.notifyHistoryChanged(changes, { lowPriority: true });
      panelWindows.notifyHistoryChanged();
    }
  };

  const urlMetadataScheduler = isPrimaryWindow
    ? new UrlMetadataScheduler({
        store,
        windowPreferencesStore,
        onItemUpdated: (docId) => {
          thumbnailService.invalidateRecordIndex();
          if (docId !== undefined) {
            consumeRecordChange(database, docId);
            notifyHistoryUpdated([docId]);
          } else {
            notifyHistoryUpdated(undefined);
          }
        },
      })
    : undefined;

  if (urlMetadataScheduler) {
    const startupScanTimer = globalThis.setTimeout(() => {
      void urlMetadataScheduler.scanHistoricalItems(50);
    }, 5_000);
    (startupScanTimer as unknown as { unref?: () => void }).unref?.();
    window.addEventListener("beforeunload", () => {
      globalThis.clearTimeout(startupScanTimer);
      urlMetadataScheduler.destroy();
    });
  }

  const ocrClient = platform === "darwin"
    ? createOcrClient({ helperPath: path.join(__dirname, "pasteboard-vision") })
    : createTesseractOcrClient({ platform });
  const canonicalClipboardHost = withRichClipboard(ztools.clipboard, {
    write: (data) => clipboard.write(data),
    leavePlugin: () => ztools.outPlugin(),
    simulatePaste: () => {
      if (ztools.simulateKeyboardTap === undefined) {
        throw new Error("当前 ZTools 版本不支持模拟粘贴");
      }
      return ztools.simulateKeyboardTap("v", platform === "darwin" ? "meta" : "ctrl");
    },
    waitForTarget: () => new Promise((resolve) => globalThis.setTimeout(resolve, 20)),
  });
  const pasteStackRuntime = isPrimaryWindow
    ? new PasteStackRuntime(
        pasteStackStore,
        store,
        clipboard,
        nativeImage,
        createZToolsGlobalPasteHook({
          simulatePaste: () => {
            if (ztools.simulateKeyboardTap === undefined) {
              throw new Error("当前 ZTools 版本不支持模拟粘贴");
            }
            return ztools.simulateKeyboardTap("v", "meta");
          },
        }),
        (state, origin) => shelfWindows.notifyPasteStackChanged(
          origin === undefined ? state : { state, ...origin },
        ),
        {
          onMonitorError: (error, origin) => {
            if (origin !== undefined) {
              const failureEnvelope: PasteStackChangedPayload = {
                state: { direction: "forward", itemIds: [] },
                ...origin,
                monitorError: error.message,
                monitorReason: error.reason,
              } as PasteStackChangedPayload;
              shelfWindows.notifyPasteStackChanged(failureEnvelope);
            }
            window.dispatchEvent(new CustomEvent("pasteboard-pro:paste-stack-error", {
              detail: { reason: error.reason, message: error.message },
            }));
          },
          onPasteError: (error, itemId) => {
            window.dispatchEvent(new CustomEvent("pasteboard-pro:paste-stack-error", {
              detail: { itemId, message: error.message },
            }));
          },
        },
      )
    : undefined;

  return {
    database,
    dataMigration,
    dataPaths,
    primaryConfigCache,
    isPrimaryWindow,
    isShelfWindow,
    isPanelWindow,
    store,
    privacyStore,
    windowPreferencesStore,
    listOrderStore,
    pasteStackStore,
    pasteStackSync,
    pinboardStore,
    syncStore,
    keychain,
    syncRepository,
    shelfWindows,
    getCurrentShelfShowSeq: () => isPrimaryWindow ? shelfWindows.getCurrentShowSeq() : latestShelfShowSeq,
    panelWindows,
    thumbnailService,
    nativeFileDragService,
    applicationCatalog,
    sourceAppIcons,
    historySearch,
    historyRpc,
    ocrClient,
    canonicalClipboardHost,
    pasteStackRuntime,
    urlMetadataScheduler,
  };
}
