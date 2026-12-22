import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance,
  type Ref,
  type ShallowRef,
} from "vue";

import type { Pinboard } from "@pasteboard-pro/core";
import type { ShelfUiVersion } from "../preload/window-preferences";
import { useImeSubmitGuard } from "./use-ime-submit-guard";
import type { PopupRect } from "./components/popup-position";

export type PinboardStripControlCallbacks = Readonly<{
  create(name: string): void;
  rename(id: string, name: string): void;
  updateColor(value: { id: string; color: string }): void;
  delete(id: string): void;
}>;

export function usePinboardStripControls(options: Readonly<{
  uiVersion: Ref<ShelfUiVersion>;
  pinboards: Ref<readonly Pinboard[]>;
  activeId: Ref<string | undefined>;
  addButton: Ref<HTMLButtonElement | undefined>;
  reorderState: ShallowRef<unknown>;
  cancelReorder: () => void;
  resetClickSuppression: () => void;
  callbacks: PinboardStripControlCallbacks;
}>) {
  const {
    uiVersion,
    pinboards,
    activeId,
    addButton,
    reorderState,
    cancelReorder,
    resetClickSuppression,
    callbacks,
  } = options;

  const nameDialogOpen = ref(false);
  const nameDialogMode = ref<"create" | "rename">("create");
  const nameDialogPinboardId = ref<string>();
  const nameDialogInitialName = ref("");
  const nameDialogReturnFocus = ref<HTMLElement>();
  const inlineNameInput = ref<HTMLInputElement>();
  const managementTrigger = ref<HTMLElement>();
  const managementAnchor = ref<PopupRect>();
  const managementAlign = ref<"start" | "end">("end");
  const managedPinboard = ref<Pinboard>();
  const customExpanded = ref(false);
  const imeSubmitGuard = useImeSubmitGuard();
  let hoverTimer: number | undefined;

  const classicCreateOpen = computed(() =>
    uiVersion.value === "classic" && nameDialogOpen.value && nameDialogMode.value === "create",
  );
  const classicRenameId = computed(() =>
    uiVersion.value === "classic" && nameDialogOpen.value && nameDialogMode.value === "rename"
      ? nameDialogPinboardId.value
      : undefined,
  );
  const isCustomPinboardActive = computed(() =>
    pinboards.value.some((pinboard) => pinboard.id === activeId.value),
  );
  const activeCustomPinboard = computed(() =>
    pinboards.value.find((pinboard) => pinboard.id === activeId.value),
  );

  function activeElement(): HTMLElement | undefined {
    return document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  }

  function clearHoverTimer(): void {
    if (hoverTimer !== undefined) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
  }

  function focusInlineNameInput(): void {
    if (uiVersion.value !== "classic") return;
    void nextTick(() => {
      inlineNameInput.value?.focus({ preventScroll: true });
      if (nameDialogMode.value === "rename") inlineNameInput.value?.select();
    });
  }

  function setInlineNameInput(element: Element | ComponentPublicInstance | null): void {
    inlineNameInput.value = element instanceof HTMLInputElement ? element : undefined;
  }

  function closeManagementMenu(restoreFocus = false): void {
    managedPinboard.value = undefined;
    managementAnchor.value = undefined;
    const trigger = managementTrigger.value;
    managementTrigger.value = undefined;
    if (restoreFocus && trigger?.isConnected) {
      void nextTick(() => trigger.focus({ preventScroll: true }));
    }
  }

  function closeNameDialog(restoreFocus = true): void {
    nameDialogOpen.value = false;
    const trigger = nameDialogReturnFocus.value;
    nameDialogReturnFocus.value = undefined;
    nameDialogPinboardId.value = undefined;
    if (restoreFocus) {
      void nextTick(() => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      });
    }
  }

  function beginCreate(): void {
    closeManagementMenu(false);
    nameDialogMode.value = "create";
    nameDialogPinboardId.value = undefined;
    nameDialogInitialName.value = "";
    nameDialogReturnFocus.value = addButton.value ?? activeElement();
    nameDialogOpen.value = true;
    focusInlineNameInput();
  }

  function beginRename(pinboard: Pinboard, trigger?: EventTarget | null): void {
    closeManagementMenu(false);
    nameDialogMode.value = "rename";
    nameDialogPinboardId.value = pinboard.id;
    nameDialogInitialName.value = pinboard.name;
    nameDialogReturnFocus.value = trigger instanceof HTMLElement
      ? trigger
      : managementTrigger.value ?? activeElement();
    nameDialogOpen.value = true;
    focusInlineNameInput();
  }

  function beginRenameFromMenu(pinboard: Pinboard): void {
    beginRename(pinboard, managementTrigger.value);
  }

  function openManagementMenu(event: MouseEvent, pinboard: Pinboard): void {
    const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    const fromContextMenu = event.type === "contextmenu";
    if (!fromContextMenu && managedPinboard.value?.id === pinboard.id) {
      closeManagementMenu(true);
      return;
    }
    closeManagementMenu(false);
    managementTrigger.value = trigger?.matches("button")
      ? trigger
      : trigger?.querySelector<HTMLElement>(".manage-button") ?? undefined;
    managementAlign.value = fromContextMenu ? "start" : "end";
    managementAnchor.value = fromContextMenu
      ? { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY }
      : trigger?.getBoundingClientRect();
    managedPinboard.value = pinboard;
  }

  function handleColorUpdate(color: string): void {
    if (managedPinboard.value) {
      callbacks.updateColor({ id: managedPinboard.value.id, color });
      closeManagementMenu(true);
    }
  }

  function commitName(name: string): void {
    if (!nameDialogOpen.value) return;
    const normalizedName = name.trim();
    if (normalizedName.length === 0) {
      closeNameDialog();
      return;
    }
    if (nameDialogMode.value === "create") {
      callbacks.create(normalizedName);
    } else if (nameDialogPinboardId.value !== undefined) {
      callbacks.rename(nameDialogPinboardId.value, normalizedName);
    }
    closeNameDialog();
  }

  function submitInlineName(): void {
    if (!nameDialogOpen.value) return;
    if (imeSubmitGuard.shouldSuppressSubmit()) return;
    commitName(nameDialogInitialName.value);
  }

  function deleteFromMenu(id: string): void {
    closeManagementMenu(false);
    callbacks.delete(id);
    void nextTick(() => addButton.value?.focus({ preventScroll: true }));
  }

  function toggleCustomExpanded(): void {
    customExpanded.value = !customExpanded.value;
  }

  function onPinboardMouseEnter(): void {
    clearHoverTimer();
    customExpanded.value = true;
  }

  function onPinboardMouseLeave(): void {
    clearHoverTimer();
    hoverTimer = window.setTimeout(() => {
      hoverTimer = undefined;
      if (managedPinboard.value || nameDialogOpen.value || reorderState.value) return;
      customExpanded.value = false;
    }, 240);
  }

  function onShelfHidden(): void {
    clearHoverTimer();
    closeManagementMenu(false);
    closeNameDialog(false);
    customExpanded.value = false;
    cancelReorder();
    resetClickSuppression();
  }

  watch(reorderState, (active, previous) => {
    if (active !== undefined && previous === undefined) closeManagementMenu(false);
  }, { flush: "sync" });

  onMounted(() => {
    window.addEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
  });

  onBeforeUnmount(() => {
    window.removeEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
    clearHoverTimer();
    closeManagementMenu(false);
  });

  return {
    nameDialogOpen,
    nameDialogMode,
    nameDialogInitialName,
    managementAnchor,
    managementAlign,
    managedPinboard,
    customExpanded,
    imeSubmitGuard,
    classicCreateOpen,
    classicRenameId,
    isCustomPinboardActive,
    activeCustomPinboard,
    setInlineNameInput,
    beginCreate,
    beginRename,
    beginRenameFromMenu,
    openManagementMenu,
    closeManagementMenu,
    handleColorUpdate,
    closeNameDialog,
    commitName,
    submitInlineName,
    deleteFromMenu,
    toggleCustomExpanded,
    onPinboardMouseEnter,
    onPinboardMouseLeave,
  };
}
