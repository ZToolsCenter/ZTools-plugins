import type { ApplicationCatalogResult } from "../preload/application-catalog";
import type { ListReorderRequest } from "./list-order";
import type { HistoryPage, HistoryRequest } from "../preload/history-page";
/// <reference types="vite/client" />

import type {
  CapturePauseState,
  ClipboardWriteContent,
  DirectPasteResult,
  PrivacySettings,
} from "../preload/privacy";
import type { SaveSyncConfigurationInput } from "../preload/sync-config";
import type { SyncSettings } from "../preload/sync-store";
import type { WindowPreferences } from "../preload/window-preferences";
import type { ListOrders } from "../preload/list-order-store";
import type { ClearClipboardHistoryResult } from "../preload/clear-history";
import type { MirrorImageRetrySummary } from "../preload/mirror-image-retry-types";
import type { PasteStackMonitorStatus } from "../preload/paste-stack-monitor-protocol";
import type { PasteStackState } from "@pasteboard-pro/core";

import type { HideShelfWindowOptions, ShelfHiddenDetail, ShelfShownDetail } from "../preload/window";

declare global {
  interface WindowEventMap {
    "pasteboard-pro:shelf-hidden": CustomEvent<ShelfHiddenDetail | undefined>;
    "pasteboard-pro:shelf-shown": CustomEvent<ShelfShownDetail>;
  }

  interface Window {
    pasteboardPro?: Readonly<{
      getHostCompatibility(): {
        currentVersion?: string;
        minimumVersion: string;
        supported: boolean;
        supportsPluginData: boolean;
        supportsNativeFileDrag: boolean;
        supportsScreenCapture: boolean;
      };
      listApplications?(refresh?: boolean): Promise<ApplicationCatalogResult>;
      getSourceAppIcon?(sourceApp: {
        name?: string;
        bundleId?: string;
      }): Promise<string | undefined>;
      getPlatformCapabilities(): {
        platform: NodeJS.Platform;
        supportsGlobalPasteQueue: boolean;
        supportsQuickLook: boolean;
        supportsSystemOcr: boolean;
        supportsImageRotation: boolean;
        supportsNativeFileDrag: boolean;
        supportsScreenCapture: boolean;
      };
      captureScreenshot(): Promise<{
        bounds?: {
          x: number;
          y: number;
          width: number;
          height: number;
        };
      }>;
      searchHistory(
        query?: string,
        limit?: number,
      ): Promise<Readonly<{ items: unknown[]; total: number }>>;
      searchHistoryPage?(request: HistoryRequest): Promise<HistoryPage>;
      getHistoryItem?(itemId: string, fingerprint?: string): Promise<unknown>;
      reorderHistory?(request: ListReorderRequest, pinboardId?: string): Promise<ListOrders>;
      getPrivacySettings(): Promise<PrivacySettings>;
      savePrivacySettings(settings: PrivacySettings): Promise<PrivacySettings>;
      setCapturePause(pause: CapturePauseState): Promise<PrivacySettings>;
      pasteHostItem(hostItemId: string): Promise<DirectPasteResult>;
      pasteContent(content: ClipboardWriteContent, expectedShowSeq?: number): Promise<DirectPasteResult>;
      pasteItem(itemId: string, plainText?: boolean, expectedShowSeq?: number): Promise<DirectPasteResult>;
      copyItem(itemId: string, plainText?: boolean): Promise<void>;
      createTextItem(
        text: string,
        title?: string,
        pinboardId?: string,
      ): Promise<unknown>;
      updateTextItem(itemId: string, text: string, title?: string): Promise<unknown>;
      updateItemTitle(itemId: string, title: string): Promise<unknown>;
      listPinboards(): Promise<unknown[]>;
      createPinboard(name: string, color: string): Promise<unknown>;
      renamePinboard(id: string, name: string): Promise<unknown>;
      updatePinboardColor(id: string, color: string): Promise<unknown>;
      movePinboard(
        id: string,
        beforeId?: string,
        afterId?: string,
      ): Promise<unknown>;
      deletePinboard(id: string): Promise<{ id: string; unassignedItems: number }>;
      assignItemsToPinboard(
        itemIds: readonly string[],
        pinboardId: string | undefined,
      ): Promise<unknown[]>;
      getItemPreview(itemId: string): Promise<{ mediaType: string; dataBase64: string } | null>;
      getItemThumbnails(itemIds: readonly string[]): Promise<Array<{
        itemId: string;
        mediaType: string;
        dataBase64: string;
        originalWidth?: number | undefined;
        originalHeight?: number | undefined;
      }>>;
      prepareNativeFileDrag(itemId: string): Promise<boolean>;
      startNativeFileDrag(itemId: string): boolean;
      recognizeItem(itemId: string): Promise<string>;
      rotateImage(itemId: string, quarterTurns: -1 | 1): Promise<unknown>;
      quickLookItem(itemId: string): Promise<void>;
      getSyncSettings(): Promise<SyncSettings>;
      saveSyncSettings(input: SaveSyncConfigurationInput): Promise<SyncSettings>;
      retrySync(): Promise<SyncSettings>;
      getWindowPreferences(): Promise<WindowPreferences>;
      saveWindowPreferences(settings: WindowPreferences): Promise<WindowPreferences>;
      selectThemeBackgroundImage(): Promise<string | undefined>;
      clearClipboardHistory(): Promise<ClearClipboardHistoryResult>;
      getImageRetryStatus?(): Promise<MirrorImageRetrySummary>;
      requestImageRetry?(): void;
      getListOrders(): Promise<ListOrders>;
      saveListOrder(scope: string, itemIds: readonly string[]): Promise<ListOrders>;
      getPasteStack(): Promise<PasteStackState>;
      getPasteStackMonitorStatus?(): PasteStackMonitorStatus;
      savePasteStack(state: PasteStackState, expectedShowSeq?: number): Promise<PasteStackState | undefined>;
      setShelfExpanded?(expanded: boolean, extraHeight?: number): void;
      hideShelfWindow?(options?: HideShelfWindowOptions): Promise<boolean>;
      syncHostSearch?(text: string): void;
      focusHostSearch?(): void;
      openPanel(
        panel: "privacy" | "sync" | "preview" | "editor" | "whatsnew",
        params?: Readonly<Record<string, string>>,
      ): void;
    }>;
  }
}

export {};
