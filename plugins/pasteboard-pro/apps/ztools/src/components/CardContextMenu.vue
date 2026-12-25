<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { PasteItem, Pinboard } from "@pasteboard-pro/core";
import { containContextMenuKeydown } from "../context-menu-keyboard";
import "../styles/popover-theme.css";

const EDITABLE_KINDS = new Set<PasteItem["kind"]>([
  "text",
  "rich_text",
  "html",
  "url",
  "color",
]);

const SUBMENU_RESERVE_PX = 176;
const MENU_MARGIN_PX = 8;
const SUBMENU_GAP_PX = 4;

const props = defineProps<{
  open: boolean;
  anchor: Readonly<{ x: number; y: number }>;
  item: PasteItem;
  pinboards: readonly Pinboard[];
}>();

const emit = defineEmits<{
  close: [restoreFocus?: boolean];
  assignPinboard: [pinboardId: string | undefined];
  createPinboard: [];
}>();

const menuPanel = ref<HTMLElement>();
const submenuPanel = ref<HTMLElement>();
const submenuOpen = ref(false);
const menuPlacement = ref({ left: 8, top: 8 });
const submenuPlacement = ref({ left: 8, top: 8, minHeight: 0 });
let hideSubmenuTimer: ReturnType<typeof setTimeout> | undefined;

const canEditText = computed(() => EDITABLE_KINDS.has(props.item.kind));

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function clearHideSubmenuTimer(): void {
  if (hideSubmenuTimer !== undefined) {
    clearTimeout(hideSubmenuTimer);
    hideSubmenuTimer = undefined;
  }
}

function updateMenuPlacement(): void {
  const menu = menuPanel.value;
  if (menu === undefined) return;
  const rect = menu.getBoundingClientRect();
  const width = rect.width || menu.offsetWidth || 156;
  const height = rect.height || menu.offsetHeight || 80;
  let left = props.anchor.x;
  if (
    props.anchor.x + width + SUBMENU_RESERVE_PX + MENU_MARGIN_PX > window.innerWidth &&
    props.anchor.x - width >= MENU_MARGIN_PX
  ) {
    const shifted = window.innerWidth - MENU_MARGIN_PX - SUBMENU_RESERVE_PX - width;
    left = Math.max(MENU_MARGIN_PX, Math.min(props.anchor.x, shifted));
  } else if (props.anchor.x + width + MENU_MARGIN_PX > window.innerWidth) {
    left = props.anchor.x - width;
  }
  const top =
    props.anchor.y + height + MENU_MARGIN_PX <= window.innerHeight
      ? props.anchor.y
      : props.anchor.y - height;
  menuPlacement.value = {
    left: clamp(left, MENU_MARGIN_PX, Math.max(MENU_MARGIN_PX, window.innerWidth - width - MENU_MARGIN_PX)),
    top: clamp(top, MENU_MARGIN_PX, Math.max(MENU_MARGIN_PX, window.innerHeight - height - MENU_MARGIN_PX)),
  };
  if (submenuOpen.value) {
    updateSubmenuPlacement();
  }
}

function updateSubmenuPlacement(): void {
  const menu = menuPanel.value;
  const submenu = submenuPanel.value;
  if (menu === undefined || submenu === undefined) return;
  const mRect = menu.getBoundingClientRect();
  const menuHeight = Math.round(mRect.height || menu.offsetHeight);
  const sRect = submenu.getBoundingClientRect();
  const sWidth = sRect.width || submenu.offsetWidth || 168;
  const sHeight = Math.max(sRect.height || submenu.offsetHeight || 0, menuHeight);
  const openRight = mRect.right + SUBMENU_GAP_PX + sWidth + MENU_MARGIN_PX <= window.innerWidth;
  const left = openRight ? mRect.right + SUBMENU_GAP_PX : mRect.left - sWidth - SUBMENU_GAP_PX;
  let top = mRect.top;
  if (top + sHeight + MENU_MARGIN_PX > window.innerHeight) {
    top = window.innerHeight - sHeight - MENU_MARGIN_PX;
  }
  submenuPlacement.value = {
    left: clamp(left, MENU_MARGIN_PX, Math.max(MENU_MARGIN_PX, window.innerWidth - sWidth - MENU_MARGIN_PX)),
    top: clamp(top, MENU_MARGIN_PX, Math.max(MENU_MARGIN_PX, window.innerHeight - sHeight - MENU_MARGIN_PX)),
    minHeight: menuHeight,
  };
}

function openSubmenu(): void {
  clearHideSubmenuTimer();
  submenuOpen.value = true;
  void nextTick(updateSubmenuPlacement);
}

function scheduleHideSubmenu(): void {
  clearHideSubmenuTimer();
  hideSubmenuTimer = setTimeout(() => {
    hideSubmenuTimer = undefined;
    submenuOpen.value = false;
  }, 140);
}

function toggleSubmenu(): void {
  if (submenuOpen.value) {
    clearHideSubmenuTimer();
    submenuOpen.value = false;
  } else {
    openSubmenu();
  }
}

function handleEdit(): void {
  emit("close", false);
  window.pasteboardPro?.openPanel("editor", {
    mode: "edit",
    itemId: props.item.id,
    ...(props.item.contentFingerprint === undefined
      ? {}
      : { fingerprint: props.item.contentFingerprint }),
  });
}

function handleAssign(pinboardId: string | undefined): void {
  emit("assignPinboard", pinboardId);
}

function handleCreatePinboard(): void {
  emit("createPinboard");
}

function onOutsidePointerDown(event: PointerEvent): void {
  const target = event.target;
  if (
    target instanceof Node &&
    (menuPanel.value?.contains(target) || submenuPanel.value?.contains(target))
  ) {
    return;
  }
  emit("close", false);
}

function onWindowEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopImmediatePropagation();
  emit("close", true);
}

function onShelfHidden(): void {
  emit("close", false);
}

function handleKeydown(event: KeyboardEvent): void {
  containContextMenuKeydown(event, () => emit("close", true));
}

function attachListeners(): void {
  document.addEventListener("pointerdown", onOutsidePointerDown, true);
  window.addEventListener("keydown", onWindowEscape, true);
  window.addEventListener("resize", updateMenuPlacement);
  window.addEventListener("scroll", updateMenuPlacement, true);
  window.addEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
}

function detachListeners(): void {
  clearHideSubmenuTimer();
  submenuOpen.value = false;
  document.removeEventListener("pointerdown", onOutsidePointerDown, true);
  window.removeEventListener("keydown", onWindowEscape, true);
  window.removeEventListener("resize", updateMenuPlacement);
  window.removeEventListener("scroll", updateMenuPlacement, true);
  window.removeEventListener("pasteboard-pro:shelf-hidden", onShelfHidden);
}

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      submenuOpen.value = false;
      attachListeners();
      await nextTick();
      updateMenuPlacement();
      menuPanel.value?.querySelector<HTMLElement>("[role='menuitem']")?.focus({ preventScroll: true });
    } else {
      detachListeners();
    }
  },
  { immediate: true },
);

onBeforeUnmount(detachListeners);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuPanel"
      class="pinboard-context-menu pb-ctx-menu glass-surface popover-surface"
      role="menu"
      aria-label="卡片操作"
      :style="{ left: `${menuPlacement.left}px`, top: `${menuPlacement.top}px` }"
      @pointerdown.stop
      @contextmenu.prevent
      @keydown="handleKeydown"
    >
      <button
        v-if="canEditText"
        type="button"
        role="menuitem"
        class="popover-item pb-ctx-item"
        @mouseenter="clearHideSubmenuTimer(); submenuOpen = false"
        @click="handleEdit"
      >
        <svg class="pb-ctx-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"></path>
        </svg>
        <span class="pb-ctx-label">编辑</span>
      </button>

      <button
        type="button"
        role="menuitem"
        class="popover-item pb-ctx-item"
        aria-haspopup="menu"
        :aria-expanded="submenuOpen"
        @mouseenter="openSubmenu"
        @mouseleave="scheduleHideSubmenu"
        @click.stop="toggleSubmenu"
      >
        <svg class="pb-ctx-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path>
        </svg>
        <span class="pb-ctx-label">添加到分组</span>
        <span class="pb-ctx-chevron" aria-hidden="true">›</span>
      </button>
    </div>

    <div
      v-if="open"
      ref="submenuPanel"
      class="pb-ctx-submenu glass-surface popover-surface"
      :class="{ 'pb-ctx-submenu--open': submenuOpen }"
      role="menu"
      aria-label="选择分组"
      :style="{
        left: `${submenuPlacement.left}px`,
        top: `${submenuPlacement.top}px`,
        minHeight: submenuPlacement.minHeight > 0 ? `${submenuPlacement.minHeight}px` : undefined,
      }"
      @pointerdown.stop
      @contextmenu.prevent
      @mouseenter="clearHideSubmenuTimer"
      @mouseleave="scheduleHideSubmenu"
      @keydown="handleKeydown"
    >
      <div v-if="pinboards.length === 0" class="pb-ctx-empty">暂无可用分组</div>
      <button
        v-for="pinboard in pinboards"
        :key="pinboard.id"
        type="button"
        role="menuitem"
        class="popover-item pb-ctx-subitem"
        :class="{ 'pinboard-context-menu__current': item.pinboardId === pinboard.id }"
        @click="handleAssign(pinboard.id)"
      >
        <i class="pb-ctx-dot" :style="{ background: pinboard.color }" aria-hidden="true"></i>
        <span class="pb-ctx-label">{{ pinboard.name }}</span>
        <small v-if="item.pinboardId === pinboard.id" class="pb-ctx-badge">当前</small>
      </button>

      <div class="pb-ctx-sep" role="separator"></div>

      <button
        v-if="item.pinboardId !== undefined"
        type="button"
        role="menuitem"
        class="popover-item popover-danger pb-ctx-subitem pinboard-context-menu__remove"
        @click="handleAssign(undefined)"
      >
        <svg class="pb-ctx-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path>
          <path d="M9 13h6"></path>
        </svg>
        <span class="pb-ctx-label">移出分组</span>
      </button>

      <button
        type="button"
        role="menuitem"
        class="popover-item pb-ctx-subitem pb-ctx-subitem--create"
        @click="handleCreatePinboard"
      >
        <svg class="pb-ctx-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14"></path>
          <path d="M5 12h14"></path>
        </svg>
        <span class="pb-ctx-label">新建分组</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.pb-ctx-menu,
.pb-ctx-submenu {
  position: fixed;
  z-index: 160;
  display: grid;
  width: 156px;
  max-width: calc(100vw - 16px);
  max-height: min(300px, calc(100vh - 16px));
  padding: 6px;
  gap: 2px;
  overflow-y: auto;
}

.pb-ctx-submenu {
  z-index: 165;
  width: 168px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateX(-4px);
  transition: opacity 0.12s ease, transform 0.12s ease, visibility 0.12s ease;
}

.pb-ctx-submenu--open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateX(0);
}

.pb-ctx-item,
.pb-ctx-subitem {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 0 10px;
  text-align: left;
}

.pb-ctx-icon {
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.82;
}

.pb-ctx-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pb-ctx-chevron {
  flex: 0 0 auto;
  font-size: 15px;
  line-height: 1;
  opacity: 0.65;
}

.pb-ctx-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 8px;
  margin: 0 3px;
  border-radius: 999px;
}

.pb-ctx-badge {
  flex: 0 0 auto;
  font-size: 10px;
  opacity: 0.72;
}

.pinboard-context-menu__current {
  background: color-mix(in srgb, var(--pb-violet, #7c6df6) 18%, transparent);
}

.pb-ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--pb-line, rgba(255, 255, 255, 0.1));
}

.pb-ctx-empty {
  padding: 7px 10px;
  font-size: 12px;
  color: var(--popover-muted, rgba(255, 255, 255, 0.55));
}

.pb-ctx-subitem--create {
  color: var(--popover-accent, var(--pb-violet, #9b8cff));
  font-weight: 600;
}
</style>
