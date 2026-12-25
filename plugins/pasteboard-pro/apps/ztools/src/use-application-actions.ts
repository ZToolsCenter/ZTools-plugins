import { ref, type Ref } from "vue";
import type { PasteStackAction } from "@pasteboard-pro/core";
import { isPasteStackChangedEnvelope, type PasteStackChangedPayload } from "../preload/paste-stack-store";
import type { PasteboardKeyboardEffect } from "./state";
import { createSelectionPasteController, type SelectionPasteNotice } from "./selection-paste-controller";
import { createPasteStackController } from "./paste-stack-controller";
import { isSmartPinboardId } from "./smart-pinboards";
import type { ApplicationWindowContext, ShelfSession } from "./application-window-context";
import type { ApplicationHistory } from "./use-application-history";
import type { ApplicationSettings } from "./use-application-settings";

export function useApplicationActions(
  context: ApplicationWindowContext,
  history: ApplicationHistory,
  settings: ApplicationSettings,
  status: Ref<string>,
) {
  const { isShelfMode, panelMode, platformCapabilities } = context;
  const { state, pagedHistory, visibleItems, activePinboardId, loadHistory, previewItemId } = history;
  const { windowPreferences } = settings;
  const selectionPasteNotice = ref<SelectionPasteNotice>();
  const queueSaving = ref(false);
  const supportsGlobalQueue = platformCapabilities?.supportsGlobalPasteQueue !== false;
  const editor = ref<{
    mode: "create" | "edit" | "rename";
    itemId?: string;
    pinboardId?: string;
    title: string;
    text: string;
  }>();
  const editorSaving = ref(false);
  const rotatingImage = ref(false);
  const panelError = ref<string>();

  function clearPanelError(): void {
    panelError.value = undefined;
  }
  /** Keep the captured sequence even across item lookups and IPC waits.
   * @example await hideForPaste(session)
   */
  function hideForPaste(session: ShelfSession): Promise<boolean> | undefined {
    if (!context.canHideShelfWithoutClosing()) return undefined;
    return context.dismissShelf({ showSeq: session.showSeq, restorePreviousWindow: true }, session);
  }

  /** Never write to the clipboard on behalf of a superseded open.
   * @example await pasteItem(item.id)
   */
  async function pasteItem(
    itemId: string,
    plainText = false,
    closeAfter = true,
  ): Promise<void> {
    if (context.interaction.shelfHidden) return;
    const session = context.captureSession();
    const barrier = context.interaction.pendingHistory;
    if (barrier && (!await barrier.ready || !session.isCurrent())) return;
    if (!context.interaction.historyFresh) return;
    const item = visibleItems.value.find((candidate) => candidate.id === itemId);
    if (item === undefined) return;
    try {
      panelError.value = undefined;
      const hide = closeAfter ? hideForPaste(session) : undefined;
      if (hide && (!await hide || !session.isCurrent())) return;
      const result = await window.pasteboardPro?.pasteItem(itemId, plainText, session.showSeq);
      if (!session.isCurrent() || result?.status === "cancelled") return;
      const accessibilityRequired = result?.status === "accessibility_required";
      const message = accessibilityRequired
        ? "已复制；授权辅助功能后可直接粘贴"
        : `${plainText ? "已粘贴纯文本" : "已粘贴"}：${item.title ?? item.kind}`;
      status.value = message;
      if (accessibilityRequired && panelMode === "preview") {
        panelError.value = message;
        return;
      }
      if (closeAfter && !hide) {
        if (isShelfMode) void context.dismissShelf({ showSeq: session.showSeq, restorePreviousWindow: true });
        else if (panelMode === "preview") window.close();
      }
    } catch (error) {
      if (session.isCurrent()) {
        const message = error instanceof Error ? error.message : "粘贴失败";
        status.value = message;
        panelError.value = message;
      }
    }
  }

  const selectionPasteController = createSelectionPasteController({
    resolveItem: async (itemId) => pagedHistory
      ? window.pasteboardPro?.getHistoryItem?.(itemId)
      : visibleItems.value.find(item => item.id === itemId),
    pasteSingle: (itemId, plainText) => pasteItem(itemId, plainText),
    pasteContent: async (content, showSeq) => window.pasteboardPro?.pasteContent(content, showSeq),
    reportStatus: (message) => { status.value = message; },
    showNotice: (notice) => {
      if (isShelfMode && context.interaction.shelfHidden) return;
      selectionPasteNotice.value = notice;
    },
    hideBeforePasteContent: hideForPaste,
    captureSession: context.captureSession,
    closeShelf: () => { void context.dismissShelf({ restorePreviousWindow: true }); },
  });

  async function startSelectionQueue(itemIds = state.selectionPasteQueue()): Promise<void> {
    if (queueSaving.value || context.interaction.shelfHidden) return;
    const session = context.captureSession();
    queueSaving.value = true;
    selectionPasteNotice.value = { kind: "queue", itemIds: [...itemIds] };
    const notice = selectionPasteNotice.value;
    try {
      const saved = await pasteStackController.startSelection(itemIds);
      if (!saved && session.isCurrent() && selectionPasteNotice.value === notice) {
        notice.message = status.value;
      }
    } finally {
      if (selectionPasteNotice.value === notice || selectionPasteNotice.value === undefined) queueSaving.value = false;
    }
  }

  async function copySelection(plainText = false): Promise<void> {
    const itemId = state.selection.focus ?? state.selection.selected[0];
    if (itemId === undefined) return;
    try {
      await window.pasteboardPro?.copyItem(itemId, plainText);
      status.value = plainText ? "已复制纯文本" : "已复制回系统剪贴板";
    } catch (error) {
      status.value = error instanceof Error ? error.message : "复制失败";
    }
  }

  function createTextItem(): void {
    window.pasteboardPro?.openPanel("editor", {
      mode: "create",
      ...(activePinboardId.value === undefined || isSmartPinboardId(activePinboardId.value)
        ? {}
        : { pinboardId: activePinboardId.value }),
    });
  }

  function itemPanelParams(itemId: string): Record<string, string> {
    const item = visibleItems.value.find(candidate => candidate.id === itemId);
    return { itemId, ...(item === undefined ? {} : { fingerprint: item.contentFingerprint }) };
  }

  function editItem(itemId: string): void {
    window.pasteboardPro?.openPanel("editor", { mode: "edit", ...itemPanelParams(itemId) });
  }

  function renameItem(itemId: string): void {
    window.pasteboardPro?.openPanel("editor", { mode: "rename", ...itemPanelParams(itemId) });
  }

  function openPreview(itemId: string): void {
    if (context.isEmbeddedFloating) {
      panelError.value = undefined;
      previewItemId.value = itemId;
      return;
    }
    window.pasteboardPro?.openPanel("preview", itemPanelParams(itemId));
  }

  function closeInlinePreview(): void {
    panelError.value = undefined;
    previewItemId.value = undefined;
  }

  async function saveEditor(value: { title: string; text: string }): Promise<void> {
    const current = editor.value;
    if (current === undefined) return;
    panelError.value = undefined;
    editorSaving.value = true;
    try {
      if (current.mode === "create") {
        await window.pasteboardPro?.createTextItem(
          value.text,
          value.title || undefined,
          current.pinboardId,
        );
      } else if (current.mode === "edit" && current.itemId !== undefined) {
        await window.pasteboardPro?.updateTextItem(
          current.itemId,
          value.text,
          value.title || undefined,
        );
      } else if (current.itemId !== undefined) {
        await window.pasteboardPro?.updateItemTitle(current.itemId, value.title);
      }
      editor.value = undefined;
      status.value = current.mode === "create" ? "已新建文本" : current.mode === "rename" ? "已重命名" : "已保存编辑";
      if (panelMode === "editor") window.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : "文本保存失败";
      status.value = message;
      panelError.value = message;
    } finally {
      editorSaving.value = false;
    }
  }

  const pasteStackController = createPasteStackController({
    state: {
      get pasteStack() {
        return state.pasteStack;
      },
      selectionPasteQueue: () => state.selectionPasteQueue(),
      dispatchPasteStack: (action) => state.dispatchPasteStack(action),
      setPasteStack: (pasteStack) => state.setPasteStack(pasteStack),
      clearSelection: () => state.clearSelection(),
    },
    saveStack: async (snapshot, expectedShowSeq) => window.pasteboardPro?.savePasteStack(snapshot, expectedShowSeq),
    reportStatus: (message) => {
      status.value = message;
    },
    captureSession: context.captureSession,
    closeShelf: () => {
      selectionPasteNotice.value = undefined;
      void context.dismissShelf({ restorePreviousWindow: true });
    },
    supportsGlobalQueue,
  });

  function updatePasteStack(action: PasteStackAction): Promise<void> {
    return pasteStackController.update(action);
  }

  /** Drop only the pending queue notice, not an unrelated mixed paste prompt.
   * @example resetPasteStackSession()
   */
  function resetPasteStackSession(): void {
    pasteStackController.invalidatePending();
    queueSaving.value = false;
    if (selectionPasteNotice.value?.kind === "queue") selectionPasteNotice.value = undefined;
  }

  /** Direct DOM delivery can retain the primary's envelope.
   * @example window.addEventListener("pasteboard-pro:paste-stack-changed", onPasteStackChanged)
   */
  function onPasteStackChanged(event: Event): void {
    const detail = (event as CustomEvent<PasteStackChangedPayload>).detail;
    const stack = isPasteStackChangedEnvelope(detail) ? detail.state : detail;
    if (!Array.isArray(stack?.itemIds)) return;
    resetPasteStackSession();
    state.setPasteStack(stack, true);
  }

  async function handleEffect(effect: PasteboardKeyboardEffect | null): Promise<void> {
    if (effect === null) return;
    if (effect.type === "preview") {
      openPreview(effect.itemId);
      return;
    }
    if (context.interaction.shelfHidden) return;
    const session = context.captureSession();
    const barrier = context.interaction.pendingHistory;
    if (barrier && (!await barrier.ready || !session.isCurrent())) return;
    if (!context.interaction.historyFresh) return;
    if (effect.type === "paste" && effect.itemIds.length > 1 &&
        !effect.plainText && windowPreferences.value.multiPasteMode === "queue") {
      await startSelectionQueue();
      return;
    }
    if (state.pasteStack.itemIds.length > 0) {
      await updatePasteStack({ type: "clear" });
      if (!session.isCurrent()) return;
    }
    if (effect.type === "quick-paste") {
      await pasteItem(effect.itemId, effect.plainText);
    } else {
      await selectionPasteController.paste(effect.itemIds, effect.plainText);
    }
  }

  async function captureScreen(): Promise<void> {
    status.value = "正在截取屏幕…";
    try {
      const result = await window.pasteboardPro?.captureScreenshot();
      if (result === undefined) throw new Error("当前 ZTools 版本不支持截图导入");
      const bounds = result.bounds;
      status.value = bounds === undefined
        ? "截图已写入剪贴板，正在载入时间线…"
        : `截图已写入剪贴板（${Math.round(bounds.width)} × ${Math.round(bounds.height)}），正在载入…`;

      window.setTimeout(() => {
        void loadHistory().then(() => {
          if (status.value.includes("正在")) {
            status.value = "截图已存入历史并写入剪贴板";
          }
        }).catch(() => undefined);
      }, 350);
      window.setTimeout(() => {
        void loadHistory().then(() => {
          if (status.value.includes("正在")) {
            status.value = "截图已存入历史并写入剪贴板";
          }
        }).catch(() => undefined);
      }, 850);
    } catch (error) {
      status.value = error instanceof Error ? error.message : "截图导入失败";
    }
  }

  async function recognizeItem(itemId: string): Promise<void> {
    panelError.value = undefined;
    status.value = "正在识别图片文字…";
    try {
      const text = await window.pasteboardPro?.recognizeItem(itemId);
      await loadHistory();
      status.value = text ? "OCR 识别完成" : "未识别到文字";
    } catch (error) {
      const message = error instanceof Error ? error.message : "OCR 识别失败";
      status.value = message;
      panelError.value = message;
    }
  }

  async function rotateImage(itemId: string, quarterTurns: -1 | 1): Promise<void> {
    if (rotatingImage.value) return;
    rotatingImage.value = true;
    panelError.value = undefined;
    status.value = quarterTurns < 0 ? "正在向左旋转…" : "正在向右旋转…";
    try {
      await window.pasteboardPro?.rotateImage(itemId, quarterTurns);
      await loadHistory();
      previewItemId.value = itemId;
      status.value = quarterTurns < 0 ? "已向左旋转" : "已向右旋转";
    } catch (error) {
      const message = error instanceof Error ? error.message : "图片旋转失败";
      status.value = message;
      panelError.value = message;
    } finally {
      rotatingImage.value = false;
    }
  }

  async function quickLookItem(itemId: string): Promise<void> {
    panelError.value = undefined;
    try {
      await window.pasteboardPro?.quickLookItem(itemId);
      status.value = "已打开文件";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Quick Look 打开失败";
      status.value = message;
      panelError.value = message;
    }
  }


  return {
    selectionPasteNotice, queueSaving, supportsGlobalQueue, editor, editorSaving,
    rotatingImage, panelError, clearPanelError,
    pasteItem, startSelectionQueue, copySelection, createTextItem, editItem, renameItem,
    openPreview, closeInlinePreview, saveEditor, pasteStackController, updatePasteStack, onPasteStackChanged, resetPasteStackSession,
    handleEffect, captureScreen, recognizeItem, rotateImage, quickLookItem,
  };
}
export type ApplicationActions = ReturnType<typeof useApplicationActions>;
